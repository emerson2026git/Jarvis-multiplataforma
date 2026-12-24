'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Car = require('../src/core/car');

test('OBD2: velocidade e RPM das respostas ELM327 simuladas', () => {
  assert.equal(Car.parseSpeedKmh('41 0D 3C\r>'), 60);
  assert.equal(Car.parseSpeedKmh('410D00'), 0);
  assert.equal(Car.parseRpm('41 0C 1A F8'), 1726);
  assert.equal(Car.parseSpeedKmh('NO DATA'), null);
  assert.equal(Car.parseVoltage('12.6V'), 12.6);
});

test('OBD2: códigos de falha do modo 03, traduzidos e com gravidade', () => {
  const codes = Car.parseDtcCodes('43 01 33 03 01 00 00');
  assert.deepEqual(codes, ['P0133', 'P0301']);
  assert.match(Car.describeDtc('P0133'), /Sonda lambda/);
  assert.equal(Car.dtcSeverity('P0301'), 'alta');
  assert.match(Car.describeDtc('C1234'), /chassi/); // desconhecido: explica o sistema
  assert.deepEqual(Car.parseDtcCodes('43 00 00'), []);
});

test('HUD: OBD2 vence GPS, RPM só com adaptador, sem fingir número', () => {
  const withObd = Car.carHudState({ obdSpeedKmh: 62, obdRpm: 2100, gpsSpeedMs: 10 });
  assert.equal(withObd.speedKmh, 62);
  assert.equal(withObd.speedSource, 'obd2');
  assert.equal(withObd.rpmZone, 'normal');
  const gpsOnly = Car.carHudState({ gpsSpeedMs: 16.7 });
  assert.equal(gpsOnly.speedKmh, 60);
  assert.equal(gpsOnly.rpm, null);
  assert.equal(gpsOnly.rpmLabel, '—');
  assert.match(gpsOnly.note, /OBD2/);
});

test('varredura sem adaptador: checklist guiado e aviso do não verificado', async () => {
  const scan = await Car.preDriveScan({});
  assert.equal(scan.scanned, false);
  assert.ok(scan.checklist.length >= 5);
  assert.match(scan.reply, /NÃO verifiquei/);
  assert.doesNotMatch(scan.reply, /nenhum código de erro/);
});

test('varredura com OBD2 simulado: sem erros e com erros sérios', async () => {
  const clean = {
    connected: true,
    query: async (cmd) => (cmd === '03' ? '43 00 00' : cmd === 'ATRV' ? '12.6V' : '41 0C 0C 80'),
  };
  const okScan = await Car.preDriveScan({ adapter: clean });
  assert.equal(okScan.scanned, true);
  assert.match(okScan.reply, /nenhum código de erro/);

  const faulty = {
    connected: true,
    query: async (cmd) => (cmd === '03' ? '43 03 01 04 20' : cmd === 'ATRV' ? '11.8V' : '41 0C 0C 80'),
  };
  const badScan = await Car.preDriveScan({ adapter: faulty });
  assert.equal(badScan.codes.length, 2);
  assert.match(badScan.reply, /P0301/);
  assert.match(badScan.reply, /não pegar estrada/);
  assert.match(badScan.reply, /Bateria/); // 11,8V avisa
});

test('CAN: decodifica sinal configurado do modelo (escala e endian)', () => {
  const definition = { id: 0x316, startByte: 2, length: 2, scale: 0.25, offset: 0, endian: 'big' };
  // raw 0x03E8 = 1000 -> 250 (ex.: RPM/velocidade conforme o mapa do carro)
  assert.equal(Car.decodeCanSignal({ id: 0x316, data: [0, 0, 0x03, 0xE8] }, definition), 250);
  assert.equal(Car.decodeCanSignal({ id: 0x999, data: [0, 0, 0x03, 0xE8] }, definition), null);
  const little = { ...definition, endian: 'little' };
  assert.equal(Car.decodeCanSignal({ id: 0x316, data: [0, 0, 0xE8, 0x03] }, little), 250);
});

