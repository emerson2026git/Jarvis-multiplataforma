'use strict';

/**
 * Hey Jarvis — processo principal (Electron).
 * Janela transparente, sem moldura, always-on-top: nasce como pílula na
 * posição escolhida nos Ajustes (6 posições, padrão central superior;
 * regra em src/core/position.js) e expande em painel abrindo para dentro
 * da tela. Windows primeiro; roda em Linux/macOS para teste.
 */
const path = require('path');
const { app, BrowserWindow, ipcMain, globalShortcut, screen } = require('electron');
const { createStore } = require('./store');
const { getSystemInfo } = require('./system');
const { computeBounds, normalizePosition } = require('../core/position');
const { parseCommand } = require('../core/intents');
const { createBrain } = require('../core/brain');
const { createCloudProvider } = require('../core/cloud-provider');
const { createGeminiTts, bytesToBase64 } = require('../core/gemini-tts');

const COLLAPSED = { width: 560, height: 92 };
const EXPANDED = { width: 720, height: 680 };
const PUSH_TO_TALK = 'CommandOrControl+Space';

let win = null;
let store = null;
let expanded = false;
let brain = null;

/**
 * Cérebro na nuvem (Fase 3): a chave vem SÓ de variável de ambiente e a
 * chamada sai daqui (processo principal) — nunca chega à interface.
 * Modelo/endpoint vêm dos Ajustes (ou do ambiente); memória do usuário
 * é relida a cada pergunta.
 */
function getBrain() {
  if (!brain) {
    const settings = () => (store && store.get().settings) || {};
    const provider = createCloudProvider({
      // Mesma chave p/ cérebro e voz Gemini; HEY_JARVIS_AI_API_KEY continua valendo.
      apiKey: () => process.env.GEMINI_API_KEY || process.env.HEY_JARVIS_AI_API_KEY || '',
      preset: () => settings().aiProvider || process.env.HEY_JARVIS_AI_PROVIDER || 'gemini',
      model: () => settings().aiModel || process.env.HEY_JARVIS_AI_MODEL || '',
      baseUrl: () => settings().aiBaseUrl || process.env.HEY_JARVIS_AI_BASE_URL || '',
    });
    brain = createBrain({
      provider,
      parseCommand,
      userName: settings().userName || '',
      assistantName: settings().assistantName || 'Jarvis',
    });
  }
  return brain;
}

function currentPosition() {
  const settings = (store && store.get().settings) || {};
  return normalizePosition(settings.pillPosition);
}

function positionWindow(size) {
  if (!win) return;
  const display = screen.getPrimaryDisplay();
  // Área útil = tela sem barra de tarefas/dock; a pílula encosta na
  // borda escolhida e o painel expandido cresce para dentro da tela.
  win.setBounds(computeBounds(display.workArea, size, currentPosition()));
}

function createWindow() {
  win = new BrowserWindow({
    ...COLLAPSED,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // preload usa require do motor de intenções local
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  positionWindow(COLLAPSED);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });
}

function setExpanded(next) {
  expanded = Boolean(next);
  if (!win) return expanded;
  positionWindow(expanded ? EXPANDED : COLLAPSED);
  return expanded;
}

function registerIpc() {
  ipcMain.handle('state:get', () => store.load());
  ipcMain.handle('state:save', (_event, patch) => {
    const before = currentPosition();
    const state = store.save(patch);
    if (currentPosition() !== before) {
      positionWindow(expanded ? EXPANDED : COLLAPSED);
    }
    return state;
  });
  ipcMain.handle('window:set-expanded', (_event, next) => setExpanded(next));
  ipcMain.handle('system:info', () => getSystemInfo());
  ipcMain.handle('brain:warmup', async (_event, reason) => {
    // Conexão antecipada enquanto digita/fala: o provedor garante economia
    // (HEAD na origem, sem chave/modelo/cota, com trava de repetição).
    try { return await getBrain().warmup(String(reason || 'typing')); }
    catch { return { warmed: false, skipped: true, reason: 'error' }; }
  });
  ipcMain.handle('brain:ask', async (_event, text) => {
    const settings = (store && store.get().settings) || {};
    const b = getBrain();
    b.setMemory(settings.userMemory || '');
    const result = await b.ask(String(text || ''));
    // Só o necessário para a interface; erro interno e chave ficam aqui.
    return { route: result.route, reply: result.reply, intent: result.intent };
  });
  ipcMain.handle('tts:speak-gemini', async (_event, text) => {
    // Voz Gemini: chamada sai daqui (chave no ambiente); volta só o WAV
    // em base64 para o renderer tocar. Falha -> renderer usa voz do navegador.
    const settings = (store && store.get().settings) || {};
    if (settings.ttsProvider !== 'gemini') return { ok: false, code: 'disabled' };
    try {
      const tts = createGeminiTts({
        apiKey: () => process.env.GEMINI_API_KEY || process.env.HEY_JARVIS_AI_API_KEY || '',
        voice: () => settings.ttsVoice || 'Fola',
      });
      const audio = await tts.synthesize(String(text || ''));
      return { ok: true, audioBase64: bytesToBase64(audio.wavBytes), mimeType: audio.mimeType, voice: audio.voice };
    } catch (error) {
      return { ok: false, status: error.status || null, code: error.code || 'error' };
    }
  });
  ipcMain.handle('cloud:config-status', () => ({
    // Só presença/ausência — os valores das chaves nunca vão para o renderer.
    aiKeyConfigured: Boolean(process.env.GEMINI_API_KEY || process.env.HEY_JARVIS_AI_API_KEY),
    ttsKeyConfigured: Boolean(process.env.HEY_JARVIS_TTS_API_KEY),
    ttsVoiceConfigured: Boolean(process.env.HEY_JARVIS_TTS_VOICE_ID),
  }));
}

function registerHotkey() {
  const ok = globalShortcut.register(PUSH_TO_TALK, () => {
    if (!win) createWindow();
    setExpanded(true);
    win.show();
    win.focus();
    // Fase 1: aqui entra o reconhecimento de voz (wake word "Hey Jarvis"
    // + STT). Por enquanto o renderer mostra o estado "ouvindo" e foca
    // o campo de comando.
    win.webContents.send('push-to-talk');
  });
  if (!ok) console.warn(`[jarvis] hotkey ${PUSH_TO_TALK} indisponível (outro app pode estar usando).`);
}

/**
 * Atualização em segundo plano (Fase 7): só no app empacotado, via
 * electron-updater apontando para GitHub Releases do repositório público.
 * Baixa sozinho e avisa "pronto para reiniciar" pela interface; nunca
 * instala sem o usuário fechar/reabrir. Sem release publicado, falha em
 * silêncio no log local — o app funciona normalmente.
 */
function setupAutoUpdate() {
  if (!app.isPackaged) return;
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-downloaded', (info) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('update-ready', { version: info && info.version });
      }
    });
    autoUpdater.on('error', (err) => {
      console.warn('[jarvis] atualização:', err && err.message ? err.message : 'indisponível');
    });
    autoUpdater.checkForUpdates().catch(() => {});
  } catch (err) {
    console.warn('[jarvis] atualização indisponível:', err && err.message);
  }
}

app.whenReady().then(() => {
  store = createStore(app.getPath('userData'));
  store.load();
  registerIpc();
  createWindow();
  registerHotkey();
  setupAutoUpdate();
  // Resolução/barra de tarefas mudou: recoloca a pílula na posição escolhida.
  screen.on('display-metrics-changed', () => positionWindow(expanded ? EXPANDED : COLLAPSED));
  app.on('activate', () => { if (!win) createWindow(); });
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
