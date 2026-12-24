'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Car = require('../src/core/car');
const { parseCommand } = require('../src/core/intents');

function hudWithData() {
  return Car.combineTelemetry({
    obd: {
      connected: true, speedKmh: 62, rpm: 2100,
      engineOnSeconds: 3600, engineTempC: 92, fuelLevelPercent: 50,
    },
  });
}

test('painéis: catálogo com os 4 layouts + Meu painel e padrão clássico', () => {
  assert.deepEqual(Car.CAR_PANELS.map((p) => p.id),
    ['classico', 'mapa', 'esportivo', 'telemetria', 'meu-painel']);
  assert.equal(Car.normalizeCarPanel('esportivo'), 'esportivo');
  assert.equal(Car.normalizeCarPanel('inexistente'), 'classico');
  assert.equal(Car.normalizeCarPanel(undefined), 'classico');
  assert.equal(Car.normalizeCarCenter('musica'), 'musica');
  assert.equal(Car.normalizeCarCenter('x'), 'auto');
});

test('ponteiro: ângulo por valor, limites e sem dado', () => {
  assert.equal(Car.gaugeNeedleAngle(0, 0, 8000), -120);
  assert.equal(Car.gaugeNeedleAngle(4000, 0, 8000), 0);
  assert.equal(Car.gaugeNeedleAngle(8000, 0, 8000), 120);
  assert.equal(Car.gaugeNeedleAngle(120, 0, 240), 0);
  assert.equal(Car.gaugeNeedleAngle(99999, 0, 8000), 120); // trava no máximo
  assert.equal(Car.gaugeNeedleAngle(-50, 0, 240), -120); // trava no mínimo
  assert.equal(Car.gaugeNeedleAngle(null, 0, 8000), null);
  const ticks = Car.gaugeTicks({ min: 0, max: 8000, majorStep: 1000, minorStep: 500 });
  assert.equal(ticks.filter((t) => t.major).length, 9);
  assert.equal(ticks[0].angle, -120);
  assert.equal(ticks[ticks.length - 1].angle, 120);
});

test('mostrador SVG: ponteiro, faixa vermelha e sem dado estacionado', () => {
  const svg = Car.gaugeSvg({
    kind: 'rpm', value: 7000, min: 0, max: 8000,
    majorStep: 1000, minorStep: 500, redlineFrom: Car.RPM_REDLINE_FROM,
  });
  assert.match(svg, /data-gauge-needle="rpm"/);
  assert.match(svg, /rotate\(90deg\)/); // 7000/8000 da varredura de 240°
  assert.match(svg, /gauge-redline/);
  assert.match(svg, />7<\/text>/); // número em milhares
  const semDado = Car.gaugeSvg({ kind: 'speed', value: null, min: 0, max: 240 });
  assert.match(semDado, /gauge-nodata/);
  assert.match(semDado, /rotate\(-120deg\)/);
  assert.match(semDado, />—<\/text>/);
});

test('layouts renderizam com dados: clássico, mapa, esportivo, telemetria', () => {
  const hud = hudWithData();
  const extras = {
    clock: '16:11', outsideTempC: 38, gear: 'P',
    tankLiters: 50, avgConsumptionKmL: 10,
    music: { title: 'Suet', artist: 'Grupo Menos é Mais', playing: true },
  };
  const classico = Car.renderCarPanel(hud, { panel: 'classico', extras });
  assert.match(classico, /data-car-panel="classico"/);
  assert.match(classico, /data-gauge-needle="rpm"/);
  assert.match(classico, /data-gauge-needle="speed"/);
  assert.match(classico, /16:11/);
  assert.match(classico, /38,0°C fora/);
  assert.match(classico, /car-top-gear[^>]*>P</);
  assert.match(classico, /250 km/); // autonomia estimada 50% de 50l a 10 km/l
  assert.match(classico, /10,0 km\/l/);

  const mapa = Car.renderCarPanel(hud, { panel: 'mapa', extras });
  assert.match(mapa, /data-car-panel="mapa"/);
  assert.match(mapa, /gauge-mini/);
  assert.match(mapa, /data-car-digital="speed">62</);

  const esportivo = Car.renderCarPanel(hud, { panel: 'esportivo', extras });
  assert.match(esportivo, /data-car-panel="esportivo"/);
  assert.match(esportivo, /gauge-sport/);
  assert.match(esportivo, /gauge-redline/);
  assert.match(esportivo, /sport-gear[^>]*>P</);
  // Centro do mostrador único é a velocidade digital.
  assert.match(esportivo, /data-gauge-value="rpm"[^>]*>62</);

  const telemetria = Car.renderCarPanel(hud, { panel: 'telemetria', extras });
  assert.match(telemetria, /data-car-panel="telemetria"/);
  assert.match(telemetria, /id="car-telemetry"/);
  assert.match(telemetria, /Temp\. motor/);
  assert.match(telemetria, /92 °C/);
});

