'use strict';

/**
 * Adaptador de voz — implementação imediata com Web Speech API.
 *
 * Interface (o contrato que qualquer implementação futura deve cumprir):
 *   const voice = createVoiceController({
 *     onCommand(textoLimpo, transcricaoOriginal),
 *     onWakeWord(),            // chamado detectado sem comando ainda
 *     onState(estado, rotulo), // idle|listening|wake-listening|thinking|speaking|error
 *     onTranscript(texto, final),
 *     onError(mensagemClara, codigo),
 *   }, { lang: 'pt-BR', sensitivity: 'media' });
 *   voice.supported()          -> { stt: bool, tts: bool }
 *   voice.startPushToTalk()    -> ouve um comando (botão / Ctrl+Espaço)
 *   voice.setWakeListening(on) -> escuta contínua pelo chamado, se possível
 *   voice.stop()
 *   voice.speak(texto)         -> fala: camada externa opcional
 *                                 (options.speakImpl, ex.: Gemini TTS) com
 *                                 fallback automático p/ TTS pt-BR do navegador
 *   voice.cancelSpeech()
 *   voice.setThinking()        -> o app avisa que está processando
 *
 * PONTO DE TROCA (app desktop/mobile empacotado): substituir este arquivo
 * por um adaptador sherpa-onnx (Apache-2.0) — KWS para o chamado, VAD,
 * STT e TTS locais em Windows/Android/iOS — mantendo exatamente esta
 * interface e o núcleo puro de src/core/voice.js. Nada acima desta camada
 * (pílula, comandos, cérebro na nuvem) precisa mudar.
 *
 * Limites honestos da Web Speech API:
 * - Reconhecimento existe no Chrome/Edge (desktop e Android); no Safari/
 *   iOS e no Firefox pode não existir — tratamos com mensagem clara.
 * - No Chrome, o STT é processado em servidor do navegador (precisa de
 *   internet). A percepção 100% local chega com o sherpa-onnx.
 * - Escuta contínua depende de permissão de microfone e o navegador pode
 *   encerrar sessões; reiniciamos quando é seguro (core/voice.js decide).
 */

