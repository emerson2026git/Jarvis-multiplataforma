'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Integ = require('../src/core/integrations');
const { parseCommand } = require('../src/core/intents');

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
const googleCfg = (extra) => Integ.ensureIntegrations({ google: { accessToken: 'tok-google', ...(extra || {}) } }).google;

test('frases reais: fontes de música e canais', () => {
  assert.equal(parseCommand('toca sertanejo no youtube music').params.source, 'youtube-music');
  assert.equal(parseCommand('toca Henrique e Juliano no myspoti').params.source, 'myspoti');
  assert.equal(parseCommand('toca pagode').params.source, null); // fonte preferida
  const wa = parseCommand('manda no whatsapp business para o cliente dizendo que o pedido saiu');
  assert.equal(wa.intent, 'whatsapp.send');
  assert.equal(wa.params.channel, 'business');
  assert.equal(parseCommand('procura no youtube por show ao vivo').intent, 'youtube.search');
  assert.equal(parseCommand('meus canais inscritos').intent, 'youtube.subscriptions');
  assert.equal(parseCommand('meus e-mails não lidos').intent, 'gmail.unread');
  assert.equal(parseCommand('qual o telefone do João nos contatos').params.query, 'João');
  assert.equal(parseCommand('quanto tempo até o aeroporto').params.destination, 'aeroporto');
  const tr = parseCommand('traduz bom dia para inglês');
  assert.deepEqual([tr.intent, tr.params.text, tr.params.targetLang], ['translate', 'bom dia', 'inglês']);
});

test('WhatsApp Business é canal separado e pede confirmação', async () => {
  const fetchImpl = fakeFetch(() => ({ status: 200, data: {} }));
  const settings = { integrations: { whatsappBusiness: { webhookUrl: 'https://n8n.exemplo/webhook/biz', token: 't' } } };
  const hub = Integ.createIntegrationHub({ getSettings: () => settings, fetchImpl });
  const r = await hub.handle(parseCommand('manda no whatsapp business para o cliente dizendo que o pedido saiu'));
  assert.match(r.reply, /WhatsApp Business/);
  assert.equal(fetchImpl.calls.length, 0); // nada antes do confirma
  const done = await hub.confirm(r.pending);
  assert.equal(done.ok, true);
  assert.equal(JSON.parse(fetchImpl.calls[0].init.body).channel, 'whatsapp-business');
});

test('fonte preferida: toca X vai para YouTube Music quando configurado', async () => {
  const hub = Integ.createIntegrationHub({ getSettings: () => ({ integrations: { music: { preferredSource: 'youtube-music' } } }) });
  const r = await hub.handle(parseCommand('toca sertanejo'));
  assert.equal(r.handled, true);
  assert.match(r.link, /music\.youtube\.com\/search/);
  assert.match(r.reply, /não tem API pública/);
  const spotify = Integ.createIntegrationHub({ getSettings: () => ({}) });
  assert.equal((await spotify.handle(parseCommand('toca sertanejo'))).handled, false); // fluxo Spotify
});

test('MySpoti: sem API, link + aviso de termos, sem inventar controle', () => {
  const r = Integ.musicSourceAction('myspoti', 'sertanejo');
  assert.match(r.reply, /sem API pública/);
  assert.match(r.reply, /termos do Spotify/);
  assert.match(r.link, /open\.spotify\.com\/search/);
});

test('YouTube: sem conta é link; com chave busca na Data API (chave em header)', async () => {
  const semConta = await Integ.searchYouTube({}, 'show');
  assert.equal(semConta.needsConnection, true);
  assert.match(semConta.link, /youtube\.com\/results/);
  const fetchImpl = fakeFetch(() => ({ status: 200, data: { items: [{ id: { videoId: 'abc' }, snippet: { title: 'Show', channelTitle: 'Canal' } }] } }));
  const r = await Integ.searchYouTube({ apiKey: 'chave-local' }, 'show', { fetchImpl });
  assert.equal(r.videos[0].url, 'https://www.youtube.com/watch?v=abc');
  assert.equal(fetchImpl.calls[0].init.headers['x-goog-api-key'], 'chave-local');
  assert.ok(!fetchImpl.calls[0].url.includes('chave-local'));
});

