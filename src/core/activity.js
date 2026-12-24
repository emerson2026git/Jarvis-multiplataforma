'use strict';

/**
 * Atividade ao vivo, abertura e aquecimento de conexão.
 *
 * Arquitetura nossa, inspirada na experiência das alphas 37–39 do Leon
 * (linha do tempo no launcher, log local de falha, conexão antecipada e
 * sinal de "pensando" mais cedo), sem copiar código do projeto.
 *
 * Regras de honestidade:
 * - porcentagem só aparece quando quem executa informa progresso real;
 * - warm-up não chama o modelo nem gasta cota: é só preparação de conexão,
 *   com trava contra repetição;
 * - log de abertura nunca inclui chave, token ou senha (quem chama passa
 *   só nomes de etapas e mensagens já seguras).
 */
// IIFE: no HTML único todos os núcleos dividem o escopo global.
(function () {
  'use strict';

  const STEP_STATES = ['waiting', 'doing', 'done', 'error'];
  const STEP_LABELS = {
    waiting: 'aguardando',
    doing: 'fazendo',
    done: 'pronto',
    error: 'erro',
  };
  const STEP_ICONS = {
    waiting: '○',
    doing: '◌',
    done: '✓',
    error: '!',
  };
  const DEFAULT_WARMUP_COOLDOWN_MS = 5 * 60 * 1000;

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  /** Progresso real ou nada: inválido vira null (sem % inventada). */
  function normalizeProgress(progress) {
    if (progress == null || progress === '') return null;
    const value = Number(progress);
    if (!Number.isFinite(value)) return null;
    return Math.max(0, Math.min(100, Math.round(value)));
  }

  function normalizeStep(step, index) {
    const raw = typeof step === 'string' ? { label: step } : (step || {});
    const state = STEP_STATES.includes(raw.state) ? raw.state : 'waiting';
    return {
      id: String(raw.id || `step-${index + 1}`),
      label: String(raw.label || `Etapa ${index + 1}`),
      state,
      progress: normalizeProgress(raw.progress),
      detail: raw.detail ? String(raw.detail) : '',
    };
  }

  function cloneActivity(activity) {
    if (!activity) return null;
    return {
      id: activity.id,
      title: activity.title,
      status: activity.status,
      startedAt: activity.startedAt,
      finishedAt: activity.finishedAt,
      steps: activity.steps.map((step) => ({ ...step })),
    };
  }

  /**
   * Linha do tempo de uma atividade por vez (a mais recente fica visível).
   * onChange(snapshot) é chamado a cada mudança para a tela redesenhar.
   */
  function createActivityTimeline(options) {
    const opts = options || {};
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
    let sequence = 0;
    let current = null;

    function emit() {
      if (onChange) onChange(cloneActivity(current));
      return cloneActivity(current);
    }

    function start(spec) {
      const input = spec || {};
      sequence += 1;
      const steps = (Array.isArray(input.steps) && input.steps.length
        ? input.steps
        : [{ id: 'work', label: 'Trabalhando' }]).map(normalizeStep);
      current = {
        id: String(input.id || `activity-${sequence}`),
        title: String(input.title || 'Trabalhando'),
        status: 'running',
        startedAt: now(),
        finishedAt: null,
        steps,
      };
      return emit();
    }

    function update(stepId, patch) {
      if (!current) return null;
      const step = current.steps.find((item) => item.id === stepId);
      if (!step) return cloneActivity(current);
      const next = patch || {};
      if (STEP_STATES.includes(next.state)) step.state = next.state;
      if (Object.prototype.hasOwnProperty.call(next, 'progress')) {
        step.progress = normalizeProgress(next.progress);
      }
      if (Object.prototype.hasOwnProperty.call(next, 'detail')) {
        step.detail = next.detail ? String(next.detail) : '';
      }
      if (next.label) step.label = String(next.label);
      if (step.state === 'done' && step.progress != null) step.progress = 100;
      return emit();
    }

    function finish(detail) {
      if (!current) return null;
      current.steps.forEach((step) => {
        if (step.state === 'waiting' || step.state === 'doing') {
          step.state = 'done';
          if (step.progress != null) step.progress = 100;
        }
      });
      if (detail && current.steps.length) {
        current.steps[current.steps.length - 1].detail = String(detail);
      }
      current.status = 'done';
      current.finishedAt = now();
      return emit();
    }

    function fail(stepId, detail) {
      if (!current) return null;
      const target = current.steps.find((item) => item.id === stepId)
        || current.steps.find((item) => item.state === 'doing')
        || current.steps[current.steps.length - 1];
      if (target) {
        target.state = 'error';
        if (detail) target.detail = String(detail);
      }
      current.status = 'error';
      current.finishedAt = now();
      return emit();
    }

    function clear() {
      current = null;
      return emit();
    }

    return {
      start,
      update,
      finish,
      fail,
      clear,
      snapshot: () => cloneActivity(current),
      get active() { return Boolean(current && current.status === 'running'); },
    };
  }

  /** HTML da linha do tempo (últimas etapas, como no launcher de referência). */
  function renderActivityHtml(activity, options) {
    if (!activity) return '';
    const opts = options || {};
    const maxSteps = Number.isFinite(opts.maxSteps) && opts.maxSteps > 0 ? opts.maxSteps : 5;
    const steps = activity.steps.slice(-maxSteps);
    const rows = steps.map((step) => {
      const progress = step.progress == null ? '' : ` <b>${step.progress}%</b>`;
      const detail = step.detail ? ` <span class="activity-detail">${escapeHtml(step.detail)}</span>` : '';
      return `<li class="activity-step is-${step.state}">`
        + `<span class="activity-icon" aria-hidden="true">${STEP_ICONS[step.state]}</span>`
        + `<span class="activity-label">${escapeHtml(step.label)}${progress}${detail}</span>`
        + `<span class="activity-state">${STEP_LABELS[step.state]}</span></li>`;
    }).join('');
    const statusLabel = activity.status === 'done' ? 'pronto'
      : activity.status === 'error' ? 'parou com erro' : 'trabalhando';
    return `<div class="activity-timeline" role="status" aria-live="polite">`
      + `<div class="activity-head"><b>${escapeHtml(activity.title)}</b><span>${statusLabel}</span></div>`
      + `<ol>${rows}</ol></div>`;
  }

  /**
   * Executa uma tarefa mostrando etapas. A função recebe `report` para
   * avançar etapas e informar progresso real quando ele existir.
   */
  async function trackActivity(timeline, spec, work) {
    if (!timeline || typeof work !== 'function') {
      throw new Error('trackActivity precisa de timeline e função de trabalho.');
    }
    timeline.start(spec);
    const report = {
      doing: (stepId, detail) => timeline.update(stepId, { state: 'doing', detail }),
      progress: (stepId, progress, detail) => timeline.update(stepId, {
        state: 'doing', progress, detail,
      }),
      done: (stepId, detail) => timeline.update(stepId, { state: 'done', detail }),
    };
    try {
      const result = await work(report);
      timeline.finish();
      return result;
    } catch (error) {
      timeline.fail(null, 'Não consegui concluir esta etapa.');
      throw error;
    }
  }

  /**
   * Trava econômica de warm-up: uma preparação por vez e, depois dela,
   * silêncio pelo cooldown. Digitar/falar pode chamar trigger() à vontade;
   * quem decide se vale aquecer é esta trava, não cada tecla.
   */
  function createWarmupGate(options) {
    const opts = options || {};
    if (typeof opts.warm !== 'function') throw new Error('createWarmupGate precisa de warm().');
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const cooldownMs = Number.isFinite(opts.cooldownMs) && opts.cooldownMs >= 0
      ? opts.cooldownMs : DEFAULT_WARMUP_COOLDOWN_MS;
    let inFlight = null;
    let lastWarmAt = null;
    let attempts = 0;
    let skipped = 0;

    async function trigger(reason) {
      if (inFlight) {
        skipped += 1;
        return { warmed: false, skipped: true, reason: 'in-flight' };
      }
      if (lastWarmAt != null && now() - lastWarmAt < cooldownMs) {
        skipped += 1;
        return { warmed: false, skipped: true, reason: 'cooldown' };
      }
      attempts += 1;
      inFlight = Promise.resolve()
        .then(() => opts.warm(reason || 'manual'))
        .then((result) => {
          lastWarmAt = now();
          return { warmed: true, skipped: false, result: result || null };
        })
        .catch((error) => {
          // Falha de warm-up não é erro do usuário: a chamada de verdade
          // ainda vai acontecer no envio e lá o erro é traduzido.
          lastWarmAt = now();
          return { warmed: false, skipped: false, error };
        })
        .finally(() => { inFlight = null; });
      return inFlight;
    }

    /** Marca conexão já quente (ex.: acabou de responder) sem nova chamada. */
    function markWarm() {
      lastWarmAt = now();
    }

    return {
      trigger,
      markWarm,
      stats: () => ({ attempts, skipped, lastWarmAt, cooldownMs, inFlight: Boolean(inFlight) }),
    };
  }

  /** Sinal imediato de "pensando": a tela reage antes da resposta chegar. */
  function thinkingSignal(label) {
    return {
      state: 'thinking',
      label: String(label || 'Pensando…'),
      face: '◔‿◔',
      bars: '▂▄▆▄▂',
      ariaLive: 'polite',
    };
  }

  function safeLogText(value) {
    // Última barreira: mesmo se quem chama passar algo sensível por engano,
    // padrões óbvios de chave/token não vão para o log exportável.
    return String(value == null ? '' : value)
      .replace(/\b(?:sk|AIza|gsk|xai)-[A-Za-z0-9_-]{8,}\b/g, '[segredo removido]')
      .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi, 'Bearer [segredo removido]')
      .slice(0, 500);
  }

  /**
   * Log local de abertura (base do launcher da Fase 7): etapas com horário,
   * onde parou em caso de falha e texto exportável para suporte.
   */
  function createBootLog(options) {
    const opts = options || {};
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const startedAt = now();
    const entries = [];
    let failedStep = null;

    function add(step, state, detail) {
      const entry = {
        at: now(),
        elapsedMs: Math.max(0, now() - startedAt),
        step: safeLogText(step || 'Etapa'),
        state: STEP_STATES.includes(state) ? state : 'doing',
        detail: safeLogText(detail || ''),
      };
      entries.push(entry);
      if (entry.state === 'error') failedStep = entry.step;
      return { ...entry };
    }

    function fail(step, error) {
      const message = error && error.message ? error.message : String(error || 'erro desconhecido');
      return add(step, 'error', message);
    }

    function snapshot() {
      return {
        startedAt,
        failedStep,
        entries: entries.map((entry) => ({ ...entry })),
      };
    }

    function exportText(meta) {
      const info = meta || {};
      const lines = [
        'Hey Jarvis — log de abertura',
        `Início: ${new Date(startedAt).toISOString()}`,
      ];
      if (info.version) lines.push(`Versão: ${safeLogText(info.version)}`);
      if (info.platform) lines.push(`Plataforma: ${safeLogText(info.platform)}`);
      lines.push('');
      for (const entry of entries) {
        const detail = entry.detail ? ` — ${entry.detail}` : '';
        lines.push(`[+${entry.elapsedMs}ms] ${STEP_LABELS[entry.state]}: ${entry.step}${detail}`);
      }
      if (failedStep) lines.push('', `Parou em: ${failedStep}`);
      return lines.join('\n');
    }

    return { add, fail, snapshot, exportText };
  }

  /** HTML das etapas de abertura, reutilizando a linha do tempo. */
  function renderBootHtml(bootLog, options) {
    const snap = bootLog && typeof bootLog.snapshot === 'function'
      ? bootLog.snapshot() : (bootLog || { entries: [] });
    const latestByStep = new Map();
    for (const entry of snap.entries || []) latestByStep.set(entry.step, entry);
    const steps = [...latestByStep.values()].map((entry, index) => ({
      id: `boot-${index + 1}`,
      label: entry.step,
      state: entry.state,
      detail: entry.detail,
    }));
    const status = snap.failedStep ? 'error'
      : steps.length && steps.every((step) => step.state === 'done') ? 'done' : 'running';
    return renderActivityHtml({
      title: (options && options.title) || 'Abrindo o Hey Jarvis',
      status,
      steps,
    }, options);
  }

  const api = {
    STEP_STATES,
    STEP_LABELS,
    STEP_ICONS,
    DEFAULT_WARMUP_COOLDOWN_MS,
    normalizeProgress,
    createActivityTimeline,
    renderActivityHtml,
    trackActivity,
    createWarmupGate,
    thinkingSignal,
    createBootLog,
    renderBootHtml,
    escapeHtml,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HeyJarvisActivity = api;
})();