test('CAN: fonte guarda último valor, descarta velho e avisa sem mapa', () => {
  let clock = 1000;
  let emit = null;
  const adapter = { connected: true, onFrame: (cb) => { emit = cb; } };
  const signals = {
    speed: { id: 0x200, startByte: 0, length: 1, scale: 1 },
    rpm: { id: 0x201, startByte: 0, length: 2, scale: 0.25 },
  };
  const can = Car.createCanSource({ adapter, signals, now: () => clock });
  emit({ id: 0x200, data: [58] });
  emit({ id: 0x201, data: [0x21, 0x00] }); // 8448 * 0,25 = 2112 RPM
  assert.equal(can.speedKmh(), 58);
  assert.equal(can.rpm(), 2112);
  clock += 5000; // quadro parou de chegar: não mostra número congelado
  assert.equal(can.speedKmh(), null);

  const semMapa = Car.createCanSource({ adapter: { connected: true, onFrame: () => {} }, signals: {} });
  assert.equal(semMapa.configured, false);
  assert.match(semMapa.note(), /variam por montadora\/modelo/);
});

test('telemetria combinada: CAN > OBD2 > GPS, com origem de cada número', () => {
  let emit = null;
  const can = Car.createCanSource({
    adapter: { connected: true, onFrame: (cb) => { emit = cb; } },
    signals: { speed: { id: 0x200, startByte: 0, length: 1 }, rpm: { id: 0x201, startByte: 0, length: 2, scale: 0.25 } },
  });
  emit({ id: 0x200, data: [70] });
  const hud = Car.combineTelemetry({
    can,
    obd: { connected: true, speedKmh: 62, rpm: 2000 },
    gpsSpeedMs: 10,
  });
  assert.equal(hud.speedKmh, 70);
  assert.equal(hud.speedSource, 'can');
  assert.equal(hud.rpm, 2000); // CAN sem quadro de RPM: cai para OBD2
  assert.equal(hud.rpmSource, 'obd2');

  const semNada = Car.combineTelemetry({});
  assert.equal(semNada.speedKmh, null);
  assert.match(semNada.note, /checklist/);
  assert.match(Car.carStatusReply(semNada), /Sem dados|sem dados/);
});

test('OBD2 telemetria: PIDs de tempo ligado, temperaturas e combustível', () => {
  assert.equal(Car.parseEngineOnSeconds('41 1F 0E 10'), 3600); // 1 h ligado
  assert.equal(Car.parseEngineTempC('41 05 84'), 92); // 132 - 40
  assert.equal(Car.parseOilTempC('41 5C 96'), 110); // 150 - 40
  assert.equal(Car.parseFuelLevelPercent('41 2F 80'), 50.2);
  assert.equal(Car.parseEngineTempC('NO DATA'), null); // PID sem suporte
  assert.equal(Car.parseFuelLevelPercent('41 0D 3C'), null); // outro PID não vaza
});

test('OBD2 telemetria: leitura completa marca PID ausente como indisponível', async () => {
  const responses = {
    '010D': '41 0D 00', '010C': '41 0C 0C 80', '011F': '41 1F 02 58',
    '0105': '41 05 84', '015C': 'NO DATA', '012F': '41 2F CC', ATRV: '13.9V',
  };
  const adapter = { connected: true, query: async (cmd) => responses[cmd] || 'NO DATA' };
  const obd = await Car.readObdTelemetry(adapter);
  assert.equal(obd.engineOnSeconds, 600);
  assert.equal(obd.engineTempC, 92);
  assert.equal(obd.fuelLevelPercent, 80);
  assert.equal(obd.oilTempC, null);
  assert.deepEqual(obd.unavailable, ['oilTempC']);
});

test('CAN telemetria: câmbio, pressão (kPa->bar) e nível do óleo do mapa', () => {
  let emit = null;
  const can = Car.createCanSource({
    adapter: { connected: true, onFrame: (cb) => { emit = cb; } },
    signals: {
      transmissionTempC: { id: 0x300, startByte: 0, length: 1, offset: -40 },
      oilPressureBar: { id: 0x301, startByte: 0, length: 2, scale: 1, unit: 'kPa' },
      oilLevelPercent: { id: 0x302, startByte: 0, length: 1 },
      fuelLevelPercent: { id: 0x303, startByte: 0, length: 1 },
    },
  });
  emit({ id: 0x300, data: [125] }); // 85 °C
  emit({ id: 0x301, data: [0x00, 0xF0] }); // 240 kPa = 2,4 bar
  emit({ id: 0x302, data: [68] });
  emit({ id: 0x303, data: [250] }); // fora da faixa plausível: descartado
  const values = can.telemetry();
  assert.equal(values.transmissionTempC, 85);
  assert.equal(values.oilPressureBar, 2.4);
  assert.equal(values.oilLevelPercent, 68);
  assert.equal(values.fuelLevelPercent, null);
  assert.match(can.note(), /temp\. câmbio/);
});

