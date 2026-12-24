'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Tv = require('../src/core/tv');
const Plat = require('../src/core/platform');
const { parseCommand } = require('../src/core/intents');

test('canais: abertos, Samsung TV Plus e streaming na grade, nessa ordem', () => {
  const cfg = Tv.defaultTvSettings();
  const groups = Tv.tvChannelsBySource(cfg);
  assert.deepEqual(groups.map((g) => g.source.id), ['abertos', 'samsung-tv-plus', 'streaming']);
  const openLabels = groups[0].channels.map((c) => c.label);
  for (const label of ['Globo', 'SBT', 'Record', 'Band', 'RedeTV', 'TV Cultura']) {
    assert.ok(openLabels.includes(label), `faltou ${label}`);
  }
  assert.equal(groups[1].channels[0].label, 'Samsung TV Plus');
  const streaming = groups[2].channels.map((c) => c.label);
  for (const label of ['YouTube', 'Netflix', 'Disney+', 'Prime Video', 'Amazon Music']) {
    assert.ok(streaming.includes(label), `faltou ${label} no streaming`);
  }
  // Amazon: Prime Video e Amazon Music (Prime Music) no catálogo de apps
  assert.equal(Tv.findTvApp('prime video', cfg).id, 'prime-video');
  assert.equal(Tv.findTvApp('amazon music', cfg).id, 'amazon-music');
  assert.equal(Tv.findTvApp('prime music', cfg).id, 'amazon-music');
});

test('busca de canal: nome, número e fonte sem confundir Globo com Globoplay', () => {
  const cfg = Tv.defaultTvSettings();
  assert.equal(Tv.findTvChannel('globo', cfg).id, 'globo');
  assert.equal(Tv.findTvChannel('globoplay', cfg).id, 'streaming-globoplay');
  assert.equal(Tv.findTvChannel('5', cfg).id, 'globo');
  assert.equal(Tv.findTvChannel('5.1', cfg).id, 'globo');
  assert.equal(Tv.findTvChannel('sbt', cfg).id, 'sbt');
  assert.equal(Tv.findTvChannel('samsung tv plus', cfg).id, 'samsung-tv-plus');
  assert.equal(Tv.findTvChannel('tv plus', cfg).id, 'samsung-tv-plus');
  assert.equal(Tv.findTvChannel('disney', cfg).id, 'streaming-disney-plus');
  assert.equal(Tv.findTvChannel('geladeira', cfg), null);
  // número ajustado por ele (outra cidade) passa a valer na busca
  const moved = Tv.setTvChannelNumber(cfg, 'globo', '12.1');
  assert.equal(Tv.findTvChannel('12', moved).id, 'globo');
  assert.equal(Tv.findTvChannel('globo', moved).number, '12.1');
});

test('fontes liga/desliga e ordem da grade', () => {
  let cfg = Tv.defaultTvSettings();
  cfg = Tv.setTvChannelSource(cfg, 'samsung-tv-plus', false);
  assert.deepEqual(Tv.tvChannelsBySource(cfg).map((g) => g.source.id), ['abertos', 'streaming']);
  assert.ok(!Tv.visibleTvChannels(cfg).some((c) => c.source === 'samsung-tv-plus'));
  cfg = Tv.setTvChannelSource(cfg, 'samsung-tv-plus', true);
  cfg = Tv.moveTvChannelSource(cfg, 'streaming', 'left');
  cfg = Tv.moveTvChannelSource(cfg, 'streaming', 'left');
  assert.deepEqual(cfg.channels.sourceOrder, ['streaming', 'abertos', 'samsung-tv-plus']);
  cfg = Tv.moveTvChannelSource(cfg, 'streaming', 'left'); // borda: não gira
  assert.equal(cfg.channels.sourceOrder[0], 'streaming');
  // entrada de antena/cabo fica registrada
  const cable = Tv.normalizeTvSettings({ channels: { tunerInput: 'cabo' } });
  assert.equal(cable.channels.tunerInput, 'cabo');
  assert.equal(Tv.normalizeTvSettings({ channels: { tunerInput: 'x' } }).channels.tunerInput, 'antena');
});

