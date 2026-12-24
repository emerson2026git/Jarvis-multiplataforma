'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Integ = require('../src/core/integrations');

test('assistente guiado: passos curtos, link oficial e valores prontos p/ copiar', () => {
  for (const id of ['google', 'spotify']) {
    const guide = Integ.setupGuide({}, id);
    assert.equal(guide.needed, true);
    assert.ok(guide.steps.length >= 3 && guide.steps.length <= 4, `${id}: 3-4 passos`);
    assert.equal(guide.appName, 'Hey Jarvis');
    assert.equal(guide.redirectUri, 'http://127.0.0.1:8888/callback');
    assert.deepEqual(guide.copyValues.map((v) => v.value),
      ['Hey Jarvis', 'http://127.0.0.1:8888/callback']);
    // Texto honesto: uma vez só, exigência do serviço, some na Fase 7.
    assert.match(guide.honestNote, /uma vez só/);
    assert.match(guide.honestNote, /versão empacotada \(Fase 7\)/);
    assert.match(guide.honestNote, /só o botão Conectar/);
    assert.match(guide.honestNote, /senha.*só na página oficial/);
  }
  assert.match(Integ.setupGuide({}, 'google').registerUrl,
    /^https:\/\/console\.cloud\.google\.com\/apis\/credentials$/);
  assert.match(Integ.setupGuide({}, 'spotify').registerUrl,
    /^https:\/\/developer\.spotify\.com\/dashboard$/);
  // Serviço sem cadastro de app não ganha assistente.
  assert.equal(Integ.setupGuide({}, 'whatsapp'), null);
  assert.equal(Integ.setupGuide({}, 'webhook'), null);
});

test('redirect padrão pré-preenchido e consistente (o mesmo lá e aqui)', () => {
  const cfg = Integ.ensureIntegrations({});
  assert.equal(cfg.google.redirectUri, Integ.DEFAULT_REDIRECT_URI);
  assert.equal(cfg.spotify.redirectUri, Integ.DEFAULT_REDIRECT_URI);
  // Estado antigo com redirect vazio ganha o padrão; o customizado fica.
  const old = Integ.ensureIntegrations({ google: { redirectUri: '' }, spotify: { redirectUri: 'http://127.0.0.1:9999/cb' } });
  assert.equal(old.google.redirectUri, Integ.DEFAULT_REDIRECT_URI);
  assert.equal(old.spotify.redirectUri, 'http://127.0.0.1:9999/cb');
  // Cartão avisa que falta o cadastro, sem prometer só-login nesta versão.
  const cards = Integ.connectionCards({});
  for (const id of ['google', 'spotify']) {
    const card = cards.find((c) => c.id === id);
    assert.equal(card.needsSetup, true);
    assert.match(card.explanation, /cadastro único/);
    assert.match(card.detail, /cadastro único \(uma vez só\)/);
  }
  assert.match(Integ.connectionSummary({}).reply, /cadastro único/);
});

test('validação do Client ID: vazio, formato errado e válido', () => {
  assert.match(Integ.validateClientId('google', '').error, /campo está vazio/);
  assert.match(Integ.validateClientId('spotify', '   ').error, /campo está vazio/);
  assert.match(Integ.validateClientId('google', 'qualquer-coisa').error,
    /\.apps\.googleusercontent\.com/);
  assert.match(Integ.validateClientId('spotify', 'curto').error, /32 letras\/números/);
  assert.match(Integ.validateClientId('spotify', 'a'.repeat(31) + ' ').error,
    /32 letras\/números/); // espaço no fim é aparado; 31 chars não passa
  assert.match(Integ.validateClientId('google', 'https://exemplo.com/x').error,
    /endereço ou texto com espaços/);
  assert.equal(Integ.validateClientId('google',
    '123456-abcDEF.apps.googleusercontent.com').ok, true);
  assert.equal(Integ.validateClientId('spotify', '0123456789abcdef'.repeat(2)).ok, true);
});

test('salvar Client ID fixa o redirect padrão e não mexe no original', () => {
  const settings = { integrations: { spotify: { redirectUri: 'http://outro/cb' } } };
  const bad = Integ.applyClientIdSetup(settings, 'spotify', 'errado');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /32 letras\/números/);
  const good = Integ.applyClientIdSetup(settings, 'spotify', '0123456789abcdef'.repeat(2));
  assert.equal(good.ok, true);
  assert.equal(good.settings.integrations.spotify.clientId, '0123456789abcdef'.repeat(2));
  // O redirect salvo é exatamente o que o assistente mandou cadastrar lá.
  assert.equal(good.settings.integrations.spotify.redirectUri,
    Integ.setupGuide({}, 'spotify').redirectUri);
  assert.match(good.reply, /Agora toca em Conectar/);
  assert.equal(settings.integrations.spotify.clientId, undefined); // original intacto
  // Depois de salvo, o assistente some (needed=false) e o fluxo é o Conectar.
  assert.equal(Integ.setupGuide(good.settings, 'spotify').needed, false);
  const card = Integ.connectionCards(good.settings).find((c) => c.id === 'spotify');
  assert.equal(card.needsSetup, false);
  assert.match(card.detail, /quase lá: toca em Conectar/);
});
