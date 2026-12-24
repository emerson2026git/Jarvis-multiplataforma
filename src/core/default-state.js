'use strict';

/**
 * Estado padrão compartilhado entre desktop (Electron) e Android
 * (Capacitor): uma fonte só, para as telas nunca divergirem.
 * As dependências (defaults de produtividade/integrações/carro/TV/monitor)
 * são injetadas porque no navegador os núcleos chegam por globais e no
 * Node por require — este arquivo não importa nada sozinho.
 */
(function () {
  function createDefaultState(deps) {
    const d = deps || {};
    return {
      version: 2,
      settings: {
        theme: 'hud',
        pillPosition: 'top-center',
        userName: '',
        assistantName: 'Jarvis',
        wakeWord: 'Hey Jarvis',
        voiceTone: 'serio',
        detector: 'proprio',
        sensitivity: 'media',
        voiceOutput: 'navegacao',
        speakReplies: false,
        aiProvider: 'gemini',
        aiBaseUrl: '',
        aiModel: 'gemini-3.5-flash-lite',
        userMemory: '',
        ttsProvider: 'gemini',
        ttsVoice: 'Fola',
        weatherCity: 'São Paulo',
        newsSource: 'g1',
        deviceMode: 'auto',
        tv: d.defaultTvSettings ? d.defaultTvSettings() : {},
        screenSize: 'auto',
        sync: { url: '', token: '', deviceId: 'pc' },
        car: {
          obdEnabled: false, canEnabled: false, canSignals: '',
          panel: 'classico',
          center: 'auto',
          custom: d.defaultCustomPanel ? d.defaultCustomPanel() : {},
          tankLiters: '',
          avgConsumptionKmL: '',
        },
        integrations: d.defaultIntegrations ? d.defaultIntegrations() : {},
        monitor: d.defaultMonitorSettings ? d.defaultMonitorSettings() : {},
      },
      tasks: [
        { id: 'seed-1', text: 'Enviar proposta', time: '15:00', priority: 'Alta', done: false, dueAt: null },
        { id: 'seed-2', text: 'Ligar pro cliente', time: '16:30', priority: 'Média', done: false, dueAt: null },
        { id: 'seed-3', text: 'Comprar café', time: '', priority: 'Baixa', done: true, dueAt: null },
      ],
      habits: d.defaultHabits ? d.defaultHabits() : [],
      timers: [],
      reminders: [],
      notes: [],
      undoStack: [],
      favorites: [],
      music: { title: 'Nada tocando', artist: 'Spotify (Ajustes → Integrações)', playing: false, query: '', searchUrl: '' },
    };
  }

  function deepMerge(base, patch) {
    if (Array.isArray(base) || Array.isArray(patch)) return patch === undefined ? base : patch;
    if (base && patch && typeof base === 'object' && typeof patch === 'object') {
      const out = { ...base };
      for (const key of Object.keys(patch)) out[key] = deepMerge(base[key], patch[key]);
      return out;
    }
    return patch === undefined ? base : patch;
  }

  const api = { createDefaultState, deepMerge };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HeyJarvisDefaultState = api;
})();