test('layouts sem dados: nada inventado, indisponível honesto', () => {
  const hud = Car.combineTelemetry({});
  for (const panel of ['classico', 'mapa', 'esportivo', 'telemetria', 'meu-painel']) {
    const html = Car.renderCarPanel(hud, { panel });
    assert.match(html, new RegExp(`data-car-panel="${panel}"`));
    assert.doesNotMatch(html, /NaN|undefined/);
  }
  const classico = Car.renderCarPanel(hud, { panel: 'classico' });
  assert.match(classico, /gauge-nodata/);
  assert.match(classico, /car-top-gear[^>]*>—</); // marcha sem leitura
  const telemetria = Car.renderCarPanel(hud, { panel: 'telemetria' });
  assert.match(telemetria, /não disponível neste carro/);
});

test('centro configurável: preferência, fallback honesto e automático', () => {
  const hud = hudWithData();
  const musica = Car.carCenterModel(hud, {
    music: { title: 'Suet', artist: 'Grupo Menos é Mais', playing: true },
  }, 'musica');
  assert.equal(musica.kind, 'musica');
  assert.equal(musica.fallback, false);

  // Pediu mapa sem navegação ativa: cai para o que houver e avisa.
  const semMapa = Car.carCenterModel(hud, { tankLiters: 50, avgConsumptionKmL: 10 }, 'mapa');
  assert.equal(semMapa.kind, 'autonomia');
  assert.equal(semMapa.fallback, true);
  assert.match(semMapa.note, /Sem navegação ativa/);

  const comMapa = Car.carCenterModel(hud, {
    navigation: { destination: 'Casa', eta: '18:50', nextInstruction: 'Vire à direita' },
  }, 'mapa');
  assert.equal(comMapa.kind, 'mapa');
  assert.match(comMapa.big, /Casa/);

  // Automático sem nada: resumo com o que houver, sem inventar.
  const resumo = Car.carCenterModel(Car.combineTelemetry({}), { clock: '18:20' }, 'auto');
  assert.equal(resumo.kind, 'resumo');
  assert.equal(resumo.big, '18:20');

  // Autonomia só estima com tanque + consumo configurados.
  const semConfig = Car.carExtrasModel(hud, {});
  assert.equal(semConfig.rangeKm, null);
  assert.equal(semConfig.consumptionKmL, null);
});

test('trocar de painel não perde telemetria nem alertas', () => {
  const hud = Car.combineTelemetry({
    obd: { connected: true, speedKmh: 0, rpm: 900, engineTempC: 118, fuelLevelPercent: 5 },
  });
  assert.ok(hud.alerts.length >= 2);
  for (const panel of Car.CAR_PANELS.map((p) => p.id)) {
    const model = Car.carPanelModel(hud, { panel });
    assert.equal(model.alerts.length, hud.alerts.length);
    assert.equal(model.tiles.length, 6);
    assert.equal(model.gauges.rpm.value, 900);
  }
  // Assinatura ignora velocidade/RPM (ponteiro anima), mas pega layout.
  const a = Car.carPanelSignature(hud, { panel: 'classico' });
  const hud2 = Car.combineTelemetry({
    obd: { connected: true, speedKmh: 80, rpm: 3000, engineTempC: 118, fuelLevelPercent: 5 },
  });
  assert.equal(Car.carPanelSignature(hud2, { panel: 'classico' }), a);
  assert.notEqual(Car.carPanelSignature(hud, { panel: 'esportivo' }), a);
});

test('voz: painel clássico/mapa/esportivo/telemetria', () => {
  assert.equal(parseCommand('painel clássico').intent, 'car.panel');
  assert.equal(parseCommand('painel clássico').params.panel, 'classico');
  assert.equal(parseCommand('Hey Jarvis, painel mapa').params.panel, 'mapa');
  assert.equal(parseCommand('troca o painel para esportivo').params.panel, 'esportivo');
  assert.equal(parseCommand('coloca o painel telemetria').params.panel, 'telemetria');
  assert.equal(parseCommand('painel do carro esportivo').params.panel, 'esportivo');
  assert.match(parseCommand('painel esportivo').reply, /esportivo/);
  // Não rouba comandos vizinhos.
  assert.notEqual(parseCommand('modo carro').intent, 'car.panel');
  assert.notEqual(parseCommand('como está o clima?').intent, 'car.panel');
});