test('telemetria combinada: grade com origem e indisponível sem inventar', () => {
  let emit = null;
  const can = Car.createCanSource({
    adapter: { connected: true, onFrame: (cb) => { emit = cb; } },
    signals: {
      transmissionTempC: { id: 0x300, startByte: 0, length: 1, offset: -40 },
      oilPressureBar: { id: 0x301, startByte: 0, length: 1, scale: 0.1 },
    },
  });
  emit({ id: 0x300, data: [125] });
  emit({ id: 0x301, data: [24] }); // 2,4 bar
  const hud = Car.combineTelemetry({
    can,
    obd: {
      connected: true, speedKmh: 0, rpm: 800, engineOnSeconds: 3725,
      engineTempC: 92, fuelLevelPercent: 68,
    },
  });
  const tiles = Object.fromEntries(hud.tiles.map((t) => [t.name, t]));
  assert.equal(hud.tiles.length, 6);
  assert.equal(tiles.engineOnSeconds.display, '1 h 02 min');
  assert.equal(tiles.engineOnSeconds.sourceLabel, 'OBD2');
  assert.equal(tiles.engineTempC.display, '92 °C');
  assert.equal(tiles.transmissionTempC.sourceLabel, 'rede CAN');
  assert.equal(tiles.oilPressureBar.display, '2,4 bar');
  assert.equal(tiles.fuelLevelPercent.display, '68%');
  assert.equal(tiles.oilLevelPercent.available, false);
  assert.equal(tiles.oilLevelPercent.display, '—');
  assert.equal(tiles.oilLevelPercent.sourceLabel, 'não disponível neste carro');
  assert.match(hud.note, /Não disponível neste carro: nível do óleo/);
  assert.equal(hud.alerts.length, 0);
});

test('alertas por limiar: motor quente, óleo e reserva falam curto', () => {
  const hud = Car.combineTelemetry({
    obd: {
      connected: true, rpm: 900, engineTempC: 118, fuelLevelPercent: 6,
      transmissionTempC: 112, oilPressureBar: 0.4, oilLevelPercent: 15,
    },
  });
  const bySignal = Object.fromEntries(hud.alerts.map((a) => [a.signal, a]));
  assert.equal(bySignal.engineTempC.level, 'critical');
  assert.match(bySignal.engineTempC.message, /Encosta com segurança/);
  assert.equal(bySignal.transmissionTempC.level, 'warning');
  assert.equal(bySignal.oilPressureBar.level, 'critical');
  assert.match(bySignal.oilPressureBar.message, /desliga o motor/);
  assert.equal(bySignal.oilLevelPercent.level, 'warning');
  assert.equal(bySignal.fuelLevelPercent.level, 'critical');
  assert.match(bySignal.fuelLevelPercent.message, /reserva/);
  const tiles = Object.fromEntries(hud.tiles.map((t) => [t.name, t]));
  assert.equal(tiles.engineTempC.status, 'critical');
  assert.equal(tiles.fuelLevelPercent.status, 'critical');
  // Motor desligado: pressão zero é o esperado, não alerta.
  const parado = Car.combineTelemetry({ obd: { connected: true, rpm: 0, oilPressureBar: 0 } });
  assert.equal(parado.alerts.length, 0);
});

