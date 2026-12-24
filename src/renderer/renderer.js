'use strict';
/* Hey Jarvis — renderer (Fase 1: voz). Estado via window.jarvis (preload);
   voz via HeyJarvisVoice (src/renderer/voice.js + núcleo src/core/voice.js). */

const $ = (s) => document.querySelector(s);
const TABS = ['Início', 'Tarefas', 'Hábitos', 'Timers', 'Notas', 'Música', 'Monitor', 'Ajustes'];
const SETTINGS_MENUS = ['Perfil', 'Aparência', 'Voz', 'Som', 'Lugares favoritos',
  'Aplicativos', 'Inteligência', 'Integrações', 'Sincronização', 'TV', 'Carro', 'Alta velocidade', 'Atualizações', 'Sistema'];

let state = null;
let tab = 'Início';
let settingsMenu = 'Aparência';
let expanded = false;
let cloudStatus = { aiKeyConfigured: false, ttsKeyConfigured: false, ttsVoiceConfigured: false };
let systemInfo = null;
let voice = null;
let pendingAction = null; // confirmação pendente (ex.: apagar tarefa)
let weatherCache = null; // { at, city, result } — widget do Início sem refetch a cada render
let immersiveOn = false;
let immersiveInterval = null;
let chatHistory = []; // histórico curto do cérebro (Fase 3)
const Media = () => window.HeyJarvisMedia;
let musicCtl = null; // criado no init, sobre state.music
const Prod = () => window.HeyJarvisProductivity;
const Integ = () => window.HeyJarvisIntegrations;
let integrationHub = null; // criado no init, lendo state.settings a cada comando
let spotifyPkce = null; // verifier PKCE só em memória, até trocar o código
let setupOpenFor = null; // assistente do cadastro único aberto p/ 'google'|'spotify'
let setupError = {}; // erro de validação do Client ID, por serviço
let setupDraft = {}; // Client ID digitado (não perde ao re-renderizar com erro)
const Plat = () => window.HeyJarvisPlatform;
const SyncCore = () => window.HeyJarvisSync;
const CarCore = () => window.HeyJarvisCar;
const TvCore = () => window.HeyJarvisTv;
const MonitorCore = () => window.HeyJarvisMonitor;
const ActivityCore = () => window.HeyJarvisActivity;
let activityTimeline = null; // linha do tempo ao vivo (criada no init)
let bootLog = null; // log local de abertura (base do launcher da Fase 7)
let bootFailed = false;
let syncEngine = null; // criado no init a partir de settings.sync
let carGpsSpeedMs = null; // velocidade do GPS do aparelho (modo carro)
let carWatchId = null;
let carRunTracker = null; // tempo ligado calculado (quando OBD2/CAN não dão)
let carAlertsSpoken = new Set(); // alerta fala uma vez, na transição
let carPanelRenderedSignature = null; // redesenha o painel só quando muda
let tvHomeRenderedSignature = null; // idem: não rouba o foco do controle a cada relógio
let monitorSnapshot = null; // último retrato do PC (temperatura/uptime/RAM/discos)
let monitorHistory = null; // histórico curto p/ gráfico (criado no init)
let monitorActiveAlerts = []; // ids fora do normal (alerta fala uma vez, na transição)
let monitorLastRefresh = 0;
let monitorRefreshing = false;

const uid = () => Math.random().toString(36).slice(2, 10);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function persist(patch) {
  state = await window.jarvis.saveState(patch || state);
  return state;
}

function applyTheme() {
  // classList (não className) para não apagar posição nem estado "listening".
  document.body.classList.remove('theme-hud', 'theme-matrix', 'theme-padrao');
  document.body.classList.add(`theme-${state.settings.theme || 'hud'}`);
}

function applyPosition() {
  const core = window.HeyJarvisPosition;
  document.body.classList.remove(...core.POSITIONS.map((p) => core.positionClass(p.id)));
  document.body.classList.add(core.positionClass(state.settings.pillPosition));
}

/* ---------------- Fase 6: modos celular/TV/carro ---------------- */
function currentMode() {
  return Plat().resolveMode(state.settings.deviceMode, {
    width: window.innerWidth, height: window.innerHeight,
    userAgent: navigator.userAgent,
    touch: 'ontouchstart' in window || navigator.maxTouchPoints > 0,
  });
}

/** Perfil da tela (7/9/10", horizontal/vertical): automático ou forçado. */
function currentScreen() {
  return Plat().resolveScreen(state.settings.screenSize, {
    width: window.innerWidth, height: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio || 1,
  });
}

function applyScreen() {
  const profile = currentScreen();
  document.body.classList.remove(
    'screen-7', 'screen-9', 'screen-10',
    'screen-paisagem', 'screen-retrato',
    'screen-lado-a-lado', 'screen-empilhado');
  document.body.classList.add(...Plat().screenClass(profile).split(' '));
  document.body.style.setProperty('--ui-scale', String(profile.uiScale));
  document.body.style.setProperty('--gauge-scale', String(profile.gaugeScale));
  document.body.style.setProperty('--font-scale', String(profile.fontScale));
  return profile;
}

function applyMode() {
  applyScreen();
  const mode = currentMode();
  document.body.classList.remove('mode-pc', 'mode-celular', 'mode-tv', 'mode-carro');
  document.body.classList.add(`mode-${mode}`);
  $('#tv-home').hidden = mode !== 'tv' || expanded;
  $('#car-home').hidden = mode !== 'carro' || expanded;
  if (mode === 'tv') { updateTvHome(); focusFirst('#tv-home .tv-app, #tv-actions button'); }
  if (mode === 'carro') { startCarGps(); updateCarHome(); focusFirst('#car-actions button'); }
  return mode;
}

function focusFirst(selector) {
  const el = document.querySelector(selector);
  if (el) el.focus();
}

function tvSettings() {
  state.settings.tv = TvCore().normalizeTvSettings(state.settings.tv);
  state.settings.monitor = MonitorCore().normalizeMonitorSettings(state.settings.monitor);
  monitorHistory = MonitorCore().createHistory();
  return state.settings.tv;
}

function tvHomeExtras() {
  const clock = Media().immersiveClock(Date.now());
  const city = state.settings.weatherCity || 'São Paulo';
  const task = state.tasks.filter((t) => !t.done)[0];
  const reminder = state.reminders.filter((r) => !r.done && r.at).sort((a, b) => a.at - b.at)[0];
  return {
    clock: clock.time,
    date: clock.date,
    weather: weatherCache && weatherCache.result.ok
      ? `🌤 ${weatherCache.result.place.name}: ${Math.round(weatherCache.result.current.temp)}° e ${weatherCache.result.current.description}`
      : `🌤 Clima em ${city}…`,
    next: [task ? `✔ ${task.text}` : '',
      reminder ? `🔔 ${reminder.text} · ${Prod().fmtWhen(reminder.at, Date.now())}` : '']
      .filter(Boolean).join('   ') || 'Nada pendente. Diz "ajuda" para ver os comandos.',
    env: { userAgent: navigator.userAgent },
  };
}

/** Tela inicial de TV clean: só relógio/clima/tarefa/apps, sem propaganda. */
function updateTvHome() {
  if (!state) return;
  const extras = tvHomeExtras();
  const signature = TvCore().tvHomeSignature(tvSettings(), extras);
  const home = $('#tv-home');
  if (signature !== tvHomeRenderedSignature || !home.innerHTML) {
    const focusedApp = document.activeElement && document.activeElement.dataset
      ? document.activeElement.dataset.tvApp : null;
    const focusedChannel = document.activeElement && document.activeElement.dataset
      ? document.activeElement.dataset.tvChannel : null;
    home.innerHTML = TvCore().renderTvHome(tvSettings(), extras);
    tvHomeRenderedSignature = signature;
    bindTvHome();
    if (focusedApp) {
      const again = home.querySelector(`[data-tv-app="${focusedApp}"]`);
      if (again) again.focus();
    }
    if (focusedChannel) {
      const again = home.querySelector(`[data-tv-channel="${focusedChannel}"]`);
      if (again) again.focus();
    }
  }
  refreshWeatherWidget();
}

function bindTvHome() {
  document.querySelectorAll('[data-tv-action]').forEach((b) => b.onclick = () => {
    const action = b.dataset.tvAction;
    if (action === 'speak') startListening();
    else if (action === 'weather') runCommand('como está o clima');
    else if (action === 'news') runCommand('quais as notícias de hoje');
    else if (action === 'music') runCommand('toca sertanejo');
    else if (action === 'day') runCommand('como está meu dia');
    else if (action === 'panel') { if (!expanded) $('#pill').click(); applyMode(); }
  });
  document.querySelectorAll('[data-tv-app]').forEach((b) => b.onclick = () => openTvApp(b.dataset.tvApp));
  document.querySelectorAll('[data-tv-channel]').forEach((b) => b.onclick = () => openTvChannel(b.dataset.tvChannel));
}

/**
 * Sintoniza/abre um canal pelo melhor caminho da plataforma, sem
 * fingir: streaming abre o app; antena/cabo e Samsung TV Plus são
 * da TV — a ponte nativa (app empacotado) executa quando existir,
 * senão o Jarvis registra o último canal e avisa o caminho.
 */
function openTvChannel(channelIdOrQuery) {
  const channel = TvCore().tvChannelCatalog(tvSettings())
    .find((item) => item.id === channelIdOrQuery) ||
    TvCore().findTvChannel(channelIdOrQuery, tvSettings());
  if (!channel) {
    say('Não achei esse canal. Diz "canais abertos" para ver a grade.');
    return null;
  }
  const tuned = TvCore().tuneTvChannel(tvSettings(), channel.id);
  state.settings.tv = tuned.settings;
  tvHomeRenderedSignature = null;
  const platform = TvCore().resolveTvPlatform(tvSettings(), { userAgent: navigator.userAgent });
  const plan = TvCore().tvChannelTunePlan(tuned.channel, platform, tvSettings());
  const bridge = window.HeyJarvisNativeTv || window.AndroidTvApps;
  let executed = false;
  if (bridge) {
    try {
      if (plan.kind === 'tuner-bridge' && typeof bridge.tuneChannel === 'function') {
        bridge.tuneChannel({ number: plan.number, input: plan.tunerInput, channelId: channel.id });
        executed = true;
      } else if (plan.kind === 'samsung-tv-plus-native' && typeof bridge.openSamsungTvPlus === 'function') {
        bridge.openSamsungTvPlus({ channelId: channel.id });
        executed = true;
      } else if (plan.kind === 'android-intent' && typeof bridge.launchApp === 'function') {
        bridge.launchApp(plan.packageId);
        executed = true;
      }
    } catch { executed = false; }
  }
  if (!executed && plan.ok && plan.url) window.open(plan.url, '_blank');
  updateTvHome();
  say(executed
    ? `${TvCore().tvChannelLabel(tuned.channel)} sintonizado.`
    : plan.note);
  return plan;
}

function stepTvChannelByVoice(direction) {
  const stepped = TvCore().stepTvChannel(tvSettings(), direction);
  if (!stepped.channel) {
    say('Nenhum canal visível na grade. Em Ajustes → TV você liga as fontes de canais.');
    return null;
  }
  state.settings.tv = stepped.settings;
  return openTvChannel(stepped.channel.id);
}

/** Abre um app da TV pelo melhor caminho da plataforma, sem fingir. */
function openTvApp(appIdOrQuery) {
  const app = TvCore().tvCatalog(tvSettings()).find((item) => item.id === appIdOrQuery) ||
    TvCore().findTvApp(appIdOrQuery, tvSettings());
  if (!app) {
    say('Não achei esse aplicativo no catálogo da TV. Diz "meus aplicativos da TV" para ver os favoritos.');
    return null;
  }
  const platform = TvCore().resolveTvPlatform(tvSettings(), { userAgent: navigator.userAgent });
  const plan = TvCore().tvLaunchPlan(app, platform);
  const bridge = window.HeyJarvisNativeTv || window.AndroidTvApps;
  if (plan.ok && plan.kind === 'android-intent' && bridge && typeof bridge.launchApp === 'function') {
    bridge.launchApp(plan.packageId);
  } else if (plan.ok && plan.url) {
    window.open(plan.url, '_blank');
  }
  say(plan.note);
  return plan;
}

