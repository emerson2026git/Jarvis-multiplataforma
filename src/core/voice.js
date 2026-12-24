'use strict';

/**
 * Núcleo puro da camada de voz do Hey Jarvis (Fase 1).
 *
 * Referência de arquitetura (engenharia reversa, sem copiar código):
 * - OVOS/Rhasspy: pipeline listener (wake word) -> STT -> intenção -> TTS,
 *   com peças trocáveis.
 * - sherpa-onnx (Apache-2.0): Norte para wake word/KWS, VAD, STT e TTS
 *   locais multiplataforma no app desktop/mobile.
 *
 * Este módulo NÃO conhece microfone, DOM, Electron nem rede. Ele só decide:
 * - se uma transcrição contém o chamado ("Hey Jarvis" / "Ei Jarvis");
 * - qual é o comando limpo depois do chamado;
 * - transições de estado (ocioso/ouvindo/pensando/falando/erro);
 * - qual voz pt-BR escolher numa lista de vozes do sistema;
 * - mensagens claras para cada erro de voz;
 * - quando a escuta contínua deve reiniciar sozinha.
 *
 * Assim, trocar a implementação de percepção (Web Speech API hoje,
 * sherpa-onnx no app empacotado) não muda nenhuma regra daqui.
 */

const VOICE_STATES = ['idle', 'listening', 'wake-listening', 'thinking', 'speaking', 'error'];

const STATE_LABELS = {
  idle: 'Toque para abrir · Ctrl+Espaço para falar',
  listening: 'Ouvindo… pode falar',
  'wake-listening': 'Escutando o chamado “Hey Jarvis”…',
  thinking: 'Pensando…',
  speaking: 'Falando…',
  error: 'Problema com a voz',
};

/** Transições permitidas. Qualquer estado pode voltar para idle/error. */
const TRANSITIONS = {
  idle: ['listening', 'wake-listening', 'thinking', 'speaking', 'error', 'idle'],
  listening: ['thinking', 'speaking', 'idle', 'error', 'wake-listening', 'listening'],
  'wake-listening': ['listening', 'thinking', 'idle', 'error', 'wake-listening'],
  thinking: ['speaking', 'idle', 'error', 'listening', 'wake-listening', 'thinking'],
  speaking: ['idle', 'listening', 'wake-listening', 'error', 'speaking'],
  error: ['idle', 'listening', 'wake-listening', 'error'],
};

function createVoiceMachine(initial) {
  let state = VOICE_STATES.includes(initial) ? initial : 'idle';
  return {
    get state() { return state; },
    can(next) { return (TRANSITIONS[state] || []).includes(next); },
    transition(next) {
      if (!VOICE_STATES.includes(next)) return false;
      if (!(TRANSITIONS[state] || []).includes(next)) return false;
      state = next;
      return true;
    },
    reset() { state = 'idle'; return state; },
  };
}

