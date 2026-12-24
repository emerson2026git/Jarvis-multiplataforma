'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Car = require('../src/core/car');
const Platform = require('../src/core/platform');
const { parseCommand } = require('../src/core/intents');
const { createStore } = require('../src/main/store');

function hudComDados() {
  return Car.combineTelemetry({
    obd: {
      connected: true, speedKmh: 60, rpm: 2500, engineOnSeconds: 3600,
      engineTempC: 92, fuelLevelPercent: 50,
    },
  });
}

test('Meu painel é o quinto layout, com padrão clássico personalizável', () => {
  assert.deepEqual(Car.CAR_PANELS.map((p) => p.id),
    ['classico', 'mapa', 'esportivo', 'telemetria', 'meu-painel']);
  assert.equal(Car.normalizeCarPanel('meu-painel'), 'meu-painel');
  assert.equal(Car.carPanelLabel('meu-painel'), 'Meu painel');
  const padrao = Car.defaultCustomPanel();
  assert.equal(padrao.slots.left.content, 'rpm');
  assert.equal(padrao.slots.center.content, 'centro');
  assert.equal(padrao.slots.right.content, 'speed');
  assert.equal(padrao.color, 'ciano');
  assert.deepEqual(padrao.hiddenTiles, []);
});

test('personalização saneada: conteúdo/tamanho/cor/cartões inválidos caem no padrão', () => {
  const custom = Car.normalizeCustomPanel({
    slots: {
      left: { content: 'velocidade-maxima', size: 'gigante' },
      center: 'fuelLevelPercent',
      right: { content: 'engineTempC', size: 'grande' },
    },
    color: 'roxo',
    hiddenTiles: ['oilLevelPercent', 'oilLevelPercent', 'inventado'],
  });
  assert.equal(custom.slots.left.content, 'rpm');
  assert.equal(custom.slots.left.size, 'medio');
  assert.equal(custom.slots.center.content, 'fuelLevelPercent');
  assert.equal(custom.slots.right.content, 'engineTempC');
  assert.equal(custom.slots.right.size, 'grande');
  assert.equal(custom.color, 'ciano');
  assert.deepEqual(custom.hiddenTiles, ['oilLevelPercent']);
  assert.deepEqual(Car.normalizeCustomPanel(null), Car.defaultCustomPanel());
  assert.deepEqual(Car.normalizeCustomPanel('lixo'), Car.defaultCustomPanel());
});

test('mover/arrastar troca mostradores de lugar sem perder tamanho nem cor', () => {
  const custom = {
    slots: {
      left: { content: 'rpm', size: 'grande' },
      center: { content: 'centro', size: 'medio' },
      right: { content: 'speed', size: 'pequeno' },
    },
    color: 'vermelho', hiddenTiles: ['oilLevelPercent'],
  };
  const movido = Car.moveCustomSlot(custom, 'left', 'right');
  assert.equal(movido.slots.left.content, 'centro');
  assert.equal(movido.slots.center.content, 'rpm');
  assert.equal(movido.slots.center.size, 'grande'); // tamanho viaja junto
  assert.equal(movido.color, 'vermelho');
  assert.deepEqual(movido.hiddenTiles, ['oilLevelPercent']);
  // Borda: não sai do painel.
  assert.deepEqual(Car.moveCustomSlot(custom, 'left', 'left').slots, custom.slots);
  assert.deepEqual(Car.moveCustomSlot(custom, 'right', 'right').slots, custom.slots);
  // Arrastar da esquerda direto para a direita (swap).
  const arrastado = Car.swapCustomSlots(custom, 'left', 'right');
  assert.equal(arrastado.slots.left.content, 'speed');
  assert.equal(arrastado.slots.right.content, 'rpm');
  // Original intacto.
  assert.equal(custom.slots.left.content, 'rpm');
});

