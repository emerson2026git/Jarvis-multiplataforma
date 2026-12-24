'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Tv = require('../src/core/tv');
const { parseCommand } = require('../src/core/intents');

test('catálogo de TV: apps comuns com pacote Android TV e URL web', () => {
  const ids = Tv.TV_APPS.map((a) => a.id);
  for (const id of ['youtube', 'netflix', 'prime-video', 'disney-plus', 'max',
    'globoplay', 'spotify', 'youtube-music']) {
    assert.ok(ids.includes(id), `faltou ${id}`);
  }
  const netflix = Tv.TV_APPS.find((a) => a.id === 'netflix');
  assert.equal(netflix.androidPackage, 'com.netflix.ninja');
  assert.match(netflix.webUrl, /^https:\/\//);
});

test('padrão: favoritos na ordem, resto do catálogo depois, oculto fora', () => {
  const cfg = Tv.defaultTvSettings();
  assert.deepEqual(cfg.favorites, ['youtube', 'netflix', 'prime-video', 'globoplay', 'spotify']);
  const visible = Tv.visibleTvApps(cfg).map((a) => a.id);
  assert.deepEqual(visible.slice(0, 5), cfg.favorites);
  const hidden = Tv.setTvAppVisible(cfg, 'netflix', false);
  assert.ok(!Tv.visibleTvApps(hidden).some((a) => a.id === 'netflix'));
  assert.ok(!hidden.favorites.includes('netflix')); // esconder tira dos favoritos
  const back = Tv.setTvAppVisible(hidden, 'netflix', true);
  assert.ok(Tv.visibleTvApps(back).some((a) => a.id === 'netflix'));
});

test('favoritos: adicionar, remover e reordenar com o controle (bordas paradas)', () => {
  let cfg = Tv.defaultTvSettings();
  cfg = Tv.toggleTvFavorite(cfg, 'disney-plus');
  assert.equal(cfg.favorites[cfg.favorites.length - 1], 'disney-plus');
  cfg = Tv.toggleTvFavorite(cfg, 'disney-plus');
  assert.ok(!cfg.favorites.includes('disney-plus'));
  cfg = Tv.moveTvFavorite(cfg, 'netflix', 'left');
  assert.deepEqual(cfg.favorites.slice(0, 2), ['netflix', 'youtube']);
  cfg = Tv.moveTvFavorite(cfg, 'netflix', 'left'); // já é o primeiro: não gira
  assert.deepEqual(cfg.favorites.slice(0, 2), ['netflix', 'youtube']);
  cfg = Tv.moveTvFavorite(cfg, 'spotify', 'right'); // último: não gira
  assert.equal(cfg.favorites[cfg.favorites.length - 1], 'spotify');
});

test('grade: setas andam sem sair nem girar nas bordas', () => {
  // grade 5 colunas, 12 itens: índice 0 canto superior esquerdo
  assert.equal(Tv.tvGridMove(12, 5, 0, 'right'), 1);
  assert.equal(Tv.tvGridMove(12, 5, 0, 'left'), 0);
  assert.equal(Tv.tvGridMove(12, 5, 0, 'up'), 0);
  assert.equal(Tv.tvGridMove(12, 5, 0, 'down'), 5);
  assert.equal(Tv.tvGridMove(12, 5, 4, 'right'), 4);
  assert.equal(Tv.tvGridMove(12, 5, 10, 'down'), 10); // linha incompleta embaixo
  assert.equal(Tv.tvGridMove(12, 5, 11, 'right'), 11);
  assert.equal(Tv.tvGridColumns({ iconSize: 'pequeno' }), 6);
  assert.equal(Tv.tvGridColumns({ iconSize: 'medio' }), 5);
  assert.equal(Tv.tvGridColumns({ iconSize: 'grande' }), 4);
});

test('voz: abrir app da TV, listar e favoritar sem roubar outros comandos', () => {
  assert.deepEqual(parseCommand('abre a Netflix na TV').intent, 'tv.openApp');
  assert.equal(parseCommand('abre a Netflix na TV').params.query, 'netflix');
  assert.equal(parseCommand('abre o YouTube na TV').intent, 'tv.openApp');
  assert.equal(parseCommand('abre o Globoplay').intent, 'tv.openApp');
  assert.equal(parseCommand('meus aplicativos da TV').intent, 'tv.apps');
  const add = parseCommand('coloca a Netflix nos favoritos da TV');
  assert.equal(add.intent, 'tv.favorite');
  assert.equal(add.params.favorite, true);
  const remove = parseCommand('tira o Globoplay dos favoritos da TV');
  assert.equal(remove.intent, 'tv.favorite');
  assert.equal(remove.params.favorite, false);
  // não rouba comandos vizinhos
  assert.equal(parseCommand('procura no youtube por show').intent, 'youtube.search');
  assert.equal(parseCommand('toca sertanejo').intent, 'music.play');
  assert.equal(parseCommand('abre tarefas').intent, 'ui.openTab');
});

test('busca falada acha o app pelo apelido', () => {
  assert.equal(Tv.findTvApp('netflix').id, 'netflix');
  assert.equal(Tv.findTvApp('youtube').id, 'youtube');
  assert.equal(Tv.findTvApp('prime').id, 'prime-video');
  assert.equal(Tv.findTvApp('disney').id, 'disney-plus');
  assert.equal(Tv.findTvApp('globo play').id, 'globoplay');
  assert.equal(Tv.findTvApp('geladeira'), null);
});

test('abertura por plataforma: Android TV intent, Samsung/LG honesto, web', () => {
  const netflix = Tv.findTvApp('netflix');
  const android = Tv.tvLaunchPlan(netflix, 'android-tv');
  assert.equal(android.kind, 'android-intent');
  assert.match(android.url, /package=com\.netflix\.ninja/);
  for (const platform of ['tizen', 'webos']) {
    const plan = Tv.tvLaunchPlan(netflix, platform);
    assert.equal(plan.kind, 'web-fallback');
    assert.match(plan.note, /versão web/);
  }
  assert.equal(Tv.tvLaunchPlan(netflix, 'web').kind, 'web');
  assert.equal(Tv.tvLaunchPlan(null, 'web').ok, false);
  assert.equal(Tv.detectTvPlatform({ userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0)' }), 'tizen');
  assert.equal(Tv.detectTvPlatform({ userAgent: 'Mozilla/5.0 (Web0S; Linux/SmartTV)' }), 'webos');
  assert.equal(Tv.detectTvPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android TV 12)' }), 'android-tv');
});

test('instalados: ponte Android TV marca e adiciona; sem ponte, catálogo honesto', async () => {
  const cfg = Tv.defaultTvSettings();
  const bridge = {
    listInstalledApps: () => [
      { label: 'Netflix', packageId: 'com.netflix.ninja' },
      { label: 'App da Operadora', packageId: 'com.operadora.tv' },
    ],
  };
  const withBridge = await Tv.readInstalledTvApps(bridge, cfg);
  assert.equal(withBridge.ok, true);
  assert.equal(withBridge.apps.find((a) => a.id === 'netflix').installed, true);
  assert.ok(withBridge.apps.some((a) => a.label === 'App da Operadora'));
  const noBridge = await Tv.readInstalledTvApps(null, cfg);
  assert.equal(noBridge.ok, false);
  assert.match(noBridge.note, /não expõe a lista de aplicativos instalados/);
  const broken = await Tv.readInstalledTvApps(
    { listInstalledApps: () => { throw new Error('x'); } }, cfg);
  assert.equal(broken.ok, false);
});

test('app personalizado: só https e pacote válido entram', () => {
  let cfg = Tv.addCustomTvApp(Tv.defaultTvSettings(), {
    label: 'Minha IPTV', webUrl: 'https://exemplo.com/tv', androidPackage: 'com.exemplo.tv',
  });
  const custom = cfg.customApps[0];
  assert.equal(custom.label, 'Minha IPTV');
  assert.ok(cfg.favorites.includes(custom.id));
  cfg = Tv.addCustomTvApp(cfg, { label: 'Suspeito', webUrl: 'http://inseguro.example', androidPackage: 'x;rm' });
  const suspeito = cfg.customApps.find((a) => a.label === 'Suspeito');
  assert.equal(suspeito.webUrl, '');
  assert.ok(!suspeito.androidPackage);
});

test('tela clean: relógio/clima/tarefa/favoritos, zero bloco promocional', () => {
  const extras = {
    clock: '20:30',
    date: 'terça-feira, 22 de dezembro',
    weather: 'São Paulo: 24° e céu limpo',
    next: 'Próxima tarefa: pagar boleto',
  };
  const model = Tv.tvHomeModel(Tv.defaultTvSettings(), extras);
  assert.equal(model.clean, true);
  assert.deepEqual(model.promotionalBlocks, []);
  assert.equal(model.clock, '20:30');
  assert.equal(model.favorites.length, 5);
  const html = Tv.renderTvHome(Tv.defaultTvSettings(), extras);
  assert.match(html, /Favoritos/);
  assert.match(html, /data-tv-app="netflix"/);
  assert.match(html, /data-tv-action="speak"/);
  assert.doesNotMatch(html, /patrocinad|publicidade|anúncio|propaganda|banner|sponsored/i);
  // blocos desligáveis nos Ajustes somem de verdade
  const minimal = Tv.renderTvHome(
    { ...Tv.defaultTvSettings(), showClock: false, showWeather: false, showNext: false }, extras);
  assert.doesNotMatch(minimal, /20:30/);
  assert.doesNotMatch(minimal, /céu limpo/);
  assert.doesNotMatch(minimal, /pagar boleto/);
  // tamanho do ícone muda as colunas da grade
  assert.match(Tv.renderTvHome({ ...Tv.defaultTvSettings(), iconSize: 'grande' }, extras), /--tv-columns:4/);
  assert.match(Tv.renderTvHome({ ...Tv.defaultTvSettings(), iconSize: 'pequeno' }, extras), /--tv-columns:6/);
});