test('favoritos de canal: adicionar, reordenar, esconder', () => {
  let cfg = Tv.defaultTvSettings();
  cfg = Tv.toggleTvChannelFavorite(cfg, 'globo');
  cfg = Tv.toggleTvChannelFavorite(cfg, 'sbt');
  assert.deepEqual(Tv.favoriteTvChannels(cfg).map((c) => c.id), ['globo', 'sbt']);
  cfg = Tv.moveTvChannelFavorite(cfg, 'sbt', 'left');
  assert.deepEqual(cfg.channels.favorites, ['sbt', 'globo']);
  cfg = Tv.setTvChannelVisible(cfg, 'globo', false);
  assert.ok(!Tv.visibleTvChannels(cfg).some((c) => c.id === 'globo'));
  assert.ok(!cfg.channels.favorites.includes('globo'));
  cfg = Tv.toggleTvChannelFavorite(cfg, 'sbt');
  assert.deepEqual(cfg.channels.favorites, []);
});

test('último canal, CH+/CH- girando e voltar ao anterior', () => {
  let cfg = Tv.defaultTvSettings();
  let result = Tv.tuneTvChannel(cfg, 'globo');
  cfg = result.settings;
  assert.equal(Tv.lastTvChannel(cfg).id, 'globo');
  result = Tv.stepTvChannel(cfg, 'up');
  assert.equal(result.channel.id, 'record'); // próximo na grade
  cfg = result.settings;
  result = Tv.returnToPreviousTvChannel(cfg);
  assert.equal(result.channel.id, 'globo');
  cfg = result.settings;
  result = Tv.stepTvChannel(cfg, 'down');
  assert.equal(result.channel.id, 'sbt');
  // gira nas pontas, como CH+/CH- de TV
  const onlyOpen = Tv.setTvChannelSource(
    Tv.setTvChannelSource(Tv.defaultTvSettings(), 'samsung-tv-plus', false),
    'streaming', false);
  const first = Tv.tuneTvChannel(onlyOpen, 'cultura').settings;
  assert.equal(Tv.stepTvChannel(first, 'down').channel.id, 'rede-vida');
  // sem canal visível, nada finge
  let none = Tv.defaultTvSettings();
  for (const source of ['abertos', 'samsung-tv-plus', 'streaming']) {
    none = Tv.setTvChannelSource(none, source, false);
  }
  assert.equal(Tv.stepTvChannel(none, 'up').channel, null);
});

test('grade de canais por setas: regra pura sem sair nem girar', () => {
  const channels = Tv.visibleTvChannels(Tv.defaultTvSettings(), 'abertos');
  assert.equal(channels.length, 10);
  assert.equal(Tv.tvGridMove(channels.length, 5, 0, 'right'), 1);
  assert.equal(Tv.tvGridMove(channels.length, 5, 0, 'down'), 5);
  assert.equal(Tv.tvGridMove(channels.length, 5, 9, 'right'), 9);
  assert.equal(Tv.tvGridMove(channels.length, 5, 9, 'up'), 4);
});

test('plano de sintonia honesto por fonte e plataforma', () => {
  const cfg = Tv.defaultTvSettings();
  const globo = Tv.findTvChannel('globo', cfg);
  const tuner = Tv.tvChannelTunePlan(globo, 'tizen', cfg);
  assert.equal(tuner.kind, 'tuner-bridge');
  assert.equal(tuner.requiresNative, true);
  assert.match(tuner.note, /sintonizar antena é função da TV/);
  const noAntenna = Tv.normalizeTvSettings({ channels: { tunerInput: 'nenhum' } });
  assert.equal(Tv.tvChannelTunePlan(globo, 'tizen', noAntenna).kind, 'tuner-unconfigured');
  const plus = Tv.findTvChannel('samsung tv plus', cfg);
  assert.equal(Tv.tvChannelTunePlan(plus, 'tizen', cfg).kind, 'samsung-tv-plus-native');
  const plusLg = Tv.tvChannelTunePlan(plus, 'webos', cfg);
  assert.equal(plusLg.kind, 'samsung-tv-plus-unavailable');
  assert.match(plusLg.note, /TVs Samsung/);
  const disney = Tv.findTvChannel('disney', cfg);
  assert.equal(Tv.tvChannelTunePlan(disney, 'android-tv', cfg).kind, 'android-intent');
  assert.equal(Tv.tvChannelTunePlan(disney, 'tizen', cfg).kind, 'web-fallback');
});

