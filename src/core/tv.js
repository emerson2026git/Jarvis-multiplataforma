'use strict';

/**
 * Modo TV clean do Hey Jarvis (pedido do usuário em 2026-12-22):
 * tela inicial limpa, sem propagandas nem recomendações
 * patrocinadas, com os aplicativos da TV organizados do jeito dele.
 *
 * Núcleo puro (sem DOM/Electron): catálogo de apps comuns de TV,
 * favoritos/ordem/visibilidade, busca por nome falado, plano de
 * abertura por plataforma, camada de apps instalados e a
 * renderização da tela inicial. Quem aplica é cada plataforma
 * (app Electron, HTML único, Tizen/webOS/Android TV empacotados),
 * então a regra fica igual em todas.
 *
 * Canais (pedido do usuário em 2026-12-22): canais abertos
 * brasileiros, Samsung TV Plus e atalhos de streaming na mesma
 * grade navegável pelo controle, com favoritos, último canal e
 * CH+/CH-. Sintonizar antena/cabo e abrir o Samsung TV Plus são
 * funções da TV/fabricante: a camada aqui é trocável e preparada
 * para a ponte nativa do app empacotado (Fase 7); na web, o plano
 * diz com honestidade o que só funciona na TV dele.
 *
 * Limite honesto: dentro do Jarvis a tela é limpa. A tela inicial
 * do fabricante (com as propagandas dele) continua sendo dele —
 * nenhum app comum desinstala app do sistema nem apaga anúncio do
 * sistema da TV. O caminho é deixar o Jarvis como tela principal
 * onde a TV permitir (Android TV/launcher, app fixado ou aberto
 * ao ligar, conforme o modelo).
 */

