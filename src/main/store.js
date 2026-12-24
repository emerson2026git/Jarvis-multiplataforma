'use strict';

/**
 * Persistência local simples em JSON (sem dependência nativa).
 * Fica em <userData>/state.json. Na fase de sincronização, este estado
 * será espelhado na nuvem; o formato já é serializável para isso.
 */
const fs = require('fs');
const path = require('path');
const { ensureState, defaultHabits } = require('../core/productivity');
const { defaultIntegrations, ensureIntegrations } = require('../core/integrations');
const { defaultCustomPanel, normalizeCustomPanel } = require('../core/car');
const { defaultTvSettings, normalizeTvSettings } = require('../core/tv');
const { defaultMonitorSettings, normalizeMonitorSettings } = require('../core/monitor');

const DEFAULT_STATE = {
  version: 2, // Fase 2: tarefas com prazo, hábitos com histórico, notas, desfazer
  settings: {
    theme: 'hud', // 'hud' | 'matrix' | 'padrao'
    // Posição da pílula na tela (src/core/position.js); padrão central superior
    pillPosition: 'top-center', // top-left|top-center|top-right|bottom-left|bottom-center|bottom-right
    userName: '',
    assistantName: 'Jarvis',
    wakeWord: 'Hey Jarvis',
    voiceTone: 'serio', // 'normal' | 'serio' | 'grave'
    detector: 'proprio', // 'proprio' | 'google'
    sensitivity: 'media', // 'baixa' | 'media' | 'alta'
    voiceOutput: 'navegacao', // 'midia' | 'navegacao' | 'alarme'
    speakReplies: false,
    aiProvider: 'gemini', // preset: 'gemini' (gratuito AI Studio) | 'openai' (a chave NUNCA fica aqui)
    aiBaseUrl: '', // endpoint estilo OpenAI; vazio = padrão do adaptador
    aiModel: 'gemini-3.5-flash-lite', // gratuito do preset Gemini; trocável em Ajustes
    userMemory: '', // fatos sobre o usuário, um por linha (memória injetável)
    ttsProvider: 'gemini', // 'gemini' (voz Fola, fallback navegador) | 'navegador'
    ttsVoice: 'Fola', // voz prebuilt Gemini; chave fora do estado (ambiente)
    weatherCity: 'São Paulo', // cidade do clima (Open-Meteo, sem chave)
    newsSource: 'g1', // fonte RSS das notícias: g1 | agencia-brasil | uol
    // Fase 6: modo do aparelho (src/core/platform.js). 'auto' detecta
    // pela tela/UA; forçado vence. TV = controle remoto, carro = HUD.
    deviceMode: 'auto', // 'auto' | 'pc' | 'celular' | 'tv' | 'carro'
    // TV clean: favoritos/ordem/visibilidade dos apps, tamanho dos
    // ícones e blocos da tela inicial (src/core/tv.js). Sem propaganda.
    tv: defaultTvSettings(),
    screenSize: 'auto', // 'auto' | '7' | '9' | '10' polegadas (orientação sempre detectada)
    // Fase 6: sincronização só na nuvem, backend dele (REST/webhook
    // n8n). Sem URL, tudo segue local. Token só neste aparelho, em header.
    sync: { url: '', token: '', deviceId: 'pc' },
    // Fase 6: carro. OBD2 Bluetooth + rede CAN combináveis; mapa de
    // sinais CAN varia por montadora/modelo (JSON de definições).
    car: {
      obdEnabled: false, canEnabled: false, canSignals: '',
      panel: 'classico', // classico | mapa | esportivo | telemetria | meu-painel
      center: 'auto', // auto | mapa | consumo | autonomia | musica
      // Meu painel: posições/conteúdo/tamanho/cor/cartões (src/core/car.js)
      custom: defaultCustomPanel(),
      tankLiters: '', // p/ estimar autonomia com o combustível lido
      avgConsumptionKmL: '', // consumo médio configurado (km/l)
    },
    // Fase 5: integrações (Spotify/WhatsApp/Google/webhooks). URLs e tokens
    // ficam SÓ neste aparelho (state.json local), nunca no código/chat/log;
    // token viaja em header, nunca na URL.
    integrations: defaultIntegrations(),
    // Monitoramento do PC/Notebook: temperatura, tempo ligado, memória
    // interna e cada disco (src/core/monitor.js). Intervalo de
    // atualização ao vivo + limiares dos alertas falados.
    monitor: defaultMonitorSettings(),
  },
  tasks: [
    { id: 'seed-1', text: 'Enviar proposta', time: '15:00', priority: 'Alta', done: false, dueAt: null },
    { id: 'seed-2', text: 'Ligar pro cliente', time: '16:30', priority: 'Média', done: false, dueAt: null },
    { id: 'seed-3', text: 'Comprar café', time: '', priority: 'Baixa', done: true, dueAt: null },
  ],
  // Hábitos com histórico por dia (streak); água integrada como hábito.
  habits: defaultHabits(),
  timers: [], // { id, name, endsAt, remainingMs, paused, fired, durationSeconds }
  reminders: [], // { id, text, at (epoch ms|null), done }
  notes: [], // { id, text, createdAt }
  undoStack: [], // desfazer (apagar/concluir/adiar/marcar/cancelar)
  favorites: [], // lugares favoritos { id, name, address }
  music: { title: 'Nada tocando', artist: 'Spotify (Ajustes → Integrações)', playing: false, query: '', searchUrl: '' },
};

function deepMerge(base, patch) {
  if (Array.isArray(base) || Array.isArray(patch)) return patch === undefined ? base : patch;
  if (base && patch && typeof base === 'object' && typeof patch === 'object') {
    const out = { ...base };
    for (const key of Object.keys(patch)) out[key] = deepMerge(base[key], patch[key]);
    return out;
  }
  return patch === undefined ? base : patch;
}

function createStore(userDataDir) {
  const file = path.join(userDataDir, 'state.json');
  let state = structuredClone(DEFAULT_STATE);

  function load() {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      state = deepMerge(structuredClone(DEFAULT_STATE), JSON.parse(raw));
    } catch {
      state = structuredClone(DEFAULT_STATE);
    }
    // Migração Fase 2: hábitos-contador antigos viram lista com histórico.
    state = ensureState(state);
    // Migração Fase 5: integrações completas mesmo em estado antigo.
    state.settings.integrations = ensureIntegrations(state.settings.integrations);
    // Meu painel: preferência antiga/sem personalização vira o padrão válido.
    state.settings.car = state.settings.car || {};
    state.settings.car.custom = normalizeCustomPanel(state.settings.car.custom);
    state.settings.tv = normalizeTvSettings(state.settings.tv);
    state.settings.monitor = normalizeMonitorSettings(state.settings.monitor);
    return state;
  }

  function save(next) {
    if (next) state = ensureState(deepMerge(state, next));
    fs.mkdirSync(userDataDir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, file); // escrita atômica
    return state;
  }

  return { load, save, get: () => state, file };
}

module.exports = { createStore, DEFAULT_STATE };
