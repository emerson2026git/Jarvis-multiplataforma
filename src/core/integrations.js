'use strict';

/**
 * Integrações do Hey Jarvis (Fase 5) — camada trocável de conectores.
 *
 * Spotify (OAuth PKCE + Web API), WhatsApp (via webhook/n8n configurável),
 * Google Agenda/Drive (OAuth + APIs REST) e webhook genérico
 * (n8n/Make/Zapier). Toda rede recebe `fetchImpl` injetável: no app/HTML é
 * o fetch do ambiente; nos testes é um fetch falso, sem rede de verdade.
 *
 * Segurança (regra da casa):
 * - Nenhuma chave/token vai no código, em chat, na URL ou em log. Tokens
 *   viajam só em header (Authorization: Bearer / x-jarvis-token).
 * - URLs configuradas com segredo na query string são recusadas na
 *   montagem da requisição, para não vazar em logs/exports.
 * - Ação que fala com terceiro (WhatsApp, criar evento, disparar fluxo)
 *   nasce como ação pendente e só executa depois de confirmação falada
 *   ("confirma"); "cancela" descarta sem enviar nada.
 * - Sem conta configurada, cada conector responde "não conectado" em
 *   português, sem prometer envio real.
 *
 * O mesmo arquivo roda no app (Electron), é embutido no HTML único
 * testável e é testado com `node --test`.
 */
