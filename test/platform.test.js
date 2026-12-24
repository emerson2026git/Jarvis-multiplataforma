'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Platform = require('../src/core/platform');
const { parseCommand } = require('../src/core/intents');

test('detecção de modo: TV Samsung/LG/Android TV pelo UA', () => {
  assert.equal(Platform.detectMode({ width: 1920, height: 1080, userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0)' }), 'tv');
  assert.equal(Platform.detectMode({ width: 1920, height: 1080, userAgent: 'Mozilla/5.0 (Web0S; Linux/SmartTV) LG Browser' }), 'tv');
  assert.equal(Platform.detectMode({ width: 1920, height: 1080, userAgent: 'Mozilla/5.0 (Linux; Android TV 12; BRAVIA)' }), 'tv');
});

test('detecção de modo: carro, celular e PC', () => {
  assert.equal(Platform.detectMode({ width: 1280, height: 720, userAgent: 'Android Automotive OS' }), 'carro');
  assert.equal(Platform.detectMode({ width: 390, height: 844, touch: true, userAgent: 'Android Mobile' }), 'celular');
  assert.equal(Platform.detectMode({ width: 1440, height: 900, userAgent: 'Windows NT 10.0' }), 'pc');
});

test('modo forçado nos Ajustes vence a detecção; inválido cai em automático', () => {
  assert.equal(Platform.resolveMode('tv', { width: 390, touch: true }), 'tv');
  assert.equal(Platform.resolveMode('carro', { width: 1920 }), 'carro');
  assert.equal(Platform.normalizeMode('geladeira'), 'auto');
  assert.equal(Platform.resolvedModeClass('auto', { width: 390, height: 844, touch: true }), 'mode-celular');
});

test('controle remoto: setas, OK e voltar (Tizen/webOS/Android TV)', () => {
  assert.equal(Platform.keyToAction('ArrowUp'), 'up');
  assert.equal(Platform.keyToAction('ArrowRight'), 'right');
  assert.equal(Platform.keyToAction('Enter'), 'ok');
  assert.equal(Platform.keyToAction('BrowserBack'), 'back'); // Tizen Return
  assert.equal(Platform.keyToAction('GoBack'), 'back'); // webOS
  assert.equal(Platform.keyToAction('Escape'), 'back');
  assert.equal(Platform.keyToAction('a'), null);
});

test('navegação espacial por setas anda pela grade de botões', () => {
  // Grade 3x2 de botões 100x50 com respiro de 10.
  const rects = [];
  for (let row = 0; row < 2; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      rects.push({ x: col * 110, y: row * 60, width: 100, height: 50 });
    }
  }
  assert.equal(Platform.moveFocus(rects, 0, 'right'), 1);
  assert.equal(Platform.moveFocus(rects, 1, 'down'), 4);
  assert.equal(Platform.moveFocus(rects, 4, 'left'), 3);
  assert.equal(Platform.moveFocus(rects, 3, 'up'), 0);
  assert.equal(Platform.moveFocus(rects, 0, 'left'), 0); // borda: fica
  assert.equal(Platform.moveFocus([], 0, 'right'), -1);
});

test('manifest PWA instalável e service worker da casca', () => {
  const manifest = Platform.buildManifest();
  assert.equal(manifest.name, 'Hey Jarvis');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.lang, 'pt-BR');
  assert.ok(manifest.icons.length >= 1);
  assert.doesNotThrow(() => JSON.stringify(manifest));
  const sw = Platform.serviceWorkerSource('hey-jarvis-v6');
  assert.match(sw, /hey-jarvis-v6/);
  assert.match(sw, /addEventListener\('fetch'/);
  assert.match(sw, /method !== 'GET'/); // POST (nuvem/webhook) nunca vai pro cache
});

test('comandos falados de modo, carro e sincronização', () => {
  assert.equal(parseCommand('Hey Jarvis, modo tv').intent, 'mode.set');
  assert.equal(parseCommand('modo carro').params.mode, 'carro');
  assert.equal(parseCommand('ativa o modo celular').params.mode, 'celular');
  assert.equal(parseCommand('varredura do carro').intent, 'car.scan');
  assert.equal(parseCommand('checa os erros do carro antes de sair').intent, 'car.scan');
  assert.equal(parseCommand('qual a velocidade').intent, 'car.status');
  assert.equal(parseCommand('sincroniza agora').intent, 'sync.now');
  assert.equal(parseCommand('status da sincronização').intent, 'sync.status');
});
