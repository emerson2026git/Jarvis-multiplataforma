'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const cloud = require('../src/core/cloud-provider');
const geminiTts = require('../src/core/gemini-tts');
const { createVoiceController } = require('../src/renderer/voice');

/* ---------- Preset Gemini gratuito (cérebro) ---------- */

test('preset Gemini monta a requisição certa (endpoint compatível + Flash-Lite)', async () => {
  const seen = [];
  const provider = cloud.createCloudProvider({
    apiKey: 'chave-de-teste',
    preset: 'gemini',
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: 'Olá do Gemini.' } }] }),
      };
    },
  });
  const r = await provider.complete({ messages: [{ role: 'user', content: 'oi' }] });
  assert.equal(r.text, 'Olá do Gemini.');
  assert.equal(seen[0].url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer chave-de-teste');
  assert.equal(JSON.parse(seen[0].init.body).model, 'gemini-3.5-flash-lite');
});

test('seletor de provedor: presets e modelos por preset, OpenAI preservado', () => {
  assert.deepEqual(cloud.PROVIDER_PRESETS.map((p) => p.id), ['gemini', 'openai']);
  assert.equal(cloud.getPreset('gemini').label, 'Gemini gratuito (AI Studio)');
  assert.equal(cloud.modelOptionsFor('gemini')[0].id, 'gemini-3.5-flash-lite');
  assert.equal(cloud.modelOptionsFor('openai')[0].id, 'gpt-6-luna');
  assert.equal(cloud.MODEL_OPTIONS[0].id, 'gpt-6-luna'); // compat com o HTML antigo
});

test('preset pode trocar via função e modelo explícito vence o preset', async () => {
  const settings = { preset: 'gemini', model: '' };
  const urls = [];
  const provider = cloud.createCloudProvider({
    apiKey: 'x',
    preset: () => settings.preset,
    model: () => settings.model,
    fetchImpl: async (url, init) => {
      urls.push(url);
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.parse(init.body).model } }] }),
      };
    },
  });
  assert.equal((await provider.complete({ messages: [] })).text, 'gemini-3.5-flash-lite');
  settings.preset = 'openai';
  assert.equal((await provider.complete({ messages: [] })).text, 'gpt-6-luna');
  assert.match(urls[1], /api\.openai\.com/);
  settings.preset = 'gemini';
  settings.model = 'gemini-3.8-flash';
  assert.equal((await provider.complete({ messages: [] })).text, 'gemini-3.8-flash');
});

/* ---------- Voz Gemini TTS ---------- */

function fakeTtsFetch(seen, behavior) {
  return async (url, init) => {
    seen.push({ url, init });
    if (behavior) return behavior(url, init);
    // PCM 16-bit cru, como a API devolve (audio/L16;rate=24000)
    const pcm = Buffer.from([0, 0, 255, 127, 0, 128, 100, 0]);
    return {
      ok: true, status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }],
          },
        }],
      }),
    };
  };
}

test('TTS Gemini monta a chamada do código do usuário (modelo, AUDIO, voz Fola)', async () => {
  const seen = [];
  const played = [];
  const tts = geminiTts.createGeminiTts({
    apiKey: 'chave-de-teste',
    fetchImpl: fakeTtsFetch(seen),
    playAudio: async (wavBytes) => { played.push(wavBytes); },
  });
  assert.equal(tts.configured(), true);
  const r = await tts.speak('Boa noite, Maria.');
  assert.equal(r.via, 'gemini');
  assert.equal(r.voice, 'Fola');
  assert.equal(
    seen[0].url,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent',
  );
  assert.equal(seen[0].init.headers['x-goog-api-key'], 'chave-de-teste');
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.contents[0].parts[0].text, 'Boa noite, Maria.');
  assert.deepEqual(body.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Fola');
  assert.equal(body.generationConfig.speechConfig.languageCode, 'pt-BR');
  // Tocou WAV válido: cabeçalho RIFF + PCM original.
  assert.equal(played.length, 1);
  assert.equal(Buffer.from(played[0].subarray(0, 4)).toString(), 'RIFF');
  assert.equal(Buffer.from(played[0].subarray(36, 40)).toString(), 'data');
  assert.equal(played[0].length, 44 + 8);
});

