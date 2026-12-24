'use strict';

/**
 * Plataformas e modos do Hey Jarvis (Fase 6: celular, TVs e carro).
 *
 * Princípio do usuário: open source e multiplataforma, mesma base web.
 * Um modo por tipo de tela — PC (pílula), Celular (app responsivo/PWA),
 * TV (Samsung Tizen, LG webOS, Android TV: controle remoto) e Carro
 * (central multimídia Android / Android Automotive: botões grandes,
 * voz primeiro). "Automático" detecta pela tela/UA; nos Ajustes ele
 * pode forçar qualquer modo.
 *
 * Núcleo puro (sem DOM/Electron): detecção, navegação espacial por
 * setas do controle remoto e o manifest/service worker do PWA.
 * Quem aplica é cada plataforma, então a regra fica igual em todas.
 */

(function () {
'use strict';

const DEFAULT_MODE = 'auto';

const MODES = [
  { id: 'auto', label: 'Automático', hint: 'Detecta pela tela e pelo aparelho.' },
  { id: 'pc', label: 'PC', hint: 'Pílula no topo da tela (Windows/Mac/Linux).' },
  { id: 'celular', label: 'Celular', hint: 'App responsivo, botão de falar grande.' },
  { id: 'tv', label: 'TV', hint: 'Samsung, LG e Android TV: navega pelo controle remoto.' },
  { id: 'carro', label: 'Carro', hint: 'Central multimídia Android: velocímetro, RPM e voz primeiro.' },
];

/** Aceita só ids conhecidos; qualquer outra coisa cai em automático. */
function normalizeMode(value) {
  return MODES.some((m) => m.id === value) ? value : DEFAULT_MODE;
}

/**
 * detectMode({ width, height, userAgent, touch, standalone }) -> modo real
 * ('pc'|'celular'|'tv'|'carro'). Heurísticas simples e honestas:
 * - UA de TV (Tizen/webOS/Android TV/SmartTV) -> tv
 * - UA de central de carro (Android Automotive/AAOS/head unit) -> carro
 * - tela pequena com toque -> celular
 * - tela bem grande sem toque -> tv (sofá, longe da tela)
 * - resto -> pc
 * Modo forçado nos Ajustes sempre vence a detecção (resolveMode).
 */
function detectMode(env) {
  const e = env || {};
  const ua = String(e.userAgent || '').toLowerCase();
  const width = Number(e.width) || 0;
  const height = Number(e.height) || 0;
  if (/tizen|webos|smart-?tv|android tv|googletv|aft[smb]|bravia|viera|netcast/.test(ua)) return 'tv';
  if (/android automotive|aaos|head ?unit|carplay|automotive/.test(ua)) return 'carro';
  const touch = Boolean(e.touch);
  const small = width > 0 && Math.min(width, height || width) <= 820;
  if (small && (touch || /android|iphone|ipad|mobile/.test(ua))) return 'celular';
  if (width >= 1600 && !touch && /android/.test(ua)) return 'tv'; // Android TV sem UA claro
  return 'pc';
}

/** Modo efetivo: forçado nos Ajustes vence; automático detecta. */
function resolveMode(setting, env) {
  const mode = normalizeMode(setting);
  return mode === 'auto' ? detectMode(env) : mode;
}

/** Classe CSS do modo forçado ('auto' vira 'pc' sem ambiente p/ detectar). */
function modeClass(mode) {
  const normalized = normalizeMode(mode);
  return `mode-${normalized === 'auto' ? 'pc' : normalized}`;
}

/** Classe CSS já resolvida (para aplicar no body). */
function resolvedModeClass(setting, env) {
  return `mode-${resolveMode(setting, env)}`;
}

function modeLabel(mode) {
  const found = MODES.find((m) => m.id === normalizeMode(mode));
  return found ? found.label : 'Automático';
}

/* ------------------------------------------------------------------ */
/* Tamanho da tela: 7", 9" e 10", horizontal ou vertical               */
/* Pedido do usuário em 2026-12-22: dimensionar sempre para telas de   */
/* 7, 9 e 10 polegadas (centrais multimídia, tablets, TVs pequenas),   */
/* na horizontal ou vertical, com reconhecimento automático.          */
/* ------------------------------------------------------------------ */

const SCREEN_SIZES = [
  { id: 'auto', label: 'Automático', inches: null },
  { id: '7', label: '7 polegadas', inches: 7 },
  { id: '9', label: '9 polegadas', inches: 9 },
  { id: '10', label: '10 polegadas', inches: 10 },
];

const DEFAULT_SCREEN_SIZE = 'auto';

function normalizeScreenSize(value) {
  const id = String(value == null ? '' : value).replace(/["″pol]/gi, '').trim().toLowerCase();
  return SCREEN_SIZES.some((s) => s.id === id) ? id : DEFAULT_SCREEN_SIZE;
}

/** Arredonda uma diagonal estimada para 7, 9 ou 10 polegadas. */
function snapScreenInches(inches) {
  const n = Number(inches);
  if (!Number.isFinite(n) || n <= 0) return 9;
  if (n < 8) return 7;
  if (n < 9.35) return 9;
  return 10;
}

/**
 * detectScreen(env) -> perfil da tela.
 * env: { width, height (px CSS do viewport), devicePixelRatio,
 *        dpi (ppi físico, se a plataforma expuser),
 *        physicalDiagonalInches (se a plataforma souber) }
 *
 * Honestidade: navegador não expõe a polegada física de forma
 * confiável. Com dpi/diagonal física, a conta é exata; sem isso,
 * estima pela diagonal em px CSS na densidade de referência de
 * 160 dpi (a base do dp no Android — central de 7" 1024×600 cai
 * perto de 7, a de 9" 1280×720 perto de 9) e marca a confiança
 * como "estimada". Nos Ajustes dá para forçar 7/9/10.
 */
function detectScreen(env) {
  const e = env || {};
  const width = Math.max(0, Number(e.width) || 0);
  const height = Math.max(0, Number(e.height) || 0);
  const dpr = Number(e.devicePixelRatio) > 0 ? Number(e.devicePixelRatio) : 1;
  const diagonalCss = Math.sqrt(width * width + height * height);
  let estimatedInches = null;
  let confidence = 'estimada';
  if (Number(e.physicalDiagonalInches) > 0) {
    estimatedInches = Number(e.physicalDiagonalInches);
    confidence = 'fisica';
  } else if (Number(e.dpi) > 0) {
    estimatedInches = (diagonalCss * dpr) / Number(e.dpi);
    confidence = 'fisica';
  } else if (diagonalCss > 0) {
    estimatedInches = diagonalCss / 160;
  }
  const orientation = width >= height ? 'paisagem' : 'retrato';
  return screenProfile(snapScreenInches(estimatedInches), orientation, {
    width, height, devicePixelRatio: dpr,
    aspect: height > 0 ? Math.round((width / height) * 100) / 100 : null,
    diagonalCssPx: Math.round(diagonalCss),
    estimatedDiagonalInches: estimatedInches == null
      ? null : Math.round(estimatedInches * 10) / 10,
    confidence,
    forced: false,
  });
}

/**
 * Perfil de layout para um tamanho/orientação: escala da interface,
 * escala dos mostradores do carro, colunas da grade de telemetria e
 * arranjo do painel (lado a lado na horizontal, empilhado na vertical).
 */
function screenProfile(inches, orientation, extra) {
  const size = [7, 9, 10].includes(Number(inches)) ? Number(inches) : 9;
  const orient = orientation === 'retrato' ? 'retrato' : 'paisagem';
  const scales = {
    '7-paisagem': { uiScale: 0.9, gaugeScale: 0.85, fontScale: 0.92 },
    '7-retrato': { uiScale: 0.85, gaugeScale: 0.8, fontScale: 0.9 },
    '9-paisagem': { uiScale: 1, gaugeScale: 1, fontScale: 1 },
    '9-retrato': { uiScale: 0.95, gaugeScale: 0.92, fontScale: 0.97 },
    '10-paisagem': { uiScale: 1.08, gaugeScale: 1.12, fontScale: 1.06 },
    '10-retrato': { uiScale: 1.02, gaugeScale: 1.02, fontScale: 1.03 },
  };
  const scale = scales[`${size}-${orient}`];
  return {
    inches: size,
    orientation: orient,
    orientationLabel: orient === 'paisagem' ? 'horizontal' : 'vertical',
    label: `${size} polegadas ${orient === 'paisagem' ? 'horizontal' : 'vertical'}`,
    layout: orient === 'paisagem' ? 'lado-a-lado' : 'empilhado',
    tileColumns: orient === 'paisagem' ? 3 : 2,
    ...scale,
    ...(extra || {}),
  };
}

/**
 * Tamanho efetivo: forçado nos Ajustes vence a detecção do tamanho,
 * mas a orientação continua sendo a real da tela (girar a tela gira
 * o layout mesmo com o tamanho forçado).
 */
function resolveScreen(setting, env) {
  const detected = detectScreen(env);
  const forced = normalizeScreenSize(setting);
  if (forced === 'auto') return detected;
  return screenProfile(Number(forced), detected.orientation, {
    width: detected.width, height: detected.height,
    devicePixelRatio: detected.devicePixelRatio, aspect: detected.aspect,
    diagonalCssPx: detected.diagonalCssPx,
    estimatedDiagonalInches: detected.estimatedDiagonalInches,
    confidence: 'forcada', forced: true,
  });
}

/** Classes CSS do perfil: "screen-9 screen-paisagem screen-lado-a-lado". */
function screenClass(profile) {
  const p = profile && profile.inches ? profile : screenProfile(9, 'paisagem');
  return `screen-${p.inches} screen-${p.orientation} screen-${p.layout}`;
}

/** Frase simples para os Ajustes ("Tela detectada: 9 polegadas…"). */
function screenReply(profile) {
  const p = profile || screenProfile(9, 'paisagem');
  const how = p.forced ? 'forçada nos Ajustes'
    : p.confidence === 'fisica' ? 'medida pela plataforma'
    : 'estimada pelo tamanho da janela';
  return `Tela ${p.label} (${how}). Layout ${p.layout === 'empilhado' ? 'empilhado, um mostrador embaixo do outro' : 'lado a lado'}.`;
}

/* ------------------------------------------------------------------ */
/* Controle remoto (TV) e teclado: setas, OK, voltar                   */
/* ------------------------------------------------------------------ */

/**
 * keyToAction(key) -> 'up'|'down'|'left'|'right'|'ok'|'back'|
 * 'channel-up'|'channel-down'|'voice'|null
 * Cobre teclado comum, Tizen (Return = 10009 vira 'BrowserBack'/
 * 'GoBack' em alguns firmwares), webOS (Back) e Android TV.
 * 'voice' é o botão de microfone do controle remoto: com o Jarvis
 * aberto/em foco, ele vira push-to-talk dele; com o Jarvis
 * fechado, quem recebe é o assistente do fabricante (Bixby na
 * Samsung, Alexa/Google conforme a TV) — nenhum app comum toma
 * esse botão fora de foco. 'channel-up/down' é o CH+/CH-.
 */
function keyToAction(key) {
  const k = String(key || '');
  if (k === 'ArrowUp') return 'up';
  if (k === 'ArrowDown') return 'down';
  if (k === 'ArrowLeft') return 'left';
  if (k === 'ArrowRight') return 'right';
  if (k === 'Enter' || k === ' ' || k === 'OK' || k === 'Select') return 'ok';
  if (k === 'Escape' || k === 'Backspace' || k === 'BrowserBack' ||
      k === 'GoBack' || k === 'Back' || k === 'XF86Back') return 'back';
  if (k === 'ChannelUp' || k === 'MediaChannelUp' || k === 'XF86ChannelUp') return 'channel-up';
  if (k === 'ChannelDown' || k === 'MediaChannelDown' || k === 'XF86ChannelDown') return 'channel-down';
  if (k === 'Voice' || k === 'MediaVoice' || k === 'XF86Voice' ||
      k === 'Microphone' || k === 'Assistant' || k === 'Search') return 'voice';
  return null;
}

/**
 * moveFocus(rects, currentIndex, direction) -> próximo índice (ou o atual
 * se não houver para onde ir). Navegação espacial simples: entre os
 * elementos na direção pedida, escolhe o de menor distância ponderada
 * (avanço na direção + desvio lateral). É o que faz a seta do controle
 * remoto andar pela grade de botões da TV/carro sem mouse.
 * rects: [{ x, y, width, height }] na ordem do DOM.
 */
function moveFocus(rects, currentIndex, direction) {
  const list = Array.isArray(rects) ? rects : [];
  if (!list.length) return -1;
  const current = list[currentIndex] ? currentIndex : 0;
  const from = center(list[current]);
  let best = current;
  let bestScore = Infinity;
  list.forEach((rect, index) => {
    if (index === current) return;
    const to = center(rect);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    let advance;
    let lateral;
    if (direction === 'right') { advance = dx; lateral = Math.abs(dy); }
    else if (direction === 'left') { advance = -dx; lateral = Math.abs(dy); }
    else if (direction === 'down') { advance = dy; lateral = Math.abs(dx); }
    else if (direction === 'up') { advance = -dy; lateral = Math.abs(dx); }
    else return;
    if (advance <= 1) return; // precisa estar de verdade na direção
    const score = advance + lateral * 2;
    if (score < bestScore) { bestScore = score; best = index; }
  });
  return best;
}

function center(rect) {
  const r = rect || {};
  return {
    x: (Number(r.x) || 0) + (Number(r.width) || 0) / 2,
    y: (Number(r.y) || 0) + (Number(r.height) || 0) / 2,
  };
}

/* ------------------------------------------------------------------ */
/* PWA (celular): manifest + service worker da mesma base web          */
/* ------------------------------------------------------------------ */

/**
 * Manifest do PWA: é o que permite "Adicionar à tela inicial" no
 * Android/iOS e abrir como app, sem loja. Ícone em SVG embutido
 * (data URI) para a base continuar um arquivo só quando hospedada.
 */
function buildManifest(options) {
  const o = options || {};
  const name = o.name || 'Hey Jarvis';
  const icon = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">' +
    '<rect width="512" height="512" rx="112" fill="#02090f"/>' +
    '<circle cx="256" cy="256" r="150" fill="none" stroke="#22d3ee" stroke-width="26"/>' +
    '<circle cx="256" cy="256" r="62" fill="#22d3ee"/></svg>');
  return {
    name,
    short_name: name,
    description: 'Assistente pessoal de voz open source e multiplataforma.',
    lang: 'pt-BR',
    start_url: o.startUrl || '.',
    scope: o.scope || '.',
    display: 'standalone',
    orientation: 'any',
    background_color: '#02090f',
    theme_color: '#02090f',
    icons: [
      { src: icon, sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: icon, sizes: '512x512', type: 'image/svg+xml', purpose: 'maskable' },
    ],
  };
}

/**
 * Fonte do service worker (cache da casca do app para abrir offline;
 * comandos locais funcionam sem internet, nuvem pede rede como sempre).
 * Fica como texto gerado para a versão hospedada gravar sw.js; no HTML
 * único de teste não há service worker (arquivo local não registra SW).
 */
function serviceWorkerSource(cacheName) {
  const cache = String(cacheName || 'hey-jarvis-v1').replace(/[^\w-]/g, '');
  return [
    "'use strict';",
    `const CACHE = '${cache}';`,
    "self.addEventListener('install', (event) => {",
    "  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './index.html']))",
    "    .then(() => self.skipWaiting()));",
    '});',
    "self.addEventListener('activate', (event) => {",
    '  event.waitUntil(caches.keys()',
    '    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))',
    '    .then(() => self.clients.claim()));',
    '});',
    "self.addEventListener('fetch', (event) => {",
    "  if (event.request.method !== 'GET') return;",
    '  event.respondWith(fetch(event.request)',
    '    .then((response) => {',
    '      const copy = response.clone();',
    '      caches.open(CACHE).then((c) => c.put(event.request, copy));',
    '      return response;',
    '    })',
    '    .catch(() => caches.match(event.request)));',
    '});',
    '',
  ].join('\n');
}

/**
 * Resumo honesto por plataforma (usado nos Ajustes e na documentação):
 * o que cada tela entrega e onde está o limite da plataforma.
 */
const PLATFORM_NOTES = [
  {
    id: 'celular', label: 'Celular Android/iOS',
    works: 'App pela tela inicial (PWA), botão de falar grande, notificações de timer/lembrete, sincronização com os outros aparelhos.',
    limit: 'Chamado "Hey Jarvis" contínuo com a tela apagada é limitado pelo sistema: no celular, o caminho é tocar no botão ou usar o atalho/assistente do aparelho.',
  },
  {
    id: 'tv', label: 'TVs Samsung, LG e Android TV',
    works: 'Tela imersiva com relógio, clima e próxima tarefa; navegação completa pelo controle remoto (setas, OK, voltar); voz quando a TV tem microfone no controle.',
    limit: 'Publicar nas lojas Tizen/webOS/Android TV é empacotamento da Fase 7; até lá, abre pelo navegador da TV ou pela base hospedada.',
  },
  {
    id: 'carro', label: 'Carro (central Android / Android Automotive)',
    works: 'Jarvis completo como app na central: modo carro com velocímetro digital, RPM, varredura de erros antes de sair, música e mensagens com confirmação falada.',
    limit: 'No Android Auto (celular projetado) não existe categoria de assistente de voz para terceiros: não substitui o assistente do Google nem o botão do volante; entra em mídia/navegação.',
  },
];

const api = {
  MODES,
  DEFAULT_MODE,
  SCREEN_SIZES,
  DEFAULT_SCREEN_SIZE,
  normalizeScreenSize,
  snapScreenInches,
  detectScreen,
  screenProfile,
  resolveScreen,
  screenClass,
  screenReply,
  PLATFORM_NOTES,
  normalizeMode,
  detectMode,
  resolveMode,
  modeClass,
  resolvedModeClass,
  modeLabel,
  keyToAction,
  moveFocus,
  buildManifest,
  serviceWorkerSource,
};

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.HeyJarvisPlatform = api;
})();
