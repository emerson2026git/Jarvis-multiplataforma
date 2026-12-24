'use strict';

/**
 * Modo carro do Hey Jarvis (Fase 6).
 *
 * Pedidos do usuário: velocímetro digital e RPM em destaque estilo HUD,
 * telemetria completa (tempo ligado, temperatura do motor e do câmbio,
 * pressão e nível do óleo, nível de combustível) e, antes de sair, uma
 * varredura por erros do carro incluindo esses itens.
 *
 * Fontes de dados, em camadas trocáveis e combináveis (telemetria):
 * - Adaptador OBD2 Bluetooth (ELM327): velocidade (PID 010D), RPM
 *   (PID 010C), tempo desde a partida (011F), temperatura do líquido de
 *   arrefecimento do motor (0105), temperatura do óleo (015C, quando o
 *   carro suporta), nível de combustível (012F) e códigos de falha
 *   (modo 03), traduzidos para português simples. Padrão entre
 *   montadoras, é a fonte de erro de verdade. PID sem resposta/NO DATA
 *   vira "não disponível neste carro", nunca um número inventado.
 * - Rede CAN do carro, via adaptador CAN/OBD2 compatível (pedido do
 *   Maria em 2026-12-22, em conjunto com o OBD2): leitura rápida e
 *   contínua de velocidade/RPM e dos sinais sem PID padrão universal
 *   (temperatura do câmbio, pressão e nível do óleo) — MAS os IDs e formatos
 *   da CAN variam por montadora/modelo/ano, então os sinais são
 *   configuráveis (definição por carro) e, sem definição conhecida,
 *   a CAN não inventa número: avisa que precisa mapear o modelo.
 * - GPS do aparelho: velocidade quando não há adaptador (RPM não
 *   existe sem OBD2/CAN — a tela mostra "—" e diz o porquê).
 * - Calculado: tempo de carro ligado pode ser contado pelo Jarvis a
 *   partir do momento em que ele viu o RPM subir, quando o PID 011F e
 *   a CAN não entregam esse dado; a origem aparece como "calculado".
 * - Sem adaptador: a varredura vira checklist guiado e avisa o que
 *   NÃO foi verificado.
 * A telemetria usa a melhor fonte presente para cada dado e diz de
 * onde veio cada número (OBD2, CAN ou GPS).
 *
 * Divisão honesta de plataforma (docs/fase-6): central multimídia
 * Android e Android Automotive rodam o Jarvis completo como app;
 * Android Auto (celular projetado) não tem categoria de assistente de
 * voz para terceiros — não substitui o assistente do Google nem o
 * botão do volante.
 *
 * Núcleo puro: parsing ELM327, tradução de DTC, relatório da varredura,
 * formatação do HUD e os painéis (layouts) do modo carro — clássico,
 * mapa, esportivo e telemetria, com mostradores analógicos em SVG.
 * O transporte Bluetooth em si é do aparelho.
 */