function tvSettingsHtml() {
  const cfg = tvSettings();
  const rows = TvCore().tvCatalog(cfg).map((app) => {
    const favorite = cfg.favorites.includes(app.id);
    const visible = !cfg.hidden.includes(app.id);
    const index = cfg.favorites.indexOf(app.id);
    return `<div class="card row tv-setting-row">
      <span><span class="tv-app-icon" style="--tv-app-color:${esc(app.color)}">${esc(app.icon)}</span>
        <b>${esc(app.label)}</b> <span class="muted">${esc(app.category)}</span></span>
      <span>
        <button data-tv-favorite="${app.id}" class="${favorite ? 'on' : ''}">${favorite ? '★ favorito' : '☆ favoritar'}</button>
        <button data-tv-move="${app.id}:left" ${!favorite || index === 0 ? 'disabled' : ''} title="Mover para a esquerda">◀</button>
        <button data-tv-move="${app.id}:right" ${!favorite || index === cfg.favorites.length - 1 ? 'disabled' : ''} title="Mover para a direita">▶</button>
        <label><input type="checkbox" data-tv-visible="${app.id}" ${visible ? 'checked' : ''}> aparece</label>
      </span>
    </div>`;
  }).join('');
  const ch = cfg.channels;
  const sourceRows = ch.sourceOrder.map((sourceId, index) => {
    const source = TvCore().TV_CHANNEL_SOURCES.find((item) => item.id === sourceId);
    return `<div class="card row tv-setting-row">
      <span><b>${esc(source.label)}</b> <span class="muted">${esc(source.hint)}</span></span>
      <span>
        <button data-tv-source-move="${sourceId}:left" ${index === 0 ? 'disabled' : ''} title="Subir na grade">◀</button>
        <button data-tv-source-move="${sourceId}:right" ${index === ch.sourceOrder.length - 1 ? 'disabled' : ''} title="Descer na grade">▶</button>
        <label><input type="checkbox" data-tv-source="${sourceId}" ${ch.sources[sourceId] ? 'checked' : ''}> aparece</label>
      </span>
    </div>`;
  }).join('');
  const channelRows = TvCore().tvChannelCatalog(cfg).map((channel) => {
    const favorite = ch.favorites.includes(channel.id);
    const visible = !ch.hidden.includes(channel.id);
    const index = ch.favorites.indexOf(channel.id);
    const source = TvCore().TV_CHANNEL_SOURCES.find((item) => item.id === channel.source);
    return `<div class="card row tv-setting-row">
      <span><b>${esc(TvCore().tvChannelLabel(channel))}</b>
        <span class="muted">${esc(source ? source.label : channel.source)}</span></span>
      <span>
        <input type="text" inputmode="decimal" size="5" placeholder="nº"
          data-tv-channel-number="${channel.id}" value="${esc(channel.number)}"
          title="Número do canal na sua cidade/operadora">
        <button data-tv-channel-favorite="${channel.id}" class="${favorite ? 'on' : ''}">${favorite ? '★ favorito' : '☆ favoritar'}</button>
        <button data-tv-channel-move="${channel.id}:left" ${!favorite || index === 0 ? 'disabled' : ''} title="Mover para a esquerda">◀</button>
        <button data-tv-channel-move="${channel.id}:right" ${!favorite || index === ch.favorites.length - 1 ? 'disabled' : ''} title="Mover para a direita">▶</button>
        <label><input type="checkbox" data-tv-channel-visible="${channel.id}" ${visible ? 'checked' : ''}> aparece</label>
      </span>
    </div>`;
  }).join('');
  return `<p>Tela inicial <b>clean, sem propagandas</b> e sem recomendações patrocinadas: só relógio, clima, próxima tarefa e os aplicativos que você escolher.</p>
    <p>Plataforma da TV</p>
    <div class="opt-row">${TvCore().TV_PLATFORMS.map((platform) =>
      `<button data-tv-platform="${platform.id}" class="${cfg.platform === platform.id ? 'on' : ''}" title="${esc(platform.hint)}">${esc(platform.label)}</button>`).join('')}</div>
    <p class="muted">${esc((TvCore().TV_PLATFORMS.find((platform) => platform.id === cfg.platform) || {}).hint || '')}</p>
    <p>Tamanho dos ícones</p>
    <div class="opt-row">${TvCore().TV_ICON_SIZES.map((size) =>
      `<button data-tv-icon-size="${size.id}" class="${cfg.iconSize === size.id ? 'on' : ''}">${esc(size.label)}</button>`).join('')}</div>
    <p>
      <label><input type="checkbox" data-tv-block="showClock" ${cfg.showClock ? 'checked' : ''}> relógio e data</label>
      <label><input type="checkbox" data-tv-block="showWeather" ${cfg.showWeather ? 'checked' : ''}> clima</label>
      <label><input type="checkbox" data-tv-block="showNext" ${cfg.showNext ? 'checked' : ''}> próxima tarefa/lembrete</label>
    </p>
    <p><b>Canais</b> — fontes da grade (liga/desliga e reordena com ◀ ▶):</p>
    ${sourceRows}
    <p>Entrada dos canais abertos (fica registrado para a sintonia na TV)</p>
    <div class="opt-row">${TvCore().TV_TUNER_INPUTS.map((input) =>
      `<button data-tv-tuner="${input.id}" class="${ch.tunerInput === input.id ? 'on' : ''}">${esc(input.label)}</button>`).join('')}</div>
    <p>Canais: favorita, reordena, esconde e ajusta o <b>número</b> (muda por cidade/operadora; os de exemplo são da Grande São Paulo). Por voz: "coloca na Globo", "canal cinco", "sobe o canal", "último canal".</p>
    ${channelRows}
    <div class="card"><p>Adicionar canal (aberto, Samsung TV Plus ou outro)</p>
      <input type="text" id="tv-custom-channel-label" placeholder="Nome do canal">
      <input type="text" id="tv-custom-channel-number" placeholder="Número (opcional, ex.: 5.1)">
      <select id="tv-custom-channel-source">
        ${TvCore().TV_CHANNEL_SOURCES.map((source) =>
          `<option value="${source.id}">${esc(source.label)}</option>`).join('')}
      </select>
      <p><button id="tv-custom-channel-add" type="button">Adicionar canal</button></p>
    </div>
    <p class="muted">Sintonizar antena/cabo e abrir o Samsung TV Plus são funções da TV: no app empacotado o Jarvis manda pela ponte nativa; nesta versão ele registra o último canal, mostra a grade e avisa o caminho no controle. O botão de voz do controle, com o Jarvis aberto/em foco, vira o microfone dele (push-to-talk); com o Jarvis fechado, chama o assistente do fabricante (Bixby/Alexa/Google).</p>
    <p>Aplicativos: favorita, reordena com ◀ ▶ e esconde o que não usa. Esconder aqui <b>não desinstala</b> nada da TV.</p>
    ${rows}
    <div class="card"><p>Adicionar aplicativo que já está na sua TV</p>
      <input type="text" id="tv-custom-label" placeholder="Nome do aplicativo">
      <input type="text" id="tv-custom-url" placeholder="Endereço web https:// (opcional)">
      <input type="text" id="tv-custom-package" placeholder="Pacote Android TV (opcional, ex.: com.exemplo.tv)">
      <p><button id="tv-custom-add" type="button">Adicionar aos favoritos</button></p>
    </div>
    <p class="muted">Limite honesto: dentro do Jarvis a tela é limpa, mas a tela inicial do fabricante continua dele — nenhum app comum desinstala app do sistema nem apaga a propaganda do sistema da TV. O caminho é deixar o Jarvis como tela principal onde a TV permitir. Na Android TV, com a ponte nativa, ele lê os instalados e abre pelo pacote; na Samsung/LG, a lista não é exposta para a web, então vale este catálogo configurável.</p>
    <p><button id="tv-mode" type="button">Ativar modo TV</button></p>`;
}

function carHud() {
  if (!carRunTracker) carRunTracker = CarCore().createEngineRunTracker();
  const hud = CarCore().combineTelemetry({
    obd: {},
    can: null,
    gpsSpeedMs: carGpsSpeedMs,
    calculatedEngineOnSeconds: carRunTracker.seconds(),
  });
  const engineOn = hud.telemetry.engineOnSeconds;
  carRunTracker.update({
    rpm: hud.rpm,
    engineOnSeconds: engineOn.available && engineOn.source !== 'calculado' ? engineOn.value : null,
  });
  return hud;
}

function carPanelOptions() {
  const carCfg = state.settings.car || {};
  return {
    panel: carCfg.panel, center: carCfg.center, custom: carCfg.custom,
    extras: {
      clock: Media().immersiveClock(Date.now()).time,
      outsideTempC: weatherCache && weatherCache.result.ok ? weatherCache.result.current.temp : null,
      music: state.music,
      tankLiters: carCfg.tankLiters, avgConsumptionKmL: carCfg.avgConsumptionKmL,
    },
  };
}

function updateCarHome() {
  if (!state) return;
  const hud = carHud();
  const options = carPanelOptions();
  const signature = CarCore().carPanelSignature(hud, options);
  const panelEl = $('#car-panel');
  if (signature !== carPanelRenderedSignature || !panelEl.innerHTML) {
    panelEl.innerHTML = CarCore().renderCarPanel(hud, options);
    carPanelRenderedSignature = signature;
  } else {
    const model = CarCore().carPanelModel(hud, options);
    document.querySelectorAll('[data-gauge-needle]').forEach((needle) => {
      const gauge = model.gauges[needle.dataset.gaugeNeedle];
      const angle = gauge && gauge.angle != null ? gauge.angle : CarCore().GAUGE_START_DEG;
      needle.style.transform = `rotate(${angle}deg)`;
    });
    document.querySelectorAll('[data-gauge-value]').forEach((el) => {
      const kind = el.dataset.gaugeValue;
      if (model.panel === 'esportivo' && kind === 'rpm') el.textContent = hud.speedLabel;
      else if (model.panel === 'mapa') el.textContent = kind === 'rpm' ? hud.rpmLabel : hud.speedLabel;
      else if (model.panel === 'meu-painel' && model.gauges[kind]) el.textContent = model.gauges[kind].display;
    });
    document.querySelectorAll('[data-car-digital]').forEach((el) => {
      el.textContent = el.dataset.carDigital === 'speed' ? hud.speedLabel : hud.rpmLabel;
      if (el.dataset.carDigital === 'rpm') {
        el.className = hud.rpmZone === 'vermelho' ? 'rpm-vermelho' : hud.rpmZone === 'alto' ? 'rpm-alto' : '';
      }
    });
  }
  const alertEl = $('#car-alert');
  if (hud.alerts.length) {
    const worst = hud.alerts.some((a) => a.level === 'critical') ? 'critical' : 'warning';
    alertEl.hidden = false;
    alertEl.className = `alert-${worst}`;
    alertEl.textContent = '⚠ ' + hud.alerts.map((a) => a.message).join(' ');
    const fresh = hud.alerts.filter((a) => !carAlertsSpoken.has(a.id));
    if (fresh.length && voice) {
      fresh.forEach((a) => carAlertsSpoken.add(a.id));
      say(fresh[0].message, true);
    }
  } else {
    alertEl.hidden = true;
    alertEl.textContent = '';
    carAlertsSpoken.clear();
  }
  const sourceLabel = { can: 'rede CAN', obd2: 'OBD2', gps: 'GPS do aparelho' }[hud.speedSource];
  $('#car-source').textContent = sourceLabel
    ? `Velocidade via ${sourceLabel}${hud.rpmSource ? ` · RPM via ${hud.rpmSource === 'can' ? 'rede CAN' : 'OBD2'}` : ''}`
    : 'Sem dados de velocidade ainda.';
  $('#car-note').textContent = hud.note;
}

function startCarGps() {
  if (carWatchId != null || !navigator.geolocation) return;
  carWatchId = navigator.geolocation.watchPosition(
    (pos) => { carGpsSpeedMs = pos.coords.speed; updateCarHome(); },
    () => { carGpsSpeedMs = null; },
    { enableHighAccuracy: true },
  );
}

function notifySystem(title, body) {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(title, { body });
    }
  } catch { /* sem permissão: o aviso visual/falado já aconteceu */ }
}

/* ---------------- Monitoramento do PC/Notebook ----------------
   Temperatura, tempo ligado, memória interna e cada disco, ao vivo.
   Dados reais vêm do processo principal (src/main/system.js); a
   bateria completa aqui via navigator.getBattery() quando houver. */
function monitorSettings() {
  state.settings.monitor = MonitorCore().normalizeMonitorSettings(state.settings.monitor);
  return state.settings.monitor;
}

async function refreshMonitor(force) {
  if (!state || monitorRefreshing) return monitorSnapshot;
  const cfg = monitorSettings();
  const now = Date.now();
  if (!force && monitorSnapshot && now - monitorLastRefresh < cfg.intervalSeconds * 1000) {
    return monitorSnapshot;
  }
  monitorRefreshing = true;
  try {
    const info = await window.jarvis.getSystemInfo();
    systemInfo = info;
    if (info && info.batteryPercent == null && navigator.getBattery) {
      try {
        const battery = await navigator.getBattery();
        info.batteryPercent = Math.round(battery.level * 100);
        info.batteryCharging = Boolean(battery.charging);
      } catch { /* bateria não exposta neste sistema */ }
    }
    monitorSnapshot = MonitorCore().normalizeSnapshot(info);
    if (!monitorHistory) monitorHistory = MonitorCore().createHistory();
    MonitorCore().pushSample(monitorHistory, monitorSnapshot);
    monitorLastRefresh = Date.now();
    const evaluated = MonitorCore().evaluateAlerts(
      monitorSnapshot, cfg, monitorActiveAlerts);
    monitorActiveAlerts = evaluated.active;
    evaluated.alerts.forEach((alert) => {
      say(alert.text, true);
      notifySystem('Hey Jarvis — monitoramento', alert.text);
    });
    if (expanded && (tab === 'Monitor' || tab === 'Início' ||
        (tab === 'Ajustes' && settingsMenu === 'Sistema'))) render();
  } catch { /* sem leitura agora: mantém o último retrato, sem inventar */ }
  monitorRefreshing = false;
  return monitorSnapshot;
}

function monitorPanelHtml(compact) {
  if (!monitorSnapshot) {
    refreshMonitor(true);
    return '<div class="card monitor-card"><b>🖥 Monitoramento do computador</b>' +
      '<p class="muted">Lendo temperatura, tempo ligado, memória e discos…</p></div>';
  }
  return MonitorCore().renderMonitorHtml(monitorSnapshot, {
    history: monitorHistory, settings: monitorSettings(), compact: Boolean(compact),
  });
}

