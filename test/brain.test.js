'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCommand } = require('../src/core/intents');
const brainCore = require('../src/core/brain');
const cloud = require('../src/core/cloud-provider');

/* Provedor falso (mock): registra chamadas, responde sem rede. */
function fakeProvider(behavior) {
  const calls = [];
  return {
    calls,
    configured: () => true,
    complete: async (request) => {
      calls.push(request);
      if (behavior) return behavior(request, calls.length);
      return { text: 'Resposta da nuvem.', usage: { total_tokens: 42 } };
    },
  };
}

function makeBrain(provider, extra) {
  return brainCore.createBrain({ provider, parseCommand, ...(extra || {}) });
}

/* ---------- Roteamento local vs nuvem ---------- */

test('comando local conhecido executa local, sem gastar nuvem', async () => {
  const provider = fakeProvider();
  const brain = makeBrain(provider);
  const r = await brain.ask('timer de dez minutos para a pizza');
  assert.equal(r.route, 'local');
  assert.equal(r.intent, 'timer.create');
  assert.match(r.reply, /Timer de 10 minutos/);
  assert.equal(provider.calls.length, 0);
});

test('ajuda e conta falada continuam locais mesmo com nuvem ligada', async () => {
  const provider = fakeProvider();
  const brain = makeBrain(provider);
  assert.equal((await brain.ask('ajuda')).route, 'local');
  const calc = await brain.ask('quanto é quinze por cento de duzentos e trinta');
  assert.equal(calc.route, 'local');
  assert.match(calc.reply, /34,5/);
  assert.equal(provider.calls.length, 0);
});

test('pergunta livre vai para a nuvem e volta a resposta', async () => {
  const provider = fakeProvider(() => ({ text: 'A capital da França é Paris.' }));
  const brain = makeBrain(provider);
  const r = await brain.ask('qual é a capital da França?');
  assert.equal(r.route, 'cloud');
  assert.equal(r.reply, 'A capital da França é Paris.');
  assert.equal(provider.calls.length, 1);
  const messages = provider.calls[0].messages;
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /português brasileiro/);
  assert.deepEqual(messages[messages.length - 1], { role: 'user', content: 'qual é a capital da França?' });
});

test('sem chave: pergunta livre explica e comando local segue funcionando', async () => {
  const brain = makeBrain(null);
  const livre = await brain.ask('me conta uma história');
  assert.equal(livre.route, 'no-key');
  assert.match(livre.reply, /chave de API/);
  assert.match(livre.reply, /comandos locais continuam/);
  const local = await brain.ask('anota aí comprar café');
  assert.equal(local.route, 'local');
  assert.match(local.reply, /Anotado/);
});

test('provedor sem chave configurada também cai em no-key', async () => {
  const provider = cloud.createCloudProvider({ apiKey: '   ' });
  assert.equal(provider.configured(), false);
  const brain = makeBrain(provider);
  assert.equal((await brain.ask('quem foi Tiradentes?')).route, 'no-key');
});

/* ---------- Histórico e memória ---------- */

test('histórico curto acompanha a conversa e é limitado', async () => {
  const provider = fakeProvider((req, n) => ({ text: `resposta ${n}` }));
  const brain = makeBrain(provider, { historyLimit: 4 });
  await brain.ask('primeira pergunta livre');
  await brain.ask('segunda pergunta livre');
  await brain.ask('terceira pergunta livre');
  // Na 3ª chamada, o histórico enviado tem no máximo 4 mensagens.
  const messages = provider.calls[2].messages;
  const historySent = messages.slice(1, -1);
  assert.equal(historySent.length, 4);
  assert.equal(historySent[0].content, 'primeira pergunta livre');
  assert.equal(historySent[2].content, 'segunda pergunta livre');
  assert.equal(brain.getHistory().length, 4);
});

test('memória do usuário é injetada na personalidade', async () => {
  const provider = fakeProvider();
  const brain = makeBrain(provider, {
    userName: '',
    memory: { fatos: ['Gosta de sertanejo raiz', 'Trabalha com vendas'] },
  });
  await brain.ask('me indica uma música boa');
  const system = provider.calls[0].messages[0].content;
  assert.match(system, /assistente pessoal de voz do usuário/);
  assert.match(system, /Gosta de sertanejo raiz/);
  assert.match(system, /Trabalha com vendas/);
});

test('comando local não entra no histórico da nuvem', async () => {
  const provider = fakeProvider();
  const brain = makeBrain(provider);
  await brain.ask('timer de cinco minutos');
  await brain.ask('pergunta livre qualquer');
  const contents = provider.calls[0].messages.map((m) => m.content).join(' | ');
  assert.doesNotMatch(contents, /timer de cinco/);
});