test('Gmail: não lidos resumidos; enviar só após confirmação', async () => {
  const fetchImpl = fakeFetch((url) => url.includes('/messages?')
    ? { status: 200, data: { messages: [{ id: '1' }] } }
    : url.includes('/messages/1')
      ? { status: 200, data: { snippet: 'oi', payload: { headers: [{ name: 'From', value: 'a@b.com' }, { name: 'Subject', value: 'Pedido' }] } } }
      : { status: 200, data: { id: 'sent' } });
  const hub = Integ.createIntegrationHub({ getSettings: () => ({ integrations: { google: { accessToken: 'tok' } } }), fetchImpl });
  const unread = await hub.handle(parseCommand('meus e-mails não lidos'));
  assert.match(unread.reply, /Pedido/);
  const before = fetchImpl.calls.length;
  const r = await hub.handle(parseCommand('manda um e-mail para cliente@empresa.com dizendo que chego às quinze'));
  assert.equal(fetchImpl.calls.length, before);
  const done = await hub.confirm(r.pending);
  assert.equal(done.ok, true);
  assert.ok(fetchImpl.calls.at(-1).url.endsWith('/messages/send'));
});

test('Google: escopos por serviço e serviço desligado', async () => {
  const url = Integ.buildGoogleAuthUrl({ clientId: 'cid', redirectUri: 'http://127.0.0.1/cb', services: { gmail: true, calendar: false, drive: false, docs: false, sheets: false, photos: false, youtube: false, contacts: false } });
  assert.match(decodeURIComponent(url), /gmail\.readonly/);
  assert.ok(!decodeURIComponent(url).includes('calendar.events'));
  const off = await Integ.listUnreadEmails(googleCfg({ services: { gmail: false } }), { fetchImpl: fakeFetch(() => ({ status: 200, data: {} })) });
  assert.match(off.reply, /desligado/);
});

test('Contatos, Docs, Planilhas, Fotos com fetch falso', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.includes('people:searchContacts')) return { status: 200, data: { results: [{ person: { names: [{ displayName: 'João' }], phoneNumbers: [{ value: '+55 11 99999-0000' }] } }] } };
    if (url.includes('mediaItems')) return { status: 200, data: { mediaItems: [] } };
    return { status: 200, data: { files: [{ name: 'Contrato 2026' }] } };
  });
  assert.match((await Integ.searchContact(googleCfg(), 'João', { fetchImpl })).reply, /99999-0000/);
  assert.match((await Integ.searchDriveByType(googleCfg(), 'contrato', 'application/vnd.google-apps.document', 'Docs', { fetchImpl })).reply, /Contrato 2026/);
  assert.match((await Integ.listRecentPhotos(googleCfg(), { fetchImpl })).reply, /restrita/);
});

test('Maps e Tradutor: sem chave é link; com chave responde falando', async () => {
  const semChave = await Integ.routeTime({}, 'aeroporto');
  assert.match(semChave.link, /google\.com\/maps\/dir/);
  const fetchImpl = fakeFetch((url) => url.includes('directions')
    ? { status: 200, data: { routes: [{ legs: [{ duration: { text: '42 min' }, distance: { text: '30 km' }, end_address: 'Aeroporto' }] }] } }
    : { status: 200, data: { data: { translations: [{ translatedText: 'good morning' }] } } });
  assert.match((await Integ.routeTime({ apiKey: 'k' }, 'aeroporto', { fetchImpl, origin: 'casa' })).reply, /42 min/);
  const tr = await Integ.translateText({ apiKey: 'k' }, 'bom dia', 'ingles', { fetchImpl });
  assert.match(tr.reply, /good morning/);
  assert.equal(fetchImpl.calls.at(-1).init.headers['x-goog-api-key'], 'k');
});

test('sem conta Google: não conectado em português, sem prometer', async () => {
  const hub = Integ.createIntegrationHub({ getSettings: () => ({}) });
  assert.match((await hub.handle(parseCommand('meus e-mails não lidos'))).reply, /não está conectado/);
  assert.match((await hub.handle(parseCommand('meus canais inscritos'))).reply, /não está conectado/);
});