function monitorSettingsHtml() {
  const cfg = monitorSettings();
  const intervals = MonitorCore().MONITOR_INTERVALS.map((seconds) =>
    `<button data-monitor-interval="${seconds}" class="${cfg.intervalSeconds === seconds ? 'on' : ''}">${seconds}s</button>`).join(' ');
  return `<h3>Monitoramento do computador</h3>
    <p>Temperatura do equipamento, tempo ligado, memória interna e cada disco, ao vivo na aba <b>Monitor</b> e no cartão do Início. Por voz: "monitoramento do computador", "qual a temperatura do computador?", "há quanto tempo o computador está ligado?", "quanto de memória está usando?", "como estão os discos?".</p>
    <p>Atualizar a cada</p><p>${intervals}</p>
    <p><label><input type="checkbox" id="monitor-alerts" ${cfg.alertsEnabled ? 'checked' : ''}> Alertas falados (temperatura alta, disco quase cheio, memória no limite — uma vez, quando entra no limite)</label></p>
    <p>Temperatura: aviso a partir de <input type="number" id="monitor-temp-warn" min="40" max="110" value="${cfg.tempWarnC}" style="width:70px"> °C ·
       crítica a partir de <input type="number" id="monitor-temp-crit" min="50" max="120" value="${cfg.tempCritC}" style="width:70px"> °C</p>
    <p>Memória no limite a partir de <input type="number" id="monitor-memory" min="50" max="99" value="${cfg.memoryPercent}" style="width:70px"> % ·
       disco quase cheio a partir de <input type="number" id="monitor-disk" min="50" max="99" value="${cfg.diskPercent}" style="width:70px"> %
       ou menos de <input type="number" id="monitor-disk-free" min="1" max="500" value="${cfg.diskFreeGB}" style="width:70px"> GB livres</p>
    <p class="muted">Temperatura só aparece se o sistema/firmware expuser um sensor legível (Linux: thermal/hwmon; Windows: zona térmica ACPI quando existe; GPU NVIDIA via nvidia-smi; macOS não expõe sem ferramenta externa). Sem sensor, o painel diz "não disponível neste equipamento" — nunca inventa número.</p>`;
}

function positionSelectorHtml() {
  const core = window.HeyJarvisPosition;
  const current = core.normalizePosition(state.settings.pillPosition);
  const buttons = core.POSITIONS.map((p) =>
    `<button data-setting="pillPosition" data-value="${p.id}" class="${current === p.id ? 'on' : ''}" title="${p.label}">${p.label}</button>`).join('');
  return `<p>Posição da pílula na tela (padrão: central superior). O painel abre para dentro da tela.</p>
    <div class="pos-grid">${buttons}</div>`;
}

function say(text, forceSpeak) {
  if (!text) return;
  document.body.classList.remove('thinking');
  $('#status').textContent = text;
  $('#log').textContent = `Jarvis: ${text}`;
  if (voice && (forceSpeak || (state && state.settings.speakReplies))) voice.speak(text);
}

/* Pensando mais cedo: feedback visual imediato ao terminar de ouvir/
   digitar, antes de qualquer resposta (melhoria inspirada no Leon). */
function showThinking(label) {
  const signal = ActivityCore().thinkingSignal(label);
  document.body.classList.add('thinking');
  $('#face').textContent = signal.face;
  $('#bars').textContent = signal.bars;
  $('#status').textContent = signal.label;
  if (voice) voice.setThinking();
  if (navigator.vibrate) navigator.vibrate(12);
}

/* Conexão antecipada econômica: digitar/falar pode chamar à vontade;
   a trava de repetição e o "sem gastar cota" ficam no provedor (main). */
function warmBrain(reason) {
  if (window.jarvis && window.jarvis.warmBrain) {
    window.jarvis.warmBrain(reason || 'typing').catch(() => {});
  }
}

function renderActivity(snapshot) {
  const el = document.getElementById('activity');
  if (el) el.innerHTML = ActivityCore().renderActivityHtml(snapshot);
}

/* Etapas honestas por tipo de trabalho; % só se houver progresso real. */
function activitySpecFor(result) {
  const intent = result && result.intent;
  if (result && result.needsCloudAi) {
    return { title: 'Pensando na nuvem', steps: [
      { id: 'understand', label: 'Entendi a pergunta' },
      { id: 'cloud', label: 'Perguntando ao Gemini' },
      { id: 'reply', label: 'Resposta pronta' },
    ] };
  }
  const specs = {
    weather: ['Consultando o clima', 'Consultando a fonte', 'Organizando a resposta'],
    news: ['Buscando notícias', 'Buscando as manchetes', 'Organizando o resumo'],
    currency: ['Consultando cotação', 'Consultando a fonte', 'Organizando a resposta'],
    'sync.now': ['Sincronizando', 'Preparando seus dados', 'Sincronizando com a nuvem'],
    'car.scan': ['Varredura do carro', 'Lendo a telemetria', 'Verificando erros e relatório'],
    'music.play': ['Música', 'Procurando a música', 'Preparando a reprodução'],
  };
  const spec = specs[intent];
  if (!spec) return null;
  return { title: spec[0], steps: [
    { id: 'work', label: spec[1] },
    { id: 'reply', label: spec[2] },
  ] };
}

async function withActivity(result, work) {
  const spec = activitySpecFor(result);
  if (!spec || !activityTimeline) return work();
  return ActivityCore().trackActivity(activityTimeline, spec, async (report) => {
    const ids = spec.steps.map((step) => step.id);
    if (ids[0] === 'understand') report.done('understand');
    else report.doing(ids[0]);
    if (ids[1]) report.doing(ids[1]);
    const value = await work();
    ids.forEach((id) => report.done(id));
    return value;
  });
}

/* ---------------- Visões ---------------- */
function tasksHtml() {
  const now = Date.now();
  if (!state.tasks.length) return '<p class="muted">Nenhuma tarefa. Peça: “anota comprar café amanhã”.</p>';
  const sorted = [...state.tasks].sort((a, b) =>
    (a.done - b.done) || ((a.dueAt || Infinity) - (b.dueAt || Infinity)));
  return sorted.map((t) => `<div class="card row"><label>
      <input type="checkbox" data-task="${t.id}" ${t.done ? 'checked' : ''}>
      <span class="${t.done ? 'done' : ''}">${esc(t.text)}</span></label>
      <span class="muted">${t.dueAt ? `${t.dueAt < now && !t.done ? '⚠ atrasada · ' : '📅 '}${esc(Prod().fmtWhen(t.dueAt, now))}` : ''}</span>
      <span><button data-task-action="postpone" data-id="${t.id}">⏭ amanhã</button>
      <button data-task-action="delete" data-id="${t.id}">🗑</button></span></div>`).join('');
}

function habitsHtml() {
  const now = Date.now();
  const rows = state.habits.map((h) => {
    const count = Prod().habitToday(h, now);
    const streak = Prod().habitStreak(h, now);
    return `<div class="card"><div class="row"><b>${esc(h.icon)} ${esc(h.name)}</b>
      <span>${count}/${h.goal}${h.unit ? ` ${esc(h.unit)}` : ''}${streak ? ` · 🔥 ${streak} dia(s)` : ''}</span></div>
      <p><button data-habit="${h.id}" data-delta="-1">−</button>
      <button data-habit="${h.id}" data-delta="1">+ feito</button></p>
      <progress value="${Math.min(count, h.goal)}" max="${h.goal}" style="width:100%"></progress></div>`;
  }).join('');
  return '<h2>Pequenas vitórias de hoje</h2>' + rows +
    `<div class="card"><p>Novo hábito</p><input type="text" id="habit-name" placeholder="Ex.: Meditar">
     <p><button id="habit-add" type="button">Criar hábito</button></p></div>`;
}

function notesHtml() {
  if (!state.notes.length) return '<p class="muted">Nenhuma nota. Peça: “nota rápida: ideia de vídeo novo”.</p>';
  return state.notes.map((n) => `<div class="card row"><span>📝 ${esc(n.text)}</span>
    <button data-note-delete="${n.id}">🗑</button></div>`).join('');
}

function timersHtml() {
  const now = Date.now();
  const active = state.timers.filter((t) => !t.fired);
  const reminders = state.reminders.filter((r) => !r.done);
  let html = '<h2>Timers</h2>';
  html += active.length ? active.map((t) => {
    const left = Math.max(0, Math.round(Prod().timerRemainingMs(t, now) / 1000));
    const mm = Math.floor(left / 60);
    const ss = String(left % 60).padStart(2, '0');
    return `<div class="card row"><span>⏱ ${esc(t.name)}${t.paused ? ' (pausado)' : ''} — <b>${mm}:${ss}</b></span>
      <span><button data-timer-action="${t.paused ? 'resume' : 'pause'}" data-id="${t.id}">${t.paused ? '▶ continuar' : '⏸ pausar'}</button>
      <button data-timer-action="cancel" data-id="${t.id}">✖ cancelar</button></span></div>`;
  }).join('') : '<p class="muted">Nenhum timer ativo. Peça: “timer de 10 minutos para a pizza”.</p>';
  html += '<h2>Lembretes</h2>';
  html += reminders.length ? reminders.map((r) => `<div class="card row">
      <span>🔔 ${esc(r.text)}</span>
      <span class="muted">${r.at ? esc(Prod().fmtWhen(r.at, now)) : ''}</span>
      <button data-reminder-snooze="${r.id}">💤 soneca</button></div>`).join('')
    : '<p class="muted">Nenhum lembrete. Peça: “me lembra às 15h de ligar pro cliente”.</p>';
  return html;
}

function musicHtml() {
  const m = state.music;
  const genres = Media().MUSIC_TASTE.map((g) =>
    `<button data-genre="${esc(g)}">🎧 ${esc(g)}</button>`).join(' ');
  return `<div class="card"><div class="row"><div><b>🎵 ${esc(m.title)}</b>
    <div class="muted">${esc(m.artist || 'Spotify')}</div></div>
    <span><button data-music="previous">⏮</button>
    <button data-music="toggle">${m.playing ? '⏸' : '▶'}</button>
    <button data-music="next">⏭</button></span></div>
    <p class="muted">${musicCtl && musicCtl.configured
      ? 'Spotify conectado ✔ — “toca sertanejo” toca de verdade (aparelho ativo + Premium).'
      : 'Spotify não conectado: os comandos registram o pedido e a busca fica pronta. Conecta em Ajustes → Integrações.'}</p>
    ${m.searchUrl ? `<p><a href="${esc(m.searchUrl)}" target="_blank" rel="noopener">Abrir busca no Spotify ↗</a></p>` : ''}
    <p>Seu estilo, um toque:</p><p>${genres}</p></div>`;
}

function nextUpHtml() {
  const now = Date.now();
  const task = state.tasks.filter((t) => !t.done)
    .sort((a, b) => (a.dueAt || Infinity) - (b.dueAt || Infinity))[0];
  const reminder = state.reminders.filter((r) => !r.done && r.at)
    .sort((a, b) => a.at - b.at)[0];
  const bits = [];
  if (task) bits.push(`✔ Próxima tarefa: ${esc(task.text)}${task.dueAt ? ` · ${esc(Prod().fmtWhen(task.dueAt, now))}` : ''}`);
  if (reminder) bits.push(`🔔 Próximo lembrete: ${esc(reminder.text)} · ${esc(Prod().fmtWhen(reminder.at, now))}`);
  return bits.length ? `<div class="card">${bits.map((b) => `<p>${b}</p>`).join('')}</div>` : '';
}

function weatherWidgetHtml() {
  const city = state.settings.weatherCity || 'São Paulo';
  if (!weatherCache || weatherCache.city !== city) {
    return `<div class="card"><b>🌤 Clima em ${esc(city)}</b><p class="muted">Carregando… (Open-Meteo, sem chave)</p></div>`;
  }
  const r = weatherCache.result;
  if (!r.ok) return `<div class="card"><b>🌤 Clima em ${esc(city)}</b><p class="muted">${esc(r.reply)}</p></div>`;
  return `<div class="card"><b>🌤 ${esc(r.place.name)}: ${Math.round(r.current.temp)}° e ${esc(r.current.description)}</b>
    <p class="muted">Hoje ${Math.round(r.today.min)}°–${Math.round(r.today.max)}° · chuva ${Math.round(r.today.rainChance || 0)}% · umidade ${r.current.humidity}% · vento ${r.current.windKmh} km/h</p></div>`;
}

function refreshWeatherWidget() {
  if (!state) return;
  const city = state.settings.weatherCity || 'São Paulo';
  if (weatherCache && weatherCache.city === city && Date.now() - weatherCache.at < 10 * 60 * 1000) return;
  Media().getWeather({ city }).then((result) => {
    weatherCache = { at: Date.now(), city, result };
    if (tab === 'Início' && expanded) render();
    if (currentMode() === 'tv' && !expanded) updateTvHome();
  }).catch(() => {});
}

function optButtons(setting, options, current) {
  return `<div class="opt-row">${options.map(([value, label]) =>
    `<button data-setting="${setting}" data-value="${esc(value)}" class="${current === value ? 'on' : ''}">${esc(label)}</button>`).join('')}</div>`;
}

function setupWizardHtml(card) {
  const guide = card.setup;
  if (!guide || !guide.needed) return '';
  const copyRows = guide.copyValues.map((v) =>
    `<p>${esc(v.label)}<br><code>${esc(v.value)}</code>
     <button type="button" data-copy="${esc(v.value)}">copiar</button></p>`).join('');
  return `<div class="card" data-setup-wizard="${card.id}">
    <h3>Primeira vez no ${esc(guide.label)}: cadastro único, eu te guio 👇</h3>
    <p class="muted">${esc(guide.honestNote)}</p>
    <ol>${guide.steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>
    ${copyRows}
    <p><a href="${esc(guide.registerUrl)}" target="_blank" rel="noopener noreferrer">
      <button type="button">${esc(guide.registerLabel)}</button></a></p>
    <p>Último passo — cole aqui o Client ID que o ${esc(guide.label)} mostrar:</p>
    <input type="text" id="setup-${card.id}-client" autocomplete="off"
      placeholder="${esc(guide.clientIdHint)}" value="${esc(setupDraft[card.id] || '')}">
    ${setupError[card.id] ? `<p role="alert">⚠ ${esc(setupError[card.id])}</p>` : ''}
    <p><button type="button" data-setup-save="${card.id}">Salvar Client ID</button></p></div>`;
}