/* ---------- Erros da nuvem ---------- */

test('chave inválida (401) vira mensagem clara, sem quebrar', async () => {
  const provider = fakeProvider(() => { throw Object.assign(new Error('bad key'), { status: 401 }); });
  const brain = makeBrain(provider);
  const r = await brain.ask('pergunta livre');
  assert.equal(r.route, 'error');
  assert.match(r.reply, /recusou a chave/);
  assert.match(r.reply, /comandos locais seguem funcionando/);
});

test('sem internet vira mensagem clara', async () => {
  const provider = fakeProvider(() => { throw Object.assign(new Error('offline'), { code: 'network' }); });
  const brain = makeBrain(provider);
  const r = await brain.ask('pergunta livre');
  assert.equal(r.route, 'error');
  assert.match(r.reply, /Sem conexão com a nuvem/);
});

test('limite/saldo (429) e modelo inexistente (404) têm mensagens próprias', async () => {
  const b429 = makeBrain(fakeProvider(() => { throw Object.assign(new Error('x'), { status: 429 }); }));
  assert.match((await b429.ask('pergunta livre')).reply, /limite ou saldo/);
  const b404 = makeBrain(fakeProvider(() => { throw Object.assign(new Error('x'), { status: 404 }); }));
  assert.match((await b404.ask('pergunta livre')).reply, /modelo escolhido não foi encontrado/);
});

test('resposta vazia da nuvem não vira silêncio', async () => {
  const brain = makeBrain(fakeProvider(() => ({ text: '   ' })));
  const r = await brain.ask('pergunta livre');
  assert.equal(r.route, 'error');
  assert.ok(r.reply.length > 10);
});

/* ---------- Adaptador chat completions (fetch falso) ---------- */

test('adaptador monta a chamada certa e lê a resposta', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: 'modelo-x',
        choices: [{ message: { content: 'Olá, Maria.' } }],
        usage: { total_tokens: 10 },
      }),
    };
  };
  const provider = cloud.createCloudProvider({
    apiKey: 'chave-de-teste', baseUrl: 'https://exemplo.test/v1/', model: 'modelo-x', fetchImpl,
  });
  assert.equal(provider.configured(), true);
  const r = await provider.complete({ messages: [{ role: 'user', content: 'oi' }] });
  assert.equal(r.text, 'Olá, Maria.');
  assert.equal(seen[0].url, 'https://exemplo.test/v1/chat/completions');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer chave-de-teste');
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.model, 'modelo-x');
  assert.deepEqual(body.messages, [{ role: 'user', content: 'oi' }]);
});

test('adaptador lê chave/modelo atuais via função (colar nos Ajustes)', async () => {
  const settings = { key: '', model: 'gpt-6-luna' };
  const fetchImpl = async (url, init) => ({
    ok: true, status: 200,
    json: async () => ({ choices: [{ message: { content: JSON.parse(init.body).model } }] }),
  });
  const provider = cloud.createCloudProvider({
    apiKey: () => settings.key, model: () => settings.model, fetchImpl,
  });
  assert.equal(provider.configured(), false);
  settings.key = 'chave-colada';
  settings.model = 'gpt-6.1-terra';
  assert.equal(provider.configured(), true);
  assert.equal((await provider.complete({ messages: [] })).text, 'gpt-6.1-terra');
});

test('adaptador traduz HTTP de erro e falha de rede', async () => {
  const http401 = cloud.createCloudProvider({
    apiKey: 'x',
    fetchImpl: async () => ({
      ok: false, status: 401,
      json: async () => ({ error: { message: 'Incorrect API key' } }),
    }),
  });
  await assert.rejects(http401.complete({ messages: [] }), (e) => e.status === 401);

  const offline = cloud.createCloudProvider({
    apiKey: 'x',
    fetchImpl: async () => { throw new TypeError('fetch failed'); },
  });
  await assert.rejects(offline.complete({ messages: [] }), (e) => e.code === 'network');
});

test('cérebro + adaptador com fetch falso: pergunta livre de ponta a ponta', async () => {
  const provider = cloud.createCloudProvider({
    apiKey: 'chave-de-teste',
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({ choices: [{ message: { content: 'Resposta de ponta a ponta.' } }] }),
    }),
  });
  const brain = makeBrain(provider);
  const r = await brain.ask('o que é fotossíntese?');
  assert.equal(r.route, 'cloud');
  assert.equal(r.reply, 'Resposta de ponta a ponta.');
});
