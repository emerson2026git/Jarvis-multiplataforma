'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Integ = require('../src/core/integrations');

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    const r = handler(String(url), init || {});
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.data ?? null };
  };
  impl.calls = calls;
  return impl;
}

test('cartões simples: botão Conectar, explicação de senha e avançado recolhido', () => {
  const cards = Integ.connectionCards({});
  const google = cards.find((c) => c.id === 'google');
  const spotify = cards.find((c) => c.id === 'spotify');
  assert.equal(google.primaryAction, 'connect');
  assert.match(google.primaryLabel, /Conectar/);
  assert.match(google.explanation, /página oficial do Google/);
  assert.match(google.explanation, /senha nunca passa pelo Jarvis/);
  assert.match(spotify.explanation, /senha nunca passa pelo Jarvis/);
  // Campo técnico nasce escondido em todos os cartões.
  assert.ok(cards.every((c) => c.advancedCollapsed === true));
  // Nenhum cartão pede senha/usuário dentro do Jarvis.
  assert.ok(cards.every((c) => !/digite sua senha|informe a senha/i.test(c.explanation)));
});

test('um login Google: escopos do ecossistema inteiro + perfil', () => {
  const scopes = Integ.googleScopes({});
  for (const s of ['openid', 'email', 'profile', 'gmail.readonly', 'calendar.events',
    'drive.readonly', 'youtube.readonly', 'contacts.readonly']) {
    assert.ok(scopes.includes(s), `faltou escopo ${s}`);
  }
  const url = Integ.buildGoogleAuthUrl({ clientId: 'cid', redirectUri: 'http://127.0.0.1/cb' });
  assert.ok(url.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'));
  // Serviço desligado sai do pedido, mas o perfil continua.
  const semGmail = Integ.googleScopes({ services: { gmail: false } });
  assert.ok(!semGmail.includes('gmail'));
  assert.ok(semGmail.includes('profile'));
});

test('conectar Google: coleta perfil/calendários e preenche Ajustes sozinho', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.includes('userinfo')) {
      return { status: 200, data: { name: 'Maria Exemplo', given_name: 'Maria', email: 'maria@exemplo.com', picture: 'https://exemplo/foto.jpg' } };
    }
    if (url.includes('people/me')) {
      return { status: 200, data: { addresses: [{ city: 'Cidade Exemplo', formattedValue: 'Cidade Exemplo - SP' }] } };
    }
    if (url.includes('calendarList')) {
      return { status: 200, data: { items: [
        { id: 'trabalho@group.calendar.google.com', summary: 'Trabalho' },
        { id: 'maria@exemplo.com', summary: 'Maria', primary: true },
      ] } };
    }
    return { status: 404, data: {} };
  });
  const settings = { userName: '', weatherCity: 'São Paulo',
    integrations: { google: { accessToken: 'tok-google' } } };
  const r = await Integ.connectGoogle(settings, fetchImpl);
  assert.equal(r.ok, true);
  assert.match(r.reply, /conectado como Maria Exemplo/);
  assert.match(r.reply, /serviço\(s\) pronto\(s\)/);
  assert.equal(r.settings.integrations.google.profile.email, 'maria@exemplo.com');
  assert.equal(r.settings.integrations.google.profile.picture, 'https://exemplo/foto.jpg');
  assert.equal(r.settings.integrations.google.calendarId, 'maria@exemplo.com'); // principal escolhido
  assert.equal(r.settings.weatherCity, 'Cidade Exemplo'); // cidade preenchida sozinha
  assert.equal(settings.integrations.google.profile, undefined); // original intacto
  // Token só em header, nunca na URL.
  assert.ok(fetchImpl.calls.every((c) => !c.url.includes('tok-google')));
  assert.ok(fetchImpl.calls.every((c) => c.init.headers.Authorization === 'Bearer tok-google'));
  // Status mostra "conectado como quem".
  const st = Integ.integrationStatus(r.settings).find((x) => x.id === 'google');
  assert.equal(st.connectedAs, 'Maria Exemplo');
  assert.match(Integ.connectionSummary(r.settings).reply, /Google conectado como Maria/);
});

