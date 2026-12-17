/** Diana's ElevenLabs question voice: mocked only, no live API spend. */
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const voice = require('../src/services/ai/dianaVoice');

let speech;
before(async () => { speech = await import('../../src/app/lib/speech.ts'); });
beforeEach(() => {
  voice.resetDianaVoiceStateForTests();
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.ELEVENLABS_DIANA_VOICE_ID;
  delete process.env.ELEVENLABS_MODEL_ID;
});

function configure() {
  process.env.ELEVENLABS_API_KEY = 'test-key-not-real';
  process.env.ELEVENLABS_DIANA_VOICE_ID = 'test-voice';
}
function audioResponse(bytes = [1, 2, 3]) {
  return {
    ok: true,
    headers: { get: () => 'audio/mpeg' },
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  };
}

test('missing config is a clean 503 and never calls ElevenLabs', async () => {
  let calls = 0;
  await assert.rejects(
    voice.synthesizeQuestion('How much?', 'u1', { fetch: async () => { calls += 1; } }),
    (err) => err.statusCode === 503 && err.code === 'DIANA_VOICE_NOT_CONFIGURED',
  );
  assert.equal(calls, 0);
});

test('short questions only: length, links, spoken units', async () => {
  configure();
  await assert.rejects(voice.synthesizeQuestion('x'.repeat(641), 'u1'),
    (err) => err.statusCode === 422);
  await assert.rejects(voice.synthesizeQuestion('See https://example.com?', 'u1'),
    (err) => err.statusCode === 422);
  assert.equal(voice.cleanSpokenText('Was it **30g** or 2 tbsp?'),
    'Was it 30 grams or 2 tablespoons?');
  assert.equal(speech.cleanSpokenText('Was it **30g**?'), 'Was it 30 grams?');
});

test('backend call: Diana voice, Flash model, key header only, cache', async () => {
  configure();
  const calls = [];
  const fetch = async (url, options) => { calls.push({ url, options }); return audioResponse(); };
  const first = await voice.synthesizeQuestion('How much peanut butter?', 'u1', { fetch });
  const second = await voice.synthesizeQuestion('How much peanut butter?', 'u1', { fetch });
  assert.equal(calls.length, 1);
  assert.equal(second.cached, true);
  assert.deepEqual([...first.audio], [1, 2, 3]);
  assert.match(calls[0].url, /api\.elevenlabs\.io\/v1\/text-to-speech\/test-voice/);
  assert.equal(calls[0].options.headers['xi-api-key'], 'test-key-not-real');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.model_id, 'eleven_flash_v2_5');
  assert.equal(body.text, 'How much peanut butter?');
  assert.equal(body.language_code, 'en');
  // Jake: chill, Spanish accent, calm, smooth. Flash has no
  // voice prompt, so this is settings, not stage directions.
  assert.deepEqual(body.voice_settings, {
    stability: 0.70, similarity_boost: 0.88, style: 0.15,
    use_speaker_boost: true, speed: 0.97,
  });
  assert.doesNotMatch(calls[0].url, /test-key/);
});

test('audio tags never reach Flash; v3/v4 override gets supported fields only', async () => {
  configure();
  assert.equal(voice.cleanSpokenText('[chill] Perfecto, how many eggs?'),
    'Perfecto, how many eggs?');
  assert.equal(speech.cleanSpokenText('[calm] Vamos?'), 'Vamos?');
  assert.deepEqual(voice.voiceSettingsForModel('eleven_v3'), { stability: 0.70 });
  assert.deepEqual(voice.voiceSettingsForModel('eleven_v4_turbo'), { stability: 0.70 });
  process.env.ELEVENLABS_MODEL_ID = 'eleven_v3';
  const calls = [];
  await voice.synthesizeQuestion('How many eggs?', 'u2', {
    fetch: async (url, options) => { calls.push({ url, options }); return audioResponse(); },
  });
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.language_code, undefined);
  assert.deepEqual(body.voice_settings, { stability: 0.70 });
  const service = fs.readFileSync(path.join(__dirname, '../src/services/aiService.js'), 'utf8');
  assert.match(service, /chill, calm, smooth/);
  assert.doesNotMatch(service, /energetic, fast|calm, slow|unhurried/);
  assert.match(service, /flowing sentences/);
  assert.match(service, /at most one small Spanish word/);
  assert.match(service, /no bracketed tags/);
  const tts = fs.readFileSync(path.join(__dirname, '../src/services/ai/dianaVoice.js'), 'utf8');
  assert.match(tts, /VOICE_TUNING_VERSION.*JSON\.stringify\(voiceSettings\)/s);
});