(function () {
'use strict';

/* ------------------------------------------------------------------ */
/* OBD2 / ELM327: comandos e parsing das respostas                     */
/* ------------------------------------------------------------------ */

const OBD_COMMANDS = {
  speed: '010D', // velocidade do veículo (km/h)
  rpm: '010C', // rotação do motor
  engineOnSeconds: '011F', // tempo desde a partida do motor (s)
  engineTempC: '0105', // temperatura do líquido de arrefecimento (°C)
  oilTempC: '015C', // temperatura do óleo do motor (°C, nem todo carro expõe)
  fuelLevelPercent: '012F', // nível de combustível no tanque (%)
  dtc: '03', // códigos de falha armazenados
  clearDtc: '04', // apagar códigos (só com confirmação; não usamos sozinhos)
  voltage: 'ATRV', // tensão da bateria (comando do próprio ELM327)
};

/**
 * Catálogo da telemetria do modo carro. `obdPid` só existe onde há PID
 * padrão; câmbio/pressão/nível do óleo dependem da rede CAN mapeada por
 * montadora/modelo (ou de PID do fabricante via adaptador próprio).
 */
const TELEMETRY_SIGNALS = {
  engineOnSeconds: { label: 'Tempo ligado', unit: 's', obdPid: '011F', can: true },
  engineTempC: { label: 'Temp. motor', unit: '°C', obdPid: '0105', can: true },
  transmissionTempC: { label: 'Temp. câmbio', unit: '°C', can: true },
  oilPressureBar: { label: 'Pressão do óleo', unit: 'bar', can: true },
  oilLevelPercent: { label: 'Nível do óleo', unit: '%', can: true },
  fuelLevelPercent: { label: 'Combustível', unit: '%', obdPid: '012F', can: true },
  oilTempC: { label: 'Temp. do óleo', unit: '°C', obdPid: '015C', can: true },
};

/** Ordem da grade do painel (velocímetro/RPM ficam em destaque acima). */
const TELEMETRY_TILE_ORDER = [
  'engineOnSeconds', 'engineTempC', 'transmissionTempC',
  'oilPressureBar', 'oilLevelPercent', 'fuelLevelPercent',
];

/**
 * Limiares de alerta (configuráveis por chamada). São valores práticos
 * de atenção, não diagnóstico: o ideal varia por motor/câmbio, por isso
 * a mensagem manda encostar/conferir em vez de afirmar a causa.
 */
const TELEMETRY_THRESHOLDS = {
  engineTempWarningC: 105,
  engineTempCriticalC: 115,
  transmissionTempWarningC: 110,
  transmissionTempCriticalC: 125,
  oilTempWarningC: 130,
  oilTempCriticalC: 145,
  oilPressureWarningBelowBar: 1.0, // só com motor girando
  oilPressureCriticalBelowBar: 0.5, // só com motor girando
  oilLevelWarningPercent: 20,
  oilLevelCriticalPercent: 10,
  fuelWarningPercent: 15,
  fuelCriticalPercent: 8,
};

/** Limpa a resposta crua do ELM327: tira prompt, eco, espaços e \r. */
function cleanElmResponse(raw) {
  return String(raw || '')
    .replace(/>/g, ' ')
    .replace(/SEARCHING\.\.\./gi, ' ')
    .replace(/NO DATA/gi, 'NODATA')
    .toUpperCase()
    .replace(/[^0-9A-FNODATA. ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Bytes hex de uma resposta ("41 0D 3C" -> [0x41, 0x0D, 0x3C]). */
function hexBytes(raw) {
  const clean = cleanElmResponse(raw);
  if (!clean || clean.includes('NODATA')) return [];
  // Resposta pode vir sem espaços ("410D3C"): quebra em pares.
  const compact = clean.replace(/ /g, '');
  const tokens = /^[0-9A-F]+$/.test(compact) && compact.length % 2 === 0
    ? compact.match(/.{2}/g)
    : clean.split(' ').filter((t) => /^[0-9A-F]{2}$/.test(t));
  return tokens.map((t) => parseInt(t, 16));
}

/** Velocidade km/h da resposta do PID 010D ("41 0D 3C" -> 60). */
function parseSpeedKmh(raw) {
  const bytes = hexBytes(raw);
  const i = bytes.findIndex((b, idx) => b === 0x41 && bytes[idx + 1] === 0x0D);
  if (i < 0 || bytes[i + 2] === undefined) return null;
  return bytes[i + 2];
}

/** RPM da resposta do PID 010C ("41 0C 1A F8" -> 1726). */
function parseRpm(raw) {
  const bytes = hexBytes(raw);
  const i = bytes.findIndex((b, idx) => b === 0x41 && bytes[idx + 1] === 0x0C);
  if (i < 0 || bytes[i + 2] === undefined || bytes[i + 3] === undefined) return null;
  return Math.round(((bytes[i + 2] * 256) + bytes[i + 3]) / 4);
}

/** Tensão da bateria da resposta ATRV ("12.6V" -> 12.6). */
function parseVoltage(raw) {
  const m = String(raw || '').match(/(\d+(?:[.,]\d+)?)\s*V/i);
  return m ? parseFloat(m[1].replace(',', '.')) : null;
}

/** Bytes de dados de um PID modo 01 ("41 05 7A" + 0x05 -> [0x7A]). */
function pidDataBytes(raw, pid) {
  const bytes = hexBytes(raw);
  const i = bytes.findIndex((b, idx) => b === 0x41 && bytes[idx + 1] === pid);
  return i < 0 ? [] : bytes.slice(i + 2);
}

/** Temperatura °C de PID de 1 byte com offset -40 (0105/015C). */
function parseTemperatureC(raw, pid) {
  const data = pidDataBytes(raw, pid);
  return data.length ? data[0] - 40 : null;
}

/** Temp. do motor = líquido de arrefecimento, PID 0105 ("41 05 7A" -> 82). */
function parseEngineTempC(raw) { return parseTemperatureC(raw, 0x05); }

/** Temp. do óleo, PID 015C (só quando o carro suporta; senão null). */
function parseOilTempC(raw) { return parseTemperatureC(raw, 0x5C); }

/** Nível de combustível %, PID 012F ("41 2F 80" -> ~50,2). */
function parseFuelLevelPercent(raw) {
  const data = pidDataBytes(raw, 0x2F);
  return data.length ? Math.round((data[0] * 1000) / 255) / 10 : null;
}

/** Tempo desde a partida em segundos, PID 011F ("41 1F 0E 10" -> 3600). */
function parseEngineOnSeconds(raw) {
  const data = pidDataBytes(raw, 0x1F);
  return data.length >= 2 ? (data[0] * 256) + data[1] : null;
}

const OBD_TELEMETRY_PARSERS = {
  speedKmh: [OBD_COMMANDS.speed, parseSpeedKmh],
  rpm: [OBD_COMMANDS.rpm, parseRpm],
  engineOnSeconds: [OBD_COMMANDS.engineOnSeconds, parseEngineOnSeconds],
  engineTempC: [OBD_COMMANDS.engineTempC, parseEngineTempC],
  oilTempC: [OBD_COMMANDS.oilTempC, parseOilTempC],
  fuelLevelPercent: [OBD_COMMANDS.fuelLevelPercent, parseFuelLevelPercent],
  voltage: [OBD_COMMANDS.voltage, parseVoltage],
};

/**
 * Lê a telemetria OBD2 disponível, um PID por vez (ELM327 não gosta de
 * consultas paralelas). PID sem suporte responde NO DATA e vira null +
 * entra em `unavailable` — o painel mostra "não disponível neste
 * carro" em vez de inventar valor. Câmbio/pressão/nível do óleo não
 * têm PID padrão: vêm da CAN mapeada (combineTelemetry).
 */
async function readObdTelemetry(adapter) {
  const values = { connected: Boolean(adapter && adapter.connected) };
  const unavailable = [];
  if (!values.connected || typeof adapter.query !== 'function') {
    return { ...values, unavailable: Object.keys(OBD_TELEMETRY_PARSERS) };
  }
  for (const [name, [command, parse]] of Object.entries(OBD_TELEMETRY_PARSERS)) {
    try {
      values[name] = parse(await adapter.query(command));
    } catch {
      values[name] = null;
    }
    if (values[name] == null) unavailable.push(name);
  }
  values.unavailable = unavailable;
  return values;
}

/**
 * Códigos de falha da resposta do modo 03.
 * Formato: "43 01 33 00 00..." — pares de bytes viram P0133 etc.
 * Primeira letra: 0=P (motor), 1=C (chassi), 2=B (carroceria), 3=U (rede).
 */
function parseDtcCodes(raw) {
  const bytes = hexBytes(raw);
  const start = bytes.indexOf(0x43);
  if (start < 0) return [];
  const letters = ['P', 'C', 'B', 'U'];
  const codes = [];
  for (let i = start + 1; i + 1 < bytes.length; i += 2) {
    const a = bytes[i];
    const b = bytes[i + 1];
    if (a === 0 && b === 0) continue; // preenchimento
    const letter = letters[(a >> 6) & 0x03];
    const first = (a >> 4) & 0x03;
    const rest = [a & 0x0F, (b >> 4) & 0x0F, b & 0x0F]
      .map((n) => n.toString(16).toUpperCase()).join('');
    codes.push(`${letter}${first}${rest}`);
  }
  return [...new Set(codes)];
}

/* ------------------------------------------------------------------ */
/* Tradução dos códigos para português simples                         */
/* ------------------------------------------------------------------ */

const DTC_DESCRIPTIONS = {
  P0101: 'Sensor de fluxo de ar (MAF) fora do esperado — pode falhar a aceleração.',
  P0113: 'Sensor de temperatura do ar de admissão com leitura alta.',
  P0128: 'Motor demorando para esquentar (termostato pode estar travado aberto).',
  P0131: 'Sonda lambda (sensor de oxigênio) com sinal baixo.',
  P0133: 'Sonda lambda lenta para responder.',
  P0171: 'Mistura pobre: entra ar demais ou combustível de menos.',
  P0172: 'Mistura rica: combustível demais.',
  P0300: 'Falha de ignição em vários cilindros (motor falhando).',
  P0301: 'Falha de ignição no cilindro 1.',
  P0302: 'Falha de ignição no cilindro 2.',
  P0303: 'Falha de ignição no cilindro 3.',
  P0304: 'Falha de ignição no cilindro 4.',
  P0335: 'Sensor de rotação do virabrequim sem sinal — o carro pode não pegar.',
  P0340: 'Sensor de fase do comando de válvulas com problema.',
  P0401: 'Recirculação de gases (EGR) insuficiente.',
  P0420: 'Catalisador com eficiência baixa.',
  P0442: 'Pequeno vazamento no sistema de vapores do tanque (EVAP).',
  P0455: 'Vazamento grande no sistema de vapores do tanque (EVAP) — confere a tampa do tanque.',
  P0500: 'Sensor de velocidade do veículo sem sinal.',
  P0562: 'Tensão do sistema baixa (bateria/alternador).',
  P0700: 'Módulo do câmbio pediu atenção (há outro código do câmbio guardado).',
  P1128: 'Corpo de borboleta (TBI) com leitura fora do esperado.',
  U0100: 'Perda de comunicação com o módulo do motor.',
  U0121: 'Perda de comunicação com o módulo do ABS.',
};

const DTC_SYSTEMS = {
  P: 'motor/transmissão',
  C: 'chassi (freios, suspensão, direção)',
  B: 'carroceria (airbag, travas, conforto)',
  U: 'rede de comunicação entre módulos',
};

/** Descrição simples do código; desconhecido ganha explicação do sistema. */
function describeDtc(code) {
  const normalized = String(code || '').toUpperCase();
  if (DTC_DESCRIPTIONS[normalized]) return DTC_DESCRIPTIONS[normalized];
  const system = DTC_SYSTEMS[normalized[0]] || 'sistema do carro';
  return `Falha registrada em ${system}. O código exato ajuda o mecânico a diagnosticar.`;
}

/** Gravidade prática: parar agora x agendar oficina. */
function dtcSeverity(code) {
  const c = String(code || '').toUpperCase();
  if (/^P03(0[0-9]|35|40)/.test(c) || c === 'P0562' || /^U01/.test(c)) return 'alta';
  if (/^P04(20|42|55)/.test(c) || c === 'P0128') return 'baixa';
  return 'media';
}

/* ------------------------------------------------------------------ */
/* HUD: velocímetro, RPM e grade de telemetria                         */
/* ------------------------------------------------------------------ */

/** Faixa do conta-giros para colorir o HUD. */
function rpmZone(rpm) {
  if (rpm == null || !Number.isFinite(rpm)) return 'sem-dado';
  if (rpm < 900) return 'marcha-lenta';
  if (rpm < 3500) return 'normal';
  if (rpm < 5500) return 'alto';
  return 'vermelho';
}

/** Velocidade GPS (m/s do aparelho) -> km/h arredondado. */
function gpsSpeedKmh(metersPerSecond) {
  if (metersPerSecond == null || !Number.isFinite(metersPerSecond) || metersPerSecond < 0) return null;
  return Math.round(metersPerSecond * 3.6);
}

const SOURCE_LABELS = {
  can: 'rede CAN',
  obd2: 'OBD2',
  gps: 'GPS do aparelho',
  calculado: 'calculado',
};

function finiteOrNull(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function decimalPt(value, places) {
  return Number(value).toFixed(places == null ? 1 : places).replace('.', ',');
}

/** Duração curta para o painel: "45 s", "12 min", "1 h 05 min". */
function formatDurationShort(totalSeconds) {
  const seconds = finiteOrNull(totalSeconds);
  if (seconds == null || seconds < 0) return '—';
  const whole = Math.floor(seconds);
  if (whole < 60) return `${whole} s`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** Duração falada: "45 segundos", "12 minutos", "1 hora e 5 minutos". */
function formatDurationSpoken(totalSeconds) {
  const seconds = finiteOrNull(totalSeconds);
  if (seconds == null || seconds < 0) return 'tempo indisponível';
  const whole = Math.floor(seconds);
  if (whole < 60) return whole === 1 ? '1 segundo' : `${whole} segundos`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return minutes === 1 ? '1 minuto' : `${minutes} minutos`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hourText = hours === 1 ? '1 hora' : `${hours} horas`;
  return rest ? `${hourText} e ${rest} ${rest === 1 ? 'minuto' : 'minutos'}` : hourText;
}

/** Valor de um sinal já formatado com unidade ("92 °C", "2,4 bar"). */
function formatSignalValue(name, value) {
  const n = finiteOrNull(value);
  if (n == null) return '—';
  if (name === 'engineOnSeconds') return formatDurationShort(n);
  if (name === 'oilPressureBar') return `${decimalPt(n, 1)} bar`;
  if (name.endsWith('Percent')) return `${Math.round(n)}%`;
  if (name.endsWith('TempC')) return `${Math.round(n)} °C`;
  return String(Math.round(n));
}

function thresholdsWith(overrides) {
  return { ...TELEMETRY_THRESHOLDS, ...(overrides || {}) };
}

/**
 * Alertas por limiar a partir da telemetria combinada. Pressão do óleo
 * só alerta com o motor girando (parado, pressão zero é o esperado).
 * Cada alerta traz a frase falada curta — em movimento, nada de texto
 * longo: encostar/conferir, sem diagnosticar a causa.
 */
function telemetryAlerts(telemetry, options) {
  const o = options || {};
  const t = thresholdsWith(o.thresholds);
  const tel = telemetry || {};
  const value = (name) => finiteOrNull(tel[name] && tel[name].value);
  const rpm = finiteOrNull(o.rpm);
  const alerts = [];
  const add = (signal, level, message) => alerts.push({
    id: `${signal}:${level}`, signal, level, message, spoken: message,
  });

  const engineTemp = value('engineTempC');
  if (engineTemp != null && engineTemp >= t.engineTempCriticalC) {
    add('engineTempC', 'critical',
      `Atenção: temperatura do motor em ${Math.round(engineTemp)} graus. Encosta com segurança e desliga o motor.`);
  } else if (engineTemp != null && engineTemp >= t.engineTempWarningC) {
    add('engineTempC', 'warning',
      `Motor quente: ${Math.round(engineTemp)} graus. Fica de olho e evita forçar.`);
  }

  const transmissionTemp = value('transmissionTempC');
  if (transmissionTemp != null && transmissionTemp >= t.transmissionTempCriticalC) {
    add('transmissionTempC', 'critical',
      `Atenção: temperatura do câmbio em ${Math.round(transmissionTemp)} graus. Encosta e deixa esfriar.`);
  } else if (transmissionTemp != null && transmissionTemp >= t.transmissionTempWarningC) {
    add('transmissionTempC', 'warning',
      `Câmbio quente: ${Math.round(transmissionTemp)} graus. Alivia o pé e fica de olho.`);
  }

  const oilTemp = value('oilTempC');
  if (oilTemp != null && oilTemp >= t.oilTempCriticalC) {
    add('oilTempC', 'critical',
      `Atenção: temperatura do óleo em ${Math.round(oilTemp)} graus. Encosta com segurança.`);
  } else if (oilTemp != null && oilTemp >= t.oilTempWarningC) {
    add('oilTempC', 'warning', `Óleo quente: ${Math.round(oilTemp)} graus. Evita forçar o motor.`);
  }

  const oilPressure = value('oilPressureBar');
  if (oilPressure != null && rpm != null && rpm >= 500) {
    if (oilPressure < t.oilPressureCriticalBelowBar) {
      add('oilPressureBar', 'critical',
        `Atenção: pressão do óleo baixa, ${decimalPt(oilPressure)} bar. Para o carro com segurança e desliga o motor.`);
    } else if (oilPressure < t.oilPressureWarningBelowBar) {
      add('oilPressureBar', 'warning',
        `Pressão do óleo baixa: ${decimalPt(oilPressure)} bar. Confere o nível assim que parar.`);
    }
  }

  const oilLevel = value('oilLevelPercent');
  if (oilLevel != null && oilLevel <= t.oilLevelCriticalPercent) {
    add('oilLevelPercent', 'critical',
      `Atenção: nível do óleo em ${Math.round(oilLevel)}%. Completa o óleo antes de seguir viagem.`);
  } else if (oilLevel != null && oilLevel <= t.oilLevelWarningPercent) {
    add('oilLevelPercent', 'warning',
      `Nível do óleo baixo: ${Math.round(oilLevel)}%. Completa na próxima parada.`);
  }

  const fuel = value('fuelLevelPercent');
  if (fuel != null && fuel <= t.fuelCriticalPercent) {
    add('fuelLevelPercent', 'critical',
      `Combustível na reserva: ${Math.round(fuel)}% do tanque. Abastece na primeira oportunidade.`);
  } else if (fuel != null && fuel <= t.fuelWarningPercent) {
    add('fuelLevelPercent', 'warning',
      `Combustível baixo: ${Math.round(fuel)}% do tanque. Já planeja abastecer.`);
  }

  return alerts;
}

function signalStatus(name, value, alerts) {
  if (finiteOrNull(value) == null) return 'unavailable';
  const alert = (alerts || []).find((a) => a.signal === name);
  return alert ? alert.level : 'ok';
}

/**
 * Monta o objeto de telemetria: para cada sinal, o primeiro candidato
 * com valor válido vence e a origem fica registrada. Sem valor, o
 * sinal fica `available: false` — a tela mostra "não disponível neste
 * carro" em vez de número inventado.
 * candidates: { nomeDoSinal: [{ value, source }, ...] }
 */
function buildTelemetry(candidates, options) {
  const o = options || {};
  const telemetry = {};
  Object.keys(TELEMETRY_SIGNALS).forEach((name) => {
    const meta = TELEMETRY_SIGNALS[name];
    const picked = (candidates[name] || [])
      .map((c) => ({ value: finiteOrNull(c && c.value), source: c && c.source }))
      .find((c) => c.value != null);
    telemetry[name] = {
      name,
      label: meta.label,
      unit: meta.unit,
      value: picked ? picked.value : null,
      source: picked ? picked.source : null,
      sourceLabel: picked ? (SOURCE_LABELS[picked.source] || picked.source)
        : 'não disponível neste carro',
      available: Boolean(picked),
      display: picked ? formatSignalValue(name, picked.value) : '—',
      status: 'unavailable',
    };
  });
  const alerts = telemetryAlerts(telemetry, o);
  Object.values(telemetry).forEach((signal) => {
    signal.status = signalStatus(signal.name, signal.value, alerts);
  });
  return { telemetry, alerts };
}

/** Grade do painel: os seis sinais pedidos, na ordem, prontos p/ tela. */
function telemetryTiles(hudOrTelemetry) {
  const telemetry = (hudOrTelemetry && hudOrTelemetry.telemetry) || hudOrTelemetry || {};
  return TELEMETRY_TILE_ORDER.map((name) => {
    const signal = telemetry[name] || {
      name, label: TELEMETRY_SIGNALS[name].label, unit: TELEMETRY_SIGNALS[name].unit,
      value: null, source: null, sourceLabel: 'não disponível neste carro',
      available: false, display: '—', status: 'unavailable',
    };
    return { ...signal };
  });
}

/**
 * Conta o tempo de carro ligado quando nenhuma fonte entrega esse
 * dado: começa quando o Jarvis vê o RPM subir e zera quando o motor
 * desliga. Se OBD2/CAN entregarem o tempo real, ele manda (update com
 * engineOnSeconds) e o calculado só continua a contagem dali.
 */
function createEngineRunTracker(options) {
  const o = options || {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  let startedAt = null;
  return {
    update(input) {
      const i = input || {};
      const authoritative = finiteOrNull(i.engineOnSeconds);
      if (authoritative != null) {
        startedAt = authoritative > 0 ? now() - authoritative * 1000 : null;
        return;
      }
      const rpm = finiteOrNull(i.rpm);
      if (rpm != null && rpm >= 300 && startedAt == null) startedAt = now();
      if (rpm != null && rpm < 100) startedAt = null;
    },
    seconds() {
      return startedAt == null ? null : Math.max(0, Math.floor((now() - startedAt) / 1000));
    },
    running() { return startedAt != null; },
  };
}

function hudFromParts(parts) {
  const speedKmh = parts.speedKmh;
  const rpm = parts.rpm;
  return {
    speedKmh,
    speedSource: parts.speedSource,
    rpm,
    rpmSource: parts.rpmSource,
    rpmZone: rpmZone(rpm),
    moving: speedKmh != null && speedKmh > 5,
    speedLabel: speedKmh == null ? '—' : String(speedKmh),
    rpmLabel: rpm == null ? '—' : rpm.toLocaleString('pt-BR'),
    telemetry: parts.telemetry,
    alerts: parts.alerts,
    tiles: telemetryTiles(parts.telemetry),
    sources: parts.sources,
    note: parts.note || '',
  };
}

/**
 * Estado do painel a partir de valores OBD2/GPS soltos (compatível com
 * a chamada antiga). Para OBD2 + CAN combinados, combineTelemetry.
 */
function carHudState(input) {
  const o = input || {};
  const obd = o.obd || {};
  const obdSpeed = finiteOrNull(o.obdSpeedKmh != null ? o.obdSpeedKmh : obd.speedKmh);
  const gpsSpeed = gpsSpeedKmh(o.gpsSpeedMs);
  const speedKmh = obdSpeed != null ? Math.round(obdSpeed) : gpsSpeed;
  const rpmRaw = finiteOrNull(o.obdRpm != null ? o.obdRpm : obd.rpm);
  const rpm = rpmRaw == null ? null : Math.round(rpmRaw);
  const calculated = finiteOrNull(o.calculatedEngineOnSeconds);
  const candidates = {};
  Object.keys(TELEMETRY_SIGNALS).forEach((name) => {
    candidates[name] = [{ value: obd[name], source: 'obd2' }];
  });
  candidates.engineOnSeconds.push({ value: calculated, source: 'calculado' });
  const { telemetry, alerts } = buildTelemetry(candidates, { rpm, thresholds: o.thresholds });
  return hudFromParts({
    speedKmh,
    speedSource: obdSpeed != null ? 'obd2' : gpsSpeed != null ? 'gps' : null,
    rpm,
    rpmSource: rpm != null ? 'obd2' : null,
    telemetry,
    alerts,
    sources: {
      obd2: Boolean(obd.connected || obdSpeed != null || rpm != null),
      can: false,
      canConfigured: false,
      gps: o.gpsSpeedMs != null,
    },
    note: rpm == null
      ? 'RPM, temperaturas, óleo e erros precisam do adaptador OBD2/CAN conectado; sem ele, só a velocidade pelo GPS.'
      : '',
  });
}

/* ------------------------------------------------------------------ */
/* Rede CAN: sinais configuráveis por montadora/modelo                 */
/* ------------------------------------------------------------------ */

/**
 * Definição de sinal CAN: onde o valor mora dentro do quadro.
 * { id: 0x316, startByte: 2, length: 2, scale: 0.25, offset: 0,
 *   endian: 'big'|'little', unit: 'bar'|'kPa'|'psi', min, max }
 * Não existe tabela universal: cada montadora/modelo usa IDs e
 * formatos próprios. Sem definição do carro dele, nada é decodificado
 * (melhor "não sei" honesto do que número inventado no painel).
 */
function decodeCanSignal(frame, definition) {
  if (!frame || !definition) return null;
  if (Number(frame.id) !== Number(definition.id)) return null;
  const data = Array.isArray(frame.data) ? frame.data : [];
  const start = Number(definition.startByte) || 0;
  const length = Math.min(4, Math.max(1, Number(definition.length) || 1));
  const bytes = data.slice(start, start + length);
  if (bytes.length < length) return null;
  const ordered = definition.endian === 'little' ? [...bytes].reverse() : bytes;
  let raw = 0;
  ordered.forEach((b) => { raw = (raw * 256) + (Number(b) & 0xFF); });
  const scale = definition.scale == null ? 1 : Number(definition.scale);
  const offset = Number(definition.offset) || 0;
  return raw * scale + offset;
}

const CAN_SIGNAL_NAMES = ['speed', 'rpm', ...Object.keys(TELEMETRY_SIGNALS)];

/** Faixas plausíveis: fora disso é mapa errado/ruído, não vai pra tela. */
const CAN_PLAUSIBLE_RANGES = {
  speed: [0, 300],
  rpm: [0, 12000],
  engineOnSeconds: [0, 604800],
  engineTempC: [-40, 180],
  transmissionTempC: [-40, 200],
  oilPressureBar: [0, 12],
  oilLevelPercent: [0, 100],
  fuelLevelPercent: [0, 100],
  oilTempC: [-40, 200],
};

/** Pressão do óleo chega em bar; mapa em kPa/psi é convertido. */
function normalizeCanValue(name, value, definition) {
  let n = finiteOrNull(value);
  if (n == null) return null;
  const unit = definition && definition.unit;
  if (name === 'oilPressureBar' && unit === 'kPa') n /= 100;
  if (name === 'oilPressureBar' && unit === 'psi') n *= 0.0689476;
  const min = definition && definition.min != null ? Number(definition.min)
    : (CAN_PLAUSIBLE_RANGES[name] || [])[0];
  const max = definition && definition.max != null ? Number(definition.max)
    : (CAN_PLAUSIBLE_RANGES[name] || [])[1];
  if (min != null && n < min) return null;
  if (max != null && n > max) return null;
  return n;
}

/**
 * createCanSource({ adapter, signals }) — adapter trocável:
 *   { connected, onFrame(callback) }
 * signals: mapa do modelo do carro, ex.:
 *   { speed, rpm, engineTempC, transmissionTempC, oilPressureBar,
 *     oilLevelPercent, fuelLevelPercent, engineOnSeconds, oilTempC }
 * Guarda o último valor de cada sinal com o horário; valor velho
 * (> staleMs) é descartado para o HUD não mostrar número congelado.
 */
function createCanSource(options) {
  const o = options || {};
  const adapter = o.adapter || null;
  const signals = o.signals || {};
  const staleMs = o.staleMs == null ? 2000 : Number(o.staleMs);
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const last = {}; // nome -> { value, at }

  function handleFrame(frame) {
    CAN_SIGNAL_NAMES.forEach((name) => {
      if (!signals[name]) return;
      const value = normalizeCanValue(name, decodeCanSignal(frame, signals[name]), signals[name]);
      if (value != null) last[name] = { value, at: now() };
    });
  }

  if (adapter && typeof adapter.onFrame === 'function') adapter.onFrame(handleFrame);

  function fresh(name) {
    const entry = last[name];
    if (!entry || now() - entry.at > staleMs) return null;
    return entry.value;
  }

  const configuredSignals = CAN_SIGNAL_NAMES.filter((name) => signals[name]);

  return {
    connected: Boolean(adapter && adapter.connected),
    configured: configuredSignals.length > 0,
    configuredSignals,
    handleFrame,
    signal: fresh,
    speedKmh: () => fresh('speed'),
    rpm: () => fresh('rpm'),
    telemetry() {
      const values = {};
      Object.keys(TELEMETRY_SIGNALS).forEach((name) => { values[name] = fresh(name); });
      return values;
    },
    note: () => {
      if (!adapter || !adapter.connected) return 'Rede CAN: adaptador CAN não conectado.';
      if (!configuredSignals.length) {
        return 'Rede CAN conectada, mas sem o mapa de sinais deste modelo ainda: ' +
          'os IDs da CAN variam por montadora/modelo, então não vou inventar número. ' +
          'O OBD2 cobre velocidade, RPM, tempo ligado, temperatura do motor e combustível enquanto isso.';
      }
      const labels = configuredSignals.map((name) => (TELEMETRY_SIGNALS[name]
        ? TELEMETRY_SIGNALS[name].label.toLowerCase()
        : name === 'speed' ? 'velocidade' : 'RPM'));
      return `Rede CAN lendo ${labels.join(', ')} direto do barramento do carro. ` +
        'Sinal sem mapa neste modelo continua indisponível, sem número inventado.';
    },
  };
}

/**
 * Telemetria combinada: melhor fonte presente para cada dado.
 * Velocidade/RPM e demais sinais: CAN (contínua e rápida) > OBD2
 * (consulta) > GPS (só velocidade) / calculado (só tempo ligado).
 * Câmbio, pressão e nível do óleo só existem com CAN mapeada (ou PID
 * do fabricante entregue pelo adaptador em obd.*). Erros/varredura:
 * OBD2 (padrão). Devolve o HUD com a origem de cada número, a grade de
 * telemetria, os alertas por limiar e os avisos honestos.
 */
function combineTelemetry(input) {
  const o = input || {};
  const can = o.can || null;
  const obd = o.obd || {}; // valores de readObdTelemetry ou equivalentes
  const canValues = can && typeof can.telemetry === 'function' ? can.telemetry() : {};
  const canSpeed = can ? can.speedKmh() : null;
  const canRpm = can ? can.rpm() : null;
  const obdSpeed = finiteOrNull(obd.speedKmh);
  const obdRpm = finiteOrNull(obd.rpm);
  const speedKmh = canSpeed != null ? Math.round(canSpeed)
    : obdSpeed != null ? Math.round(obdSpeed)
    : gpsSpeedKmh(o.gpsSpeedMs);
  const rpm = canRpm != null ? Math.round(canRpm)
    : obdRpm != null ? Math.round(obdRpm) : null;
  const calculated = finiteOrNull(o.calculatedEngineOnSeconds) != null
    ? finiteOrNull(o.calculatedEngineOnSeconds)
    : (o.engineStartedAt != null
      ? Math.max(0, Math.floor(((o.now || Date.now()) - o.engineStartedAt) / 1000))
      : null);

  const candidates = {};
  Object.keys(TELEMETRY_SIGNALS).forEach((name) => {
    candidates[name] = [
      { value: canValues[name], source: 'can' },
      { value: obd[name], source: 'obd2' },
    ];
  });
  candidates.engineOnSeconds.push({ value: calculated, source: 'calculado' });
  const { telemetry, alerts } = buildTelemetry(candidates, { rpm, thresholds: o.thresholds });

  const notes = [];
  if (can) notes.push(can.note());
  if (!obd.connected && !(can && can.connected)) {
    notes.push('Sem adaptador OBD2/CAN: velocidade só pelo GPS, telemetria indisponível e varredura vira checklist.');
  } else if (obd.connected) {
    const missing = telemetryTiles(telemetry).filter((tile) => !tile.available);
    if (missing.length) {
      notes.push('Não disponível neste carro: ' +
        missing.map((tile) => tile.label.toLowerCase()).join(', ') +
        ' (PID sem suporte ou sinal CAN sem mapa do modelo).');
    }
  }

  return hudFromParts({
    speedKmh,
    speedSource: canSpeed != null ? 'can'
      : obdSpeed != null ? 'obd2'
      : speedKmh != null ? 'gps' : null,
    rpm,
    rpmSource: canRpm != null ? 'can' : obdRpm != null ? 'obd2' : null,
    telemetry,
    alerts,
    sources: {
      obd2: Boolean(obd.connected),
      can: Boolean(can && can.connected),
      canConfigured: Boolean(can && can.configured),
      gps: o.gpsSpeedMs != null,
    },
    note: notes.join(' '),
  });
}

/* ------------------------------------------------------------------ */
/* Respostas faladas da telemetria                                     */
/* ------------------------------------------------------------------ */

const UNAVAILABLE_REASONS = {
  engineOnSeconds: 'preciso do adaptador OBD2/CAN conectado, ou de ver o motor ligar para contar o tempo',
  engineTempC: 'preciso do adaptador OBD2/CAN conectado e do PID de temperatura suportado neste carro',
  transmissionTempC: 'a temperatura do câmbio não tem PID padrão: preciso da rede CAN mapeada para este modelo',
  oilPressureBar: 'a pressão do óleo não tem PID padrão: preciso da rede CAN mapeada para este modelo',
  oilLevelPercent: 'o nível do óleo não tem PID padrão: preciso da rede CAN mapeada para este modelo',
  fuelLevelPercent: 'preciso do adaptador OBD2/CAN conectado e do PID de combustível suportado neste carro',
  oilTempC: 'preciso do adaptador OBD2/CAN conectado e do PID de temperatura do óleo suportado neste carro',
};

/** Resposta falada de um sinal ("temperatura do motor?", "combustível?"). */
function carSignalReply(hud, signal) {
  const h = hud || combineTelemetry({});
  const telemetry = h.telemetry || {};
  if (signal === 'oil') {
    return ['oilPressureBar', 'oilLevelPercent', 'oilTempC']
      .map((name) => carSignalReply(h, name)).join(' ');
  }
  const entry = telemetry[signal];
  if (!entry) return carStatusReply(h);
  if (!entry.available) {
    return `${entry.label}: não disponível neste carro agora — ${UNAVAILABLE_REASONS[signal] || 'sem fonte conectada'}.`;
  }
  const via = ` (via ${entry.sourceLabel})`;
  switch (signal) {
    case 'engineOnSeconds':
      return entry.value > 0
        ? `O carro está ligado há ${formatDurationSpoken(entry.value)}${via}.`
        : `O motor acabou de ligar ou está desligado${via}.`;
    case 'engineTempC':
      return `Temperatura do motor em ${Math.round(entry.value)} graus, pelo líquido de arrefecimento${via}.`;
    case 'transmissionTempC':
      return `Temperatura do câmbio em ${Math.round(entry.value)} graus${via}.`;
    case 'oilPressureBar':
      return `Pressão do óleo em ${decimalPt(entry.value)} bar${via}.`;
    case 'oilLevelPercent':
      return `Nível do óleo em ${Math.round(entry.value)}%${via}.`;
    case 'fuelLevelPercent':
      return `Combustível em ${Math.round(entry.value)}% do tanque${via}.`;
    case 'oilTempC':
      return `Temperatura do óleo em ${Math.round(entry.value)} graus${via}.`;
    default:
      return `${entry.label}: ${entry.display}${via}.`;
  }
}

/** Resumo falado curto do carro (sem texto longo em movimento). */
function carStatusReply(hud) {
  const h = hud || combineTelemetry({});
  const telemetry = h.telemetry || {};
  const hasTelemetry = Object.values(telemetry).some((signal) => signal.available);
  if (h.speedKmh == null && h.rpm == null && !hasTelemetry) {
    return 'Ainda sem dados do carro: conecta o adaptador OBD2/CAN para velocidade, RPM, ' +
      'temperaturas, óleo e combustível, ou libera o GPS para eu mostrar a velocidade.';
  }
  const parts = [];
  if (h.speedKmh != null) parts.push(`${h.speedKmh} quilômetros por hora`);
  if (h.rpm != null) parts.push(`motor a ${h.rpmLabel} RPM`);
  if (telemetry.engineTempC && telemetry.engineTempC.available) {
    parts.push(`motor a ${Math.round(telemetry.engineTempC.value)} graus`);
  }
  if (telemetry.fuelLevelPercent && telemetry.fuelLevelPercent.available) {
    parts.push(`combustível em ${Math.round(telemetry.fuelLevelPercent.value)}%`);
  }
  let reply = parts.join(', ') + '.';
  if (h.alerts && h.alerts.length) reply += ' ' + h.alerts[0].message;
  return reply;
}

/** Linha de telemetria para a varredura (antes de sair pode ser completa). */
function telemetryScanSummary(hud) {
  const tiles = telemetryTiles(hud);
  const available = tiles.filter((tile) => tile.available);
  const missing = tiles.filter((tile) => !tile.available);
  const parts = [];
  if (available.length) {
    parts.push('Telemetria: ' + available
      .map((tile) => `${tile.label.toLowerCase()} ${tile.display} (${tile.sourceLabel})`)
      .join(', ') + '.');
  }
  if (missing.length) {
    parts.push('Não disponível neste carro: ' +
      missing.map((tile) => tile.label.toLowerCase()).join(', ') + '.');
  }
  return parts.join(' ');
}

/* ------------------------------------------------------------------ */
/* Varredura antes de sair                                             */
/* ------------------------------------------------------------------ */

const PRE_DRIVE_CHECKLIST = [
  'Pneus calibrados e sem bolha/corte visível',
  'Nível do óleo e da água do radiador conferidos (no Jarvis quando houver leitura, senão na vareta/reservatório)',
  'Combustível suficiente para o trajeto',
  'Luzes, setas e freio funcionando',
  'Nenhuma luz de advertência acesa no painel',
  'Cinto de todos afivelado e carga presa',
];

/**
 * preDriveScan({ adapter, can, calculatedEngineOnSeconds, thresholds })
 * adapter OBD2 trocável: { connected, query(command) -> Promise<string> }
 * can: fonte de createCanSource (opcional, entra na telemetria).
 * Com adaptador: lê códigos de falha + telemetria completa e inclui
 * tempo ligado, temperaturas, óleo e combustível no relatório falado,
 * com alertas por limiar. Sem adaptador: checklist guiado + aviso do
 * que não foi verificado (a telemetria da CAN, se houver, ainda entra).
 * Nunca inventa "sem erros" sem ter lido o carro.
 */
async function preDriveScan(options) {
  const o = options || {};
  const adapter = o.adapter || null;
  const can = o.can || null;
  if (!adapter || !adapter.connected || typeof adapter.query !== 'function') {
    const hud = combineTelemetry({
      can,
      obd: { connected: false },
      calculatedEngineOnSeconds: o.calculatedEngineOnSeconds,
      thresholds: o.thresholds,
    });
    const summary = telemetryScanSummary(hud);
    const alertText = hud.alerts.length ? ' ' + hud.alerts.map((a) => a.message).join(' ') : '';
    return {
      ok: true,
      scanned: false,
      codes: [],
      telemetry: hud.telemetry,
      alerts: hud.alerts,
      hud,
      checklist: [...PRE_DRIVE_CHECKLIST],
      reply: 'Sem adaptador OBD2 conectado eu não consigo ler os erros do carro. ' +
        (summary ? summary + ' ' : '') +
        'Faz o checklist rápido comigo: ' + PRE_DRIVE_CHECKLIST.join('; ') + '. ' +
        'O que eu NÃO verifiquei: códigos de falha do motor e bateria' +
        (hud.telemetry.engineTempC.available ? '' : ', temperatura do motor') +
        (hud.telemetry.fuelLevelPercent.available ? '' : ', nível de combustível') +
        '. Com o adaptador OBD2 Bluetooth encaixado, diz "varredura do carro" que eu leio de verdade.' +
        alertText,
    };
  }
  try {
    const dtcRaw = await adapter.query(OBD_COMMANDS.dtc);
    const obd = await readObdTelemetry(adapter);
    const codes = parseDtcCodes(dtcRaw).map((code) => ({
      code,
      description: describeDtc(code),
      severity: dtcSeverity(code),
    }));
    const hud = combineTelemetry({
      can,
      obd,
      calculatedEngineOnSeconds: o.calculatedEngineOnSeconds,
      thresholds: o.thresholds,
    });
    const voltage = finiteOrNull(obd.voltage);
    const warnings = hud.alerts.map((a) => a.message);
    if (voltage != null && voltage < 12.2) {
      warnings.push(`Bateria em ${decimalPt(voltage)}V com o carro parado — está baixa, pode falhar a partida.`);
    }
    const summary = telemetryScanSummary(hud);
    const critical = hud.alerts.filter((a) => a.level === 'critical');
    const base = {
      ok: true,
      scanned: true,
      codes,
      voltage,
      rpm: hud.rpm,
      telemetry: hud.telemetry,
      alerts: hud.alerts,
      hud,
      warnings,
      checklist: [...PRE_DRIVE_CHECKLIST],
    };
    if (!codes.length) {
      return {
        ...base,
        reply: 'Varredura feita: nenhum código de erro guardado no carro.' +
          (voltage != null ? ` Bateria em ${decimalPt(voltage)}V.` : '') +
          (summary ? ' ' + summary : '') +
          (warnings.length ? ' ' + warnings.join(' ') : '') +
          (critical.length
            ? ' Resolve o alerta crítico antes de sair.'
            : warnings.length ? ' Confere os avisos antes de sair.' : ' Pode sair tranquilo — cinto afivelado.'),
      };
    }
    const high = codes.filter((c) => c.severity === 'alta');
    const lines = codes.map((c) => `${c.code}: ${c.description}`);
    return {
      ...base,
      reply: `Varredura feita: achei ${codes.length} código(s) de erro. ` + lines.join(' ') +
        (summary ? ' ' + summary : '') +
        (high.length || critical.length
          ? ' Tem problema sério aí: melhor não pegar estrada antes de passar no mecânico.'
          : ' Nada que impeça de sair agora, mas agenda uma oficina para olhar.') +
        (warnings.length ? ' ' + warnings.join(' ') : ''),
    };
  } catch (error) {
    return {
      ok: false, scanned: false, codes: [],
      checklist: [...PRE_DRIVE_CHECKLIST],
      reply: 'Tentei ler o carro pelo OBD2 e não consegui (' +
        (error && error.message ? error.message : 'sem resposta do adaptador') +
        '). Confere se o adaptador está encaixado e a ignição ligada. Enquanto isso, vale o checklist: ' +
        PRE_DRIVE_CHECKLIST.join('; ') + '.',
    };
  }
}

/* ------------------------------------------------------------------ */
/* Painéis (layouts) do modo carro                                     */
/* ------------------------------------------------------------------ */

/**
 * Pedido do usuário em 2026-12-22, com fotos de referência de painéis
 * digitais estilo "virtual cockpit": dois mostradores redondos (RPM à
 * esquerda, velocidade à direita) com mapa no centro, variante com
 * mapa em tela cheia e mostradores mínimos, variante esportiva com
 * mostrador central único e faixa vermelha. Layout genérico de painel
 * digital — sem marca/logotipo de montadora. A mesma telemetria e os
 * mesmos alertas alimentam todos os layouts; trocar de painel não
 * perde dado nenhum. Centro configurável (mapa/consumo/autonomia/
 * música): sem o dado, mostra o que houver e diz o porquê — nunca
 * inventa consumo, autonomia, marcha ou rota.
 */
const CAR_PANELS = [
  {
    id: 'classico', label: 'Clássico',
    description: 'Dois mostradores redondos (RPM e velocidade) com o centro configurável.',
  },
  {
    id: 'mapa', label: 'Mapa',
    description: 'Mapa/navegação em destaque, mostradores mínimos nos cantos.',
  },
  {
    id: 'esportivo', label: 'Esportivo',
    description: 'Mostrador central único grande, faixa vermelha e velocidade digital no centro.',
  },
  {
    id: 'telemetria', label: 'Telemetria',
    description: 'Velocímetro e RPM digitais + grade completa de telemetria.',
  },
  {
    id: 'meu-painel', label: 'Meu painel',
    description: 'Painel personalizado: você escolhe onde cada mostrador fica, o que mostra, o tamanho e a cor.',
  },
];

const DEFAULT_CAR_PANEL = 'classico';

const CAR_CENTER_OPTIONS = [
  { id: 'auto', label: 'Automático' },
  { id: 'mapa', label: 'Mapa' },
  { id: 'consumo', label: 'Consumo' },
  { id: 'autonomia', label: 'Autonomia' },
  { id: 'musica', label: 'Música' },
];

const DEFAULT_CAR_CENTER = 'auto';

/* ------------------------------------------------------------------ */
/* Meu painel: personalização livre (pedido do usuário em 2026-12-22)  */
/* Ajustar onde cada mostrador fica e coisas do tipo: três posições    */
/* (esquerda/centro/direita), conteúdo e tamanho por mostrador, cor do */
/* painel e cartões de telemetria mostrar/esconder. A configuração é   */
/* só preferência de tela: a telemetria e os alertas são os mesmos.    */
/* ------------------------------------------------------------------ */

const CAR_PANEL_SLOTS = [
  { id: 'left', label: 'Esquerda' },
  { id: 'center', label: 'Centro' },
  { id: 'right', label: 'Direita' },
];

/** O que pode ir em cada mostrador (escalas honestas por sinal). */
const CAR_GAUGE_KINDS = [
  { id: 'rpm', label: 'RPM', unit: 'RPM', min: 0, max: 8000, majorStep: 1000, minorStep: 500, redlineFrom: 6500, tickDivisor: 1000 },
  { id: 'speed', label: 'Velocidade', unit: 'km/h', min: 0, max: 240, majorStep: 20, minorStep: 10 },
  { id: 'engineTempC', label: 'Temperatura do motor', unit: '°C', min: 40, max: 130, majorStep: 10, minorStep: 5, redlineFrom: 105 },
  { id: 'fuelLevelPercent', label: 'Combustível', unit: '%', min: 0, max: 100, majorStep: 25, minorStep: 5 },
  { id: 'rangeKm', label: 'Autonomia', unit: 'km', min: 0, max: 600, majorStep: 100, minorStep: 50 },
  { id: 'consumptionKmL', label: 'Consumo', unit: 'km/l', min: 0, max: 20, majorStep: 5, minorStep: 1 },
  { id: 'engineOnSeconds', label: 'Tempo ligado', unit: 'min', min: 0, max: 180, majorStep: 30, minorStep: 10 },
  { id: 'centro', label: 'Centro de informações (mapa/música/resumo)', unit: '' },
  { id: 'nenhum', label: 'Nada (esconder esta posição)', unit: '' },
];

const CAR_GAUGE_SIZES = [
  { id: 'pequeno', label: 'Pequeno' },
  { id: 'medio', label: 'Médio' },
  { id: 'grande', label: 'Grande' },
];

/** Cores do painel, combinando com os temas (HUD ciano/Matrix/Padrão). */
const CAR_PANEL_COLORS = [
  { id: 'ciano', label: 'Ciano (HUD Jarvis)', accent: '#22d3ee', soft: 'rgba(34,211,238,.45)' },
  { id: 'azul', label: 'Azul', accent: '#3b82f6', soft: 'rgba(59,130,246,.45)' },
  { id: 'vermelho', label: 'Vermelho', accent: '#ef4444', soft: 'rgba(239,68,68,.45)' },
  { id: 'verde', label: 'Verde (Matrix)', accent: '#00e065', soft: 'rgba(0,224,101,.45)' },
  { id: 'branco', label: 'Branco', accent: '#f1f5f9', soft: 'rgba(241,245,249,.45)' },
];

const DEFAULT_CAR_PANEL_COLOR = 'ciano';

function defaultCustomPanel() {
  return {
    slots: {
      left: { content: 'rpm', size: 'medio' },
      center: { content: 'centro', size: 'medio' },
      right: { content: 'speed', size: 'medio' },
    },
    color: DEFAULT_CAR_PANEL_COLOR,
    hiddenTiles: [],
  };
}

function normalizeCarPanelColor(value) {
  const id = String(value || '').toLowerCase();
  return CAR_PANEL_COLORS.some((c) => c.id === id) ? id : DEFAULT_CAR_PANEL_COLOR;
}

function carPanelColor(id) {
  return CAR_PANEL_COLORS.find((c) => c.id === normalizeCarPanelColor(id));
}

/** Configuração válida sempre: conteúdo/tamanho/cor/cartões saneados. */
function normalizeCustomPanel(value) {
  const base = defaultCustomPanel();
  const input = value && typeof value === 'object' ? value : {};
  const slotsIn = input.slots && typeof input.slots === 'object' ? input.slots : {};
  const slots = {};
  CAR_PANEL_SLOTS.forEach((slot) => {
    const raw = slotsIn[slot.id];
    const obj = typeof raw === 'string' ? { content: raw } : (raw || {});
    const content = CAR_GAUGE_KINDS.some((k) => k.id === obj.content)
      ? obj.content : base.slots[slot.id].content;
    const size = CAR_GAUGE_SIZES.some((z) => z.id === obj.size)
      ? obj.size : base.slots[slot.id].size;
    slots[slot.id] = { content, size };
  });
  const hiddenTiles = Array.isArray(input.hiddenTiles)
    ? [...new Set(input.hiddenTiles.filter((name) => TELEMETRY_TILE_ORDER.includes(name)))]
    : [];
  return { slots, color: normalizeCarPanelColor(input.color), hiddenTiles };
}

/** Troca dois mostradores de lugar (arrastar ou botão mover). */
function swapCustomSlots(custom, slotA, slotB) {
  const config = normalizeCustomPanel(custom);
  if (!config.slots[slotA] || !config.slots[slotB] || slotA === slotB) return config;
  const tmp = config.slots[slotA];
  config.slots[slotA] = config.slots[slotB];
  config.slots[slotB] = tmp;
  return config;
}

/** Move um mostrador uma casa para a esquerda/direita (botões simples). */
function moveCustomSlot(custom, slot, direction) {
  const order = CAR_PANEL_SLOTS.map((s) => s.id);
  const index = order.indexOf(slot);
  const target = index + (direction === 'left' ? -1 : 1);
  if (index < 0 || target < 0 || target >= order.length) return normalizeCustomPanel(custom);
  return swapCustomSlots(custom, slot, order[target]);
}

function normalizeCarPanel(value) {
  const id = String(value || '').toLowerCase();
  return CAR_PANELS.some((p) => p.id === id) ? id : DEFAULT_CAR_PANEL;
}

function normalizeCarCenter(value) {
  const id = String(value || '').toLowerCase();
  return CAR_CENTER_OPTIONS.some((o) => o.id === id) ? id : DEFAULT_CAR_CENTER;
}

function carPanelLabel(id) {
  const panel = CAR_PANELS.find((p) => p.id === normalizeCarPanel(id));
  return panel ? panel.label : 'Clássico';
}

/* Mostrador analógico: 0° é para cima, sentido horário positivo.
   Varredura de 240° (mínimo a -120°, máximo a +120°), como nos
   painéis das referências. */
const GAUGE_SWEEP_DEG = 240;
const GAUGE_START_DEG = -120;
const RPM_GAUGE_MAX = 8000;
const RPM_REDLINE_FROM = 6500;
const SPEED_GAUGE_MAX = 240;

/** Ângulo do ponteiro para um valor; null quando não há dado. */
function gaugeNeedleAngle(value, min, max) {
  const n = finiteOrNull(value);
  if (n == null || !(max > min)) return null;
  const ratio = Math.min(1, Math.max(0, (n - min) / (max - min)));
  return Math.round((GAUGE_START_DEG + ratio * GAUGE_SWEEP_DEG) * 10) / 10;
}

/** Marcas do mostrador: maiores com número, menores só o traço. */
function gaugeTicks(options) {
  const o = options || {};
  const min = Number(o.min) || 0;
  const max = Number(o.max) || 0;
  const majorStep = Number(o.majorStep) || 0;
  const minorStep = Number(o.minorStep) || 0;
  if (!(max > min) || !majorStep) return [];
  const ticks = [];
  const step = minorStep && minorStep < majorStep ? minorStep : majorStep;
  for (let value = min; value <= max + 1e-9; value += step) {
    const rounded = Math.round(value * 1000) / 1000;
    ticks.push({
      value: rounded,
      angle: gaugeNeedleAngle(rounded, min, max),
      major: Math.abs((rounded - min) % majorStep) < 1e-9,
    });
  }
  return ticks;
}

function escHtml(text) {
  return String(text == null ? '' : text).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function polarPoint(cx, cy, radius, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: Math.round((cx + radius * Math.sin(rad)) * 10) / 10,
    y: Math.round((cy - radius * Math.cos(rad)) * 10) / 10,
  };
}

function arcPath(cx, cy, radius, startAngle, endAngle) {
  const start = polarPoint(cx, cy, radius, startAngle);
  const end = polarPoint(cx, cy, radius, endAngle);
  const largeArc = Math.abs(endAngle - startAngle) > 180 ? 1 : 0;
  return `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x} ${end.y}`;
}

/**
 * Mostrador redondo em SVG (string pura, igual no app e no HTML
 * único). O ponteiro é um <g class="gauge-needle"> com transform CSS
 * — quem renderiza anima trocando o transform (transition no CSS),
 * sem redesenhar o painel. Sem dado: ponteiro estacionado no mínimo,
 * mostrador apagado e centro "—", sem fingir leitura.
 */
function gaugeSvg(options) {
  const o = options || {};
  const kind = String(o.kind || 'rpm').replace(/[^a-zA-Z0-9-]/g, '') || 'rpm';
  const min = Number(o.min) || 0;
  const max = Number(o.max) || (kind === 'rpm' ? RPM_GAUGE_MAX : SPEED_GAUGE_MAX);
  const needleId = String(o.needleId || kind).replace(/[^a-zA-Z0-9-]/g, '') || kind;
  const value = finiteOrNull(o.value);
  const angle = gaugeNeedleAngle(value, min, max);
  const parked = angle == null ? GAUGE_START_DEG : angle;
  const cx = 100;
  const cy = 100;
  const tickDivisor = Number(o.tickDivisor) || (kind === 'rpm' ? 1000 : 1);
  const tickLabel = (v) => String(Math.round(v / tickDivisor));
  const ticks = gaugeTicks({
    min, max,
    majorStep: o.majorStep || (kind === 'rpm' ? 1000 : 20),
    minorStep: o.minorStep || (kind === 'rpm' ? 500 : 10),
  }).map((tick) => {
    const outer = polarPoint(cx, cy, 88, tick.angle);
    const inner = polarPoint(cx, cy, tick.major ? 74 : 80, tick.angle);
    const labelPos = polarPoint(cx, cy, 60, tick.angle);
    const inRed = o.redlineFrom != null && tick.value >= o.redlineFrom;
    return `<line class="gauge-tick${tick.major ? ' major' : ''}${inRed ? ' red' : ''}" ` +
      `x1="${inner.x}" y1="${inner.y}" x2="${outer.x}" y2="${outer.y}"/>` +
      (tick.major
        ? `<text class="gauge-tick-label${inRed ? ' red' : ''}" x="${labelPos.x}" y="${labelPos.y}" ` +
          `text-anchor="middle" dominant-baseline="middle">${escHtml(tickLabel(tick.value))}</text>`
        : '');
  }).join('');
  const redArc = o.redlineFrom != null
    ? `<path class="gauge-redline" d="${arcPath(cx, cy, 88, gaugeNeedleAngle(o.redlineFrom, min, max), GAUGE_START_DEG + GAUGE_SWEEP_DEG)}"/>`
    : '';
  const centerValue = o.centerValue != null ? String(o.centerValue)
    : value == null ? '—'
    : kind === 'rpm' ? value.toLocaleString('pt-BR') : String(Math.round(value));
  const centerLabel = o.centerLabel != null ? String(o.centerLabel)
    : kind === 'rpm' ? 'RPM ×1000' : kind === 'speed' ? 'km/h' : '';
  return `<svg class="gauge-svg gauge-${kind}${value == null ? ' gauge-nodata' : ''}${o.sizeClass ? ' ' + escHtml(o.sizeClass) : ''}" ` +
    `viewBox="0 0 200 200" role="img" aria-label="${escHtml(o.label || (kind === 'rpm' ? 'Conta-giros' : 'Velocímetro'))}">` +
    `<circle class="gauge-ring" cx="${cx}" cy="${cy}" r="95"/>` +
    `<path class="gauge-track" d="${arcPath(cx, cy, 88, GAUGE_START_DEG, GAUGE_START_DEG + GAUGE_SWEEP_DEG)}"/>` +
    redArc + ticks +
    `<g class="gauge-needle" data-gauge-needle="${needleId}" ` +
    `style="transform: rotate(${parked}deg); transform-origin: ${cx}px ${cy}px">` +
    `<polygon class="gauge-needle-shape" points="${cx - 3.5},${cy + 14} ${cx + 3.5},${cy + 14} ${cx},${cy - 70}"/></g>` +
    `<circle class="gauge-hub" cx="${cx}" cy="${cy}" r="9"/>` +
    `<text class="gauge-center-value" data-gauge-value="${needleId}" x="${cx}" y="${cy + 38}" text-anchor="middle">${escHtml(centerValue)}</text>` +
    `<text class="gauge-center-label" x="${cx}" y="${cy + 56}" text-anchor="middle">${escHtml(centerLabel)}</text>` +
    '</svg>';
}

/**
 * Dados extras do painel que não vêm da telemetria OBD2/CAN: relógio,
 * temperatura externa (clima), marcha (só com CAN mapeada), consumo/
 * autonomia/trip (só quando houver fonte ou estimativa configurada),
 * música tocando e navegação ativa. Tudo opcional e honesto: campo
 * sem dado fica null e o centro cai para o que houver.
 */
function carExtrasModel(hud, extras) {
  const e = extras || {};
  const telemetry = (hud && hud.telemetry) || {};
  const fuel = telemetry.fuelLevelPercent && telemetry.fuelLevelPercent.available
    ? telemetry.fuelLevelPercent.value : null;
  const tankLiters = finiteOrNull(e.tankLiters);
  const avgConsumption = finiteOrNull(e.avgConsumptionKmL);
  const consumption = finiteOrNull(e.consumptionKmL) != null
    ? { value: finiteOrNull(e.consumptionKmL), estimated: false }
    : avgConsumption != null && avgConsumption > 0
      ? { value: avgConsumption, estimated: true } : null;
  let range = finiteOrNull(e.rangeKm) != null
    ? { value: Math.round(finiteOrNull(e.rangeKm)), estimated: false } : null;
  if (!range && fuel != null && tankLiters > 0 && avgConsumption > 0) {
    range = { value: Math.round((fuel / 100) * tankLiters * avgConsumption), estimated: true };
  }
  const music = e.music && e.music.title && e.music.title !== 'Nada tocando'
    ? { title: String(e.music.title), artist: String(e.music.artist || ''), playing: Boolean(e.music.playing) }
    : null;
  const navigation = e.navigation && e.navigation.destination
    ? {
      destination: String(e.navigation.destination),
      eta: e.navigation.eta ? String(e.navigation.eta) : '',
      nextInstruction: e.navigation.nextInstruction ? String(e.navigation.nextInstruction) : '',
    }
    : null;
  return {
    clock: e.clock ? String(e.clock) : null,
    outsideTempC: finiteOrNull(e.outsideTempC),
    gear: e.gear ? String(e.gear) : null,
    consumptionKmL: consumption,
    rangeKm: range,
    tripKm: finiteOrNull(e.tripKm),
    music,
    navigation,
  };
}

/**
 * Centro configurável do painel clássico/mapa. Preferência específica
 * sem dado cai para o próximo disponível e avisa no rodapé do centro;
 * sem nada, vira resumo (relógio, temperatura externa, marcha e os
 * sinais que houver). Mapa sem navegação ativa não finge rota.
 */
function carCenterModel(hud, extras, preference) {
  const requested = normalizeCarCenter(preference);
  const x = carExtrasModel(hud, extras);
  const telemetry = (hud && hud.telemetry) || {};
  const builders = {
    mapa: () => x.navigation && {
      kind: 'mapa', title: 'Navegação', big: x.navigation.destination,
      lines: [x.navigation.nextInstruction, x.navigation.eta && `Chegada ${x.navigation.eta}`].filter(Boolean),
    },
    consumo: () => x.consumptionKmL && {
      kind: 'consumo', title: 'Consumo médio', big: `${decimalPt(x.consumptionKmL.value)} km/l`,
      lines: [x.consumptionKmL.estimated ? 'média configurada nos Ajustes' : 'desde a partida'],
    },
    autonomia: () => x.rangeKm && {
      kind: 'autonomia', title: 'Autonomia', big: `${x.rangeKm.value} km`,
      lines: [x.rangeKm.estimated ? 'estimada: tanque + consumo médio dos Ajustes' : 'até esvaziar o tanque'],
    },
    musica: () => x.music && {
      kind: 'musica', title: x.music.playing ? 'Tocando agora' : 'Música', big: x.music.title,
      lines: [x.music.artist].filter(Boolean),
    },
  };
  const order = ['mapa', 'musica', 'autonomia', 'consumo'];
  let center = null;
  let fallback = false;
  if (requested !== 'auto') {
    center = builders[requested]();
    if (!center) fallback = true;
  }
  if (!center) {
    for (const kind of order) {
      center = builders[kind]();
      if (center) break;
    }
  }
  if (!center) {
    const lines = [];
    if (telemetry.engineTempC && telemetry.engineTempC.available) {
      lines.push(`Motor ${telemetry.engineTempC.display}`);
    }
    if (telemetry.fuelLevelPercent && telemetry.fuelLevelPercent.available) {
      lines.push(`Combustível ${telemetry.fuelLevelPercent.display}`);
    }
    if (telemetry.engineOnSeconds && telemetry.engineOnSeconds.available) {
      lines.push(`Ligado há ${telemetry.engineOnSeconds.display}`);
    }
    center = {
      kind: 'resumo', title: 'Hey Jarvis',
      big: x.clock || 'Modo carro',
      lines: lines.length ? lines : ['Diz "varredura do carro" antes de sair'],
    };
  }
  const missingNote = {
    mapa: 'Sem navegação ativa para mostrar no mapa.',
    consumo: 'Sem consumo para mostrar: configura o consumo médio em Ajustes → Carro.',
    autonomia: 'Sem autonomia para mostrar: precisa do combustível lido + tanque e consumo médio em Ajustes → Carro.',
    musica: 'Nada tocando agora.',
  };
  return {
    ...center,
    requested,
    fallback,
    note: fallback ? (missingNote[requested] || '') : '',
    extras: x,
  };
}

/**
 * Valor de um mostrador personalizado a partir da telemetria/extras.
 * Sem dado: value null, display "—" e o porquê — ponteiro estacionado,
 * nunca número inventado. Alerta do sinal acompanha o mostrador.
 */
function carGaugeValue(kind, hud, extras) {
  const h = hud || combineTelemetry({});
  const meta = CAR_GAUGE_KINDS.find((k) => k.id === kind) || CAR_GAUGE_KINDS[0];
  const telemetry = h.telemetry || {};
  const fromSignal = (name) => {
    const signal = telemetry[name] || {};
    return {
      value: signal.available ? signal.value : null,
      display: signal.display || '—',
      available: Boolean(signal.available),
      sourceLabel: signal.sourceLabel || 'não disponível neste carro',
      status: signal.status || 'unavailable',
    };
  };
  let data;
  if (kind === 'rpm') {
    data = { value: h.rpm, display: h.rpmLabel, available: h.rpm != null,
      sourceLabel: h.rpmSource ? SOURCE_LABELS[h.rpmSource] : 'sem adaptador OBD2/CAN',
      status: h.rpmZone === 'vermelho' ? 'critical' : h.rpmZone === 'alto' ? 'warning' : h.rpm == null ? 'unavailable' : 'ok' };
  } else if (kind === 'speed') {
    data = { value: h.speedKmh, display: h.speedLabel, available: h.speedKmh != null,
      sourceLabel: h.speedSource ? SOURCE_LABELS[h.speedSource] : 'sem GPS/adaptador',
      status: h.speedKmh == null ? 'unavailable' : 'ok' };
  } else if (kind === 'rangeKm' || kind === 'consumptionKmL') {
    const x = carExtrasModel(h, extras);
    const entry = kind === 'rangeKm' ? x.rangeKm : x.consumptionKmL;
    data = entry
      ? { value: entry.value, available: true, status: 'ok',
          display: kind === 'rangeKm' ? `${entry.value} km` : `${decimalPt(entry.value)} km/l`,
          sourceLabel: entry.estimated ? 'estimado (Ajustes → Carro)' : 'lido do carro' }
      : { value: null, display: '—', available: false, status: 'unavailable',
          sourceLabel: 'configure tanque/consumo em Ajustes → Carro' };
  } else {
    data = fromSignal(kind);
  }
  // Tempo ligado: ponteiro em minutos, centro com a duração formatada.
  const needleValue = kind === 'engineOnSeconds' && data.value != null
    ? data.value / 60 : data.value;
  return {
    kind, label: meta.label, unit: meta.unit,
    value: data.value, needleValue,
    angle: gaugeNeedleAngle(needleValue, meta.min, meta.max),
    display: data.display, available: data.available,
    sourceLabel: data.sourceLabel, status: data.status,
    min: meta.min, max: meta.max, majorStep: meta.majorStep,
    minorStep: meta.minorStep, redlineFrom: meta.redlineFrom,
    tickDivisor: meta.tickDivisor,
  };
}

/** Modelo do "Meu painel": posições, cor e cartões visíveis. */
function customPanelModel(hud, options) {
  const o = options || {};
  const config = normalizeCustomPanel(o.custom);
  const slots = CAR_PANEL_SLOTS.map((slot) => {
    const cfg = config.slots[slot.id];
    const gauge = cfg.content === 'centro' || cfg.content === 'nenhum'
      ? null : carGaugeValue(cfg.content, hud, o.extras);
    return { id: slot.id, label: slot.label, content: cfg.content, size: cfg.size, gauge };
  });
  const tiles = telemetryTiles(hud).filter((tile) => !config.hiddenTiles.includes(tile.name));
  return { config, color: carPanelColor(config.color), slots, tiles };
}

/** Modelo completo do painel escolhido, pronto para renderizar. */
function carPanelModel(hud, options) {
  const o = options || {};
  const h = hud || combineTelemetry({});
  const panel = normalizeCarPanel(o.panel);
  const center = carCenterModel(h, o.extras, o.center);
  const x = center.extras;
  const tiles = telemetryTiles(h);
  const tileByName = {};
  tiles.forEach((tile) => { tileByName[tile.name] = tile; });
  const custom = customPanelModel(h, o);
  const strip = [
    { label: 'Trip', display: x.tripKm != null ? `${decimalPt(x.tripKm)} km` : '—' },
    { label: 'Autonomia', display: x.rangeKm ? `${x.rangeKm.value} km` : '—' },
    { label: 'Consumo', display: x.consumptionKmL ? `${decimalPt(x.consumptionKmL.value)} km/l` : '—' },
    { label: 'Temp. motor', display: tileByName.engineTempC.display },
    { label: 'Combustível', display: tileByName.fuelLevelPercent.display },
  ];
  return {
    panel,
    panelLabel: carPanelLabel(panel),
    custom,
    color: custom.color,
    center,
    topbar: { clock: x.clock, outsideTempC: x.outsideTempC, gear: x.gear },
    gauges: {
      rpm: {
        value: h.rpm, angle: gaugeNeedleAngle(h.rpm, 0, RPM_GAUGE_MAX),
        zone: h.rpmZone, label: h.rpmLabel, display: h.rpmLabel,
      },
      speed: {
        value: h.speedKmh, angle: gaugeNeedleAngle(h.speedKmh, 0, SPEED_GAUGE_MAX),
        label: h.speedLabel, source: h.speedSource, display: h.speedLabel,
      },
      // Posições do Meu painel: quem renderiza move só o ponteiro e o
      // número do centro, sem redesenhar (animação CSS).
      left: custom.slots[0].gauge,
      center: custom.slots[1].gauge,
      right: custom.slots[2].gauge,
    },
    strip,
    tiles,
    alerts: h.alerts || [],
    hud: h,
  };
}

function carTilesHtml(tiles) {
  return (tiles || []).map((tile) => `
    <div class="car-tile tile-${tile.status}">
      <small>${escHtml(tile.label)}</small>
      <b>${escHtml(tile.display)}</b>
      <span>${escHtml(tile.available ? 'via ' + tile.sourceLabel : tile.sourceLabel)}</span>
    </div>`).join('');
}

function carTopbarHtml(model) {
  const t = model.topbar;
  const bits = [
    t.clock ? `<span class="car-top-clock">${escHtml(t.clock)}</span>` : '',
    t.outsideTempC != null
      ? `<span class="car-top-temp">${decimalPt(t.outsideTempC)}°C fora</span>` : '',
    `<span class="car-top-gear" title="${t.gear ? 'Marcha lida do carro' : 'Marcha sem leitura (precisa da rede CAN mapeada)'}">${escHtml(t.gear || '—')}</span>`,
  ].filter(Boolean).join('');
  return `<div class="car-topbar">${bits}</div>`;
}

function carCenterHtml(center, extraClass) {
  const lines = (center.lines || []).map((line) => `<p>${escHtml(line)}</p>`).join('');
  const note = center.note ? `<p class="car-center-note">${escHtml(center.note)}</p>` : '';
  const mapArt = center.kind === 'mapa'
    ? '<svg class="car-map-art" viewBox="0 0 300 180" aria-hidden="true">' +
      '<path class="car-map-road" d="M0 130 H300 M60 0 V180 M150 0 V180 M230 0 V180 M0 60 H300"/>' +
      '<path class="car-map-route" d="M40 160 C110 120 130 90 175 70 S260 30 285 18"/>' +
      '<circle class="car-map-dot" cx="40" cy="160" r="7"/></svg>'
    : '';
  return `<div class="car-center center-${center.kind}${extraClass ? ' ' + extraClass : ''}">` +
    mapArt +
    `<small>${escHtml(center.title)}</small><b>${escHtml(center.big)}</b>${lines}${note}</div>`;
}

function carStripHtml(model) {
  return '<div class="car-strip">' + model.strip.map((item) =>
    `<span><small>${escHtml(item.label)}</small><b>${escHtml(item.display)}</b></span>`).join('') + '</div>';
}

/**
 * HTML do painel escolhido (string pura). Quem renderiza troca só o
 * transform dos ponteiros e os números digitais entre atualizações
 * (data-gauge-needle/data-gauge-value/data-car-digital), para o
 * ponteiro animar com CSS transition sem redesenhar tudo a cada GPS.
 */
function renderCarPanel(hud, options) {
  const model = carPanelModel(hud, options);
  const h = model.hud;
  const x = model.center.extras;
  const tiles = model.tiles;
  const tileByName = {};
  tiles.forEach((tile) => { tileByName[tile.name] = tile; });
  const rpmGauge = (sizeClass, centerValue, centerLabel) => gaugeSvg({
    kind: 'rpm', value: h.rpm, min: 0, max: RPM_GAUGE_MAX,
    majorStep: 1000, minorStep: 500, redlineFrom: RPM_REDLINE_FROM,
    label: 'Conta-giros (RPM)', sizeClass, centerValue, centerLabel,
  });
  const speedGauge = (sizeClass, centerValue, centerLabel) => gaugeSvg({
    kind: 'speed', value: h.speedKmh, min: 0, max: SPEED_GAUGE_MAX,
    majorStep: 20, minorStep: 10,
    label: 'Velocímetro (km/h)', sizeClass, centerValue, centerLabel,
  });
  let body = '';
  if (model.panel === 'classico') {
    const rpmCenter = x.consumptionKmL
      ? { value: decimalPt(x.consumptionKmL.value), label: 'km/l consumo' }
      : { value: tileByName.engineOnSeconds.display, label: 'tempo ligado' };
    const speedCenter = x.rangeKm
      ? { value: String(x.rangeKm.value), label: 'km autonomia' }
      : { value: tileByName.fuelLevelPercent.display, label: 'combustível' };
    body = carTopbarHtml(model) +
      '<div class="cluster-row">' +
      rpmGauge('gauge-main', rpmCenter.value, rpmCenter.label) +
      carCenterHtml(model.center) +
      speedGauge('gauge-main', speedCenter.value, speedCenter.label) +
      '</div>' + carStripHtml(model);
  } else if (model.panel === 'mapa') {
    body = carTopbarHtml(model) +
      carCenterHtml(model.center, 'car-center-map') +
      '<div class="map-minis">' +
      rpmGauge('gauge-mini') +
      `<div class="map-digital"><b data-car-digital="speed">${escHtml(h.speedLabel)}</b><small>km/h</small></div>` +
      speedGauge('gauge-mini') +
      '</div>' + carStripHtml(model);
  } else if (model.panel === 'esportivo') {
    const side = (names) => '<div class="sport-side">' + names.map((name) => {
      const tile = tileByName[name];
      return `<div class="car-tile tile-${tile.status}"><small>${escHtml(tile.label)}</small>` +
        `<b>${escHtml(tile.display)}</b><span>${escHtml(tile.available ? 'via ' + tile.sourceLabel : tile.sourceLabel)}</span></div>`;
    }).join('') + '</div>';
    body = carTopbarHtml(model) +
      '<div class="sport-row">' +
      side(['engineTempC', 'transmissionTempC', 'oilPressureBar']) +
      '<div class="sport-center">' +
      rpmGauge('gauge-sport', h.speedLabel, 'km/h') +
      `<div class="sport-gear" title="${model.topbar.gear ? 'Marcha lida do carro' : 'Marcha sem leitura (precisa da rede CAN mapeada)'}">${escHtml(model.topbar.gear || '—')}</div>` +
      '</div>' +
      side(['fuelLevelPercent', 'oilLevelPercent', 'engineOnSeconds']) +
      '</div>';
  } else if (model.panel === 'meu-painel') {
    const slotHtml = model.custom.slots.map((slot) => {
      if (slot.content === 'nenhum') {
        return `<div class="custom-slot slot-${slot.id} slot-empty" data-custom-slot="${slot.id}" aria-hidden="true"></div>`;
      }
      if (slot.content === 'centro') {
        return `<div class="custom-slot slot-${slot.id}" data-custom-slot="${slot.id}">` +
          carCenterHtml(model.center, `custom-center size-${slot.size}`) + '</div>';
      }
      const g = slot.gauge;
      return `<div class="custom-slot slot-${slot.id} slot-alert-${g.status}" data-custom-slot="${slot.id}" ` +
        `data-custom-content="${g.kind}" title="${escHtml(g.label)} · ${escHtml(g.available ? 'via ' + g.sourceLabel : g.sourceLabel)}">` +
        gaugeSvg({
          kind: g.kind, needleId: slot.id, value: g.needleValue,
          min: g.min, max: g.max, majorStep: g.majorStep, minorStep: g.minorStep,
          redlineFrom: g.redlineFrom, tickDivisor: g.tickDivisor,
          label: g.label, sizeClass: `gauge-custom gauge-size-${slot.size}`,
          centerValue: g.display, centerLabel: g.unit,
        }) +
        `<small class="custom-slot-label">${escHtml(g.label)} · ${escHtml(g.available ? g.sourceLabel : 'não disponível')}</small></div>`;
    }).join('');
    body = carTopbarHtml(model) +
      `<div class="custom-row">${slotHtml}</div>` +
      (model.custom.tiles.length
        ? `<div id="car-telemetry" aria-label="Telemetria do carro">${carTilesHtml(model.custom.tiles)}</div>`
        : '<p class="custom-no-tiles">Cartões de telemetria escondidos na personalização.</p>') +
      carStripHtml(model);
  } else { // telemetria: layout digital + grade (o que já existia)
    body = '<div id="car-gauges">' +
      `<div class="gauge"><span id="car-speed" data-car-digital="speed">${escHtml(h.speedLabel)}</span><small>km/h</small></div>` +
      `<div class="gauge"><span id="car-rpm" data-car-digital="rpm" class="${h.rpmZone === 'vermelho' ? 'rpm-vermelho' : h.rpmZone === 'alto' ? 'rpm-alto' : ''}">${escHtml(h.rpmLabel)}</span><small>RPM</small></div>` +
      '</div>' +
      `<div id="car-telemetry" aria-label="Telemetria do carro">${carTilesHtml(tiles)}</div>`;
  }
  return `<div class="car-panel panel-${model.panel} color-${model.color.id}" data-car-panel="${model.panel}" ` +
    `data-car-color="${model.color.id}" ` +
    `style="--car-accent:${model.color.accent};--car-accent-soft:${model.color.soft}" ` +
    `aria-label="Painel ${escHtml(model.panelLabel)} do modo carro">${body}</div>`;
}

/**
 * Assinatura do que exige redesenhar o painel. Velocidade/RPM mudando
 * não entram (só o ponteiro/digital atualiza, com animação); layout,
 * centro, faixa inferior, cartões e relógio entram.
 */
function carPanelSignature(hud, options) {
  const model = carPanelModel(hud, options);
  return JSON.stringify({
    panel: model.panel,
    custom: model.custom.config,
    center: [model.center.kind, model.center.big, model.center.lines, model.center.note],
    topbar: model.topbar,
    strip: model.strip,
    tiles: model.tiles.map((t) => [t.display, t.status, t.sourceLabel]),
    alerts: model.alerts.map((a) => a.id),
  });
}


const api = {
  OBD_COMMANDS,
  TELEMETRY_SIGNALS,
  TELEMETRY_TILE_ORDER,
  TELEMETRY_THRESHOLDS,
  DTC_DESCRIPTIONS,
  PRE_DRIVE_CHECKLIST,
  cleanElmResponse,
  hexBytes,
  parseSpeedKmh,
  parseRpm,
  parseVoltage,
  parseEngineTempC,
  parseOilTempC,
  parseFuelLevelPercent,
  parseEngineOnSeconds,
  readObdTelemetry,
  parseDtcCodes,
  describeDtc,
  dtcSeverity,
  rpmZone,
  gpsSpeedKmh,
  formatDurationShort,
  formatDurationSpoken,
  formatSignalValue,
  telemetryAlerts,
  buildTelemetry,
  telemetryTiles,
  createEngineRunTracker,
  carHudState,
  preDriveScan,
  telemetryScanSummary,
  carSignalReply,
  carStatusReply,
  decodeCanSignal,
  createCanSource,
  combineTelemetry,
  CAR_PANELS,
  DEFAULT_CAR_PANEL,
  CAR_CENTER_OPTIONS,
  DEFAULT_CAR_CENTER,
  GAUGE_SWEEP_DEG,
  GAUGE_START_DEG,
  RPM_GAUGE_MAX,
  RPM_REDLINE_FROM,
  SPEED_GAUGE_MAX,
  normalizeCarPanel,
  normalizeCarCenter,
  carPanelLabel,
  CAR_PANEL_SLOTS,
  CAR_GAUGE_KINDS,
  CAR_GAUGE_SIZES,
  CAR_PANEL_COLORS,
  DEFAULT_CAR_PANEL_COLOR,
  defaultCustomPanel,
  normalizeCustomPanel,
  normalizeCarPanelColor,
  carPanelColor,
  swapCustomSlots,
  moveCustomSlot,
  carGaugeValue,
  customPanelModel,
  gaugeNeedleAngle,
  gaugeTicks,
  gaugeSvg,
  carExtrasModel,
  carCenterModel,
  carPanelModel,
  renderCarPanel,
  carPanelSignature,
};

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.HeyJarvisCar = api;
})();
