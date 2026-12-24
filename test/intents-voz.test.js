'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCommand, spokenNumbersToDigits } = require('../src/core/intents');

/* Frases como a transcrição de voz realmente entrega: pontuação, maiúsculas,
 * chamado embutido, número por extenso e variações naturais. */

test('ajuda com pontuação e variações', () => {
  for (const f of ['Ajuda.', 'ajuda!', 'Me ajuda', 'me ajuda aí', 'o que você sabe fazer?',
    'Quais comandos você tem?', 'quais são os comandos', 'lista de comandos',
    'o que eu posso te pedir?', 'Hey Jarvis, ajuda.', 'ei jarvis o que você sabe fazer']) {
    assert.equal(parseCommand(f).intent, 'help', f);
  }
  const reply = parseCommand('ajuda').reply;
  assert.match(reply, /timer de dez minutos/);
  assert.match(reply, /anota aí/);
});

test('timer com número por extenso e variações', () => {
  assert.equal(parseCommand('Hey Jarvis, timer de dez minutos para a pizza.').params.durationSeconds, 600);
  assert.equal(parseCommand('Hey Jarvis, timer de dez minutos para a pizza.').params.name, 'pizza');
  assert.equal(parseCommand('coloca um timer de dez minutos').params.durationSeconds, 600);
  assert.equal(parseCommand('põe um timer de 5 minutos').params.durationSeconds, 300);
  assert.equal(parseCommand('cria um timer de quinze minutos').params.durationSeconds, 900);
  assert.equal(parseCommand('timer de meia hora').params.durationSeconds, 1800);
  assert.equal(parseCommand('timer de uma hora').params.durationSeconds, 3600);
  assert.equal(parseCommand('timer de uma hora e meia').params.durationSeconds, 5400);
  assert.equal(parseCommand('timer de vinte e cinco minutos').params.durationSeconds, 1500);
  assert.equal(parseCommand('despertador em 10 minutos').params.durationSeconds, 600);
  assert.equal(parseCommand('timer de 10').params.durationSeconds, 600);
});

test('chamado embutido é removido', () => {
  assert.equal(parseCommand('Jarvis, timer de 10 minutos').params.durationSeconds, 600);
  assert.equal(parseCommand('timer de dez minutos, hey jarvis').params.durationSeconds, 600);
  assert.equal(parseCommand('ei jarvis, anota aí comprar café').params.text, 'comprar café');
});

test('lembrete com variações e prazo por extenso', () => {
  const r = parseCommand('me lembra de ligar pro cliente em dez minutos.');
  assert.equal(r.intent, 'reminder.create');
  assert.equal(r.params.text, 'ligar pro cliente');
  assert.equal(r.params.delaySeconds, 600);
  assert.equal(parseCommand('cria um lembrete para comprar pão').params.text, 'comprar pao');
  assert.equal(parseCommand('lembra de pagar a conta').params.text, 'pagar a conta');
  const r2 = parseCommand('daqui a vinte minutos me lembra de sair');
  assert.equal(r2.params.text, 'sair');
  assert.equal(r2.params.delaySeconds, 1200);
});

test('anotação com variações', () => {
  assert.equal(parseCommand('anota aí comprar café').params.text, 'comprar café');
  assert.equal(parseCommand('anota aí: comprar café.').params.text, 'comprar café');
  assert.equal(parseCommand('adiciona comprar leite na lista').params.text, 'comprar leite');
  assert.equal(parseCommand('cria uma tarefa comprar pão').params.text, 'comprar pão');
});

test('conta e porcentagem faladas', () => {
  assert.equal(parseCommand('quanto é quinze por cento de duzentos e trinta').params.value, 34.5);
  assert.equal(parseCommand('quanto é 15 por cento de 230').params.value, 34.5);
  assert.equal(parseCommand('quanto é 15% de 230').params.value, 34.5);
  assert.equal(parseCommand('quanto é doze mais oito').params.value, 20);
  assert.equal(parseCommand('quanto é 12 mais 8?').params.value, 20);
  assert.equal(parseCommand('calcula 12 vezes 3').params.value, 36);
  assert.equal(parseCommand('quanto é cem dividido por quatro').params.value, 25);
});

test('tema com variações não cai em música', () => {
  assert.equal(parseCommand('muda o tema para matrix').params.theme, 'matrix');
  assert.equal(parseCommand('coloca o tema padrão').intent, 'theme.set');
  assert.equal(parseCommand('coloca o tema padrão').params.theme, 'padrao');
  assert.equal(parseCommand('modo hud').params.theme, 'hud');
});

test('música e abas com pontuação', () => {
  assert.equal(parseCommand('toca Henrique e Juliano.').intent, 'music.play');
  assert.equal(parseCommand('abre os ajustes').params.tab, 'Ajustes');
  assert.equal(parseCommand('mostra as tarefas').params.tab, 'Tarefas');
});

test('não-entendido sugere a ajuda', () => {
  const r = parseCommand('escreve um poema sobre o mar');
  assert.equal(r.intent, 'unknown');
  assert.match(r.reply, /ajuda/);
});

test('números por extenso', () => {
  assert.equal(spokenNumbersToDigits('duzentos e trinta'), '230');
  assert.equal(spokenNumbersToDigits('vinte e cinco minutos'), '25 minutos');
  assert.equal(spokenNumbersToDigits('dois mil e trezentos'), '2300');
  assert.equal(spokenNumbersToDigits('quinze por cento'), '15 porcento');
  assert.equal(spokenNumbersToDigits('meia hora'), '0,5 hora');
});