(function () {
'use strict';

const TV_PLATFORMS = [
  { id: 'auto', label: 'Automática', hint: 'Detecta pelo aparelho (Tizen, webOS ou Android TV).' },
  { id: 'tizen', label: 'Samsung (Tizen)', hint: 'Catálogo configurável; a TV não expõe a lista de instalados para a web.' },
  { id: 'webos', label: 'LG (webOS)', hint: 'Catálogo configurável; a TV não expõe a lista de instalados para a web.' },
  { id: 'android-tv', label: 'Android TV', hint: 'Abre pelo pacote do app e lê os instalados quando a ponte nativa expuser.' },
  { id: 'web', label: 'Navegador', hint: 'Abre a versão web do serviço.' },
];

const TV_ICON_SIZES = [
  { id: 'pequeno', label: 'Pequenos', columns: 6 },
  { id: 'medio', label: 'Médios', columns: 5 },
  { id: 'grande', label: 'Grandes', columns: 4 },
];

/**
 * Catálogo dos apps comuns de TV. `androidPackage` é o pacote do
 * app de TV no Android TV (abertura por intent); `webUrl` é a
 * versão web (fallback honesto onde não há abertura nativa pela
 * web — Tizen/webOS não deixam uma página comum abrir outro app).
 * Ícone é texto curto próprio, sem logotipo de ninguém.
 */
const TV_APPS = [
  { id: 'youtube', label: 'YouTube', icon: '▶', color: '#ff4e45', category: 'video',
    aliases: ['youtube', 'you tube', 'iutube'], webUrl: 'https://www.youtube.com/tv',
    androidPackage: 'com.google.android.youtube.tv' },
  { id: 'netflix', label: 'Netflix', icon: 'N', color: '#e50914', category: 'streaming',
    aliases: ['netflix', 'net flix'], webUrl: 'https://www.netflix.com',
    androidPackage: 'com.netflix.ninja' },
  { id: 'prime-video', label: 'Prime Video', icon: 'P', color: '#00a8e1', category: 'streaming',
    aliases: ['prime video', 'amazon prime', 'prime', 'amazon'], webUrl: 'https://www.primevideo.com',
    androidPackage: 'com.amazon.amazonvideo.livingroom' },
  { id: 'amazon-music', label: 'Amazon Music', icon: '♪', color: '#25d1da', category: 'musica',
    aliases: ['amazon music', 'prime music', 'amazon musica'], webUrl: 'https://music.amazon.com',
    androidPackage: null },
  { id: 'disney-plus', label: 'Disney+', icon: 'D+', color: '#2f6fed', category: 'streaming',
    aliases: ['disney plus', 'disney', 'disnei'], webUrl: 'https://www.disneyplus.com',
    androidPackage: 'com.disney.disneyplus' },
  { id: 'max', label: 'Max', icon: 'M', color: '#5b3df5', category: 'streaming',
    aliases: ['max', 'hbo max', 'hbo'], webUrl: 'https://www.max.com',
    androidPackage: 'com.wbd.stream' },
  { id: 'globoplay', label: 'Globoplay', icon: 'G', color: '#f5333f', category: 'streaming',
    aliases: ['globoplay', 'globo play', 'globo'], webUrl: 'https://globoplay.globo.com',
    androidPackage: 'com.globo.globoplay' },
  { id: 'paramount-plus', label: 'Paramount+', icon: 'P+', color: '#0064ff', category: 'streaming',
    aliases: ['paramount plus', 'paramount'], webUrl: 'https://www.paramountplus.com',
    androidPackage: 'com.cbs.ott' },
  { id: 'apple-tv', label: 'Apple TV+', icon: '', color: '#d7dde8', category: 'streaming',
    aliases: ['apple tv', 'apple tv plus', 'apple'], webUrl: 'https://tv.apple.com',
    androidPackage: 'com.apple.atve.androidtv.appletv' },
  { id: 'spotify', label: 'Spotify', icon: 'S', color: '#1db954', category: 'musica',
    aliases: ['spotify', 'espotifai'], webUrl: 'https://open.spotify.com',
    androidPackage: 'com.spotify.tv.android' },
  { id: 'youtube-music', label: 'YouTube Music', icon: '♪', color: '#ff4e45', category: 'musica',
    aliases: ['youtube music', 'youtube musica'], webUrl: 'https://music.youtube.com',
    androidPackage: 'com.google.android.youtube.tvmusic' },
  { id: 'deezer', label: 'Deezer', icon: 'D', color: '#a238ff', category: 'musica',
    aliases: ['deezer', 'dizer'], webUrl: 'https://www.deezer.com',
    androidPackage: 'deezer.android.tv' },
  { id: 'twitch', label: 'Twitch', icon: 'T', color: '#9146ff', category: 'video',
    aliases: ['twitch', 'tuitch'], webUrl: 'https://www.twitch.tv',
    androidPackage: 'tv.twitch.android.app' },
  { id: 'plex', label: 'Plex', icon: 'Px', color: '#e5a00d', category: 'video',
    aliases: ['plex'], webUrl: 'https://app.plex.tv',
    androidPackage: 'com.plexapp.android' },
  { id: 'kodi', label: 'Kodi', icon: 'K', color: '#17b2e7', category: 'video',
    aliases: ['kodi'], webUrl: 'https://kodi.tv',
    androidPackage: 'org.xbmc.kodi' },
  { id: 'navegador', label: 'Navegador', icon: '◎', color: '#7dd3fc', category: 'sistema',
    aliases: ['navegador', 'internet', 'browser'], webUrl: 'https://www.google.com',
    androidPackage: null },
];


/* ------------------------------------------------------------------ */
/* Canais: abertos, Samsung TV Plus e streaming                        */
/* ------------------------------------------------------------------ */

const TV_CHANNEL_SOURCES = [
  { id: 'abertos', label: 'Canais abertos',
    hint: 'Antena/cabo da TV. Números de exemplo da Grande São Paulo — ajustáveis em Ajustes → TV, porque mudam por cidade.' },
  { id: 'samsung-tv-plus', label: 'Samsung TV Plus',
    hint: 'Sistema de canais da Samsung: abre pelo aplicativo Samsung TV Plus da própria TV Samsung.' },
  { id: 'streaming', label: 'Streaming',
    hint: 'Atalhos de YouTube, Netflix, Disney+ e dos outros aplicativos já organizados.' },
];

const TV_TUNER_INPUTS = [
  { id: 'antena', label: 'Antena' },
  { id: 'cabo', label: 'Cabo' },
  { id: 'satelite', label: 'Satélite' },
  { id: 'nenhum', label: 'Sem antena/cabo' },
];

/**
 * Canais abertos brasileiros. O número é o virtual mais comum na
 * Grande São Paulo e serve de ponto de partida: em outra cidade o
 * número muda, então ele é configurável (settings.channels.numbers)
 * e a busca por nome ("coloca na Globo") funciona em qualquer lugar.
 */
const TV_OPEN_CHANNELS = [
  { id: 'cultura', label: 'TV Cultura', number: '2.1', icon: 'C', color: '#2f9e44',
    aliases: ['cultura', 'tv cultura'] },
  { id: 'sbt', label: 'SBT', number: '4.1', icon: 'S', color: '#1971c2',
    aliases: ['sbt', 'esse be te'] },
  { id: 'globo', label: 'Globo', number: '5.1', icon: 'G', color: '#f5333f',
    aliases: ['globo', 'rede globo', 'tv globo'] },
  { id: 'record', label: 'Record', number: '7.1', icon: 'R', color: '#e8590c',
    aliases: ['record', 'rede record', 'tv record'] },
  { id: 'redetv', label: 'RedeTV', number: '9.1', icon: 'RT', color: '#7048e8',
    aliases: ['redetv', 'rede tv'] },
  { id: 'gazeta', label: 'TV Gazeta', number: '11.1', icon: 'GZ', color: '#0ca678',
    aliases: ['gazeta', 'tv gazeta'] },
  { id: 'band', label: 'Band', number: '13.1', icon: 'B', color: '#fab005',
    aliases: ['band', 'bandeirantes', 'rede bandeirantes', 'tv band'] },
  { id: 'tv-brasil', label: 'TV Brasil', number: '', icon: 'TB', color: '#1098ad',
    aliases: ['tv brasil', 'brasil tv'] },
  { id: 'aparecida', label: 'TV Aparecida', number: '', icon: 'A', color: '#4c6ef5',
    aliases: ['aparecida', 'tv aparecida'] },
  { id: 'rede-vida', label: 'Rede Vida', number: '', icon: 'RV', color: '#66a80f',
    aliases: ['rede vida'] },
];

/**
 * Samsung TV Plus: a grade exata (nomes/números) varia por país,
 * modelo e muda com o tempo, então aqui entra a fonte e categorias
 * editáveis — sem inventar uma grade que pode não ser a da TV dele.
 * Ele renomeia/adiciona os canais reais em Ajustes → TV.
 */
const TV_SAMSUNG_CHANNELS = [
  { id: 'samsung-tv-plus', label: 'Samsung TV Plus', number: '', icon: 'TV+', color: '#1428a0',
    aliases: ['samsung tv plus', 'tv plus', 'canais da samsung', 'samsung'], hub: true },
  { id: 'tv-plus-filmes', label: 'TV Plus · Filmes', number: '', icon: '🎬', color: '#364fc7',
    aliases: ['tv plus filmes', 'filmes da samsung'], editable: true },
  { id: 'tv-plus-noticias', label: 'TV Plus · Notícias', number: '', icon: '📰', color: '#1864ab',
    aliases: ['tv plus noticias', 'noticias da samsung'], editable: true },
  { id: 'tv-plus-esportes', label: 'TV Plus · Esportes', number: '', icon: '⚽', color: '#2b8a3e',
    aliases: ['tv plus esportes', 'esportes da samsung'], editable: true },
  { id: 'tv-plus-infantil', label: 'TV Plus · Infantil', number: '', icon: '🧸', color: '#e64980',
    aliases: ['tv plus infantil', 'infantil da samsung'], editable: true },
  { id: 'tv-plus-musica', label: 'TV Plus · Música', number: '', icon: '♪', color: '#862e9c',
    aliases: ['tv plus musica', 'musica da samsung'], editable: true },
];

/** Atalhos de streaming que viram "canal" na grade (app de origem). */
const TV_STREAMING_CHANNEL_APPS = [
  'youtube', 'netflix', 'disney-plus', 'globoplay', 'prime-video',
  'max', 'paramount-plus', 'apple-tv', 'spotify', 'youtube-music', 'amazon-music',
];

function defaultChannelSettings() {
  return {
    sources: { abertos: true, 'samsung-tv-plus': true, streaming: true },
    sourceOrder: ['abertos', 'samsung-tv-plus', 'streaming'],
    favorites: [], // ids de canal, na ordem dele
    hidden: [], // ids escondidos da grade (não apaga canal da TV)
    custom: [], // [{ id, label, number, source, webUrl }]
    numbers: {}, // id -> número ajustado por ele (muda por cidade)
    lastId: null, // último canal escolhido
    previousId: null, // canal anterior (voltar ao último)
    tunerInput: 'antena', // antena | cabo | satelite | nenhum
  };
}

const DEFAULT_FAVORITES = ['youtube', 'netflix', 'prime-video', 'globoplay', 'spotify'];

function defaultTvSettings() {
  return {
    platform: 'auto', // auto | tizen | webos | android-tv | web
    favorites: [...DEFAULT_FAVORITES],
    hidden: [], // ids escondidos da grade (não desinstala nada)
    customApps: [], // [{ id, label, icon, color, webUrl, androidPackage }]
    iconSize: 'medio', // pequeno | medio | grande
    showClock: true,
    showWeather: true,
    showNext: true,
    channels: defaultChannelSettings(),
  };
}

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9+ ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugify(label) {
  const slug = normalizeText(label).replace(/\+/g, ' plus').replace(/\s+/g, '-');
  return slug || 'app';
}

function normalizeCustomApp(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const label = String(raw.label || '').trim();
  if (!label) return null;
  return {
    id: slugify(raw.id || label),
    label,
    icon: String(raw.icon || label.charAt(0).toUpperCase()).slice(0, 3),
    color: /^#[0-9a-f]{6}$/i.test(String(raw.color || '')) ? raw.color : '#22d3ee',
    category: 'personalizado',
    aliases: [normalizeText(label)],
    webUrl: /^https:\/\//i.test(String(raw.webUrl || '')) ? raw.webUrl : '',
    androidPackage: /^[a-z][\w]*(\.[a-z][\w]*)+$/i.test(String(raw.androidPackage || ''))
      ? raw.androidPackage : null,
    custom: true,
  };
}

/** Catálogo + apps personalizados dele (personalizado vence no id). */
function tvCatalog(settings) {
  const cfg = normalizeTvSettings(settings);
  const byId = new Map(TV_APPS.map((app) => [app.id, app]));
  cfg.customApps.forEach((app) => byId.set(app.id, app));
  return [...byId.values()];
}


function cleanChannelNumber(value) {
  const number = String(value == null ? '' : value).trim().replace(',', '.');
  return /^\d{1,4}(\.\d{1,2})?$/.test(number) ? number : '';
}

function normalizeCustomChannel(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const label = String(raw.label || '').trim();
  if (!label) return null;
  const source = TV_CHANNEL_SOURCES.some((item) => item.id === raw.source)
    ? raw.source : 'abertos';
  return {
    id: slugify(raw.id || `canal-${label}`),
    label,
    number: cleanChannelNumber(raw.number),
    source,
    icon: String(raw.icon || label.charAt(0).toUpperCase()).slice(0, 3),
    color: /^#[0-9a-f]{6}$/i.test(String(raw.color || '')) ? raw.color : '#22d3ee',
    aliases: [normalizeText(label)],
    webUrl: /^https:\/\//i.test(String(raw.webUrl || '')) ? raw.webUrl : '',
    custom: true,
  };
}

/** Ids conhecidos de canal (catálogo + personalizados dele). */
function knownChannelIds(custom) {
  return new Set([
    ...TV_OPEN_CHANNELS.map((channel) => channel.id),
    ...TV_SAMSUNG_CHANNELS.map((channel) => channel.id),
    ...TV_STREAMING_CHANNEL_APPS.map((appId) => `streaming-${appId}`),
    ...(custom || []).map((channel) => channel.id),
  ]);
}

function normalizeChannelSettings(raw) {
  const base = defaultChannelSettings();
  const input = raw && typeof raw === 'object' ? raw : {};
  const custom = (Array.isArray(input.custom) ? input.custom : [])
    .map(normalizeCustomChannel).filter(Boolean);
  const known = knownChannelIds(custom);
  const cleanIds = (list) => (Array.isArray(list)
    ? [...new Set(list.map((id) => slugify(id)).filter((id) => known.has(id)))]
    : []);
  const sources = {};
  TV_CHANNEL_SOURCES.forEach((source) => {
    sources[source.id] = !(input.sources && input.sources[source.id] === false);
  });
  const orderInput = Array.isArray(input.sourceOrder) ? input.sourceOrder : [];
  const sourceOrder = [
    ...orderInput.filter((id) => TV_CHANNEL_SOURCES.some((source) => source.id === id)),
    ...base.sourceOrder.filter((id) => !orderInput.includes(id)),
  ].filter((id, index, list) => list.indexOf(id) === index);
  const numbers = {};
  if (input.numbers && typeof input.numbers === 'object') {
    Object.entries(input.numbers).forEach(([id, number]) => {
      const clean = cleanChannelNumber(number);
      if (known.has(slugify(id)) && clean) numbers[slugify(id)] = clean;
    });
  }
  const knownOrNull = (id) => (id && known.has(slugify(id)) ? slugify(id) : null);
  return {
    sources,
    sourceOrder,
    favorites: cleanIds(input.favorites),
    hidden: cleanIds(input.hidden),
    custom,
    numbers,
    lastId: knownOrNull(input.lastId),
    previousId: knownOrNull(input.previousId),
    tunerInput: TV_TUNER_INPUTS.some((item) => item.id === input.tunerInput)
      ? input.tunerInput : base.tunerInput,
  };
}

function normalizeTvSettings(raw) {
  const base = defaultTvSettings();
  const input = raw && typeof raw === 'object' ? raw : {};
  const customApps = (Array.isArray(input.customApps) ? input.customApps : [])
    .map(normalizeCustomApp).filter(Boolean);
  const known = new Set([...TV_APPS.map((a) => a.id), ...customApps.map((a) => a.id)]);
  const cleanIds = (list, fallback) => {
    if (!Array.isArray(list)) return fallback;
    return [...new Set(list.map((id) => slugify(id)).filter((id) => known.has(id)))];
  };
  return {
    platform: TV_PLATFORMS.some((p) => p.id === input.platform) ? input.platform : base.platform,
    favorites: cleanIds(input.favorites, base.favorites),
    hidden: cleanIds(input.hidden, base.hidden),
    customApps,
    iconSize: TV_ICON_SIZES.some((s) => s.id === input.iconSize) ? input.iconSize : base.iconSize,
    showClock: input.showClock !== false,
    showWeather: input.showWeather !== false,
    showNext: input.showNext !== false,
    channels: normalizeChannelSettings(input.channels),
  };
}

/** Apps visíveis: favoritos primeiro (na ordem dele), resto depois. */
function visibleTvApps(settings) {
  const cfg = normalizeTvSettings(settings);
  const catalog = tvCatalog(cfg);
  const hidden = new Set(cfg.hidden);
  const favorites = cfg.favorites
    .map((id) => catalog.find((app) => app.id === id))
    .filter((app) => app && !hidden.has(app.id))
    .map((app) => ({ ...app, favorite: true }));
  const favoriteIds = new Set(favorites.map((app) => app.id));
  const rest = catalog
    .filter((app) => !hidden.has(app.id) && !favoriteIds.has(app.id))
    .map((app) => ({ ...app, favorite: false }));
  return [...favorites, ...rest];
}

function favoriteTvApps(settings) {
  return visibleTvApps(settings).filter((app) => app.favorite);
}

/** Acha um app pelo nome falado ("net flix", "disnei", "globo"). */
function findTvApp(query, settings) {
  const q = normalizeText(query)
    .replace(/\b(na|no|da|do|tv|televisao)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!q) return null;
  const catalog = tvCatalog(settings);
  return catalog.find((app) => normalizeText(app.label) === q) ||
    catalog.find((app) => (app.aliases || []).some((alias) => normalizeText(alias) === q)) ||
    catalog.find((app) => q.includes(normalizeText(app.label))) ||
    catalog.find((app) => (app.aliases || []).some((alias) => {
      const a = normalizeText(alias);
      return a.length >= 3 && q.includes(a);
    })) ||
    catalog.find((app) => normalizeText(app.label).includes(q)) ||
    null;
}

function searchTvApps(query, settings) {
  const q = normalizeText(query);
  if (!q) return visibleTvApps(settings);
  return visibleTvApps(settings).filter((app) =>
    normalizeText(app.label).includes(q) ||
    (app.aliases || []).some((alias) => normalizeText(alias).includes(q)) ||
    normalizeText(app.category).includes(q));
}


/* ------------------------------------------------------------------ */
/* Canais: catálogo, grade, favoritos, último canal e CH+/CH-          */
/* ------------------------------------------------------------------ */

/**
 * Catálogo completo de canais: abertos + Samsung TV Plus +
 * streaming (atalho para o app) + personalizados dele. Número
 * ajustado por ele vence o de exemplo; favorito/oculto/último
 * vêm das configurações.
 */
function tvChannelCatalog(settings) {
  const cfg = normalizeTvSettings(settings);
  const ch = cfg.channels;
  const decorate = (channel, source) => ({
    ...channel,
    source,
    number: ch.numbers[channel.id] || channel.number || '',
    favorite: ch.favorites.includes(channel.id),
    hidden: ch.hidden.includes(channel.id),
    last: ch.lastId === channel.id,
  });
  const open = TV_OPEN_CHANNELS.map((channel) => decorate(channel, 'abertos'));
  const samsung = TV_SAMSUNG_CHANNELS.map((channel) => decorate(channel, 'samsung-tv-plus'));
  const appsById = new Map(tvCatalog(cfg).map((app) => [app.id, app]));
  const streaming = TV_STREAMING_CHANNEL_APPS
    .map((appId) => appsById.get(appId))
    .filter(Boolean)
    .map((app) => decorate({
      id: `streaming-${app.id}`,
      label: app.label,
      number: '',
      icon: app.icon,
      color: app.color,
      aliases: app.aliases || [normalizeText(app.label)],
      appId: app.id,
    }, 'streaming'));
  const custom = ch.custom.map((channel) => decorate(channel, channel.source));
  const byId = new Map([...open, ...samsung, ...streaming].map((channel) => [channel.id, channel]));
  custom.forEach((channel) => byId.set(channel.id, channel));
  return [...byId.values()];
}

/** Canais visíveis na ordem das fontes dele; favoritos marcados. */
function visibleTvChannels(settings, source) {
  const cfg = normalizeTvSettings(settings);
  const ch = cfg.channels;
  const catalog = tvChannelCatalog(cfg).filter((channel) => !channel.hidden);
  const ordered = [];
  ch.sourceOrder.forEach((sourceId) => {
    if (!ch.sources[sourceId]) return;
    if (source && source !== sourceId) return;
    ordered.push(...catalog.filter((channel) => channel.source === sourceId));
  });
  return ordered;
}

function favoriteTvChannels(settings) {
  const cfg = normalizeTvSettings(settings);
  const visible = visibleTvChannels(cfg);
  return cfg.channels.favorites
    .map((id) => visible.find((channel) => channel.id === id))
    .filter(Boolean);
}

function tvChannelsBySource(settings) {
  const cfg = normalizeTvSettings(settings);
  return cfg.channels.sourceOrder
    .filter((sourceId) => cfg.channels.sources[sourceId])
    .map((sourceId) => ({
      source: TV_CHANNEL_SOURCES.find((item) => item.id === sourceId),
      channels: visibleTvChannels(cfg, sourceId),
    }))
    .filter((group) => group.source && group.channels.length);
}

function lastTvChannel(settings) {
  const cfg = normalizeTvSettings(settings);
  return tvChannelCatalog(cfg).find((channel) => channel.id === cfg.channels.lastId) || null;
}

/**
 * Acha canal pelo nome falado ou pelo número: "globo" é o canal
 * aberto (não o Globoplay), "globoplay" é o streaming, "5" e
 * "5.1" acham pelo número, "samsung tv plus"/"tv plus" a fonte.
 */
function findTvChannel(query, settings) {
  const raw = normalizeText(query)
    .replace(/^(coloca|poe|muda|troca|sintoniza|liga|abre|abrir)\s+(no\s+|na\s+|o\s+|a\s+)?/, '')
    .replace(/^canal\s+/, '')
    .replace(/\s+(na|no|da|do)\s+(tv|televisao)$/, '')
    .replace(/\s+/g, ' ').trim();
  const q = raw === 'samsung' || raw === 'tv plus' ? 'samsung tv plus' : raw;
  if (!q) return null;
  const catalog = tvChannelCatalog(settings);
  const number = q.replace(/\s+/g, '.').replace(/^\.|\.$/g, '');
  if (/^\d+(\.\d+)?$/.test(number)) {
    return catalog.find((channel) => channel.number === number) ||
      catalog.find((channel) => channel.number.split('.')[0] === number) ||
      null;
  }
  return catalog.find((channel) => normalizeText(channel.label) === q) ||
    catalog.find((channel) => (channel.aliases || []).some((alias) => normalizeText(alias) === q)) ||
    catalog.find((channel) => q.includes(normalizeText(channel.label))) ||
    catalog.find((channel) => (channel.aliases || []).some((alias) => {
      const a = normalizeText(alias);
      return a.length >= 3 && q.includes(a);
    })) ||
    null;
}

function withChannels(settings, patch) {
  const cfg = normalizeTvSettings(settings);
  return normalizeTvSettings({ ...cfg, channels: { ...cfg.channels, ...patch } });
}

function toggleTvChannelFavorite(settings, channelId) {
  const cfg = normalizeTvSettings(settings);
  const id = slugify(channelId);
  const favorites = cfg.channels.favorites.includes(id)
    ? cfg.channels.favorites.filter((favorite) => favorite !== id)
    : [...cfg.channels.favorites, id];
  return withChannels(cfg, {
    favorites,
    hidden: cfg.channels.hidden.filter((hidden) => hidden !== id),
  });
}

function moveTvChannelFavorite(settings, channelId, direction) {
  const cfg = normalizeTvSettings(settings);
  const favorites = [...cfg.channels.favorites];
  const index = favorites.indexOf(slugify(channelId));
  if (index < 0) return cfg;
  const step = direction === 'left' || direction === 'up' ? -1 : 1;
  const target = index + step;
  if (target < 0 || target >= favorites.length) return cfg;
  [favorites[index], favorites[target]] = [favorites[target], favorites[index]];
  return withChannels(cfg, { favorites });
}

function setTvChannelVisible(settings, channelId, visible) {
  const cfg = normalizeTvSettings(settings);
  const id = slugify(channelId);
  return withChannels(cfg, {
    hidden: visible
      ? cfg.channels.hidden.filter((hidden) => hidden !== id)
      : [...new Set([...cfg.channels.hidden, id])],
    favorites: visible ? cfg.channels.favorites
      : cfg.channels.favorites.filter((favorite) => favorite !== id),
  });
}

/** Liga/desliga uma fonte de canais (abertos/Samsung TV Plus/streaming). */
function setTvChannelSource(settings, sourceId, visible) {
  const cfg = normalizeTvSettings(settings);
  if (!TV_CHANNEL_SOURCES.some((source) => source.id === sourceId)) return cfg;
  return withChannels(cfg, {
    sources: { ...cfg.channels.sources, [sourceId]: Boolean(visible) },
  });
}

/** Reordena as fontes da grade (qual seção aparece primeiro). */
function moveTvChannelSource(settings, sourceId, direction) {
  const cfg = normalizeTvSettings(settings);
  const order = [...cfg.channels.sourceOrder];
  const index = order.indexOf(sourceId);
  if (index < 0) return cfg;
  const step = direction === 'left' || direction === 'up' ? -1 : 1;
  const target = index + step;
  if (target < 0 || target >= order.length) return cfg;
  [order[index], order[target]] = [order[target], order[index]];
  return withChannels(cfg, { sourceOrder: order });
}

/** Ajusta o número de um canal (muda por cidade/operadora). */
function setTvChannelNumber(settings, channelId, number) {
  const cfg = normalizeTvSettings(settings);
  const id = slugify(channelId);
  const numbers = { ...cfg.channels.numbers };
  const clean = cleanChannelNumber(number);
  if (clean) numbers[id] = clean;
  else delete numbers[id];
  return withChannels(cfg, { numbers });
}

function addCustomTvChannel(settings, rawChannel) {
  const cfg = normalizeTvSettings(settings);
  const channel = normalizeCustomChannel(rawChannel);
  if (!channel) return cfg;
  return withChannels(cfg, {
    custom: [...cfg.channels.custom.filter((item) => item.id !== channel.id), channel],
    hidden: cfg.channels.hidden.filter((hidden) => hidden !== channel.id),
    sources: { ...cfg.channels.sources, [channel.source]: true },
  });
}

/** Registra a escolha: vira o último canal e guarda o anterior. */
function tuneTvChannel(settings, channelId) {
  const cfg = normalizeTvSettings(settings);
  const channel = tvChannelCatalog(cfg).find((item) => item.id === slugify(channelId)) || null;
  if (!channel) return { settings: cfg, channel: null };
  const next = withChannels(cfg, {
    previousId: cfg.channels.lastId && cfg.channels.lastId !== channel.id
      ? cfg.channels.lastId : cfg.channels.previousId,
    lastId: channel.id,
  });
  return { settings: next, channel: lastTvChannel(next) };
}

/** CH+/CH-: anda pela grade visível e gira nas pontas, como na TV. */
function stepTvChannel(settings, direction) {
  const cfg = normalizeTvSettings(settings);
  const visible = visibleTvChannels(cfg);
  if (!visible.length) return { settings: cfg, channel: null };
  const step = direction === 'down' || direction === 'previous' ? -1 : 1;
  const current = visible.findIndex((channel) => channel.id === cfg.channels.lastId);
  const index = current < 0
    ? (step > 0 ? 0 : visible.length - 1)
    : (current + step + visible.length) % visible.length;
  return tuneTvChannel(cfg, visible[index].id);
}

/** Volta ao canal anterior (botão "último canal" do controle). */
function returnToPreviousTvChannel(settings) {
  const cfg = normalizeTvSettings(settings);
  if (!cfg.channels.previousId) return { settings: cfg, channel: null };
  return tuneTvChannel(cfg, cfg.channels.previousId);
}

function tvChannelLabel(channel) {
  if (!channel) return '';
  return channel.number ? `canal ${channel.number} · ${channel.label}` : channel.label;
}

/**
 * Plano de sintonia honesto por fonte/plataforma. A camada é
 * trocável: a ponte nativa do app empacotado (Fase 7) recebe o
 * plano e executa na TV; na web, nada finge sintonizar.
 */
function tvChannelTunePlan(channel, platform, settings) {
  const cfg = normalizeTvSettings(settings);
  if (!channel) {
    return { ok: false, kind: 'unknown', url: '', requiresNative: false,
      note: 'Não achei esse canal. Diz "canais abertos" para ver a grade.' };
  }
  const target = TV_PLATFORMS.some((p) => p.id === platform) && platform !== 'auto'
    ? platform : 'web';
  if (channel.source === 'streaming' && channel.appId) {
    const app = tvCatalog(cfg).find((item) => item.id === channel.appId);
    const plan = tvLaunchPlan(app, target);
    return { ...plan, channelId: channel.id, requiresNative: plan.kind === 'android-intent' };
  }
  if (channel.source === 'samsung-tv-plus') {
    if (target === 'tizen') {
      return {
        ok: true, kind: 'samsung-tv-plus-native', platform: target, url: '',
        channelId: channel.id, requiresNative: true,
        note: `${channel.label}: no app empacotado na Samsung eu abro o Samsung TV Plus direto; ` +
          'nesta versão, abre pelo aplicativo Samsung TV Plus no menu da TV — já deixei registrado como último canal.',
      };
    }
    return {
      ok: false, kind: 'samsung-tv-plus-unavailable', platform: target, url: '',
      channelId: channel.id, requiresNative: true,
      note: 'O Samsung TV Plus é o sistema de canais das TVs Samsung; nesta tela ele não existe. ' +
        'Na sua Samsung, ele abre pelo aplicativo Samsung TV Plus da própria TV.',
    };
  }
  if (channel.webUrl) {
    return {
      ok: true, kind: 'web', platform: target, url: channel.webUrl,
      channelId: channel.id, requiresNative: false,
      note: `Abrindo ${channel.label} pela versão web.`,
    };
  }
  const input = (TV_TUNER_INPUTS.find((item) => item.id === cfg.channels.tunerInput) || {}).label || 'antena';
  if (cfg.channels.tunerInput === 'nenhum') {
    return {
      ok: false, kind: 'tuner-unconfigured', platform: target, url: '',
      channelId: channel.id, requiresNative: true,
      note: `${tvChannelLabel(channel)} é canal de antena/cabo, e nos Ajustes → TV está marcado "sem antena/cabo". ` +
        'Se a TV tem antena ou cabo ligado, marca lá; a sintonia em si é da TV.',
    };
  }
  return {
    ok: true, kind: 'tuner-bridge', platform: target, url: '',
    channelId: channel.id, requiresNative: true,
    tunerInput: cfg.channels.tunerInput,
    number: channel.number || '',
    note: `${tvChannelLabel(channel)}: sintonizar ${input.toLowerCase()} é função da TV. ` +
      'No app empacotado eu mando a TV sintonizar pela ponte nativa; nesta versão, ' +
      `deixei registrado como último canal — aperta ${channel.number || 'o número do canal'} no controle ou usa o CH+/CH-.`,
  };
}

function tvChannelsReply(settings, source) {
  const cfg = normalizeTvSettings(settings);
  const groups = tvChannelsBySource(cfg)
    .filter((group) => !source || group.source.id === source);
  if (!groups.length) {
    return 'Nenhuma fonte de canais ligada. Em Ajustes → TV você liga canais abertos, Samsung TV Plus e streaming.';
  }
  const parts = groups.map((group) =>
    `${group.source.label}: ${group.channels.slice(0, 8).map(tvChannelLabel).join(', ')}`);
  const last = lastTvChannel(cfg);
  return `Canais na tela — ${parts.join('. ')}.` +
    (last ? ` Último canal: ${tvChannelLabel(last)}.` : '') +
    ' Diz "coloca na Globo", "canal cinco" ou "sobe o canal".';
}

/* ------------------------------------------------------------------ */
/* Organizar: favoritos, ordem, mostrar/esconder (com o controle)      */
/* ------------------------------------------------------------------ */

function toggleTvFavorite(settings, appId) {
  const cfg = normalizeTvSettings(settings);
  const id = slugify(appId);
  cfg.favorites = cfg.favorites.includes(id)
    ? cfg.favorites.filter((favorite) => favorite !== id)
    : [...cfg.favorites, id];
  cfg.hidden = cfg.hidden.filter((hidden) => hidden !== id);
  return normalizeTvSettings(cfg);
}

function moveTvFavorite(settings, appId, direction) {
  const cfg = normalizeTvSettings(settings);
  const id = slugify(appId);
  const index = cfg.favorites.indexOf(id);
  if (index < 0) return cfg;
  const step = direction === 'left' || direction === 'up' ? -1 : 1;
  const target = index + step;
  if (target < 0 || target >= cfg.favorites.length) return cfg;
  [cfg.favorites[index], cfg.favorites[target]] = [cfg.favorites[target], cfg.favorites[index]];
  return normalizeTvSettings(cfg);
}

function setTvAppVisible(settings, appId, visible) {
  const cfg = normalizeTvSettings(settings);
  const id = slugify(appId);
  cfg.hidden = visible
    ? cfg.hidden.filter((hidden) => hidden !== id)
    : [...new Set([...cfg.hidden, id])];
  if (!visible) cfg.favorites = cfg.favorites.filter((favorite) => favorite !== id);
  return normalizeTvSettings(cfg);
}

function addCustomTvApp(settings, rawApp) {
  const cfg = normalizeTvSettings(settings);
  const app = normalizeCustomApp(rawApp);
  if (!app) return cfg;
  cfg.customApps = [...cfg.customApps.filter((item) => item.id !== app.id), app];
  if (!cfg.favorites.includes(app.id)) cfg.favorites = [...cfg.favorites, app.id];
  cfg.hidden = cfg.hidden.filter((hidden) => hidden !== app.id);
  return normalizeTvSettings(cfg);
}

/**
 * Navegação na grade pelo controle: setas andam por linhas/colunas
 * sem sair da grade (borda fica). É a regra que os testes cobrem;
 * na tela, a navegação espacial do platform.js faz o mesmo papel
 * entre todos os botões visíveis.
 */
function tvGridMove(count, columns, currentIndex, direction) {
  const total = Math.max(0, Number(count) || 0);
  if (!total) return -1;
  const cols = Math.max(1, Number(columns) || 5);
  const current = Math.min(total - 1, Math.max(0, Number(currentIndex) || 0));
  const row = Math.floor(current / cols);
  const col = current % cols;
  if (direction === 'right') return col < cols - 1 && current + 1 < total ? current + 1 : current;
  if (direction === 'left') return col > 0 ? current - 1 : current;
  if (direction === 'down') return current + cols < total ? current + cols : current;
  if (direction === 'up') return row > 0 ? current - cols : current;
  return current;
}

function tvGridColumns(settings) {
  const cfg = normalizeTvSettings(settings);
  const size = TV_ICON_SIZES.find((item) => item.id === cfg.iconSize);
  return size ? size.columns : 5;
}

/* ------------------------------------------------------------------ */
/* Plataforma e abertura do app                                        */
/* ------------------------------------------------------------------ */

function detectTvPlatform(env) {
  const e = env || {};
  const ua = String(e.userAgent || '').toLowerCase();
  if (/tizen/.test(ua)) return 'tizen';
  if (/web0s|webos|netcast/.test(ua)) return 'webos';
  if (/android tv|googletv|aft[smb]|bravia/.test(ua)) return 'android-tv';
  if (e.hasAndroidBridge) return 'android-tv';
  return 'web';
}

function resolveTvPlatform(settings, env) {
  const cfg = normalizeTvSettings(settings);
  return cfg.platform === 'auto' ? detectTvPlatform(env) : cfg.platform;
}

/**
 * Plano de abertura honesto por plataforma:
 * - Android TV: intent pelo pacote do app (link profundo de TV).
 * - Tizen/webOS: uma página comum não abre outro app; o plano é a
 *   versão web quando existir, ou o aviso para abrir pelo menu da
 *   TV — o empacotamento nativo (Fase 7) usa a API de lançamento
 *   de cada fabricante.
 * - Navegador: versão web.
 */
function tvLaunchPlan(app, platform) {
  if (!app) return { ok: false, kind: 'unknown', url: '', note: 'Aplicativo não encontrado no catálogo.' };
  const target = TV_PLATFORMS.some((p) => p.id === platform) && platform !== 'auto'
    ? platform : 'web';
  if (target === 'android-tv' && app.androidPackage) {
    return {
      ok: true,
      kind: 'android-intent',
      platform: target,
      packageId: app.androidPackage,
      url: 'intent:#Intent;action=android.intent.action.MAIN;' +
        'category=android.intent.category.LEANBACK_LAUNCHER;' +
        `package=${app.androidPackage};end`,
      note: `Abrindo ${app.label} pelo aplicativo instalado na Android TV.`,
    };
  }
  if ((target === 'tizen' || target === 'webos') && !app.webUrl) {
    return {
      ok: false, kind: 'native-menu', platform: target, url: '',
      note: `Nesta TV (${target === 'tizen' ? 'Samsung' : 'LG'}), o ${app.label} abre pelo menu de aplicativos da própria TV; ` +
        'a página do Jarvis não consegue lançar outro app. No empacotamento nativo ele abre direto.',
    };
  }
  if (app.webUrl) {
    return {
      ok: true,
      kind: target === 'tizen' || target === 'webos' ? 'web-fallback' : 'web',
      platform: target,
      url: app.webUrl,
      note: target === 'tizen' || target === 'webos'
        ? `Abrindo a versão web do ${app.label}. Para abrir o aplicativo instalado, usa o menu da TV ou deixa o Jarvis empacotado como app da TV.`
        : `Abrindo ${app.label}.`,
    };
  }
  return {
    ok: false, kind: 'unavailable', platform: target, url: '',
    note: `Não tenho um caminho de abertura para o ${app.label} nesta plataforma.`,
  };
}

/**
 * Camada de instalados: onde a plataforma expuser a lista
 * (Android TV com ponte nativa), marca quem está instalado e
 * acrescenta apps fora do catálogo. Tizen/webOS não expõem essa
 * lista para a web — aí vale o catálogo configurável, sem fingir.
 */
function mergeInstalledTvApps(settings, installed) {
  const cfg = normalizeTvSettings(settings);
  const list = Array.isArray(installed) ? installed : [];
  const byPackage = new Map(list
    .filter((item) => item && (item.packageId || item.package))
    .map((item) => [String(item.packageId || item.package), item]));
  const byLabel = new Map(list
    .filter((item) => item && item.label)
    .map((item) => [normalizeText(item.label), item]));
  const apps = visibleTvApps(cfg).map((app) => ({
    ...app,
    installed: Boolean(
      (app.androidPackage && byPackage.has(app.androidPackage)) ||
      byLabel.has(normalizeText(app.label))),
  }));
  const knownPackages = new Set(tvCatalog(cfg).map((app) => app.androidPackage).filter(Boolean));
  const extras = list
    .filter((item) => item && item.label &&
      !knownPackages.has(String(item.packageId || item.package || '')) &&
      !apps.some((app) => normalizeText(app.label) === normalizeText(item.label)))
    .map((item) => ({
      ...normalizeCustomApp({
        label: item.label,
        androidPackage: item.packageId || item.package,
        webUrl: item.webUrl,
      }),
      favorite: false,
      installed: true,
    }))
    .filter((app) => app.id);
  return [...apps, ...extras];
}

/**
 * Lê os instalados se houver ponte nativa (Android TV empacotado).
 * bridge: objeto com listInstalledApps() (síncrono ou Promise) ou
 * getInstalledApps(). Sem ponte, devolve a explicação honesta.
 */
async function readInstalledTvApps(bridge, settings) {
  const fn = bridge && (bridge.listInstalledApps || bridge.getInstalledApps);
  if (typeof fn !== 'function') {
    return {
      ok: false,
      apps: visibleTvApps(settings),
      note: 'Esta plataforma não expõe a lista de aplicativos instalados para o Jarvis; ' +
        'vale o catálogo configurável em Ajustes → TV.',
    };
  }
  try {
    const installed = await fn.call(bridge);
    return {
      ok: true,
      apps: mergeInstalledTvApps(settings, installed),
      note: 'Aplicativos instalados lidos da TV.',
    };
  } catch {
    return {
      ok: false,
      apps: visibleTvApps(settings),
      note: 'Não consegui ler os aplicativos instalados agora; vale o catálogo configurável.',
    };
  }
}

/* ------------------------------------------------------------------ */
/* Tela inicial clean (sem propaganda, sem recomendação patrocinada)   */
/* ------------------------------------------------------------------ */

function escHtml(value) {
  return String(value == null ? '' : value)
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/**
 * Modelo da tela inicial: só relógio, clima, próxima tarefa,
 * favoritos e ações — nenhum bloco promocional, por construção.
 */
function tvHomeModel(settings, extras) {
  const cfg = normalizeTvSettings(settings);
  const e = extras || {};
  return {
    clean: true,
    promotionalBlocks: [],
    settings: cfg,
    platform: resolveTvPlatform(cfg, e.env),
    clock: cfg.showClock ? String(e.clock || '') : '',
    date: cfg.showClock ? String(e.date || '') : '',
    weather: cfg.showWeather ? String(e.weather || '') : '',
    next: cfg.showNext ? String(e.next || '') : '',
    favorites: favoriteTvApps(cfg),
    apps: visibleTvApps(cfg),
    channelGroups: tvChannelsBySource(cfg),
    favoriteChannels: favoriteTvChannels(cfg),
    lastChannel: lastTvChannel(cfg),
    columns: tvGridColumns(cfg),
    actions: [
      { id: 'speak', label: '🎙 Falar' },
      { id: 'weather', label: '🌤 Clima' },
      { id: 'news', label: '📰 Notícias' },
      { id: 'music', label: '🎵 Música' },
      { id: 'day', label: '📋 Meu dia' },
      { id: 'panel', label: '☰ Painel' },
    ],
  };
}

function tvAppButtonHtml(app) {
  return `<button type="button" class="tv-app${app.favorite ? ' tv-app-favorite' : ''}" ` +
    `data-tv-app="${escHtml(app.id)}" aria-label="Abrir ${escHtml(app.label)}">` +
    `<span class="tv-app-icon" style="--tv-app-color:${escHtml(app.color || '#22d3ee')}">${escHtml(app.icon || app.label.charAt(0))}</span>` +
    `<span class="tv-app-label">${escHtml(app.label)}</span>` +
    `${app.favorite ? '<span class="tv-app-star" aria-hidden="true">★</span>' : ''}</button>`;
}

function tvChannelButtonHtml(channel) {
  return `<button type="button" class="tv-channel${channel.favorite ? ' tv-channel-favorite' : ''}${channel.last ? ' tv-channel-last' : ''}" ` +
    `data-tv-channel="${escHtml(channel.id)}" aria-label="Canal ${escHtml(tvChannelLabel(channel))}">` +
    `<span class="tv-channel-number">${escHtml(channel.number || channel.icon || 'TV')}</span>` +
    `<span class="tv-channel-label">${escHtml(channel.label)}</span>` +
    `${channel.last ? '<span class="tv-channel-last-tag">último</span>' : ''}` +
    `${channel.favorite ? '<span class="tv-app-star" aria-hidden="true">★</span>' : ''}</button>`;
}

function renderTvHome(settings, extras) {
  const model = tvHomeModel(settings, extras);
  const cfg = model.settings;
  const header = [
    cfg.showClock && model.clock ? `<div id="tv-clock">${escHtml(model.clock)}</div>` : '',
    cfg.showClock && model.date ? `<div id="tv-date">${escHtml(model.date)}</div>` : '',
    cfg.showWeather && model.weather ? `<div id="tv-weather">${escHtml(model.weather)}</div>` : '',
    cfg.showNext && model.next ? `<div id="tv-next">${escHtml(model.next)}</div>` : '',
  ].join('');
  const favoriteChannels = model.favoriteChannels.length
    ? `<section class="tv-section" aria-label="Canais favoritos">
         <h2>Canais favoritos</h2>
         <div class="tv-channels" style="--tv-columns:${model.columns}">
           ${model.favoriteChannels.map(tvChannelButtonHtml).join('')}
         </div>
       </section>`
    : '';
  const channelSections = model.channelGroups.map((group) =>
    `<section class="tv-section" aria-label="${escHtml(group.source.label)}">
       <h2>${escHtml(group.source.label)}</h2>
       <div class="tv-channels" style="--tv-columns:${model.columns}">
         ${group.channels.map(tvChannelButtonHtml).join('')}
       </div>
     </section>`).join('');
  const lastChannel = model.lastChannel
    ? `<p class="tv-last-channel">Último canal: <b>${escHtml(tvChannelLabel(model.lastChannel))}</b> — CH+/CH- troca, "último canal" volta.</p>`
    : '';
  const favorites = model.favorites.length
    ? `<section class="tv-section" aria-label="Aplicativos favoritos">
         <h2>Favoritos</h2>
         <div class="tv-apps tv-apps-${escHtml(cfg.iconSize)}" style="--tv-columns:${model.columns}">
           ${model.favorites.map(tvAppButtonHtml).join('')}
         </div>
       </section>`
    : '<p class="muted">Nenhum favorito ainda. Em Ajustes → TV, marca os aplicativos que você mais usa.</p>';
  const others = model.apps.filter((app) => !app.favorite);
  const all = others.length
    ? `<section class="tv-section" aria-label="Todos os aplicativos">
         <h2>Aplicativos</h2>
         <div class="tv-apps tv-apps-${escHtml(cfg.iconSize)}" style="--tv-columns:${model.columns}">
           ${others.map(tvAppButtonHtml).join('')}
         </div>
       </section>`
    : '';
  const actions = model.actions.map((action) =>
    `<button type="button" data-tv-action="${escHtml(action.id)}">${escHtml(action.label)}</button>`).join('');
  return `<div class="tv-clean-home">
    ${header}
    ${lastChannel}
    ${favoriteChannels}
    ${channelSections}
    ${favorites}
    ${all}
    <nav id="tv-actions">${actions}</nav>
    <p class="muted">Setas do controle navegam, OK escolhe, voltar sai. Ou diz "abre a Netflix".</p>
  </div>`;
}

function tvHomeSignature(settings, extras) {
  const model = tvHomeModel(settings, extras);
  return JSON.stringify([
    model.settings, model.clock, model.date, model.weather, model.next,
    model.favorites.map((app) => app.id), model.apps.map((app) => app.id),
    model.channelGroups.map((group) => [group.source.id, group.channels.map((c) => c.id)]),
    model.favoriteChannels.map((c) => c.id),
    model.lastChannel ? model.lastChannel.id : null,
  ]);
}

function tvAppsReply(settings) {
  const favorites = favoriteTvApps(settings);
  return favorites.length
    ? `Na tela da TV, seus favoritos são: ${favorites.map((app) => app.label).join(', ')}. ` +
      'Diz "abre a Netflix" ou usa as setas do controle. Para organizar, Ajustes → TV.'
    : 'Ainda não há favoritos na TV. Em Ajustes → TV você marca os aplicativos que mais usa.';
}

const api = {
  TV_PLATFORMS,
  TV_ICON_SIZES,
  TV_APPS,
  DEFAULT_FAVORITES,
  defaultTvSettings,
  normalizeTvSettings,
  tvCatalog,
  visibleTvApps,
  favoriteTvApps,
  findTvApp,
  searchTvApps,
  toggleTvFavorite,
  moveTvFavorite,
  setTvAppVisible,
  addCustomTvApp,
  tvGridMove,
  tvGridColumns,
  detectTvPlatform,
  resolveTvPlatform,
  tvLaunchPlan,
  mergeInstalledTvApps,
  readInstalledTvApps,
  TV_CHANNEL_SOURCES,
  TV_TUNER_INPUTS,
  TV_OPEN_CHANNELS,
  TV_SAMSUNG_CHANNELS,
  TV_STREAMING_CHANNEL_APPS,
  defaultChannelSettings,
  normalizeChannelSettings,
  tvChannelCatalog,
  visibleTvChannels,
  favoriteTvChannels,
  tvChannelsBySource,
  lastTvChannel,
  findTvChannel,
  toggleTvChannelFavorite,
  moveTvChannelFavorite,
  setTvChannelVisible,
  setTvChannelSource,
  moveTvChannelSource,
  setTvChannelNumber,
  addCustomTvChannel,
  tuneTvChannel,
  stepTvChannel,
  returnToPreviousTvChannel,
  tvChannelLabel,
  tvChannelTunePlan,
  tvChannelsReply,
  tvHomeModel,
  renderTvHome,
  tvHomeSignature,
  tvAppsReply,
};

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.HeyJarvisTv = api;
})();
