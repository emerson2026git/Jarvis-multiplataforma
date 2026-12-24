'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCommand } = require('../src/core/intents');
const P = require('../src/core/productivity');

/* Segunda-feira 21/12/2026, 18h (horário local do processo de teste). */
const NOW = new Date(2026, 11, 21, 18, 0, 0).getTime();

function freshState() {
  return P.ensureState({ tasks: [], habits: undefined, timers: [], reminders: [], notes: [] }, NOW);
}
function run(state, phrase, pending, now) {
  const at = now || NOW;
  return P.applyCommand(state, parseCommand(phrase, { now: at }), { now: at, pending });
}

test('datas faladas: amanhã, sexta, dia 25, horário, daqui a', () => {
  const at = (text, opts) => new Date(P.parseWhen(text, NOW, opts || { defaultHour: 9 }).at);
  assert.equal(at('amanha').getDate(), 22);
  assert.equal(at('amanha de manha').getHours(), 9);
  assert.equal(at('amanha a noite').getHours(), 19);
  assert.equal(at('sexta').getDay(), 5);
  assert.equal(at('sexta').getDate(), 25);
  assert.equal(at('sexta as 15h').getHours(), 15);
  assert.equal(at('dia 25').getDate(), 25);
  assert.equal(at('dia 3 de janeiro').getFullYear(), 2027);
  assert.equal(at('dia 3 de janeiro').getMonth(), 0);
  // 15h já passou hoje (18h): vai para amanhã
  assert.equal(at('as 15h').getDate(), 22);
  assert.equal(at('3 da tarde').getHours(), 15);
  assert.equal(P.parseWhen('daqui a 2 horas', NOW).at, NOW + 2 * 3600 * 1000);
  assert.equal(at('segunda que vem').getDate(), 28);
  assert.equal(P.parseWhen('segunda via do boleto', NOW), null);
  assert.equal(P.parseWhen('comprar cafe', NOW), null);
});

test('tarefa com prazo falado, listar, concluir, adiar', () => {
  const st = freshState();
  let r = run(st, 'anota comprar café amanhã');
  assert.match(r.reply, /comprar café/);
  assert.equal(new Date(st.tasks[0].dueAt).getDate(), 22);

  r = run(st, 'cria tarefa pagar boleto dia 25');
  assert.equal(st.tasks[0].text, 'pagar boleto');
  assert.equal(new Date(st.tasks[0].dueAt).getDate(), 25);

  r = run(st, 'quais são minhas tarefas');
  assert.match(r.reply, /Pendentes \(2\)/);
  assert.match(r.reply, /comprar café/);

  r = run(st, 'adia pagar boleto para sexta');
  assert.equal(new Date(st.tasks.find((t) => t.text === 'pagar boleto').dueAt).getDay(), 5);

  r = run(st, 'conclui comprar café');
  assert.match(r.reply, /concluída/);
  assert.equal(st.tasks.find((t) => t.text === 'comprar café').done, true);

  r = run(st, 'desfaz');
  assert.equal(st.tasks.find((t) => t.text === 'comprar café').done, false);
});

test('tarefa atrasada aparece na lista e no resumo', () => {
  const st = freshState();
  run(st, 'anota pagar conta ontem'.replace('ontem', 'hoje'));
  st.tasks[0].dueAt = NOW - 3600 * 1000;
  const r = run(st, 'tarefas atrasadas');
  assert.match(r.reply, /Atrasadas \(1\)/);
  assert.match(P.daySummary(st, NOW), /atrasada/);
});

test('apagar tarefa pede confirmação; cancela e confirma; desfaz restaura', () => {
  const st = freshState();
  run(st, 'anota comprar café');
  let r = run(st, 'apaga a tarefa comprar café');
  assert.match(r.reply, /confirma/);
  assert.equal(st.tasks.length, 1);
  r = run(st, 'cancela', r.pending);
  assert.equal(st.tasks.length, 1);

  r = run(st, 'apaga a tarefa comprar café');
  r = run(st, 'confirma', r.pending);
  assert.equal(st.tasks.length, 0);
  r = run(st, 'desfaz');
  assert.equal(st.tasks.length, 1);
  assert.equal(st.tasks[0].text, 'comprar café');
});

test('hábitos: criar, marcar, água integrada e sequência (streak)', () => {
  const st = freshState();
  let r = run(st, 'cria um hábito de meditar');
  assert.match(r.reply, /Meditar/);
  r = run(st, 'marca meditar feito');
  assert.match(r.reply, /1\/1/);

  r = run(st, 'bebi um copo de água');
  assert.match(r.reply, /1 de 8/);
  r = run(st, 'marca leitura feita');
  assert.match(r.reply, /Ler: 1\/1/);

  // streak: meta batida ontem e anteontem + hoje = 3
  const ler = st.habits.find((h) => h.id === 'reading');
  ler.history[P.dayKey(NOW - 86400000)] = 1;
  ler.history[P.dayKey(NOW - 2 * 86400000)] = 1;
  assert.equal(P.habitStreak(ler, NOW), 3);
  // sem hoje, streak conta até ontem
  delete ler.history[P.dayKey(NOW)];
  assert.equal(P.habitStreak(ler, NOW), 2);

  r = run(st, 'como estão meus hábitos');
  assert.match(r.reply, /Água/);
  assert.match(r.reply, /Meditar/);
});

