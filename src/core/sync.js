'use strict';

/**
 * Sincronização na nuvem do Hey Jarvis (Fase 6).
 *
 * Decisão do usuário: sincronização SÓ na nuvem, acesso de qualquer
 * lugar (PC, celular, TV, carro). Como o projeto é open source e sem
 * servidor nosso, o backend é configurável: um endpoint REST/webhook
 * dele (ex.: fluxo n8n) que guarda e devolve as operações. Sem backend
 * configurado, tudo segue local, com aviso claro — nada some.
 *
 * Modelo simples e auditável:
 * - Coleções sincronizadas: tarefas, hábitos, timers, notas e memória.
 * - Cada mudança vira uma operação na fila (offline-first): sem rede,
 *   a fila espera e envia quando voltar.
 * - Conflito: última escrita vence (updatedAt; empate desempata pelo
 *   id do aparelho), e toda resolução fica registrada no log.
 * - Token viaja em header, nunca na URL; chave nenhuma no código.
 *
 * Transporte trocável: { push(ops) -> Promise, pull(since) -> Promise<ops> }.
 * createHttpTransport monta o transporte REST padrão sobre fetch.
 */

(function () {
'use strict';

const COLLECTIONS = ['tasks', 'habits', 'timers', 'notes', 'memory'];
const COLLECTION_LABELS = {
  tasks: 'tarefas', habits: 'hábitos', timers: 'timers',
  notes: 'notas', memory: 'memória',
};

function isCollection(name) {
  return COLLECTIONS.includes(name);
}

/**
 * createSyncEngine({ deviceId, transport, now })
 * Estado interno: registros por coleção (id -> { data, updatedAt,
 * deviceId, deleted }), fila de operações pendentes e log de conflitos.
 */
function createSyncEngine(options) {
  const o = options || {};
  const deviceId = String(o.deviceId || 'aparelho');
  const transport = o.transport || null;
  const now = typeof o.now === 'function' ? o.now : () => Date.now();

  const records = {}; // coleção -> Map(id -> registro)
  COLLECTIONS.forEach((name) => { records[name] = new Map(); });
  let queue = []; // operações locais ainda não enviadas
  let conflictLog = []; // { collection, id, kept, dropped, at }
  let lastSyncAt = null;
  let lastError = null;

  function stamp() {
    return now();
  }

  /** Registra mudança local e enfileira para a nuvem. */
  function upsert(collection, id, data) {
    if (!isCollection(collection) || !id) return null;
    const record = { collection, id: String(id), data, updatedAt: stamp(), deviceId, deleted: false };
    records[collection].set(record.id, record);
    queue.push({ ...record, op: 'upsert' });
    return record;
  }

  /** Apaga localmente (túmulo: o apagado também sincroniza). */
  function remove(collection, id) {
    if (!isCollection(collection) || !id) return null;
    const record = { collection, id: String(id), data: null, updatedAt: stamp(), deviceId, deleted: true };
    records[collection].set(record.id, record);
    queue.push({ ...record, op: 'delete' });
    return record;
  }

  /**
   * Aplica operação vinda de outro aparelho. Última escrita vence;
   * empate de relógio desempata pelo deviceId (determinístico em
   * qualquer aparelho). Retorna 'applied' | 'kept-local' | 'ignored'.
   */
  function applyRemote(op) {
    if (!op || !isCollection(op.collection) || !op.id) return 'ignored';
    const incoming = {
      collection: op.collection,
      id: String(op.id),
      data: op.deleted ? null : op.data,
      updatedAt: Number(op.updatedAt) || 0,
      deviceId: String(op.deviceId || ''),
      deleted: Boolean(op.deleted),
    };
    const local = records[incoming.collection].get(incoming.id);
    if (!local) {
      records[incoming.collection].set(incoming.id, incoming);
      return 'applied';
    }
    const incomingWins = incoming.updatedAt > local.updatedAt ||
      (incoming.updatedAt === local.updatedAt && incoming.deviceId > local.deviceId);
    const sameContent = JSON.stringify(local.data) === JSON.stringify(incoming.data) &&
      local.deleted === incoming.deleted;
    if (incomingWins) {
      if (!sameContent) {
        conflictLog.push({
          collection: incoming.collection, id: incoming.id,
          kept: incoming.deviceId, dropped: local.deviceId, at: stamp(),
        });
      }
      records[incoming.collection].set(incoming.id, incoming);
      return 'applied';
    }
    if (!sameContent && incoming.updatedAt !== local.updatedAt) {
      conflictLog.push({
        collection: incoming.collection, id: incoming.id,
        kept: local.deviceId, dropped: incoming.deviceId, at: stamp(),
      });
    }
    return 'kept-local';
  }

  /** Registros vivos de uma coleção (sem os apagados). */
  function list(collection) {
    if (!isCollection(collection)) return [];
    return [...records[collection].values()]
      .filter((r) => !r.deleted)
      .map((r) => ({ id: r.id, data: r.data, updatedAt: r.updatedAt, deviceId: r.deviceId }));
  }

  /**
   * Envia a fila e busca o que mudou nos outros aparelhos.
   * Sem transporte configurado: não finge sincronizar — devolve o
   * aviso honesto e mantém a fila guardada.
   */
  async function syncNow() {
    if (!transport) {
      return {
        ok: false, configured: false, queued: queue.length,
        reply: 'Sincronização ainda não configurada: tudo segue salvo neste aparelho. ' +
          'Para sincronizar PC, celular, TV e carro, configura o endereço do seu servidor/fluxo n8n em Ajustes → Sincronização.',
      };
    }
    try {
      const sending = queue;
      if (sending.length) await transport.push(sending);
      const remote = await transport.pull(lastSyncAt);
      let applied = 0;
      (Array.isArray(remote) ? remote : []).forEach((op) => {
        if (op.deviceId !== deviceId && applyRemote(op) === 'applied') applied += 1;
      });
      queue = [];
      lastSyncAt = stamp();
      lastError = null;
      return {
        ok: true, configured: true, sent: sending.length, received: applied, queued: 0,
        reply: `Sincronizado: enviei ${sending.length} mudança(s) e recebi ${applied} de outros aparelhos.`,
      };
    } catch (error) {
      lastError = error && error.message ? error.message : String(error);
      return {
        ok: false, configured: true, queued: queue.length,
        reply: `Não consegui sincronizar agora (${lastError}). Nada se perdeu: ${queue.length} mudança(s) ficam na fila e vão na próxima tentativa.`,
      };
    }
  }

  function status() {
    return {
      configured: Boolean(transport),
      deviceId,
      queued: queue.length,
      conflicts: conflictLog.length,
      lastSyncAt,
      lastError,
      collections: COLLECTIONS.map((name) => ({
        id: name, label: COLLECTION_LABELS[name], count: list(name).length,
      })),
    };
  }

  function statusReply() {
    const s = status();
    if (!s.configured) {
      return 'Sincronização não configurada: tarefas, hábitos, timers, notas e memória ' +
        'estão salvos só neste aparelho. Configura o servidor/fluxo n8n em Ajustes → Sincronização ' +
        'para PC, celular, TV e carro verem a mesma coisa.';
    }
    const when = s.lastSyncAt
      ? ` Última sincronização às ${new Date(s.lastSyncAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.`
      : ' Ainda não sincronizou nesta sessão.';
    const queueText = s.queued ? ` ${s.queued} mudança(s) aguardando envio.` : ' Nada aguardando envio.';
    return `Sincronização ligada neste aparelho (${s.deviceId}).${when}${queueText}`;
  }

  return {
    deviceId,
    upsert,
    remove,
    applyRemote,
    list,
    syncNow,
    status,
    statusReply,
    get queue() { return [...queue]; },
    get conflicts() { return [...conflictLog]; },
  };
}

/**
 * Transporte REST padrão sobre o backend dele (ex.: webhook n8n):
 *   POST {url}/push  { deviceId, ops }        -> 2xx
 *   GET  {url}/pull?since=<epoch>            -> { ops: [...] } ou [...]
 * Token (se houver) vai no header Authorization — nunca na URL.
 * URL com token embutido é recusada, como nas integrações.
 */
function createHttpTransport(options) {
  const o = options || {};
  const base = String(o.url || '').trim().replace(/\/+$/, '');
  const token = String(o.token || '').trim();
  const fetchImpl = o.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  if (!base) return null;
  if (/[?&](token|api_key|access_token)=/i.test(base)) {
    throw new Error('URL de sincronização com token embutido não é aceita: usa o campo de token (vai em header).');
  }
  if (!fetchImpl) throw new Error('Sem fetch neste ambiente para sincronizar.');

  const headers = () => {
    const h = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  };

  return {
    async push(ops) {
      const response = await fetchImpl(`${base}/push`, {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ ops }),
      });
      if (!response || !response.ok) {
        throw new Error(`servidor respondeu ${response ? response.status : 'sem resposta'}`);
      }
      return true;
    },
    async pull(since) {
      const query = since ? `?since=${encodeURIComponent(since)}` : '';
      const response = await fetchImpl(`${base}/pull${query}`, { headers: headers() });
      if (!response || !response.ok) {
        throw new Error(`servidor respondeu ${response ? response.status : 'sem resposta'}`);
      }
      const payload = await response.json();
      return Array.isArray(payload) ? payload : (payload && payload.ops) || [];
    },
  };
}

