'use strict';

/**
 * Diagnóstico e monitoramento reais do PC/Notebook (processo principal).
 *
 * Pedido do usuário em 2026-12-22: temperatura do equipamento, há
 * quanto tempo está ligado, consumo da memória interna e consumo de
 * cada disco (somando CPU e bateria quando houver).
 *
 * Camada de sensores trocável por plataforma, sem dependência nova:
 * - Uptime, RAM e CPU: módulo `os` do Node (+ amostragem de uso).
 * - Cada disco: `fs.statfsSync` em cada montagem real (Windows: letras
 *   de unidade existentes; macOS: / e /Volumes/*; Linux: montagens de
 *   sistema de arquivos real em /proc/mounts).
 * - Temperatura: o que o sistema expuser, sem inventar —
 *   Linux: /sys/class/thermal e /sys/class/hwmon;
 *   Windows: zona térmica ACPI via CIM (MSAcpi_ThermalZoneTemperature),
 *   que muitos equipamentos/firmwares não expõem;
 *   GPU NVIDIA: nvidia-smi quando presente (qualquer plataforma);
 *   macOS: não expõe sem ferramenta externa/sudo — fica indisponível.
 *   Sem sensor acessível, cpuC/gpuC voltam null e a tela diz
 *   "não disponível neste equipamento".
 * - Bateria: o processo principal não expõe; o renderer completa com
 *   navigator.getBattery() quando o sistema oferece.
 *
 * A leitura de temperatura via processo externo é cacheada (15 s) para
 * o painel ao vivo não disparar PowerShell/nvidia-smi a cada segundo.
 */
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const GB = 1024 ** 3;
const round1 = (n) => Math.round(n * 10) / 10;

/* ------------------------------------------------------------------ */
/* Discos: cada montagem real                                          */
/* ------------------------------------------------------------------ */

const LINUX_REAL_FS = new Set([
  'ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'ntfs', 'ntfs3',
  'vfat', 'exfat', 'fuseblk', 'apfs', 'hfsplus',
]);

/** /proc/mounts -> montagens de disco real (puro, testável). */
function parseProcMounts(text) {
  const mounts = [];
  const seen = new Set();
  String(text || '').split('\n').forEach((line) => {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) return;
    const [device, mountRaw, type] = parts;
    if (!LINUX_REAL_FS.has(type)) return;
    if (device.startsWith('/dev/loop')) return; // snap e afins
    const mount = mountRaw.replace(/\\040/g, ' ');
    if (mount.startsWith('/snap') || mount.startsWith('/var/lib/docker')) return;
    if (seen.has(mount)) return;
    seen.add(mount);
    mounts.push(mount);
  });
  return mounts;
}

/** Candidatos a disco por plataforma (antes de conferir existência). */
function diskCandidates(platform, env) {
  const e = env || process.env;
  if (platform === 'win32') {
    const letters = [];
    for (let code = 65; code <= 90; code += 1) {
      letters.push(`${String.fromCharCode(code)}:\\`);
    }
    return letters;
  }
  if (platform === 'darwin') {
    const candidates = ['/'];
    try {
      fs.readdirSync('/Volumes').forEach((name) => candidates.push(`/Volumes/${name}`));
    } catch { /* sem /Volumes legível */ }
    return candidates;
  }
  // Linux e afins: montagens reais; reserva a home e a raiz.
  try {
    const mounts = parseProcMounts(fs.readFileSync('/proc/mounts', 'utf8'));
    if (mounts.length) return mounts;
  } catch { /* sem /proc/mounts */ }
  return ['/', e.HOME || os.homedir()].filter(Boolean);
}

function diskName(mount, platform) {
  if (platform === 'win32') return `Disco ${mount.replace(/\\$/, '')}`;
  if (mount === '/') return 'Disco principal';
  const base = path.posix.basename(mount);
  return base ? `Disco ${base}` : mount;
}

/** Lê cada disco com statfs; duplicado (mesmo total/livre) entra uma vez. */
function listDisks(platform) {
  if (typeof fs.statfsSync !== 'function') return [];
  const disks = [];
  const seen = new Set();
  diskCandidates(platform).forEach((mount) => {
    try {
      const stats = fs.statfsSync(mount);
      const total = stats.blocks * stats.bsize;
      const free = stats.bavail * stats.bsize;
      if (!total) return;
      const key = `${total}:${free}:${stats.blocks}`;
      // Bind mount / volume repetido: mesmo tamanho e mesmo livre.
      // (Dois discos gêmeos de verdade são raros; a raiz/home já basta.)
      if (seen.has(key) && mount !== '/') return;
      seen.add(key);
      disks.push({
        name: diskName(mount, platform),
        mount,
        totalBytes: total,
        freeBytes: free,
        usedBytes: Math.max(0, total - free),
      });
    } catch { /* unidade vazia/sem permissão: fora da lista */ }
  });
  return disks;
}