test('Meu painel renderiza posições, tamanhos, cor e cartões escondidos', () => {
  const custom = {
    slots: {
      left: { content: 'speed', size: 'grande' },
      center: { content: 'fuelLevelPercent', size: 'pequeno' },
      right: { content: 'rpm', size: 'medio' },
    },
    color: 'verde',
    hiddenTiles: ['oilLevelPercent', 'transmissionTempC'],
  };
  const html = Car.renderCarPanel(hudComDados(), { panel: 'meu-painel', custom });
  assert.match(html, /data-car-panel="meu-painel"/);
  assert.match(html, /color-verde/);
  assert.match(html, /--car-accent:#00e065/);
  assert.match(html, /data-custom-slot="left" data-custom-content="speed"/);
  assert.match(html, /data-custom-slot="center" data-custom-content="fuelLevelPercent"/);
  assert.match(html, /data-custom-slot="right" data-custom-content="rpm"/);
  assert.match(html, /gauge-size-grande/);
  assert.match(html, /gauge-size-pequeno/);
  assert.match(html, /data-gauge-needle="left"/); // ponteiro por posição
  assert.doesNotMatch(html, /Nível do óleo/);
  assert.doesNotMatch(html, /Temp\. câmbio/);
  assert.match(html, /Combustível/);
  // Assinatura muda com a personalização (redesenha), não com RPM solto.
  const a = Car.carPanelSignature(hudComDados(), { panel: 'meu-painel', custom });
  const b = Car.carPanelSignature(hudComDados(), {
    panel: 'meu-painel', custom: { ...custom, color: 'azul' },
  });
  assert.notEqual(a, b);
});

test('mostrador trocado mantém ponteiro e alerta do sinal', () => {
  const hudQuente = Car.combineTelemetry({
    obd: { connected: true, speedKmh: 0, rpm: 900, engineTempC: 118, fuelLevelPercent: 40 },
  });
  const custom = {
    slots: {
      left: { content: 'engineTempC', size: 'grande' },
      center: { content: 'nenhum', size: 'medio' },
      right: { content: 'speed', size: 'medio' },
    },
    color: 'ciano', hiddenTiles: [],
  };
  const model = Car.carPanelModel(hudQuente, { panel: 'meu-painel', custom });
  assert.equal(model.gauges.left.kind, 'engineTempC');
  assert.equal(model.gauges.left.status, 'critical');
  assert.equal(model.gauges.left.angle, Car.gaugeNeedleAngle(118, 40, 130));
  assert.equal(model.gauges.center, null);
  const html = Car.renderCarPanel(hudQuente, { panel: 'meu-painel', custom });
  assert.match(html, /slot-alert-critical/);
  assert.match(html, /118 °C/);
  assert.match(html, /slot-empty/);
  // Alerta continua no HUD, qualquer que seja o layout.
  assert.ok(model.alerts.some((a) => a.signal === 'engineTempC' && a.level === 'critical'));
});

test('mostradores de autonomia/consumo/tempo ligado com e sem dado', () => {
  const hud = hudComDados();
  const autonomia = Car.carGaugeValue('rangeKm', hud, { tankLiters: 50, avgConsumptionKmL: 10 });
  assert.equal(autonomia.value, 250); // 50% de 50 L × 10 km/l
  assert.match(autonomia.sourceLabel, /estimado/);
  const semConfig = Car.carGaugeValue('rangeKm', hud, {});
  assert.equal(semConfig.value, null);
  assert.equal(semConfig.display, '—');
  const consumo = Car.carGaugeValue('consumptionKmL', hud, { avgConsumptionKmL: 10.5 });
  assert.equal(consumo.display, '10,5 km/l');
  const tempo = Car.carGaugeValue('engineOnSeconds', hud, {});
  assert.equal(tempo.value, 3600);
  assert.equal(tempo.needleValue, 60); // ponteiro em minutos
  assert.equal(tempo.display, '1 h 00 min');
  const semDado = Car.carGaugeValue('engineTempC', Car.combineTelemetry({}), {});
  assert.equal(semDado.available, false);
  assert.equal(semDado.angle, null);
});

test('personalização persiste no store e restaurar volta ao padrão', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hey-jarvis-custom-'));
  const custom = {
    slots: {
      left: { content: 'speed', size: 'grande' },
      center: { content: 'nenhum', size: 'pequeno' },
      right: { content: 'fuelLevelPercent', size: 'medio' },
    },
    color: 'branco', hiddenTiles: ['oilPressureBar'],
  };
  const store = createStore(dir);
  const state = store.load();
  state.settings.car.panel = 'meu-painel';
  state.settings.car.custom = custom;
  state.settings.screenSize = '9';
  store.save(state);
  const again = createStore(dir).load();
  assert.equal(again.settings.car.panel, 'meu-painel');
  assert.deepEqual(again.settings.car.custom, custom);
  assert.equal(again.settings.screenSize, '9');
  // Restaurar padrão (o que o botão/comando faz).
  again.settings.car.custom = Car.defaultCustomPanel();
  store.save(again);
  assert.deepEqual(createStore(dir).load().settings.car.custom, Car.defaultCustomPanel());
  fs.rmSync(dir, { recursive: true, force: true });
});

