'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Integ = require('../src/core/integrations');
const Media = require('../src/core/media');
const { parseCommand } = require('../src/core/intents');

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    const r = handler(String(url), init || {});
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => r.data ?? null,
      text: async () => JSON.stringify(r.data ?? ''),
    };
  };
  impl.calls = calls;
  return impl;
}

const settingsWith = (integrations) => ({ integrations });

test('status: nada conectado é dito com clareza, sem prometer envio', () => {
  const status = Integ.integrationStatus({});
  assert.equal(status.length, 7); // + WhatsApp Business, YouTube, MySpoti
  assert.ok(status.every((s) => !s.connected));
  assert.match(Integ.statusReply({}), /não conectado/);
});

test('URL de integração: segredo na query é recusado; localhost http ok', () => {
  assert.equal(Integ.validateIntegrationUrl('https://n8n.exemplo/webhook/x?token=abc').ok, false);
  assert.equal(Integ.validateIntegrationUrl('https://n8n.exemplo/webhook/x?api_key=abc').ok, false);
  assert.equal(Integ.validateIntegrationUrl('http://exemplo.com/webhook').ok, false);
  assert.equal(Integ.validateIntegrationUrl('http://localhost:5678/webhook/briefing').ok, true);
  assert.equal(Integ.validateIntegrationUrl('https://n8n.exemplo/webhook/briefing').ok, true);
  assert.equal(Integ.safeUrlForLog('https://n8n.exemplo/webhook/x?token=abc'), 'https://n8n.exemplo/webhook/x');
});

test('webhook: token vai em header, nunca na URL nem no corpo', async () => {
  const fetchImpl = fakeFetch(() => ({ status: 200, data: { message: 'feito' } }));
  const r = await Integ.triggerWebhookFlow(
    { name: 'briefing', url: 'https://n8n.exemplo/webhook/briefing', token: 'segredo-123' },
    { event: 'voice-trigger' }, fetchImpl);
  assert.equal(r.ok, true);
  assert.equal(r.reply, 'feito');
  const call = fetchImpl.calls[0];
  assert.ok(!call.url.includes('segredo-123'));
  assert.equal(call.init.headers.Authorization, 'Bearer segredo-123');
  assert.equal(call.init.headers['x-jarvis-token'], 'segredo-123');
  assert.ok(!call.init.body.includes('segredo-123'));
  assert.equal(JSON.parse(call.init.body).flow, 'briefing');
});

test('fluxos do painel: texto "nome | url | token" ida e volta', () => {
  const flows = Integ.parseWebhookFlowsText('briefing | https://n8n.exemplo/webhook/b | tok\nlembrete | https://n8n.exemplo/webhook/l');
  assert.equal(flows.length, 2);
  assert.equal(Integ.findFlow(flows, 'Briefing').url, 'https://n8n.exemplo/webhook/b');
  assert.match(Integ.webhookFlowsToText(flows), /briefing \| https:/);
});

test('WhatsApp sem webhook: não envia nada e explica', async () => {
  const fetchImpl = fakeFetch(() => ({ status: 200, data: {} }));
  const r = await Integ.sendWhatsApp(Integ.defaultIntegrations(), '11987654321', 'chego já', fetchImpl);
  assert.equal(r.ok, false);
  assert.equal(r.needsConnection, true);
  assert.equal(fetchImpl.calls.length, 0);
  assert.match(r.reply, /Não enviei nada/);
  assert.match(r.link, /^https:\/\/wa\.me\/11987654321\?text=/);
});

test('hub: WhatsApp pede confirmação antes e só envia no "confirma"', async () => {
  const fetchImpl = fakeFetch(() => ({ status: 200, data: {} }));
  const settings = settingsWith({
    whatsapp: { webhookUrl: 'https://n8n.exemplo/webhook/whatsapp', token: 'tok' },
  });
  const hub = Integ.createIntegrationHub({ getSettings: () => settings, fetchImpl });
  const parsed = parseCommand('manda no WhatsApp para o João dizendo que chego às quinze');
  const first = await hub.handle(parsed);
  assert.equal(first.handled, true);
  assert.match(first.reply, /confirma/);
  assert.equal(fetchImpl.calls.length, 0); // nada enviado ainda
  const done = await hub.confirm(first.pending);
  assert.equal(done.ok, true);
  assert.equal(fetchImpl.calls.length, 1);
  const body = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(body.channel, 'whatsapp');
  assert.equal(body.to, 'João');
  assert.match(body.message, /chego/);
  assert.ok(!fetchImpl.calls[0].url.includes('tok'));
});

test('hub: fluxo desconhecido lista os cadastrados e não dispara', async () => {
  const fetchImpl = fakeFetch(() => ({ status: 200, data: {} }));
  const settings = settingsWith({
    webhookFlows: [{ name: 'briefing', url: 'https://n8n.exemplo/webhook/b', token: '' }],
  });
  const hub = Integ.createIntegrationHub({ getSettings: () => settings, fetchImpl });
  const r = await hub.handle(parseCommand('dispara o fluxo inexistente'));
  assert.match(r.reply, /briefing/);
  assert.equal(r.pending, null);
  assert.equal(fetchImpl.calls.length, 0);
});

