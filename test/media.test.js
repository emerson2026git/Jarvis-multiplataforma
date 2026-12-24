'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Media = require('../src/core/media');
const { parseCommand } = require('../src/core/intents');

/* Fetch falso: responde por trecho de URL, sem rede de verdade. */
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    for (const [needle, body] of Object.entries(routes)) {
      if (url.includes(needle)) {
        return {
          ok: true, status: 200,
          json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
          text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
        };
      }
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  impl.calls = calls;
  return impl;
}
const offlineFetch = async () => { throw new Error('sem internet'); };

const GEO_SP = { results: [{ name: 'São Paulo', admin1: 'São Paulo', country: 'Brasil', latitude: -23.55, longitude: -46.63 }] };
const FORECAST = {
  current: { temperature_2m: 24.6, apparent_temperature: 26.1, relative_humidity_2m: 62, weather_code: 2, wind_speed_10m: 11.2 },
  daily: {
    weather_code: [2, 61],
    temperature_2m_max: [29.4, 25.0],
    temperature_2m_min: [19.8, 18.2],
    precipitation_probability_max: [20, 80],
  },
};

test('clima hoje: geocodifica a cidade e fala temperatura e faixa do dia', async () => {
  const fetchImpl = fakeFetch({ 'geocoding-api': GEO_SP, 'api.open-meteo.com': FORECAST });
  const r = await Media.getWeather({ city: 'São Paulo', fetchImpl });
  assert.equal(r.ok, true);
  assert.match(r.reply, /Agora em São Paulo/);
  assert.match(r.reply, /25°/);
  assert.match(r.reply, /parcialmente nublado/);
  assert.match(r.reply, /Chance de chuva: 20%/);
  assert.equal(fetchImpl.calls.length, 2);
});

test('clima amanhã: chuva prevista recomenda guarda-chuva', async () => {
  const fetchImpl = fakeFetch({ 'geocoding-api': GEO_SP, 'api.open-meteo.com': FORECAST });
  const r = await Media.getWeather({ city: 'São Paulo', dayOffset: 1, fetchImpl });
  assert.equal(r.ok, true);
  assert.match(r.reply, /Amanhã em São Paulo: chuva fraca/);
  assert.match(r.reply, /guarda-chuva/);
});

test('clima: cidade não achada e sem internet têm mensagem clara', async () => {
  const notFound = await Media.getWeather({
    city: 'Xyzabc', fetchImpl: fakeFetch({ 'geocoding-api': { results: [] } }),
  });
  assert.equal(notFound.ok, false);
  assert.match(notFound.reply, /Não achei a cidade/);
  const offline = await Media.getWeather({ city: 'São Paulo', fetchImpl: offlineFetch });
  assert.equal(offline.ok, false);
  assert.match(offline.reply, /sem internet/);
});

const RSS_G1 = `<?xml version="1.0"?><rss><channel><title>G1</title>
<item><title><![CDATA[Seleção vence e lidera o grupo]]></title><link>https://g1.example/1</link></item>
<item><title>Dólar fecha em queda &amp; bolsa sobe</title><link>https://g1.example/2</link></item>
<item><title>Frente fria chega ao Sudeste</title><link>https://g1.example/3</link></item>
</channel></rss>`;

test('notícias: lê manchetes do RSS e monta resumo falado', async () => {
  const r = await Media.getNews({ fetchImpl: fakeFetch({ 'g1.globo.com': RSS_G1 }) });
  assert.equal(r.ok, true);
  assert.equal(r.headlines.length, 3);
  assert.match(r.reply, /Manchetes de agora \(G1/);
  assert.match(r.reply, /1\. Seleção vence/);
  assert.match(r.reply, /Dólar fecha em queda & bolsa sobe/);
});

test('notícias: fonte fora do ar cai para a próxima; tudo fora = aviso claro', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('g1.globo.com')) throw new Error('fora do ar');
    return { ok: true, status: 200, text: async () => RSS_G1, json: async () => ({}) };
  };
  const r = await Media.getNews({ fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.source.id, 'agencia-brasil');
  const offline = await Media.getNews({ fetchImpl: offlineFetch });
  assert.equal(offline.ok, false);
  assert.match(offline.reply, /sem internet/);
});

test('parseRss ignora item sem título e respeita o limite', () => {
  const xml = '<rss><channel><item><link>x</link></item>' +
    Array.from({ length: 8 }, (_, i) => `<item><title>Notícia ${i}</title></item>`).join('') +
    '</channel></rss>';
  assert.equal(Media.parseRss(xml, 5).length, 5);
  assert.equal(Media.parseRss('', 5).length, 0);
});

const QUOTES = {
  USDBRL: { bid: '5.4321', ask: '5.4343', pctChange: '-0.45' },
  EURBRL: { bid: '6.4307', ask: '6.4342', pctChange: '0.10' },
  BTCBRL: { bid: '512340.00', ask: '512900.00', pctChange: '2.45' },
};