function integrationsHtml(s) {
  const cfg = Integ().ensureIntegrations(s.integrations);
  const cards = Integ().connectionCards(s);
  const summary = Integ().connectionSummary(s);
  const cardsHtml = cards.map((card) => {
    let extra = '';
    if (card.id === 'google') {
      extra = `<p>Serviços ligados (um login só; desliga o que não quiser)</p><p>${
        Object.keys(Integ().GOOGLE_SERVICES).map((id) =>
          `<label style="display:inline-block;margin:2px 8px 2px 0">
             <input type="checkbox" data-google-service="${id}" ${cfg.google.services[id] ? 'checked' : ''}>
             ${Integ().GOOGLE_SERVICES[id].label}</label>`).join('')}</p>`;
    } else if (card.id === 'spotify') {
      extra = `<p>Fonte preferida de música ("toca X")</p><select id="int-music-source">${
        Integ().MUSIC_SOURCES.map((m) =>
          `<option value="${m.id}" ${cfg.music.preferredSource === m.id ? 'selected' : ''}>${m.label}</option>`).join('')}</select>`;
    }
    const buttons = card.connected
      ? `<button class="connect-btn" data-connect="${card.id}" type="button">↻ Atualizar informações</button>
         <button data-disconnect="${card.id === 'youtube' ? 'google' : card.id}" type="button">Desconectar</button>`
      : `<button class="connect-btn" data-connect="${card.id}" type="button">${esc(card.primaryLabel)} ↗</button>`;
    return `<div class="card"><div class="row"><b>${card.icon} ${esc(card.label)}</b>
      <span>${card.picture ? `<img src="${esc(card.picture)}" alt="" width="28" height="28" style="border-radius:50%;vertical-align:middle"> ` : ''}
      <b>${card.connected ? 'conectado ✔' : 'não conectado'}</b></span></div>
      <p class="muted">${esc(card.detail)}</p><p>${esc(card.explanation)}</p>
      ${setupOpenFor === card.id ? setupWizardHtml(card) : ''}
      ${extra}<p>${buttons}</p></div>`;
  }).join('');
  const advanced = `<details class="advanced">
    <summary>Opções avançadas (cadastro único do app, webhooks e tokens — só mexe aqui se eu pedir)</summary>
    <p class="muted">⚠ URLs e tokens ficam só neste aparelho. Nunca mande token em chat; token nunca vai na URL, só em header. Ação para terceiro sempre pede confirmação falada.</p>
    <h3>Google — cadastro do app (uma vez)</h3>
    <p>Client ID do seu app Google</p><input type="text" id="int-google-client" autocomplete="off" value="${esc(cfg.google.clientId)}">
    <p>Redirect URI</p><input type="text" id="int-google-redirect" autocomplete="off" value="${esc(cfg.google.redirectUri)}">
    <p>Access token que voltar da autorização (cole aqui; eu busco seu perfil sozinho)</p>
    <input type="password" id="int-google-token" autocomplete="off" value="${esc(cfg.google.accessToken)}">
    <p>Chave de API do Google (Maps/Tradutor/YouTube sem login)</p>
    <input type="password" id="int-google-apikey" autocomplete="off" value="${esc(cfg.google.apiKey)}">
    <h3>Spotify — cadastro do app (uma vez)</h3>
    <p>Client ID do seu app</p><input type="text" id="int-spotify-client" autocomplete="off" value="${esc(cfg.spotify.clientId)}">
    <p>Redirect URI</p><input type="text" id="int-spotify-redirect" autocomplete="off" placeholder="http://127.0.0.1:8888/callback" value="${esc(cfg.spotify.redirectUri)}">
    <p>Código que voltar na URL (code=)</p><input type="text" id="int-spotify-code" autocomplete="off" placeholder="Cole o código aqui">
    <p><button id="int-spotify-exchange" type="button">Concluir conexão do Spotify</button></p>
    <h3>WhatsApp via n8n</h3>
    <p>URL do webhook</p><input type="text" id="int-whatsapp-url" autocomplete="off" placeholder="https://seu-n8n/webhook/whatsapp" value="${esc(cfg.whatsapp.webhookUrl)}">
    <p>Token do webhook (opcional)</p><input type="password" id="int-whatsapp-token" autocomplete="off" value="${esc(cfg.whatsapp.token)}">
    <h3>WhatsApp Business via n8n</h3>
    <p>URL do webhook (canal separado)</p><input type="text" id="int-wabiz-url" autocomplete="off" placeholder="https://seu-n8n/webhook/whatsapp-business" value="${esc(cfg.whatsappBusiness.webhookUrl)}">
    <p>Token do webhook Business (opcional)</p><input type="password" id="int-wabiz-token" autocomplete="off" value="${esc(cfg.whatsappBusiness.token)}">
    <h3>Fluxos n8n/Make/Zapier</h3>
    <p>Um fluxo por linha: <b>nome | url | token (opcional)</b></p>
    <textarea id="int-flows" rows="4" placeholder="briefing | https://seu-n8n/webhook/briefing">${esc(Integ().webhookFlowsToText(cfg.webhookFlows))}</textarea></details>`;
  return `<p>Toque em <b>Conectar</b>: na primeira vez de cada serviço eu te guio num <b>cadastro único</b> rapidinho; depois, o login é com <b>usuário e senha na página oficial</b> do serviço. A senha nunca passa pelo Jarvis.</p>
    <div class="card"><b>${esc(summary.reply)}</b></div>
    ${cardsHtml}${advanced}`;
}

function carPanelEditorHtml(carCfg) {
  const custom = CarCore().normalizeCustomPanel(carCfg.custom);
  const slotCards = CarCore().CAR_PANEL_SLOTS.map((slot, index) => {
    const cfg = custom.slots[slot.id];
    const options = CarCore().CAR_GAUGE_KINDS.map((kind) =>
      `<option value="${kind.id}" ${cfg.content === kind.id ? 'selected' : ''}>${esc(kind.label)}</option>`).join('');
    const sizes = CarCore().CAR_GAUGE_SIZES.map((size) =>
      `<button data-custom-size="${slot.id}:${size.id}" class="${cfg.size === size.id ? 'on' : ''}">${esc(size.label)}</button>`).join('');
    return `<div class="car-editor-slot" draggable="true" data-custom-slot-card="${slot.id}"
        title="Arrasta para trocar de lugar, ou usa as setas">
      <h4>${index === 0 ? '◀ ' : ''}${esc(slot.label)}${index === 2 ? ' ▶' : ''}</h4>
      <label>O que mostra<select data-custom-content="${slot.id}">${options}</select></label>
      <div class="opt-row">${sizes}</div>
      <div class="car-editor-move">
        <button data-custom-move="${slot.id}:left" ${index === 0 ? 'disabled' : ''} title="Mover para a esquerda">◀ mover</button>
        <button data-custom-move="${slot.id}:right" ${index === 2 ? 'disabled' : ''} title="Mover para a direita">mover ▶</button>
      </div>
    </div>`;
  }).join('');
  const colors = CarCore().CAR_PANEL_COLORS.map((color) =>
    `<button data-custom-color="${color.id}" class="${custom.color === color.id ? 'on' : ''}">
       <span style="color:${color.accent}">●</span> ${esc(color.label)}</button>`).join('');
  const tiles = CarCore().TELEMETRY_TILE_ORDER.map((name) => {
    const label = CarCore().TELEMETRY_SIGNALS[name].label;
    const visible = !custom.hiddenTiles.includes(name);
    return `<label><input type="checkbox" data-custom-tile="${name}" ${visible ? 'checked' : ''}> ${esc(label)}</label>`;
  }).join('');
  return `<div class="car-editor" id="car-panel-editor">
    <h3>Personalizar painel — Meu painel</h3>
    <p class="muted">Arrasta cada posição para trocar de lugar (ou usa ◀ ▶), escolhe o que cada mostrador mostra e o tamanho. Mexeu aqui, o <b>Meu painel</b> já vira o painel ativo — diz "modo carro" para ver. Por voz: "meu painel", "personalizar painel", "restaurar painel padrão".</p>
    <div class="car-editor-grid">${slotCards}</div>
    <p>Cor do painel</p><div class="opt-row">${colors}</div>
    <p>Cartões de telemetria embaixo dos mostradores</p>
    <p class="car-editor-tiles">${tiles}</p>
    <p><button data-custom-activate type="button">Usar meu painel no modo carro</button>
       <button data-custom-reset type="button">↺ Restaurar padrão</button></p>
  </div>`;
}