test('Spotify OAuth: URL de autorização com PKCE e troca de código sem secret', async () => {
  const cfg = { clientId: 'meu-client', redirectUri: 'http://127.0.0.1:8888/callback' };
  const pkce = await Integ.createPkcePair();
  assert.ok(pkce.codeVerifier.length >= 40);
  const url = Integ.buildSpotifyAuthUrl(cfg, pkce);
  assert.match(url, /^https:\/\/accounts\.spotify\.com\/authorize\?/);
  assert.match(url, /code_challenge_method=S256/);
  assert.ok(url.includes(encodeURIComponent(pkce.codeChallenge)));
  assert.ok(!url.includes(pkce.codeVerifier));

  const fetchImpl = fakeFetch(() => ({ status: 200, data: { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600 } }));
  const r = await Integ.exchangeSpotifyCode(cfg, 'codigo-abc', pkce.codeVerifier, fetchImpl);
  assert.equal(r.ok, true);
  assert.equal(r.accessToken, 'at-1');
  const body = fetchImpl.calls[0].init.body;
  assert.match(body, /grant_type=authorization_code/);
  assert.match(body, /code_verifier=/);
  assert.ok(!body.includes('client_secret'));
});

test('Spotify play: busca e toca com token em header; 404 vira explicação', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.includes('/search')) {
      return { status: 200, data: { tracks: { items: [{ uri: 'spotify:track:1', name: 'Evidências', artists: [{ name: 'Chitãozinho & Xororó' }] }] }, playlists: { items: [] } } };
    }
    return { status: 204, data: null };
  });
  const provider = Integ.createSpotifyProvider({ getAccessToken: () => 'token-secreto', fetchImpl });
  assert.equal(provider.configured, true);
  const playing = await provider.play('sertanejo raiz');
  assert.equal(playing.title, 'Evidências');
  assert.equal(fetchImpl.calls[1].init.method, 'PUT');
  assert.match(fetchImpl.calls[1].url, /\/me\/player\/play$/);
  assert.equal(fetchImpl.calls[1].init.headers.Authorization, 'Bearer token-secreto');
  assert.ok(fetchImpl.calls.every((c) => !c.url.includes('token-secreto')));

  const noDevice = Integ.createSpotifyProvider({
    getAccessToken: () => 'x',
    fetchImpl: fakeFetch((url) => url.includes('/search')
      ? { status: 200, data: { tracks: { items: [{ uri: 'spotify:track:1', name: 'X', artists: [] }] } } }
      : { status: 404, data: { error: { message: 'No active device found' } } }),
  });
  const ctl = Media.createMusicController({
    state: { title: '', artist: '', playing: false, query: '' },
    provider: noDevice,
    describeProviderError: Integ.spotifyErrorReply,
  });
  const r = await ctl.play('sertanejo');
  assert.equal(r.ok, false);
  assert.match(r.reply, /aparelho ativo/);
});

test('Google Agenda/Drive: sem token não busca; com token, header e resumo', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.includes('/calendar/')) {
      return { status: 200, data: { items: [{ summary: 'Reunião', start: { dateTime: new Date(Date.now() + 3600e3).toISOString() } }] } };
    }
    return { status: 200, data: { files: [{ id: '1', name: 'Contrato 2026.pdf' }] } };
  });
  const sem = await Integ.listCalendarEvents({ accessToken: '' }, { fetchImpl });
  assert.equal(sem.needsConnection, true);
  assert.equal(fetchImpl.calls.length, 0);

  const agenda = await Integ.listCalendarEvents({ accessToken: 'gtok', calendarId: 'primary' }, { fetchImpl });
  assert.equal(agenda.ok, true);
  assert.match(agenda.reply, /Reunião/);
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, 'Bearer gtok');
  assert.ok(!fetchImpl.calls[0].url.includes('gtok'));

  const drive = await Integ.searchDriveFiles({ accessToken: 'gtok' }, 'contrato', { fetchImpl });
  assert.match(drive.reply, /Contrato 2026\.pdf/);
});

test('hub: criar evento pede confirmação; agenda livre responde direto', async () => {
  const fetchImpl = fakeFetch((url, init) => init.method === 'POST'
    ? { status: 200, data: { id: 'ev1' } }
    : { status: 200, data: { items: [] } });
  const settings = settingsWith({ google: { accessToken: 'gtok', calendarId: 'primary' } });
  const hub = Integ.createIntegrationHub({ getSettings: () => settings, fetchImpl });

  const list = await hub.handle(parseCommand('o que tenho na agenda?'));
  assert.match(list.reply, /livre/);

  const parsed = parseCommand('marca reunião amanhã às quinze na agenda',
    { now: new Date('2026-12-21T10:00:00').getTime() });
  assert.equal(parsed.intent, 'calendar.create');
  assert.equal(parsed.params.title, 'Reunião');
  const first = await hub.handle(parsed);
  assert.match(first.reply, /confirma/);
  assert.equal(fetchImpl.calls.filter((c) => c.init.method === 'POST').length, 0);
  const done = await hub.confirm(first.pending);
  assert.equal(done.ok, true);
  assert.match(done.reply, /Evento criado/);
});

test('intenções da Fase 5 em português falado', () => {
  assert.equal(parseCommand('quais integrações estão conectadas?').intent, 'integration.status');
  assert.equal(parseCommand('spotify está conectado?').intent, 'spotify.status');
  assert.equal(parseCommand('dispara o fluxo briefing da manhã').params.flow, 'briefing da manhã');
  assert.equal(parseCommand('procura no Drive por contrato').params.query, 'contrato');
  assert.equal(parseCommand('pode enviar').intent, 'confirm');
  // Não rouba comandos das fases anteriores:
  assert.equal(parseCommand('anota comprar café amanhã').intent, 'task.create');
  assert.equal(parseCommand('como está meu dia?').intent, 'day.summary');
  assert.equal(parseCommand('toca sertanejo').intent, 'music.play');
});