test('voz configurável e PCM→WAV respeita rate/bits do mimeType', async () => {
  const wav = geminiTts.pcmToWav(new Uint8Array([1, 2, 3, 4]), 'audio/L16;codec=pcm;rate=16000');
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(34, true), 16);
  assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4]);

  const seen = [];
  const tts = geminiTts.createGeminiTts({
    apiKey: 'x', voice: () => 'Kore',
    fetchImpl: fakeTtsFetch(seen), playAudio: async () => {},
  });
  await tts.speak('oi');
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
});

test('TTS sem chave, erro HTTP e resposta sem áudio lançam erro traduzível', async () => {
  const semChave = geminiTts.createGeminiTts({ apiKey: '  ' });
  assert.equal(semChave.configured(), false);
  await assert.rejects(semChave.speak('oi'), (e) => e.code === 'no-key');
  assert.match(geminiTts.geminiTtsErrorMessage({ code: 'no-key' }), /voz do navegador/);

  const limite = geminiTts.createGeminiTts({
    apiKey: 'x',
    fetchImpl: async () => ({
      ok: false, status: 429,
      json: async () => ({ error: { message: 'quota' } }),
    }),
  });
  await assert.rejects(limite.speak('oi'), (e) => e.status === 429);
  assert.match(geminiTts.geminiTtsErrorMessage({ status: 429 }), /limite gratuito/);
  assert.match(geminiTts.geminiTtsErrorMessage({ status: 401 }), /recusou a chave/);

  const vazio = geminiTts.createGeminiTts({
    apiKey: 'x',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates: [] }) }),
  });
  await assert.rejects(vazio.speak('oi'), (e) => e.code === 'empty');

  const offline = geminiTts.createGeminiTts({
    apiKey: 'x',
    fetchImpl: async () => { throw new TypeError('fetch failed'); },
  });
  await assert.rejects(offline.speak('oi'), (e) => e.code === 'network');
});

/* ---------- Fallback na camada de voz ---------- */

function fakeBrowserEnv(spoken) {
  class FakeUtterance { constructor(text) { this.text = text; } }
  return {
    SpeechSynthesisUtterance: FakeUtterance,
    speechSynthesis: {
      getVoices: () => [{ lang: 'pt-BR', name: 'Voz BR' }],
      speak: (u) => { spoken.push(u.text); if (u.onend) u.onend(); },
      cancel: () => {},
    },
  };
}

test('fala externa (Gemini) tem prioridade e não usa a voz do navegador', async () => {
  const spoken = [];
  const external = [];
  const voice = createVoiceController({}, {
    speakImpl: async (text) => { external.push(text); return true; },
  }, fakeBrowserEnv(spoken));
  assert.equal(await voice.speak('resposta'), true);
  assert.deepEqual(external, ['resposta']);
  assert.deepEqual(spoken, []);
});

test('se a voz Gemini falhar, cai automaticamente na voz do navegador', async () => {
  const spoken = [];
  const fallbacks = [];
  const voice = createVoiceController(
    { onSpeechFallback: (e) => fallbacks.push(e.status) },
    { speakImpl: async () => { throw Object.assign(new Error('quota'), { status: 429 }); } },
    fakeBrowserEnv(spoken),
  );
  assert.equal(await voice.speak('resposta de reserva'), true);
  assert.deepEqual(spoken, ['resposta de reserva']);
  assert.deepEqual(fallbacks, [429]);
});

test('sem camada externa, speak segue como antes (voz do navegador)', () => {
  const spoken = [];
  const voice = createVoiceController({}, {}, fakeBrowserEnv(spoken));
  assert.equal(voice.speak('direto'), true);
  assert.deepEqual(spoken, ['direto']);
});
