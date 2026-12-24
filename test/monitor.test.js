'use strict';

/**
 * Monitoramento do PC/Notebook (pedido do usuário em 2026-12-22):
 * temperatura do equipamento, tempo ligado, memória interna e cada
 * disco — formatação, frases faláveis, alertas por limiar (uma vez,
 * na transição), histórico/gráfico, comandos de voz e os parsers da
 * camada de sensores por plataforma. Tudo com dados simulados.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Monitor = require('../src/core/monitor');
const { parseCommand } = require('../src/core/intents');
const System = require('../src/main/system');

const GB = 1024 ** 3;

const SNAPSHOT = {
  source: 'app',
  platform: 'win32',
  hostname: 'NOTEBOOK-EMERSON',
  cpuModel: 'Intel Core i7-12700H',
  cpuCores: 14,
  cpuUsagePercent: 37,
  temperature: { cpuC: 72, gpuC: 61, source: 'zona térmica ACPI (Windows)' },
  uptimeSeconds: 2 * 86400 + 3 * 3600 + 12 * 60,
  memory: { totalBytes: 16 * GB, usedBytes: 9.6 * GB, freeBytes: 6.4 * GB },
  disks: [
    { name: 'Disco C:', mount: 'C:\\', totalBytes: 512 * GB, freeBytes: 120 * GB },
    { name: 'Disco D:', mount: 'D:\\', totalBytes: 1024 * GB, freeBytes: 40 * GB },
  ],
  batteryPercent: 80,
  batteryCharging: true,
};

test('formatação: bytes, tempo ligado e temperatura em português', () => {
  assert.equal(Monitor.formatBytes(16 * GB), '16 GB');
  assert.equal(Monitor.formatBytes(6.4 * GB), '6,4 GB');
  assert.equal(Monitor.formatBytes(512 * 1024 ** 2), '512 MB');
  assert.equal(Monitor.formatBytes(null), '—');
  assert.equal(Monitor.formatUptime(2 * 86400 + 3 * 3600 + 12 * 60),
    '2 dias, 3 horas e 12 minutos');
  assert.equal(Monitor.formatUptime(3600), '1 hora');
  assert.equal(Monitor.formatUptime(45), '45 segundos');
  assert.equal(Monitor.formatUptimeShort(2 * 86400 + 3 * 3600), '2d 3h');
  assert.equal(Monitor.formatTemp(72), '72 °C');
  assert.equal(Monitor.formatTemp(null), '—');
});

test('normalização: retrato do app, formato antigo e navegador', () => {
  const snap = Monitor.normalizeSnapshot(SNAPSHOT);
  assert.equal(snap.temperature.cpuC, 72);
  assert.equal(snap.memory.usedPercent, 60);
  assert.equal(snap.disks.length, 2);
  assert.equal(snap.disks[0].usedPercent, 77);
  assert.equal(snap.disks[1].usedBytes, 984 * GB);

  const legacy = Monitor.normalizeSnapshot({
    totalMemGB: 16, freeMemGB: 4, usedMemPercent: 75,
    diskTotalGB: 512, diskFreeGB: 128, uptimeHours: 5.5,
  });
  assert.equal(legacy.memory.usedBytes, 12 * GB);
  assert.equal(legacy.disks[0].name, 'Disco principal');
  assert.equal(legacy.uptimeSeconds, 5.5 * 3600);
  assert.equal(legacy.temperature.cpuC, null); // sem sensor, sem inventar
});

test('frases faláveis por assunto: temperatura, tempo ligado, memória, discos', () => {
  assert.match(Monitor.describeMonitor(SNAPSHOT, 'temperature'),
    /processador a 72 °C, placa de vídeo a 61 °C/);
  assert.match(Monitor.describeMonitor(SNAPSHOT, 'uptime'),
    /ligado há 2 dias, 3 horas e 12 minutos/);
  assert.match(Monitor.describeMonitor(SNAPSHOT, 'memory'),
    /60% em uso — 9,6 GB usados, 6,4 GB livres de 16 GB/);
  const disks = Monitor.describeMonitor(SNAPSHOT, 'disks');
  assert.match(disks, /Seus 2 discos/);
  assert.match(disks, /Disco C:/);
  assert.match(disks, /Disco D:.*96% usado/);
  assert.match(disks, /quase cheio/); // D: em 96%
  const overview = Monitor.describeMonitor(SNAPSHOT, 'overview');
  assert.match(overview, /temperatura 72 °C \(CPU\)/);
  assert.match(overview, /CPU em 37%/);
  assert.match(overview, /2 discos, o mais cheio em 96%/);
  assert.match(overview, /bateria 80% carregando/);
});

test('sem sensor: temperatura indisponível dita com honestidade', () => {
  const noSensor = { ...SNAPSHOT, temperature: { cpuC: null, gpuC: null } };
  assert.match(Monitor.describeMonitor(noSensor, 'temperature'),
    /não está disponível neste equipamento/);
  const html = Monitor.renderMonitorHtml(noSensor, {});
  assert.match(html, /não disponível neste equipamento/);
  assert.match(html, /tile-unavailable/);
});

test('navegador: só o que ele expõe, sem inventar temperatura/disco', async () => {
  const snap = await Monitor.browserMonitorInfo({
    hardwareConcurrency: 8, deviceMemory: 8, onLine: true,
    getBattery: async () => ({ level: 0.64, charging: false }),
  }, { now: () => 90_000, memory: { usedJSHeapSize: 50 * 1024 ** 2, totalJSHeapSize: 80 * 1024 ** 2 } });
  assert.equal(snap.source, 'browser');
  assert.equal(snap.temperature.cpuC, null);
  assert.equal(snap.uptimeSeconds, null);
  assert.equal(snap.pageUptimeSeconds, 90);
  assert.deepEqual(snap.disks, []);
  assert.equal(snap.battery.percent, 64);
  assert.match(Monitor.describeMonitor(snap, 'temperature'), /neste navegador/);
  assert.match(Monitor.describeMonitor(snap, 'disks'), /navegador não expõe os discos/);
  assert.match(Monitor.describeMonitor(snap, 'memory'), /estimativa do navegador/);
  assert.match(Monitor.describeMonitor(snap, 'uptime'), /página do Jarvis está aberta há/);
  const html = Monitor.renderMonitorHtml(snap, {});
  assert.match(html, /só o que o navegador expõe/);
});

test('alertas por limiar: uma vez na transição, configurável', () => {
  const hot = {
    ...SNAPSHOT,
    temperature: { cpuC: 97, gpuC: null },
    memory: { totalBytes: 16 * GB, usedBytes: 15.2 * GB, freeBytes: 0.8 * GB },
  };
  const first = Monitor.evaluateAlerts(hot, null, []);
  const ids = first.alerts.map((a) => a.id);
  assert.ok(ids.includes('temp-critical'));
  assert.ok(ids.includes('memory-high'));
  assert.ok(ids.some((id) => id.startsWith('disk-full:')));
  // Segunda leitura igual: nada de novo (sem repetir o alerta).
  const second = Monitor.evaluateAlerts(hot, null, first.active);
  assert.deepEqual(second.alerts, []);
  assert.deepEqual(second.active, first.active);
  // Esfriou e liberou: sai do ativo; esquentar de novo alerta outra vez.
  const cool = Monitor.evaluateAlerts(SNAPSHOT, null, first.active);
  assert.ok(!cool.active.includes('temp-critical'));
  const hotAgain = Monitor.evaluateAlerts(hot, null, cool.active);
  assert.ok(hotAgain.alerts.some((a) => a.id === 'temp-critical'));
  // Limiar configurável + alertas desligados.
  const tolerant = Monitor.evaluateAlerts(
    { ...SNAPSHOT, temperature: { cpuC: 88, gpuC: null } },
    { tempWarnC: 90, tempCritC: 100 }, []);
  assert.ok(!tolerant.active.some((id) => id.startsWith('temp-')));
  const muted = Monitor.evaluateAlerts(hot, { alertsEnabled: false }, []);
  assert.deepEqual(muted.alerts, []);
  assert.ok(muted.active.length > 0); // ativo registra mesmo sem falar
});

test('ajustes do monitoramento: padrão, limites e saneamento', () => {
  const cfg = Monitor.normalizeMonitorSettings({
    intervalSeconds: 999, tempWarnC: 90, tempCritC: 80, memoryPercent: 5,
  });
  assert.equal(cfg.intervalSeconds, 60);
  assert.ok(cfg.tempCritC > cfg.tempWarnC);
  assert.equal(cfg.memoryPercent, 50);
  assert.equal(Monitor.normalizeMonitorSettings(null).intervalSeconds, 5);
  assert.equal(Monitor.normalizeMonitorSettings({ alertsEnabled: false }).alertsEnabled, false);
});

test('histórico curto e gráfico SVG simples', () => {
  const history = Monitor.createHistory(3);
  [60, 70, 80, 90].forEach((tempC, i) => {
    Monitor.pushSample(history, {
      ...SNAPSHOT, at: 1000 + i, temperature: { cpuC: tempC, gpuC: null },
    });
  });
  assert.equal(history.samples.length, 3); // aparado no limite
  assert.equal(history.samples[0].tempC, 70);
  const points = Monitor.chartPoints(history.samples, 'tempC', 200, 100, 100);
  assert.equal(points.split(' ').length, 3);
  assert.match(points, /^0,30 /); // 70/100 -> y=30
  const svg = Monitor.renderChartSvg(history);
  assert.match(svg, /<svg class="monitor-chart"/);
  assert.match(svg, /Temperatura °C/);
  assert.match(svg, /Memória %/);
  assert.match(Monitor.renderChartSvg(Monitor.createHistory()), /juntando amostras/);
});

test('painel: cartões, barra por disco e cartão compacto do Início', () => {
  const history = Monitor.createHistory();
  Monitor.pushSample(history, SNAPSHOT);
  Monitor.pushSample(history, { ...SNAPSHOT, temperature: { cpuC: 75, gpuC: 63 } });
  const html = Monitor.renderMonitorHtml(SNAPSHOT, { history });
  assert.match(html, /Monitoramento do computador/);
  assert.match(html, /🌡 Temperatura/);
  assert.match(html, /<b>72 °C<\/b>/);
  assert.match(html, /Tempo ligado/);
  assert.match(html, /2d 3h/);
  assert.match(html, /Memória interna/);
  assert.match(html, /Disco C:/);
  assert.match(html, /Disco D:/);
  assert.match(html, /monitor-bar/);
  assert.match(html, /Histórico recente/);
  assert.match(html, /Atualiza a cada 5s/);
  const compact = Monitor.renderMonitorHtml(SNAPSHOT, { compact: true });
  assert.match(compact, /Monitoramento do computador/);
  assert.doesNotMatch(compact, /Histórico recente/);
});

test('comandos de voz do monitoramento caem na intenção certa', () => {
  const cases = [
    ['monitoramento do computador', 'overview'],
    ['qual a temperatura do computador?', 'temperature'],
    ['o notebook está quente?', 'temperature'],
    ['há quanto tempo o computador está ligado?', 'uptime'],
    ['quanto de memória está usando?', 'memory'],
    ['uso de memória ram', 'memory'],
    ['como estão os discos?', 'disks'],
    ['quanto espaço livre no disco?', 'disks'],
  ];
  cases.forEach(([phrase, topic]) => {
    const result = parseCommand(phrase);
    assert.equal(result.intent, 'system.monitor', phrase);
    assert.equal(result.params.topic, topic, phrase);
  });
  assert.equal(parseCommand('monitoramento do computador').params.open, true);
  // Não rouba clima, carro nem diagnóstico antigo.
  assert.equal(parseCommand('qual a temperatura hoje?').intent, 'weather');
  assert.equal(parseCommand('temperatura do motor').intent, 'car.telemetry');
  assert.equal(parseCommand('há quanto tempo o carro está ligado').intent, 'car.telemetry');
  assert.equal(parseCommand('como está o computador?').intent, 'system.diagnosis');
  assert.match(parseCommand('ajuda').reply, /monitoramento do computador/);
});

test('sensores Linux: thermal/hwmon e escolha da leitura de CPU', () => {
  assert.equal(System.parseThermalZoneTemp('72000\n'), 72);
  assert.equal(System.parseThermalZoneTemp('0'), null);
  assert.equal(System.parseThermalZoneTemp('lixo'), null);
  assert.equal(System.pickCpuTemperature([
    { label: 'acpitz', celsius: 55 },
    { label: 'coretemp Core 0', celsius: 71 },
    { label: 'coretemp Core 1', celsius: 74 },
    { label: 'nvme', celsius: 48 },
  ]), 74);
  assert.equal(System.pickCpuTemperature([]), null);
});

test('sensores Windows/GPU: zona térmica ACPI e nvidia-smi', () => {
  // 3451 décimos de Kelvin = 71,95 °C
  assert.equal(System.parseWindowsThermalJson('{"CurrentTemperature":3451}'), 72);
  assert.equal(System.parseWindowsThermalJson(
    '[{"CurrentTemperature":3200},{"CurrentTemperature":3451}]'), 72);
  assert.equal(System.parseWindowsThermalJson(''), null);
  assert.equal(System.parseWindowsThermalJson('{"erro":true}'), null);
  assert.equal(System.parseNvidiaSmiTemp('61\n'), 61);
  assert.equal(System.parseNvidiaSmiTemp('55\n63\n'), 63);
  assert.equal(System.parseNvidiaSmiTemp('N/A'), null);
});

test('discos Linux: /proc/mounts só com sistema de arquivos real', () => {
  const mounts = System.parseProcMounts([
    '/dev/sda2 / ext4 rw,relatime 0 0',
    '/dev/sdb1 /mnt/dados ntfs3 rw 0 0',
    'tmpfs /run tmpfs rw 0 0',
    '/dev/loop0 /snap/core squashfs ro 0 0',
    '/dev/sda2 / ext4 rw,relatime 0 0',
    'proc /proc proc rw 0 0',
  ].join('\n'));
  assert.deepEqual(mounts, ['/', '/mnt/dados']);
  assert.ok(System.diskCandidates('win32').includes('C:\\'));
});

test('uso de CPU entre amostras', () => {
  assert.equal(System.cpuUsageBetween(
    { idle: 100, total: 1000 }, { idle: 300, total: 2000 }), 80);
  assert.equal(System.cpuUsageBetween(null, { idle: 1, total: 2 }), null);
  assert.equal(System.cpuUsageBetween(
    { idle: 100, total: 1000 }, { idle: 100, total: 1000 }), null);
});
