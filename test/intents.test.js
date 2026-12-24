'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCommand } = require('../src/core/intents');

test('timer com nome', () => {
  const r = parseCommand('Hey Jarvis, timer de 10 minutos para a pizza');
  assert.equal(r.intent, 'timer.create');
  assert.equal(r.params.durationSeconds, 600);
  assert.equal(r.params.name, 'pizza');
});

test('timer em segundos e horas', () => {
  assert.equal(parseCommand('timer de 30 segundos').params.durationSeconds, 30);
  assert.equal(parseCommand('timer de 1 hora para sair').params.durationSeconds, 3600);
});

test('tarefa / anotar', () => {
  const r = parseCommand('anota que preciso comprar café');
  assert.equal(r.intent, 'task.create');
  assert.equal(r.params.text, 'comprar café');
});

test('lembrete com prazo', () => {
  const r = parseCommand('me lembra de ligar pro cliente em 30 minutos');
  assert.equal(r.intent, 'reminder.create');
  assert.equal(r.params.text, 'ligar pro cliente');
  assert.equal(r.params.delaySeconds, 1800);
});

test('porcentagem', () => {
  const r = parseCommand('quanto é 15% de 230');
  assert.equal(r.intent, 'calc.percent');
  assert.equal(r.params.value, 34.5);
});

test('cálculo simples', () => {
  const r = parseCommand('quanto é 12 + 8 * 2');
  assert.equal(r.intent, 'calc.expression');
  assert.equal(r.params.value, 28);
});

test('música (camada Spotify preparada)', () => {
  const r = parseCommand('toca Henrique e Juliano');
  assert.equal(r.intent, 'music.play');
  assert.equal(r.params.query, 'henrique e juliano');
  assert.equal(r.params.provider, 'spotify');
});

test('clima real (Fase 4): cidade e dia da frase', () => {
  const r = parseCommand('vai chover hoje?');
  assert.equal(r.intent, 'weather');
  assert.equal(r.params.dayOffset, 0);
  const r2 = parseCommand('vai chover amanhã em São Paulo?');
  assert.equal(r2.intent, 'weather');
  assert.equal(r2.params.dayOffset, 1);
  assert.equal(r2.params.city, 'São Paulo');
});

test('diagnóstico do PC', () => {
  assert.equal(parseCommand('como está meu PC?').intent, 'system.diagnosis');
});

test('tema matrix / hud / padrão', () => {
  assert.equal(parseCommand('tema matrix').params.theme, 'matrix');
  assert.equal(parseCommand('tema hud').params.theme, 'hud');
  assert.equal(parseCommand('tema padrão').params.theme, 'padrao');
});

test('hábito água e abrir aba', () => {
  assert.equal(parseCommand('bebi um copo de água').intent, 'habit.water');
  assert.equal(parseCommand('abre tarefas').params.tab, 'Tarefas');
});

test('ajuda', () => {
  assert.equal(parseCommand('ajuda').intent, 'help');
});

test('desconhecido vai para a IA na nuvem (fase futura)', () => {
  const r = parseCommand('escreve um poema sobre o mar');
  assert.equal(r.intent, 'unknown');
  assert.equal(r.needsCloudAi, true);
});

test('vazio', () => {
  assert.equal(parseCommand('Hey Jarvis').intent, 'empty');
});
