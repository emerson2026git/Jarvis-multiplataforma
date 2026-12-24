'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/core/voice');
const { createVoiceController } = require('../src/renderer/voice');

/* ---------- Wake word ---------- */

test('detecta "Hey Jarvis" com comando', () => {
  const r = core.detectWakeWord('Hey Jarvis, timer de 10 minutos');
  assert.equal(r.detected, true);
  assert.equal(r.command, 'timer de 10 minutos');
});

test('detecta "Ei Jarvis" e preserva acentos do comando', () => {
  const r = core.detectWakeWord('Ei Jarvis anota comprar café');
  assert.equal(r.detected, true);
  assert.equal(r.command, 'anota comprar café');
});

test('só o chamado, sem comando', () => {
  const r = core.detectWakeWord('Hey Jarvis');
  assert.equal(r.detected, true);
  assert.equal(r.command, '');
});

test('sem chamado não detecta (modo início)', () => {
  assert.equal(core.detectWakeWord('timer de 10 minutos').detected, false);
  assert.equal(core.detectWakeWord('fala com o jarvis depois').detected, false);
});

test('escuta contínua encontra o chamado no meio da frase', () => {
  const r = core.detectWakeWord('então tá, hey jarvis quanto é 15% de 230', { anywhere: true });
  assert.equal(r.detected, true);
  assert.equal(r.command, 'quanto é 15% de 230');
});

test('variante de transcrição "jarves" na sensibilidade média', () => {
  assert.equal(core.detectWakeWord('ei jarves abre tarefas').detected, true);
  assert.equal(core.detectWakeWord('ei jarves abre tarefas', { sensitivity: 'baixa' }).detected, false);
});

test('"jarvis" sozinho só na sensibilidade alta', () => {
  assert.equal(core.detectWakeWord('jarvis, abre tarefas').detected, false);
  assert.equal(core.detectWakeWord('jarvis, abre tarefas', { sensitivity: 'alta' }).detected, true);
});

test('cleanCommand remove o chamado e pontuação', () => {
  assert.equal(core.cleanCommand('Hey Jarvis, anota comprar café!'), 'anota comprar café');
  assert.equal(core.cleanCommand('anota comprar café'), 'anota comprar café');
  assert.equal(core.cleanCommand(''), '');
});

/* ---------- Estados ---------- */

test('máquina de estados segue o fluxo de voz', () => {
  const m = core.createVoiceMachine();
  assert.equal(m.state, 'idle');
  assert.equal(m.transition('wake-listening'), true);
  assert.equal(m.transition('listening'), true);
  assert.equal(m.transition('thinking'), true);
  assert.equal(m.transition('speaking'), true);
  assert.equal(m.transition('idle'), true);
});

test('máquina de estados rejeita estado inválido', () => {
  const m = core.createVoiceMachine();
  assert.equal(m.transition('dormindo'), false);
  assert.equal(m.state, 'idle');
  m.transition('error');
  assert.equal(m.transition('listening'), true); // recuperação após erro
});

/* ---------- Voz pt-BR e erros ---------- */

test('choosePtBrVoice prefere pt-BR exato', () => {
  const voices = [
    { name: 'English', lang: 'en-US' },
    { name: 'Português PT', lang: 'pt-PT' },
    { name: 'Maria', lang: 'pt-BR' },
  ];
  assert.equal(core.choosePtBrVoice(voices).name, 'Maria');
  assert.equal(core.choosePtBrVoice([{ name: 'X', lang: 'en-US' }]), null);
  assert.equal(core.choosePtBrVoice([]), null);
});

test('mensagens de erro são claras e em português', () => {
  assert.match(core.voiceErrorMessage('not-allowed'), /microfone/i);
  assert.match(core.voiceErrorMessage('unsupported'), /Chrome|Edge/);
  assert.match(core.voiceErrorMessage('qualquer-coisa'), /Tente de novo/);
});