(function (global) {
  const core = (typeof module !== 'undefined' && module.exports)
    ? require('../core/voice')
    : global.HeyJarvisVoiceCore;

  function createVoiceController(callbacks, options, env) {
    const cb = callbacks || {};
    const opts = Object.assign({ lang: 'pt-BR', sensitivity: 'media' }, options || {});
    const scope = env || (typeof window !== 'undefined' ? window : {});
    const Recognition = scope.SpeechRecognition || scope.webkitSpeechRecognition || null;
    const synthesis = scope.speechSynthesis || null;
    const Utterance = scope.SpeechSynthesisUtterance || null;

    const machine = core.createVoiceMachine('idle');
    let speechToken = 0; // invalida fala externa cancelada/atrasada
    let recognition = null;
    let mode = null; // 'push' | 'wake'
    let wakeEnabled = false;
    let userStopped = false;
    let restartTimer = null;

    function setState(next) {
      if (machine.transition(next) && cb.onState) {
        cb.onState(machine.state, core.STATE_LABELS[machine.state]);
      }
      return machine.state;
    }

    function fail(code) {
      setState('error');
      if (cb.onError) cb.onError(core.voiceErrorMessage(code), code);
    }

    function supported() {
      return { stt: Boolean(Recognition), tts: Boolean(synthesis && Utterance) };
    }

    function stopRecognition() {
      if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
      if (recognition) {
        const rec = recognition;
        recognition = null;
        try { rec.onresult = rec.onerror = rec.onend = null; rec.stop(); } catch (e) { /* já parado */ }
      }
    }

    function scheduleWakeRestart(errorCode) {
      if (!core.shouldRestartWakeListening({ enabled: wakeEnabled, errorCode, userStopped })) return;
      restartTimer = setTimeout(() => { if (wakeEnabled && !recognition) startSession('wake'); }, 400);
    }

    function handleTranscript(transcript, isFinal) {
      if (cb.onTranscript) cb.onTranscript(transcript, isFinal);
      if (!isFinal) return;

      if (mode === 'wake') {
        const hit = core.detectWakeWord(transcript, { sensitivity: opts.sensitivity, anywhere: true });
        if (!hit.detected) return; // conversa ambiente: ignora e continua escutando
        if (hit.command) {
          setState('thinking');
          if (cb.onCommand) cb.onCommand(hit.command, transcript);
        } else {
          // Só o chamado: acorda e ouve o comando em seguida.
          if (cb.onWakeWord) cb.onWakeWord();
          stopRecognition();
          startSession('push');
        }
        return;
      }

      // push-to-talk: o chamado é opcional; limpa se vier junto.
      const command = core.cleanCommand(transcript, { sensitivity: opts.sensitivity });
      if (!command) {
        if (cb.onWakeWord) cb.onWakeWord();
        setState('listening');
        return;
      }
      setState('thinking');
      if (cb.onCommand) cb.onCommand(command, transcript);
    }

    function startSession(nextMode) {
      if (!Recognition) { fail('unsupported'); return false; }
      stopRecognition();
      userStopped = false;
      mode = nextMode;
      const rec = new Recognition();
      recognition = rec;
      rec.lang = opts.lang;
      rec.interimResults = true;
      rec.continuous = nextMode === 'wake';
      rec.maxAlternatives = 1;

      rec.onresult = (event) => {
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          handleTranscript(result[0].transcript, result.isFinal);
        }
      };
      rec.onerror = (event) => {
        const code = (event && event.error) || 'unknown';
        recognition = null;
        if (mode === 'wake' && core.shouldRestartWakeListening({ enabled: wakeEnabled, errorCode: code, userStopped })) {
          scheduleWakeRestart(code);
          return;
        }
        if (code !== 'aborted') fail(code);
      };
      rec.onend = () => {
        const wasMode = mode;
        recognition = null;
        if (wasMode === 'wake' && wakeEnabled && !userStopped) { scheduleWakeRestart(null); return; }
        if (machine.state === 'listening') setState(wakeEnabled ? 'wake-listening' : 'idle');
        if (wasMode === 'push' && wakeEnabled && !userStopped) scheduleWakeRestart(null);
      };

      try {
        rec.start();
      } catch (e) {
        recognition = null;
        fail('aborted');
        return false;
      }
      setState(nextMode === 'wake' ? 'wake-listening' : 'listening');
      return true;
    }

    function startPushToTalk() {
      cancelSpeech();
      return startSession('push');
    }

    function setWakeListening(on) {
      wakeEnabled = Boolean(on);
      if (wakeEnabled) {
        if (!Recognition) { wakeEnabled = false; fail('unsupported'); return false; }
        return startSession('wake');
      }
      userStopped = true;
      stopRecognition();
      if (machine.state === 'wake-listening' || machine.state === 'listening') setState('idle');
      return true;
    }

    function stop() {
      userStopped = true;
      wakeEnabled = false;
      stopRecognition();
      cancelSpeech();
      setState('idle');
    }

    function speak(text) {
      const clean = String(text || '').trim();
      if (!clean) return false;
      // Camada de fala externa trocável (ex.: Gemini TTS, voz "Fola"):
      // se falhar, estiver sem chave ou demorar, cai na voz do navegador.
      if (typeof opts.speakImpl === 'function') {
        cancelSpeech();
        const token = ++speechToken;
        setState('speaking');
        return Promise.resolve()
          .then(() => opts.speakImpl(clean))
          .then((result) => {
            if (token !== speechToken) return false; // cancelada no meio
            if (result === false) throw new Error('camada de fala externa indisponível');
            if (machine.state === 'speaking') setState(wakeEnabled ? 'wake-listening' : 'idle');
            if (wakeEnabled && !recognition && !userStopped) scheduleWakeRestart(null);
            return true;
          })
          .catch((error) => {
            if (token !== speechToken) return false;
            if (cb.onSpeechFallback) cb.onSpeechFallback(error);
            return speakWithBrowser(clean);
          });
      }
      return speakWithBrowser(clean);
    }

    function speakWithBrowser(clean) {
      if (!synthesis || !Utterance) {
        // Sem TTS: silêncio aqui de propósito — a resposta já está na tela
        // e um erro a cada fala sobrescreveria a resposta. Quem chama pode
        // consultar supported().tts e avisar uma única vez.
        return false;
      }
      cancelSpeech();
      const utterance = new Utterance(clean);
      utterance.lang = opts.lang;
      const voice = core.choosePtBrVoice(synthesis.getVoices ? synthesis.getVoices() : []);
      if (voice) utterance.voice = voice;
      utterance.onstart = () => setState('speaking');
      utterance.onend = utterance.onerror = () => {
        if (machine.state === 'speaking') setState(wakeEnabled ? 'wake-listening' : 'idle');
        if (wakeEnabled && !recognition && !userStopped) scheduleWakeRestart(null);
      };
      setState('speaking');
      synthesis.speak(utterance);
      return true;
    }

    function cancelSpeech() {
      speechToken += 1;
      if (typeof opts.cancelSpeakImpl === 'function') {
        try { opts.cancelSpeakImpl(); } catch (e) { /* sem fala externa ativa */ }
      }
      if (synthesis && synthesis.cancel) {
        try { synthesis.cancel(); } catch (e) { /* sem fala ativa */ }
      }
    }

    return {
      supported,
      startPushToTalk,
      setWakeListening,
      stop,
      speak,
      cancelSpeech,
      setThinking: () => setState('thinking'),
      setIdle: () => setState(wakeEnabled ? 'wake-listening' : 'idle'),
      get state() { return machine.state; },
      get wakeListening() { return wakeEnabled; },
    };
  }

  const api = { createVoiceController };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.HeyJarvisVoice = api;
})(typeof window !== 'undefined' ? window : null);
