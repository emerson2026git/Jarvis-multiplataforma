'use strict';

/**
 * Ponte Android (Capacitor) — o equivalente móvel do preload do Electron.
 * Expõe o mesmo contrato `window.jarvis` que o renderer já usa, então a
 * interface, os modos (celular/carro/TV) e os núcleos são os mesmos do
 * desktop. Diferenças honestas desta casca:
 * - Estado salvo no armazenamento local do aparelho (localStorage da
 *   WebView, privado do app); sincronização continua sendo a da Fase 6.
 * - A chave de IA é colada pelo usuário em Ajustes → Inteligência e fica
 *   SÓ neste aparelho, fora do estado sincronizável, nunca em código/log.
 * - Voz: reconhecimento e fala nativos do Android via plugins Capacitor
 *   (MIT), adaptados à Web Speech API que o controlador de voz espera.
 *   Escuta contínua do chamado só com o app aberto/em primeiro plano —
 *   com a tela apagada o Android não deixa app comum ouvir sem parar.
 * - Notificações locais para timers/lembretes (permissão pedida no uso).
 */
(function () {
  const STATE_KEY = 'hey-jarvis-state-v2';
  const AI_KEY_KEY = 'hey-jarvis-ai-key';

  function coreDeps(scope) {
    if (typeof module !== 'undefined' && module.exports && typeof require === 'function') {
      return {
        productivity: require('../core/productivity'),
        integrations: require('../core/integrations'),
        car: require('../core/car'),
        tv: require('../core/tv'),
        monitor: require('../core/monitor'),
        defaultState: require('../core/default-state'),
        intents: require('../core/intents'),
        brain: require('../core/brain'),
        cloud: require('../core/cloud-provider'),
        geminiTts: require('../core/gemini-tts'),
      };
    }
    return {
      productivity: scope.HeyJarvisProductivity,
      integrations: scope.HeyJarvisIntegrations,
      car: scope.HeyJarvisCar,
      tv: scope.HeyJarvisTv,
      monitor: scope.HeyJarvisMonitor,
      defaultState: scope.HeyJarvisDefaultState,
      intents: scope.HeyJarvisIntents,
      brain: scope.HeyJarvisBrain,
      cloud: scope.HeyJarvisCloud,
      geminiTts: scope.HeyJarvisGeminiTts,
    };
  }

  function createAndroidBridge(env) {
    const scope = (env && env.scope) || (typeof window !== 'undefined' ? window : {});
    const storage = (env && env.storage) || scope.localStorage;
    const plugins = (env && env.plugins)
      || (scope.Capacitor && scope.Capacitor.Plugins) || {};
    const cores = (env && env.cores) || coreDeps(scope);
    let state = null;
    let brain = null;

    function freshState() {
      return cores.defaultState.createDefaultState({
        defaultHabits: cores.productivity.defaultHabits,
        defaultIntegrations: cores.integrations.defaultIntegrations,
        defaultCustomPanel: cores.car.defaultCustomPanel,
        defaultTvSettings: cores.tv.defaultTvSettings,
        defaultMonitorSettings: cores.monitor.defaultMonitorSettings,
      });
    }

    function normalize(next) {
      let s = cores.defaultState.deepMerge(freshState(), next || {});
      s = cores.productivity.ensureState(s);
      s.settings.integrations = cores.integrations.ensureIntegrations(s.settings.integrations);
      s.settings.car = s.settings.car || {};
      s.settings.car.custom = cores.car.normalizeCustomPanel(s.settings.car.custom);
      s.settings.tv = cores.tv.normalizeTvSettings(s.settings.tv);
      s.settings.monitor = cores.monitor.normalizeMonitorSettings(s.settings.monitor);
      if (!s.settings.sync) s.settings.sync = { url: '', token: '', deviceId: 'android' };
      if (s.settings.sync.deviceId === 'pc') s.settings.sync.deviceId = 'android';
      return s;
    }

    async function loadState() {
      if (state) return state;
      try {
        const raw = storage && storage.getItem(STATE_KEY);
        state = normalize(raw ? JSON.parse(raw) : null);
      } catch { state = normalize(null); }
      return state;
    }

    async function saveState(patch) {
      const current = await loadState();
      state = normalize(cores.defaultState.deepMerge(current, patch || {}));
      try { if (storage) storage.setItem(STATE_KEY, JSON.stringify(state)); } catch { /* cheio/indisponível: segue em memória */ }
      scheduleNotifications(state);
      return state;
    }

    function aiKey() {
      try { return (storage && storage.getItem(AI_KEY_KEY)) || ''; } catch { return ''; }
    }

    async function setAiKey(value) {
      const clean = String(value || '').trim();
      try {
        if (clean) storage.setItem(AI_KEY_KEY, clean);
        else storage.removeItem(AI_KEY_KEY);
      } catch { /* sem armazenamento: chave não persiste */ }
      return { aiKeyConfigured: Boolean(clean) };
    }

    function settings() { return (state && state.settings) || {}; }

    function getBrain() {
      if (!brain) {
        const provider = cores.cloud.createCloudProvider({
          apiKey: () => aiKey(),
          preset: () => settings().aiProvider || 'gemini',
          model: () => settings().aiModel || '',
          baseUrl: () => settings().aiBaseUrl || '',
        });
        brain = cores.brain.createBrain({
          provider,
          parseCommand: cores.intents.parseCommand,
          userName: settings().userName || '',
          assistantName: settings().assistantName || 'Jarvis',
        });
      }
      return brain;
    }

    async function askBrain(text) {
      await loadState();
      const b = getBrain();
      if (b.setMemory) b.setMemory(settings().userMemory || '');
      const result = await b.ask(String(text || ''));
      return { route: result.route, reply: result.reply, intent: result.intent };
    }

    async function warmBrain() {
      // Conexão antecipada econômica, igual ao desktop: sem chamar modelo.
      try {
        const provider = cores.cloud.createCloudProvider({
          apiKey: () => aiKey(),
          preset: () => settings().aiProvider || 'gemini',
          model: () => settings().aiModel || '',
          baseUrl: () => settings().aiBaseUrl || '',
        });
        if (provider.warmup) await provider.warmup();
      } catch { /* aquecimento é opcional */ }
      return { ok: true };
    }

    async function speakGemini(text) {
      await loadState();
      if (settings().ttsProvider !== 'gemini') return { ok: false, code: 'disabled' };
      if (!aiKey()) return { ok: false, code: 'no-key' };
      try {
        const tts = cores.geminiTts.createGeminiTts({
          apiKey: () => aiKey(),
          voice: () => settings().ttsVoice || 'Fola',
        });
        const audio = await tts.synthesize(String(text || ''));
        return {
          ok: true,
          audioBase64: cores.geminiTts.bytesToBase64(audio.wavBytes),
          mimeType: audio.mimeType,
          voice: audio.voice,
        };
      } catch (error) {
        return { ok: false, status: (error && error.status) || null, code: (error && error.code) || 'error' };
      }
    }

    async function getSystemInfo() {
      // No celular não há sensor de PC: devolve só o que o aparelho expõe,
      // sem inventar temperatura/disco (o monitor mostra indisponível).
      const nav = scope.navigator || {};
      let batteryPercent = null;
      let batteryCharging = null;
      try {
        if (nav.getBattery) {
          const battery = await nav.getBattery();
          batteryPercent = Math.round(battery.level * 100);
          batteryCharging = Boolean(battery.charging);
        }
      } catch { /* bateria não exposta */ }
      return {
        platform: 'android',
        cpuCores: nav.hardwareConcurrency || null,
        memoryTotalBytes: nav.deviceMemory ? nav.deviceMemory * 1024 * 1024 * 1024 : null,
        batteryPercent,
        batteryCharging,
        temperatureC: null,
        disks: [],
      };
    }

    let notificationSeq = 0;
    async function scheduleNotifications(nextState) {
      const plugin = plugins.LocalNotifications;
      if (!plugin || !nextState) return;
      try {
        const perm = await plugin.checkPermissions();
        if (!perm || perm.display !== 'granted') return;
        const now = Date.now();
        const items = [];
        (nextState.timers || []).forEach((t) => {
          if (t.endsAt && t.endsAt > now && !t.paused && !t.fired) {
            items.push({ id: 1000 + (notificationSeq += 1), title: 'Hey Jarvis', body: `Timer ${t.name || ''} terminou`.trim(), schedule: { at: new Date(t.endsAt) } });
          }
        });
        (nextState.reminders || []).forEach((r) => {
          if (r.at && r.at > now && !r.done) {
            items.push({ id: 1000 + (notificationSeq += 1), title: 'Hey Jarvis', body: String(r.text || 'Lembrete'), schedule: { at: new Date(r.at) } });
          }
        });
        if (items.length) await plugin.schedule({ notifications: items.slice(0, 32) });
      } catch { /* notificação é apoio; o aviso na tela continua */ }
    }

    async function requestNotificationPermission() {
      const plugin = plugins.LocalNotifications;
      if (!plugin) return { granted: false };
      try {
        const perm = await plugin.requestPermissions();
        return { granted: Boolean(perm && perm.display === 'granted') };
      } catch { return { granted: false }; }
    }

    return {
      isAndroid: true,
      parseCommand: (text) => cores.intents.parseCommand(text),
      getState: loadState,
      loadState,
      saveState,
      setExpanded: async () => ({ ok: true }),
      getSystemInfo,
      cloudStatus: async () => ({
        android: true,
        aiKeyConfigured: Boolean(aiKey()),
        ttsKeyConfigured: Boolean(aiKey()),
        ttsVoiceConfigured: false,
      }),
      getCloudConfigStatus: async () => ({
        android: true,
        aiKeyConfigured: Boolean(aiKey()),
        ttsKeyConfigured: Boolean(aiKey()),
        ttsVoiceConfigured: false,
      }),
      setAiKey,
      askBrain,
      warmBrain,
      speakGemini,
      requestNotificationPermission,
      onPushToTalk: () => {},
    };
  }

  /**
   * Adapta os plugins nativos de voz à Web Speech API esperada por
   * src/renderer/voice.js. Só instala o que estiver faltando na WebView.
   */
  function installNativeVoice(scope, plugins) {
    const speech = plugins && plugins.SpeechRecognition;
    if (speech && !scope.SpeechRecognition && !scope.webkitSpeechRecognition) {
      scope.SpeechRecognition = class NativeRecognition {
        constructor() {
          this.lang = 'pt-BR';
          this.interimResults = true;
          this.continuous = false;
          this.maxAlternatives = 1;
          this.onresult = null;
          this.onerror = null;
          this.onend = null;
          this._listener = null;
          this._stopped = false;
        }

        _emit(transcript, isFinal) {
          if (!this.onresult || !transcript) return;
          const result = [{ transcript, confidence: 1 }];
          result.isFinal = isFinal;
          this.onresult({ resultIndex: 0, results: [result] });
        }

        async start() {
          this._stopped = false;
          try {
            const perm = await speech.requestPermissions();
            if (perm && perm.speechRecognition && perm.speechRecognition !== 'granted') {
              if (this.onerror) this.onerror({ error: 'not-allowed' });
              if (this.onend) this.onend();
              return;
            }
            if (speech.addListener) {
              this._listener = await speech.addListener('partialResults', (data) => {
                const matches = (data && data.matches) || [];
                if (matches[0]) this._emit(matches[0], false);
              });
            }
            const result = await speech.start({
              language: this.lang,
              maxResults: 1,
              prompt: 'Hey Jarvis está ouvindo',
              partialResults: true,
              popup: false,
            });
            const matches = (result && result.matches) || [];
            if (!this._stopped && matches[0]) this._emit(matches[0], true);
          } catch (error) {
            if (!this._stopped && this.onerror) {
              const message = String((error && error.message) || error || '');
              this.onerror({ error: /permission|denied/i.test(message) ? 'not-allowed' : 'no-speech' });
            }
          } finally {
            if (this._listener && this._listener.remove) {
              try { await this._listener.remove(); } catch { /* já removido */ }
            }
            this._listener = null;
            if (this.onend) this.onend();
          }
        }

        stop() {
          this._stopped = true;
          if (speech.stop) speech.stop().catch(() => {});
        }

        abort() { this.stop(); }
      };
    }

    const tts = plugins && plugins.TextToSpeech;
    if (tts && !scope.speechSynthesis) {
      scope.SpeechSynthesisUtterance = class NativeUtterance {
        constructor(text) {
          this.text = text;
          this.lang = 'pt-BR';
          this.voice = null;
          this.onstart = null;
          this.onend = null;
          this.onerror = null;
        }
      };
      scope.speechSynthesis = {
        getVoices: () => [{ name: 'Android pt-BR', lang: 'pt-BR', default: true }],
        speak: (utterance) => {
          if (utterance.onstart) utterance.onstart();
          tts.speak({ text: utterance.text, lang: utterance.lang || 'pt-BR', rate: 1.0, pitch: 1.0, volume: 1.0 })
            .then(() => { if (utterance.onend) utterance.onend(); })
            .catch(() => { if (utterance.onerror) utterance.onerror(); });
        },
        cancel: () => { if (tts.stop) tts.stop().catch(() => {}); },
      };
    }
  }

  const api = { createAndroidBridge, installNativeVoice };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof window !== 'undefined' && !window.jarvis) {
    const plugins = (window.Capacitor && window.Capacitor.Plugins) || {};
    installNativeVoice(window, plugins);
    window.jarvis = createAndroidBridge({ scope: window, plugins });
  }
})();