test('escuta contínua reinicia só quando é seguro', () => {
  assert.equal(core.shouldRestartWakeListening({ enabled: true, errorCode: null }), true);
  assert.equal(core.shouldRestartWakeListening({ enabled: true, errorCode: 'no-speech' }), true);
  assert.equal(core.shouldRestartWakeListening({ enabled: true, errorCode: 'not-allowed' }), false);
  assert.equal(core.shouldRestartWakeListening({ enabled: true, errorCode: 'audio-capture' }), false);
  assert.equal(core.shouldRestartWakeListening({ enabled: false, errorCode: null }), false);
  assert.equal(core.shouldRestartWakeListening({ enabled: true, errorCode: null, userStopped: true }), false);
});

/* ---------- Adaptador (com navegador falso) ---------- */

function fakeEnv() {
  const instances = [];
  class FakeRecognition {
    constructor() { instances.push(this); }
    start() { this.started = true; }
    stop() { if (this.onend) this.onend(); }
    emit(transcript, isFinal = true) {
      this.onresult({ resultIndex: 0, results: [{ 0: { transcript }, isFinal }] });
    }
  }
  const spoken = [];
  class FakeUtterance { constructor(text) { this.text = text; } }
  const env = {
    SpeechRecognition: FakeRecognition,
    SpeechSynthesisUtterance: FakeUtterance,
    speechSynthesis: {
      speak(u) { spoken.push(u); if (u.onstart) u.onstart(); },
      cancel() {},
      getVoices: () => [{ name: 'Maria', lang: 'pt-BR' }],
    },
  };
  return { env, instances, spoken };
}

test('push-to-talk entrega comando limpo e passa por ouvindo/pensando', () => {
  const { env, instances } = fakeEnv();
  const states = [];
  let command = null;
  const voice = createVoiceController({
    onCommand: (text) => { command = text; },
    onState: (s) => states.push(s),
  }, {}, env);
  assert.deepEqual(voice.supported(), { stt: true, tts: true });
  assert.equal(voice.startPushToTalk(), true);
  instances[0].emit('Hey Jarvis, timer de 10 minutos');
  assert.equal(command, 'timer de 10 minutos');
  assert.deepEqual(states, ['listening', 'thinking']);
});

test('escuta contínua ignora conversa sem chamado e acorda com chamado', () => {
  const { env, instances } = fakeEnv();
  let command = null;
  let woke = 0;
  const voice = createVoiceController({
    onCommand: (text) => { command = text; },
    onWakeWord: () => { woke++; },
  }, {}, env);
  voice.setWakeListening(true);
  instances[0].emit('conversa qualquer sem chamado');
  assert.equal(command, null);
  instances[0].emit('hey jarvis anota comprar café');
  assert.equal(command, 'anota comprar café');
  voice.stop();
});

test('só o chamado na escuta contínua abre escuta do comando', () => {
  const { env, instances } = fakeEnv();
  let woke = 0;
  const voice = createVoiceController({ onWakeWord: () => { woke++; } }, {}, env);
  voice.setWakeListening(true);
  instances[0].emit('ei jarvis');
  assert.equal(woke, 1);
  assert.equal(instances.length, 2); // nova sessão push-to-talk
  assert.equal(voice.state, 'listening');
  voice.stop();
});

test('speak usa voz pt-BR e estado falando', () => {
  const { env, spoken } = fakeEnv();
  const voice = createVoiceController({}, {}, env);
  assert.equal(voice.speak('Timer iniciado.'), true);
  assert.equal(spoken[0].text, 'Timer iniciado.');
  assert.equal(spoken[0].lang, 'pt-BR');
  assert.equal(spoken[0].voice.name, 'Maria');
  assert.equal(voice.state, 'speaking');
});

test('sem suporte de STT avisa com mensagem clara', () => {
  let message = null;
  const voice = createVoiceController({ onError: (m) => { message = m; } }, {}, {});
  assert.deepEqual(voice.supported(), { stt: false, tts: false });
  assert.equal(voice.startPushToTalk(), false);
  assert.match(message, /Chrome|Edge/);
  assert.equal(voice.state, 'error');
});

test('permissão negada vira mensagem de microfone', () => {
  const { env, instances } = fakeEnv();
  let message = null;
  const voice = createVoiceController({ onError: (m) => { message = m; } }, {}, env);
  voice.startPushToTalk();
  instances[0].onerror({ error: 'not-allowed' });
  assert.match(message, /Permissão do microfone negada/);
  assert.equal(voice.state, 'error');
});
