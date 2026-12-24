'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const activity = require('../src/core/activity');
const cloud = require('../src/core/cloud-provider');
const brainCore = require('../src/core/brain');
const { parseCommand } = require('../src/core/intents');

/* ---------- Linha do tempo ao vivo ---------- */

test('timeline mostra aguardando/fazendo/pronto e só % quando há progresso real', () => {
  let clock = 1000;
  const seen = [];
  const timeline = activity.createActivityTimeline({
    now: () => clock,
    onChange: (snap) => seen.push(snap),
  });
  timeline.start({
    title: 'Baixando atualização',
    steps: [
      { id: 'check', label: 'Verificando versão' },
      { id: 'download', label: 'Baixando arquivo' },
      { id: 'install', label: 'Instalando' },
    ],
  });
  timeline.update('check', { state: 'done' });
  timeline.update('download', { state: 'doing', progress: 42.4 });
  clock = 2500;
  const snap = timeline.snapshot();
  assert.equal(snap.status, 'running');
  assert.deepEqual(snap.steps.map((s) => s.state), ['done', 'doing', 'waiting']);
  assert.equal(snap.steps[1].progress, 42);
  assert.equal(snap.steps[2].progress, null); // sem medida = sem % inventada
  const html = activity.renderActivityHtml(snap);
  assert.match(html, /Baixando atualização/);
  assert.match(html, /42%/);
  assert.match(html, /aguardando/);
  assert.ok(seen.length >= 3);
  timeline.finish();
  assert.equal(timeline.snapshot().status, 'done');
  assert.equal(timeline.snapshot().steps[1].progress, 100);
});

test('progresso inválido não vira porcentagem e erro marca a etapa', () => {
  assert.equal(activity.normalizeProgress(undefined), null);
  assert.equal(activity.normalizeProgress('abc'), null);
  assert.equal(activity.normalizeProgress(-5), 0);
  assert.equal(activity.normalizeProgress(150), 100);
  const timeline = activity.createActivityTimeline();
  timeline.start({ title: 'Sincronizando', steps: ['Preparando', 'Enviando'] });
  timeline.update('step-2', { state: 'doing', progress: 'sem medida' });
  assert.equal(timeline.snapshot().steps[1].progress, null);
  timeline.fail('step-2', 'Sem conexão.');
  const snap = timeline.snapshot();
  assert.equal(snap.status, 'error');
  assert.equal(snap.steps[1].state, 'error');
  assert.match(activity.renderActivityHtml(snap), /parou com erro/);
});

test('trackActivity avança etapas e fecha; falha não some', async () => {
  const timeline = activity.createActivityTimeline();
  const result = await activity.trackActivity(timeline, {
    title: 'Buscando clima',
    steps: [{ id: 'source', label: 'Consultando fonte' }, { id: 'reply', label: 'Organizando resposta' }],
  }, async (report) => {
    report.doing('source');
    report.done('source');
    report.doing('reply');
    return 'sol';
  });
  assert.equal(result, 'sol');
  assert.equal(timeline.snapshot().status, 'done');

  await assert.rejects(activity.trackActivity(timeline, {
    title: 'Varredura do carro',
    steps: [{ id: 'read', label: 'Lendo telemetria' }],
  }, async (report) => {
    report.doing('read');
    throw new Error('adaptador fora');
  }), /adaptador fora/);
  assert.equal(timeline.snapshot().status, 'error');
  assert.equal(timeline.snapshot().steps[0].state, 'error');
});

/* ---------- Warm-up sem desperdício ---------- */

test('warmupGate: digitar muito não aquece toda hora', async () => {
  let clock = 0;
  let warms = 0;
  const gate = activity.createWarmupGate({
    cooldownMs: 60000,
    now: () => clock,
    warm: async () => { warms += 1; },
  });
  assert.equal((await gate.trigger('typing')).warmed, true);
  clock = 1000;
  assert.equal((await gate.trigger('typing')).reason, 'cooldown');
  assert.equal((await gate.trigger('voice')).reason, 'cooldown');
  assert.equal(warms, 1);
  clock = 61000;
  assert.equal((await gate.trigger('typing')).warmed, true);
  assert.equal(warms, 2);
  assert.equal(gate.stats().skipped, 2);
});

test('warm-up do provedor: HEAD na origem, sem chave, sem modelo, com trava', async () => {
  let clock = 0;
  const seen = [];
  const provider = cloud.createCloudProvider({
    apiKey: 'chave-de-teste',
    preset: 'gemini',
    now: () => clock,
    warmupCooldownMs: 300000,
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });
  assert.equal((await provider.warmup('typing')).warmed, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://generativelanguage.googleapis.com/');
  assert.equal(seen[0].init.method, 'HEAD');
  assert.equal(seen[0].init.headers, undefined); // chave não vai no warm-up
  assert.equal(seen[0].init.body, undefined); // modelo não é chamado: cota intacta
  clock = 1000;
  assert.equal((await provider.warmup('typing')).reason, 'cooldown');
  assert.equal(seen.length, 1);
  assert.equal(provider.warmupStats().attempts, 1);
});

test('warm-up sem chave não chama rede; cérebro repassa só quando configurado', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: true, status: 200, json: async () => ({}) }; };
  const semChave = cloud.createCloudProvider({ apiKey: ' ', preset: 'gemini', fetchImpl });
  assert.equal((await semChave.warmup('typing')).reason, 'no-key');
  assert.equal(calls, 0);

  const brain = brainCore.createBrain({
    provider: cloud.createCloudProvider({ apiKey: 'chave-de-teste', preset: 'gemini', fetchImpl }),
    parseCommand,
  });
  assert.equal((await brain.warmup('voice')).warmed, true);
  assert.equal(calls, 1);
});

/* ---------- Pensando + abertura ---------- */

test('sinal de pensando é imediato e claro', () => {
  const signal = activity.thinkingSignal();
  assert.equal(signal.state, 'thinking');
  assert.equal(signal.label, 'Pensando…');
  assert.equal(signal.ariaLive, 'polite');
});

test('log de abertura mostra etapas, onde parou e exporta sem segredo', () => {
  let clock = 10000;
  const boot = activity.createBootLog({ now: () => clock });
  boot.add('Carregando ajustes', 'doing');
  clock += 120;
  boot.add('Carregando ajustes', 'done');
  boot.add('Preparando voz', 'doing');
  clock += 80;
  boot.fail('Preparando voz', new Error('microfone indisponível Bearer abcdefghijklmnop'));
  const snap = boot.snapshot();
  assert.equal(snap.failedStep, 'Preparando voz');
  const text = boot.exportText({ version: '0.8.7', platform: 'Windows' });
  assert.match(text, /log de abertura/);
  assert.match(text, /pronto: Carregando ajustes/);
  assert.match(text, /Parou em: Preparando voz/);
  assert.doesNotMatch(text, /abcdefghijklmnop/);
  assert.match(text, /segredo removido/);
  const html = activity.renderBootHtml(boot);
  assert.match(html, /Abrindo o Hey Jarvis/);
  assert.match(html, /Preparando voz/);
  assert.match(html, /parou com erro/);
});
