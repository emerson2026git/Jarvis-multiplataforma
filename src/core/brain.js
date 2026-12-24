'use strict';

/**
 * Cérebro do Hey Jarvis (Fase 3) — núcleo puro, sem rede e sem DOM.
 *
 * Arquitetura (engenharia reversa, melhor de cada projeto):
 * - Leon: skills determinísticas primeiro; o agente (nuvem) só entra no
 *   que nenhuma skill resolve. Comando local conhecido NUNCA gasta nuvem.
 * - OpenJarvis: agentes com personalidade + memória injetável + histórico
 *   de conversa curto, com provedor trocável atrás de uma interface fixa.
 *
 * Contrato do provedor (adaptador em src/core/cloud-provider.js):
 *   provider.configured() -> boolean          (tem chave?)
 *   provider.complete({ messages }) -> Promise<{ text, usage? }>
 *   erros lançados podem trazer .status (HTTP) ou .code ('network'|'timeout')
 *
 * Este arquivo é embutido no HTML único testável, igual ao intents.js,
 * para projeto e teste nunca divergirem.
 */
// IIFE: no HTML único todos os núcleos dividem o escopo global;
// sem isto, nomes como `api` colidem entre arquivos.
(function () {
  'use strict';

  const DEFAULT_HISTORY_LIMIT = 12; // mensagens (pergunta+resposta contam 2)

  const NO_KEY_REPLY =
    'Para responder perguntas livres eu preciso do cérebro na nuvem. ' +
    'Cola a tua chave de API em Ajustes → Inteligência (fica só neste aparelho) ' +
    'e eu passo a responder qualquer pergunta. Os comandos locais continuam ' +
    'funcionando sem chave: diz "ajuda" para ver a lista.';

  /**
   * Personalidade do Jarvis + memória do usuário injetável.
   * memory: string livre OU objeto { fatos: [..] } OU lista de strings.
   */
  function buildSystemPrompt(options) {
    const opts = options || {};
    const userName = opts.userName || 'você';
    const assistantName = opts.assistantName || 'Jarvis';
    const lines = [
      `Você é ${assistantName}, o assistente pessoal de voz ${userName === 'você' ? 'do usuário' : 'de ' + userName}.`,
      'Responda sempre em português brasileiro, de forma curta, direta e natural, como numa conversa falada: frases claras, sem rodeio e sem bajulação.',
      'Como a resposta pode ser lida em voz alta, evite tabelas, listas longas, markdown pesado e links compridos, salvo se ele pedir detalhe.',
      'Se não souber ou não tiver certeza, diga isso com honestidade em vez de inventar. Se a pergunta depender de dado atual (notícia, preço, clima de hoje), avise que pode estar desatualizado.',
      `Comandos do aparelho (timer, lembrete, anotação, tema, música) são executados localmente pelo sistema; se ${userName === 'você' ? 'o usuário' : userName} pedir um deles aqui, confirme em uma frase curta.`,
      'Nunca peça senhas, chaves de API ou dados bancários na conversa.',
    ];
    const facts = normalizeMemory(opts.memory);
    if (facts.length) {
      lines.push('', `O que você sabe sobre ${userName === 'você' ? 'o usuário' : userName} (memória dele, use só quando for relevante):`);
      for (const fact of facts) lines.push(`- ${fact}`);
    }
    return lines.join('\n');
  }

  function normalizeMemory(memory) {
    if (!memory) return [];
    if (typeof memory === 'string') {
      return memory.split('\n').map((s) => s.trim()).filter(Boolean);
    }
    if (Array.isArray(memory)) return memory.map((s) => String(s).trim()).filter(Boolean);
    if (Array.isArray(memory.fatos)) return normalizeMemory(memory.fatos);
    if (Array.isArray(memory.facts)) return normalizeMemory(memory.facts);
    return [];
  }

  /** Mantém só as últimas N mensagens válidas do histórico. */
  function trimHistory(history, limit) {
    const max = Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_HISTORY_LIMIT;
    const clean = (Array.isArray(history) ? history : [])
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim())
      .map((m) => ({ role: m.role, content: String(m.content) }));
    return clean.slice(-max);
  }

  /** Monta as mensagens da chamada: personalidade/memória + histórico + pergunta. */
  function buildMessages(options) {
    const opts = options || {};
    return [
      { role: 'system', content: buildSystemPrompt(opts) },
      ...trimHistory(opts.history, opts.historyLimit),
      { role: 'user', content: String(opts.text || '').trim() },
    ];
  }

  /**
   * Roteamento local vs nuvem (regra do Leon: skill determinística primeiro).
   * parseResult: saída de parseCommand (src/core/intents.js).
   */
  function decideRoute(parseResult, cloudConfigured) {
    if (!parseResult || !parseResult.needsCloudAi) return 'local';
    return cloudConfigured ? 'cloud' : 'no-key';
  }

  /** Traduz erro do provedor para mensagem clara em português. */
  function cloudErrorReply(error) {
    const status = error && error.status;
    const code = error && error.code;
    if (status === 401 || status === 403) {
      return 'A nuvem recusou a chave de API. Confere se colou a chave inteira e se ela está ativa no provedor, em Ajustes → Inteligência. Os comandos locais seguem funcionando.';
    }
    if (status === 402 || status === 429) {
      return 'A nuvem recusou por limite ou saldo da conta de API. Confere o saldo/limite no painel do provedor e tenta de novo. Os comandos locais seguem funcionando.';
    }
    if (status === 404) {
      return 'O modelo escolhido não foi encontrado no provedor. Troca o modelo em Ajustes → Inteligência e tenta de novo.';
    }
    if (code === 'timeout') {
      return 'A nuvem demorou demais para responder. Tenta de novo em instantes; os comandos locais seguem funcionando.';
    }
    if (code === 'network' || (error && error.name === 'TypeError')) {
      return 'Sem conexão com a nuvem agora. Confere a internet e tenta de novo; os comandos locais seguem funcionando sem internet.';
    }
    return 'A nuvem não respondeu agora. Tenta de novo em instantes; os comandos locais seguem funcionando.';
  }

  /**
   * Cria o cérebro com provedor trocável.
   * options: { provider, parseCommand, userName, assistantName, memory, historyLimit }
   * ask(texto) -> Promise<{ route, reply, intent, params, usage? }>
   *   route 'local'  -> comando conhecido, reply pronta (efeito é do chamador)
   *   route 'cloud'  -> pergunta livre respondida pela nuvem
   *   route 'no-key' -> pergunta livre sem chave configurada
   *   route 'error'  -> nuvem falhou; reply explica em português
   */
  function createBrain(options) {
    const opts = options || {};
    const provider = opts.provider || null;
    const parseCommand = opts.parseCommand;
    if (typeof parseCommand !== 'function') {
      throw new Error('createBrain precisa de parseCommand (src/core/intents.js).');
    }
    let history = trimHistory(opts.history, opts.historyLimit);
    let memory = opts.memory;

    function cloudConfigured() {
      return Boolean(provider && typeof provider.configured === 'function' && provider.configured());
    }

    /**
     * Prepara a conexão enquanto o usuário digita/fala. Quem garante
     * economia (sem gastar cota e sem repetir) é o provedor; aqui só
     * repassamos quando há chave e suporte.
     */
    async function warmup(reason) {
      if (!cloudConfigured() || typeof provider.warmup !== 'function') {
        return { warmed: false, skipped: true, reason: 'not-configured' };
      }
      return provider.warmup(reason || 'typing');
    }

    async function ask(rawText) {
      const text = String(rawText || '').trim();
      const parsed = parseCommand(text);
      const route = decideRoute(parsed, cloudConfigured());

      if (route === 'local') {
        return { route, reply: parsed.reply || null, intent: parsed.intent, params: parsed.params || {} };
      }
      if (route === 'no-key') {
        return { route, reply: NO_KEY_REPLY, intent: parsed.intent, params: parsed.params || {} };
      }

      try {
        const messages = buildMessages({
          text,
          history,
          memory,
          userName: opts.userName,
          assistantName: opts.assistantName,
          historyLimit: opts.historyLimit,
        });
        const result = await provider.complete({ messages });
        const reply = String((result && result.text) || '').trim();
        if (!reply) throw Object.assign(new Error('resposta vazia da nuvem'), { code: 'empty' });
        history = trimHistory(
          [...history, { role: 'user', content: text }, { role: 'assistant', content: reply }],
          opts.historyLimit,
        );
        return { route, reply, intent: parsed.intent, params: parsed.params || {}, usage: result.usage || null };
      } catch (error) {
        return { route: 'error', reply: cloudErrorReply(error), intent: parsed.intent, params: parsed.params || {}, error };
      }
    }

    return {
      ask,
      warmup,
      cloudConfigured,
      getHistory: () => history.slice(),
      setHistory: (next) => { history = trimHistory(next, opts.historyLimit); },
      setMemory: (next) => { memory = next; },
      clearHistory: () => { history = []; },
    };
  }

  const api = {
    createBrain,
    buildSystemPrompt,
    buildMessages,
    trimHistory,
    normalizeMemory,
    decideRoute,
    cloudErrorReply,
    NO_KEY_REPLY,
    DEFAULT_HISTORY_LIMIT,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HeyJarvisBrain = api;
})();
