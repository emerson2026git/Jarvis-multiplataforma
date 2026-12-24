'use strict';

/**
 * Voz Gemini TTS (Fase 3+) — camada de fala trocável, ao lado do TTS do
 * navegador (src/renderer/voice.js). Origem: código que o usuário trouxe
 * em 2026-12-21 (google-genai em Python, GEMINI_API_KEY,
 * gemini-3.8-flash-tts, response_modalities=["audio"], voz prebuilt
 * "Fola", streaming e conversão PCM→WAV).
 *
 * Escolha de implementação (documentada): em vez do SDK Python, usamos o
 * REST nativo da Gemini API — POST
 *   /v1beta/models/{modelo}:generateContent
 * com generationConfig.responseModalities=["AUDIO"] e
 * speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName — porque o
 * Jarvis roda em navegador/Electron/mobile, sem dependência nova, e a
 * mesma chave do AI Studio serve para cérebro e voz. A resposta traz o
 * áudio em candidates[].content.parts[].inlineData (base64, PCM 16-bit,
 * ex.: audio/L16;codec=pcm;rate=24000); convertemos PCM→WAV aqui, como
 * no código dele, para tocar em qualquer plataforma. Sem streaming por
 * enquanto: respostas do Jarvis são curtas; o streaming
 * (streamGenerateContent) fica como evolução se a latência pedir.
 *
 * Segurança: chave nunca no código/chat/log. No HTML de teste ela fica só
 * na memória da página; no app desktop a chamada sai do processo
 * principal e a chave vem de variável de ambiente (GEMINI_API_KEY).
 * Sem chave ou com falha, quem chama cai para a voz do navegador.
 */
