'use strict';

/**
 * Adaptador de IA na nuvem (Fase 3) — implementação inicial compatível com
 * API estilo OpenAI "chat completions" (POST {baseUrl}/chat/completions).
 * Qualquer provedor com esse formato entra trocando baseUrl/modelo/chave,
 * sem mexer no cérebro (src/core/brain.js).
 *
 * Segurança da chave:
 * - No app desktop, a chave vem de variável de ambiente e a chamada sai do
 *   processo principal (main); ela nunca chega à interface.
 * - No HTML único de teste, a chave é colada pelo usuário nos Ajustes e fica
 *   só na memória daquela página/aparelho (nada é salvo).
 * - A chave nunca vai no código, nunca é pedida em chat e nunca é logada.
 *
 * fetch é injetável para teste com provedor falso (mock), sem rede real.
 */
// IIFE: no HTML único todos os núcleos dividem o escopo global;
// sem isto, nomes como `api` colidem entre arquivos.
(function () {
  'use strict';

  const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
  const DEFAULT_MODEL = 'gpt-6-luna'; // econômico; trocável nos Ajustes
  const DEFAULT_TIMEOUT_MS = 30000;
  const DEFAULT_WARMUP_COOLDOWN_MS = 5 * 60 * 1000;

  /**
   * Presets de provedor (seletor simples nos Ajustes).
   * Gemini: a Google expõe camada OpenAI-compatível em
   * generativelanguage.googleapis.com/v1beta/openai — mesma chamada
   * chat/completions, chave do AI Studio como Bearer. O Flash-Lite é o
   * modelo de texto do plano gratuito (limite diário generoso p/ teste).
   */
  const PROVIDER_PRESETS = [
    {
      id: 'gemini',
      label: 'Gemini gratuito (AI Studio)',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      defaultModel: 'gemini-3.5-flash-lite',
      models: [
        { id: 'gemini-3.5-flash-lite', label: 'Gratuito (gemini-3.5-flash-lite)' },
        { id: 'gemini-3.1-flash-lite', label: 'Gratuito alternativo (gemini-3.1-flash-lite)' },
        { id: 'gemini-3.8-flash', label: 'Mais inteligente (gemini-3.8-flash)' },
      ],
    },
    {
      id: 'openai',
      label: 'OpenAI-compatível',
      baseUrl: DEFAULT_BASE_URL,
      defaultModel: DEFAULT_MODEL,
      models: [
        { id: 'gpt-6-luna', label: 'Econômico (gpt-6-luna)' },
        { id: 'gpt-6.1-terra', label: 'Equilibrado (gpt-6.1-terra)' },
        { id: 'gpt-6.2-sol', label: 'Mais inteligente (gpt-6.2-sol)' },
      ],
    },
  ];
  const DEFAULT_PRESET_ID = 'gemini';

  function getPreset(id) {
    return PROVIDER_PRESETS.find((preset) => preset.id === id) || null;
  }

  /** Modelos do preset (compat: sem preset = modelos OpenAI-compatíveis). */
  function modelOptionsFor(presetId) {
    const preset = getPreset(presetId);
    return preset ? preset.models : PROVIDER_PRESETS[1].models;
  }

  const MODEL_OPTIONS = PROVIDER_PRESETS[1].models;

  function normalizeBaseUrl(baseUrl) {
    const clean = String(baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
    return clean || DEFAULT_BASE_URL;
  }

  /** Corpo da chamada chat completions. */
  function buildChatRequest(options) {
    const opts = options || {};
    return {
      model: String(opts.model || DEFAULT_MODEL),
      messages: Array.isArray(opts.messages) ? opts.messages : [],
      temperature: Number.isFinite(opts.temperature) ? opts.temperature : 0.7,
    };
  }

  /** Extrai o texto (e uso, se vier) da resposta chat completions. */
  function parseChatResponse(data) {
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    const content = choice && choice.message ? choice.message.content : null;
    let text = '';
    if (typeof content === 'string') text = content;
    else if (Array.isArray(content)) {
      text = content.map((part) => (part && typeof part.text === 'string' ? part.text : '')).join('');
    }
    return { text: text.trim(), usage: (data && data.usage) || null, model: (data && data.model) || null };
  }

  function providerError(message, props) {
    return Object.assign(new Error(message), props || {});
  }

  /**
   * createCloudProvider({ apiKey, preset, baseUrl, model, fetchImpl, timeoutMs })
   * -> { configured(), complete({ messages }) }
   * preset/baseUrl/model podem ser função (lidos a cada chamada). baseUrl e
   * model explícitos vencem o preset; vazios usam os padrões do preset.
   * Sem preset nem baseUrl/model, mantém o comportamento antigo (OpenAI).
   */
  function createCloudProvider(options) {
    const opts = options || {};
    const read = (value) => (typeof value === 'function' ? value() : value);
    // apiKey pode ser função, para ler a configuração atual a cada chamada
    // (ex.: o usuário cola a chave nos Ajustes do HTML sem recarregar a página).
    const readKey = () => String(read(opts.apiKey) || '').trim();
    const readPreset = () => getPreset(String(read(opts.preset) || '').trim());
    const readModel = () => {
      const explicit = String(read(opts.model) || '').trim();
      if (explicit) return explicit;
      const preset = readPreset();
      return preset ? preset.defaultModel : DEFAULT_MODEL;
    };
    const readBaseUrl = () => {
      const explicit = String(read(opts.baseUrl) || '').trim();
      if (explicit) return normalizeBaseUrl(explicit);
      const preset = readPreset();
      return preset ? preset.baseUrl : DEFAULT_BASE_URL;
    };
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const warmupCooldownMs = Number.isFinite(opts.warmupCooldownMs) && opts.warmupCooldownMs >= 0
      ? opts.warmupCooldownMs : DEFAULT_WARMUP_COOLDOWN_MS;
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    let warmupInFlight = null;
    let lastWarmupAt = null;
    let warmupAttempts = 0;
    let warmupSkipped = 0;

    function configured() {
      return readKey().length > 0;
    }

    /**
     * Conexão antecipada econômica: prepara DNS/TLS/HTTP com um HEAD na
     * origem do provedor, SEM chave, SEM corpo e SEM chamar o modelo —
     * não gasta cota do plano gratuito. Uma vez a cada cooldown, mesmo
     * que digitar/falar chame warmup() muitas vezes.
     */
    async function warmup(reason) {
      if (!configured()) {
        warmupSkipped += 1;
        return { warmed: false, skipped: true, reason: 'no-key' };
      }
      if (warmupInFlight) {
        warmupSkipped += 1;
        return { warmed: false, skipped: true, reason: 'in-flight' };
      }
      if (lastWarmupAt != null && now() - lastWarmupAt < warmupCooldownMs) {
        warmupSkipped += 1;
        return { warmed: false, skipped: true, reason: 'cooldown' };
      }
      const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
      if (!fetchImpl) {
        warmupSkipped += 1;
        return { warmed: false, skipped: true, reason: 'no-fetch' };
      }
      let origin;
      try { origin = new URL(readBaseUrl()).origin; } catch { origin = readBaseUrl(); }
      warmupAttempts += 1;
      warmupInFlight = Promise.resolve()
        .then(() => fetchImpl(`${origin}/`, {
          method: 'HEAD',
          mode: 'no-cors',
          cache: 'no-store',
          credentials: 'omit',
        }))
        .then(() => ({ warmed: true, skipped: false, reason: reason || 'manual', origin }))
        .catch(() => ({ warmed: false, skipped: false, reason: 'network', origin }))
        .finally(() => {
          lastWarmupAt = now();
          warmupInFlight = null;
        });
      return warmupInFlight;
    }

    function warmupStats() {
      return {
        attempts: warmupAttempts,
        skipped: warmupSkipped,
        lastWarmupAt,
        cooldownMs: warmupCooldownMs,
        inFlight: Boolean(warmupInFlight),
      };
    }

    async function complete(request) {
      const apiKey = readKey();
      if (!apiKey) throw providerError('chave de API não configurada', { code: 'no-key' });
      const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
      if (!fetchImpl) throw providerError('fetch indisponível neste ambiente', { code: 'network' });

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      let response;
      try {
        response = await fetchImpl(`${readBaseUrl()}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(buildChatRequest({ model: readModel(), messages: request && request.messages })),
          signal: controller ? controller.signal : undefined,
        });
      } catch (error) {
        if (error && error.name === 'AbortError') {
          throw providerError('tempo esgotado esperando a nuvem', { code: 'timeout' });
        }
        throw providerError('falha de rede ao falar com a nuvem', { code: 'network', cause: error });
      } finally {
        if (timer) clearTimeout(timer);
      }

      let data = null;
      try { data = await response.json(); } catch { data = null; }
      if (!response.ok) {
        const detail = data && data.error && data.error.message ? String(data.error.message) : '';
        throw providerError(detail || `provedor respondeu HTTP ${response.status}`, { status: response.status });
      }
      lastWarmupAt = now(); // conexão acabou de ser usada: não aquecer de novo já
      return parseChatResponse(data);
    }

    return { configured, complete, warmup, warmupStats };
  }

  const api = {
    createCloudProvider,
    buildChatRequest,
    parseChatResponse,
    normalizeBaseUrl,
    MODEL_OPTIONS,
    PROVIDER_PRESETS,
    DEFAULT_PRESET_ID,
    getPreset,
    modelOptionsFor,
    DEFAULT_BASE_URL,
    DEFAULT_MODEL,
    DEFAULT_WARMUP_COOLDOWN_MS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HeyJarvisCloud = api;
})();