function settingsHtml() {
  const s = state.settings;
  let body = '';
  if (settingsMenu === 'Perfil') {
    body = `<p>Seu nome</p><input type="text" id="set-userName" value="${esc(s.userName)}">
            <p>Nome do assistente</p><input type="text" id="set-assistantName" value="${esc(s.assistantName)}">
            <p class="muted">Chamado atual: “${esc(s.wakeWord)}”</p>`;
  } else if (settingsMenu === 'Aparência') {
    body = `<p>Tema (padrão: HUD Jarvis ciano)</p>` +
      optButtons('theme', [['hud', 'HUD Jarvis'], ['matrix', 'Matrix'], ['padrao', 'Padrão']], s.theme) +
      `<p>Modo do aparelho (celular, TV Samsung/LG/Android TV, carro com central Android). Automático detecta pela tela.</p>` +
      optButtons('deviceMode', Plat().MODES.map((m) => [m.id, m.label]), s.deviceMode || 'auto') +
      `<p class="muted">Agora: modo ${Plat().modeLabel(currentMode())}. Na TV, tela clean sem propaganda e navegação pelo controle remoto. No carro, velocímetro, RPM e telemetria em destaque, voz primeiro.</p>` +
      `<p>Tamanho da tela — dimensionado para 7, 9 e 10 polegadas, horizontal ou vertical. Automático reconhece sozinho; força um tamanho se a detecção errar (a orientação continua automática ao girar).</p>` +
      optButtons('screenSize', Plat().SCREEN_SIZES.map((z) => [z.id, z.label]), Plat().normalizeScreenSize(s.screenSize)) +
      `<p class="muted">${esc(Plat().screenReply(currentScreen()))}</p>` +
      positionSelectorHtml();
  } else if (settingsMenu === 'Voz') {
    body = `<p>Tom da voz</p>` +
      optButtons('voiceTone', [['normal', 'Normal'], ['serio', 'Sério'], ['grave', 'Grave']], s.voiceTone) +
      `<p>Como ele ouve o nome. Detector próprio: sem bipe, usa a sua voz gravada. Google: funciona sem gravar, mas apita.</p>` +
      optButtons('detector', [['proprio', 'Detector próprio'], ['google', 'Google']], s.detector) +
      `<p>Sensibilidade do detector próprio (alta atende mais fácil, mas pode atender sem ser chamado)</p>` +
      optButtons('sensitivity', [['baixa', 'Baixa'], ['media', 'Média'], ['alta', 'Alta']], s.sensitivity) +
      `<p><button id="record-wake" type="button">🎙 Gravar meu “OK Jarvis”</button></p>
       <p>Saída da voz (se a voz não sair na central, toque aqui e teste)</p>` +
      optButtons('voiceOutput', [['midia', 'Mídia'], ['navegacao', 'Navegação'], ['alarme', 'Alarme']], s.voiceOutput) +
      `<label><input type="checkbox" id="set-speakReplies" ${s.speakReplies ? 'checked' : ''}> Falar as respostas</label>
       <p>Voz das respostas</p>` +
      optButtons('ttsProvider', [['gemini', 'Gemini (Fola)'], ['navegador', 'Navegador pt-BR']], s.ttsProvider || 'gemini') +
      `<p>Nome da voz Gemini (prebuilt)</p><input type="text" id="set-ttsVoice" value="${esc(s.ttsVoice || 'Fola')}">
       <p class="muted">Gemini usa a mesma chave do cérebro (GEMINI_API_KEY no ambiente); se falhar ou estiver sem chave, cai automaticamente na voz do navegador. Voz local sherpa-onnx entra no app empacotado.</p>`;
  } else if (settingsMenu === 'Inteligência') {
    const presets = window.HeyJarvisCloud.PROVIDER_PRESETS;
    const presetId = s.aiProvider || 'gemini';
    const models = window.HeyJarvisCloud.modelOptionsFor(presetId).map((m) => [m.id, m.label]);
    if (s.aiModel && !models.some(([id]) => id === s.aiModel)) models.push([s.aiModel, s.aiModel]);
    body = `<p>Cérebro: <b>IA na nuvem</b>. Comando local conhecido executa aqui no aparelho; pergunta livre vai para a nuvem.</p>
            <p>Provedor</p><select id="set-aiProvider">${presets.map((preset) =>
              `<option value="${preset.id}" ${presetId === preset.id ? 'selected' : ''}>${esc(preset.label)}</option>`).join('')}</select>
            <p>Status da chave: ${cloudStatus.aiKeyConfigured ? 'configurada ✔' : cloudStatus.android ? 'não configurada — cole a chave grátis do AI Studio abaixo (aistudio.google.com → API Keys); ela fica só neste aparelho' : 'não configurada — defina GEMINI_API_KEY (ou HEY_JARVIS_AI_API_KEY) no ambiente; chave grátis em aistudio.google.com → API Keys'}</p>
            ${cloudStatus.android ? '<p>Chave de IA (fica só neste aparelho, fora da sincronização)</p><input type="password" id="set-aiKeyAndroid" autocomplete="off" placeholder="Cole a chave e toque fora do campo para salvar">' : ''}
            <p>Modelo</p><select id="set-aiModel">${models.map(([id, label]) =>
              `<option value="${esc(id)}" ${s.aiModel === id ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>
            <p>Endpoint (vazio = padrão do provedor escolhido)</p><input type="text" id="set-aiBaseUrl" value="${esc(s.aiBaseUrl)}" placeholder="padrão do provedor">
            <p>O que o Jarvis sabe de você (um fato por linha; entra na conversa com a nuvem)</p>
            <textarea id="set-userMemory" rows="4" placeholder="Ex.: gosto de sertanejo raiz">${esc(s.userMemory)}</textarea>
            <p class="muted">${cloudStatus.android ? 'A chave fica guardada só neste aparelho e nunca entra no código, no chat ou na sincronização.' : 'A chave nunca é digitada nem guardada aqui dentro do app: ela fica na variável de ambiente do seu computador.'} Perguntas livres têm custo por uso no provedor; comandos locais não custam nada.</p>`;
  } else if (settingsMenu === 'Integrações') {
    body = integrationsHtml(s);
  } else if (settingsMenu === 'Sincronização') {
    const syncCfg = s.sync || { url: '', token: '', deviceId: 'pc' };
    body = `<p>Tarefas, hábitos, timers, notas e memória iguais no PC, celular, TV e carro — sincronização <b>só na nuvem</b>, no servidor/fluxo <b>seu</b> (ex.: n8n). Sem endereço configurado, tudo segue salvo só neste aparelho, com aviso.</p>
      <div class="card"><b>${esc(syncEngine ? syncEngine.statusReply() : 'Sincronização não configurada.')}</b></div>
      <p>Endereço do seu servidor/fluxo de sincronização</p>
      <input type="text" id="sync-url" value="${esc(syncCfg.url)}" placeholder="https://seu-n8n/webhook/jarvis-sync" autocomplete="off">
      <p>Token (opcional; fica só neste aparelho e viaja em header, nunca na URL)</p>
      <input type="password" id="sync-token" value="${esc(syncCfg.token)}" autocomplete="off">
      <p>Nome deste aparelho (aparece no registro de conflitos)</p>
      <input type="text" id="sync-device" value="${esc(syncCfg.deviceId || 'pc')}" autocomplete="off">
      <p><button id="sync-now" type="button">Sincronizar agora</button></p>
      <p class="muted">Sem internet, as mudanças ficam na fila e vão na próxima tentativa. Conflito entre aparelhos: vale a última escrita, com registro.</p>`;
  } else if (settingsMenu === 'TV') {
    body = tvSettingsHtml();
  } else if (settingsMenu === 'Carro') {
    const carCfg = s.car || { obdEnabled: false, canEnabled: false, canSignals: '' };
    const carPanel = CarCore().normalizeCarPanel(carCfg.panel);
    const carCenter = CarCore().normalizeCarCenter(carCfg.center);
    body = `<p>Modo carro para central multimídia Android e Android Automotive: velocímetro e RPM em destaque, telemetria completa (tempo ligado, temperatura do motor e do câmbio, pressão e nível do óleo, combustível), varredura de erros antes de sair, voz primeiro e alertas falados.</p>
      <p>Painel do modo carro (também por voz: "painel clássico", "painel mapa", "painel esportivo", "painel telemetria", "meu painel")</p>
      <div class="opt-row">${CarCore().CAR_PANELS.map((p) =>
        `<button data-car-panel-option="${p.id}" class="${carPanel === p.id ? 'on' : ''}" title="${esc(p.description)}">${esc(p.label)}</button>`).join('')}</div>
      <p class="muted">${esc((CarCore().CAR_PANELS.find((p) => p.id === carPanel) || {}).description || '')} A mesma telemetria e os mesmos alertas em todos; trocar não perde dado.</p>
      ${carPanelEditorHtml(carCfg)}
      <p>Centro do painel clássico/mapa (sem o dado, mostra o que houver e avisa)</p>
      <div class="opt-row">${CarCore().CAR_CENTER_OPTIONS.map((o) =>
        `<button data-car-center-option="${o.id}" class="${carCenter === o.id ? 'on' : ''}">${esc(o.label)}</button>`).join('')}</div>
      <p>Tanque (litros) e consumo médio (km/l) — só para estimar autonomia/consumo no painel; vazio = não estima</p>
      <input type="text" id="car-tank" inputmode="decimal" placeholder="Ex.: 50" value="${esc(carCfg.tankLiters || '')}">
      <input type="text" id="car-consumption" inputmode="decimal" placeholder="Ex.: 10,5" value="${esc(carCfg.avgConsumptionKmL || '')}">
      <label><input type="checkbox" id="car-obd" ${carCfg.obdEnabled ? 'checked' : ''}> Adaptador OBD2 Bluetooth (velocidade, RPM, tempo ligado, temperatura do motor, combustível e códigos de erro padronizados)</label>
      <p><label><input type="checkbox" id="car-can" ${carCfg.canEnabled ? 'checked' : ''}> Rede CAN do carro via adaptador compatível (leitura rápida e contínua, em conjunto com o OBD2; é dela que vêm câmbio, pressão e nível do óleo)</label></p>
      <p class="muted">A rede CAN varia por montadora/modelo/ano: os sinais precisam do mapa do seu carro. Sem mapa, a CAN não inventa número — o sinal aparece como "não disponível neste carro" e o OBD2 cobre o que tem PID padrão. Sem adaptador nenhum, a velocidade vem do GPS e a varredura vira checklist guiado.</p>
      <p>Mapa de sinais CAN do seu modelo (JSON, avançado)</p>
      <textarea id="car-can-signals" rows="3" placeholder='{"speed":{"id":512,"startByte":0,"length":1},"rpm":{"id":513,"startByte":0,"length":2,"scale":0.25},"transmissionTempC":{"id":514,"startByte":0,"length":1,"offset":-40},"oilPressureBar":{"id":515,"startByte":0,"length":1,"scale":0.1},"oilLevelPercent":{"id":516,"startByte":0,"length":1}}'>${esc(carCfg.canSignals || '')}</textarea>
      <p><button id="car-scan" type="button">🔍 Varredura do carro agora</button>
         <button id="car-mode" type="button">Ativar modo carro</button></p>
      <p class="muted">No Android Auto (celular projetado) não existe categoria de assistente de voz para terceiros: o Jarvis não substitui o assistente do Google nem o botão do volante; entra em mídia/navegação.</p>`;
  } else if (settingsMenu === 'Lugares favoritos') {
    body = `<p>Cidade do clima (Open-Meteo, gratuito e sem chave)</p>
            <input type="text" id="set-weatherCity" value="${esc(s.weatherCity || 'São Paulo')}">
            <p>Fonte das notícias (RSS público, sem chave)</p>` +
      optButtons('newsSource', Media().SOURCES.news.map((f) => [f.id, f.label]), s.newsSource || 'g1') +
      (state.favorites.length
      ? state.favorites.map((f) => `<div class="card row"><span>📍 ${esc(f.name)}</span><span class="muted">${esc(f.address)}</span></div>`).join('')
      : '<p class="muted">Nenhum lugar salvo ainda (casa, trabalho…).</p>') +
      `<input type="text" id="fav-name" placeholder="Nome do lugar (ex.: Casa)">
       <p><button id="fav-add" type="button">Adicionar</button></p>`;
  } else if (settingsMenu === 'Sistema') {
    body = monitorPanelHtml(false) + monitorSettingsHtml() +
      '<p class="muted">Hotkey push-to-talk: Ctrl+Espaço</p>';
  } else if (settingsMenu === 'Atualizações') {
    body = `<p>Versão atual: <b>0.8.6</b></p>
            <p class="muted">Atualização automática com um clique entra na Fase 7.</p>`;
  } else {
    const hints = {
      'Som': 'Volumes, bipe do detector e sons de alarme/timer (Fase 1–2).',
      'Aplicativos': 'Programas que o Jarvis pode abrir e controlar, com permissão por app (Fase 4–5). Na TV, organiza em Ajustes → TV.',
      'Alta velocidade': 'Atalhos e respostas rápidas para comandos frequentes (fases futuras).',
    };
    body = `<p class="muted">${hints[settingsMenu] || 'Em construção.'}</p>`;
  }
  return `<div class="settings">
    <div class="settings-menu">${SETTINGS_MENUS.map((m) =>
      `<button data-menu="${m}" class="${m === settingsMenu ? 'on' : ''}">${m}</button>`).join('')}</div>
    <div><h2>${settingsMenu}</h2>${body}</div>
  </div>`;
}

function render() {
  $('#tabs').innerHTML = TABS.map((t) =>
    `<button data-tab="${t}" class="${t === tab ? 'on' : ''}">${t}</button>`).join('');
  let html = '';
  if (tab === 'Início') {
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';
    const pending = state.tasks.filter((t) => !t.done).length;
    html = `<div class="card"><h2>${greet}, ${esc(state.settings.userName)} 👋</h2>
      <p class="muted">${pending} tarefa(s) pendente(s)</p>
      <p style="white-space:pre-line">${esc(Prod().daySummary(state, Date.now()))}</p></div>` +
      weatherWidgetHtml() + monitorPanelHtml(true) + nextUpHtml() + musicHtml() + tasksHtml();
    refreshWeatherWidget();
  } else if (tab === 'Tarefas') {
    html = '<h2>Suas tarefas</h2>' + tasksHtml() +
      `<div class="card"><p>Nova tarefa (aceita prazo falado)</p>
         <input type="text" id="task-new" placeholder="Ex.: pagar boleto sexta">
         <p><button id="task-add" type="button">Adicionar</button></p></div>`;
  }
  else if (tab === 'Hábitos') html = habitsHtml();
  else if (tab === 'Timers') html = timersHtml();
  else if (tab === 'Notas') {
    html = '<h2>Notas rápidas</h2>' + notesHtml() +
      `<div class="card"><p>Nova nota</p><input type="text" id="note-new" placeholder="Ex.: ideia de vídeo novo">
       <p><button id="note-add" type="button">Guardar nota</button></p></div>`;
  }
  else if (tab === 'Música') html = musicHtml();
  else if (tab === 'Monitor') {
    html = '<h2>Monitoramento do computador</h2>' + monitorPanelHtml(false) +
      '<p class="muted">Por voz: "qual a temperatura do computador?", ' +
      '"há quanto tempo o computador está ligado?", "quanto de memória está usando?", ' +
      '"como estão os discos?". Intervalo e limiares em Ajustes → Sistema.</p>';
    refreshMonitor(false);
  }
  else if (tab === 'Ajustes') html = settingsHtml();
  $('#view').innerHTML = html;
  bindView();
}

function bindView() {
  document.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { tab = b.dataset.tab; render(); });
  document.querySelectorAll('[data-task]').forEach((c) => c.onchange = async () => {
    const t = state.tasks.find((x) => x.id === c.dataset.task);
    if (t) { t.done = c.checked; await persist(); render(); }
  });
  document.querySelectorAll('[data-habit]').forEach((b) => b.onclick = async () => {
    const habit = state.habits.find((h) => h.id === b.dataset.habit);
    if (habit) Prod().markHabit(state, habit.name, Date.now(), Number(b.dataset.delta));
    await persist(); render();
  });
  document.querySelectorAll('[data-task-action]').forEach((b) => b.onclick = async () => {
    const task = state.tasks.find((t) => t.id === b.dataset.id);
    if (!task) return;
    if (b.dataset.taskAction === 'postpone') {
      runCommand(`adia ${task.text} para amanhã`);
    } else {
      pendingAction = { kind: 'task.delete', id: task.id };
      render();
      say(`Apagar a tarefa "${task.text}"? Diz "confirma" para apagar ou "cancela".`);
    }
  });
  document.querySelectorAll('[data-timer-action]').forEach((b) => b.onclick = async () => {
    const timer = state.timers.find((t) => t.id === b.dataset.id);
    if (!timer) return;
    const verb = { pause: 'pausa', resume: 'continua', cancel: 'cancela' }[b.dataset.timerAction];
    runCommand(`${verb} o timer ${timer.name}`);
  });
  document.querySelectorAll('[data-reminder-snooze]').forEach((b) => b.onclick = async () => {
    state.lastFiredReminderId = b.dataset.reminderSnooze;
    runCommand('soneca');
  });
  document.querySelectorAll('[data-note-delete]').forEach((b) => b.onclick = async () => {
    const note = state.notes.find((n) => n.id === b.dataset.noteDelete);
    if (!note) return;
    pendingAction = { kind: 'note.delete', id: note.id };
    render();
    say(`Apagar a nota "${note.text}"? Diz "confirma" para apagar ou "cancela".`);
  });
  const habitAdd = document.getElementById('habit-add');
  if (habitAdd) habitAdd.onclick = () => {
    const name = document.getElementById('habit-name').value.trim();
    if (name) runCommand(`cria um hábito de ${name}`);
  };
  const taskAdd = document.getElementById('task-add');
  if (taskAdd) taskAdd.onclick = () => {
    const text = document.getElementById('task-new').value.trim();
    if (text) runCommand(`anota ${text}`);
  };
  const noteAdd = document.getElementById('note-add');
  if (noteAdd) noteAdd.onclick = () => {
    const text = document.getElementById('note-new').value.trim();
    if (text) runCommand(`nota rápida: ${text}`);
  };
  document.querySelectorAll('[data-music]').forEach((b) => b.onclick = async () => {
    const action = b.dataset.music === 'toggle'
      ? (state.music.playing ? 'pause' : 'play') : b.dataset.music;
    const r = await musicCtl.control(action);
    await persist(); render(); say(r.reply);
  });
  document.querySelectorAll('[data-genre]').forEach((b) => b.onclick = () => {
    runCommand(`toca ${b.dataset.genre}`);
  });
  document.querySelectorAll('[data-menu]').forEach((b) => b.onclick = async () => {
    settingsMenu = b.dataset.menu;
    if (settingsMenu === 'Sistema' && !systemInfo) systemInfo = await window.jarvis.getSystemInfo();
    render();
  });
  document.querySelectorAll('[data-setting]').forEach((b) => b.onclick = async () => {
    state.settings[b.dataset.setting] = b.dataset.value;
    await persist(); applyTheme(); applyPosition(); applyMode(); render();
  });
  const bindSync = (id, key) => {
    const el = document.getElementById(id);
    if (el) el.onchange = async () => {
      state.settings.sync = state.settings.sync || { url: '', token: '', deviceId: 'pc' };
      state.settings.sync[key] = el.value.trim();
      await persist(); initSyncEngine(); render();
    };
  };
  bindSync('sync-url', 'url');
  bindSync('sync-token', 'token');
  bindSync('sync-device', 'deviceId');
  const syncNowBtn = document.getElementById('sync-now');
  if (syncNowBtn) syncNowBtn.onclick = () => runCommand('sincroniza agora');
  // TV clean: plataforma, ícones, blocos, favoritos/ordem/visibilidade.
  const applyTvSettings = async (next) => {
    state.settings.tv = TvCore().normalizeTvSettings(next);
    tvHomeRenderedSignature = null;
    await persist(); updateTvHome(); render();
  };
  document.querySelectorAll('[data-tv-platform]').forEach((b) => b.onclick = () =>
    applyTvSettings({ ...tvSettings(), platform: b.dataset.tvPlatform }));
  document.querySelectorAll('[data-tv-icon-size]').forEach((b) => b.onclick = () =>
    applyTvSettings({ ...tvSettings(), iconSize: b.dataset.tvIconSize }));
  document.querySelectorAll('[data-tv-block]').forEach((el) => el.onchange = () =>
    applyTvSettings({ ...tvSettings(), [el.dataset.tvBlock]: el.checked }));
  document.querySelectorAll('[data-tv-favorite]').forEach((b) => b.onclick = () =>
    applyTvSettings(TvCore().toggleTvFavorite(tvSettings(), b.dataset.tvFavorite)));
  document.querySelectorAll('[data-tv-move]').forEach((b) => b.onclick = () => {
    const [appId, direction] = b.dataset.tvMove.split(':');
    applyTvSettings(TvCore().moveTvFavorite(tvSettings(), appId, direction));
  });
  document.querySelectorAll('[data-tv-visible]').forEach((el) => el.onchange = () =>
    applyTvSettings(TvCore().setTvAppVisible(tvSettings(), el.dataset.tvVisible, el.checked)));
  const tvCustomAdd = document.getElementById('tv-custom-add');
  if (tvCustomAdd) tvCustomAdd.onclick = () => {
    const label = document.getElementById('tv-custom-label').value.trim();
    if (!label) { say('Diz o nome do aplicativo para adicionar.'); return; }
    applyTvSettings(TvCore().addCustomTvApp(tvSettings(), {
      label,
      webUrl: document.getElementById('tv-custom-url').value.trim(),
      androidPackage: document.getElementById('tv-custom-package').value.trim(),
    }));
    say(`${label} entrou nos favoritos da TV.`);
  };
  document.querySelectorAll('[data-tv-source]').forEach((el) => el.onchange = () =>
    applyTvSettings(TvCore().setTvChannelSource(tvSettings(), el.dataset.tvSource, el.checked)));
  document.querySelectorAll('[data-tv-source-move]').forEach((b) => b.onclick = () => {
    const [sourceId, direction] = b.dataset.tvSourceMove.split(':');
    applyTvSettings(TvCore().moveTvChannelSource(tvSettings(), sourceId, direction));
  });
  document.querySelectorAll('[data-tv-tuner]').forEach((b) => b.onclick = () =>
    applyTvSettings({ ...tvSettings(), channels: { ...tvSettings().channels, tunerInput: b.dataset.tvTuner } }));
  document.querySelectorAll('[data-tv-channel-favorite]').forEach((b) => b.onclick = () =>
    applyTvSettings(TvCore().toggleTvChannelFavorite(tvSettings(), b.dataset.tvChannelFavorite)));
  document.querySelectorAll('[data-tv-channel-move]').forEach((b) => b.onclick = () => {
    const [channelId, direction] = b.dataset.tvChannelMove.split(':');
    applyTvSettings(TvCore().moveTvChannelFavorite(tvSettings(), channelId, direction));
  });
  document.querySelectorAll('[data-tv-channel-visible]').forEach((el) => el.onchange = () =>
    applyTvSettings(TvCore().setTvChannelVisible(tvSettings(), el.dataset.tvChannelVisible, el.checked)));
  document.querySelectorAll('[data-tv-channel-number]').forEach((el) => el.onchange = () =>
    applyTvSettings(TvCore().setTvChannelNumber(tvSettings(), el.dataset.tvChannelNumber, el.value)));
  const tvCustomChannelAdd = document.getElementById('tv-custom-channel-add');
  if (tvCustomChannelAdd) tvCustomChannelAdd.onclick = () => {
    const label = document.getElementById('tv-custom-channel-label').value.trim();
    if (!label) { say('Diz o nome do canal para adicionar.'); return; }
    applyTvSettings(TvCore().addCustomTvChannel(tvSettings(), {
      label,
      number: document.getElementById('tv-custom-channel-number').value.trim(),
      source: document.getElementById('tv-custom-channel-source').value,
    }));
    say(`Canal ${label} entrou na grade da TV.`);
  };
  const tvModeBtn = document.getElementById('tv-mode');
  if (tvModeBtn) tvModeBtn.onclick = () => runCommand('modo tv');
  const bindCar = (id, key, isCheckbox) => {
    const el = document.getElementById(id);
    if (el) el.onchange = async () => {
      state.settings.car = state.settings.car || { obdEnabled: false, canEnabled: false, canSignals: '' };
      state.settings.car[key] = isCheckbox ? el.checked : el.value;
      await persist(); updateCarHome();
    };
  };
  bindCar('car-obd', 'obdEnabled', true);
  bindCar('car-can', 'canEnabled', true);
  bindCar('car-can-signals', 'canSignals', false);
  bindCar('car-tank', 'tankLiters', false);
  bindCar('car-consumption', 'avgConsumptionKmL', false);
  document.querySelectorAll('[data-car-panel-option]').forEach((b) => b.onclick = async () => {
    state.settings.car = state.settings.car || {};
    state.settings.car.panel = b.dataset.carPanelOption;
    carPanelRenderedSignature = null;
    await persist(); updateCarHome(); render();
  });
  document.querySelectorAll('[data-car-center-option]').forEach((b) => b.onclick = async () => {
    state.settings.car = state.settings.car || {};
    state.settings.car.center = b.dataset.carCenterOption;
    carPanelRenderedSignature = null;
    await persist(); updateCarHome(); render();
  });
  const applyCustom = async (mutate) => {
    state.settings.car = state.settings.car || {};
    const next = CarCore().normalizeCustomPanel(state.settings.car.custom);
    mutate(next);
    state.settings.car.custom = CarCore().normalizeCustomPanel(next);
    state.settings.car.panel = 'meu-painel';
    carPanelRenderedSignature = null;
    await persist(); updateCarHome(); render();
  };
  document.querySelectorAll('[data-custom-content]').forEach((el) => {
    el.onchange = () => applyCustom((custom) => {
      custom.slots[el.dataset.customContent].content = el.value;
    });
  });
  document.querySelectorAll('[data-custom-size]').forEach((b) => b.onclick = () => {
    const [slot, size] = b.dataset.customSize.split(':');
    applyCustom((custom) => { custom.slots[slot].size = size; });
  });
  document.querySelectorAll('[data-custom-move]').forEach((b) => b.onclick = () => {
    const [slot, direction] = b.dataset.customMove.split(':');
    state.settings.car = state.settings.car || {};
    state.settings.car.custom = CarCore().moveCustomSlot(state.settings.car.custom, slot, direction);
    state.settings.car.panel = 'meu-painel';
    carPanelRenderedSignature = null;
    persist().then(() => { updateCarHome(); render(); });
  });
  document.querySelectorAll('[data-custom-color]').forEach((b) => b.onclick = () =>
    applyCustom((custom) => { custom.color = b.dataset.customColor; }));
  document.querySelectorAll('[data-custom-tile]').forEach((el) => {
    el.onchange = () => applyCustom((custom) => {
      const name = el.dataset.customTile;
      custom.hiddenTiles = el.checked
        ? custom.hiddenTiles.filter((n) => n !== name)
        : [...custom.hiddenTiles, name];
    });
  });
  const customActivate = document.querySelector('[data-custom-activate]');
  if (customActivate) customActivate.onclick = () => runCommand('meu painel');
  const customReset = document.querySelector('[data-custom-reset]');
  if (customReset) customReset.onclick = () => runCommand('restaurar painel padrão');
  let dragSlot = null;
  document.querySelectorAll('[data-custom-slot-card]').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      dragSlot = card.dataset.customSlotCard;
      if (e.dataTransfer) e.dataTransfer.setData('text/plain', dragSlot);
    });
    card.addEventListener('dragover', (e) => { e.preventDefault(); card.classList.add('drag-over'); });
    card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
    card.addEventListener('drop', async (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');
      const from = dragSlot || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
      const to = card.dataset.customSlotCard;
      dragSlot = null;
      if (!from || from === to) return;
      state.settings.car = state.settings.car || {};
      state.settings.car.custom = CarCore().swapCustomSlots(state.settings.car.custom, from, to);
      state.settings.car.panel = 'meu-painel';
      carPanelRenderedSignature = null;
      await persist(); updateCarHome(); render();
      say('Mostradores trocados de lugar no Meu painel.');
    });
  });
  const carScanBtn = document.getElementById('car-scan');
  if (carScanBtn) carScanBtn.onclick = () => runCommand('varredura do carro');
  const carModeBtn = document.getElementById('car-mode');
  if (carModeBtn) carModeBtn.onclick = () => runCommand('modo carro');
  const bindText = (id, key) => {
    const el = document.getElementById(id);
    if (el) el.onchange = async () => { state.settings[key] = el.value; await persist(); };
  };
  bindText('set-userName', 'userName');
  bindText('set-assistantName', 'assistantName');
  bindText('set-aiModel', 'aiModel');
  bindText('set-ttsVoice', 'ttsVoice');
  const aiProvider = document.getElementById('set-aiProvider');
  if (aiProvider) aiProvider.onchange = async () => {
    state.settings.aiProvider = aiProvider.value;
    const preset = window.HeyJarvisCloud.getPreset(aiProvider.value);
    if (preset) state.settings.aiModel = preset.defaultModel;
    await persist(); render();
  };
  bindText('set-aiBaseUrl', 'aiBaseUrl');
  const aiKeyAndroidEl = document.getElementById('set-aiKeyAndroid');
  if (aiKeyAndroidEl && window.jarvis.setAiKey) aiKeyAndroidEl.onchange = async () => {
    cloudStatus = { ...cloudStatus, ...(await window.jarvis.setAiKey(aiKeyAndroidEl.value)) };
    aiKeyAndroidEl.value = '';
    say(cloudStatus.aiKeyConfigured ? 'Chave salva neste aparelho.' : 'Chave removida deste aparelho.');
    render();
  };
  bindText('set-userMemory', 'userMemory');
  const weatherCityEl = document.getElementById('set-weatherCity');
  if (weatherCityEl) weatherCityEl.onchange = async () => {
    state.settings.weatherCity = weatherCityEl.value.trim() || 'São Paulo';
    weatherCache = null;
    await persist(); refreshWeatherWidget();
  };
  const bindIntegration = (id, section, key) => {
    const el = document.getElementById(id);
    if (el) el.onchange = async () => {
      state.settings.integrations = Integ().ensureIntegrations(state.settings.integrations);
      state.settings.integrations[section][key] = el.value.trim();
      await persist(); render();
    };
  };
  bindIntegration('int-spotify-client', 'spotify', 'clientId');
  bindIntegration('int-spotify-redirect', 'spotify', 'redirectUri');
  bindIntegration('int-whatsapp-url', 'whatsapp', 'webhookUrl');
  bindIntegration('int-whatsapp-token', 'whatsapp', 'token');
  bindIntegration('int-wabiz-url', 'whatsappBusiness', 'webhookUrl');
  bindIntegration('int-wabiz-token', 'whatsappBusiness', 'token');
  bindIntegration('int-google-apikey', 'google', 'apiKey');
  const musicSourceEl = document.getElementById('int-music-source');
  if (musicSourceEl) musicSourceEl.onchange = async () => {
    state.settings.integrations = Integ().ensureIntegrations(state.settings.integrations);
    state.settings.integrations.music.preferredSource = musicSourceEl.value;
    await persist(); render();
  };
  document.querySelectorAll('[data-google-service]').forEach((el) => {
    el.onchange = async () => {
      state.settings.integrations = Integ().ensureIntegrations(state.settings.integrations);
      state.settings.integrations.google.services[el.dataset.googleService] = el.checked;
      await persist(); render();
    };
  });
  bindIntegration('int-google-client', 'google', 'clientId');
  bindIntegration('int-google-redirect', 'google', 'redirectUri');
  const googleTokenEl = document.getElementById('int-google-token');
  if (googleTokenEl) googleTokenEl.onchange = async () => {
    state.settings.integrations = Integ().ensureIntegrations(state.settings.integrations);
    state.settings.integrations.google.accessToken = googleTokenEl.value.trim();
    if (!state.settings.integrations.google.accessToken) { await persist(); render(); return; }
    say('Conectando ao Google e buscando suas informações…');
    const r = await Integ().connectGoogle(state.settings);
    if (r.settings) state.settings = r.settings;
    await persist(); render(); say(r.reply);
  };
  document.querySelectorAll('[data-copy]').forEach((b) => b.onclick = async () => {
    const value = b.dataset.copy;
    try { await navigator.clipboard.writeText(value); say(`Copiado: ${value}`); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = value; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); say(`Copiado: ${value}`); }
      catch { say(`Copia manualmente: ${value}`); }
      ta.remove();
    }
  });
  document.querySelectorAll('[data-setup-save]').forEach((b) => b.onclick = async () => {
    const id = b.dataset.setupSave;
    const input = document.getElementById(`setup-${id}-client`);
    setupDraft[id] = input ? input.value : '';
    const r = Integ().applyClientIdSetup(state.settings, id, setupDraft[id]);
    if (!r.ok) { setupError[id] = r.error; render(); say(r.error); return; }
    state.settings = r.settings;
    setupError[id] = ''; setupDraft[id] = ''; setupOpenFor = null;
    await persist(); render(); say(r.reply);
  });
  document.querySelectorAll('[data-connect]').forEach((b) => b.onclick = async () => {
    const id = b.dataset.connect;
    state.settings.integrations = Integ().ensureIntegrations(state.settings.integrations);
    const cfg = state.settings.integrations;
    const openAdvanced = () => {
      const d = document.querySelector('details.advanced');
      if (d) d.open = true;
    };
    if (id === 'google' || id === 'youtube') {
      if (cfg.google.accessToken) {
        say('Atualizando suas informações do Google…');
        const r = await Integ().connectGoogle(state.settings);
        if (r.settings) state.settings = r.settings;
        await persist(); render(); say(r.reply);
        return;
      }
      if (!cfg.google.clientId) {
        setupOpenFor = 'google'; render();
        say('Primeira vez no Google: segue o passo a passo aqui no cartão — cadastro único, uma vez só, eu te guio. Depois é só tocar em Conectar e entrar com usuário e senha na página oficial do Google.');
        return;
      }
      window.open(Integ().buildGoogleAuthUrl(cfg.google), '_blank');
      openAdvanced();
      say('Abri a página oficial do Google: entra com seu usuário e senha lá e autoriza. Depois cola aqui, nas opções avançadas, o access token que voltar — eu busco seu perfil e deixo tudo pronto sozinho.');
      return;
    }
    if (id === 'spotify') {
      if (cfg.spotify.accessToken) {
        say('Atualizando suas informações do Spotify…');
        const r = await Integ().connectSpotify(state.settings);
        if (r.settings) state.settings = r.settings;
        await persist(); render(); say(r.reply);
        return;
      }
      if (!cfg.spotify.clientId) {
        setupOpenFor = 'spotify'; render();
        say('Primeira vez no Spotify: segue o passo a passo aqui no cartão — cadastro único, uma vez só, eu te guio. Depois é só tocar em Conectar e entrar com usuário e senha na página oficial do Spotify.');
        return;
      }
      spotifyPkce = await Integ().createPkcePair();
      window.open(Integ().buildSpotifyAuthUrl(cfg.spotify, spotifyPkce), '_blank');
      openAdvanced();
      say('Abri a página oficial do Spotify: entra com seu usuário e senha lá e autoriza. Depois cola aqui, nas opções avançadas, o código que voltar na URL e toca em Concluir conexão — eu busco seu nome, plano e aparelhos sozinho.');
      return;
    }
    if (id === 'myspoti') {
      say('O MySpoti não tem login para assistentes: é só pedir "toca sertanejo no myspoti" que eu deixo a busca pronta para abrir. Nenhuma senha é pedida.');
      return;
    }
    openAdvanced();
    say('Esse serviço liga pelo seu fluxo n8n: cola o endereço do webhook nas opções avançadas aqui embaixo. Nenhuma senha é pedida.');
  });
  document.querySelectorAll('[data-disconnect]').forEach((b) => b.onclick = async () => {
    const r = Integ().disconnectIntegration(state.settings, b.dataset.disconnect);
    if (r.ok) state.settings = r.settings;
    await persist(); render(); say(r.reply);
  });
  const flowsEl = document.getElementById('int-flows');
  if (flowsEl) flowsEl.onchange = async () => {
    state.settings.integrations = Integ().ensureIntegrations(state.settings.integrations);
    state.settings.integrations.webhookFlows = Integ().parseWebhookFlowsText(flowsEl.value);
    await persist(); render();
  };
  const spotifyExchange = document.getElementById('int-spotify-exchange');
  if (spotifyExchange) spotifyExchange.onclick = async () => {
    const code = (document.getElementById('int-spotify-code') || {}).value || '';
    if (!code.trim() || !spotifyPkce) { say('Abre a autorização primeiro e cola o código que voltar.'); return; }
    const cfg = Integ().ensureIntegrations(state.settings.integrations).spotify;
    const r = await Integ().exchangeSpotifyCode(cfg, code.trim(), spotifyPkce.codeVerifier);
    if (r.ok) {
      state.settings.integrations.spotify.accessToken = r.accessToken;
      state.settings.integrations.spotify.refreshToken = r.refreshToken;
      spotifyPkce = null;
      say('Conectado! Buscando seu nome, plano e aparelhos…');
      const auto = await Integ().connectSpotify(state.settings);
      if (auto.settings) state.settings = auto.settings;
      await persist(); render();
      say(auto.reply);
      return;
    }
    say(r.reply);
  };
  document.querySelectorAll('[data-monitor-interval]').forEach((b) => b.onclick = async () => {
    monitorSettings().intervalSeconds = Number(b.dataset.monitorInterval);
    state.settings.monitor = MonitorCore().normalizeMonitorSettings(state.settings.monitor);
    await persist(); render();
  });
  const bindMonitor = (id, key, isCheckbox) => {
    const el = document.getElementById(id);
    if (el) el.onchange = async () => {
      monitorSettings()[key] = isCheckbox ? el.checked : Number(el.value);
      state.settings.monitor = MonitorCore().normalizeMonitorSettings(state.settings.monitor);
      monitorActiveAlerts = [];
      await persist(); render();
    };
  };
  bindMonitor('monitor-alerts', 'alertsEnabled', true);
  bindMonitor('monitor-temp-warn', 'tempWarnC');
  bindMonitor('monitor-temp-crit', 'tempCritC');
  bindMonitor('monitor-memory', 'memoryPercent');
  bindMonitor('monitor-disk', 'diskPercent');
  bindMonitor('monitor-disk-free', 'diskFreeGB');
  const speak = document.getElementById('set-speakReplies');
  if (speak) speak.onchange = async () => { state.settings.speakReplies = speak.checked; await persist(); };
  const rec = document.getElementById('record-wake');
  if (rec) rec.onclick = () => say('Nesta fase o chamado é reconhecido pela transcrição (Web Speech). Gravar a sua voz para o detector local sherpa-onnx entra com o app empacotado.');
  const favAdd = document.getElementById('fav-add');
  if (favAdd) favAdd.onclick = async () => {
    const name = document.getElementById('fav-name').value.trim();
    if (!name) return;
    state.favorites.push({ id: uid(), name, address: '' });
    await persist(); render();
  };
}

async function runCommand(raw) {
  const text = String(raw || '').trim();
  if (!text) return;
  showThinking('Pensando…');
  $('#log').textContent = `Você: ${text}`;
  const result = window.HeyJarvisIntents.parseCommand(text);
  // Confirmação de envio para terceiro (WhatsApp/webhook/e-mail).
  if (pendingAction && pendingAction.kind && pendingAction.kind.indexOf('integration.') === 0 &&
      (result.intent === 'confirm' || result.intent === 'cancel')) {
    const pendingIntegration = pendingAction;
    pendingAction = null;
    if (result.intent === 'cancel') { say('Cancelado. Não enviei nada.'); return; }
    const done = await withActivity({ intent: 'sync.now' }, () => integrationHub.confirm(pendingIntegration));
    await persist(); render(); say(done.reply);
    return;
  }
  const integrated = await withActivity(result, () => integrationHub.handle(result));
  if (integrated.handled) {
    pendingAction = integrated.pending || null;
    await persist(); render(); say(integrated.reply);
    return;
  }
  const reply = await withActivity(result, () => runLocalCommand(text, result));
  await persist();
  render();
  if (currentMode() === 'tv') updateTvHome();
  if (currentMode() === 'carro') updateCarHome();
  if (reply) say(reply);
}

async function runLocalCommand(text, result) {
  const p = result.params || {};
  const applied = Prod().applyCommand(state, result, { now: Date.now(), pending: pendingAction });
  if (applied.handled) {
    pendingAction = applied.pending;
    if (applied.tab && TABS.includes(applied.tab)) tab = applied.tab;
    return applied.reply || 'Pronto.';
  }
  if (result.intent === 'confirm' || result.intent === 'cancel') {
    return 'Nada aguardando confirmação agora.';
  }
  switch (result.intent) {
    case 'tv.channels': {
      state.settings.deviceMode = 'tv';
      if (expanded) $('#pill').click(); else applyMode();
      if (p.open) {
        const plan = openTvChannel('samsung-tv-plus');
        return plan ? null : undefined;
      }
      return TvCore().tvChannelsReply(tvSettings(), p.source);
    }
    case 'tv.channelTune': {
      state.settings.deviceMode = 'tv';
      if (expanded) $('#pill').click(); else applyMode();
      const plan = openTvChannel(p.query);
      return plan ? null : undefined; // openTvChannel já falou o plano/aviso
    }
    case 'tv.channelStep': {
      state.settings.deviceMode = 'tv';
      if (expanded) $('#pill').click(); else applyMode();
      const plan = stepTvChannelByVoice(p.direction);
      return plan ? null : undefined;
    }
    case 'tv.channelLast': {
      state.settings.deviceMode = 'tv';
      if (expanded) $('#pill').click(); else applyMode();
      const back = TvCore().returnToPreviousTvChannel(tvSettings());
      if (!back.channel) return 'Ainda não há canal anterior registrado. Diz "coloca na Globo" para começar.';
      state.settings.tv = back.settings;
      const plan = openTvChannel(back.channel.id);
      return plan ? null : undefined;
    }
    case 'tv.channelFavorite': {
      const channel = TvCore().findTvChannel(p.query, tvSettings());
      if (!channel) return 'Não achei esse canal na grade da TV.';
      const isFavorite = tvSettings().channels.favorites.includes(channel.id);
      if (isFavorite !== Boolean(p.favorite)) {
        state.settings.tv = TvCore().toggleTvChannelFavorite(tvSettings(), channel.id);
        tvHomeRenderedSignature = null;
      }
      return p.favorite
        ? `${TvCore().tvChannelLabel(channel)} entrou nos canais favoritos.`
        : `${TvCore().tvChannelLabel(channel)} saiu dos canais favoritos.`;
    }
    case 'tv.openApp': {
      state.settings.deviceMode = 'tv';
      if (expanded) $('#pill').click(); else applyMode();
      const plan = openTvApp(p.query);
      return plan ? null : undefined; // openTvApp já falou o plano/aviso
    }
    case 'tv.apps': {
      state.settings.deviceMode = 'tv';
      if (expanded) $('#pill').click(); else applyMode();
      return TvCore().tvAppsReply(tvSettings());
    }
    case 'tv.favorite': {
      const app = TvCore().findTvApp(p.query, tvSettings());
      if (!app) return 'Não achei esse aplicativo no catálogo da TV.';
      const isFavorite = tvSettings().favorites.includes(app.id);
      if (isFavorite !== Boolean(p.favorite)) {
        state.settings.tv = TvCore().toggleTvFavorite(tvSettings(), app.id);
        tvHomeRenderedSignature = null;
      }
      return p.favorite
        ? `${app.label} entrou nos favoritos da TV.`
        : `${app.label} saiu dos favoritos da TV.`;
    }
    case 'mode.set': {
      state.settings.deviceMode = p.mode;
      if (expanded && p.mode !== 'pc') $('#pill').click();
      else applyMode();
      const mode = currentMode();
      return `Modo ${Plat().modeLabel(mode)} ativado.` +
        (mode === 'tv' ? ' Tela clean, sem propaganda: setas do controle navegam, OK abre, CH+/CH- troca de canal e o botão de voz do controle fala comigo com a tela aberta.' :
         mode === 'carro' ? ' Velocímetro, RPM e telemetria em destaque; diz "varredura do carro" antes de sair.' :
         mode === 'celular' ? ' Botão de falar grande.' : '');
    }
    case 'car.panel': {
      state.settings.car = state.settings.car || {};
      state.settings.car.panel = p.panel;
      state.settings.deviceMode = 'carro';
      carPanelRenderedSignature = null;
      if (expanded) $('#pill').click(); else applyMode();
      return `Painel ${CarCore().carPanelLabel(p.panel).toLowerCase()} ativado no modo carro. Mesma telemetria e alertas.`;
    }
    case 'car.panel.customize': {
      tab = 'Ajustes'; settingsMenu = 'Carro';
      if (!expanded) $('#pill').click();
      render();
      const editor = document.getElementById('car-panel-editor');
      if (editor) editor.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return 'Personalizar painel aberto: arrasta cada posição para trocar de lugar, ou usa ◀ ▶, e escolhe o que cada mostrador mostra. Depois diz "modo carro" para ver.';
    }
    case 'car.panel.reset': {
      state.settings.car = state.settings.car || {};
      state.settings.car.custom = CarCore().defaultCustomPanel();
      state.settings.car.panel = 'meu-painel';
      carPanelRenderedSignature = null;
      return 'Meu painel voltou ao padrão: RPM na esquerda, centro de informações no meio e velocidade na direita, cor HUD ciano.';
    }
    case 'car.scan': {
      state.settings.deviceMode = 'carro';
      if (expanded) $('#pill').click(); else applyMode();
      say('Fazendo a varredura do carro…');
      const scan = await CarCore().preDriveScan({ adapter: null });
      notifySystem('Varredura do carro', scan.reply);
      return scan.reply;
    }
    case 'car.status':
      return CarCore().carStatusReply(carHud());
    case 'car.telemetry':
      return CarCore().carSignalReply(carHud(), p.signal);
    case 'sync.now': {
      if (!syncEngine) initSyncEngine();
      SyncCore().stateToOps(state, syncEngine.deviceId).forEach((op) => {
        syncEngine.upsert(op.collection, op.id, op.data);
      });
      const r = await syncEngine.syncNow();
      return r.reply;
    }
    case 'sync.status':
      if (!syncEngine) initSyncEngine();
      return syncEngine.statusReply();
    case 'theme.set':
      state.settings.theme = p.theme; applyTheme();
      return result.reply || 'Tema trocado.';
    case 'ui.openTab':
      if (TABS.includes(p.tab)) tab = p.tab;
      if (!expanded) $('#pill').click();
      return `Abrindo ${tab}.`;
    case 'music.play': {
      tab = 'Música';
      const r = await musicCtl.play(p.query);
      return r.reply;
    }
    case 'music.control': {
      const r = await musicCtl.control(p.action);
      return r.reply;
    }
    case 'weather': {
      const city = p.city || state.settings.weatherCity || 'São Paulo';
      say(`Consultando o clima em ${city}…`);
      const r = await Media().getWeather({ city, dayOffset: p.dayOffset });
      if (r.ok && !p.city) weatherCache = { at: Date.now(), city, result: r };
      return r.reply;
    }
    case 'news': {
      say('Buscando as manchetes…');
      const r = await Media().getNews({ sourceId: state.settings.newsSource });
      return r.reply;
    }
    case 'currency': {
      const r = await Media().getCurrency({ currency: p.currency });
      return r.reply;
    }
    case 'immersive':
      if (p.on) enterImmersive(); else exitImmersive();
      return p.on ? 'Modo imersivo ligado. Toca na tela ou aperta Esc para voltar.'
                  : 'Modo imersivo desligado.';
    case 'system.monitor': {
      const snapshot = await refreshMonitor(true);
      if (p.open) {
        tab = 'Monitor';
        if (!expanded) $('#pill').click();
        render();
      }
      return MonitorCore().describeMonitor(snapshot, p.topic);
    }
    case 'system.diagnosis': {
      const snapshot = await refreshMonitor(true);
      return MonitorCore().describeMonitor(snapshot, 'overview');
    }
    default:
      break;
  }
  if (result.needsCloudAi) {
    showThinking('Pensando…');
    const r = await window.jarvis.askBrain(text);
    return r.reply;
  }
  return result.reply || 'Ainda não sei fazer isso. Diz "ajuda" para ver os comandos.';
}

/* Timers e lembretes ao vivo */
setInterval(async () => {
  if (!state) return;
  const alerts = Prod().tick(state, Date.now());
  for (const alert of alerts) {
    say(alert.text, true);
    notifySystem('Hey Jarvis', alert.text);
  }
  if (alerts.length) await persist();
  refreshMonitor(false); // ao vivo no intervalo configurado + alertas
  if (expanded && (tab === 'Timers' || tab === 'Início')) render();
}, 1000);

/* Modo imersivo */
function updateImmersiveClock() {
  const clock = Media().immersiveClock(Date.now());
  $('#immersive-clock').textContent = clock.time;
  $('#immersive-date').textContent = clock.date;
  const pending = state.tasks.filter((t) => !t.done).length;
  $('#immersive-next').textContent = pending
    ? `${pending} tarefa(s) pendente(s) · ${state.music.playing ? `🎵 ${state.music.title}` : 'Hey Jarvis'}`
    : `Tudo em dia ✔ · ${state.music.playing ? `🎵 ${state.music.title}` : 'Hey Jarvis'}`;
}

function enterImmersive() {
  $('#immersive').hidden = false;
  updateImmersiveClock();
  if (immersiveInterval) clearInterval(immersiveInterval);
  immersiveInterval = setInterval(updateImmersiveClock, 1000);
  say('Modo imersivo. Toca na tela ou aperta Esc para voltar.');
}

function exitImmersive() {
  $('#immersive').hidden = true;
  if (immersiveInterval) { clearInterval(immersiveInterval); immersiveInterval = null; }
}

function initSyncEngine() {
  const cfg = (state.settings && state.settings.sync) || { url: '', token: '', deviceId: 'pc' };
  let transport = null;
  try { transport = SyncCore().createHttpTransport({ url: cfg.url, token: cfg.token }); }
  catch { transport = null; }
  syncEngine = SyncCore().createSyncEngine({ deviceId: cfg.deviceId || 'pc', transport });
  return syncEngine;
}

function renderBoot() {
  const steps = document.getElementById('boot-steps');
  if (steps && bootLog) steps.innerHTML = ActivityCore().renderBootHtml(bootLog);
}

function exportBootLog() {
  if (!bootLog) return;
  const text = bootLog.exportText({ platform: navigator.userAgent });
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'hey-jarvis-log-abertura.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function bootStep(label, work) {
  bootLog.add(label, 'doing');
  renderBoot();
  try {
    const value = await work();
    bootLog.add(label, 'done');
    renderBoot();
    return value;
  } catch (error) {
    bootFailed = true;
    bootLog.fail(label, error);
    renderBoot();
    const note = document.getElementById('boot-note');
    if (note) note.textContent = `Parou em: ${label}. Você pode tentar de novo ou exportar o log para suporte — sem erro seco.`;
    const retry = document.getElementById('boot-retry');
    if (retry) retry.hidden = false;
    const bootEl = document.getElementById('boot');
    if (bootEl) bootEl.hidden = false;
    if (!expanded) $('#pill').click();
    throw error;
  }
}

async function init() {
  bootLog = ActivityCore().createBootLog();
  bootFailed = false;
  activityTimeline = ActivityCore().createActivityTimeline({ onChange: renderActivity });
  const bootEl = document.getElementById('boot');
  // Janela nasce como pílula pequena: abertura feliz não bloqueia a tela;
  // a tela de etapas aparece se algo falhar (e o log fica exportável).
  if (bootEl) bootEl.hidden = true;
  const exportBtn = document.getElementById('boot-export');
  if (exportBtn) exportBtn.onclick = exportBootLog;
  const retryBtn = document.getElementById('boot-retry');
  if (retryBtn) retryBtn.onclick = () => window.location.reload();
  await bootStep('Carregando seus ajustes', async () => {
    state = await window.jarvis.loadState();
    state.settings.integrations = Integ().ensureIntegrations(state.settings.integrations);
    state.settings.tv = TvCore().normalizeTvSettings(state.settings.tv);
  });
  await bootStep('Verificando a nuvem', async () => {
    cloudStatus = window.jarvis.cloudStatus
      ? await window.jarvis.cloudStatus().catch(() => ({ aiKeyConfigured: false }))
      : { aiKeyConfigured: false };
  });
  musicCtl = Media().createMusicController({
    state: state.music,
    provider: Integ().createSpotifyProvider({
      getAccessToken: () => state.settings.integrations.spotify.accessToken,
      getDeviceId: () => state.settings.integrations.spotify.deviceId,
    }),
    describeProviderError: (error) => Integ().spotifyErrorReply(error),
  });
  integrationHub = Integ().createIntegrationHub({
    getSettings: () => state.settings,
  });
  await bootStep('Preparando integrações e sincronização', async () => { initSyncEngine(); });
  refreshMonitor(true);
  await bootStep('Montando a tela', async () => {
    applyTheme();
    applyPosition();
    render();
    updateTvHome();
    applyMode();
  });
  document.querySelectorAll('[data-car-action]').forEach((b) => b.onclick = () => {
    const action = b.dataset.carAction;
    if (action === 'speak') startListening();
    else if (action === 'scan') runCommand('varredura do carro');
    else if (action === 'music') runCommand('toca sertanejo');
    else if (action === 'panel') { if (!expanded) $('#pill').click(); applyMode(); }
  });
  // Controle remoto/teclado: setas andam pelo foco, OK clica, voltar fecha.
  document.addEventListener('keydown', (e) => {
    const mode = currentMode();
    if (mode !== 'tv' && mode !== 'carro') return;
    const action = Plat().keyToAction(e.key);
    if (!action) return;
    if (action === 'voice') {
      // Botão de microfone do controle com o Jarvis em foco:
      // push-to-talk dele. Fechado, quem recebe é o assistente da TV.
      e.preventDefault();
      startListening();
      return;
    }
    if (action === 'channel-up' || action === 'channel-down') {
      if (mode !== 'tv') return;
      e.preventDefault();
      state.settings.deviceMode = 'tv';
      stepTvChannelByVoice(action === 'channel-up' ? 'up' : 'down');
      persist();
      return;
    }
    if (action === 'back') {
      if (expanded) { $('#pill').click(); applyMode(); }
      return;
    }
    const focusables = [...document.querySelectorAll(
      '#tv-home:not([hidden]) button, #car-home:not([hidden]) button, #panel:not([hidden]) button, #panel:not([hidden]) input, #panel:not([hidden]) select',
    )].filter((el) => el.offsetParent !== null);
    if (!focusables.length) return;
    const current = focusables.indexOf(document.activeElement);
    if (action === 'ok') {
      if (current >= 0 && document.activeElement.tagName === 'BUTTON') {
        e.preventDefault();
        document.activeElement.click();
      }
      return;
    }
    e.preventDefault();
    const rects = focusables.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    const next = Plat().moveFocus(rects, current < 0 ? 0 : current, action);
    if (focusables[next]) focusables[next].focus();
  });
  window.addEventListener('resize', () => applyMode());
  window.addEventListener('orientationchange', () => applyMode());
  setInterval(() => {
    if (currentMode() === 'tv' && !expanded) updateTvHome();
    if (currentMode() === 'carro' && !expanded) updateCarHome();
  }, 5000);

  $('#pill').addEventListener('click', async () => {
    expanded = !expanded;
    $('#panel').hidden = !expanded;
    await window.jarvis.setExpanded(expanded);
    applyMode(); // TV/carro: painel aberto esconde a tela inicial do modo
    if (expanded) { render(); warmBrain('panel'); $('#cmd').focus(); }
  });

  $('#cmd').addEventListener('focus', () => warmBrain('typing'));
  $('#cmd').addEventListener('input', () => warmBrain('typing'));
  $('#cmd').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.value.trim()) {
      showThinking('Pensando…');
      runCommand(e.target.value.trim());
      e.target.value = '';
    }
  });

  voice = window.HeyJarvisVoice.createVoiceController({
    onCommand: (text) => runCommand(text),
    onWakeWord: () => say('Estou ouvindo. Pode falar.'),
    onState: (voiceState, label) => {
      document.body.classList.toggle('listening', voiceState === 'listening' || voiceState === 'wake-listening');
      $('#face').textContent = voiceState === 'listening' ? '◉‿◉'
        : voiceState === 'thinking' ? '◔‿◔'
        : voiceState === 'speaking' ? '◡o◡' : '◡‿◡';
      if (voiceState !== 'speaking') $('#status').textContent = label;
      const wakeBtn = $('#wake');
      if (wakeBtn) {
        const on = voice.wakeListening;
        wakeBtn.classList.toggle('on', on);
        wakeBtn.setAttribute('aria-pressed', String(on));
        wakeBtn.textContent = on ? '👂 Escutando… (toque para parar)' : '👂 Escutar “Hey Jarvis”';
      }
    },
    onTranscript: (text, isFinal) => {
      if (!isFinal) {
        $('#status').textContent = `Ouvindo: “${text}”`;
        warmBrain('voice'); // prepara a conexão enquanto ele ainda fala
      } else {
        showThinking('Pensando…');
      }
    },
    onError: (message) => { $('#voice-note').textContent = message; say(message); },
  }, {
    lang: 'pt-BR',
    sensitivity: state.settings.sensitivity || 'media',
    // Voz Gemini (Fola): main sintetiza, aqui só tocamos; erro -> fallback
    // automático para a voz do navegador dentro do controlador de voz.
    speakImpl: async (text) => {
      if (!state.settings.ttsProvider || state.settings.ttsProvider !== 'gemini') return false;
      const result = await window.jarvis.speakGemini(text);
      if (!result || !result.ok) {
        throw Object.assign(new Error('voz Gemini indisponível'), { status: result && result.status, code: result && result.code });
      }
      const bytes = Uint8Array.from(atob(result.audioBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: result.mimeType || 'audio/wav' }));
      try {
        await new Promise((resolve, reject) => {
          const audio = new Audio(url);
          audio.onended = resolve;
          audio.onerror = reject;
          audio.play().catch(reject);
        });
      } finally { URL.revokeObjectURL(url); }
      return true;
    },
  });

  const support = voice.supported();
  $('#voice-note').textContent = support.stt
    ? 'Toque em Falar ou ligue a escuta do chamado “Hey Jarvis”. O navegador vai pedir permissão do microfone.'
    : 'Este ambiente não tem reconhecimento de voz. Digite o comando abaixo — a voz local entra com o app empacotado (sherpa-onnx).';

  $('#mic').addEventListener('click', () => startListening());
  $('#wake').addEventListener('click', () => {
    if (!expanded) $('#pill').click();
    voice.setWakeListening(!voice.wakeListening);
  });

  const immersiveEl = $('#immersive');
  if (immersiveEl) immersiveEl.addEventListener('click', exitImmersive);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && immersiveEl && !immersiveEl.hidden) exitImmersive();
  });

  window.jarvis.onPushToTalk(() => startListening(true));
  await bootStep('Preparando a voz', async () => {});
  bootLog.add('Pronto', 'done');
  renderBoot();
  const bootElDone = document.getElementById('boot');
  if (bootElDone && !bootFailed) setTimeout(() => { bootElDone.hidden = true; }, 350);
}

function startListening() {
  warmBrain('voice');
  if (!expanded) $('#pill').click();
  if (voice) voice.startPushToTalk();
}

init().catch(() => {
  // A tela de abertura já mostrou onde parou e oferece tentar de novo /
  // exportar o log; nada de erro seco nem promessa quebrada.
});