// IIFE: no HTML único todos os núcleos dividem o escopo global.
(function () {
  'use strict';

  const DEFAULT_TTS_MODEL = 'gemini-3.8-flash-tts';
  const DEFAULT_TTS_VOICE = 'Fola'; // voz do código do usuário
  const DEFAULT_TTS_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
  const DEFAULT_TIMEOUT_MS = 30000;

  function ttsError(message, props) {
    return Object.assign(new Error(message), props || {});
  }

  /** Corpo da chamada generateContent de fala (transcript = texto falado). */
  function buildTtsRequest(text, options) {
    const opts = options || {};
    const voiceName = String(opts.voice || DEFAULT_TTS_VOICE).trim() || DEFAULT_TTS_VOICE;
    const speechConfig = {
      voiceConfig: { prebuiltVoiceConfig: { voiceName } },
    };
    if (opts.languageCode) speechConfig.languageCode = String(opts.languageCode);
    return {
      contents: [{ role: 'user', parts: [{ text: String(text || '') }] }],
      generationConfig: {
        temperature: Number.isFinite(opts.temperature) ? opts.temperature : 1,
        responseModalities: ['AUDIO'],
        speechConfig,
      },
    };
  }

  /** Lê bits/rate do mimeType (ex.: "audio/L16;codec=pcm;rate=24000"). */
  function parseAudioMimeType(mimeType) {
    const params = { bitsPerSample: 16, rate: 24000 };
    for (const raw of String(mimeType || '').split(';')) {
      const part = raw.trim();
      if (part.toLowerCase().startsWith('rate=')) {
        const rate = parseInt(part.slice(5), 10);
        if (Number.isFinite(rate) && rate > 0) params.rate = rate;
      } else if (part.toLowerCase().startsWith('audio/l')) {
        const bits = parseInt(part.slice(7), 10);
        if (Number.isFinite(bits) && bits > 0) params.bitsPerSample = bits;
      }
    }
    return params;
  }

  /** PCM cru (mono) -> WAV com cabeçalho RIFF, como no código do usuário. */
  function pcmToWav(pcmBytes, mimeType) {
    const { bitsPerSample, rate } = parseAudioMimeType(mimeType);
    const numChannels = 1;
    const dataSize = pcmBytes.length;
    const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
    const blockAlign = numChannels * bytesPerSample;
    const byteRate = rate * blockAlign;
    const wav = new Uint8Array(44 + dataSize);
    const view = new DataView(wav.buffer);
    const writeAscii = (offset, text) => {
      for (let i = 0; i < text.length; i++) wav[offset + i] = text.charCodeAt(i);
    };
    writeAscii(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    view.setUint32(16, 16, true); // tamanho do bloco fmt
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, numChannels, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeAscii(36, 'data');
    view.setUint32(40, dataSize, true);
    wav.set(pcmBytes, 44);
    return wav;
  }

  function base64ToBytes(base64) {
    const clean = String(base64 || '').replace(/\s/g, '');
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(clean, 'base64'));
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  /**
   * Extrai o áudio da resposta generateContent.
   * -> { wavBytes, mimeType: 'audio/wav', sourceMimeType } ou null.
   * Aceita inlineData (REST) e inline_data (SDK), e já-WAV sem reconverter.
   */
  function extractAudio(data) {
    const candidates = data && Array.isArray(data.candidates) ? data.candidates : [];
    for (const candidate of candidates) {
      const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
        ? candidate.content.parts : [];
      for (const part of parts) {
        const inline = part && (part.inlineData || part.inline_data);
        if (inline && inline.data) {
          const sourceMimeType = String(inline.mimeType || inline.mime_type || '');
          const raw = base64ToBytes(inline.data);
          const isWav = /wav/i.test(sourceMimeType)
            || (raw.length > 4 && raw[0] === 0x52 && raw[1] === 0x49); // "RI"
          return {
            wavBytes: isWav ? raw : pcmToWav(raw, sourceMimeType),
            mimeType: 'audio/wav',
            sourceMimeType,
          };
        }
      }
    }
    return null;
  }

  /** Toca WAV no navegador/Electron; resolve quando termina. */
  function playWavInBrowser(wavBytes, env) {
    const scope = env || (typeof window !== 'undefined' ? window : null);
    if (!scope || !scope.Audio || !scope.Blob || !scope.URL || !scope.URL.createObjectURL) {
      return Promise.reject(ttsError('sem reprodutor de áudio neste ambiente', { code: 'no-player' }));
    }
    return new Promise((resolve, reject) => {
      const url = scope.URL.createObjectURL(new scope.Blob([wavBytes], { type: 'audio/wav' }));
      const audio = new scope.Audio(url);
      const done = (fn, value) => {
        if (scope.URL.revokeObjectURL) scope.URL.revokeObjectURL(url);
        fn(value);
      };
      audio.onended = () => done(resolve, true);
      audio.onerror = () => done(reject, ttsError('falha ao tocar o áudio', { code: 'playback' }));
      const started = audio.play();
      if (started && typeof started.catch === 'function') {
        started.catch((error) => done(reject, error));
      }
    });
  }

  /**
   * createGeminiTts({ apiKey, voice, model, baseUrl, languageCode,
   *                   fetchImpl, playAudio, timeoutMs })
   * apiKey/voice/model podem ser função (lidos a cada fala).
   * speak(texto) -> Promise<{ via: 'gemini', voice, wavBytes }>
   *   lança erro com .status (HTTP) ou .code ('no-key'|'network'|'timeout'|'empty')
   *   para quem chama cair na voz do navegador.
   */
  function createGeminiTts(options) {
    const opts = options || {};
    const read = (value) => (typeof value === 'function' ? value() : value);
    const readKey = () => String(read(opts.apiKey) || '').trim();
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;

    function configured() {
      return readKey().length > 0;
    }

    async function synthesize(text) {
      const clean = String(text || '').trim();
      if (!clean) throw ttsError('texto vazio para falar', { code: 'empty' });
      const apiKey = readKey();
      if (!apiKey) throw ttsError('chave Gemini não configurada', { code: 'no-key' });
      const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
      if (!fetchImpl) throw ttsError('fetch indisponível neste ambiente', { code: 'network' });
      const model = String(read(opts.model) || DEFAULT_TTS_MODEL).trim() || DEFAULT_TTS_MODEL;
      const voice = String(read(opts.voice) || DEFAULT_TTS_VOICE).trim() || DEFAULT_TTS_VOICE;
      const baseUrl = String(read(opts.baseUrl) || DEFAULT_TTS_BASE_URL).trim().replace(/\/+$/, '')
        || DEFAULT_TTS_BASE_URL;

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      let response;
      try {
        response = await fetchImpl(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(buildTtsRequest(clean, {
            voice,
            languageCode: opts.languageCode || 'pt-BR',
          })),
          signal: controller ? controller.signal : undefined,
        });
      } catch (error) {
        if (error && error.name === 'AbortError') {
          throw ttsError('tempo esgotado esperando a voz Gemini', { code: 'timeout' });
        }
        throw ttsError('falha de rede ao falar com a voz Gemini', { code: 'network', cause: error });
      } finally {
        if (timer) clearTimeout(timer);
      }

      let data = null;
      try { data = await response.json(); } catch { data = null; }
      if (!response.ok) {
        const detail = data && data.error && data.error.message ? String(data.error.message) : '';
        throw ttsError(detail || `Gemini TTS respondeu HTTP ${response.status}`, { status: response.status });
      }
      const audio = extractAudio(data);
      if (!audio) throw ttsError('Gemini TTS não devolveu áudio', { code: 'empty' });
      return { ...audio, voice, model };
    }

    async function speak(text) {
      const audio = await synthesize(text);
      const playAudio = opts.playAudio || ((wavBytes) => playWavInBrowser(wavBytes, opts.env));
      await playAudio(audio.wavBytes, audio);
      return { via: 'gemini', voice: audio.voice, wavBytes: audio.wavBytes };
    }

    return { configured, synthesize, speak };
  }

  /** Mensagem clara em português para falha da voz Gemini (fallback é do chamador). */
  function geminiTtsErrorMessage(error) {
    const status = error && error.status;
    if (status === 401 || status === 403) return 'A voz Gemini recusou a chave; usando a voz do navegador.';
    if (status === 402 || status === 429) return 'A voz Gemini bateu no limite gratuito; usando a voz do navegador.';
    if (status === 404) return 'Modelo/voz Gemini não encontrado; usando a voz do navegador.';
    if (error && error.code === 'no-key') return 'Sem chave Gemini para a voz; usando a voz do navegador.';
    return 'A voz Gemini não respondeu; usando a voz do navegador.';
  }

  const api = {
    createGeminiTts,
    buildTtsRequest,
    parseAudioMimeType,
    pcmToWav,
    extractAudio,
    base64ToBytes,
    bytesToBase64,
    playWavInBrowser,
    geminiTtsErrorMessage,
    DEFAULT_TTS_MODEL,
    DEFAULT_TTS_VOICE,
    DEFAULT_TTS_BASE_URL,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HeyJarvisGeminiTts = api;
})();
