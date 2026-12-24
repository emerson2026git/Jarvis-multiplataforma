'use strict';

/**
 * Produtividade do Hey Jarvis (Fase 2) — núcleo puro, sem DOM e sem rede.
 *
 * Tarefas com prazo falado, hábitos com sequência (streak), múltiplos timers
 * nomeados (pausar/continuar/cancelar), lembretes em horário falado com
 * soneca, notas rápidas com busca, resumo do dia, confirmação antes de
 * apagar e desfazer. Tudo local, sem custo de nuvem.
 *
 * Contrato principal:
 *   applyCommand(state, parseResult, { now, pending }) ->
 *     { handled, reply, tab, pending }   // pending = ação aguardando confirmação
 *   tick(state, now) -> [{ type: 'timer'|'reminder', text, id }]
 *
 * O mesmo arquivo roda no app (Electron), é embutido no HTML único testável
 * e é testado com `node --test`. Estado é JSON serializável (sincronização
 * na nuvem é a Fase 6); no HTML único ele vive só em memória.
 */
// IIFE: no HTML único todos os núcleos dividem o escopo global.
(function () {
  'use strict';

  /* ---------------- utilidades ---------------- */

  function normalize(text) {
    return String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[.,!?;:'"()[\]{}“”«»]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  let idCounter = 0;
  function uid(prefix) {
    idCounter += 1;
    return `${prefix || 'id'}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function dayKey(date) {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function startOfDay(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function addDays(date, days) {
    const d = new Date(date);
    d.setDate(d.getDate() + days);
    return d;
  }

  const WEEKDAYS = {
    domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6,
  };
  const WEEKDAY_LABELS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const MONTHS = {
    janeiro: 0, fevereiro: 1, marco: 2, abril: 3, maio: 4, junho: 5,
    julho: 6, agosto: 7, setembro: 8, outubro: 9, novembro: 10, dezembro: 11,
  };

  function fmtTime(date) {
    const d = new Date(date);
    const h = d.getHours();
    const m = d.getMinutes();
    return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, '0')}`;
  }

  /** Rótulo falável de um instante: "hoje às 15h", "amanhã", "sexta às 9h", "dia 25". */
  function fmtWhen(at, now) {
    if (!at) return '';
    const d = new Date(at);
    const today = startOfDay(now || Date.now());
    const diffDays = Math.round((startOfDay(d) - today) / 86400000);
    const endOfDay = d.getHours() === 23 && d.getMinutes() >= 59;
    const time = endOfDay ? '' : ` às ${fmtTime(d)}`;
    if (diffDays === 0) return `hoje${time}`;
    if (diffDays === 1) return `amanhã${time}`;
    if (diffDays === -1) return `ontem${time}`;
    if (diffDays > 1 && diffDays < 7) return `${WEEKDAY_LABELS[d.getDay()]}${time}`;
    return `dia ${d.getDate()}${time}`;
  }

  function fmtDurationMs(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s} seg`;
    const m = Math.floor(s / 60);
    if (m < 60) return s % 60 ? `${m}:${String(s % 60).padStart(2, '0')}` : `${m} min`;
    const h = Math.floor(m / 60);
    return `${h}h${String(m % 60).padStart(2, '0')}`;
  }

  /* ---------------- datas e horários falados ---------------- */

  const UNIT_SECONDS = { segundo: 1, segundos: 1, minuto: 60, minutos: 60, hora: 3600, horas: 3600 };

  /**
   * Extrai um "quando" de um texto já normalizado e com números em dígitos
   * (quem chama passa por spokenNumbersToDigits do intents.js).
   * Aceita: "daqui a 2 horas", "em 30 minutos", "amanhã", "amanhã de manhã",
   * "hoje à noite", "sexta", "sexta às 15h", "segunda que vem", "dia 25",
   * "dia 3 de janeiro", "às 15h", "15h30", "3 da tarde".
   * options.defaultHour: hora usada quando só há o dia (tarefa 23:59 via 23.99,
   * lembrete 9). Retorna { at, matched, rest } ou null.
   */
  function parseWhen(text, now, options) {
    const opts = options || {};
    const base = new Date(now || Date.now());
    const c = ` ${normalize(text)} `;
    const applyDefault = (d) => {
      if (opts.defaultHour === 23.99) d.setHours(23, 59, 0, 0);
      else d.setHours(opts.defaultHour == null ? 9 : opts.defaultHour, 0, 0, 0);
      return d;
    };
    const finish = (date, matched) => {
      let rest = normalize(text);
      for (const part of String(matched).split('  ')) {
        if (part.trim()) rest = rest.replace(part.trim(), ' ');
      }
      return {
        at: date.getTime(),
        matched: String(matched).replace(/\s+/g, ' ').trim(),
        rest: rest.replace(/\s+/g, ' ').trim(),
      };
    };

    // "daqui a 2 horas" / "em 30 minutos" / "depois de 1 hora"
    let m = c.match(/\b(?:daqui a|em|depois de)\s+(\d+(?:[.,]\d+)?)\s*(segundos?|minutos?|horas?)\b/);
    if (m) {
      const seconds = parseFloat(m[1].replace(',', '.')) * UNIT_SECONDS[m[2]];
      return finish(new Date(base.getTime() + seconds * 1000), m[0]);
    }

    // hora explícita (usada junto do dia, ou sozinha)
    const timeMatch = c.match(/\b(?:as|a)\s+(\d{1,2})(?:h(\d{2})?|:(\d{2}))?\s*(?:horas?)?\b/)
      || c.match(/\b(\d{1,2})h(\d{2})?\b/)
      || c.match(/\b(\d{1,2})\s+da\s+(manha|tarde|noite)\b/);
    let hour = null;
    let minute = 0;
    if (timeMatch) {
      hour = Number(timeMatch[1]);
      const period = (timeMatch[0].match(/manha|tarde|noite/) || [])[0];
      minute = period ? 0 : Number(timeMatch[2] || timeMatch[3] || 0);
      if ((period === 'tarde' || period === 'noite') && hour < 12) hour += 12;
      if (hour > 23 || minute > 59) { hour = null; minute = 0; }
    }
    const periodMatch = c.match(/\bde\s+(manha|tarde|noite)\b|\ba\s+(tarde|noite)\b/);
    const periodHour = periodMatch
      ? ((periodMatch[1] || periodMatch[2]) === 'manha' ? 9 : (periodMatch[1] || periodMatch[2]) === 'tarde' ? 15 : 19)
      : null;
    const setTime = (d) => {
      if (hour != null) d.setHours(hour, minute, 0, 0);
      else if (periodHour != null) d.setHours(periodHour, 0, 0, 0);
      else applyDefault(d);
      return d;
    };
    const matchedParts = (...parts) => parts.filter(Boolean).join('  ');

    // hoje / amanhã / depois de amanhã
    m = c.match(/\b(depois de amanha|amanha|hoje)\b/);
    if (m) {
      const days = m[1] === 'hoje' ? 0 : m[1] === 'amanha' ? 1 : 2;
      const d = setTime(addDays(startOfDay(base), days));
      return finish(d, matchedParts(m[0], periodMatch && periodMatch[0], timeMatch && timeMatch[0]));
    }

    // dia da semana ("sexta", "segunda que vem", "na sexta")
    m = c.match(/\b(na|no|para|pra|ate)?\s*(domingo|segunda|terca|quarta|quinta|sexta|sabado)(\s*-?\s*feira)?(\s+que vem)?\b/);
    if (m && (m[1] || m[3] || m[4] || timeMatch || periodMatch ||
        new RegExp('\\b' + m[2] + '\\s*$').test(normalize(text)))) {
      let diff = (WEEKDAYS[m[2]] - base.getDay() + 7) % 7;
      if (m[4] && diff === 0) diff = 7;
      let d = setTime(addDays(startOfDay(base), diff));
      // Mesmo dia da semana com horário já passado (ou "que vem"): próxima semana.
      if (diff === 0 && hour != null && d.getTime() <= base.getTime()) d = addDays(d, 7);
      return finish(d, matchedParts(m[0], periodMatch && periodMatch[0], timeMatch && timeMatch[0]));
    }

    // dia N [de mês]
    m = c.match(/\bdia\s+(\d{1,2})(?:\s+de\s+(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro))?\b/);
    if (m) {
      const day = Number(m[1]);
      let d = new Date(base.getFullYear(), m[2] ? MONTHS[m[2]] : base.getMonth(), day);
      d = setTime(d);
      if (d.getTime() <= base.getTime() && !m[2]) d = setTime(new Date(base.getFullYear(), base.getMonth() + 1, day));
      else if (d.getTime() <= base.getTime() && m[2]) d = setTime(new Date(base.getFullYear() + 1, MONTHS[m[2]], day));
      return finish(d, matchedParts(m[0], periodMatch && periodMatch[0], timeMatch && timeMatch[0]));
    }

    // só horário ("às 15h", "3 da tarde"): hoje, ou amanhã se já passou
    if (hour != null && timeMatch) {
      let d = startOfDay(base);
      d.setHours(hour, minute, 0, 0);
      if (d.getTime() <= base.getTime()) d = addDays(d, 1);
      return finish(d, timeMatch[0]);
    }
    return null;
  }

  /* ---------------- estado: migração e formato ---------------- */

  function defaultHabits(now) {
    return [
      { id: 'water', name: 'Água', icon: '💧', goal: 8, unit: 'copos', history: {} },
      { id: 'reading', name: 'Ler', icon: '📖', goal: 1, unit: '', history: {} },
      { id: 'exercise', name: 'Exercício', icon: '🏃', goal: 1, unit: '', history: {} },
    ];
  }

  /**
   * Garante o formato da Fase 2 sem perder dados das fases anteriores:
   * hábitos-contador {water:3,...} viram lista com histórico de hoje;
   * tarefas ganham dueAt; notas/undo nascem vazios.
   */
  function ensureState(state, now) {
    const s = state || {};
    const at = now || Date.now();
    if (!Array.isArray(s.tasks)) s.tasks = [];
    s.tasks = s.tasks.map((t) => ({
      id: t.id || uid('task'), text: String(t.text || ''), done: Boolean(t.done),
      createdAt: t.createdAt || at, dueAt: t.dueAt || null,
      priority: t.priority || 'Média', time: t.time || '',
      doneAt: t.doneAt || null,
    }));
    if (!Array.isArray(s.habits)) {
      const old = s.habits || {};
      s.habits = defaultHabits(at);
      const today = dayKey(at);
      const seed = { water: old.water, reading: old.reading, exercise: old.exercise };
      const goals = { water: old.waterGoal, reading: old.readingGoal, exercise: old.exerciseGoal };
      for (const h of s.habits) {
        if (seed[h.id]) h.history[today] = seed[h.id];
        if (goals[h.id]) h.goal = goals[h.id];
      }
    }
    s.habits = s.habits.map((h) => ({
      id: h.id || uid('habit'), name: String(h.name || 'Hábito'), icon: h.icon || '⭐',
      goal: h.goal || 1, unit: h.unit || '', history: h.history || {},
    }));
    if (!Array.isArray(s.timers)) s.timers = [];
    s.timers = s.timers.map((t) => ({
      id: t.id || uid('timer'), name: String(t.name || 'Timer'),
      durationSeconds: t.durationSeconds || 0, endsAt: t.endsAt || null,
      remainingMs: t.remainingMs == null ? null : t.remainingMs,
      paused: Boolean(t.paused), fired: Boolean(t.fired),
    }));
    if (!Array.isArray(s.reminders)) s.reminders = [];
    s.reminders = s.reminders.map((r) => ({
      id: r.id || uid('reminder'), text: String(r.text || ''),
      at: r.at || null, done: Boolean(r.done || r.fired),
    }));
    if (!Array.isArray(s.notes)) s.notes = [];
    if (!Array.isArray(s.undoStack)) s.undoStack = [];
    return s;
  }

  /* ---------------- busca aproximada por nome ---------------- */

  function findByQuery(items, query, nameOf) {
    const q = normalize(query);
    if (!q) return null;
    const scored = items.map((item) => {
      const name = normalize(nameOf(item));
      let score = 0;
      if (name === q) score = 100;
      else if (name.includes(q)) score = 80;
      else if (q.includes(name) && name) score = 70;
      else {
        const words = q.split(' ').filter((w) => w.length > 2);
        const hits = words.filter((w) => name.includes(w)).length;
        score = words.length ? (hits / words.length) * 60 : 0;
      }
      return { item, score };
    }).filter((x) => x.score >= 40).sort((a, b) => b.score - a.score);
    return scored.length ? scored[0].item : null;
  }

  /* ---------------- desfazer ---------------- */

  function pushUndo(state, entry) {
    state.undoStack.push(entry);
    if (state.undoStack.length > 20) state.undoStack.shift();
  }

  function applyUndo(state, now) {
    const entry = state.undoStack.pop();
    if (!entry) return { ok: false, reply: 'Nada para desfazer.' };
    if (entry.kind === 'task.delete') {
      state.tasks.splice(Math.min(entry.index, state.tasks.length), 0, entry.task);
      return { ok: true, reply: `Desfeito: tarefa "${entry.task.text}" de volta.` };
    }
    if (entry.kind === 'task.complete') {
      const t = state.tasks.find((x) => x.id === entry.id);
      if (t) { t.done = entry.done; t.doneAt = entry.doneAt; }
      return { ok: true, reply: `Desfeito: "${entry.text}" voltou a ficar pendente.` };
    }
    if (entry.kind === 'task.postpone') {
      const t = state.tasks.find((x) => x.id === entry.id);
      if (t) t.dueAt = entry.dueAt;
      return { ok: true, reply: `Desfeito: prazo de "${entry.text}" restaurado.` };
    }
    if (entry.kind === 'habit.mark') {
      const h = state.habits.find((x) => x.id === entry.id);
      if (h) {
        if (entry.before) h.history[entry.day] = entry.before;
        else delete h.history[entry.day];
      }
      return { ok: true, reply: `Desfeito: marca de "${entry.name}" removida.` };
    }
    if (entry.kind === 'timer.cancel') {
      state.timers.push(entry.timer);
      return { ok: true, reply: `Desfeito: timer "${entry.timer.name}" de volta.` };
    }
    if (entry.kind === 'note.delete') {
      state.notes.splice(Math.min(entry.index, state.notes.length), 0, entry.note);
      return { ok: true, reply: 'Desfeito: nota de volta.' };
    }
    return { ok: false, reply: 'Nada para desfazer.' };
  }

  /* ---------------- hábitos ---------------- */

  function habitToday(habit, now) {
    return habit.history[dayKey(now || Date.now())] || 0;
  }

  /** Sequência: dias seguidos batendo a meta, terminando hoje (ou ontem). */
  function habitStreak(habit, now) {
    const base = startOfDay(now || Date.now());
    const met = (d) => (habit.history[dayKey(d)] || 0) >= (habit.goal || 1);
    let cursor = met(base) ? base : addDays(base, -1);
    if (!met(cursor)) return 0;
    let streak = 0;
    while (met(cursor)) {
      streak += 1;
      cursor = addDays(cursor, -1);
    }
    return streak;
  }

  const HABIT_ALIASES = {
    water: 'water', agua: 'water',
    leitura: 'reading', ler: 'reading', livro: 'reading',
    exercicio: 'exercise', treino: 'exercise', academia: 'exercise',
    corrida: 'exercise', correr: 'exercise',
  };

  function markHabit(state, query, now, delta) {
    const aliasId = HABIT_ALIASES[normalize(query)];
    const habit = (aliasId && state.habits.find((h) => h.id === aliasId))
      || findByQuery(state.habits, query, (h) => h.name);
    if (!habit) return null;
    const day = dayKey(now);
    const before = habit.history[day] || 0;
    habit.history[day] = Math.max(0, before + (delta == null ? 1 : delta));
    pushUndo(state, { kind: 'habit.mark', id: habit.id, name: habit.name, day, before });
    return habit;
  }

  /* ---------------- timers e lembretes ao vivo ---------------- */

  function timerRemainingMs(timer, now) {
    if (timer.paused) return timer.remainingMs || 0;
    return Math.max(0, (timer.endsAt || 0) - now);
  }

  function tick(state, now) {
    ensureState(state, now);
    const alerts = [];
    for (const t of state.timers) {
      if (!t.paused && !t.fired && t.endsAt && t.endsAt <= now) {
        t.fired = true;
        alerts.push({ type: 'timer', id: t.id, text: `⏰ Timer terminou: ${t.name}.` });
      }
    }
    for (const r of state.reminders) {
      if (!r.done && r.at && r.at <= now) {
        r.done = true;
        state.lastFiredReminderId = r.id;
        alerts.push({
          type: 'reminder', id: r.id,
          text: `🔔 Lembrete: ${r.text}. Diz "soneca" se quiser adiar 5 minutos.`,
        });
      }
    }
    state.timers = state.timers.filter((t) => !t.fired || (t.endsAt && t.endsAt > now - 60000));
    return alerts;
  }

  /* ---------------- resumo do dia ---------------- */

  function daySummary(state, now) {
    ensureState(state, now);
    const todayEnd = addDays(startOfDay(now), 1).getTime();
    const pending = state.tasks.filter((t) => !t.done);
    const overdue = pending.filter((t) => t.dueAt && t.dueAt < now);
    const dueToday = pending.filter((t) => t.dueAt && t.dueAt >= now && t.dueAt < todayEnd);
    const noDue = pending.filter((t) => !t.dueAt);
    const habitsDone = state.habits.filter((h) => habitToday(h, now) >= h.goal);
    const water = state.habits.find((h) => h.id === 'water');
    const activeTimers = state.timers.filter((t) => !t.fired && (t.paused || (t.endsAt && t.endsAt > now)));
    const nextReminders = state.reminders
      .filter((r) => !r.done && r.at && r.at >= now)
      .sort((a, b) => a.at - b.at);

    const lines = [];
    if (!pending.length) lines.push('Nenhuma tarefa pendente. 🎉');
    else {
      lines.push(`${pending.length} tarefa(s) pendente(s)` +
        (overdue.length ? `, ${overdue.length} atrasada(s): ${overdue.map((t) => t.text).join('; ')}` : '') +
        (dueToday.length ? `. Para hoje: ${dueToday.map((t) => t.text).join('; ')}` : '') +
        (noDue.length && !dueToday.length ? `: ${noDue.slice(0, 3).map((t) => t.text).join('; ')}` : '') + '.');
    }
    lines.push(`Hábitos: ${habitsDone.length} de ${state.habits.length} na meta hoje` +
      (water ? ` · 💧 água ${habitToday(water, now)}/${water.goal}` : '') + '.');
    const streaks = state.habits
      .map((h) => ({ h, s: habitStreak(h, now) }))
      .filter((x) => x.s >= 2)
      .map((x) => `${x.h.name} ${x.s} dias 🔥`);
    if (streaks.length) lines.push(`Sequências: ${streaks.join(' · ')}.`);
    if (activeTimers.length) {
      lines.push(`Timers ativos: ${activeTimers.map((t) =>
        `${t.name} (${t.paused ? 'pausado, ' : ''}${fmtDurationMs(timerRemainingMs(t, now))})`).join('; ')}.`);
    }
    if (nextReminders.length) {
      lines.push(`Próximo lembrete: ${nextReminders[0].text}, ${fmtWhen(nextReminders[0].at, now)}.`);
    }
    return lines.join('\n');
  }

  /* ---------------- execução de comandos ---------------- */

  const HANDLED = new Set([
    'task.create', 'task.list', 'task.complete', 'task.postpone', 'task.delete',
    'habit.create', 'habit.mark', 'habit.water', 'habit.list',
    'timer.create', 'timer.pause', 'timer.resume', 'timer.cancel', 'timer.list',
    'reminder.create', 'reminder.snooze', 'reminder.list',
    'note.create', 'note.search', 'note.list', 'note.delete',
    'day.summary', 'undo', 'confirm', 'cancel',
  ]);

  function applyCommand(state, result, options) {
    const opts = options || {};
    const now = opts.now || Date.now();
    ensureState(state, now);
    const p = (result && result.params) || {};
    const out = (reply, tab, pending) => ({ handled: true, reply, tab: tab || null, pending: pending || null });

    // Confirmação pendente (ex.: apagar tarefa) tem prioridade.
    if (opts.pending) {
      if (result.intent === 'confirm') {
        const pending = opts.pending;
        if (pending.kind === 'task.delete') {
          const index = state.tasks.findIndex((t) => t.id === pending.id);
          if (index < 0) return out('Essa tarefa já não existe mais.', 'Tarefas');
          const [removed] = state.tasks.splice(index, 1);
          pushUndo(state, { kind: 'task.delete', task: removed, index });
          return out(`Apaguei "${removed.text}". Diz "desfaz" se foi engano.`, 'Tarefas');
        }
        if (pending.kind === 'note.delete') {
          const index = state.notes.findIndex((n) => n.id === pending.id);
          if (index < 0) return out('Essa nota já não existe mais.', 'Notas');
          const [removed] = state.notes.splice(index, 1);
          pushUndo(state, { kind: 'note.delete', note: removed, index });
          return out('Nota apagada. Diz "desfaz" se foi engano.', 'Notas');
        }
      }
      if (result.intent === 'cancel') return out('Beleza, não apaguei nada.');
      // Qualquer outro comando cancela a confirmação e segue o fluxo normal.
    } else if (result.intent === 'confirm' || result.intent === 'cancel') {
      return { handled: false, reply: null, tab: null, pending: null };
    }

    switch (result.intent) {
      case 'undo': {
        const r = applyUndo(state, now);
        return out(r.reply);
      }
      case 'day.summary':
        return out(daySummary(state, now), 'Início');

      /* ---- tarefas ---- */
      case 'task.create': {
        if (!p.text) return out(result.reply, 'Tarefas');
        const task = {
          id: uid('task'), text: p.text, done: false, createdAt: now,
          dueAt: p.dueAt || null, priority: p.priority || 'Média', time: '', doneAt: null,
        };
        state.tasks.unshift(task);
        return out(
          `Anotado: ${task.text}${task.dueAt ? ` — prazo ${fmtWhen(task.dueAt, now)}` : ''}.`,
          'Tarefas');
      }
      case 'task.list': {
        const pending = state.tasks.filter((t) => !t.done)
          .sort((a, b) => (a.dueAt || Infinity) - (b.dueAt || Infinity));
        const list = p.onlyOverdue ? pending.filter((t) => t.dueAt && t.dueAt < now) : pending;
        if (!list.length) {
          return out(p.onlyOverdue ? 'Nenhuma tarefa atrasada. 🎉' : 'Nenhuma tarefa pendente. 🎉', 'Tarefas');
        }
        const lines = list.map((t) =>
          `• ${t.text}${t.dueAt ? ` (${t.dueAt < now ? 'atrasada, era ' : ''}${fmtWhen(t.dueAt, now)})` : ''}`);
        return out(`${p.onlyOverdue ? 'Atrasadas' : 'Pendentes'} (${list.length}):\n${lines.join('\n')}`, 'Tarefas');
      }
      case 'task.complete': {
        const task = findByQuery(state.tasks.filter((t) => !t.done), p.query, (t) => t.text)
          || findByQuery(state.tasks, p.query, (t) => t.text);
        if (!task) return out(`Não achei a tarefa "${p.query || ''}". Diz "quais são minhas tarefas" para ver a lista.`, 'Tarefas');
        pushUndo(state, { kind: 'task.complete', id: task.id, text: task.text, done: task.done, doneAt: task.doneAt });
        task.done = true;
        task.doneAt = now;
        return out(`Feito: "${task.text}" concluída. ✔`, 'Tarefas');
      }
      case 'task.postpone': {
        const task = findByQuery(state.tasks.filter((t) => !t.done), p.query, (t) => t.text);
        if (!task) return out(`Não achei a tarefa "${p.query || ''}" para adiar.`, 'Tarefas');
        const at = p.dueAt || addDays(startOfDay(now), 1).setHours(23, 59, 0, 0);
        pushUndo(state, { kind: 'task.postpone', id: task.id, text: task.text, dueAt: task.dueAt });
        task.dueAt = at;
        return out(`Adiei "${task.text}" para ${fmtWhen(at, now)}.`, 'Tarefas');
      }
      case 'task.delete': {
        const task = findByQuery(state.tasks, p.query, (t) => t.text);
        if (!task) return out(`Não achei a tarefa "${p.query || ''}" para apagar.`, 'Tarefas');
        return out(`Apagar a tarefa "${task.text}"? Diz "confirma" para apagar ou "cancela".`,
          'Tarefas', { kind: 'task.delete', id: task.id });
      }

      /* ---- hábitos ---- */
      case 'habit.water': {
        const habit = markHabit(state, 'water', now, 1);
        const count = habitToday(habit, now);
        return out(`Copo de água marcado. 💧 ${count} de ${habit.goal}` +
          (count >= habit.goal ? ' — meta do dia batida! 🎉' : '.'), 'Hábitos');
      }
      case 'habit.create': {
        if (!p.name) return out('Qual hábito você quer criar? Ex.: "cria um hábito de meditar".', 'Hábitos');
        if (findByQuery(state.habits, p.name, (h) => h.name)) {
          return out(`Você já tem o hábito "${p.name}".`, 'Hábitos');
        }
        const habit = { id: uid('habit'), name: p.name, icon: '⭐', goal: p.goal || 1, unit: '', history: {} };
        state.habits.push(habit);
        return out(`Hábito criado: ${habit.name} (meta ${habit.goal}x por dia). Diz "marca ${habit.name} feito" quando cumprir.`, 'Hábitos');
      }
      case 'habit.mark': {
        const habit = markHabit(state, p.query, now, 1);
        if (!habit) return out(`Não achei o hábito "${p.query || ''}". Diz "como estão meus hábitos" para ver os seus.`, 'Hábitos');
        const count = habitToday(habit, now);
        const streak = habitStreak(habit, now);
        return out(`${habit.icon} ${habit.name}: ${count}/${habit.goal} hoje` +
          (count >= habit.goal ? ' — meta batida! 🎉' : '.') +
          (streak >= 2 ? ` Sequência de ${streak} dias 🔥` : ''), 'Hábitos');
      }
      case 'habit.list': {
        const lines = state.habits.map((h) => {
          const streak = habitStreak(h, now);
          return `${h.icon} ${h.name}: ${habitToday(h, now)}/${h.goal} hoje` +
            (streak ? ` · sequência ${streak} dia(s) 🔥` : '');
        });
        return out(`Seus hábitos:\n${lines.join('\n')}`, 'Hábitos');
      }

      /* ---- timers ---- */
      case 'timer.create': {
        if (!p.durationSeconds) return out(result.reply, 'Timers');
        const timer = {
          id: uid('timer'), name: p.name || 'Timer',
          durationSeconds: p.durationSeconds,
          endsAt: now + p.durationSeconds * 1000,
          remainingMs: null, paused: false, fired: false,
        };
        state.timers.push(timer);
        const active = state.timers.filter((t) => !t.fired).length;
        return out(result.reply + (active > 1 ? ` (${active} timers ativos)` : ''), 'Timers');
      }
      case 'timer.pause':
      case 'timer.resume':
      case 'timer.cancel': {
        const active = state.timers.filter((t) => !t.fired);
        const timer = p.query
          ? findByQuery(active, p.query, (t) => t.name)
          : (active.length === 1 ? active[0] : null);
        if (!timer) {
          return out(active.length
            ? `Qual timer? Ativos: ${active.map((t) => t.name).join(', ')}.`
            : 'Nenhum timer ativo agora.', 'Timers');
        }
        if (result.intent === 'timer.pause') {
          if (timer.paused) return out(`O timer "${timer.name}" já está pausado.`, 'Timers');
          timer.remainingMs = timerRemainingMs(timer, now);
          timer.paused = true;
          timer.endsAt = null;
          return out(`Timer "${timer.name}" pausado com ${fmtDurationMs(timer.remainingMs)} restantes.`, 'Timers');
        }
        if (result.intent === 'timer.resume') {
          if (!timer.paused) return out(`O timer "${timer.name}" já está rodando.`, 'Timers');
          timer.endsAt = now + (timer.remainingMs || 0);
          timer.remainingMs = null;
          timer.paused = false;
          return out(`Timer "${timer.name}" continuando: faltam ${fmtDurationMs(timer.endsAt - now)}.`, 'Timers');
        }
        state.timers = state.timers.filter((t) => t.id !== timer.id);
        pushUndo(state, { kind: 'timer.cancel', timer });
        return out(`Timer "${timer.name}" cancelado. Diz "desfaz" se foi engano.`, 'Timers');
      }
      case 'timer.list': {
        const active = state.timers.filter((t) => !t.fired);
        if (!active.length) return out('Nenhum timer ativo. Peça: "timer de dez minutos para a pizza".', 'Timers');
        return out('Timers ativos:\n' + active.map((t) =>
          `⏱ ${t.name}: ${t.paused ? 'pausado, ' : ''}faltam ${fmtDurationMs(timerRemainingMs(t, now))}`).join('\n'), 'Timers');
      }

      /* ---- lembretes ---- */
      case 'reminder.create': {
        if (!p.text) return out(result.reply, 'Timers');
        const at = p.at || (p.delaySeconds ? now + p.delaySeconds * 1000 : null);
        state.reminders.push({ id: uid('reminder'), text: p.text, at, done: false });
        return out(at
          ? `Combinado, te lembro de ${p.text} ${fmtWhen(at, now)}.`
          : `Anotei o lembrete: ${p.text}.`, 'Timers');
      }
      case 'reminder.snooze': {
        const minutes = p.minutes || 5;
        let reminder = state.reminders.find((r) => r.id === state.lastFiredReminderId)
          || [...state.reminders].reverse().find((r) => r.done && r.at);
        if (!reminder) {
          // Sem lembrete disparado: soneca vira lembrete novo genérico.
          reminder = { id: uid('reminder'), text: p.text || 'soneca', at: null, done: false };
          state.reminders.push(reminder);
        }
        reminder.done = false;
        reminder.at = now + minutes * 60000;
        return out(`Soneca de ${minutes} minutos: te lembro de ${reminder.text} às ${fmtTime(reminder.at)}.`, 'Timers');
      }
      case 'reminder.list': {
        const upcoming = state.reminders.filter((r) => !r.done)
          .sort((a, b) => (a.at || Infinity) - (b.at || Infinity));
        if (!upcoming.length) return out('Nenhum lembrete pendente.', 'Timers');
        return out('Lembretes:\n' + upcoming.map((r) =>
          `🔔 ${r.text}${r.at ? ` — ${fmtWhen(r.at, now)}` : ''}`).join('\n'), 'Timers');
      }

      /* ---- notas ---- */
      case 'note.create': {
        if (!p.text) return out('Qual é a nota? Ex.: "nota rápida: a senha do Wi-Fi do cliente é..."', 'Notas');
        state.notes.unshift({ id: uid('note'), text: p.text, createdAt: now });
        return out(`Nota guardada: ${p.text}.`, 'Notas');
      }
      case 'note.search': {
        const q = normalize(p.query);
        const found = state.notes.filter((n) => normalize(n.text).includes(q));
        if (!found.length) return out(`Não achei nenhuma nota sobre "${p.query || ''}".`, 'Notas');
        return out(`Achei ${found.length} nota(s):\n` + found.slice(0, 5).map((n) => `📝 ${n.text}`).join('\n'), 'Notas');
      }
      case 'note.list': {
        if (!state.notes.length) return out('Nenhuma nota ainda. Diz "nota rápida: ..." para guardar uma.', 'Notas');
        return out('Suas notas:\n' + state.notes.slice(0, 8).map((n) => `📝 ${n.text}`).join('\n'), 'Notas');
      }
      case 'note.delete': {
        const note = findByQuery(state.notes, p.query, (n) => n.text);
        if (!note) return out(`Não achei nota sobre "${p.query || ''}" para apagar.`, 'Notas');
        return out(`Apagar a nota "${note.text}"? Diz "confirma" para apagar ou "cancela".`,
          'Notas', { kind: 'note.delete', id: note.id });
      }

      default:
        return { handled: false, reply: null, tab: null, pending: null };
    }
  }

  const api = {
    parseWhen, fmtWhen, fmtTime, fmtDurationMs, dayKey,
    ensureState, defaultHabits, findByQuery,
    habitToday, habitStreak, markHabit,
    timerRemainingMs, tick, daySummary,
    applyCommand, applyUndo, HANDLED_INTENTS: HANDLED,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HeyJarvisProductivity = api;
})();