test('múltiplos timers nomeados: pausar, continuar, cancelar, listar', () => {
  const st = freshState();
  run(st, 'timer de dez minutos para a pizza');
  const r2 = run(st, 'timer de cinco minutos para o chá');
  assert.match(r2.reply, /2 timers ativos/);
  assert.equal(st.timers.length, 2);

  let r = run(st, 'quais timers estão ativos');
  assert.match(r.reply, /pizza/);
  assert.match(r.reply, /cha/);

  r = run(st, 'pausa o timer da pizza');
  assert.match(r.reply, /pausado/);
  const pizza = st.timers.find((t) => t.name === 'pizza');
  assert.equal(pizza.paused, true);
  // pausado não dispara no tick
  assert.equal(P.tick(st, NOW + 11 * 60000).filter((a) => a.id === pizza.id).length, 0);

  r = run(st, 'continua o timer da pizza', null, NOW + 60000);
  assert.match(r.reply, /continuando/);
  assert.equal(st.timers.find((t) => t.name === 'pizza').paused, false);

  run(st, 'timer de cinco minutos para o chá');
  r = run(st, 'cancela o timer do chá');
  assert.equal(st.timers.length, 1);
  r = run(st, 'desfaz');
  assert.equal(st.timers.length, 2);
});

test('lembrete em horário falado dispara no tick e soneca adia 5 min', () => {
  const st = freshState();
  let r = run(st, 'me lembra às 15h de ligar pro cliente');
  assert.equal(st.reminders.length, 1);
  assert.equal(new Date(st.reminders[0].at).getHours(), 15);
  assert.equal(new Date(st.reminders[0].at).getDate(), 22); // 15h já passou hoje

  r = run(st, 'me lembra amanhã de manhã de pagar a conta');
  assert.equal(new Date(st.reminders[1].at).getHours(), 9);

  r = run(st, 'me lembra de sair em dez minutos');
  const fireAt = NOW + 10 * 60000;
  const alerts = P.tick(st, fireAt);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /sair/);
  assert.match(alerts[0].text, /soneca/);

  r = run(st, 'soneca', null, fireAt);
  assert.match(r.reply, /Soneca de 5 minutos/);
  const rem = st.reminders.find((x) => x.text === 'sair');
  assert.equal(rem.done, false);
  assert.equal(rem.at, fireAt + 5 * 60000);
});

test('notas rápidas: guardar, buscar, listar, apagar com confirmação', () => {
  const st = freshState();
  let r = run(st, 'nota rápida: ideia de vídeo sobre o corte americano');
  assert.match(r.reply, /Nota guardada/);
  run(st, 'nota rápida: comprar ração do cachorro');
  r = run(st, 'busca nas notas por vídeo');
  assert.match(r.reply, /corte americano/);
  r = run(st, 'minhas notas');
  assert.match(r.reply, /ração/);
  r = run(st, 'apaga a nota sobre ração');
  assert.match(r.reply, /confirma/);
  r = run(st, 'confirma', r.pending);
  assert.equal(st.notes.length, 1);
  r = run(st, 'desfaz');
  assert.equal(st.notes.length, 2);
});

test('resumo do dia é local e junta tarefas, hábitos e timers', () => {
  const st = freshState();
  run(st, 'anota comprar café amanhã');
  run(st, 'bebi um copo de água');
  run(st, 'timer de dez minutos para a pizza');
  run(st, 'me lembra de ligar em trinta minutos');
  const r = run(st, 'como está meu dia?');
  assert.match(r.reply, /1 tarefa\(s\) pendente/);
  assert.match(r.reply, /água 1\/8/);
  assert.match(r.reply, /pizza/);
  assert.match(r.reply, /Próximo lembrete: ligar/);
});

test('migração do estado antigo (hábitos-contador) sem perder dados', () => {
  const st = P.ensureState({
    tasks: [{ id: 'a', text: 'Enviar proposta', done: false, time: '15:00' }],
    habits: { water: 3, waterGoal: 8, reading: 1, readingGoal: 1, exercise: 0, exerciseGoal: 1 },
    timers: [{ name: 'pizza', endsAt: NOW + 60000 }],
    reminders: [{ text: 'ligar', at: NOW + 60000, fired: true }],
  }, NOW);
  assert.equal(P.habitToday(st.habits.find((h) => h.id === 'water'), NOW), 3);
  assert.equal(st.tasks[0].dueAt, null);
  assert.equal(st.reminders[0].done, true);
  assert.deepEqual(st.notes, []);
  assert.deepEqual(st.undoStack, []);
});

test('frases reais de voz da Fase 2 caem nas intenções certas', () => {
  const cases = {
    'Hey Jarvis, anota aí pagar o boleto amanhã.': 'task.create',
    'quais são minhas tarefas?': 'task.list',
    'conclui comprar café.': 'task.complete',
    'adia pagar boleto para sexta': 'task.postpone',
    'apaga a tarefa comprar café': 'task.delete',
    'cria um hábito de meditar': 'habit.create',
    'marca leitura feita': 'habit.mark',
    'fiz exercício': 'habit.mark',
    'como estão meus hábitos?': 'habit.list',
    'pausa o timer da pizza': 'timer.pause',
    'continua o timer da pizza': 'timer.resume',
    'cancela o timer da pizza': 'timer.cancel',
    'me lembra às quinze horas de ligar pro cliente': 'reminder.create',
    'soneca': 'reminder.snooze',
    'nota rápida: ideia nova': 'note.create',
    'busca nas notas por ideia': 'note.search',
    'como está meu dia?': 'day.summary',
    'desfaz': 'undo',
    'confirma': 'confirm',
    'cancela': 'cancel',
  };
  for (const [phrase, intent] of Object.entries(cases)) {
    assert.equal(parseCommand(phrase, { now: NOW }).intent, intent, phrase);
  }
});
