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
const { createDefaultState, deepMerge } = require('../core/default-state');

const DEFAULT_STATE = createDefaultState({
  defaultHabits, defaultIntegrations, defaultCustomPanel,
  defaultTvSettings, defaultMonitorSettings,
});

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