test('canal personalizado entra na fonte certa e liga a fonte', () => {
  let cfg = Tv.setTvChannelSource(Tv.defaultTvSettings(), 'samsung-tv-plus', false);
  cfg = Tv.addCustomTvChannel(cfg, {
    label: 'Meu Canal de Filmes', number: '100', source: 'samsung-tv-plus',
  });
  assert.equal(cfg.channels.sources['samsung-tv-plus'], true);
  const found = Tv.findTvChannel('meu canal de filmes', cfg);
  assert.equal(found.source, 'samsung-tv-plus');
  assert.equal(found.number, '100');
});

test('tela de TV mostra canais, favoritos e último canal, sem propaganda', () => {
  let cfg = Tv.toggleTvChannelFavorite(Tv.defaultTvSettings(), 'globo');
  cfg = Tv.tuneTvChannel(cfg, 'globo').settings;
  const model = Tv.tvHomeModel(cfg, { clock: '20:30' });
  assert.deepEqual(model.promotionalBlocks, []);
  assert.equal(model.lastChannel.id, 'globo');
  assert.equal(model.favoriteChannels.length, 1);
  const html = Tv.renderTvHome(cfg, { clock: '20:30' });
  assert.match(html, /Canais abertos/);
  assert.match(html, /Samsung TV Plus/);
  assert.match(html, /data-tv-channel="globo"/);
  assert.match(html, /data-tv-channel="streaming-disney-plus"/);
  assert.match(html, /Último canal/);
  assert.doesNotMatch(html, /patrocinad|publicidade|anúncio|propaganda|banner|sponsored/i);
  // fonte desligada some da tela
  const noPlus = Tv.renderTvHome(Tv.setTvChannelSource(cfg, 'samsung-tv-plus', false), {});
  assert.doesNotMatch(noPlus, /data-tv-channel="samsung-tv-plus"/);
});

test('voz: canais sem roubar app, música, YouTube nem inscritos', () => {
  assert.equal(parseCommand('coloca na Globo').intent, 'tv.channelTune');
  assert.equal(parseCommand('coloca na Globo').params.query, 'globo');
  assert.equal(parseCommand('canal 5').params.query, '5');
  assert.equal(parseCommand('canal cinco').params.query, '5');
  assert.equal(parseCommand('muda pra Record').intent, 'tv.channelTune');
  assert.equal(parseCommand('sobe o canal').params.direction, 'up');
  assert.equal(parseCommand('desce o canal').params.direction, 'down');
  assert.equal(parseCommand('último canal').intent, 'tv.channelLast');
  assert.equal(parseCommand('volta pro canal anterior').intent, 'tv.channelLast');
  assert.equal(parseCommand('canais abertos').params.source, 'abertos');
  assert.equal(parseCommand('Samsung TV Plus').params.source, 'samsung-tv-plus');
  assert.equal(parseCommand('abre o Samsung TV Plus').params.open, true);
  assert.equal(parseCommand('coloca a Globo nos favoritos de canal').intent, 'tv.channelFavorite');
  // vizinhos intactos
  assert.equal(parseCommand('abre a Disney na TV').intent, 'tv.openApp');
  assert.equal(parseCommand('abre o Prime Video na TV').params.query, 'prime video');
  assert.equal(parseCommand('abre o Amazon Music na TV').params.query, 'amazon music');
  assert.equal(parseCommand('abre a Netflix na TV').intent, 'tv.openApp');
  assert.equal(parseCommand('abre o Globoplay').intent, 'tv.openApp');
  assert.equal(parseCommand('procura no youtube por show').intent, 'youtube.search');
  assert.equal(parseCommand('meus canais inscritos').intent, 'youtube.subscriptions');
  assert.equal(parseCommand('toca sertanejo').intent, 'music.play');
  assert.equal(parseCommand('próxima').intent, 'music.control');
});

test('controle remoto: CH+/CH- e botão de voz do microfone', () => {
  assert.equal(Plat.keyToAction('ChannelUp'), 'channel-up');
  assert.equal(Plat.keyToAction('MediaChannelDown'), 'channel-down');
  assert.equal(Plat.keyToAction('XF86ChannelUp'), 'channel-up');
  assert.equal(Plat.keyToAction('Voice'), 'voice');
  assert.equal(Plat.keyToAction('XF86Voice'), 'voice');
  assert.equal(Plat.keyToAction('Assistant'), 'voice');
  assert.equal(Plat.keyToAction('ArrowUp'), 'up');
  assert.equal(Plat.keyToAction('Enter'), 'ok');
});