test('upstream failure and per-user rate limit fall back cleanly', async () => {
  configure();
  await assert.rejects(
    voice.synthesizeQuestion('How much?', 'bad', { fetch: async () => ({ ok: false }) }),
    (err) => err.statusCode === 502 && !/test-key/.test(err.message),
  );
  const fetch = async () => audioResponse();
  for (let i = 0; i < voice.RATE_LIMIT; i += 1) {
    await voice.synthesizeQuestion(`Question ${i}?`, 'busy', { fetch });
  }
  await assert.rejects(voice.synthesizeQuestion('One more?', 'busy', { fetch }),
    (err) => err.statusCode === 429);
});

test('route is behind auth and entitlement, key never in frontend', () => {
  const routes = fs.readFileSync(path.join(__dirname, '../src/routes/aiRoutes.js'), 'utf8');
  assert.ok(routes.indexOf('router.use(protect)') < routes.indexOf("'/question-voice'"));
  assert.ok(routes.indexOf('router.use(requireEntitlement)') < routes.indexOf("'/question-voice'"));
  const front = ['../../src/app/components/log-food/VoiceDescribe.tsx',
    '../../src/app/services/aiService.ts', '../../src/app/lib/speech.ts']
    .map((file) => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n');
  assert.doesNotMatch(front, /ELEVENLABS_API_KEY|xi-api-key/);
  assert.match(front, /aiService\.questionVoice/);
  assert.match(front, /fallback\(code\)/);
});

test('browser fallback ranks natural voices over robotic defaults', () => {
  assert.equal(speech.pickBrowserVoice([
    { name: 'Fred', lang: 'en-US', default: true },
    { name: 'Samantha', lang: 'en-US' },
    { name: 'Ava (Premium)', lang: 'en-US' },
  ]).name, 'Ava (Premium)');
  assert.equal(speech.pickBrowserVoice([
    { name: 'eSpeak English', lang: 'en-US', default: true },
    { name: 'Google US English', lang: 'en-US' },
  ]).name, 'Google US English');
  assert.equal(speech.pickBrowserVoice([{ name: 'Paulina', lang: 'es-MX' }]), null);
});

test('async voiceschanged is warmed before the question', () => {
  let voices = [];
  let listener;
  const spoken = [];
  const win = {
    speechSynthesis: {
      getVoices: () => voices,
      addEventListener: (_type, fn) => { listener = fn; },
      cancel: () => {}, speak: (u) => spoken.push(u),
    },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
  };
  speech.warmBrowserVoices(win);
  voices = [{ name: 'Fred', lang: 'en-US' }, { name: 'Samantha', lang: 'en-US' }];
  listener();
  assert.equal(speech.speakText(win, 'How much?'), true);
  assert.equal(spoken[0].voice.name, 'Samantha');
  assert.equal(spoken[0].rate, 0.97);
});

test('Diana playback: end once, stop, blocked autoplay returns null', async () => {
  let player;
  const revoked = [];
  const win = {
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL: (u) => revoked.push(u) },
    Audio: class {
      constructor() { player = this; this.currentTime = 3; }
      async play() {}
      pause() { this.paused = true; }
    },
  };
  let ends = 0;
  const playback = await speech.playQuestionAudio(win, new Blob(['x']), () => { ends += 1; });
  player.onended(); player.onerror(); playback.stop();
  assert.equal(ends, 1);
  assert.deepEqual(revoked, ['blob:test']);

  const blocked = { ...win, Audio: class { async play() { throw new Error('blocked'); } } };
  assert.equal(await speech.playQuestionAudio(blocked, new Blob(['x'])), null);
});
