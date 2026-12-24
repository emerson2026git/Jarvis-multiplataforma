'use strict';

/* Ponte Android (Capacitor): mesmo contrato window.jarvis do desktop,
   estado local no aparelho e chave de IA fora do estado sincronizável. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAndroidBridge, installNativeVoice } = require('../src/renderer/android-bridge');

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    map,
  };
}

test('estado padrão Android nasce completo e persiste local', async () => {
  const storage = fakeStorage();
  const bridge = createAndroidBridge({ scope: {}, storage, plugins: {} });
  const state = await bridge.loadState();
  assert.equal(state.settings.assistantName, 'Jarvis');
  assert.equal(state.settings.sync.deviceId, 'android');
  assert.ok(Array.isArray(state.tasks));
  assert.ok(state.settings.tv && state.settings.car.custom);

  state.settings.userName = 'Emerson';
  await bridge.saveState(state);
  const bridge2 = createAndroidBridge({ scope: {}, storage, plugins: {} });
  const reloaded = await bridge2.loadState();
  assert.equal(reloaded.settings.userName, 'Emerson');
});

test('chave de IA fica fora do estado e só reporta presença', async () => {
  const storage = fakeStorage();
  const bridge = createAndroidBridge({ scope: {}, storage, plugins: {} });
  await bridge.loadState();
  assert.equal((await bridge.cloudStatus()).aiKeyConfigured, false);
  await bridge.setAiKey('chave-de-teste');
  assert.equal((await bridge.cloudStatus()).aiKeyConfigured, true);
  const savedState = [...storage.map.entries()]
    .filter(([k]) => k.includes('state')).map(([, v]) => v).join('');
  assert.ok(!savedState.includes('chave-de-teste'), 'chave não entra no estado');
  await bridge.setAiKey('');
  assert.equal((await bridge.cloudStatus()).aiKeyConfigured, false);
});

test('sem chave, cérebro responde o aviso e comandos locais seguem', async () => {
  const bridge = createAndroidBridge({ scope: {}, storage: fakeStorage(), plugins: {} });
  await bridge.loadState();
  const reply = await bridge.askBrain('qual é o sentido da vida?');
  assert.match(reply.reply, /chave|nuvem/i);
  const parsed = bridge.parseCommand('timer de dez minutos');
  assert.ok(parsed && parsed.intent);
});

test('voz nativa adapta plugins à Web Speech API', async () => {
  const scope = {};
  const plugins = {
    SpeechRecognition: {
      requestPermissions: async () => ({ speechRecognition: 'granted' }),
      addListener: async () => ({ remove: async () => {} }),
      start: async () => ({ matches: ['timer de dez minutos'] }),
      stop: async () => {},
    },
    TextToSpeech: {
      speak: async () => {},
      stop: async () => {},
    },
  };
  installNativeVoice(scope, plugins);
  assert.equal(typeof scope.SpeechRecognition, 'function');
  const rec = new scope.SpeechRecognition();
  const heard = await new Promise((resolve) => {
    rec.onresult = (event) => resolve(event.results[0][0].transcript);
    rec.start();
  });
  assert.equal(heard, 'timer de dez minutos');
  assert.ok(scope.speechSynthesis.getVoices()[0].lang === 'pt-BR');
});

test('notificações locais agendam timer futuro com permissão', async () => {
  const scheduled = [];
  const plugins = {
    LocalNotifications: {
      checkPermissions: async () => ({ display: 'granted' }),
      requestPermissions: async () => ({ display: 'granted' }),
      schedule: async (payload) => scheduled.push(payload),
    },
  };
  const bridge = createAndroidBridge({ scope: {}, storage: fakeStorage(), plugins });
  const state = await bridge.loadState();
  state.timers = [{
    id: 't1', name: 'pizza', endsAt: Date.now() + 600000,
    remainingMs: null, paused: false, fired: false, durationSeconds: 600,
  }];
  await bridge.saveState(state);
  assert.equal(scheduled.length, 1);
  assert.match(scheduled[0].notifications[0].body, /pizza/);
});
