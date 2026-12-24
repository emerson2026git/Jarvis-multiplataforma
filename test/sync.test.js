'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Sync = require('../src/core/sync');

test('fila offline: sem backend, nada finge sincronizar e a fila guarda', async () => {
  const engine = Sync.createSyncEngine({ deviceId: 'pc' });
  engine.upsert('tasks', 't1', { text: 'Comprar café' });
  engine.upsert('notes', 'n1', { text: 'Ideia de vídeo' });
  const result = await engine.syncNow();
  assert.equal(result.ok, false);
  assert.equal(result.configured, false);
  assert.equal(result.queued, 2);
  assert.match(result.reply, /segue salvo neste aparelho/);
  assert.match(engine.statusReply(), /não configurada/);
});

test('sync envia a fila, recebe dos outros aparelhos e limpa a fila', async () => {
  const sent = [];
  const transport = {
    push: async (ops) => { sent.push(...ops); },
    pull: async () => [
      { collection: 'tasks', id: 't2', data: { text: 'Do celular' }, updatedAt: 5000, deviceId: 'celular', deleted: false },
    ],
  };
  const engine = Sync.createSyncEngine({ deviceId: 'pc', transport, now: () => 6000 });
  engine.upsert('tasks', 't1', { text: 'Do PC' });
  const result = await engine.syncNow();
  assert.equal(result.ok, true);
  assert.equal(result.sent, 1);
  assert.equal(result.received, 1);
  assert.equal(engine.queue.length, 0);
  assert.deepEqual(engine.list('tasks').map((t) => t.id).sort(), ['t1', 't2']);
});

test('conflito: última escrita vence e fica registrada', () => {
  let clock = 1000;
  const engine = Sync.createSyncEngine({ deviceId: 'pc', now: () => clock });
  engine.upsert('tasks', 't1', { text: 'Versão do PC' });
  clock = 2000;
  const applied = engine.applyRemote({
    collection: 'tasks', id: 't1', data: { text: 'Versão mais nova do celular' },
    updatedAt: 3000, deviceId: 'celular', deleted: false,
  });
  assert.equal(applied, 'applied');
  assert.equal(engine.list('tasks')[0].data.text, 'Versão mais nova do celular');
  assert.equal(engine.conflicts.length, 1);
  // Escrita velha chegando atrasada não sobrescreve.
  const kept = engine.applyRemote({
    collection: 'tasks', id: 't1', data: { text: 'Versão velha da TV' },
    updatedAt: 1500, deviceId: 'tv', deleted: false,
  });
  assert.equal(kept, 'kept-local');
  assert.equal(engine.list('tasks')[0].data.text, 'Versão mais nova do celular');
});

test('apagar sincroniza como túmulo e some da lista', () => {
  const engine = Sync.createSyncEngine({ deviceId: 'carro', now: () => 100 });
  engine.upsert('notes', 'n1', { text: 'x' });
  engine.remove('notes', 'n1');
  assert.equal(engine.list('notes').length, 0);
  assert.equal(engine.queue.at(-1).op, 'delete');
});

test('falha de rede mantém a fila para a próxima tentativa', async () => {
  const transport = {
    push: async () => { throw new Error('sem internet'); },
    pull: async () => [],
  };
  const engine = Sync.createSyncEngine({ deviceId: 'tv', transport });
  engine.upsert('habits', 'h1', { name: 'Meditar' });
  const result = await engine.syncNow();
  assert.equal(result.ok, false);
  assert.equal(result.queued, 1);
  assert.match(result.reply, /Nada se perdeu/);
});

test('transporte HTTP: token em header, nunca na URL; URL com token é recusada', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ ops: [] }) };
  };
  const transport = Sync.createHttpTransport({ url: 'https://n8n.exemplo/webhook/jarvis-sync', token: 'segredo', fetchImpl });
  await transport.push([{ collection: 'tasks', id: 't1' }]);
  await transport.pull(123);
  assert.equal(calls[0].url, 'https://n8n.exemplo/webhook/jarvis-sync/push');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer segredo');
  assert.ok(!calls.some((c) => c.url.includes('segredo')));
  assert.throws(
    () => Sync.createHttpTransport({ url: 'https://x/sync?token=abc', fetchImpl }),
    /token embutido/,
  );
  assert.equal(Sync.createHttpTransport({ url: '', fetchImpl }), null);
});

test('estado do app vira operações (tarefas, hábitos, timers ativos, notas, memória)', () => {
  const ops = Sync.stateToOps({
    tasks: [{ id: 't1', text: 'a' }],
    habits: [{ id: 'h1', name: 'Água' }],
    timers: [{ id: 'tm1', fired: false }, { id: 'tm2', fired: true }],
    notes: [{ id: 'n1', text: 'nota' }],
    settings: { userMemory: 'gosta de sertanejo raiz' },
  }, 'pc', 999);
  assert.deepEqual(ops.map((o) => o.collection), ['tasks', 'habits', 'timers', 'notes', 'memory']);
  assert.ok(ops.every((o) => o.updatedAt === 999 && o.deviceId === 'pc'));
});