test('conectar Spotify: coleta nome/plano/aparelhos e sugere a fonte', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.endsWith('/me')) {
      return { status: 200, data: { display_name: 'Maria', email: 'e@exemplo.com', product: 'premium', country: 'BR' } };
    }
    if (url.includes('/me/player/devices')) {
      return { status: 200, data: { devices: [
        { id: 'tv1', name: 'TV da sala', type: 'TV', is_active: false },
        { id: 'cel1', name: 'Celular', type: 'Smartphone', is_active: true },
      ] } };
    }
    return { status: 404, data: {} };
  });
  const settings = { integrations: { spotify: { accessToken: 'tok-spotify' }, music: { preferredSource: 'youtube' } } };
  const r = await Integ.connectSpotify(settings, fetchImpl);
  assert.equal(r.ok, true);
  assert.match(r.reply, /conectado como Maria \(Premium\)/);
  assert.match(r.reply, /TV da sala, Celular/);
  assert.equal(r.settings.integrations.spotify.deviceId, 'cel1'); // aparelho ativo escolhido
  assert.equal(r.settings.integrations.music.preferredSource, 'spotify');
  assert.ok(fetchImpl.calls.every((c) => !c.url.includes('tok-spotify')));
  const card = Integ.connectionCards(r.settings).find((c) => c.id === 'spotify');
  assert.equal(card.primaryAction, 'disconnect');
  assert.equal(card.connectedAs, 'Maria');
});

test('falha parcial na coleta não derruba a conexão', async () => {
  const fetchImpl = fakeFetch((url) => url.includes('userinfo')
    ? { status: 200, data: { name: 'Maria', given_name: 'Maria', email: 'e@exemplo.com' } }
    : { status: 500, data: {} });
  const r = await Integ.connectGoogle(
    { integrations: { google: { accessToken: 'tok' } } }, fetchImpl);
  assert.equal(r.ok, true);
  assert.match(r.reply, /conectado como Maria/);
});

test('desconectar limpa tokens e perfil, sem apagar o cadastro do app', () => {
  const settings = { integrations: {
    google: { clientId: 'cid', redirectUri: 'http://127.0.0.1/cb', accessToken: 'tok',
      calendarId: 'maria@exemplo.com',
      profile: { name: 'Maria', email: 'e@exemplo.com', picture: 'x', city: 'Cidade Exemplo', calendars: [{ id: 'a' }] } },
    spotify: { clientId: 'sp', accessToken: 'tok2', refreshToken: 'ref', deviceId: 'cel1',
      profile: { name: 'Maria', plan: 'premium', devices: [{ id: 'cel1', name: 'Cel' }] } },
    whatsapp: { webhookUrl: 'https://n8n.exemplo/hook', token: 't' },
  } };
  const g = Integ.disconnectIntegration(settings, 'google');
  assert.equal(g.ok, true);
  assert.equal(g.settings.integrations.google.accessToken, '');
  assert.equal(g.settings.integrations.google.profile.name, '');
  assert.deepEqual(g.settings.integrations.google.profile.calendars, []);
  assert.equal(g.settings.integrations.google.calendarId, 'primary');
  assert.equal(g.settings.integrations.google.clientId, 'cid'); // cadastro fica
  assert.equal(g.settings.integrations.spotify.accessToken, 'tok2'); // outro serviço intacto
  const s = Integ.disconnectIntegration(settings, 'spotify');
  assert.equal(s.settings.integrations.spotify.accessToken, '');
  assert.equal(s.settings.integrations.spotify.refreshToken, '');
  assert.equal(s.settings.integrations.spotify.deviceId, '');
  assert.deepEqual(s.settings.integrations.spotify.profile.devices, []);
  const w = Integ.disconnectIntegration(settings, 'whatsapp');
  assert.equal(w.settings.integrations.whatsapp.webhookUrl, '');
  assert.equal(w.settings.integrations.whatsapp.token, '');
  // Original não foi mexido.
  assert.equal(settings.integrations.google.accessToken, 'tok');
});