/* ------------------------------------------------------------------ */
/* CPU: uso real por amostragem dos tempos                             */
/* ------------------------------------------------------------------ */

function cpuTimes() {
  return (os.cpus() || []).reduce((acc, cpu) => {
    const t = cpu.times || {};
    acc.idle += t.idle || 0;
    acc.total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) +
      (t.irq || 0) + (t.idle || 0);
    return acc;
  }, { idle: 0, total: 0 });
}

/** % de uso entre duas amostras de tempos (puro, testável). */
function cpuUsageBetween(before, after) {
  if (!before || !after) return null;
  const totalDiff = after.total - before.total;
  const idleDiff = after.idle - before.idle;
  if (totalDiff <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((1 - idleDiff / totalDiff) * 100)));
}

let lastCpuSample = null;
async function sampleCpuUsage() {
  const now = cpuTimes();
  const usage = cpuUsageBetween(lastCpuSample, now);
  lastCpuSample = now;
  if (usage != null) return usage;
  // Primeira leitura: amostra curta para já responder com número real.
  await new Promise((resolve) => { setTimeout(resolve, 120); });
  const later = cpuTimes();
  const second = cpuUsageBetween(now, later);
  lastCpuSample = later;
  return second;
}

/* ------------------------------------------------------------------ */
/* Temperatura: sensores que o sistema expõe (sem inventar)            */
/* ------------------------------------------------------------------ */

/** /sys/class/thermal/thermal_zoneN/temp (milésimos de °C) -> °C. */
function parseThermalZoneTemp(text) {
  const milli = Number(String(text || '').trim());
  if (!Number.isFinite(milli) || milli <= 0) return null;
  const celsius = milli > 1000 ? milli / 1000 : milli;
  return celsius >= 5 && celsius <= 130 ? round1(celsius) : null;
}

function readLinuxTemperatures() {
  const readings = [];
  try {
    fs.readdirSync('/sys/class/thermal')
      .filter((name) => name.startsWith('thermal_zone'))
      .forEach((zone) => {
        try {
          const celsius = parseThermalZoneTemp(
            fs.readFileSync(`/sys/class/thermal/${zone}/temp`, 'utf8'));
          if (celsius == null) return;
          let type = zone;
          try {
            type = fs.readFileSync(`/sys/class/thermal/${zone}/type`, 'utf8').trim() || zone;
          } catch { /* tipo opcional */ }
          readings.push({ label: type, celsius });
        } catch { /* zona sem leitura */ }
      });
  } catch { /* sem /sys/class/thermal */ }
  try {
    fs.readdirSync('/sys/class/hwmon')
      .filter((name) => name.startsWith('hwmon'))
      .forEach((chip) => {
        let chipName = chip;
        try {
          chipName = fs.readFileSync(`/sys/class/hwmon/${chip}/name`, 'utf8').trim() || chip;
        } catch { /* nome opcional */ }
        let files = [];
        try { files = fs.readdirSync(`/sys/class/hwmon/${chip}`); } catch { files = []; }
        files.filter((f) => /^temp\d+_input$/.test(f)).forEach((file) => {
          try {
            const celsius = parseThermalZoneTemp(
              fs.readFileSync(`/sys/class/hwmon/${chip}/${file}`, 'utf8'));
            if (celsius == null) return;
            let label = chipName;
            try {
              const labelFile = file.replace('_input', '_label');
              label = fs.readFileSync(`/sys/class/hwmon/${chip}/${labelFile}`, 'utf8').trim() || chipName;
            } catch { /* rótulo opcional */ }
            readings.push({ label: `${chipName} ${label}`, celsius });
          } catch { /* sensor sem leitura */ }
        });
      });
  } catch { /* sem hwmon */ }
  return readings;
}

/** Escolhe a leitura de CPU entre os sensores Linux (puro, testável). */
function pickCpuTemperature(readings) {
  if (!readings || !readings.length) return null;
  const cpuLike = readings.filter((r) =>
    /cpu|core|package|x86_pkg|coretemp|k10temp|zenpower|acpitz|thermal/i.test(r.label));
  const pool = cpuLike.length ? cpuLike : readings;
  // A maior leitura do pacote/núcleos é a que importa para alerta.
  return pool.reduce((best, r) => (best == null || r.celsius > best ? r.celsius : best), null);
}

/**
 * Saída JSON do CIM MSAcpi_ThermalZoneTemperature (Windows):
 * CurrentTemperature vem em décimos de Kelvin. Muitos equipamentos
 * não expõem a classe (erro/sem instância) -> null, sem inventar.
 */
function parseWindowsThermalJson(text) {
  try {
    const data = JSON.parse(String(text || ''));
    const rows = Array.isArray(data) ? data : [data];
    const values = rows
      .map((row) => Number(row && (row.CurrentTemperature != null
        ? row.CurrentTemperature : row.Temperature)))
      .filter((n) => Number.isFinite(n) && n > 0)
      .map((tenthsKelvin) => round1(tenthsKelvin / 10 - 273.15))
      .filter((c) => c >= 5 && c <= 130);
    return values.length ? Math.max(...values) : null;
  } catch {
    return null;
  }
}