test('voz: meu painel, personalizar painel e restaurar padrão', () => {
  assert.equal(parseCommand('meu painel').intent, 'car.panel');
  assert.equal(parseCommand('meu painel').params.panel, 'meu-painel');
  assert.equal(parseCommand('Hey Jarvis, coloca meu painel').params.panel, 'meu-painel');
  assert.equal(parseCommand('personalizar painel').intent, 'car.panel.customize');
  assert.equal(parseCommand('quero personalizar o painel do carro').intent, 'car.panel.customize');
  assert.equal(parseCommand('restaurar painel padrão').intent, 'car.panel.reset');
  assert.equal(parseCommand('painel clássico').params.panel, 'classico'); // antigos intactos
});

/* ---------------- Telas 7/9/10", horizontal e vertical ---------------- */

test('detecção automática: 7, 9 e 10 polegadas nas resoluções típicas', () => {
  assert.equal(Platform.detectScreen({ width: 1024, height: 600 }).inches, 7);
  assert.equal(Platform.detectScreen({ width: 1280, height: 720 }).inches, 9);
  assert.equal(Platform.detectScreen({ width: 1280, height: 800 }).inches, 10);
  assert.equal(Platform.detectScreen({ width: 1920, height: 1080 }).inches, 10);
  assert.equal(Platform.detectScreen({ width: 390, height: 844 }).inches, 7);
  assert.equal(Platform.snapScreenInches(7.4), 7);
  assert.equal(Platform.snapScreenInches(9.2), 9);
  assert.equal(Platform.snapScreenInches(10.1), 10);
});

test('orientação horizontal/vertical muda layout, colunas e escala', () => {
  const paisagem = Platform.detectScreen({ width: 1280, height: 720 });
  const retrato = Platform.detectScreen({ width: 720, height: 1280 });
  assert.equal(paisagem.orientation, 'paisagem');
  assert.equal(paisagem.layout, 'lado-a-lado');
  assert.equal(paisagem.tileColumns, 3);
  assert.equal(retrato.orientation, 'retrato');
  assert.equal(retrato.orientationLabel, 'vertical');
  assert.equal(retrato.layout, 'empilhado');
  assert.equal(retrato.tileColumns, 2);
  assert.equal(retrato.inches, paisagem.inches); // girar não muda a polegada
  assert.match(Platform.screenClass(retrato), /screen-9 screen-retrato screen-empilhado/);
  // Escala cresce com a tela: 7" < 9" < 10" na mesma orientação.
  const s7 = Platform.screenProfile(7, 'paisagem');
  const s9 = Platform.screenProfile(9, 'paisagem');
  const s10 = Platform.screenProfile(10, 'paisagem');
  assert.ok(s7.gaugeScale < s9.gaugeScale && s9.gaugeScale < s10.gaugeScale);
  assert.ok(s7.uiScale < s10.uiScale);
});

test('dpi/diagonal física quando a plataforma expõe; senão, estimada e honesta', () => {
  const fisica = Platform.detectScreen({ width: 1280, height: 720, devicePixelRatio: 2, dpi: 320 });
  assert.equal(fisica.confidence, 'fisica');
  assert.equal(fisica.inches, 9);
  const declarada = Platform.detectScreen({ width: 800, height: 480, physicalDiagonalInches: 10.1 });
  assert.equal(declarada.inches, 10);
  assert.equal(declarada.confidence, 'fisica');
  const estimada = Platform.detectScreen({ width: 1024, height: 600 });
  assert.equal(estimada.confidence, 'estimada');
  assert.match(Platform.screenReply(estimada), /7 polegadas horizontal \(estimada/);
});

test('tamanho forçado nos Ajustes vence a detecção; orientação segue a tela', () => {
  const forcada = Platform.resolveScreen('7', { width: 1280, height: 720 });
  assert.equal(forcada.inches, 7);
  assert.equal(forcada.forced, true);
  assert.equal(forcada.orientation, 'paisagem');
  const girada = Platform.resolveScreen('7', { width: 720, height: 1280 });
  assert.equal(girada.inches, 7);
  assert.equal(girada.orientation, 'retrato'); // girou, layout empilha
  assert.equal(Platform.resolveScreen('auto', { width: 1280, height: 720 }).inches, 9);
  assert.equal(Platform.normalizeScreenSize('10"'), '10');
  assert.equal(Platform.normalizeScreenSize('geladeira'), 'auto');
  assert.match(Platform.screenReply(forcada), /forçada nos Ajustes/);
});
