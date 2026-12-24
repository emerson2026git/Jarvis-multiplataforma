'use strict';

/**
 * Monitoramento do PC/Notebook do Hey Jarvis (pedido do usuário em
 * 2026-12-22): temperatura do equipamento, há quanto tempo está
 * ligado, consumo da memória interna (RAM) e consumo de cada disco,
 * somando CPU e bateria quando houver.
 *
 * Camadas trocáveis por plataforma:
 * - App Electron (src/main/system.js): dados reais do sistema
 *   operacional — temperatura via sensores que o SO expõe (Linux:
 *   /sys/class/thermal e hwmon; Windows: zona térmica ACPI via CIM,
 *   quando o equipamento/firmware expõe; GPU NVIDIA via nvidia-smi
 *   quando presente; macOS não expõe sem ferramenta externa/sudo),
 *   uptime, RAM, cada disco montado e uso de CPU.
 * - Navegador (HTML único): só o que ele expõe — núcleos lógicos,
 *   memória aproximada do aparelho (deviceMemory), heap JS da página
 *   (performance.memory, rotulado como heap, NÃO é a RAM), bateria
 *   quando houver e tempo de página aberta. Temperatura, uptime do
 *   equipamento e discos NÃO são expostos ao navegador: aparecem
 *   como "não disponível neste equipamento/navegador", sem inventar.
 *
 * Núcleo puro: normalização do retrato (snapshot), formatação em
 * português, frases faláveis por assunto, alertas por limiar (uma
 * vez, na transição), histórico curto com gráfico SVG simples e a
 * renderização do painel (cartões + barras por disco).
 */