function normalizeVoiceText(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[.,!?;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Formas aceitas do chamado. Inclui erros comuns de transcrição em pt-BR
 * ("jarves", "járvis" já cai no normalize, "hey jarvis" ouvido como
 * "ei jarvis"). Sensibilidade:
 * - baixa: só "hey/ei jarvis" exato no começo;
 * - media (padrão): também "ok/olá jarvis" e variantes de transcrição;
 * - alta: também "jarvis" sozinho no começo.
 */
const WAKE_PATTERNS = {
  baixa: /^(hey|ei) jarvis\b/,
  media: /^(hey|ei|ok|ola) (jarvis|jarves|jarvi|jarbis)\b/,
  alta: /^((hey|ei|ok|ola) )?(jarvis|jarves|jarvi|jarbis)\b/,
};

/**
 * detectWakeWord(transcricao, { sensitivity, anywhere })
 * -> { detected, phrase, command }
 * `command` é o texto original depois do chamado (pode ser '').
 * Com anywhere=true (escuta contínua), o chamado pode estar no meio da
 * frase; o comando é o que vem depois dele.
 */
function detectWakeWord(transcript, options) {
  const opts = options || {};
  const sensitivity = WAKE_PATTERNS[opts.sensitivity] ? opts.sensitivity : 'media';
  const original = String(transcript || '').trim();
  const normalized = normalizeVoiceText(original);
  if (!normalized) return { detected: false, phrase: null, command: '' };

  const pattern = WAKE_PATTERNS[sensitivity];
  const words = normalized.split(' ');

  const matchAt = (start) => {
    const slice = words.slice(start).join(' ');
    const m = slice.match(pattern);
    if (!m) return null;
    const phraseWords = m[0].split(' ').length;
    return { phrase: m[0], commandWords: words.slice(start + phraseWords) };
  };

  if (!opts.anywhere) {
    const hit = matchAt(0);
    if (!hit) return { detected: false, phrase: null, command: '' };
    return { detected: true, phrase: hit.phrase, command: originalCommandAfter(original, hit) };
  }

  for (let i = 0; i < words.length; i++) {
    const hit = matchAt(i);
    if (hit) return { detected: true, phrase: hit.phrase, command: originalCommandAfter(original, hit) };
  }
  return { detected: false, phrase: null, command: '' };
}

/**
 * Recupera o comando no texto original (com acentos) removendo o chamado.
 * Como a normalização pode mudar comprimentos, trabalhamos por palavras:
 * o comando são as últimas N palavras do original, onde N é o número de
 * palavras do comando normalizado.
 */
function originalCommandAfter(original, hit) {
  const n = hit.commandWords.length;
  if (!n) return '';
  const originalWords = original.replace(/[,!?;:]/g, ' ').split(/\s+/).filter(Boolean);
  return originalWords.slice(-n).join(' ').trim();
}

/** Remove o chamado do início e limpa pontuação das pontas. */
function cleanCommand(transcript, options) {
  const original = String(transcript || '').trim();
  const hit = detectWakeWord(original, options);
  const text = hit.detected ? hit.command : original;
  return text.replace(/^[\s,;:!?]+|[\s,;:!?]+$/g, '').trim();
}

/** Escolhe a melhor voz pt-BR de uma lista (speechSynthesis.getVoices()). */
function choosePtBrVoice(voices) {
  const list = Array.isArray(voices) ? voices : [];
  if (!list.length) return null;
  const lang = (v) => String((v && v.lang) || '').toLowerCase().replace('_', '-');
  return (
    list.find((v) => lang(v) === 'pt-br') ||
    list.find((v) => lang(v).startsWith('pt-br')) ||
    list.find((v) => lang(v).startsWith('pt')) ||
    null
  );
}

const ERROR_MESSAGES = {
  'not-allowed': 'Permissão do microfone negada. Libere o microfone para este site/app nas configurações do navegador e tente de novo.',
  'service-not-allowed': 'O navegador bloqueou o reconhecimento de voz. Verifique a permissão do microfone e tente de novo.',
  'audio-capture': 'Não encontrei um microfone funcionando. Conecte um microfone e tente de novo.',
  'no-speech': 'Não ouvi nada. Toque em Falar e tente de novo, falando perto do microfone.',
  network: 'O reconhecimento de voz do navegador precisa de internet e a conexão falhou. Verifique a rede ou digite o comando.',
  aborted: 'Escuta interrompida.',
  'language-not-supported': 'Este navegador não reconhece português (pt-BR). Digite o comando ou tente no Chrome/Edge.',
  unsupported: 'Este navegador não tem reconhecimento de voz. Use o Chrome ou o Edge no computador, ou digite o comando.',
  'tts-unsupported': 'Este navegador não tem voz para falar as respostas. As respostas continuam aparecendo na tela.',
};

function voiceErrorMessage(code) {
  return ERROR_MESSAGES[code] || 'Algo deu errado com a voz. Tente de novo ou digite o comando.';
}

/**
 * A escuta contínua (wake word) deve reiniciar sozinha após o fim de uma
 * sessão de reconhecimento? Erros de permissão/hardware NÃO reiniciam
 * (evita loop de pedidos); fim normal e "no-speech" reiniciam.
 */
function shouldRestartWakeListening(input) {
  const { enabled, errorCode, userStopped } = input || {};
  if (!enabled || userStopped) return false;
  if (!errorCode) return true;
  return errorCode === 'no-speech' || errorCode === 'aborted' || errorCode === 'network';
}

const api = {
  VOICE_STATES,
  STATE_LABELS,
  createVoiceMachine,
  normalizeVoiceText,
  detectWakeWord,
  cleanCommand,
  choosePtBrVoice,
  voiceErrorMessage,
  shouldRestartWakeListening,
};

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.HeyJarvisVoiceCore = api;
