'use strict';

// IIFE: no HTML único todos os núcleos dividem o escopo global.
(function () {
  'use strict';

/**
 * Motor de intenções do Hey Jarvis (regras em pt-BR, sem IA).
 *
 * Contrato: parseCommand(texto) -> {
 *   intent: string,          // ex.: 'timer.create'
 *   params: object,          // dados extraídos
 *   reply: string|null,      // resposta pronta para falar/mostrar (quando houver)
 *   needsCloudAi: boolean    // true quando nenhuma regra casou (Fase 3 pluga a IA aqui)
 * }
 *
 * Este módulo é puro (sem Electron, sem DOM, sem rede) para ser testável com
 * `node --test` e reutilizável no Windows, iOS e Android. O mesmo arquivo é
 * embutido no HTML único testável, para os dois nunca divergirem.
 *
 * Transcrições de voz em pt-BR chegam "sujas": pontuação no fim ("Ajuda."),
 * maiúsculas, chamado embutido ("ei jarvis, ..."), números por extenso
 * ("dez minutos", "quinze por cento de duzentos e trinta") e variações
 * naturais ("coloca um timer", "anota aí", "cria um lembrete"). A
 * normalização abaixo trata tudo isso antes das regras casarem.
 */

const Productivity = (typeof module !== 'undefined' && module.exports)
  ? require('./productivity')
  : (typeof window !== 'undefined' ? window.HeyJarvisProductivity : null);

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    // Protege decimal digitado/falado ("1,5" / "1.5") antes de tirar pontuação.
    .replace(/(\d)[.,](\d)/g, '$1#$2')
    .replace(/[.,!?;:'"()[\]{}“”«»]/g, ' ')
    .replace(/#/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
}

const WAKE_PHRASE = /\b(hey|ei|ok|ola)\s+(jarvis|jarves|jarvi|jarbis)\b[,:!]?\s*/gi;

/** Remove o chamado do início, do meio ou do fim do comando. */
function stripWakeWord(text) {
  return String(text || '')
    .replace(WAKE_PHRASE, ' ')
    .replace(/^\s*(jarvis|jarves|jarvi|jarbis)\b[,:!]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------ */
/* Números por extenso em português                                    */
/* ------------------------------------------------------------------ */

const NUMBER_WORDS = {
  zero: 0, um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5,
  seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12,
  treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16,
  dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20, trinta: 30,
  quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80,
  noventa: 90, cem: 100, cento: 100, duzentos: 200, duzentas: 200,
  trezentos: 300, trezentas: 300, quatrocentos: 400, quatrocentas: 400,
  quinhentos: 500, quinhentas: 500, seiscentos: 600, seiscentas: 600,
  setecentos: 700, setecentas: 700, oitocentos: 800, oitocentas: 800,
  novecentos: 900, novecentas: 900, mil: 1000,
};

/**
 * Converte sequências de números por extenso em dígitos:
 * "duzentos e trinta" -> "230", "vinte e cinco minutos" -> "25 minutos",
 * "meia hora" -> "0,5 hora". Palavras que não são número ficam intactas.
 */
function spokenNumbersToDigits(text) {
  const tokens = String(text || '').replace(/\bpor cento\b/g, 'porcento').split(' ');
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === 'meia' || tok === 'meio') {
      out.push('0,5');
      i += 1;
      continue;
    }
    if (!(tok in NUMBER_WORDS)) {
      out.push(tok);
      i += 1;
      continue;
    }
    // Consome a sequência: número ("e" número)*, somando as partes,
    // com "mil" multiplicando o que veio antes ("dois mil e trezentos").
    let total = 0;
    let current = 0;
    let j = i;
    while (j < tokens.length) {
      const t = tokens[j];
      if (t === 'e' && j + 1 < tokens.length && tokens[j + 1] in NUMBER_WORDS) {
        j += 1;
        continue;
      }
      if (!(t in NUMBER_WORDS)) break;
      const value = NUMBER_WORDS[t];
      if (value === 1000) {
        current = (current || 1) * 1000;
        total += current;
        current = 0;
      } else {
        current += value;
      }
      j += 1;
    }
    out.push(String(total + current));
    i = j;
  }
  return out.join(' ');
}

const UNIT_SECONDS = {
  segundo: 1, segundos: 1, seg: 1,
  minuto: 60, minutos: 60, min: 60,
  hora: 3600, horas: 3600, h: 3600,
};

const DURATION_RE = /(\d+(?:[.,]\d+)?)\s*(segundos?|minutos?|horas?|seg|min|h)\b/;

function parseDurationSeconds(amount, unit) {
  const mult = UNIT_SECONDS[normalize(unit)] || 60;
  return Math.round(parseFloat(String(amount).replace(',', '.')) * mult);
}

/** Avaliador aritmético seguro (só números e + - * / parênteses). */
function safeCalc(expr) {
  const clean = expr.replace(/x/g, '*').replace(/,/g, '.');
  if (!/^[\d\s+\-*/().]+$/.test(clean)) return null;
  try {
    // Tokeniza e avalia com shunting-yard simples via Function após validação
    // estrita de caracteres (sem letras, sem acesso a objetos).
    const value = Function(`"use strict"; return (${clean});`)();
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function fmtNumber(n) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100).replace('.', ',');
}

const HELP_REPLY = [
  'Posso fazer isto aqui — é só falar:',
  '• "timer de dez minutos para a pizza", "pausa o timer da pizza"',
  '• "me lembra às quinze horas de ligar pro cliente", "soneca"',
  '• "anota aí comprar café amanhã", "quais são minhas tarefas", "conclui comprar café"',
  '• "cria um hábito de meditar", "marca leitura feita", "como estão meus hábitos"',
  '• "nota rápida: ideia de vídeo novo", "busca nas notas por vídeo"',
  '• "como está meu dia?", "desfaz"',
  '• "quanto é quinze por cento de duzentos e trinta" ou "quanto é doze mais oito"',
  '• "muda o tema para matrix" (ou hud ciano, ou padrão)',
  '• "toca sertanejo", "toca Henrique e Juliano", "pausa a música", "próxima"',
  '• "como está o clima?", "vai chover amanhã em São Paulo?"',
  '• "quais as notícias de hoje?", "quanto está o dólar?" (ou euro, bitcoin)',
  '• "como está o computador?", "modo imersivo", "bebi um copo de água"',
  '• "monitoramento do computador", "qual a temperatura do computador?", "há quanto tempo o computador está ligado?"',
  '• "quanto de memória está usando?", "como estão os discos?" (temperatura, tempo ligado, RAM e cada disco)',
  '• "abre tarefas" (ou hábitos, timers, música, ajustes)',
  '• "manda no WhatsApp para o João dizendo que chego às quinze" (pede confirmação)',
  '• "dispara o fluxo briefing" (n8n/Make/Zapier, pede confirmação)',
  '• "o que tenho na agenda?", "marca reunião amanhã às quinze na agenda", "procura no Drive por contrato"',
  '• "quais integrações estão conectadas?"',
  '• "toca sertanejo no youtube music" (ou youtube, myspoti — fonte preferida nos Ajustes)',
  '• "procura no youtube por show ao vivo", "meus canais inscritos"',
  '• "manda no whatsapp business para o cliente dizendo..." (pede confirmação)',
  '• "meus e-mails não lidos", "manda um e-mail para... dizendo..." (pede confirmação)',
  '• "procura nos docs por contrato", "procura nas planilhas por vendas", "fotos recentes"',
  '• "qual o telefone do João nos contatos", "quanto tempo até o aeroporto", "traduz bom dia para inglês"',
  '• "modo tv", "modo carro", "modo celular", "modo pc" (ou automático nos Ajustes)',
  '• "abre a Netflix na TV", "abre o YouTube na TV", "meus aplicativos da TV" (tela clean, sem propaganda)',
  '• "coloca a Netflix nos favoritos da TV", "tira a Netflix dos favoritos da TV"',
  '• "coloca na Globo", "canal cinco", "sobe o canal", "desce o canal", "último canal" (canais da TV)',
  '• "canais abertos", "Samsung TV Plus", "abre a Disney na TV", "abre o Prime Video na TV", "abre o Amazon Music na TV"',
  '• botão de voz do controle: com o Jarvis aberto na TV, aperta e fala (push-to-talk); fechado, chama o assistente da TV',
  '• "varredura do carro" (erros + telemetria via OBD2/CAN, ou checklist sem adaptador), "qual a velocidade", "quantos rpm"',
  '• "temperatura do motor", "temperatura do câmbio", "pressão do óleo", "nível do óleo", "quanto tem de combustível", "há quanto tempo o carro está ligado"',
  '• "painel clássico", "painel mapa", "painel esportivo", "painel telemetria", "meu painel" (layouts do modo carro)',
  '• "personalizar painel" (onde cada mostrador fica, tamanho, cor e cartões), "restaurar painel padrão"',
  '• "sincroniza agora", "status da sincronização" (PC, celular, TV e carro na mesma nuvem)',
  '• qualquer pergunta livre — com o cérebro na nuvem ligado (Ajustes → Inteligência), eu respondo',
].join('\n');

const UNKNOWN_REPLY =
  'Ainda não sei fazer isso. Diz "ajuda" para ver os comandos que eu entendo, ' +
  'tipo "timer de dez minutos" ou "anota aí comprar café".';


const KNOWN_HABITS = /\b(leitura|ler|exercicio|academia|meditacao|meditar|corrida|correr|treino|treinar|estudo|estudar|ingles)\b/;

/** Tira as palavras de prazo do texto original (preserva acentos do resto). */
function stripWhenWords(original) {
  return String(original || '')
    .replace(/(?<![\wà-ÿ])(depois de amanhã|amanhã|hoje)(?![\wà-ÿ])/gi, ' ')
    .replace(/\b(na|no|para|pra|até)?\s*(domingo|segunda|terça|quarta|quinta|sexta|sábado)(\s*-?\s*feira)?(\s+que vem)?\b/gi, ' ')
    .replace(/\bdia\s+\d{1,2}(\s+de\s+\w+)?\b/gi, ' ')
    .replace(/\b(daqui a|em|depois de)\s+[\w,]+\s+(segundos?|minutos?|horas?)\b/gi, ' ')
    .replace(/(?<![\wà-ÿ])(às|as|a)\s+\d{1,2}(h\d{0,2}|:\d{2})?\s*(horas?)?(?![\wà-ÿ])/gi, ' ')
    .replace(/\b\d{1,2}h\d{0,2}\b/gi, ' ')
    .replace(/(?<![\wà-ÿ])(de|da|à)\s+(manhã|tarde|noite)(?![\wà-ÿ])/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanQuery(text, verbs) {
  return text.trim()
    .replace(verbs, '')
    .trim()
    .replace(/^(a|o|as|os|um|uma|da|do|de|das|dos)\s+/, '')
    .replace(/^(a|o|as|os|um|uma|da|do|de|das|dos)\s+/, '')
    .replace(/\s+(como|de)\s+(feita|feito|concluida|concluido|pronta|pronto)$/, '')
    .replace(/\s+(feita|feito|concluida|concluido)$/, '')
    .trim();
}

const FASE2_RULES = [
  {
    intent: 'confirm',
    test: (c) => /^(confirma|confirmo|sim|pode apagar|apaga mesmo|isso mesmo|manda ver|pode enviar|envia mesmo|pode disparar|dispara mesmo)$/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'cancel',
    test: (c) => /^(cancela|cancelar|nao|deixa pra la|esquece)$/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'undo',
    test: (c) => /^(desfaz|desfazer|desfaz isso|volta atras)$/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'day.summary',
    test: (c) =>
      /como esta (o )?meu dia|resumo do (meu )?dia|o que (eu )?tenho (pra |para )?hoje|meu dia de hoje/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'reminder.snooze',
    test: (c) => /^soneca\b/.test(c) || /\badia\b.*\blembrete\b/.test(c) || /^me lembra daqui a\b/.test(c),
    build: (c) => {
      const d = spokenNumbersToDigits(c);
      const m = d.match(/(\d+)\s*(minutos?|min)\b/);
      return { params: { minutes: m ? Number(m[1]) : 5 }, reply: null };
    },
  },
  {
    intent: 'timer.pause',
    test: (c) => /^(pausa|pausar)\b.*\btimer\b/.test(c),
    build: (c) => ({ params: { query: cleanQuery(c.replace(/\btimer\b/, ' '), /^(pausa|pausar)\s+/) }, reply: null }),
  },
  {
    intent: 'timer.resume',
    test: (c) => /^(continua|continuar|retoma|retomar|volta)\b.*\btimer\b/.test(c),
    build: (c) => ({ params: { query: cleanQuery(c.replace(/\btimer\b/, ' '), /^(continua|continuar|retoma|retomar|volta)\s+/) }, reply: null }),
  },
  {
    intent: 'timer.cancel',
    test: (c) => /^(cancela|cancelar|para|parar|encerra)\b.*\btimer\b/.test(c),
    build: (c) => ({ params: { query: cleanQuery(c.replace(/\btimer\b/, ' '), /^(cancela|cancelar|para|parar|encerra)\s+/) }, reply: null }),
  },
  {
    intent: 'timer.list',
    test: (c) => /quais (sao )?(os )?timers|timers ativos|lista (os )?timers|meus timers/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'reminder.list',
    test: (c) => /quais (sao )?(os )?lembretes|meus lembretes|lista (os )?lembretes/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'note.delete',
    test: (c) => /^(apaga|exclui|remove|deleta)\b.*\bnota\b/.test(c),
    build: (c) => ({ params: { query: cleanQuery(c, /^(apaga|exclui|remove|deleta)\s+(a\s+)?nota\s+(sobre\s+|de\s+)?/) }, reply: null }),
  },
  {
    intent: 'note.search',
    test: (c) => /(busca|procura|pesquisa)\b.*\b(notas|anotacoes)\b|o que (eu )?anotei sobre/.test(c),
    build: (c) => ({
      params: { query: c.replace(/^.*\b(?:sobre|por|de)\s+/, '').trim() },
      reply: null,
    }),
  },
  {
    intent: 'note.list',
    test: (c) => /minhas notas|lista (as )?notas|quais (sao )?(as )?notas/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'note.create',
    test: (c) =>
      /^(nota rapida|nova nota|anota uma nota|guarda (essa|esta) (nota|ideia)|anota (essa|esta) (nota|ideia))\b/.test(c),
    build: (c, original) => {
      const text = stripWakeWord(original)
        .replace(/^(nota rápida|nova nota|anota uma nota|guarda (essa|esta) (nota|ideia)|anota (essa|esta) (nota|ideia))\s*:?\s*/i, '')
        .replace(/[.\s]+$/, '').trim();
      return { params: { text }, reply: null };
    },
  },
  {
    intent: 'habit.create',
    test: (c) => /\b(cria|criar|novo|nova|adiciona)\b.*\bhabito\b/.test(c),
    build: (c, original) => {
      const name = stripWakeWord(original)
        .replace(/^.*h[áa]bito\s+(de\s+|para\s+)?/i, '')
        .replace(/[.\s]+$/, '').trim();
      const cap = name ? name.charAt(0).toUpperCase() + name.slice(1) : '';
      return { params: { name: cap }, reply: null };
    },
  },
  {
    intent: 'habit.list',
    test: (c) => /como estao meus habitos|meus habitos|lista (os )?habitos|minhas sequencias/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'habit.mark',
    test: (c) =>
      (/\bhabito\b/.test(c) && /\b(marca|marcar|feito|feita|conclui|concluir|cumpri)\b/.test(c)) ||
      (/^(marca|marcar)\b/.test(c) && KNOWN_HABITS.test(c)) ||
      /^(fiz|ja fiz|terminei de|conclui)\b/.test(c) && KNOWN_HABITS.test(c),
    build: (c) => {
      const query = cleanQuery(
        c.replace(/\bhabito\b/g, ' ').replace(/\s+/g, ' '),
        /^(marca|marcar|fiz|ja fiz|terminei de|conclui|concluir)\s+(o\s+|a\s+)?/);
      return { params: { query }, reply: null };
    },
  },
  {
    intent: 'task.list',
    test: (c) =>
      /quais (sao )?(as )?(minhas )?tarefas|minhas tarefas|lista (as )?tarefas|o que (eu )?tenho pra fazer|tarefas (atrasadas|pendentes)/.test(c),
    build: (c) => ({ params: { onlyOverdue: /atrasada/.test(c) }, reply: null }),
  },
  {
    intent: 'task.delete',
    test: (c) => /^(apaga|exclui|remove|deleta)\b/.test(c),
    build: (c) => ({
      params: { query: cleanQuery(c, /^(apaga|exclui|remove|deleta)\s+(a\s+)?(tarefa\s+)?/) },
      reply: null,
    }),
  },
  {
    intent: 'task.postpone',
    test: (c) => /^(adia|adiar|empurra|remarca|passa)\b/.test(c),
    build: (c, original, now) => {
      const d = spokenNumbersToDigits(c);
      const when = Productivity ? Productivity.parseWhen(d, now, { defaultHour: 23.99 }) : null;
      const rest = when ? when.rest : d;
      const query = cleanQuery(rest, /^(adia|adiar|empurra|remarca|passa)\s+(a\s+)?(tarefa\s+)?/);
      return { params: { query, dueAt: when ? when.at : null }, reply: null };
    },
  },
  {
    intent: 'task.complete',
    test: (c) =>
      /^(conclui|concluir|finaliza|finalizar|termina|terminar|completei|terminei|ja fiz|marca|marcar)\b/.test(c),
    build: (c) => ({
      params: {
        query: cleanQuery(c, /^(conclui|concluir|finaliza|finalizar|termina|terminar|completei|terminei|ja fiz|marca|marcar)\s+(a\s+)?(tarefa\s+)?/),
      },
      reply: null,
    }),
  },
];


const FASE5_RULES = [
  {
    intent: 'integration.status',
    test: (c) => /quais integracoes|status das integracoes|integracoes (estao )?conectadas|o que esta conectado/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'spotify.status',
    test: (c) => /spotify (esta )?conectado|conecta(r)? (o )?spotify|status do spotify/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    // WhatsApp: "manda no whatsapp para o João dizendo que chego às 15h"
    // ou "envia uma mensagem no whatsapp para 11987654321: chego já".
    // Extrai destinatário/mensagem do texto original (acentos preservados);
    // o envio em si pede confirmação falada (hub de integrações).
    intent: 'whatsapp.send',
    test: (c) => /\bwhatsapp\b/.test(c) && /\b(manda|mandar|envia|enviar|escreve|fala)\b/.test(c),
    build: (c, original) => {
      const text = stripWakeWord(original).replace(/[.\s]+$/, '').trim();
      let m = text.match(/para\s+(?:o\s+|a\s+)?(.+?)\s+(?:dizendo|falando|avisando)\s+(?:que\s+)?(.+)$/i)
        || text.match(/para\s+(?:o\s+|a\s+)?(.+?)\s*:\s*(.+)$/i);
      if (!m) {
        const generic = text.match(/para\s+(?:o\s+|a\s+)?(.+)$/i);
        return {
          params: { to: generic ? generic[1].trim() : '', message: '', channel: /business|comercial|empresa/.test(c) ? 'business' : 'personal' },
          reply: null,
        };
      }
      return { params: { to: m[1].trim(), message: m[2].trim(), channel: /business|comercial|empresa/.test(c) ? 'business' : 'personal' }, reply: null };
    },
  },
  {
    intent: 'webhook.trigger',
    test: (c) => /^(dispara|disparar|roda|rodar|executa|executar|aciona)\b.*\b(fluxo|automacao|workflow)\b/.test(c) ||
      /^(dispara|roda|executa)\b.*\b(n8n|make|zapier)\b/.test(c),
    build: (c, original) => {
      const flow = stripWakeWord(original)
        .replace(/^(dispara|disparar|roda|rodar|executa|executar|aciona)\s+(o\s+|a\s+)?(fluxo|automação|automacao|workflow)?\s*/i, '')
        .replace(/\s+(no|do|da)\s+(n8n|make|zapier)$/i, '')
        .replace(/[.\s]+$/, '').trim();
      return { params: { flow }, reply: null };
    },
  },
  {
    intent: 'calendar.list',
    test: (c) => /\bagenda\b/.test(c) && !/\b(marca|marcar|cria|criar|adiciona|coloca)\b/.test(c) ||
      /meus compromissos|proximos compromissos/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'calendar.create',
    test: (c) => /\bagenda\b/.test(c) && /\b(marca|marcar|cria|criar|adiciona|coloca|agenda)\b/.test(c),
    build: (c, original, now) => {
      const d = spokenNumbersToDigits(c);
      const when = Productivity ? Productivity.parseWhen(d, now, { defaultHour: 9 }) : null;
      let title = stripWhenWords(stripWakeWord(original))
        .replace(/^(marca|marcar|cria|criar|adiciona|coloca|agenda)\s+(um\s+|uma\s+)?(evento\s+|compromisso\s+)?/i, '')
        .replace(/\s+(na|no)\s+agenda$/i, '')
        .replace(/\s+(às|as)\s+[\wà-ÿ]+(\s+e\s+[\wà-ÿ]+)?$/i, '')
        .replace(/^(na|no)\s+agenda\s+/i, '')
        .replace(/[.\s]+$/, '').trim();
      title = title ? title.charAt(0).toUpperCase() + title.slice(1) : '';
      return { params: { title, at: when ? when.at : null }, reply: null };
    },
  },
  {
    intent: 'drive.search',
    test: (c) => /\bdrive\b/.test(c) && /\b(procura|procurar|busca|buscar|pesquisa|acha|encontra)\b/.test(c),
    build: (c, original) => {
      const query = stripWakeWord(original)
        .replace(/^.*\bdrive\b\s*(por|sobre|de)?\s*/i, '')
        .replace(/[.\s]+$/, '').trim();
      return { params: { query }, reply: null };
    },
  },
];

const ECOSYSTEM_RULES = [
  {
    intent: 'youtube.subscriptions',
    test: (c) => /canais (que eu )?(sigo|inscrito|inscritos)|minhas inscricoes (no youtube)?|inscricoes do youtube/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'youtube.search',
    test: (c) => /\byoutube\b/.test(c) && /\b(procura|procurar|busca|buscar|pesquisa|acha|abre|abrir|mostra)\b/.test(c) && !/youtube music/.test(c),
    build: (c, original) => ({
      params: { query: stripWakeWord(original).replace(/^.*\byoutube\b\s*(por|sobre|de)?\s*/i, '').replace(/[.\s]+$/, '').trim() },
      reply: null,
    }),
  },
  {
    intent: 'gmail.unread',
    test: (c) => /(e-?mails?|emails?) (nao lidos|novos)|caixa de entrada|tenho e-?mail/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'gmail.send',
    test: (c) => /\be-?mail\b/.test(c) && /\b(manda|mandar|envia|enviar|escreve)\b/.test(c),
    build: (c, original) => {
      const text = stripWakeWord(original).replace(/[.\s]+$/, '').trim();
      const m = text.match(/para\s+(\S+@\S+)\s+(?:dizendo|falando|avisando)\s+(?:que\s+)?(.+)$/i);
      return { params: m ? { to: m[1], body: m[2].trim(), subject: '' } : { to: '', body: '' }, reply: null };
    },
  },
  {
    intent: 'docs.search',
    test: (c) => /\b(docs|documentos do google|google docs)\b/.test(c) && /\b(procura|busca|pesquisa|acha|encontra)\b/.test(c),
    build: (c, original) => ({ params: { query: stripWakeWord(original).replace(/^.*\b(?:docs|documentos)\b\s*(por|sobre|de)?\s*/i, '').replace(/[.\s]+$/, '').trim() }, reply: null }),
  },
  {
    intent: 'sheets.search',
    test: (c) => /\b(planilhas|sheets)\b/.test(c) && /\b(procura|busca|pesquisa|acha|encontra)\b/.test(c),
    build: (c, original) => ({ params: { query: stripWakeWord(original).replace(/^.*\b(?:planilhas|sheets)\b\s*(por|sobre|de)?\s*/i, '').replace(/[.\s]+$/, '').trim() }, reply: null }),
  },
  {
    intent: 'photos.recent',
    test: (c) => /fotos recentes|minhas fotos|ultimas fotos|google fotos/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    intent: 'contacts.search',
    test: (c) => /(telefone|numero|contato) (do|da|de)\b/.test(c) || /procura (nos )?contatos/.test(c),
    build: (c, original) => ({
      params: { query: stripWakeWord(original).replace(/^.*\b(?:telefone|número|numero|contato)\s+(?:do|da|de)\s+/i, '').replace(/\s+nos contatos$/, '').replace(/[.\s]+$/, '').trim() },
      reply: null,
    }),
  },
  {
    intent: 'maps.route',
    test: (c) => /(quanto tempo|tempo de viagem|como chego|rota|trajeto)\b.*\b(ate|para|pro|pra)\b/.test(c),
    build: (c, original) => ({
      params: { destination: stripWakeWord(original).replace(/^.*\b(?:até|ate|para|pro|pra)\s+(?:o\s+|a\s+)?/i, '').replace(/[.\s]+$/, '').trim() },
      reply: null,
    }),
  },
  {
    intent: 'translate',
    test: (c) => /^traduz\b/.test(c) || /como (se )?diz\b.*\bem (ingles|espanhol|frances|alemao|italiano|japones)\b/.test(c),
    build: (c, original) => {
      const text = stripWakeWord(original).replace(/[.\s]+$/, '').trim();
      let m = text.match(/^traduz\s+(.+?)\s+para\s+([\wà-ÿ]+)$/i) || text.match(/^como (?:se )?diz\s+(.+?)\s+em\s+([\wà-ÿ]+)$/i);
      return { params: m ? { text: m[1].trim(), targetLang: m[2].toLowerCase() } : { text: '', targetLang: 'ingles' }, reply: null };
    },
  },
];


const TV_RULES = [
  {
    // Favorito de CANAL (antes do favorito de app e de sintonizar:
    // "coloca a Globo nos favoritos de canal" não sintoniza nada).
    intent: 'tv.channelFavorite',
    test: (c) => /\bfavoritos?\b/.test(c) && /\bcanal\b/.test(c) &&
      /\b(coloca|poe|adiciona|marca|tira|remove|exclui|desmarca)\b/.test(c),
    build: (c) => {
      const remove = /\b(tira|remove|exclui|desmarca)\b/.test(c);
      const query = c
        .replace(/^(coloca|poe|adiciona|marca|tira|remove|exclui|desmarca)\s+(o\s+|a\s+)?/, '')
        .replace(/\s+(nos|nas|dos|das|do|da|de)\s+favoritos?\b.*$/, '')
        .replace(/\bcanal\b/g, ' ')
        .replace(/\s+/g, ' ').trim();
      return { params: { query, favorite: !remove }, reply: null };
    },
  },
  {
    // Grade de canais / fonte: "canais abertos", "Samsung TV Plus",
    // "quais canais tem". Antes de notícias/música: aqui é a TV.
    intent: 'tv.channels',
    test: (c) =>
      /\bcanais abertos\b/.test(c) ||
      /\b(samsung tv plus|tv plus|canais da samsung)\b/.test(c) ||
      /\b(quais|lista|mostra|ver)\b.*\bcanais\b/.test(c) ||
      /^canais( da tv)?$/.test(c),
    build: (c) => {
      const source = /samsung|tv plus/.test(c) ? 'samsung-tv-plus'
        : /abertos/.test(c) ? 'abertos' : null;
      const open = /\b(abre|abrir|coloca|poe|liga|muda|sintoniza)\b/.test(c) && source === 'samsung-tv-plus';
      return { params: { source, open }, reply: null };
    },
  },
  {
    // CH+/CH- e último canal (antes de música: "sobe o canal" não
    // é "próxima música"; "volta o canal" não é música anterior).
    intent: 'tv.channelStep',
    test: (c) =>
      /\b(sobe|subir|desce|descer|aumenta|diminui)\b.*\bcanal\b/.test(c) ||
      /\bcanal (seguinte|de cima|de baixo)\b/.test(c) ||
      /\b(proximo canal|canal proximo)\b/.test(c),
    build: (c) => ({
      params: { direction: /\b(desce|descer|diminui|de baixo)\b/.test(c) ? 'down' : 'up' },
      reply: null,
    }),
  },
  {
    intent: 'tv.channelLast',
    test: (c) =>
      /\b(ultimo canal|canal anterior|volta (pro|para o|ao) canal|canal de antes)\b/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    // Sintonizar canal aberto/Samsung: "coloca na Globo", "canal
    // cinco", "muda pra Record". Antes de abrir app: "Globo" aqui é
    // o canal aberto, não o Globoplay ("abre o Globoplay" é app).
    intent: 'tv.channelTune',
    test: (c) => {
      const d = spokenNumbersToDigits(c);
      return /\bcanal\s+\d+([.,]\d+)?\b/.test(d) ||
        /^(coloca|poe|muda|troca|sintoniza|liga|vai|quero)\b.*\b(globo|sbt|record|band|bandeirantes|redetv|rede tv|cultura|gazeta|tv brasil|aparecida|rede vida)\b/.test(c) &&
          !/\bgloboplay\b/.test(c);
    },
    build: (c) => {
      const d = spokenNumbersToDigits(c);
      const number = d.match(/\bcanal\s+(\d+(?:[.,]\d+)?)\b/);
      if (number) return { params: { query: number[1].replace(',', '.') }, reply: null };
      const query = c
        .replace(/^(coloca|poe|muda|troca|sintoniza|liga|vai|quero)\s+(no\s+|na\s+|o\s+|a\s+|para\s+|pra\s+|pro\s+)?/, '')
        .replace(/\s+(na|no|da|do)\s+(tv|televisao)$/, '')
        .trim();
      return { params: { query }, reply: null };
    },
  },
  {
    // Organizar favoritos da TV por voz (antes de abrir: "coloca a
    // Netflix nos favoritos" não é pedido para abrir o app).
    intent: 'tv.favorite',
    test: (c) => /\bfavoritos?\b/.test(c) && /\b(tv|televisao)\b/.test(c) &&
      /\b(coloca|poe|adiciona|marca|tira|remove|exclui|desmarca)\b/.test(c),
    build: (c) => {
      const remove = /\b(tira|remove|exclui|desmarca)\b/.test(c);
      const query = c
        .replace(/^(coloca|poe|adiciona|marca|tira|remove|exclui|desmarca)\s+(o\s+|a\s+)?/, '')
        .replace(/\s+(nos|nas|dos|das|do|da|de)\s+favoritos?\b.*$/, '')
        .trim();
      return { params: { query, favorite: !remove }, reply: null };
    },
  },
  {
    intent: 'tv.apps',
    test: (c) => /\b(aplicativos|apps)\b.*\b(tv|televisao)\b/.test(c) ||
      /\b(tv|televisao)\b.*\b(aplicativos|apps)\b/.test(c) ||
      /organizar (os )?(aplicativos|apps)/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
  {
    // Abrir app na TV: "abre a Netflix", "abre o YouTube na TV".
    // Antes do YouTube de busca/música: aqui é o aplicativo da TV.
    intent: 'tv.openApp',
    test: (c) => /^(abre|abrir|inicia|iniciar|liga|ligar|coloca|poe)\b/.test(c) &&
      /\b(youtube|netflix|prime video|amazon prime|amazon music|prime music|disney|disnei|max|hbo|globoplay|paramount|apple tv|spotify|deezer|twitch|plex|kodi|navegador)\b/.test(c) &&
      !/\b(tarefas|habitos|timers|notas|musica|ajustes|inicio|painel|tema|timer)\b/.test(c),
    build: (c) => {
      const query = c
        .replace(/^(abre|abrir|inicia|iniciar|liga|ligar|coloca|poe)\s+(o\s+|a\s+)?/, '')
        .replace(/\s+(na|no|da|do)\s+(tv|televisao)$/, '')
        .trim();
      return { params: { query }, reply: null };
    },
  },
];

const MONITOR_RULES = [
  {
    // Monitoramento do PC/Notebook (pedido do usuário em 2026-12-22):
    // temperatura do equipamento, tempo ligado, memória interna e
    // cada disco. Antes do clima ("temperatura do computador" não é
    // previsão) e sem roubar o carro ("temperatura do motor" é OBD2).
    intent: 'system.monitor',
    test: (c) =>
      /\b(monitoramento|monitora|monitorar)\b.*\b(computador|pc|notebook|sistema|equipamento)\b/.test(c) ||
      /\bpainel de monitoramento\b/.test(c) ||
      /\btemperatura\b.*\b(computador|pc|notebook|equipamento|processador|cpu|placa de video|gpu)\b/.test(c) ||
      /\b(computador|pc|notebook|processador)\b.*\b(quente|esquentando|temperatura)\b/.test(c) ||
      /\b(ha quanto tempo|quanto tempo|tempo)\b.*\b(computador|pc|notebook|equipamento)\b.*\bligado\b/.test(c) ||
      /\b(computador|pc|notebook)\b.*\bligado ha quanto tempo\b/.test(c) ||
      /\buptime\b/.test(c) ||
      /\b(quanto|uso|consumo)\b.*\bmemoria\b/.test(c) ||
      /\bmemoria (interna|ram|do computador|do pc|do notebook)\b/.test(c) ||
      /\b(como estao|como esta|quanto|uso|consumo|espaco)\b.*\bdiscos?\b/.test(c) ||
      /\bdiscos? do (computador|pc|notebook)\b/.test(c) ||
      /\bespaco (livre|em disco|no disco|no hd|no ssd)\b/.test(c),
    build: (c) => {
      const topic = /\btemperatura\b|\b(quente|esquentando)\b/.test(c) ? 'temperature'
        : /\bligado\b|\buptime\b/.test(c) ? 'uptime'
        : /\bmemoria\b/.test(c) ? 'memory'
        : /\bdiscos?\b|\bespaco\b|\bhd\b|\bssd\b/.test(c) ? 'disks'
        : 'overview';
      return {
        params: { topic, open: topic === 'overview' },
        reply: null, // o app lê os sensores reais e fala (src/core/monitor.js)
      };
    },
  },
];

const FASE6_RULES = [
  {
    // Personalização livre do painel (antes dos layouts: "personalizar
    // painel" não é nome de layout). O app abre Ajustes → Carro no editor.
    intent: 'car.panel.customize',
    test: (c) => /\b(personalizar|personaliza|customizar|ajustar|editar|montar)\b.*\bpainel\b/.test(c) ||
      /\bpainel personalizado\b/.test(c),
    build: () => ({ params: {}, reply: 'Abrindo o editor do painel: escolhe onde cada mostrador fica, o que ele mostra, o tamanho e a cor.' }),
  },
  {
    intent: 'car.panel.reset',
    test: (c) => /\b(restaurar|restabelecer|voltar|resetar)\b.*\bpainel\b.*\b(padrao|original|de fabrica)\b/.test(c) ||
      /\bpainel padrao\b/.test(c),
    build: () => ({ params: {}, reply: 'Meu painel restaurado para o padrão: RPM à esquerda, centro de informações no meio e velocidade à direita, cor ciano.' }),
  },
  {
    // Painéis do modo carro (antes de música: "painel mapa" não é
    // pedido de rota nem de música). Troca o layout e entra no modo
    // carro para ele ver o painel escolhido.
    intent: 'car.panel',
    test: (c) => /\bpainel (classico|mapa|esportivo|telemetria)\b/.test(c) ||
      /\bmeu painel\b/.test(c) ||
      /\b(troca|muda|coloca|poe|ativa|usa|quero|mostra)\b.*\bpainel\b.*\b(classico|mapa|esportivo|telemetria|meu)\b/.test(c) ||
      /\bpainel do carro\b.*\b(classico|mapa|esportivo|telemetria)\b/.test(c),
    build: (c) => {
      const panel = /\bmeu painel\b/.test(c) ? 'meu-painel'
        : /esportivo/.test(c) ? 'esportivo'
        : /telemetria/.test(c) ? 'telemetria'
        : /\bmapa\b/.test(c) ? 'mapa' : 'classico';
      const label = { classico: 'clássico', mapa: 'mapa', esportivo: 'esportivo', telemetria: 'telemetria', 'meu-painel': 'personalizado (Meu painel)' }[panel];
      return { params: { panel }, reply: `Painel ${label} ativado no modo carro.` };
    },
  },
  {
    // Antes de música/tema: "modo carro" não é pedido de música.
    intent: 'mode.set',
    test: (c) => /\bmodo (tv|carro|celular|pc|computador|automatico)\b/.test(c) ||
      /\b(ativa|coloca|poe|muda|troca|entra no|vai para o) modo\b/.test(c),
    build: (c) => {
      const mode = /\btv\b/.test(c) ? 'tv'
        : /\bcarro\b/.test(c) ? 'carro'
        : /\bcelular\b/.test(c) ? 'celular'
        : /\bautomatico\b/.test(c) ? 'auto' : 'pc';
      const label = { tv: 'TV', carro: 'carro', celular: 'celular', pc: 'PC', auto: 'automático' }[mode];
      return { params: { mode }, reply: `Modo ${label} ativado.` };
    },
  },
  {
    intent: 'car.scan',
    test: (c) => /\b(varredura|escaneia|scan|checa|verifica|confere)\b.*\b(carro|erros?|falhas?|obd)\b/.test(c) ||
      /\berros? do carro\b/.test(c) || /\bantes de sair\b/.test(c),
    build: () => ({ params: {}, reply: null }), // o app lê o OBD2 ou faz o checklist
  },
  {
    // Telemetria do carro (antes de clima: "temperatura do motor" não
    // é previsão do tempo). O app lê OBD2/CAN e responde o sinal pedido.
    intent: 'car.telemetry',
    test: (c) =>
      /\btemperatura do (motor|cambio|oleo)\b/.test(c) ||
      /\bmotor (esta |ta )?quente\b/.test(c) ||
      /\b(pressao|nivel) do oleo\b/.test(c) ||
      /\bcomo esta o oleo\b/.test(c) ||
      /\b(combustivel|tanque|gasolina|diesel|etanol)\b/.test(c) &&
        /\b(quanto|nivel|como esta|tem|reserva)\b/.test(c) ||
      /\b(tempo|ha quanto tempo|quanto tempo)\b.*\b(carro|motor) (esta |ta )?ligado\b/.test(c) ||
      /\b(carro|motor) (esta |ta )?ligado ha quanto tempo\b/.test(c),
    build: (c) => {
      const signal = /temperatura do cambio/.test(c) ? 'transmissionTempC'
        : /temperatura do oleo/.test(c) ? 'oilTempC'
        : /pressao do oleo/.test(c) ? 'oilPressureBar'
        : /nivel do oleo/.test(c) ? 'oilLevelPercent'
        : /como esta o oleo/.test(c) ? 'oil'
        : /\b(combustivel|tanque|gasolina|diesel|etanol)\b/.test(c) ? 'fuelLevelPercent'
        : /\bligado\b/.test(c) ? 'engineOnSeconds'
        : 'engineTempC';
      return { params: { signal }, reply: null };
    },
  },
  {
    intent: 'car.status',
    test: (c) => /\b(velocidade|velocimetro|quantos rpm|rpm do carro|como esta o carro)\b/.test(c),
    build: () => ({ params: {}, reply: null }), // o app lê OBD2/GPS e fala curto
  },
  {
    intent: 'sync.now',
    test: (c) => /\bsincroniza(r|cao)?\b/.test(c) && !/\bstatus\b/.test(c),
    build: () => ({ params: {}, reply: null }), // o app envia a fila e busca os outros aparelhos
  },
  {
    intent: 'sync.status',
    test: (c) => /\bstatus da sincronizacao\b/.test(c) || /\bsincronizacao (esta|ta) (ligada|configurada)\b/.test(c),
    build: () => ({ params: {}, reply: null }),
  },
];

const RULES = [
  ...MONITOR_RULES,
  ...TV_RULES,
  ...FASE6_RULES,
  ...ECOSYSTEM_RULES,
  ...FASE5_RULES,
  ...FASE2_RULES,
  {
    intent: 'help',
    test: (c) =>
      /\bajuda\b/.test(c) ||
      /o que voce (sabe|pode|consegue) fazer/.test(c) ||
      /quais (sao )?(os )?comandos/.test(c) ||
      /\bcomandos\b/.test(c) ||
      /o que (eu )?posso (te )?(pedir|falar|perguntar)/.test(c) ||
      /como (eu )?(te )?uso/.test(c),
    build: () => ({ params: {}, reply: HELP_REPLY }),
  },
  {
    // Tema antes de música: "coloca o tema padrão" não é pedido de música.
    intent: 'theme.set',
    test: (c) =>
      /tema (matrix|hud|jarvis|ciano|padrao|escuro|claro)/.test(c) ||
      /\b(muda|mudar|coloca|poe|troca|ativa|usa)\b.*\b(matrix|hud|ciano)\b/.test(c) ||
      /\bmodo (matrix|hud|ciano)\b/.test(c),
    build: (c) => {
      const theme = c.includes('matrix') ? 'matrix' : /hud|jarvis|ciano/.test(c) ? 'hud' : 'padrao';
      const label = theme === 'matrix' ? 'Matrix' : theme === 'hud' ? 'HUD Jarvis ciano' : 'Padrão';
      return { params: { theme }, reply: `Tema ${label} ativado.` };
    },
  },
  {
    intent: 'timer.create',
    test: (c) => /\b(timer|cronometro|contagem|despertador)\b/.test(c),
    build: (c) => {
      const d = spokenNumbersToDigits(c)
        .replace(/(\d+(?:[.,]\d+)?)\s*(horas?|minutos?)\s+e\s+0,5\b/g, (m, n, u) =>
          `${fmtNumber(parseFloat(n.replace(',', '.')) + 0.5)} ${u}`);
      let m = d.match(new RegExp(DURATION_RE.source + '(?:\\s+(?:para|pra|de)\\s+(.+))?'));
      if (!m) {
        // "timer de 10" sem unidade: assume minutos.
        m = d.match(/\b(\d+(?:[.,]\d+)?)\b(?:\s+(?:para|pra|de)\s+(.+))?/);
        if (m) m = [m[0], m[1], 'minutos', m[2]];
      }
      if (!m) return { params: {}, reply: 'De quanto tempo é o timer? Ex.: "timer de dez minutos para a pizza".' };
      const seconds = parseDurationSeconds(m[1], m[2]);
      const name = (m[3] || 'Timer').trim().replace(/^(a|o|as|os)\s+/, '') || 'Timer';
      return {
        params: { name, durationSeconds: seconds },
        reply: `Timer de ${m[1]} ${m[2]} iniciado${m[3] ? ` para ${name}` : ''}.`,
      };
    },
  },
  {
    intent: 'reminder.create',
    test: (c) =>
      /\bme lembra\b|\blembrete\b|\bme avisa\b|\blembra de\b|\bme recorda\b|nao me deixa esquecer/.test(c),
    build: (c, original, now) => {
      const d = spokenNumbersToDigits(c);
      const when = Productivity ? Productivity.parseWhen(d, now, { defaultHour: 9 }) : null;
      const rest = when ? when.rest : d;
      const text = rest
        .replace(/^(cria|criar|coloca|poe|adiciona|novo)?\s*((um|1)\s+)?lembrete\s*(de|para|pra)?\s*/, '')
        .replace(/^(me lembra|lembra|me avisa|avisa|me recorda|nao me deixa esquecer)\s*(de|que)?\s*/, '')
        .replace(/^(para|pra)\s+/, '')
        .trim();
      if (!text) return { params: { text: '', delaySeconds: null, at: null }, reply: 'Te lembro de quê? Ex.: "me lembra de ligar pro cliente em trinta minutos".' };
      const delaySeconds = when && when.at > now ? Math.round((when.at - now) / 1000) : null;
      return {
        params: { text, delaySeconds, at: when ? when.at : null },
        reply: when
          ? `Combinado, te lembro de ${text} ${Productivity.fmtWhen(when.at, now)}.`
          : `Anotei o lembrete: ${text}.`,
      };
    },
  },
  {
    intent: 'task.create',
    test: (c) =>
      /^(anota|anotar|adiciona|adicionar|cria|criar|nova|coloca|poe)\b/.test(c) &&
      /\b(anota|anotar|tarefa|lista)\b/.test(c),
    build: (c, original, now) => {
      const d = spokenNumbersToDigits(c);
      const when = Productivity ? Productivity.parseWhen(d, now, { defaultHour: 23.99 }) : null;
      const strip = (str) => str
        .replace(/^(anota|anotar|adiciona|adicionar|cria|criar|nova|coloca|poe)\s+(a[ií]\s*:?\s*)?(uma\s+)?(tarefa\s*:?\s*)?(na\s+lista\s+)?(que\s+)?(preciso\s+)?/i, '')
        .replace(/\s+na\s+lista$/i, '')
        .replace(/[.\s]+$/, '')
        .trim();
      let text = strip(stripWakeWord(original)) || strip(c);
      if (when) text = strip(stripWhenWords(stripWakeWord(original))) || text;
      return {
        params: { text, dueAt: when ? when.at : null },
        reply: text
          ? `Anotado: ${text}${when ? ` — prazo ${Productivity.fmtWhen(when.at, now)}` : ''}.`
          : 'O que você quer que eu anote? Ex.: "anota aí comprar café".',
      };
    },
  },
  {
    intent: 'calc.percent',
    test: (c) => /(\d|por cento|%)/.test(spokenNumbersToDigits(c)) &&
      new RegExp('\\d+(?:[.,]\\d+)?\\s*(?:%|por\\s*cento)\\s+de\\s+\\d').test(spokenNumbersToDigits(c)),
    build: (c) => {
      const d = spokenNumbersToDigits(c);
      const m = d.match(/(\d+(?:[.,]\d+)?)\s*(?:%|porcento)\s+de\s+(\d+(?:[.,]\d+)?)/);
      const pct = parseFloat(m[1].replace(',', '.'));
      const base = parseFloat(m[2].replace(',', '.'));
      const value = (pct / 100) * base;
      return { params: { percent: pct, base, value }, reply: `${fmtNumber(pct)}% de ${fmtNumber(base)} é ${fmtNumber(value)}.` };
    },
  },
  {
    intent: 'calc.expression',
    test: (c) => {
      const d = spokenNumbersToDigits(c)
        .replace(/\bmais\b/g, '+').replace(/\bmenos\b/g, '-')
        .replace(/\bvezes\b/g, '*').replace(/\bdividido por\b/g, '/')
        .replace(/\bmultiplicado por\b/g, '*');
      return /^(quanto e|calcula|calcule|conta)\s+[\d\s+\-*/x().,]+$/.test(d) ||
        /^\d+(?:[.,]\d+)?\s*[+\-*/x]\s*\d/.test(d);
    },
    build: (c) => {
      const d = spokenNumbersToDigits(c)
        .replace(/\bmais\b/g, '+').replace(/\bmenos\b/g, '-')
        .replace(/\bvezes\b/g, '*').replace(/\bdividido por\b/g, '/')
        .replace(/\bmultiplicado por\b/g, '*');
      const expr = d.replace(/^(quanto e|calcula|calcule|conta)\s+/, '').trim();
      const value = safeCalc(expr);
      return value === null
        ? { params: { expr }, reply: 'Não consegui calcular isso. Ex.: "quanto é doze mais oito".' }
        : { params: { expr, value }, reply: `${expr.replace(/\*/g, '×')} = ${fmtNumber(value)}.` };
    },
  },
  {
    intent: 'ui.openTab',
    test: (c) => /^(abre|abrir|mostra|mostrar|vai para|ir para|volta para)\s+(os\s+|as\s+|o\s+|a\s+)?(inicio|tarefas|habitos|timers|notas|musica|ajustes)\b/.test(c),
    build: (c) => {
      const m = c.match(/(inicio|tarefas|habitos|timers|notas|musica|ajustes)/);
      const tab = { inicio: 'Início', tarefas: 'Tarefas', habitos: 'Hábitos', timers: 'Timers', notas: 'Notas', musica: 'Música', ajustes: 'Ajustes' }[m[1]];
      return { params: { tab }, reply: `Abrindo ${tab}.` };
    },
  },
  {
    intent: 'habit.water',
    test: (c) => /bebi (um copo de )?agua|marca (um )?copo|agua \+1/.test(c),
    build: () => ({ params: { habit: 'water', delta: 1 }, reply: 'Copo de água marcado. 💧' }),
  },
  {
    // Fase 4: clima real (Open-Meteo). Cidade e dia saem da frase falada;
    // sem cidade, vale a cidade configurada nos Ajustes.
    intent: 'weather',
    test: (c) =>
      /chuva|chover|clima|temperatura|previsao do tempo/.test(c) ||
      /como esta o tempo|tempo (hoje|amanha|agora)|faz (frio|calor)|quantos graus/.test(c),
    build: (c, original) => {
      const dayOffset = /\bamanha\b/.test(c) ? 1 : 0;
      // Cidade: trecho depois de "em/para" no fim da frase, no texto
      // original (preserva acentos e maiúsculas: "em São Paulo").
      let city = null;
      const m = stripWakeWord(original).match(/\b(?:em|para|pra)\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s'-]*?)[?.!]*$/i);
      if (m) {
        const candidate = m[1].trim()
          .replace(/\s+(hoje|amanhã|agora)$/i, '')
          .trim();
        if (candidate && !/^(hoje|amanhã|agora|casa)$/i.test(candidate)) city = candidate;
      }
      return { params: { city, dayOffset }, reply: null }; // o app busca e fala
    },
  },
  {
    intent: 'news',
    test: (c) =>
      /\b(noticias|manchetes|jornal)\b/.test(c) ||
      /o que aconteceu (hoje|no brasil|no mundo)/.test(c),
    build: () => ({ params: {}, reply: null }), // o app busca o RSS e fala
  },
  {
    intent: 'currency',
    test: (c) =>
      /\b(dolar|euro|libra|bitcoin|peso argentino|cotacao|moeda)\b/.test(c) &&
      !/\b(anota|tarefa|nota|lembrete)\b/.test(c),
    build: (c) => {
      const currency = /euro/.test(c) ? 'euro'
        : /libra/.test(c) ? 'libra'
        : /bitcoin/.test(c) ? 'bitcoin'
        : /peso/.test(c) ? 'peso'
        : /dolar/.test(c) ? 'dolar'
        : null; // sem moeda na frase: resumo dólar+euro+bitcoin
      return { params: { currency }, reply: null }; // o app busca e fala
    },
  },
  {
    intent: 'immersive',
    test: (c) => /\bmodo imersivo\b|\btela cheia\b/.test(c),
    build: (c) => ({
      params: { on: !/\b(sai|sair|fecha|fechar|desliga|encerra)\b/.test(c) },
      reply: null, // o app abre/fecha o relógio HUD em tela cheia
    }),
  },
  {
    intent: 'system.diagnosis',
    test: (c) =>
      /como esta (meu|o) (pc|computador|notebook|sistema)|diagnostico|pc ta travado|meu pc|uso do pc|memoria do pc|bateria/.test(c),
    build: () => ({
      params: {},
      reply: null, // o app preenche com dados reais (src/main/system.js)
    }),
  },
  {
    intent: 'music.control',
    test: (c) => /^(pausa|pausar|pausa a musica|para a musica|proxima|proxima musica|pula|pula a musica|volta a musica|musica anterior|continua a musica|para|continua)$/.test(c),
    build: (c) => {
      const action = /pausa|para/.test(c) ? 'pause' : /proxima|pula/.test(c) ? 'next' : /volta|anterior/.test(c) ? 'previous' : 'play';
      return { params: { action }, reply: null }; // camada de música responde
    },
  },
  {
    intent: 'music.play',
    test: (c) =>
      (/^(toca|tocar|poe|coloca|play)\b/.test(c) || /\b(spotify|youtube|myspoti)\b/.test(c)) &&
      !/\b(tema|timer|lembrete|tarefa|lista)\b/.test(c),
    build: (c) => {
      const source = /youtube music/.test(c) ? 'youtube-music'
        : /\bmyspoti\b/.test(c) ? 'myspoti'
        : /\byoutube\b/.test(c) ? 'youtube'
        : /\bspotify\b/.test(c) ? 'spotify' : null; // null = fonte preferida dos Ajustes
      const query = c.replace(/^(toca|tocar|poe|coloca|play)\s+/, '')
        .replace(/\s+(no|na|pelo|pela)\s+(spotify|youtube music|youtube|myspoti)$/, '').trim();
      return {
        params: { query, provider: source || 'spotify', source },
        reply: query ? null : 'O que você quer ouvir? Ex.: "toca sertanejo".',
      };
    },
  },
  {
    intent: 'greeting',
    test: (c) => /^(oi|ola|bom dia|boa tarde|boa noite|e ai|fala jarvis)$/.test(c),
    build: () => ({
      params: {},
      reply: 'Olá! Diz "ajuda" para ver os comandos, ou já pede direto: "timer de dez minutos".',
    }),
  },
];

function parseCommand(rawText, options) {
  const now = (options && options.now) || Date.now();
  const original = String(rawText || '').trim();
  const command = normalize(stripWakeWord(original));
  if (!command) {
    return { intent: 'empty', params: {}, reply: 'Estou ouvindo. Pode falar.', needsCloudAi: false, original };
  }
  for (const rule of RULES) {
    if (rule.test(command)) {
      const { params, reply } = rule.build(command, original, now);
      return { intent: rule.intent, params: params || {}, reply: reply || null, needsCloudAi: false, original };
    }
  }
  return {
    intent: 'unknown',
    params: { text: original },
    reply: UNKNOWN_REPLY,
    needsCloudAi: true,
    original,
  };
}

const api = { parseCommand, normalize, stripWakeWord, safeCalc, spokenNumbersToDigits, HELP_REPLY };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.HeyJarvisIntents = api;
})();