test('tempo ligado calculado: conta do RPM e zera ao desligar', () => {
  let clock = 100000;
  const tracker = Car.createEngineRunTracker({ now: () => clock });
  tracker.update({ rpm: 0 });
  assert.equal(tracker.seconds(), null);
  tracker.update({ rpm: 850 });
  clock += 125000;
  assert.equal(tracker.seconds(), 125);
  const hud = Car.combineTelemetry({ calculatedEngineOnSeconds: tracker.seconds() });
  assert.equal(hud.telemetry.engineOnSeconds.sourceLabel, 'calculado');
  assert.equal(hud.telemetry.engineOnSeconds.display, '2 min');
  tracker.update({ rpm: 0 });
  assert.equal(tracker.seconds(), null);
  // Tempo real do OBD2 manda e o calculado continua dali.
  tracker.update({ engineOnSeconds: 3600 });
  clock += 60000;
  assert.equal(tracker.seconds(), 3660);
});

test('comandos de telemetria: resposta por sinal e indisponível honesto', () => {
  const { parseCommand } = require('../src/core/intents');
  const cases = {
    'como está a temperatura do motor?': 'engineTempC',
    'temperatura do câmbio': 'transmissionTempC',
    'pressão do óleo': 'oilPressureBar',
    'nível do óleo': 'oilLevelPercent',
    'quanto tem de combustível?': 'fuelLevelPercent',
    'há quanto tempo o carro está ligado?': 'engineOnSeconds',
  };
  Object.entries(cases).forEach(([phrase, signal]) => {
    const parsed = parseCommand(phrase);
    assert.equal(parsed.intent, 'car.telemetry', phrase);
    assert.equal(parsed.params.signal, signal, phrase);
  });
  assert.equal(parseCommand('como está o clima?').intent, 'weather'); // não rouba o clima

  const hud = Car.combineTelemetry({
    obd: { connected: true, rpm: 800, engineTempC: 92, fuelLevelPercent: 68, engineOnSeconds: 3725 },
  });
  assert.match(Car.carSignalReply(hud, 'engineTempC'), /92 graus.*líquido de arrefecimento.*OBD2/);
  assert.match(Car.carSignalReply(hud, 'fuelLevelPercent'), /68% do tanque/);
  assert.match(Car.carSignalReply(hud, 'engineOnSeconds'), /ligado há 1 hora e 2 minutos/);
  assert.match(Car.carSignalReply(hud, 'transmissionTempC'), /não disponível neste carro.*rede CAN mapeada/);
  assert.match(Car.carSignalReply(hud, 'oilPressureBar'), /não disponível neste carro/);
});

test('varredura completa: relatório inclui telemetria e alerta crítico', async () => {
  const responses = {
    '03': '43 00 00', '010D': '41 0D 00', '010C': '41 0C 0C 80',
    '011F': '41 1F 0E 10', '0105': '41 05 9C', '015C': 'NO DATA',
    '012F': '41 2F 14', ATRV: '13.9V',
  };
  let emit = null;
  const can = Car.createCanSource({
    adapter: { connected: true, onFrame: (cb) => { emit = cb; } },
    signals: {
      transmissionTempC: { id: 0x300, startByte: 0, length: 1, offset: -40 },
      oilPressureBar: { id: 0x301, startByte: 0, length: 1, scale: 0.1 },
      oilLevelPercent: { id: 0x302, startByte: 0, length: 1 },
    },
  });
  emit({ id: 0x300, data: [125] }); // câmbio 85 °C
  emit({ id: 0x301, data: [24] }); // óleo 2,4 bar
  emit({ id: 0x302, data: [68] }); // nível do óleo 68%
  const scan = await Car.preDriveScan({
    adapter: { connected: true, query: async (cmd) => responses[cmd] || 'NO DATA' },
    can,
  });
  assert.equal(scan.scanned, true);
  assert.match(scan.reply, /nenhum código de erro/);
  assert.match(scan.reply, /tempo ligado 1 h 00 min \(OBD2\)/);
  assert.match(scan.reply, /temp\. motor 116 °C \(OBD2\)/);
  assert.match(scan.reply, /temp\. câmbio 85 °C \(rede CAN\)/);
  assert.match(scan.reply, /pressão do óleo 2,4 bar \(rede CAN\)/);
  assert.match(scan.reply, /nível do óleo 68% \(rede CAN\)/);
  assert.match(scan.reply, /combustível 8% \(OBD2\)/);
  assert.match(scan.reply, /temperatura do motor em 116 graus/); // alerta crítico
  assert.match(scan.reply, /Resolve o alerta crítico antes de sair/);
  assert.doesNotMatch(scan.reply, /Pode sair tranquilo/);
});
