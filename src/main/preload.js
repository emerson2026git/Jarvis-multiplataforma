'use strict';

/**
 * Ponte segura renderer <-> main (contextIsolation ligado).
 * O renderer nunca acessa Node/Electron diretamente.
 */
const { contextBridge, ipcRenderer } = require('electron');
const { parseCommand } = require('../core/intents');

contextBridge.exposeInMainWorld('jarvis', {
  // Motor de intenções (puro, roda no preload)
  parseCommand: (text) => parseCommand(text),

  // Estado persistido
  getState: () => ipcRenderer.invoke('state:get'),
  loadState: () => ipcRenderer.invoke('state:get'), // nome usado pelo renderer
  saveState: (patch) => ipcRenderer.invoke('state:save', patch),

  // Janela pílula/painel
  setExpanded: (expanded) => ipcRenderer.invoke('window:set-expanded', expanded),

  // Diagnóstico real do PC
  getSystemInfo: () => ipcRenderer.invoke('system:info'),

  // Status da configuração de IA/TTS na nuvem (só booleanos, nunca as chaves)
  getCloudConfigStatus: () => ipcRenderer.invoke('cloud:config-status'),
  cloudStatus: () => ipcRenderer.invoke('cloud:config-status'), // nome usado pelo renderer

  // Cérebro na nuvem (Fase 3): pergunta livre -> resposta; a chave fica no main
  askBrain: (text) => ipcRenderer.invoke('brain:ask', text),
  // Conexão antecipada econômica enquanto digita/fala (sem gastar cota)
  warmBrain: (reason) => ipcRenderer.invoke('brain:warmup', reason),

  // Voz Gemini TTS: main sintetiza (chave no ambiente), renderer só toca
  speakGemini: (text) => ipcRenderer.invoke('tts:speak-gemini', text),

  // Push-to-talk (hotkey global) — Fase 1 liga o reconhecimento de voz aqui
  onPushToTalk: (callback) => ipcRenderer.on('push-to-talk', () => callback()),
});