test('cotação: dólar com variação e resumo das três moedas', async () => {
  const one = await Media.getCurrency({ currency: 'dolar', fetchImpl: fakeFetch({ 'awesomeapi': QUOTES }) });
  assert.equal(one.ok, true);
  assert.match(one.reply, /dólar a R\$\s?5,43/);
  assert.match(one.reply, /queda de 0,45%/);
  const all = await Media.getCurrency({ fetchImpl: fakeFetch({ 'awesomeapi': QUOTES }) });
  assert.equal(all.quotes.length, 3);
  assert.match(all.reply, /euro a R\$\s?6,43/);
  assert.match(all.reply, /bitcoin/);
});

test('cotação sem internet avisa sem quebrar', async () => {
  const r = await Media.getCurrency({ currency: 'dolar', fetchImpl: offlineFetch });
  assert.equal(r.ok, false);
  assert.match(r.reply, /sem internet/);
});

test('música sem Spotify conectado: registra, não promete play e deixa busca pronta', async () => {
  const music = Media.createMusicController({ state: { title: '', artist: '', playing: false } });
  const r = await music.play('sertanejo');
  assert.equal(r.ok, false);
  assert.equal(r.needsConnection, true);
  assert.match(r.reply, /ainda não está conectado/);
  assert.match(r.searchUrl, /open\.spotify\.com\/search\/sertanejo/);
  assert.equal(music.state.playing, false);
  const pause = await music.control('pause');
  assert.equal(pause.needsConnection, true);
});

test('música com provedor conectado usa a mesma interface', async () => {
  const calls = [];
  const provider = {
    configured: true,
    play: async (q) => calls.push(['play', q]),
    pause: async () => calls.push(['pause']),
    next: async () => calls.push(['next']),
    previous: async () => calls.push(['previous']),
  };
  const music = Media.createMusicController({ provider, state: { title: '', artist: '', playing: false } });
  const r = await music.play('pagode');
  assert.equal(r.ok, true);
  assert.match(r.reply, /Tocando "pagode e samba raiz"/);
  await music.control('next');
  await music.control('pause');
  assert.deepEqual(calls.map((c) => c[0]), ['play', 'next', 'pause']);
  assert.equal(music.state.playing, false);
});

test('diagnóstico: frase do app com disco/bateria e aviso de memória cheia', () => {
  const reply = Media.describeSystem({
    cpuModel: 'Intel Core i7', cpuCores: 8, usedMemPercent: 93,
    freeMemGB: 1.1, totalMemGB: 16, diskFreeGB: 120.5, diskTotalGB: 512,
    batteryPercent: 80, batteryCharging: true, uptimeHours: 5.5, platform: 'win32',
  });
  assert.match(reply, /Intel Core i7 \(8 núcleos\)/);
  assert.match(reply, /disco com 120\.5 GB livres/);
  assert.match(reply, /bateria em 80% e carregando/);
  assert.match(reply, /Memória bem cheia/);
});

test('diagnóstico no navegador: só o que ele expõe, sem inventar', async () => {
  const info = await Media.browserSystemInfo({
    hardwareConcurrency: 8, deviceMemory: 8, onLine: true,
    getBattery: async () => ({ level: 0.64, charging: false }),
  });
  const reply = Media.describeSystem(info);
  assert.match(reply, /8 núcleos lógicos/);
  assert.match(reply, /bateria em 64%/);
  assert.match(reply, /diagnóstico completo.*no app de verdade/);
});

test('comandos falados da Fase 4 caem nas intenções certas', () => {
  assert.equal(parseCommand('como está o clima?').intent, 'weather');
  assert.equal(parseCommand('quais as notícias de hoje?').intent, 'news');
  assert.equal(parseCommand('quanto está o dólar?').params.currency, 'dolar');
  assert.equal(parseCommand('cotação do euro').params.currency, 'euro');
  assert.equal(parseCommand('quanto está o bitcoin').params.currency, 'bitcoin');
  assert.equal(parseCommand('modo imersivo').params.on, true);
  assert.equal(parseCommand('sai do modo imersivo').params.on, false);
  assert.equal(parseCommand('como está o computador?').intent, 'system.diagnosis');
  assert.equal(parseCommand('toca sertanejo').intent, 'music.play');
  assert.equal(parseCommand('próxima').params.action, 'next');
  assert.equal(parseCommand('pausa a música').params.action, 'pause');
  // Sem regressão: timer e tarefa continuam vencendo onde devem.
  assert.equal(parseCommand('pausa o timer da pizza').intent, 'timer.pause');
  assert.equal(parseCommand('anota comprar café amanhã').intent, 'task.create');
});