/**
 * Ponte com o estado do app: transforma as coleções do estado em
 * operações de sincronização (e volta). Memória do usuário entra como
 * registro único 'userMemory'. Timers só sincronizam os ativos.
 */
function stateToOps(state, deviceId, updatedAt) {
  const s = state || {};
  const at = Number(updatedAt) || Date.now();
  const ops = [];
  const pushAll = (collection, items) => {
    (Array.isArray(items) ? items : []).forEach((item) => {
      if (item && item.id) {
        ops.push({ collection, id: String(item.id), data: item, updatedAt: at, deviceId, deleted: false, op: 'upsert' });
      }
    });
  };
  pushAll('tasks', s.tasks);
  pushAll('habits', s.habits);
  pushAll('timers', (s.timers || []).filter((t) => !t.fired));
  pushAll('notes', s.notes);
  const memory = s.settings && s.settings.userMemory;
  if (memory) {
    ops.push({ collection: 'memory', id: 'userMemory', data: { text: memory }, updatedAt: at, deviceId, deleted: false, op: 'upsert' });
  }
  return ops;
}

const api = {
  COLLECTIONS,
  COLLECTION_LABELS,
  isCollection,
  createSyncEngine,
  createHttpTransport,
  stateToOps,
};

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.HeyJarvisSync = api;
})();