/** Saída de `nvidia-smi --query-gpu=temperature.gpu` -> °C (ou null). */
function parseNvidiaSmiTemp(text) {
  const values = String(text || '').split('\n')
    .map((line) => Number(line.trim()))
    .filter((n) => Number.isFinite(n) && n >= 5 && n <= 130);
  return values.length ? Math.max(...values) : null;
}

function execText(command, args, timeoutMs) {
  return new Promise((resolve) => {
    try {
      execFile(command, args, { timeout: timeoutMs || 3000, windowsHide: true },
        (error, stdout) => resolve(error ? null : String(stdout || '')));
    } catch {
      resolve(null);
    }
  });
}

let temperatureCache = { at: 0, value: null };

async function readTemperatures(platform) {
  const now = Date.now();
  if (temperatureCache.value && now - temperatureCache.at < 15000) {
    return temperatureCache.value;
  }
  let cpuC = null;
  let source = null;
  if (platform === 'linux') {
    cpuC = pickCpuTemperature(readLinuxTemperatures());
    if (cpuC != null) source = 'sensor do sistema (thermal/hwmon)';
  } else if (platform === 'win32') {
    const out = await execText('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature ' +
        '| Select-Object CurrentTemperature | ConvertTo-Json -Compress',
    ], 4000);
    cpuC = out ? parseWindowsThermalJson(out) : null;
    if (cpuC != null) source = 'zona térmica ACPI (Windows)';
  }
  // GPU NVIDIA em qualquer plataforma, quando o driver expõe.
  const gpuOut = await execText('nvidia-smi', [
    '--query-gpu=temperature.gpu', '--format=csv,noheader,nounits',
  ], 3000);
  const gpuC = gpuOut ? parseNvidiaSmiTemp(gpuOut) : null;
  if (gpuC != null && !source) source = 'nvidia-smi';
  else if (gpuC != null) source = `${source} + nvidia-smi`;

  const value = {
    cpuC,
    gpuC,
    source,
    note: cpuC == null && gpuC == null
      ? (platform === 'darwin'
          ? 'O macOS não expõe a temperatura sem ferramenta externa/administrador.'
          : 'Nenhum sensor de temperatura acessível foi exposto pelo sistema/firmware.')
      : null,
  };
  temperatureCache = { at: now, value };
  return value;
}

/* ------------------------------------------------------------------ */
/* Retrato completo                                                    */
/* ------------------------------------------------------------------ */

async function getSystemInfo() {
  const platform = os.platform();
  const cpus = os.cpus() || [];
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const disks = listDisks(platform);
  const mainDisk = disks.find((d) => d.mount === '/' || /^[A-Z]:\\$/.test(d.mount)) || disks[0];
  const [cpuUsagePercent, temperature] = await Promise.all([
    sampleCpuUsage(),
    readTemperatures(platform),
  ]);
  return {
    source: 'app',
    at: Date.now(),
    platform,
    release: os.release(),
    arch: os.arch(),
    hostname: os.hostname(),
    cpuModel: cpus[0] ? cpus[0].model.trim() : 'desconhecida',
    cpuCores: cpus.length,
    cpuUsagePercent,
    loadAverage: os.loadavg().map((n) => Math.round(n * 100) / 100),
    temperature,
    cpuTempC: temperature.cpuC,
    gpuTempC: temperature.gpuC,
    uptimeSeconds: Math.floor(os.uptime()),
    uptimeHours: round1(os.uptime() / 3600),
    totalMemGB: round1(totalMem / GB),
    freeMemGB: round1(freeMem / GB),
    usedMemPercent: totalMem ? Math.round((usedMem / totalMem) * 100) : 0,
    memory: {
      totalBytes: totalMem,
      usedBytes: usedMem,
      freeBytes: freeMem,
    },
    disks,
    // Compatibilidade com o diagnóstico antigo (disco principal).
    ...(mainDisk ? {
      diskTotalGB: round1(mainDisk.totalBytes / GB),
      diskFreeGB: round1(mainDisk.freeBytes / GB),
    } : {}),
    // Bateria: o processo principal não expõe; o renderer completa com
    // navigator.getBattery() quando o sistema oferece.
    batteryPercent: null,
    batteryCharging: null,
  };
}

// A frase falável mora no núcleo compartilhado (src/core/media.js);
// aqui só reexportamos para quem já importava daqui.
const { describeSystem } = require('../core/media');

module.exports = {
  getSystemInfo,
  describeSystem,
  // Puros/testáveis da camada de sensores:
  parseProcMounts,
  diskCandidates,
  cpuUsageBetween,
  parseThermalZoneTemp,
  pickCpuTemperature,
  parseWindowsThermalJson,
  parseNvidiaSmiTemp,
};
