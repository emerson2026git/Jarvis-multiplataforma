'use strict';

/**
 * Mídia e sistema do Hey Jarvis (Fase 4) — núcleo com rede injetável.
 *
 * Clima (Open-Meteo, open source, sem chave), notícias (RSS público, sem
 * chave), cotação (AwesomeAPI, sem chave), camada de música trocável
 * (Spotify preparado, sem credenciais nesta fase) e descrição falável do
 * diagnóstico do sistema. Toda chamada de rede recebe `fetchImpl`
 * injetável: no app/HTML é o fetch do ambiente; nos testes é um fetch
 * falso, sem rede de verdade. Sem internet, cada função devolve uma
 * mensagem clara em português em vez de quebrar.
 *
 * O mesmo arquivo roda no app (Electron), é embutido no HTML único
 * testável e é testado com `node --test`.
 */
// IIFE: no HTML único todos os núcleos dividem o escopo global.
(function () {
  'use strict';

  const SOURCES = {
    weather: {
      name: 'Open-Meteo',
      geocodingUrl: 'https://geocoding-api.open-meteo.com/v1/search',
      forecastUrl: 'https://api.open-meteo.com/v1/forecast',
      license: 'Dados CC BY 4.0; servidor open source AGPL-3.0; gratuito para uso pessoal/não comercial, sem chave',
    },
    currency: {
      name: 'AwesomeAPI Economia',
      url: 'https://economia.awesomeapi.com.br/json/last',
      license: 'Endpoint público gratuito sem chave (cache de ~1 min sem token)',
    },
    news: [
      { id: 'g1', label: 'G1 (Globo)', url: 'https://g1.globo.com/rss/g1/' },
      { id: 'agencia-brasil', label: 'Agência Brasil (EBC)', url: 'https://agenciabrasil.ebc.com.br/rss/ultimasnoticias/feed.xml' },
      { id: 'uol', label: 'UOL Notícias', url: 'https://rss.uol.com.br/noticias.xml' },
    ],
  };

  const OFFLINE = {
    weather: 'Não consegui ver o clima agora — parece que estou sem internet. Os comandos locais continuam funcionando.',
    news: 'Não consegui buscar as notícias agora — parece que estou sem internet. Os comandos locais continuam funcionando.',
    currency: 'Não consegui ver a cotação agora — parece que estou sem internet. Os comandos locais continuam funcionando.',
  };

  function getFetch(fetchImpl) {
    if (typeof fetchImpl === 'function') return fetchImpl;
    if (typeof fetch === 'function') return fetch;
    return null;
  }

  async function fetchJson(fetchImpl, url) {
    const f = getFetch(fetchImpl);
    if (!f) throw new Error('sem fetch neste ambiente');
    const res = await f(url);
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'sem resposta'}`);
    return res.json();
  }

  async function fetchText(fetchImpl, url) {
    const f = getFetch(fetchImpl);
    if (!f) throw new Error('sem fetch neste ambiente');
    const res = await f(url);
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'sem resposta'}`);
    return res.text();
  }

  const round1 = (n) => Math.round(Number(n) * 10) / 10;
  const fmtTemp = (n) => `${Math.round(Number(n))}°`;
  const fmtMoney = (n) => Number(n).toLocaleString('pt-BR', {
    style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2,
  });

  /* ---------------- Clima (Open-Meteo) ---------------- */

  // Códigos WMO de tempo usados pelo Open-Meteo.
  const WEATHER_CODES = {
    0: 'céu limpo', 1: 'quase limpo', 2: 'parcialmente nublado', 3: 'nublado',
    45: 'neblina', 48: 'neblina com geada',
    51: 'garoa fraca', 53: 'garoa', 55: 'garoa forte',
    56: 'garoa gelada', 57: 'garoa gelada forte',
    61: 'chuva fraca', 63: 'chuva', 65: 'chuva forte',
    66: 'chuva gelada', 67: 'chuva gelada forte',
    71: 'neve fraca', 73: 'neve', 75: 'neve forte', 77: 'grãos de neve',
    80: 'pancadas de chuva fracas', 81: 'pancadas de chuva', 82: 'pancadas de chuva fortes',
    85: 'pancadas de neve', 86: 'pancadas de neve fortes',
    95: 'trovoada', 96: 'trovoada com granizo', 99: 'trovoada com granizo forte',
  };
  const RAIN_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);

  function weatherDescription(code) {
    return WEATHER_CODES[code] || 'tempo instável';
  }

  async function geocodeCity(city, fetchImpl) {
    const url = `${SOURCES.weather.geocodingUrl}?name=${encodeURIComponent(city)}&count=1&language=pt&format=json`;
    const data = await fetchJson(fetchImpl, url);
    const hit = data && Array.isArray(data.results) ? data.results[0] : null;
    if (!hit) return null;
    return {
      name: hit.name,
      region: hit.admin1 || '',
      country: hit.country || '',
      latitude: hit.latitude,
      longitude: hit.longitude,
    };
  }

  /**
   * Clima de uma cidade: agora + hoje + amanhã.
   * Retorna { ok, reply, place, current, today, tomorrow } — reply já é a
   * frase falável; ok=false traz a explicação (sem internet/cidade não achada).
   */
  async function getWeather(options) {
    const opts = options || {};
    const city = String(opts.city || 'São Paulo').trim() || 'São Paulo';
    const dayOffset = opts.dayOffset === 1 ? 1 : 0; // 0 hoje, 1 amanhã
    try {
      const place = opts.place || await geocodeCity(city, opts.fetchImpl);
      if (!place) {
        return {
          ok: false, place: null,
          reply: `Não achei a cidade "${city}". Confere o nome ou troca a cidade do clima nos Ajustes.`,
        };
      }
      const params = new URLSearchParams({
        latitude: String(place.latitude),
        longitude: String(place.longitude),
        current: 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
        timezone: 'auto',
        forecast_days: '2',
      });
      const data = await fetchJson(opts.fetchImpl, `${SOURCES.weather.forecastUrl}?${params}`);
      const current = data.current || {};
      const daily = data.daily || {};
      const day = (i) => ({
        code: (daily.weather_code || [])[i],
        max: (daily.temperature_2m_max || [])[i],
        min: (daily.temperature_2m_min || [])[i],
        rainChance: (daily.precipitation_probability_max || [])[i],
      });
      const today = day(0);
      const tomorrow = day(1);
      const label = place.region && place.region !== place.name
        ? `${place.name} (${place.region})` : place.name;
      const rainText = (d) => (d.rainChance == null ? '' : ` Chance de chuva: ${Math.round(d.rainChance)}%.`);
      let reply;
      if (dayOffset === 1) {
        const willRain = RAIN_CODES.has(tomorrow.code) || (tomorrow.rainChance || 0) >= 50;
        reply = `Amanhã em ${label}: ${weatherDescription(tomorrow.code)}, ` +
          `de ${fmtTemp(tomorrow.min)} a ${fmtTemp(tomorrow.max)}.` +
          rainText(tomorrow) +
          (willRain ? ' Melhor levar guarda-chuva. ☔' : ' Sem chuva forte no radar.');
      } else {
        reply = `Agora em ${label}: ${fmtTemp(current.temperature_2m)} e ${weatherDescription(current.weather_code)}` +
          (current.apparent_temperature != null ? `, sensação de ${fmtTemp(current.apparent_temperature)}` : '') +
          `. Hoje vai de ${fmtTemp(today.min)} a ${fmtTemp(today.max)}.` + rainText(today);
      }
      return {
        ok: true, reply, place,
        current: {
          temp: round1(current.temperature_2m),
          feelsLike: current.apparent_temperature == null ? null : round1(current.apparent_temperature),
          humidity: current.relative_humidity_2m == null ? null : Math.round(current.relative_humidity_2m),
          windKmh: current.wind_speed_10m == null ? null : round1(current.wind_speed_10m),
          code: current.weather_code,
          description: weatherDescription(current.weather_code),
        },
        today: { ...today, description: weatherDescription(today.code) },
        tomorrow: { ...tomorrow, description: weatherDescription(tomorrow.code) },
        source: SOURCES.weather.name,
      };
    } catch {
      return { ok: false, place: null, reply: OFFLINE.weather };
    }
  }

  /* ---------------- Notícias (RSS público) ---------------- */

  function decodeEntities(text) {
    return String(text || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
      .replace(/&amp;/g, '&')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Extrai manchetes de um RSS/Atom sem depender de parser XML do ambiente. */
  function parseRss(xml, limit) {
    const max = limit || 5;
    const items = [];
    const blocks = String(xml || '').match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) || [];
    for (const block of blocks) {
      const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const linkMatch = block.match(/<link[^>]*href="([^"]+)"/i) || block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
      const title = decodeEntities(titleMatch ? titleMatch[1] : '');
      if (!title) continue;
      items.push({ title, link: decodeEntities(linkMatch ? linkMatch[1] : '') });
      if (items.length >= max) break;
    }
    return items;
  }

  function newsFeedById(id) {
    return SOURCES.news.find((f) => f.id === id) || SOURCES.news[0];
  }

  /** Manchetes do dia: tenta a fonte escolhida e cai para as outras se falhar. */
  async function getNews(options) {
    const opts = options || {};
    const limit = opts.limit || 5;
    const first = newsFeedById(opts.sourceId);
    const order = [first, ...SOURCES.news.filter((f) => f.id !== first.id)];
    for (const feed of order) {
      try {
        const xml = await fetchText(opts.fetchImpl, feed.url);
        const headlines = parseRss(xml, limit);
        if (!headlines.length) continue;
        const lines = headlines.map((h, i) => `${i + 1}. ${h.title}`);
        return {
          ok: true,
          source: feed,
          headlines,
          reply: `Manchetes de agora (${feed.label}):\n${lines.join('\n')}`,
        };
      } catch {
        // tenta a próxima fonte
      }
    }
    return { ok: false, source: null, headlines: [], reply: OFFLINE.news };
  }

  /* ---------------- Cotação (AwesomeAPI) ---------------- */

  const CURRENCIES = {
    dolar: { pair: 'USD-BRL', key: 'USDBRL', label: 'dólar' },
    euro: { pair: 'EUR-BRL', key: 'EURBRL', label: 'euro' },
    libra: { pair: 'GBP-BRL', key: 'GBPBRL', label: 'libra' },
    bitcoin: { pair: 'BTC-BRL', key: 'BTCBRL', label: 'bitcoin' },
    peso: { pair: 'ARS-BRL', key: 'ARSBRL', label: 'peso argentino' },
  };

  /** Cotação de uma moeda (padrão dólar) ou o resumo dólar+euro+bitcoin. */
  async function getCurrency(options) {
    const opts = options || {};
    const wanted = opts.currency && CURRENCIES[opts.currency]
      ? [CURRENCIES[opts.currency]]
      : [CURRENCIES.dolar, CURRENCIES.euro, CURRENCIES.bitcoin];
    try {
      const pairs = wanted.map((c) => c.pair).join(',');
      const data = await fetchJson(opts.fetchImpl, `${SOURCES.currency.url}/${pairs}`);
      const quotes = wanted.map((c) => {
        const q = data[c.key] || {};
        return {
          label: c.label,
          bid: Number(q.bid),
          ask: Number(q.ask),
          pctChange: Number(q.pctChange),
        };
      }).filter((q) => Number.isFinite(q.bid) && q.bid > 0);
      if (!quotes.length) throw new Error('resposta sem cotação');
      const parts = quotes.map((q) => {
        const trend = Number.isFinite(q.pctChange) && q.pctChange !== 0
          ? ` (${q.pctChange > 0 ? 'alta' : 'queda'} de ${Math.abs(q.pctChange).toFixed(2).replace('.', ',')}% hoje)`
          : '';
        return `${q.label} a ${fmtMoney(q.bid)}${trend}`;
      });
      return {
        ok: true, quotes, source: SOURCES.currency.name,
        reply: `Cotação agora: ${parts.join('; ')}.`,
      };
    } catch {
      return { ok: false, quotes: [], reply: OFFLINE.currency };
    }
  }

  /* ---------------- Música (camada trocável) ---------------- */

  // Gosto declarado pelo usuário; usado para sugerir buscas e, quando o
  // provedor estiver conectado, para montar a fila.
  const MUSIC_TASTE = [
    'sertanejo raiz', 'sertanejo universitário', 'samba raiz', 'pagode',
    'rock', 'blues', 'country', 'house',
  ];

  const GENRE_QUERIES = {
    sertanejo: 'sertanejo raiz e universitário',
    pagode: 'pagode e samba raiz',
    samba: 'samba raiz',
    rock: 'rock clássico',
    blues: 'blues',
    country: 'country',
    house: 'house music',
  };

  function genreQuery(text) {
    const t = String(text || '').toLowerCase();
    for (const [genre, query] of Object.entries(GENRE_QUERIES)) {
      if (t.includes(genre)) return query;
    }
    return null;
  }

  /** Link de busca pública do Spotify: funciona sem login/chave. */
  function spotifySearchUrl(query) {
    return `https://open.spotify.com/search/${encodeURIComponent(query || '')}`;
  }

  /**
   * Controlador de música com provedor trocável.
   * Nesta fase o provedor Spotify está PREPARADO mas não conectado: sem
   * credenciais do usuário, play/pause/next registram a intenção, guardam
   * o estado no painel e oferecem a busca pública — sem prometer
   * reprodução real. Quando ele conectar a conta (Fase 5/integrações),
   * basta trocar `provider` por um adaptador com a mesma interface:
   * { configured, play(query), pause(), next(), previous() }.
   * Fase 5: o adaptador real é o Spotify de src/core/integrations.js
   * (OAuth PKCE); erro do provedor vira frase falável via
   * opts.describeProviderError, sem fingir que tocou.
   */
  function createMusicController(options) {
    const opts = options || {};
    const provider = opts.provider || null;
    const state = opts.state || { title: 'Nada tocando', artist: '', playing: false, query: '' };

    function describeError(error) {
      if (typeof opts.describeProviderError === 'function') return opts.describeProviderError(error);
      return 'O provedor de música não respondeu agora.';
    }

    function notConnectedReply(action, query) {
      if (action === 'play') {
        return `Preparei "${query}" para tocar. O Spotify ainda não está conectado ao Jarvis, ` +
          'então não consigo dar play de verdade — mas deixei a busca pronta no painel de Música. ' +
          'Conecta em Ajustes → Integrações que eu toco direto por voz.';
      }
      return 'O Spotify ainda não está conectado ao Jarvis, então esse controle fica só registrado no painel por enquanto.';
    }

    return {
      state,
      get configured() { return Boolean(provider && provider.configured); },
      async play(query) {
        const q = genreQuery(query) || String(query || '').trim();
        if (!q) return { ok: false, reply: 'O que você quer ouvir? Ex.: "toca sertanejo" ou "toca Henrique e Juliano".' };
        state.title = q;
        state.artist = 'Spotify';
        state.query = q;
        state.searchUrl = spotifySearchUrl(q);
        if (this.configured) {
          try {
            const nowPlaying = await provider.play(q);
            if (nowPlaying && nowPlaying.title) {
              state.title = nowPlaying.title;
              state.artist = nowPlaying.artist || 'Spotify';
            }
            state.playing = true;
            return { ok: true, reply: `Tocando "${state.title}" no Spotify. 🎵` };
          } catch (error) {
            state.playing = false;
            return { ok: false, reply: describeError(error) };
          }
        }
        state.playing = false;
        return { ok: false, needsConnection: true, searchUrl: state.searchUrl, reply: notConnectedReply('play', q) };
      },
      async control(action) {
        if (this.configured) {
          try {
            if (action === 'pause') await provider.pause();
            else if (action === 'next') await provider.next();
            else if (action === 'previous') await provider.previous();
            else await provider.play(state.query);
          } catch (error) {
            return { ok: false, reply: describeError(error) };
          }
          state.playing = action !== 'pause';
          const label = { pause: 'Música pausada.', next: 'Próxima faixa. ⏭', previous: 'Faixa anterior. ⏮', play: 'Continuando a música. ▶' }[action];
          return { ok: true, reply: label || 'Pronto.' };
        }
        if (action === 'pause') state.playing = false;
        return { ok: false, needsConnection: true, reply: notConnectedReply(action) };
      },
    };
  }

  /* ---------------- Diagnóstico do sistema (frase falável) ---------------- */

  /**
   * Monta a frase do diagnóstico a partir do que cada ambiente expõe.
   * Electron (main/system.js): CPU, núcleos, memória, disco, bateria,
   * tempo ligado. Navegador: só o que ele expõe (núcleos lógicos,
   * memória aproximada, bateria quando houver, conexão) — dito com
   * honestidade, sem inventar número.
   */
  function describeSystem(info) {
    if (!info) return 'Não consegui ler o diagnóstico agora.';
    if (info.source === 'browser') {
      const parts = [];
      if (info.cores) parts.push(`${info.cores} núcleos lógicos`);
      if (info.memoryGB) parts.push(`cerca de ${info.memoryGB} GB de memória (estimativa do navegador)`);
      if (info.batteryPercent != null) {
        parts.push(`bateria em ${info.batteryPercent}%${info.batteryCharging ? ' e carregando' : ''}`);
      }
      if (info.online != null) parts.push(info.online ? 'internet conectada' : 'sem internet');
      const base = parts.length ? `Do seu aparelho, o navegador me mostra: ${parts.join(', ')}.` : 'O navegador não expõe quase nada do aparelho.';
      return `${base} O diagnóstico completo (CPU, memória, disco) aparece no app de verdade.`;
    }
    let reply = `Seu computador: ${info.cpuModel} (${info.cpuCores} núcleos), ` +
      `${info.usedMemPercent}% da memória em uso (${info.freeMemGB} GB livres de ${info.totalMemGB} GB)`;
    if (info.diskFreeGB != null && info.diskTotalGB != null) {
      reply += `, disco com ${info.diskFreeGB} GB livres de ${info.diskTotalGB} GB`;
    }
    if (info.batteryPercent != null) {
      reply += `, bateria em ${info.batteryPercent}%${info.batteryCharging ? ' e carregando' : ''}`;
    }
    if (Array.isArray(info.loadAverage) && info.loadAverage[0] != null && info.platform !== 'win32') {
      reply += `, carga média ${info.loadAverage[0]}`;
    }
    reply += `, ligado há ${info.uptimeHours}h.`;
    if (info.usedMemPercent >= 90) reply += ' ⚠ Memória bem cheia — fechar programas pode ajudar.';
    else if (info.diskFreeGB != null && info.diskFreeGB < 5) reply += ' ⚠ Pouco espaço livre no disco.';
    else reply += ' Tudo tranquilo por aqui. ✔';
    return reply;
  }

  /** O que o navegador expõe, sem inventar: usado no HTML único. */
  async function browserSystemInfo(nav) {
    const n = nav || (typeof navigator !== 'undefined' ? navigator : null);
    if (!n) return { source: 'browser' };
    const info = {
      source: 'browser',
      cores: n.hardwareConcurrency || null,
      memoryGB: n.deviceMemory || null,
      online: typeof n.onLine === 'boolean' ? n.onLine : null,
      batteryPercent: null,
      batteryCharging: null,
    };
    if (typeof n.getBattery === 'function') {
      try {
        const battery = await n.getBattery();
        info.batteryPercent = Math.round(battery.level * 100);
        info.batteryCharging = Boolean(battery.charging);
      } catch { /* bateria não exposta neste navegador */ }
    }
    return info;
  }

  /* ---------------- Modo imersivo ---------------- */

  function immersiveClock(now) {
    const d = new Date(now || Date.now());
    const pad = (n) => String(n).padStart(2, '0');
    const date = d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
    return { time: `${pad(d.getHours())}:${pad(d.getMinutes())}`, seconds: pad(d.getSeconds()), date };
  }

  const api = {
    SOURCES, OFFLINE, MUSIC_TASTE, GENRE_QUERIES, CURRENCIES,
    weatherDescription, geocodeCity, getWeather,
    parseRss, getNews, newsFeedById,
    getCurrency,
    genreQuery, spotifySearchUrl, createMusicController,
    describeSystem, browserSystemInfo, immersiveClock,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HeyJarvisMedia = api;
})();