// IIFE: no HTML único todos os núcleos dividem o escopo global.
(function () {
  'use strict';

  const SPOTIFY = {
    authUrl: 'https://accounts.spotify.com/authorize',
    tokenUrl: 'https://accounts.spotify.com/api/token',
    apiBase: 'https://api.spotify.com/v1',
    // user-read-private/email: coleta automática pós-login (nome, plano,
    // e-mail) para mostrar "conectado como quem" sem ele digitar nada.
    scopes: 'user-read-playback-state user-modify-playback-state user-read-currently-playing user-read-private user-read-email',
  };
  const GOOGLE = {
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    calendarBase: 'https://www.googleapis.com/calendar/v3',
    driveBase: 'https://www.googleapis.com/drive/v3',
    gmailBase: 'https://gmail.googleapis.com/gmail/v1',
    youtubeBase: 'https://www.googleapis.com/youtube/v3',
    peopleBase: 'https://people.googleapis.com/v1',
    photosBase: 'https://photoslibrary.googleapis.com/v1',
    translateBase: 'https://translation.googleapis.com/language/translate/v2',
    directionsBase: 'https://maps.googleapis.com/maps/api/directions/json',
    userinfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
  };
  // Um login Google, escopos por serviço (liga/desliga nos Ajustes).
  const GOOGLE_SERVICES = {
    gmail: { label: 'Gmail', scopes: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send' },
    calendar: { label: 'Agenda', scopes: 'https://www.googleapis.com/auth/calendar.events' },
    drive: { label: 'Drive', scopes: 'https://www.googleapis.com/auth/drive.readonly' },
    docs: { label: 'Docs', scopes: 'https://www.googleapis.com/auth/documents.readonly' },
    sheets: { label: 'Planilhas', scopes: 'https://www.googleapis.com/auth/spreadsheets.readonly' },
    photos: { label: 'Fotos', scopes: 'https://www.googleapis.com/auth/photoslibrary.readonly' },
    youtube: { label: 'YouTube', scopes: 'https://www.googleapis.com/auth/youtube.readonly' },
    contacts: { label: 'Contatos', scopes: 'https://www.googleapis.com/auth/contacts.readonly' },
    maps: { label: 'Maps (rotas)', scopes: '' }, // Directions usa chave de API, não OAuth
    translate: { label: 'Tradutor', scopes: '' }, // Cloud Translation usa chave de API
  };
  const MUSIC_SOURCES = [
    { id: 'spotify', label: 'Spotify' },
    { id: 'youtube-music', label: 'YouTube Music' },
    { id: 'youtube', label: 'YouTube' },
    { id: 'myspoti', label: 'MySpoti (app Android)' },
  ];

  /**
   * Cadastro único do app (assistente guiado) — limite honesto desta
   * versão de teste: Google e Spotify exigem que um app pessoal seja
   * cadastrado uma vez na página deles antes do primeiro login. Não é
   * "só usuário e senha" ainda; o Jarvis guia esse cadastro em passos
   * curtos, com valores prontos para copiar, e pede de volta um único
   * campo (o Client ID). Na versão empacotada/publicada (Fase 7) esse
   * cadastro vem pronto e sobra só o botão Conectar.
   * O Redirect URI padrão é o mesmo aqui e no cadastro lá — é essa
   * igualdade que o serviço confere na autorização.
   */
  const DEFAULT_REDIRECT_URI = 'http://127.0.0.1:8888/callback';
  const SETUP_HONEST_NOTE = 'Isso é uma vez só: é exigência do serviço para app pessoal nesta versão de teste. '
    + 'Na versão empacotada (Fase 7) esse cadastro já vem pronto e sobra só o botão Conectar. '
    + 'Sua senha continua sendo digitada só na página oficial — nunca aqui.';
  const SETUP_GUIDES = {
    google: {
      id: 'google', label: 'Google', appName: 'Hey Jarvis',
      redirectUri: DEFAULT_REDIRECT_URI,
      registerUrl: 'https://console.cloud.google.com/apis/credentials',
      registerLabel: 'Abrir o cadastro oficial do Google ↗',
      clientIdHint: 'Cole aqui o Client ID (termina em .apps.googleusercontent.com)',
      honestNote: SETUP_HONEST_NOTE,
      steps: [
        'Toque no botão abaixo e entre com sua conta Google. Se ele pedir um projeto, crie um com o nome Hey Jarvis.',
        'Em “Tela de consentimento OAuth”, escolha Externo, nome do app Hey Jarvis e seu e-mail; salve e, em “Usuários de teste”, adicione seu próprio e-mail.',
        'Volte em Credenciais → Criar credenciais → ID do cliente OAuth → tipo “Aplicativo da Web”. Nome: Hey Jarvis. Em “URIs de redirecionamento autorizados”, cole o endereço pronto abaixo.',
        'Copie o Client ID que o Google mostrar e cole aqui embaixo. Pronto: depois é só tocar em Conectar e entrar na página oficial.',
      ],
    },
    spotify: {
      id: 'spotify', label: 'Spotify', appName: 'Hey Jarvis',
      redirectUri: DEFAULT_REDIRECT_URI,
      registerUrl: 'https://developer.spotify.com/dashboard',
      registerLabel: 'Abrir o cadastro oficial do Spotify ↗',
      clientIdHint: 'Cole aqui o Client ID (32 letras/números, sem espaços)',
      honestNote: SETUP_HONEST_NOTE,
      steps: [
        'Toque no botão abaixo, entre com sua conta Spotify e toque em “Create app”.',
        'Nome do app: Hey Jarvis. Descrição: Assistente pessoal. Em “Redirect URI”, cole o endereço pronto abaixo, marque “Web API”, aceite os termos e salve.',
        'Abra o app criado → Settings, copie o Client ID e cole aqui embaixo. Pronto: depois é só tocar em Conectar e entrar na página oficial.',
      ],
    },
  };

  /** Valores prontos para copiar no cadastro (nome do app + redirect). */
  function setupCopyValues(guide) {
    return [
      { label: 'Nome do app', value: guide.appName },
      { label: 'Redirect URI (cole exatamente assim)', value: guide.redirectUri },
    ];
  }

  /**
   * Guia do cadastro único para a tela, ou null se o serviço não tem
   * cadastro (WhatsApp/webhook) ou já tem Client ID salvo.
   */
  function setupGuide(settings, serviceId) {
    const guide = SETUP_GUIDES[serviceId];
    if (!guide) return null;
    const cfg = ensureIntegrations(settings && settings.integrations);
    const needed = !String(cfg[serviceId].clientId || '').trim();
    return { ...guide, needed, copyValues: setupCopyValues(guide) };
  }

  /** Validação simples do Client ID colado: presença + formato do serviço. */
  function validateClientId(serviceId, raw) {
    const value = String(raw || '').trim();
    const label = serviceId === 'google' ? 'Google' : 'Spotify';
    if (!value) {
      return { ok: false, value, error: `Cole o Client ID do ${label} aqui — o campo está vazio. Ele aparece no fim do cadastro, na página oficial.` };
    }
    if (/\s/.test(value) || value.includes('://')) {
      return { ok: false, value, error: 'Isso parece um endereço ou texto com espaços, não o Client ID. Copie só o código do Client ID, sem espaços.' };
    }
    if (serviceId === 'google' && !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(value)) {
      return { ok: false, value, error: 'Esse não parece o Client ID do Google: ele termina em .apps.googleusercontent.com. Confere se copiou o campo “ID do cliente”, não a chave secreta.' };
    }
    if (serviceId === 'spotify' && !/^[0-9a-fA-F]{32}$/.test(value)) {
      return { ok: false, value, error: 'Esse não parece o Client ID do Spotify: são 32 letras/números, sem espaços nem símbolos. Confere se copiou o Client ID, não o Client Secret.' };
    }
    return { ok: true, value, error: '' };
  }

  /**
   * Salva o Client ID do assistente e fixa o Redirect URI padrão (o
   * mesmo que ele cadastrou lá). Settings novo, sem mutar o original.
   */
  function applyClientIdSetup(settings, serviceId, raw) {
    const guide = SETUP_GUIDES[serviceId];
    if (!guide) return { ok: false, settings, error: 'Esse serviço não tem cadastro de app aqui.' };
    const check = validateClientId(serviceId, raw);
    if (!check.ok) return { ok: false, settings, error: check.error };
    const next = { ...(settings || {}) };
    const cfg = ensureIntegrations(next.integrations);
    cfg[serviceId].clientId = check.value;
    cfg[serviceId].redirectUri = guide.redirectUri;
    next.integrations = cfg;
    return {
      ok: true, settings: next, error: '',
      reply: `Cadastro do ${guide.label} salvo ✔ — esse passo não volta. Agora toca em Conectar e entra com usuário e senha na página oficial do ${guide.label}; depois eu busco suas informações sozinho.`,
    };
  }

  /**
   * Cartões da tela simples (Ajustes → Integrações): um botão grande
   * "Conectar" por serviço, que abre a página OFICIAL do serviço — é lá
   * que o usuário digita usuário e senha, uma vez, e autoriza. A senha
   * nunca passa pelo Jarvis, nunca é pedida, guardada ou transmitida
   * aqui. Campos técnicos ficam em "opções avançadas", recolhido.
   */
  const SERVICE_CARDS = [
    {
      id: 'google', icon: '🌐', label: 'Google (tudo de uma vez)', kind: 'oauth',
      connectLabel: 'Conectar com o Google',
      explanation: 'Um login só liga Gmail, Agenda, Drive, Docs, Planilhas, Fotos, YouTube e Contatos. Nesta versão de teste, na primeira vez eu te guio num cadastro único rapidinho (exigência do Google); depois, você entra na página oficial do Google — sua senha nunca passa pelo Jarvis.',
    },
    {
      id: 'spotify', icon: '🎵', label: 'Spotify', kind: 'oauth',
      connectLabel: 'Conectar com o Spotify',
      explanation: 'Nesta versão de teste, na primeira vez eu te guio num cadastro único rapidinho (exigência do Spotify); depois, você entra na página oficial do Spotify e autoriza — sua senha nunca passa pelo Jarvis. Aí eu descubro sozinho seu nome, plano e aparelhos.',
    },
    {
      id: 'whatsapp', icon: '💬', label: 'WhatsApp', kind: 'webhook',
      connectLabel: 'Conectar WhatsApp',
      explanation: 'O WhatsApp não oferece login oficial para assistentes; a ligação é pelo seu fluxo n8n (opções avançadas). Nenhuma senha é pedida aqui.',
    },
    {
      id: 'whatsappBusiness', icon: '💼', label: 'WhatsApp Business', kind: 'webhook',
      connectLabel: 'Conectar WhatsApp Business',
      explanation: 'Canal separado do pessoal, ligado pelo seu fluxo n8n do número Business (opções avançadas). Nenhuma senha é pedida aqui.',
    },
    {
      id: 'youtube', icon: '▶️', label: 'YouTube / YouTube Music', kind: 'google',
      connectLabel: 'Conectar pelo Google',
      explanation: 'Entra junto com o login do Google acima — sem senha nova. Sem conectar, a busca abre por link.',
    },
    {
      id: 'myspoti', icon: '📱', label: 'MySpoti', kind: 'link',
      connectLabel: 'Como funciona',
      explanation: 'App Android de terceiros, sem login para assistentes: o Jarvis só abre a busca pronta. Nenhuma senha é pedida.',
    },
    {
      id: 'webhook', icon: '⚡', label: 'Fluxos n8n / Make / Zapier', kind: 'webhook',
      connectLabel: 'Adicionar fluxo',
      explanation: 'Automações suas, ligadas por endereço do fluxo (opções avançadas). Nenhuma senha é pedida aqui.',
    },
  ];

  function defaultIntegrations() {
    return {
      spotify: {
        clientId: '', redirectUri: DEFAULT_REDIRECT_URI, accessToken: '', refreshToken: '', deviceId: '',
        // Preenchido sozinho após o login (coleta automática); sem senha nunca.
        profile: { name: '', email: '', plan: '', country: '', devices: [] },
      },
      whatsapp: { webhookUrl: '', token: '', defaultTo: '' },
      whatsappBusiness: { webhookUrl: '', token: '', defaultTo: '', displayNumber: '' },
      music: { preferredSource: 'spotify' },
      google: {
        clientId: '', redirectUri: DEFAULT_REDIRECT_URI, accessToken: '', calendarId: 'primary',
        apiKey: '', // Maps/Tradutor/YouTube sem login (fica só no aparelho)
        services: { gmail: true, calendar: true, drive: true, docs: true, sheets: true, photos: true, youtube: true, contacts: true, maps: true, translate: true },
        // Preenchido sozinho após o login (coleta automática); sem senha nunca.
        profile: { name: '', givenName: '', email: '', picture: '', city: '', calendars: [] },
      },
      // Fluxos genéricos (n8n/Make/Zapier): nome falável + URL + token opcional.
      webhookFlows: [], // [{ name, url, token }]
    };
  }

  /** Completa configurações parciais/antigas com os padrões, sem apagar o que há. */
  function ensureIntegrations(value) {
    const base = defaultIntegrations();
    const v = value && typeof value === 'object' ? value : {};
    const out = { ...base };
    for (const key of ['spotify', 'whatsapp', 'whatsappBusiness', 'music', 'google']) {
      out[key] = { ...base[key], ...(v[key] && typeof v[key] === 'object' ? v[key] : {}) };
    }
    if (!String(out.google.redirectUri || '').trim()) out.google.redirectUri = DEFAULT_REDIRECT_URI;
    if (!String(out.spotify.redirectUri || '').trim()) out.spotify.redirectUri = DEFAULT_REDIRECT_URI;
    out.google.services = { ...base.google.services, ...((v.google && v.google.services) || {}) };
    out.google.profile = { ...base.google.profile, ...((v.google && v.google.profile) || {}) };
    if (!Array.isArray(out.google.profile.calendars)) out.google.profile.calendars = [];
    out.spotify.profile = { ...base.spotify.profile, ...((v.spotify && v.spotify.profile) || {}) };
    if (!Array.isArray(out.spotify.profile.devices)) out.spotify.profile.devices = [];
    if (!MUSIC_SOURCES.some((m) => m.id === out.music.preferredSource)) out.music.preferredSource = 'spotify';
    out.webhookFlows = Array.isArray(v.webhookFlows)
      ? v.webhookFlows.filter((f) => f && f.name && f.url)
        .map((f) => ({ name: String(f.name), url: String(f.url), token: String(f.token || '') }))
      : [];
    return out;
  }

  function getFetch(fetchImpl) {
    if (typeof fetchImpl === 'function') return fetchImpl;
    if (typeof fetch === 'function') return fetch;
    return null;
  }

  /* ---------------- Segurança de URL/log ---------------- */

  const SECRET_QUERY_KEYS = /^(api[_-]?key|key|token|access[_-]?token|auth|password|secret)$/i;

  /**
   * Valida URL de webhook/integração: http(s), sem segredo na query.
   * http só é aceito para localhost/rede local (n8n self-hosted em casa).
   * -> { ok, url } | { ok:false, reason }
   */
  function validateIntegrationUrl(raw) {
    const text = String(raw || '').trim();
    if (!text) return { ok: false, reason: 'URL vazia' };
    let url;
    try { url = new URL(text); } catch { return { ok: false, reason: 'URL inválida' }; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return { ok: false, reason: 'só aceito http/https' };
    }
    const local = /^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname);
    if (url.protocol === 'http:' && !local) {
      return { ok: false, reason: 'http sem criptografia só na rede local; fora de casa use https' };
    }
    for (const key of url.searchParams.keys()) {
      if (SECRET_QUERY_KEYS.test(key)) {
        return { ok: false, reason: 'não coloque chave/token na URL (vaza em log); use o campo de token, que vai em header' };
      }
    }
    if (url.username || url.password) {
      return { ok: false, reason: 'não coloque usuário/senha na URL; use o campo de token' };
    }
    return { ok: true, url: url.toString() };
  }

  /** URL segura para mostrar/logar: sem query, sem credencial. */
  function safeUrlForLog(raw) {
    try {
      const url = new URL(String(raw || ''));
      return `${url.origin}${url.pathname}`;
    } catch {
      return '(url inválida)';
    }
  }

  function normalizeName(text) {
    return String(text || '').toLowerCase().normalize('NFD')
      .replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
  }

  /* ---------------- Status ---------------- */

  function googleReadyServices(cfg) {
    // Maps/Tradutor não entram no login OAuth: só ficam "prontos" com a
    // chave de API deles; sem ela, funcionam por link.
    return Object.entries(GOOGLE_SERVICES)
      .filter(([id, svc]) => cfg.google.services[id] && (svc.scopes || cfg.google.apiKey))
      .map(([, svc]) => svc.label);
  }

  function integrationStatus(settings) {
    const cfg = ensureIntegrations(settings && settings.integrations);
    const sp = cfg.spotify.profile;
    const gp = cfg.google.profile;
    const ready = googleReadyServices(cfg);
    return [
      {
        id: 'spotify', label: 'Spotify',
        connected: Boolean(cfg.spotify.accessToken),
        connectedAs: sp.name || sp.email || '',
        detail: cfg.spotify.accessToken
          ? `conectado${sp.name ? ` como ${sp.name}` : ''}${sp.plan ? ` (${sp.plan === 'premium' ? 'Premium' : sp.plan})` : ''}` +
            `${sp.devices.length ? ` · aparelhos: ${sp.devices.map((d) => d.name).join(', ')}` : ' · nenhum aparelho ativo agora'}`
          : cfg.spotify.clientId ? 'quase lá: toca em Conectar e entra na página oficial do Spotify'
          : 'não conectado — toca em Conectar que eu te guio no cadastro único (uma vez só)',
      },
      {
        id: 'whatsapp', label: 'WhatsApp (via n8n/webhook)',
        connected: Boolean(cfg.whatsapp.webhookUrl),
        detail: cfg.whatsapp.webhookUrl ? 'webhook configurado'
          : 'não conectado — ligação pelo seu fluxo n8n, em opções avançadas',
      },
      {
        id: 'whatsappBusiness', label: 'WhatsApp Business (via n8n/webhook)',
        connected: Boolean(cfg.whatsappBusiness.webhookUrl),
        detail: cfg.whatsappBusiness.webhookUrl ? 'webhook configurado'
          : 'não conectado — canal separado, ligação pelo fluxo n8n em opções avançadas',
      },
      {
        id: 'youtube', label: 'YouTube / YouTube Music',
        connected: Boolean(cfg.google.accessToken || cfg.google.apiKey),
        detail: (cfg.google.accessToken || cfg.google.apiKey)
          ? 'busca pela API ligada (abrir/tocar é por link)'
          : 'sem conta: busca e abertura por link público',
      },
      {
        id: 'myspoti', label: 'MySpoti',
        connected: false,
        detail: 'sem API pública — abre por link/busca no Spotify (app Android de terceiros)',
      },
      {
        id: 'google', label: 'Google (ecossistema)',
        connected: Boolean(cfg.google.accessToken),
        connectedAs: gp.name || gp.email || '',
        picture: gp.picture || '',
        detail: cfg.google.accessToken
          ? `conectado${gp.name ? ` como ${gp.name}` : ''} · ${ready.length} serviço(s) pronto(s): ${ready.join(', ')}`
          : cfg.google.clientId ? 'quase lá: toca em Conectar e entra na página oficial do Google'
          : 'não conectado — toca em Conectar que eu te guio no cadastro único (uma vez só)',
      },
      {
        id: 'webhook', label: 'Fluxos n8n/Make/Zapier',
        connected: cfg.webhookFlows.length > 0,
        detail: cfg.webhookFlows.length
          ? `${cfg.webhookFlows.length} fluxo(s): ${cfg.webhookFlows.map((f) => f.name).join(', ')}`
          : 'nenhum fluxo configurado',
      },
    ];
  }

  function statusReply(settings) {
    const lines = integrationStatus(settings)
      .map((s) => `• ${s.label}: ${s.detail}`);
    return `Integrações:\n${lines.join('\n')}\nConfigura em Ajustes → Integrações.`;
  }

  /**
   * Cartões prontos para a tela simples: status + explicação de uma frase
   * + ação principal. `advancedCollapsed: true` sempre — campo técnico
   * (Client ID, redirect, webhook, token) nasce escondido.
   */
  function connectionCards(settings) {
    const status = integrationStatus(settings);
    return SERVICE_CARDS.map((card) => {
      const st = status.find((x) => x.id === card.id) || {};
      return {
        ...card,
        connected: Boolean(st.connected),
        connectedAs: st.connectedAs || '',
        picture: st.picture || '',
        detail: st.detail || '',
        advancedCollapsed: true,
        needsSetup: Boolean(setupGuide(settings, card.id) && setupGuide(settings, card.id).needed),
        setup: setupGuide(settings, card.id),
        primaryAction: st.connected ? 'disconnect' : 'connect',
        primaryLabel: st.connected ? 'Desconectar' : card.connectLabel,
      };
    });
  }

  /** Resumo falável do que já está ligado (o "já antecipa" dele). */
  function connectionSummary(settings) {
    const cfg = ensureIntegrations(settings && settings.integrations);
    const parts = [];
    if (cfg.google.accessToken) {
      const name = cfg.google.profile.givenName || cfg.google.profile.name;
      parts.push(`Google conectado${name ? ` como ${name}` : ''}, ${googleReadyServices(cfg).length} serviço(s) pronto(s)`);
    }
    if (cfg.spotify.accessToken) {
      const name = cfg.spotify.profile.name;
      parts.push(`Spotify conectado${name ? ` como ${name}` : ''}${cfg.spotify.profile.devices.length ? `, ${cfg.spotify.profile.devices.length} aparelho(s)` : ''}`);
    }
    if (cfg.whatsapp.webhookUrl) parts.push('WhatsApp ligado');
    if (cfg.whatsappBusiness.webhookUrl) parts.push('WhatsApp Business ligado');
    if (cfg.webhookFlows.length) parts.push(`${cfg.webhookFlows.length} fluxo(s) de automação`);
    return {
      connectedCount: parts.length,
      reply: parts.length
        ? `${parts.join(' · ')}. ✔`
        : 'Nenhuma integração conectada ainda. Toca em Conectar no serviço que você quer: nesta versão de teste eu te guio num cadastro único rapidinho e depois o login é na página oficial dele — sua senha nunca passa pelo Jarvis.',
    };
  }

  /**
   * Desconectar limpa tokens e perfil coletado daquele serviço.
   * Não apaga o cadastro do app (Client ID/redirect) nem os outros
   * serviços. Devolve settings novo (não mexe no original).
   */
  function disconnectIntegration(settings, id) {
    const next = { ...(settings || {}) };
    const cfg = ensureIntegrations(next.integrations);
    const labels = {
      google: 'Google', spotify: 'Spotify', whatsapp: 'WhatsApp',
      whatsappBusiness: 'WhatsApp Business', webhook: 'Fluxos de automação',
    };
    if (id === 'google') {
      cfg.google.accessToken = '';
      cfg.google.calendarId = 'primary';
      cfg.google.profile = { ...defaultIntegrations().google.profile };
    } else if (id === 'spotify') {
      cfg.spotify.accessToken = '';
      cfg.spotify.refreshToken = '';
      cfg.spotify.deviceId = '';
      cfg.spotify.profile = { ...defaultIntegrations().spotify.profile };
    } else if (id === 'whatsapp' || id === 'whatsappBusiness') {
      cfg[id].webhookUrl = '';
      cfg[id].token = '';
    } else if (id === 'webhook') {
      cfg.webhookFlows = [];
    } else {
      return { ok: false, settings: next, reply: 'Esse serviço não tem conexão para desfazer aqui.' };
    }
    next.integrations = cfg;
    return {
      ok: true, settings: next,
      reply: `${labels[id]} desconectado. Apaguei o acesso e os dados coletados dele neste aparelho.`,
    };
  }

  /* ---------------- Webhook genérico ---------------- */

  /** Fluxos no formato do painel: uma linha "nome | url | token(opcional)". */
  function parseWebhookFlowsText(text) {
    return String(text || '').split('\n').map((line) => line.trim()).filter(Boolean)
      .map((line) => {
        const [name, url, token] = line.split('|').map((p) => (p || '').trim());
        return { name: name || '', url: url || '', token: token || '' };
      }).filter((f) => f.name && f.url);
  }

  function webhookFlowsToText(flows) {
    return (flows || []).map((f) => [f.name, f.url, f.token || ''].join(' | ').replace(/\s*\|\s*$/, '')).join('\n');
  }

  function findFlow(flows, query) {
    const q = normalizeName(query);
    if (!q) return null;
    return (flows || []).find((f) => normalizeName(f.name) === q)
      || (flows || []).find((f) => normalizeName(f.name).includes(q) || q.includes(normalizeName(f.name)))
      || null;
  }

  /**
   * Monta a requisição do webhook. Token vai em header, nunca na URL;
   * o corpo leva evento + dados + origem, sem nenhum segredo.
   */
  function buildWebhookRequest(flow, payload) {
    const check = validateIntegrationUrl(flow && flow.url);
    if (!check.ok) return { ok: false, reason: check.reason };
    const headers = { 'Content-Type': 'application/json' };
    if (flow.token) {
      headers.Authorization = `Bearer ${flow.token}`;
      headers['x-jarvis-token'] = flow.token;
    }
    return {
      ok: true,
      url: check.url,
      init: {
        method: 'POST',
        headers,
        body: JSON.stringify({
          source: 'hey-jarvis',
          flow: flow.name,
          sentAt: new Date().toISOString(),
          ...(payload || {}),
        }),
      },
    };
  }

  async function postJson(fetchImpl, url, init) {
    const f = getFetch(fetchImpl);
    if (!f) return { ok: false, status: null, reply: 'Sem rede neste ambiente.' };
    let res;
    try {
      res = await f(url, init);
    } catch {
      return { ok: false, status: null, reply: 'Não consegui falar com o serviço — parece que estou sem internet.' };
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { ok: Boolean(res && res.ok), status: res ? res.status : null, data };
  }

  async function triggerWebhookFlow(flow, payload, fetchImpl) {
    const built = buildWebhookRequest(flow, payload);
    if (!built.ok) {
      return { ok: false, reply: `Não disparei o fluxo "${flow && flow.name}": ${built.reason}.` };
    }
    const r = await postJson(fetchImpl, built.url, built.init);
    if (!r.ok) {
      return {
        ok: false, status: r.status,
        reply: r.reply || `O fluxo "${flow.name}" respondeu HTTP ${r.status}. Confere se ele está ativo no n8n/Make/Zapier.`,
      };
    }
    const extra = r.data && (r.data.message || r.data.reply);
    return { ok: true, status: r.status, data: r.data, reply: extra ? String(extra) : `Fluxo "${flow.name}" disparado. ✔` };
  }

  /* ---------------- WhatsApp via webhook/n8n ---------------- */

  /** Link wa.me de reserva (abre a conversa; quem envia é você). */
  function whatsAppLink(to, message) {
    const digits = String(to || '').replace(/\D/g, '');
    if (digits.length < 10) return null;
    return `https://wa.me/${digits}?text=${encodeURIComponent(message || '')}`;
  }

  async function sendWhatsApp(cfg, to, message, fetchImpl, channel) {
    const isBusiness = channel === 'business';
    const whatsapp = (cfg && (isBusiness ? cfg.whatsappBusiness : cfg.whatsapp)) || {};
    const label = isBusiness ? 'WhatsApp Business' : 'WhatsApp';
    if (!whatsapp.webhookUrl) {
      const link = whatsAppLink(to, message);
      return {
        ok: false, needsConnection: true, link,
        reply: `O ${label} ainda não está conectado ao Jarvis: falta a URL do webhook do seu fluxo n8n ` +
          '(Ajustes → Integrações). Não enviei nada.' +
          (link ? ' Deixei o link da conversa pronto no painel para você enviar com um toque.' : ''),
      };
    }
    return triggerWebhookFlow(
      { name: isBusiness ? 'whatsapp-business' : 'whatsapp', url: whatsapp.webhookUrl, token: whatsapp.token },
      { channel: isBusiness ? 'whatsapp-business' : 'whatsapp', to: String(to || ''), message: String(message || '') },
      fetchImpl,
    ).then((r) => ({
      ...r,
      reply: r.ok ? `Mensagem enviada no ${label} para ${to}. ✔` : r.reply,
    }));
  }

  /* ---------------- Spotify (OAuth PKCE + Web API) ---------------- */

  function buildSpotifyAuthUrl(cfg, pkce) {
    const spotify = cfg || {};
    const params = new URLSearchParams({
      client_id: spotify.clientId || '',
      response_type: 'code',
      redirect_uri: spotify.redirectUri || '',
      scope: SPOTIFY.scopes,
      code_challenge_method: 'S256',
      code_challenge: (pkce && pkce.codeChallenge) || '',
    });
    if (pkce && pkce.state) params.set('state', pkce.state);
    return `${SPOTIFY.authUrl}?${params}`;
  }

  /** PKCE: verifier aleatório + challenge SHA-256 (Web Crypto; navegador/Electron/Node 20+). */
  async function createPkcePair(cryptoImpl) {
    const c = cryptoImpl || (typeof crypto !== 'undefined' ? crypto : null);
    if (!c || !c.getRandomValues || !c.subtle) throw new Error('Web Crypto indisponível neste ambiente');
    const bytes = new Uint8Array(32);
    c.getRandomValues(bytes);
    const b64url = (buf) => {
      const arr = new Uint8Array(buf);
      let bin = '';
      arr.forEach((b) => { bin += String.fromCharCode(b); });
      const b64 = typeof Buffer !== 'undefined'
        ? Buffer.from(arr).toString('base64') : btoa(bin);
      return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };
    const codeVerifier = b64url(bytes);
    const digest = await c.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
    return { codeVerifier, codeChallenge: b64url(digest) };
  }

  /** Troca o código do OAuth por tokens (PKCE: sem client secret). */
  async function exchangeSpotifyCode(cfg, code, codeVerifier, fetchImpl) {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: String(code || ''),
      redirect_uri: (cfg && cfg.redirectUri) || '',
      client_id: (cfg && cfg.clientId) || '',
      code_verifier: String(codeVerifier || ''),
    });
    const r = await postJson(fetchImpl, SPOTIFY.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!r.ok || !r.data || !r.data.access_token) {
      return { ok: false, status: r.status, reply: 'O Spotify não aceitou a autorização. Confere Client ID, redirect URI e tenta de novo.' };
    }
    return {
      ok: true,
      accessToken: r.data.access_token,
      refreshToken: r.data.refresh_token || '',
      expiresIn: r.data.expires_in || null,
      reply: 'Spotify conectado. ✔ Agora "toca sertanejo" toca de verdade.',
    };
  }

  async function refreshSpotifyToken(cfg, fetchImpl) {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: (cfg && cfg.refreshToken) || '',
      client_id: (cfg && cfg.clientId) || '',
    });
    const r = await postJson(fetchImpl, SPOTIFY.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!r.ok || !r.data || !r.data.access_token) {
      return { ok: false, status: r.status, reply: 'Não consegui renovar o acesso ao Spotify; autoriza de novo em Ajustes → Integrações.' };
    }
    return { ok: true, accessToken: r.data.access_token, refreshToken: r.data.refresh_token || cfg.refreshToken || '' };
  }

  /**
   * Provedor Spotify para a camada de música (media.js): mesma interface
   * { configured, play, pause, next, previous }. Token lido a cada chamada
   * (getAccessToken), sempre em header. Play busca a faixa/playlist e
   * manda tocar; sem aparelho ativo, o Spotify responde 404 e a gente
   * explica em português em vez de fingir que tocou.
   */
  function createSpotifyProvider(options) {
    const opts = options || {};
    const read = (v) => (typeof v === 'function' ? v() : v);
    const token = () => String(read(opts.getAccessToken) || '').trim();

    async function api(path, init) {
      const f = getFetch(opts.fetchImpl);
      if (!f) throw Object.assign(new Error('sem rede'), { code: 'network' });
      let res;
      try {
        res = await f(`${SPOTIFY.apiBase}${path}`, {
          ...(init || {}),
          headers: {
            Authorization: `Bearer ${token()}`,
            'Content-Type': 'application/json',
            ...((init && init.headers) || {}),
          },
        });
      } catch {
        throw Object.assign(new Error('sem internet para falar com o Spotify'), { code: 'network' });
      }
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) {
        const detail = data && data.error && data.error.message ? String(data.error.message) : '';
        throw Object.assign(new Error(detail || `Spotify respondeu HTTP ${res.status}`), { status: res.status });
      }
      return data;
    }

    function deviceQuery() {
      const deviceId = String(read(opts.getDeviceId) || '').trim();
      return deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    }

    return {
      get configured() { return token().length > 0; },
      async play(query) {
        const q = String(query || '').trim();
        if (!q) throw new Error('diz o que tocar');
        const search = await api(`/search?q=${encodeURIComponent(q)}&type=track,playlist&limit=1&market=BR`);
        const track = search && search.tracks && search.tracks.items && search.tracks.items[0];
        const playlist = search && search.playlists && search.playlists.items && search.playlists.items[0];
        const body = track ? { uris: [track.uri] }
          : playlist ? { context_uri: playlist.uri } : null;
        if (!body) throw Object.assign(new Error(`não achei "${q}" no Spotify`), { code: 'not-found' });
        await api(`/me/player/play${deviceQuery()}`, { method: 'PUT', body: JSON.stringify(body) });
        return {
          title: track ? track.name : playlist.name,
          artist: track && track.artists && track.artists[0] ? track.artists[0].name : 'Spotify',
        };
      },
      async pause() { await api(`/me/player/pause${deviceQuery()}`, { method: 'PUT' }); },
      async next() { await api(`/me/player/next${deviceQuery()}`, { method: 'POST' }); },
      async previous() { await api(`/me/player/previous${deviceQuery()}`, { method: 'POST' }); },
    };
  }

  /** Traduz erro do Spotify para frase falável (sem vazar token nem URL). */
  function spotifyErrorReply(error) {
    if (!error) return 'O Spotify não respondeu agora.';
    if (error.status === 401) return 'O acesso ao Spotify venceu. Autoriza de novo em Ajustes → Integrações.';
    if (error.status === 403) return 'O Spotify recusou: tocar por comando exige conta Premium.';
    if (error.status === 404) return 'Não achei aparelho ativo no Spotify. Abre o app do Spotify no celular/PC/TV e pede de novo.';
    if (error.status === 429) return 'O Spotify pediu uma pausa (limite de chamadas). Tenta de novo em instantes.';
    if (error.code === 'not-found') return error.message;
    if (error.code === 'network') return 'Sem internet para falar com o Spotify. Os comandos locais continuam funcionando.';
    return 'O Spotify não respondeu agora. Os comandos locais continuam funcionando.';
  }

  /* ---------------- Google Agenda / Drive ---------------- */

  function googleScopes(cfg) {
    const services = { ...defaultIntegrations().google.services, ...((cfg && cfg.services) || {}) };
    // openid/email/profile: coleta automática de nome, e-mail e foto
    // logo após o login, para mostrar "conectado como quem".
    const scopes = ['openid', 'email', 'profile'];
    for (const [id, svc] of Object.entries(GOOGLE_SERVICES)) {
      if (services[id] && svc.scopes) scopes.push(svc.scopes);
    }
    // Listar os calendários dele (coleta automática) pede leitura da lista.
    if (services.calendar) scopes.push('https://www.googleapis.com/auth/calendar.readonly');
    return [...new Set(scopes.join(' ').split(' '))].join(' ');
  }

  function buildGoogleAuthUrl(cfg) {
    const google = cfg || {};
    const params = new URLSearchParams({
      client_id: google.clientId || '',
      redirect_uri: google.redirectUri || '',
      response_type: 'token',
      scope: googleScopes(google),
      include_granted_scopes: 'true',
      prompt: 'consent',
    });
    return `${GOOGLE.authUrl}?${params}`;
  }

  function googleNotConnected() {
    return {
      ok: false, needsConnection: true,
      reply: 'O Google ainda não está conectado ao Jarvis. Toca em Conectar em Ajustes → Integrações e entra na página oficial do Google — sua senha nunca passa por aqui. Não busquei nem alterei nada.',
    };
  }

  async function googleApi(cfg, url, init, fetchImpl) {
    const accessToken = String((cfg && cfg.accessToken) || '').trim();
    if (!accessToken) return googleNotConnected();
    const f = getFetch(fetchImpl);
    if (!f) return { ok: false, reply: 'Sem rede neste ambiente.' };
    let res;
    try {
      res = await f(url, {
        ...(init || {}),
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          ...((init && init.headers) || {}),
        },
      });
    } catch {
      return { ok: false, reply: 'Não consegui falar com o Google — parece que estou sem internet.' };
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) {
      return {
        ok: false, status: res.status,
        reply: res.status === 401
          ? 'O acesso ao Google venceu. Autoriza de novo em Ajustes → Integrações.'
          : `O Google respondeu HTTP ${res.status}.`,
      };
    }
    return { ok: true, status: res.status, data };
  }

  /* -------- Coleta automática pós-login (o "já antecipa") --------
   * Depois que ele autoriza na página oficial, o Jarvis busca sozinho
   * quem ele é e o que já dá para deixar pronto — ele não digita nada.
   * Falha parcial não derruba a conexão: o que vier, entra; o resto fica.
   */
  async function fetchGoogleProfile(cfg, fetchImpl) {
    const profile = { ...defaultIntegrations().google.profile };
    const me = await googleApi(cfg, GOOGLE.userinfoUrl, null, fetchImpl);
    if (!me.ok) return { ok: false, status: me.status, reply: me.reply, profile };
    const d = me.data || {};
    profile.name = String(d.name || '');
    profile.givenName = String(d.given_name || (profile.name.split(' ')[0] || ''));
    profile.email = String(d.email || '');
    profile.picture = String(d.picture || '');
    // Cidade (best effort): endereço do perfil de contatos, se autorizado.
    const services = { ...defaultIntegrations().google.services, ...((cfg && cfg.services) || {}) };
    if (services.contacts) {
      const person = await googleApi(
        cfg, `${GOOGLE.peopleBase}/people/me?personFields=addresses`, null, fetchImpl);
      const addr = person.ok && person.data && person.data.addresses && person.data.addresses[0];
      if (addr && addr.city) profile.city = String(addr.city);
    }
    // Calendários dele, para já deixar o principal escolhido.
    if (services.calendar) {
      const list = await googleApi(
        cfg, `${GOOGLE.calendarBase}/users/me/calendarList`, null, fetchImpl);
      const items = list.ok && list.data && Array.isArray(list.data.items) ? list.data.items : [];
      profile.calendars = items.map((c) => ({
        id: String(c.id || ''), summary: String(c.summary || ''), primary: Boolean(c.primary),
      })).filter((c) => c.id);
    }
    return { ok: true, profile };
  }

  /** Aplica o perfil coletado nos Ajustes (settings novo, sem mutar o antigo). */
  function applyGoogleConnection(settings, profile) {
    const next = { ...(settings || {}) };
    const cfg = ensureIntegrations(next.integrations);
    cfg.google.profile = { ...defaultIntegrations().google.profile, ...(profile || {}) };
    const primary = cfg.google.profile.calendars.find((c) => c.primary)
      || cfg.google.profile.calendars[0];
    if (primary) cfg.google.calendarId = primary.id;
    next.integrations = cfg;
    // Preenche sozinho o que dá: nome de tratamento e cidade do clima.
    const given = cfg.google.profile.givenName || cfg.google.profile.name.split(' ')[0];
    if (given && (!next.userName || next.userName === '')) next.userName = given;
    if (cfg.google.profile.city) next.weatherCity = cfg.google.profile.city;
    const ready = googleReadyServices(cfg);
    const who = cfg.google.profile.name || cfg.google.profile.email;
    return {
      ok: true, settings: next, servicesReady: ready,
      reply: `Google conectado${who ? ` como ${who}` : ''} — ${ready.length} serviço(s) pronto(s): ${ready.join(', ')}. ✔` +
        (cfg.google.profile.calendars.length
          ? ` Achei ${cfg.google.profile.calendars.length} calendário(s) e já deixei o principal escolhido.` : ''),
    };
  }

  /** Pós-login Google: busca perfil/calendários e deixa tudo pronto. */
  async function connectGoogle(settings, fetchImpl) {
    const cfg = ensureIntegrations(settings && settings.integrations).google;
    if (!cfg.accessToken) return { ok: false, needsConnection: true, reply: googleNotConnected().reply };
    const fetched = await fetchGoogleProfile(cfg, fetchImpl);
    if (!fetched.ok) {
      return {
        ok: false, status: fetched.status,
        reply: `${fetched.reply} O login ficou guardado; toca em Atualizar informações para eu tentar coletar de novo.`,
      };
    }
    return applyGoogleConnection(settings, fetched.profile);
  }

  async function fetchSpotifyProfile(cfg, fetchImpl) {
    const profile = { ...defaultIntegrations().spotify.profile };
    const token = String((cfg && cfg.accessToken) || '').trim();
    if (!token) return { ok: false, needsConnection: true, reply: 'Spotify não conectado.', profile };
    const f = getFetch(fetchImpl);
    if (!f) return { ok: false, reply: 'Sem rede neste ambiente.', profile };
    const get = async (path) => {
      let res;
      try {
        res = await f(`${SPOTIFY.apiBase}${path}`, { headers: { Authorization: `Bearer ${token}` } });
      } catch { return { ok: false, network: true }; }
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      return { ok: Boolean(res && res.ok), status: res ? res.status : null, data };
    };
    const me = await get('/me');
    if (!me.ok) {
      return {
        ok: false, status: me.status, profile,
        reply: me.network
          ? 'Sem internet para falar com o Spotify.'
          : spotifyErrorReply({ status: me.status }),
      };
    }
    const d = me.data || {};
    profile.name = String(d.display_name || '');
    profile.email = String(d.email || '');
    profile.plan = String(d.product || '');
    profile.country = String(d.country || '');
    const devices = await get('/me/player/devices');
    const items = devices.ok && devices.data && Array.isArray(devices.data.devices)
      ? devices.data.devices : [];
    profile.devices = items.map((dev) => ({
      id: String(dev.id || ''), name: String(dev.name || 'Aparelho'),
      type: String(dev.type || ''), isActive: Boolean(dev.is_active),
    })).filter((dev) => dev.id);
    return { ok: true, profile };
  }

  function applySpotifyConnection(settings, profile) {
    const next = { ...(settings || {}) };
    const cfg = ensureIntegrations(next.integrations);
    cfg.spotify.profile = { ...defaultIntegrations().spotify.profile, ...(profile || {}) };
    const device = cfg.spotify.profile.devices.find((d) => d.isActive)
      || cfg.spotify.profile.devices[0];
    if (device) cfg.spotify.deviceId = device.id;
    // Sugestão automática: quem conectou o Spotify, toca por ele.
    cfg.music.preferredSource = 'spotify';
    next.integrations = cfg;
    const who = cfg.spotify.profile.name || cfg.spotify.profile.email;
    const plan = cfg.spotify.profile.plan === 'premium' ? 'Premium' : cfg.spotify.profile.plan;
    return {
      ok: true, settings: next,
      reply: `Spotify conectado${who ? ` como ${who}` : ''}${plan ? ` (${plan})` : ''}. ✔` +
        (cfg.spotify.profile.devices.length
          ? ` Aparelhos prontos: ${cfg.spotify.profile.devices.map((d) => d.name).join(', ')}.`
          : ' Abre o Spotify no celular, PC ou TV que eu já deixo o aparelho pronto.') +
        (cfg.spotify.profile.plan && cfg.spotify.profile.plan !== 'premium'
          ? ' Aviso: tocar por comando exige Premium; sem ele eu deixo a busca pronta.' : ''),
    };
  }

  /** Pós-login Spotify: busca nome/plano/aparelhos e deixa tudo pronto. */
  async function connectSpotify(settings, fetchImpl) {
    const cfg = ensureIntegrations(settings && settings.integrations).spotify;
    if (!cfg.accessToken) return { ok: false, needsConnection: true, reply: 'Spotify não conectado.' };
    const fetched = await fetchSpotifyProfile(cfg, fetchImpl);
    if (!fetched.ok) {
      return {
        ok: false, status: fetched.status,
        reply: `${fetched.reply} O login ficou guardado; toca em Atualizar informações para eu tentar coletar de novo.`,
      };
    }
    return applySpotifyConnection(settings, fetched.profile);
  }

  function fmtEventWhen(start, now) {
    const when = start && (start.dateTime || start.date);
    if (!when) return '';
    const d = new Date(when);
    if (Number.isNaN(d.getTime())) return String(when);
    const today = new Date(now || Date.now());
    const sameDay = d.toDateString() === today.toDateString();
    const tomorrow = new Date(today.getTime() + 24 * 3600 * 1000).toDateString() === d.toDateString();
    const day = sameDay ? 'hoje' : tomorrow ? 'amanhã'
      : d.toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' });
    if (!start.dateTime) return day;
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${day} às ${hh}h${mm === '00' ? '' : mm}`;
  }

  async function listCalendarEvents(cfg, options) {
    const opts = options || {};
    const now = opts.now || Date.now();
    const calendarId = encodeURIComponent((cfg && cfg.calendarId) || 'primary');
    const params = new URLSearchParams({
      timeMin: new Date(now).toISOString(),
      maxResults: String(opts.limit || 5),
      singleEvents: 'true',
      orderBy: 'startTime',
    });
    const r = await googleApi(cfg, `${GOOGLE.calendarBase}/calendars/${calendarId}/events?${params}`, null, opts.fetchImpl);
    if (!r.ok) return r;
    const items = (r.data && r.data.items) || [];
    if (!items.length) return { ok: true, events: [], reply: 'Sua agenda está livre nos próximos dias. ✔' };
    const lines = items.map((e) => `• ${e.summary || '(sem título)'} — ${fmtEventWhen(e.start, now)}`);
    return { ok: true, events: items, reply: `Próximos compromissos:\n${lines.join('\n')}` };
  }

  async function createCalendarEvent(cfg, event, fetchImpl) {
    const calendarId = encodeURIComponent((cfg && cfg.calendarId) || 'primary');
    const start = new Date(event.at);
    const end = new Date(event.at + (event.durationMinutes || 60) * 60 * 1000);
    const r = await googleApi(cfg, `${GOOGLE.calendarBase}/calendars/${calendarId}/events`, {
      method: 'POST',
      body: JSON.stringify({
        summary: String(event.title || 'Compromisso'),
        start: { dateTime: start.toISOString() },
        end: { dateTime: end.toISOString() },
      }),
    }, fetchImpl);
    if (!r.ok) return r;
    return {
      ok: true, event: r.data,
      reply: `Evento criado na agenda: "${event.title}" ${fmtEventWhen({ dateTime: start.toISOString() })}. ✔`,
    };
  }

  async function searchDriveFiles(cfg, query, options) {
    const opts = options || {};
    const q = String(query || '').replace(/'/g, "\\'");
    const params = new URLSearchParams({
      q: `name contains '${q}' and trashed = false`,
      pageSize: String(opts.limit || 5),
      fields: 'files(id,name,mimeType,modifiedTime,webViewLink)',
      orderBy: 'modifiedTime desc',
    });
    const r = await googleApi(cfg, `${GOOGLE.driveBase}/files?${params}`, null, opts.fetchImpl);
    if (!r.ok) return r;
    const files = (r.data && r.data.files) || [];
    if (!files.length) return { ok: true, files: [], reply: `Não achei nada no Drive com "${query}".` };
    const lines = files.map((f) => `• ${f.name}`);
    return { ok: true, files, reply: `Achei no Drive:\n${lines.join('\n')}` };
  }


  /* ---------------- Ecossistema Google + YouTube + fontes de música ----------------
   * Honestidade de API: YouTube Music NÃO tem API pública de reprodução;
   * busca/abertura é por link (music.youtube.com). YouTube Data API busca
   * vídeos/canais e lista inscrições (cota gratuita diária). MySpoti é app
   * Android de terceiros sem API: só link/busca, com aviso de termos.
   * Fotos: Library API hoje é bem restrita (basicamente conteúdo do app).
   * Maps Directions e Tradutor usam chave de API (campo local, header
   * quando a API aceita; Directions só aceita na query — nunca logamos URL).
   */
  function serviceOff(cfg, id) {
    const services = { ...defaultIntegrations().google.services, ...((cfg && cfg.services) || {}) };
    return services[id] === false
      ? { ok: false, reply: `${GOOGLE_SERVICES[id].label} está desligado em Ajustes → Integrações.` } : null;
  }
  function headerOf(headers, name) {
    const h = headers || [];
    const found = h.find((x) => String(x.name).toLowerCase() === name);
    return found ? found.value : '';
  }
  async function listUnreadEmails(cfg, options) {
    const opts = options || {};
    const off = serviceOff(cfg, 'gmail'); if (off) return off;
    const list = await googleApi(cfg, `${GOOGLE.gmailBase}/users/me/messages?q=${encodeURIComponent('is:unread in:inbox')}&maxResults=${opts.limit || 5}`, null, opts.fetchImpl);
    if (!list.ok) return list;
    const ids = ((list.data && list.data.messages) || []).map((m) => m.id);
    if (!ids.length) return { ok: true, emails: [], reply: 'Nenhum e-mail não lido na caixa de entrada. ✔' };
    const emails = [];
    for (const id of ids) {
      const r = await googleApi(cfg, `${GOOGLE.gmailBase}/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`, null, opts.fetchImpl);
      if (r.ok && r.data) {
        const headers = r.data.payload && r.data.payload.headers;
        emails.push({ id, from: headerOf(headers, 'from'), subject: headerOf(headers, 'subject'), snippet: r.data.snippet || '' });
      }
    }
    const lines = emails.map((e) => `• ${e.subject || '(sem assunto)'} — ${e.from}`);
    return { ok: true, emails, reply: `${emails.length} e-mail(s) não lido(s):\n${lines.join('\n')}` };
  }
  function base64Url(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = ''; bytes.forEach((b) => { bin += String.fromCharCode(b); });
    const b64 = typeof Buffer !== 'undefined' ? Buffer.from(bytes).toString('base64') : btoa(bin);
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function sendEmail(cfg, email, fetchImpl) {
    const off = serviceOff(cfg, 'gmail'); if (off) return off;
    const raw = base64Url(`To: ${email.to}\r\nSubject: ${email.subject || '(sem assunto)'}\r\nContent-Type: text/plain; charset="UTF-8"\r\n\r\n${email.body || ''}`);
    const r = await googleApi(cfg, `${GOOGLE.gmailBase}/users/me/messages/send`, { method: 'POST', body: JSON.stringify({ raw }) }, fetchImpl);
    if (!r.ok) return r;
    return { ok: true, reply: `E-mail enviado para ${email.to}. ✔` };
  }
  async function searchDriveByType(cfg, query, mimeType, label, options) {
    const opts = options || {};
    const q = String(query || '').replace(/'/g, "\\'");
    const params = new URLSearchParams({
      q: `mimeType = '${mimeType}' and name contains '${q}' and trashed = false`,
      pageSize: String(opts.limit || 5), fields: 'files(id,name,modifiedTime,webViewLink)', orderBy: 'modifiedTime desc',
    });
    const r = await googleApi(cfg, `${GOOGLE.driveBase}/files?${params}`, null, opts.fetchImpl);
    if (!r.ok) return r;
    const files = (r.data && r.data.files) || [];
    if (!files.length) return { ok: true, files: [], reply: `Não achei ${label} com "${query}".` };
    return { ok: true, files, reply: `Achei em ${label}:\n${files.map((f) => `• ${f.name}`).join('\n')}` };
  }
  async function listRecentPhotos(cfg, options) {
    const opts = options || {};
    const off = serviceOff(cfg, 'photos'); if (off) return off;
    const r = await googleApi(cfg, `${GOOGLE.photosBase}/mediaItems?pageSize=${opts.limit || 5}`, null, opts.fetchImpl);
    if (!r.ok) return { ...r, reply: `${r.reply} (A API do Google Fotos hoje é bem restrita: em geral só enxerga o que o próprio app criou.)` };
    const items = (r.data && r.data.mediaItems) || [];
    if (!items.length) return { ok: true, photos: [], reply: 'A API do Google Fotos não devolveu fotos (ela é restrita ao conteúdo do app). Abre o Google Fotos para ver tudo.' };
    return { ok: true, photos: items, reply: `Fotos recentes visíveis pela API:\n${items.map((i) => `• ${i.filename || i.id}`).join('\n')}` };
  }
  async function searchContact(cfg, query, options) {
    const opts = options || {};
    const off = serviceOff(cfg, 'contacts'); if (off) return off;
    const params = new URLSearchParams({ query: String(query || ''), readMask: 'names,phoneNumbers,emailAddresses', pageSize: '5' });
    const r = await googleApi(cfg, `${GOOGLE.peopleBase}/people:searchContacts?${params}`, null, opts.fetchImpl);
    if (!r.ok) return r;
    const results = (r.data && r.data.results) || [];
    if (!results.length) return { ok: true, contacts: [], reply: `Não achei contato com "${query}".` };
    const contacts = results.map(({ person }) => ({
      name: person.names && person.names[0] ? person.names[0].displayName : '(sem nome)',
      phones: (person.phoneNumbers || []).map((p) => p.value),
    }));
    const lines = contacts.map((c) => `• ${c.name}${c.phones.length ? ` — ${c.phones.join(', ')}` : ' (sem telefone)'}`);
    return { ok: true, contacts, reply: `Contatos:\n${lines.join('\n')}` };
  }
  function youtubeSearchUrl(query) { return `https://www.youtube.com/results?search_query=${encodeURIComponent(query || '')}`; }
  function youtubeMusicSearchUrl(query) { return `https://music.youtube.com/search?q=${encodeURIComponent(query || '')}`; }
  async function searchYouTube(cfg, query, options) {
    const opts = options || {};
    const link = youtubeSearchUrl(query);
    const hasAuth = Boolean(cfg && (cfg.accessToken || cfg.apiKey));
    if (!hasAuth) {
      return { ok: true, needsConnection: true, link, reply: `Preparei a busca "${query}" no YouTube (link no painel). Com a conta Google conectada eu listo os vídeos aqui e abro o primeiro.` };
    }
    const params = new URLSearchParams({ part: 'snippet', q: String(query || ''), type: 'video', maxResults: String(opts.limit || 5) });
    let r;
    if (cfg.accessToken) r = await googleApi(cfg, `${GOOGLE.youtubeBase}/search?${params}`, null, opts.fetchImpl);
    else {
      const f = getFetch(opts.fetchImpl);
      if (!f) return { ok: false, reply: 'Sem rede neste ambiente.', link };
      let res; try { res = await f(`${GOOGLE.youtubeBase}/search?${params}`, { headers: { 'x-goog-api-key': cfg.apiKey } }); }
      catch { return { ok: false, reply: 'Não consegui falar com o YouTube — parece que estou sem internet.', link }; }
      let data = null; try { data = await res.json(); } catch { data = null; }
      r = res.ok ? { ok: true, data } : { ok: false, status: res.status, reply: `O YouTube respondeu HTTP ${res.status} (cota/chave?). Deixei o link da busca no painel.` };
    }
    if (!r.ok) return { ...r, link };
    const items = ((r.data && r.data.items) || []).filter((i) => i.id && i.id.videoId);
    if (!items.length) return { ok: true, videos: [], link, reply: `Não achei vídeo com "${query}" no YouTube.` };
    const videos = items.map((i) => ({ id: i.id.videoId, title: i.snippet.title, channel: i.snippet.channelTitle, url: `https://www.youtube.com/watch?v=${i.id.videoId}` }));
    return { ok: true, videos, link: videos[0].url, reply: `No YouTube:\n${videos.map((v) => `• ${v.title} — ${v.channel}`).join('\n')}\nDeixei o primeiro pronto para abrir no painel.` };
  }
  async function listYouTubeSubscriptions(cfg, options) {
    const opts = options || {};
    const off = serviceOff(cfg, 'youtube'); if (off) return off;
    const r = await googleApi(cfg, `${GOOGLE.youtubeBase}/subscriptions?part=snippet&mine=true&maxResults=${opts.limit || 10}`, null, opts.fetchImpl);
    if (!r.ok) return r;
    const items = (r.data && r.data.items) || [];
    if (!items.length) return { ok: true, channels: [], reply: 'Nenhuma inscrição encontrada na sua conta do YouTube.' };
    const channels = items.map((i) => i.snippet.title);
    return { ok: true, channels, reply: `Seus canais inscritos:\n${channels.map((c) => `• ${c}`).join('\n')}` };
  }
  async function routeTime(cfg, destination, options) {
    const opts = options || {};
    const off = serviceOff(cfg, 'maps'); if (off) return off;
    const link = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination || '')}`;
    if (!cfg || !cfg.apiKey) {
      return { ok: true, needsConnection: true, link, reply: `Preparei a rota para "${destination}" no Google Maps (link no painel). Para eu falar o tempo de viagem, cadastra a chave de API do Google em Ajustes → Integrações.` };
    }
    const params = new URLSearchParams({ origin: opts.origin || '', destination: String(destination || ''), mode: 'driving', language: 'pt-BR', key: cfg.apiKey });
    if (!opts.origin) params.delete('origin');
    const f = getFetch(opts.fetchImpl);
    if (!f) return { ok: false, reply: 'Sem rede neste ambiente.', link };
    let res; try { res = await f(`${GOOGLE.directionsBase}?${params}`); }
    catch { return { ok: false, reply: 'Não consegui falar com o Google Maps — parece que estou sem internet.', link }; }
    let data = null; try { data = await res.json(); } catch { data = null; }
    const leg = data && data.routes && data.routes[0] && data.routes[0].legs && data.routes[0].legs[0];
    if (!leg) return { ok: false, link, reply: `O Maps não achou rota para "${destination}" agora. Deixei o link no painel.` };
    return { ok: true, link, reply: `Para ${leg.end_address}: ${leg.duration.text} de carro (${leg.distance.text}). Rota pronta no painel.` };
  }
  const LANGS = { ingles: 'en', espanhol: 'es', frances: 'fr', alemao: 'de', italiano: 'it', japones: 'ja', portugues: 'pt' };
  async function translateText(cfg, text, targetLang, options) {
    const opts = options || {};
    const off = serviceOff(cfg, 'translate'); if (off) return off;
    const target = LANGS[normalizeName(targetLang)] || String(targetLang || 'en').slice(0, 5);
    const link = `https://translate.google.com/?sl=auto&tl=${target}&text=${encodeURIComponent(text || '')}&op=translate`;
    if (!cfg || !cfg.apiKey) {
      return { ok: true, needsConnection: true, link, reply: `Preparei a tradução no Google Tradutor (link no painel). Para eu traduzir falando aqui, cadastra a chave de API do Google em Ajustes → Integrações.` };
    }
    const f = getFetch(opts.fetchImpl);
    if (!f) return { ok: false, reply: 'Sem rede neste ambiente.', link };
    let res;
    try {
      res = await f(GOOGLE.translateBase, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
        body: JSON.stringify({ q: String(text || ''), target, format: 'text' }),
      });
    } catch { return { ok: false, reply: 'Não consegui falar com o Tradutor — parece que estou sem internet.', link }; }
    let data = null; try { data = await res.json(); } catch { data = null; }
    const translated = data && data.data && data.data.translations && data.data.translations[0]
      ? data.data.translations[0].translatedText : null;
    if (!translated) return { ok: false, link, reply: 'O Tradutor não respondeu agora. Deixei o link no painel.' };
    return { ok: true, link, reply: `Tradução: "${translated}"` };
  }
  /** "toca X" fora do Spotify: link pronto + honestidade sobre cada fonte. */
  function musicSourceAction(source, query) {
    const q = String(query || '').trim();
    switch (source) {
      case 'youtube-music':
        return { ok: true, source, link: youtubeMusicSearchUrl(q), reply: `Preparei "${q}" no YouTube Music (link no painel). O YouTube Music não tem API pública de reprodução, então quem dá o play é você com um toque — ou conecta o Spotify para eu tocar por voz.` };
      case 'youtube':
        return { ok: true, source, link: youtubeSearchUrl(q), reply: `Preparei "${q}" no YouTube (link no painel para abrir).` };
      case 'myspoti':
        return { ok: true, source, link: `https://open.spotify.com/search/${encodeURIComponent(q)}`, reply: `O MySpoti é um app Android de terceiros, sem API pública — não consigo comandar ele daqui. Deixei a busca de "${q}" pronta para abrir no Spotify/MySpoti. Aviso honesto: bloquear anúncios vai contra os termos do Spotify e pode suspender a conta; usa por sua conta e risco.` };
      default:
        return { ok: false, source: 'spotify', link: null, reply: null };
    }
  }

  /* ---------------- Hub: intenções -> conectores, com confirmação ---------------- */

  /**
   * createIntegrationHub({ getSettings, fetchImpl })
   * handle(result) -> { handled, reply, pending } | { handled:false }
   * Ação para terceiro volta com pending + pergunta de confirmação;
   * confirm(pending) executa; nada é enviado antes do "confirma".
   */
  function createIntegrationHub(options) {
    const opts = options || {};
    const settings = () => (typeof opts.getSettings === 'function' ? opts.getSettings() : opts.settings) || {};
    const cfg = () => ensureIntegrations(settings().integrations);
    const fetchImpl = opts.fetchImpl;

    async function handle(result) {
      const p = (result && result.params) || {};
      switch (result && result.intent) {
        case 'integration.status':
          return { handled: true, reply: statusReply(settings()), pending: null };
        case 'spotify.status': {
          const s = integrationStatus(settings()).find((x) => x.id === 'spotify');
          return {
            handled: true, pending: null,
            reply: s.connected
              ? 'Spotify conectado. ✔ Pede "toca sertanejo" que eu toco de verdade (precisa de aparelho ativo e Premium).'
              : `Spotify ${s.detail}. Configura em Ajustes → Integrações.`,
          };
        }
        case 'whatsapp.send': {
          const to = String(p.to || cfg().whatsapp.defaultTo || '').trim();
          const message = String(p.message || '').trim();
          if (!to || !message) {
            return {
              handled: true, pending: null,
              reply: 'Me diz para quem e o quê: "manda no WhatsApp para o João dizendo que chego às quinze".',
            };
          }
          return {
            handled: true,
            pending: { kind: 'integration.whatsapp', to, message, channel: p.channel === 'business' ? 'business' : 'personal' },
            reply: `Enviar no ${p.channel === 'business' ? 'WhatsApp Business' : 'WhatsApp'} para ${to}: "${message}"? Diz "confirma" para enviar ou "cancela".`,
          };
        }
        case 'webhook.trigger': {
          const flows = cfg().webhookFlows;
          if (!flows.length) {
            return {
              handled: true, pending: null,
              reply: 'Nenhum fluxo configurado ainda. Em Ajustes → Integrações, cadastra nome e URL do webhook (n8n/Make/Zapier). Não disparei nada.',
            };
          }
          const flow = findFlow(flows, p.flow);
          if (!flow) {
            return {
              handled: true, pending: null,
              reply: `Não achei o fluxo "${p.flow}". Fluxos cadastrados: ${flows.map((f) => f.name).join(', ')}.`,
            };
          }
          return {
            handled: true,
            pending: { kind: 'integration.webhook', flowName: flow.name },
            reply: `Disparar o fluxo "${flow.name}"? Diz "confirma" para disparar ou "cancela".`,
          };
        }
        case 'calendar.list': {
          const r = await listCalendarEvents(cfg().google, { fetchImpl });
          return { handled: true, reply: r.reply, pending: null };
        }
        case 'calendar.create': {
          const title = String(p.title || '').trim();
          if (!title || !p.at) {
            return {
              handled: true, pending: null,
              reply: 'Me diz o quê e quando: "marca reunião amanhã às quinze na agenda".',
            };
          }
          return {
            handled: true,
            pending: { kind: 'integration.calendar.create', title, at: p.at },
            reply: `Criar na agenda: "${title}" ${fmtEventWhen({ dateTime: new Date(p.at).toISOString() })}? Diz "confirma" ou "cancela".`,
          };
        }
        case 'drive.search': {
          const r = await searchDriveFiles(cfg().google, p.query, { fetchImpl });
          return { handled: true, reply: r.reply, pending: null };
        }
        case 'music.play': {
          const source = p.source || cfg().music.preferredSource;
          if (source === 'spotify') return { handled: false }; // fluxo Spotify existente
          const r = musicSourceAction(source, p.query);
          return { handled: true, reply: r.reply, link: r.link, pending: null };
        }
        case 'youtube.search': {
          const r = await searchYouTube(cfg().google, p.query, { fetchImpl });
          return { handled: true, reply: r.reply, link: r.link || null, pending: null };
        }
        case 'youtube.subscriptions': {
          const r = await listYouTubeSubscriptions(cfg().google, { fetchImpl });
          return { handled: true, reply: r.reply, pending: null };
        }
        case 'gmail.unread': {
          const r = await listUnreadEmails(cfg().google, { fetchImpl });
          return { handled: true, reply: r.reply, pending: null };
        }
        case 'gmail.send': {
          const to = String(p.to || '').trim(); const body = String(p.body || '').trim();
          if (!to || !body) return { handled: true, pending: null, reply: 'Me diz para quem e o quê: "manda um e-mail para cliente@empresa.com dizendo que chego às quinze".' };
          return { handled: true, pending: { kind: 'integration.gmail.send', to, subject: p.subject || '', body },
            reply: `Enviar e-mail para ${to}: "${body}"? Diz "confirma" para enviar ou "cancela".` };
        }
        case 'docs.search': {
          const off = serviceOff(cfg().google, 'docs'); if (off) return { handled: true, reply: off.reply, pending: null };
          const r = await searchDriveByType(cfg().google, p.query, 'application/vnd.google-apps.document', 'Docs', { fetchImpl });
          return { handled: true, reply: r.reply, pending: null };
        }
        case 'sheets.search': {
          const off = serviceOff(cfg().google, 'sheets'); if (off) return { handled: true, reply: off.reply, pending: null };
          const r = await searchDriveByType(cfg().google, p.query, 'application/vnd.google-apps.spreadsheet', 'Planilhas', { fetchImpl });
          return { handled: true, reply: r.reply, pending: null };
        }
        case 'photos.recent': {
          const r = await listRecentPhotos(cfg().google, { fetchImpl });
          return { handled: true, reply: r.reply, pending: null };
        }
        case 'contacts.search': {
          const r = await searchContact(cfg().google, p.query, { fetchImpl });
          return { handled: true, reply: r.reply, pending: null };
        }
        case 'maps.route': {
          const r = await routeTime(cfg().google, p.destination, { fetchImpl, origin: p.origin });
          return { handled: true, reply: r.reply, link: r.link || null, pending: null };
        }
        case 'translate': {
          const r = await translateText(cfg().google, p.text, p.targetLang, { fetchImpl });
          return { handled: true, reply: r.reply, link: r.link || null, pending: null };
        }
        default:
          return { handled: false };
      }
    }

    async function confirm(pending) {
      if (!pending) return { handled: false };
      switch (pending.kind) {
        case 'integration.whatsapp': {
          const r = await sendWhatsApp(cfg(), pending.to, pending.message, fetchImpl, pending.channel);
          return { handled: true, reply: r.reply, link: r.link || null, ok: r.ok };
        }
        case 'integration.gmail.send': {
          const r = await sendEmail(cfg().google, pending, fetchImpl);
          return { handled: true, reply: r.reply, ok: r.ok };
        }
        case 'integration.webhook': {
          const flow = findFlow(cfg().webhookFlows, pending.flowName);
          if (!flow) return { handled: true, ok: false, reply: `O fluxo "${pending.flowName}" não está mais cadastrado. Não disparei nada.` };
          const r = await triggerWebhookFlow(flow, { event: 'voice-trigger' }, fetchImpl);
          return { handled: true, reply: r.reply, ok: r.ok };
        }
        case 'integration.calendar.create': {
          const r = await createCalendarEvent(cfg().google, { title: pending.title, at: pending.at }, fetchImpl);
          return { handled: true, reply: r.reply, ok: r.ok };
        }
        default:
          return { handled: false };
      }
    }

    return { handle, confirm, status: () => integrationStatus(settings()) };
  }

  const api = {
    SPOTIFY, GOOGLE,
    defaultIntegrations, ensureIntegrations,
    validateIntegrationUrl, safeUrlForLog,
    integrationStatus, statusReply,
    SERVICE_CARDS, connectionCards, connectionSummary, disconnectIntegration,
    DEFAULT_REDIRECT_URI, SETUP_GUIDES, setupGuide, validateClientId, applyClientIdSetup,
    googleReadyServices, fetchGoogleProfile, applyGoogleConnection, connectGoogle,
    fetchSpotifyProfile, applySpotifyConnection, connectSpotify,
    parseWebhookFlowsText, webhookFlowsToText, findFlow,
    buildWebhookRequest, triggerWebhookFlow,
    whatsAppLink, sendWhatsApp,
    buildSpotifyAuthUrl, createPkcePair, exchangeSpotifyCode, refreshSpotifyToken,
    createSpotifyProvider, spotifyErrorReply,
    buildGoogleAuthUrl, googleScopes, GOOGLE_SERVICES, MUSIC_SOURCES,
    listCalendarEvents, createCalendarEvent, searchDriveFiles,
    listUnreadEmails, sendEmail, searchDriveByType, listRecentPhotos, searchContact,
    youtubeSearchUrl, youtubeMusicSearchUrl, searchYouTube, listYouTubeSubscriptions,
    routeTime, translateText, musicSourceAction,
    createIntegrationHub,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HeyJarvisIntegrations = api;
})();

