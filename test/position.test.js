'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const pos = require('../src/core/position');

/* Área útil com deslocamento (ex.: segundo monitor / barra de tarefas). */
const AREA = { x: 100, y: 50, width: 1920, height: 1040 };
const PILL = { width: 560, height: 92 };
const PANEL = { width: 720, height: 680 };

test('são 6 posições, padrão central superior', () => {
  assert.equal(pos.POSITIONS.length, 6);
  assert.equal(pos.DEFAULT_POSITION, 'top-center');
  assert.deepEqual(pos.POSITIONS.map((p) => p.id), [
    'top-left', 'top-center', 'top-right',
    'bottom-left', 'bottom-center', 'bottom-right',
  ]);
});

test('posição inválida ou ausente cai no padrão', () => {
  for (const bad of [undefined, null, '', 'meio', 'TOP-CENTER', 42]) {
    assert.equal(pos.normalizePosition(bad), 'top-center');
    assert.equal(pos.positionClass(bad), 'pos-top-center');
  }
});

test('direção de abertura: topo abre para baixo, embaixo abre para cima', () => {
  for (const id of ['top-left', 'top-center', 'top-right']) {
    assert.equal(pos.describePosition(id).panelDirection, 'down', id);
  }
  for (const id of ['bottom-left', 'bottom-center', 'bottom-right']) {
    assert.equal(pos.describePosition(id).panelDirection, 'up', id);
  }
});

test('alinhamento horizontal por posição', () => {
  assert.equal(pos.describePosition('top-left').alignItems, 'flex-start');
  assert.equal(pos.describePosition('bottom-left').alignItems, 'flex-start');
  assert.equal(pos.describePosition('top-center').alignItems, 'center');
  assert.equal(pos.describePosition('bottom-center').alignItems, 'center');
  assert.equal(pos.describePosition('top-right').alignItems, 'flex-end');
  assert.equal(pos.describePosition('bottom-right').alignItems, 'flex-end');
});

test('central superior: centro horizontal, encostado no topo com margem', () => {
  const b = pos.computeBounds(AREA, PILL, 'top-center');
  assert.equal(b.x, 100 + (1920 - 560) / 2);
  assert.equal(b.y, 50 + 8);
  assert.equal(b.width, 560);
  assert.equal(b.height, 92);
});

test('central inferior: centro horizontal, encostado embaixo', () => {
  const b = pos.computeBounds(AREA, PILL, 'bottom-center');
  assert.equal(b.x, 100 + (1920 - 560) / 2);
  assert.equal(b.y, 50 + 1040 - 92 - 8);
});

test('quatro cantos encostam nas bordas certas', () => {
  assert.deepEqual(pos.computeBounds(AREA, PILL, 'top-left'),
    { x: 108, y: 58, width: 560, height: 92 });
  assert.deepEqual(pos.computeBounds(AREA, PILL, 'top-right'),
    { x: 100 + 1920 - 560 - 8, y: 58, width: 560, height: 92 });
  assert.deepEqual(pos.computeBounds(AREA, PILL, 'bottom-left'),
    { x: 108, y: 50 + 1040 - 92 - 8, width: 560, height: 92 });
  assert.deepEqual(pos.computeBounds(AREA, PILL, 'bottom-right'),
    { x: 100 + 1920 - 560 - 8, y: 50 + 1040 - 92 - 8, width: 560, height: 92 });
});

test('painel expandido embaixo cresce para cima a partir da mesma borda', () => {
  const pill = pos.computeBounds(AREA, PILL, 'bottom-right');
  const panel = pos.computeBounds(AREA, PANEL, 'bottom-right');
  // Borda inferior e borda direita coincidem: o painel abre para cima/esquerda.
  assert.equal(panel.y + panel.height, pill.y + pill.height);
  assert.equal(panel.x + panel.width, pill.x + pill.width);
});

test('painel expandido no topo cresce para baixo a partir da mesma borda', () => {
  const pill = pos.computeBounds(AREA, PILL, 'top-left');
  const panel = pos.computeBounds(AREA, PANEL, 'top-left');
  assert.equal(panel.y, pill.y);
  assert.equal(panel.x, pill.x);
});

test('margem personalizada e margem zero', () => {
  assert.equal(pos.computeBounds(AREA, PILL, 'top-left', 20).x, 120);
  assert.equal(pos.computeBounds(AREA, PILL, 'top-left', 0).x, 100);
  assert.equal(pos.computeBounds(AREA, PILL, 'bottom-right', 0).y, 50 + 1040 - 92);
});

test('janela maior que a área útil é limitada e nunca sai dela', () => {
  const small = { x: 0, y: 0, width: 800, height: 600 };
  for (const { id } of pos.POSITIONS) {
    const b = pos.computeBounds(small, { width: 2000, height: 2000 }, id);
    assert.equal(b.width, 800, id);
    assert.equal(b.height, 600, id);
    assert.equal(b.x, 0, id);
    assert.equal(b.y, 0, id);
  }
});

test('rótulos em português para o seletor', () => {
  assert.deepEqual(pos.POSITIONS.map((p) => p.label), [
    'Esquerda superior', 'Central superior', 'Direita superior',
    'Esquerda inferior', 'Central inferior', 'Direita inferior',
  ]);
});