(function () {
'use strict';

/* ------------------------------------------------------------------ */
/* Ajustes (intervalo de atualização + limiares de alerta)             */
/* ------------------------------------------------------------------ */

const MONITOR_INTERVALS = [2, 5, 10, 30, 60]; // segundos

function defaultMonitorSettings() {
  return {
    intervalSeconds: 5,
    alertsEnabled: true,
    tempWarnC: 85, // temperatura alta (aviso)
    tempCritC: 95, // temperatura crítica
    memoryPercent: 90, // RAM no limite
    diskPercent: 90, // disco quase cheio (%)
    diskFreeGB: 5, // ...ou poucos GB livres
  };
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeMonitorSettings(raw) {
  const d = defaultMonitorSettings();
  const s = raw && typeof raw === 'object' ? raw : {};
  const interval = Math.round(clampNumber(s.intervalSeconds, 2, 60, d.intervalSeconds));
  const out = {
    intervalSeconds: interval,
    alertsEnabled: s.alertsEnabled !== false,
    tempWarnC: Math.round(clampNumber(s.tempWarnC, 40, 110, d.tempWarnC)),
    tempCritC: Math.round(clampNumber(s.tempCritC, 50, 120, d.tempCritC)),
    memoryPercent: Math.round(clampNumber(s.memoryPercent, 50, 99, d.memoryPercent)),
    diskPercent: Math.round(clampNumber(s.diskPercent, 50, 99, d.diskPercent)),
    diskFreeGB: Math.round(clampNumber(s.diskFreeGB, 1, 500, d.diskFreeGB) * 10) / 10,
  };
  if (out.tempCritC <= out.tempWarnC) out.tempCritC = out.tempWarnC + 5;
  return out;
}

/* ------------------------------------------------------------------ */
/* Formatação em português                                             */
/* ------------------------------------------------------------------ */

const GB = 1024 ** 3;

function fmtNumber(n, digits) {
  const d = digits == null ? 1 : digits;
  return Number(n).toFixed(d).replace('.', ',').replace(/,0+$/, '');
}

/** Bytes -> "15,7 GB" / "512 MB" / "1,9 TB". null -> "—". */
function formatBytes(bytes) {
  if (bytes == null || !Number.isFinite(Number(bytes))) return '—';
  const b = Number(bytes);
  if (b >= 1024 ** 4) return `${fmtNumber(b / 1024 ** 4, 2)} TB`;
  if (b >= GB) return `${fmtNumber(b / GB, b >= 100 * GB ? 0 : 1)} GB`;
  if (b >= 1024 ** 2) return `${fmtNumber(b / 1024 ** 2, 0)} MB`;
  if (b >= 1024) return `${fmtNumber(b / 1024, 0)} KB`;
  return `${Math.round(b)} B`;
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Segundos -> "2 dias, 3 horas e 12 minutos" (falável). */
function formatUptime(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return null;
  let rest = Math.max(0, Math.floor(Number(seconds)));
  const days = Math.floor(rest / 86400); rest -= days * 86400;
  const hours = Math.floor(rest / 3600); rest -= hours * 3600;
  const minutes = Math.floor(rest / 60);
  const secs = rest - minutes * 60;
  const parts = [];
  if (days) parts.push(plural(days, 'dia', 'dias'));
  if (hours) parts.push(plural(hours, 'hora', 'horas'));
  if (minutes) parts.push(plural(minutes, 'minuto', 'minutos'));
  if (!parts.length) parts.push(plural(secs, 'segundo', 'segundos'));
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`;
}

/** Versão curta p/ cartão: "2d 3h", "5h 12min", "42min". */
function formatUptimeShort(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return '—';
  const s = Math.max(0, Math.floor(Number(seconds)));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}min`;
  if (minutes) return `${minutes}min`;
  return `${s}s`;
}

function formatTemp(celsius) {
  if (celsius == null || !Number.isFinite(Number(celsius))) return '—';
  return `${fmtNumber(Number(celsius), Number(celsius) % 1 ? 1 : 0)} °C`;
}

function percentOf(used, total) {
  if (!total || used == null) return null;
  return Math.min(100, Math.max(0, Math.round((used / total) * 100)));
}

/* ------------------------------------------------------------------ */
/* Retrato normalizado (snapshot)                                      */
/* ------------------------------------------------------------------ */

function numOrNull(value) {
  const n = Number(value);
  return value == null || value === '' || !Number.isFinite(n) ? null : n;
}

function normalizeDisk(raw, index) {
  const d = raw || {};
  const total = numOrNull(d.totalBytes != null ? d.totalBytes
    : d.totalGB != null ? d.totalGB * GB : null);
  let free = numOrNull(d.freeBytes != null ? d.freeBytes
    : d.freeGB != null ? d.freeGB * GB : null);
  let used = numOrNull(d.usedBytes != null ? d.usedBytes
    : d.usedGB != null ? d.usedGB * GB : null);
  if (total != null && free != null && used == null) used = Math.max(0, total - free);
  if (total != null && used != null && free == null) free = Math.max(0, total - used);
  return {
    name: String(d.name || d.mount || d.label || `Disco ${index + 1}`),
    mount: d.mount ? String(d.mount) : '',
    totalBytes: total,
    usedBytes: used,
    freeBytes: free,
    usedPercent: numOrNull(d.usedPercent) != null
      ? Math.min(100, Math.max(0, Math.round(Number(d.usedPercent))))
      : percentOf(used, total),
  };
}

/**
 * Aceita o retrato do app (main/system.js), o do navegador
 * (browserMonitorInfo) e o formato antigo de diagnóstico
 * (totalMemGB/freeMemGB/diskTotalGB/uptimeHours) e devolve sempre o
 * mesmo formato. Campo sem fonte vira null — nunca número inventado.
 */
function normalizeSnapshot(raw) {
  const r = raw || {};
  const temp = r.temperature || {};
  const mem = r.memory || {};
  const cpu = r.cpu || {};

  const totalMem = numOrNull(mem.totalBytes != null ? mem.totalBytes
    : r.totalMemBytes != null ? r.totalMemBytes
    : r.totalMemGB != null ? r.totalMemGB * GB
    : r.memoryGB != null ? r.memoryGB * GB : null);
  let freeMem = numOrNull(mem.freeBytes != null ? mem.freeBytes
    : r.freeMemGB != null ? r.freeMemGB * GB : null);
  let usedMem = numOrNull(mem.usedBytes != null ? mem.usedBytes
    : r.usedMemGB != null ? r.usedMemGB * GB : null);
  if (totalMem != null && freeMem != null && usedMem == null) {
    usedMem = Math.max(0, totalMem - freeMem);
  }
  if (totalMem != null && usedMem != null && freeMem == null) {
    freeMem = Math.max(0, totalMem - usedMem);
  }

  let disks = Array.isArray(r.disks) ? r.disks.map(normalizeDisk) : [];
  if (!disks.length && (r.diskTotalGB != null || r.diskFreeGB != null)) {
    disks = [normalizeDisk({
      name: 'Disco principal', totalGB: r.diskTotalGB, freeGB: r.diskFreeGB,
    }, 0)];
  }

  const uptimeSeconds = numOrNull(r.uptimeSeconds != null ? r.uptimeSeconds
    : r.uptimeHours != null ? r.uptimeHours * 3600 : null);

  return {
    source: r.source || 'app', // 'app' | 'browser'
    at: numOrNull(r.at) || Date.now(),
    platform: r.platform || null,
    hostname: r.hostname || null,
    cpu: {
      model: cpu.model || r.cpuModel || null,
      cores: numOrNull(cpu.cores != null ? cpu.cores : (r.cpuCores != null ? r.cpuCores : r.cores)),
      usagePercent: numOrNull(cpu.usagePercent != null ? cpu.usagePercent : r.cpuUsagePercent),
      loadAverage: Array.isArray(r.loadAverage) ? r.loadAverage : null,
    },
    temperature: {
      cpuC: numOrNull(temp.cpuC != null ? temp.cpuC : r.cpuTempC),
      gpuC: numOrNull(temp.gpuC != null ? temp.gpuC : r.gpuTempC),
      source: temp.source || r.temperatureSource || null,
      note: temp.note || r.temperatureNote || null,
    },
    uptimeSeconds,
    pageUptimeSeconds: numOrNull(r.pageUptimeSeconds),
    memory: {
      totalBytes: totalMem,
      usedBytes: usedMem,
      freeBytes: freeMem,
      usedPercent: numOrNull(mem.usedPercent != null ? mem.usedPercent : r.usedMemPercent) != null
        ? Math.min(100, Math.max(0, Math.round(Number(
            mem.usedPercent != null ? mem.usedPercent : r.usedMemPercent))))
        : percentOf(usedMem, totalMem),
      approximate: Boolean(mem.approximate || r.memoryApproximate || r.source === 'browser'),
      heapUsedBytes: numOrNull(mem.heapUsedBytes),
      heapTotalBytes: numOrNull(mem.heapTotalBytes),
    },
    disks,
    battery: {
      percent: numOrNull(r.batteryPercent),
      charging: typeof r.batteryCharging === 'boolean' ? r.batteryCharging : null,
    },
    online: typeof r.online === 'boolean' ? r.online : null,
  };
}

/** Temperatura de destaque: CPU primeiro, GPU como reserva. */
function headlineTemp(snapshot) {
  const t = (snapshot && snapshot.temperature) || {};
  if (t.cpuC != null) return { value: t.cpuC, label: 'CPU' };
  if (t.gpuC != null) return { value: t.gpuC, label: 'GPU' };
  return { value: null, label: null };
}

/* ------------------------------------------------------------------ */
/* Frases faláveis por assunto                                         */
/* ------------------------------------------------------------------ */

const TEMP_UNAVAILABLE_APP =
  'A temperatura não está disponível neste equipamento: o sistema não expôs ' +
  'nenhum sensor que eu consiga ler (em muitos notebooks o sensor só aparece ' +
  'com ferramenta do fabricante). Não vou inventar um número.';
const TEMP_UNAVAILABLE_BROWSER =
  'A temperatura não está disponível neste navegador: ele não expõe sensor do ' +
  'equipamento. No app de verdade eu leio o sensor que o sistema oferecer.';

function temperatureReply(snap) {
  const t = snap.temperature;
  if (t.cpuC == null && t.gpuC == null) {
    return snap.source === 'browser' ? TEMP_UNAVAILABLE_BROWSER : TEMP_UNAVAILABLE_APP;
  }
  const parts = [];
  if (t.cpuC != null) parts.push(`processador a ${formatTemp(t.cpuC)}`);
  if (t.gpuC != null) parts.push(`placa de vídeo a ${formatTemp(t.gpuC)}`);
  let reply = `Temperatura do equipamento: ${parts.join(', ')}.`;
  const top = Math.max(t.cpuC || 0, t.gpuC || 0);
  if (top >= 95) reply += ' ⚠ Está bem quente — vale fechar programas pesados e conferir a ventilação.';
  else if (top >= 85) reply += ' Está quente; se continuar subindo, fecha o que estiver pesando.';
  else reply += ' Temperatura tranquila. ✔';
  return reply;
}

function uptimeReply(snap) {
  if (snap.uptimeSeconds == null) {
    if (snap.pageUptimeSeconds != null) {
      return 'O navegador não me diz há quanto tempo o computador está ligado. ' +
        `Esta página do Jarvis está aberta há ${formatUptime(snap.pageUptimeSeconds)}. ` +
        'No app de verdade eu leio o tempo ligado do equipamento.';
    }
    return 'Não consegui ler há quanto tempo o computador está ligado neste ambiente.';
  }
  return `O computador está ligado há ${formatUptime(snap.uptimeSeconds)}.`;
}

function memoryReply(snap) {
  const m = snap.memory;
  if (m.totalBytes == null) {
    return 'O navegador não expõe a memória interna (RAM) deste aparelho. ' +
      'No app de verdade eu mostro total, usada e livre.';
  }
  if (m.usedBytes == null) {
    return `Memória interna: cerca de ${formatBytes(m.totalBytes)} no total ` +
      '(estimativa do navegador; o consumo de verdade só o app enxerga).';
  }
  let reply = `Memória interna: ${m.usedPercent}% em uso — ` +
    `${formatBytes(m.usedBytes)} usados, ${formatBytes(m.freeBytes)} livres ` +
    `de ${formatBytes(m.totalBytes)}.`;
  if (m.usedPercent >= 90) reply += ' ⚠ Memória bem cheia — fechar programas pode ajudar.';
  return reply;
}

function disksReply(snap) {
  if (!snap.disks.length) {
    return snap.source === 'browser'
      ? 'O navegador não expõe os discos do computador. No app de verdade eu mostro cada disco com total, usado e livre.'
      : 'Não consegui ler os discos deste equipamento agora.';
  }
  const lines = snap.disks.map((d) => {
    const name = d.mount && d.name !== d.mount ? `${d.name} (${d.mount})` : d.name;
    if (d.totalBytes == null) return `${name}: tamanho não disponível`;
    return `${name}: ${d.usedPercent}% usado — ${formatBytes(d.usedBytes)} usados, ` +
      `${formatBytes(d.freeBytes)} livres de ${formatBytes(d.totalBytes)}`;
  });
  let reply = snap.disks.length === 1
    ? `Disco ${lines[0]}.`
    : `Seus ${snap.disks.length} discos: ${lines.join('; ')}.`;
  const tight = snap.disks.filter((d) =>
    (d.usedPercent != null && d.usedPercent >= 90) ||
    (d.freeBytes != null && d.freeBytes < 5 * GB));
  if (tight.length) {
    reply += ` ⚠ ${tight.map((d) => d.name).join(', ')} quase cheio — vale liberar espaço.`;
  }
  return reply;
}

/**
 * Frase do monitoramento. topic: 'overview' (padrão) | 'temperature' |
 * 'uptime' | 'memory' | 'disks'.
 */
function describeMonitor(rawSnapshot, topic) {
  const snap = normalizeSnapshot(rawSnapshot);
  switch (topic) {
    case 'temperature': return temperatureReply(snap);
    case 'uptime': return uptimeReply(snap);
    case 'memory': return memoryReply(snap);
    case 'disks': return disksReply(snap);
    default: break;
  }
  const parts = [];
  const temp = headlineTemp(snap);
  parts.push(temp.value != null
    ? `temperatura ${formatTemp(temp.value)} (${temp.label})`
    : 'temperatura não disponível neste equipamento');
  if (snap.cpu.usagePercent != null) parts.push(`CPU em ${Math.round(snap.cpu.usagePercent)}%`);
  if (snap.memory.usedPercent != null) {
    parts.push(`memória ${snap.memory.usedPercent}% (${formatBytes(snap.memory.freeBytes)} livres)`);
  } else if (snap.memory.totalBytes != null) {
    parts.push(`memória de cerca de ${formatBytes(snap.memory.totalBytes)}`);
  }
  if (snap.disks.length) {
    const tightest = snap.disks.slice().sort((a, b) =>
      (b.usedPercent || 0) - (a.usedPercent || 0))[0];
    parts.push(snap.disks.length === 1
      ? `disco ${tightest.usedPercent}% usado (${formatBytes(tightest.freeBytes)} livres)`
      : `${snap.disks.length} discos, o mais cheio em ${tightest.usedPercent}%`);
  }
  if (snap.battery.percent != null) {
    parts.push(`bateria ${snap.battery.percent}%${snap.battery.charging ? ' carregando' : ''}`);
  }
  if (snap.uptimeSeconds != null) parts.push(`ligado há ${formatUptime(snap.uptimeSeconds)}`);
  const alerts = evaluateAlerts(snap, null, []).active;
  let reply = `Monitoramento do computador: ${parts.join(', ')}.`;
  reply += alerts.length ? ' ⚠ Tem ponto de atenção no painel.' : ' Tudo tranquilo por aqui. ✔';
  if (snap.source === 'browser') {
    reply += ' (Isto é só o que o navegador expõe; temperatura, tempo ligado e discos aparecem no app.)';
  }
  return reply;
}

/* ------------------------------------------------------------------ */
/* Alertas por limiar — uma vez, na transição                          */
/* ------------------------------------------------------------------ */

/**
 * Compara o retrato com os limiares. `previousActive` é a lista de ids
 * já alertados; só voltam alertas NOVOS (transição), e `active` traz
 * todos os ids fora do normal agora (para o chamador guardar).
 */
function evaluateAlerts(rawSnapshot, rawSettings, previousActive) {
  const snap = normalizeSnapshot(rawSnapshot);
  const cfg = normalizeMonitorSettings(rawSettings);
  const previous = new Set(previousActive || []);
  const current = [];

  const temp = headlineTemp(snap);
  if (temp.value != null && temp.value >= cfg.tempCritC) {
    current.push({
      id: 'temp-critical', level: 'critical',
      text: `⚠ Temperatura crítica: ${temp.label} a ${formatTemp(temp.value)}. ` +
        'Fecha programas pesados e confere a ventilação do equipamento.',
    });
  } else if (temp.value != null && temp.value >= cfg.tempWarnC) {
    current.push({
      id: 'temp-high', level: 'warning',
      text: `Temperatura alta: ${temp.label} a ${formatTemp(temp.value)}.`,
    });
  }
  if (snap.memory.usedPercent != null && snap.memory.usedPercent >= cfg.memoryPercent) {
    current.push({
      id: 'memory-high', level: 'warning',
      text: `Memória interna no limite: ${snap.memory.usedPercent}% em uso ` +
        `(${formatBytes(snap.memory.freeBytes)} livres). Fechar programas pode ajudar.`,
    });
  }
  snap.disks.forEach((disk) => {
    const byPercent = disk.usedPercent != null && disk.usedPercent >= cfg.diskPercent;
    const byFree = disk.freeBytes != null && disk.freeBytes < cfg.diskFreeGB * GB;
    if (byPercent || byFree) {
      current.push({
        id: `disk-full:${disk.mount || disk.name}`, level: 'warning',
        text: `Disco ${disk.name} quase cheio: ${disk.usedPercent}% usado, ` +
          `só ${formatBytes(disk.freeBytes)} livres. Vale liberar espaço.`,
      });
    }
  });

  const active = current.map((a) => a.id);
  const alerts = cfg.alertsEnabled
    ? current.filter((a) => !previous.has(a.id))
    : [];
  return { alerts, active };
}

/* ------------------------------------------------------------------ */
/* Histórico curto + gráfico simples (SVG)                             */
/* ------------------------------------------------------------------ */

const HISTORY_LIMIT = 60; // amostras (5s -> 5 minutos)

function createHistory(limit) {
  return { limit: limit || HISTORY_LIMIT, samples: [] };
}

function sampleOf(snap) {
  const temp = headlineTemp(snap);
  return {
    at: snap.at,
    tempC: temp.value,
    cpuPercent: snap.cpu.usagePercent,
    memoryPercent: snap.memory.usedPercent,
  };
}

/** Acrescenta a amostra e apara o histórico (devolve o mesmo objeto). */
function pushSample(history, rawSnapshot) {
  const h = history && Array.isArray(history.samples) ? history : createHistory();
  h.samples.push(sampleOf(normalizeSnapshot(rawSnapshot)));
  if (h.samples.length > h.limit) h.samples.splice(0, h.samples.length - h.limit);
  return h;
}

const CHART_SERIES = [
  { key: 'tempC', label: 'Temperatura °C', color: '#f7c948', max: 110 },
  { key: 'cpuPercent', label: 'CPU %', color: '#22d3ee', max: 100 },
  { key: 'memoryPercent', label: 'Memória %', color: '#b6ff3c', max: 100 },
];

/** Pontos "x,y x,y" de uma série no retângulo dado (puro, testável). */
function chartPoints(samples, key, width, height, maxValue) {
  const values = (samples || []).map((s) => s[key]).filter((v) => v != null);
  if (values.length < 2) return '';
  const max = maxValue || Math.max(...values, 1);
  const stepX = width / (samples.length - 1 || 1);
  const points = [];
  samples.forEach((sample, index) => {
    const value = sample[key];
    if (value == null) return;
    const x = Math.round(index * stepX * 10) / 10;
    const y = Math.round((height - (Math.min(value, max) / max) * height) * 10) / 10;
    points.push(`${x},${y}`);
  });
  return points.join(' ');
}

function escHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"]/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** Gráfico de linhas simples: temperatura, CPU e memória no tempo. */
function renderChartSvg(history, options) {
  const opts = options || {};
  const width = opts.width || 560;
  const height = opts.height || 120;
  const samples = (history && history.samples) || [];
  const lines = CHART_SERIES.map((series) => {
    const points = chartPoints(samples, series.key, width, height, series.max);
    if (!points) return '';
    return `<polyline fill="none" stroke="${series.color}" stroke-width="2" ` +
      `points="${points}"><title>${escHtml(series.label)}</title></polyline>`;
  }).join('');
  const legend = CHART_SERIES.map((series) =>
    `<span class="monitor-legend"><i style="background:${series.color}"></i>${escHtml(series.label)}</span>`
  ).join(' ');
  const body = lines
    ? `<svg class="monitor-chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" ` +
      `role="img" aria-label="Histórico de temperatura, CPU e memória">${lines}</svg>`
    : '<p class="muted">Histórico juntando amostras… (o gráfico aparece com 2+ leituras)</p>';
  return `<div class="monitor-chart-wrap">${body}<p class="monitor-legends">${legend}</p></div>`;
}

/* ------------------------------------------------------------------ */
/* Painel (cartões + barras)                                           */
/* ------------------------------------------------------------------ */

function barHtml(percent, level) {
  if (percent == null) return '';
  const cls = level || (percent >= 90 ? 'bar-critical' : percent >= 75 ? 'bar-warning' : 'bar-ok');
  return `<div class="monitor-bar" role="progressbar" aria-valuenow="${percent}" ` +
    `aria-valuemin="0" aria-valuemax="100"><i class="${cls}" style="width:${percent}%"></i></div>`;
}

function tileHtml(icon, label, value, detail, extra) {
  const unavailable = value == null;
  return `<div class="monitor-tile${unavailable ? ' tile-unavailable' : ''}">` +
    `<small>${icon} ${escHtml(label)}</small>` +
    `<b>${unavailable ? '—' : escHtml(value)}</b>` +
    `<span>${escHtml(detail || '')}</span>${extra || ''}</div>`;
}

/**
 * Painel completo do monitoramento. `options`: { history, settings,
 * compact } — compacto é o cartão resumido do Início.
 */
function renderMonitorHtml(rawSnapshot, options) {
  const opts = options || {};
  const snap = normalizeSnapshot(rawSnapshot);
  const cfg = normalizeMonitorSettings(opts.settings);
  const temp = headlineTemp(snap);
  const tempLevel = temp.value == null ? null
    : temp.value >= cfg.tempCritC ? 'bar-critical'
    : temp.value >= cfg.tempWarnC ? 'bar-warning' : 'bar-ok';

  const tempDetail = temp.value != null
    ? [snap.temperature.cpuC != null ? `CPU ${formatTemp(snap.temperature.cpuC)}` : '',
       snap.temperature.gpuC != null ? `GPU ${formatTemp(snap.temperature.gpuC)}` : '',
       snap.temperature.source ? `via ${snap.temperature.source}` : '']
        .filter(Boolean).join(' · ')
    : (snap.source === 'browser'
        ? 'não disponível neste navegador'
        : 'não disponível neste equipamento');

  const tiles = [
    tileHtml('🌡', 'Temperatura',
      temp.value != null ? formatTemp(temp.value) : null,
      tempDetail,
      temp.value != null ? barHtml(Math.round((temp.value / 110) * 100), tempLevel) : ''),
    tileHtml('⏱', 'Tempo ligado',
      snap.uptimeSeconds != null ? formatUptimeShort(snap.uptimeSeconds) : null,
      snap.uptimeSeconds != null
        ? formatUptime(snap.uptimeSeconds)
        : (snap.pageUptimeSeconds != null
            ? `página aberta há ${formatUptimeShort(snap.pageUptimeSeconds)} (navegador não expõe o equipamento)`
            : 'não disponível neste ambiente')),
    tileHtml('🧠', 'Memória interna',
      snap.memory.usedPercent != null ? `${snap.memory.usedPercent}%`
        : snap.memory.totalBytes != null ? formatBytes(snap.memory.totalBytes) : null,
      snap.memory.totalBytes == null
        ? 'não disponível neste navegador'
        : snap.memory.usedBytes != null
          ? `${formatBytes(snap.memory.usedBytes)} usados · ${formatBytes(snap.memory.freeBytes)} livres de ${formatBytes(snap.memory.totalBytes)}`
          : `cerca de ${formatBytes(snap.memory.totalBytes)} (estimativa do navegador)`,
      barHtml(snap.memory.usedPercent)),
    tileHtml('⚙', 'CPU',
      snap.cpu.usagePercent != null ? `${Math.round(snap.cpu.usagePercent)}%`
        : snap.cpu.cores != null ? `${snap.cpu.cores} núcleos` : null,
      [snap.cpu.model || '', snap.cpu.cores != null ? `${snap.cpu.cores} núcleos` : '']
        .filter(Boolean).join(' · ') || 'não disponível neste ambiente',
      barHtml(snap.cpu.usagePercent != null ? Math.round(snap.cpu.usagePercent) : null)),
  ];
  if (snap.battery.percent != null) {
    tiles.push(tileHtml('🔋', 'Bateria', `${snap.battery.percent}%`,
      snap.battery.charging ? 'carregando' : 'na bateria',
      barHtml(snap.battery.percent, snap.battery.percent <= 15 ? 'bar-critical' : 'bar-ok')));
  }

  const disksHtml = snap.disks.length
    ? snap.disks.map((disk) => {
        const name = disk.mount && disk.name !== disk.mount
          ? `${disk.name} (${disk.mount})` : disk.name;
        return `<div class="monitor-disk"><div class="row"><b>💾 ${escHtml(name)}</b>` +
          `<span>${disk.usedPercent != null ? `${disk.usedPercent}% usado` : '—'}</span></div>` +
          barHtml(disk.usedPercent) +
          `<p class="muted">${formatBytes(disk.usedBytes)} usados · ` +
          `${formatBytes(disk.freeBytes)} livres de ${formatBytes(disk.totalBytes)}</p></div>`;
      }).join('')
    : `<p class="muted">💾 Discos: ${snap.source === 'browser'
        ? 'o navegador não expõe os discos — no app de verdade cada disco aparece aqui.'
        : 'nenhum disco lido neste equipamento.'}</p>`;

  const note = snap.source === 'browser'
    ? '<p class="muted">Isto é só o que o navegador expõe. Temperatura, tempo ligado, ' +
      'memória de verdade e cada disco aparecem no app de verdade (PC/Notebook).</p>'
    : `<p class="muted">Atualiza a cada ${cfg.intervalSeconds}s` +
      `${cfg.alertsEnabled ? ' · alertas falados ligados' : ' · alertas desligados'}.</p>`;

  if (opts.compact) {
    return `<div class="card monitor-card"><div class="row"><b>🖥 Monitoramento do computador</b>` +
      `<span class="muted">${temp.value != null ? `🌡 ${formatTemp(temp.value)}` : ''}` +
      `${snap.memory.usedPercent != null ? ` · 🧠 ${snap.memory.usedPercent}%` : ''}` +
      `${snap.uptimeSeconds != null ? ` · ⏱ ${formatUptimeShort(snap.uptimeSeconds)}` : ''}</span></div>` +
      `<div class="monitor-grid">${tiles.join('')}</div>${note}</div>`;
  }
  return `<div class="card monitor-card"><div class="row"><b>🖥 Monitoramento do computador</b>` +
    `<span class="muted">${escHtml(snap.hostname || '')}` +
    `${snap.platform ? ` · ${escHtml(snap.platform)}` : ''}</span></div>` +
    `<div class="monitor-grid">${tiles.join('')}</div>` +
    `<h3>Discos</h3>${disksHtml}` +
    `<h3>Histórico recente</h3>${renderChartSvg(opts.history)}${note}</div>`;
}

/* ------------------------------------------------------------------ */
/* Navegador: só o que ele expõe, sem inventar                         */
/* ------------------------------------------------------------------ */

/**
 * Retrato a partir do navegador. Temperatura/uptime/discos ficam null
 * de propósito. `performance.memory` (Chrome) é o heap JS da página —
 * vai rotulado como heap, nunca como RAM do equipamento.
 */
async function browserMonitorInfo(nav, perf) {
  const n = nav || (typeof navigator !== 'undefined' ? navigator : null);
  const p = perf || (typeof performance !== 'undefined' ? performance : null);
  const info = {
    source: 'browser',
    at: Date.now(),
    cores: n && n.hardwareConcurrency ? n.hardwareConcurrency : null,
    memoryGB: n && n.deviceMemory ? n.deviceMemory : null,
    memoryApproximate: true,
    online: n && typeof n.onLine === 'boolean' ? n.onLine : null,
    batteryPercent: null,
    batteryCharging: null,
    pageUptimeSeconds: p && typeof p.now === 'function' ? Math.floor(p.now() / 1000) : null,
    memory: {
      heapUsedBytes: p && p.memory ? p.memory.usedJSHeapSize : null,
      heapTotalBytes: p && p.memory ? p.memory.totalJSHeapSize : null,
    },
  };
  if (n && typeof n.getBattery === 'function') {
    try {
      const battery = await n.getBattery();
      info.batteryPercent = Math.round(battery.level * 100);
      info.batteryCharging = Boolean(battery.charging);
    } catch { /* bateria não exposta neste navegador */ }
  }
  return normalizeSnapshot(info);
}

const api = {
  MONITOR_INTERVALS, HISTORY_LIMIT, CHART_SERIES,
  defaultMonitorSettings, normalizeMonitorSettings,
  formatBytes, formatUptime, formatUptimeShort, formatTemp, percentOf,
  normalizeSnapshot, normalizeDisk, headlineTemp,
  describeMonitor, evaluateAlerts,
  createHistory, pushSample, sampleOf, chartPoints, renderChartSvg,
  renderMonitorHtml, browserMonitorInfo,
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.HeyJarvisMonitor = api;
})();
