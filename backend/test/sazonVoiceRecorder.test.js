/** Mic fallback: which voice path a phone gets, the recorder lifecycle
 *  (mocked MediaRecorder), and the transcription service. No DB, no AI. */
const { test, before, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { transcribeAudio, transcriptionProvider, baseMediaType, resetTranscribeStateForTests } = require('../src/services/ai/transcribe');

let speech;
before(async () => { speech = await import('../../src/app/lib/speech.ts'); });

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';

function fakeWin({ ua = IPHONE, standalone = false, recognizer = true, recorder = true } = {}) {
  const win = {
    navigator: {
      userAgent: ua, standalone,
      mediaDevices: recorder ? { getUserMedia: async () => ({ getTracks: () => [] }) } : undefined,
    },
    matchMedia: () => ({ matches: standalone }),
    setTimeout: () => 1, clearTimeout: () => {},
  };
  if (recognizer) win.webkitSpeechRecognition = class {};
  if (recorder) win.MediaRecorder = class {};
  return win;
}

test('voice mode: recorder first, including iPhone Safari tab (Jake 2026-12-16)', () => {
  // Regression: Safari tab had a recognizer, Web Speech ended without
  // results, and PR #28's recorder never engaged.
  assert.equal(speech.voiceMode(fakeWin({ standalone: false })), 'recorder');
  assert.equal(speech.voiceMode(fakeWin({ standalone: true })), 'recorder');
  assert.equal(speech.voiceMode(fakeWin({ ua: ANDROID, standalone: true })), 'recorder');
  assert.equal(speech.voiceMode(fakeWin({ recorder: false })), 'browser');
  assert.equal(speech.voiceMode(fakeWin({ recognizer: false, recorder: false })), 'none');
  assert.equal(speech.MAX_RECORD_MS, 60000);
});

test('recognizer failures that mean "try the recorder"', () => {
  for (const c of ['service-not-allowed', 'network', 'start-threw']) assert.equal(speech.recognizerUnavailable(c), true, c);
  for (const c of ['no-speech', 'not-allowed', 'aborted']) assert.equal(speech.recognizerUnavailable(c), false, c);
});

function recorderWin({ deny = null, chunks = ['abc'] } = {}) {
  const stopped = [];
  const win = fakeWin({ standalone: true });
  win.navigator.mediaDevices.getUserMedia = async () => {
    if (deny) { const e = new Error(deny); e.name = deny; throw e; }
    return { getTracks: () => [{ stop: () => stopped.push(true) }] };
  };
  win.MediaRecorder = class {
    static isTypeSupported(t) { return t === 'audio/mp4'; }
    constructor(_s, o) { this.mimeType = o?.mimeType; this.state = 'inactive'; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      for (const c of chunks) this.ondataavailable({ data: new Blob([c], { type: this.mimeType }) });
      this.onstop();
    }
  };
  return { win, stopped };
}
const tick = () => new Promise((r) => setImmediate(r));

test('recorder: one clip, mic released, iPhone-friendly mp4', async () => {
  const { win, stopped } = recorderWin();
  let audio = null; let started = false;
  const s = speech.recordOnce(win, {
    onStarted: () => { started = true; }, onAudio: (b) => { audio = b; }, onError: (m) => assert.fail(m),
  });
  await tick();
  assert.equal(started, true);
  s.stop();
  assert.equal(audio.type, 'audio/mp4');
  assert.equal(audio.size, 3);
  assert.equal(stopped.length, 1);
  assert.equal(speech.audioFileName(audio.type), 'voice.m4a');
});

test('recorder: permission denied is plain language; cancel discards', async () => {
  const denied = recorderWin({ deny: 'NotAllowedError' });
  let msg = null; let code = null;
  speech.recordOnce(denied.win, { onStarted() {}, onAudio: () => assert.fail('audio'), onError: (m, c) => { msg = m; code = c; } });
  await tick();
  assert.equal(code, 'not-allowed');
  assert.match(msg, /microphone is blocked/i);

  const { win, stopped } = recorderWin();
  const s = speech.recordOnce(win, { onStarted() {}, onAudio: () => assert.fail('kept'), onError: () => assert.fail('err') });
  await tick();
  s.cancel();
  assert.equal(stopped.length, 1);
});

test('recorder: empty clip reads as no speech', async () => {
  const { win } = recorderWin({ chunks: [] });
  let code = null;
  const s = speech.recordOnce(win, { onStarted() {}, onAudio: () => assert.fail('audio'), onError: (_m, c) => { code = c; } });
  await tick(); s.stop();
  assert.equal(code, 'no-speech');
});

const saved = { o: process.env.OPENAI_API_KEY, g: process.env.GOOGLE_GENERATIVE_AI_API_KEY, e: process.env.ELEVENLABS_API_KEY, m: process.env.ELEVENLABS_STT_MODEL_ID };
afterEach(() => {
  if (saved.o === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved.o;
  if (saved.g === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY; else process.env.GOOGLE_GENERATIVE_AI_API_KEY = saved.g;
  if (saved.e === undefined) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = saved.e;
  if (saved.m === undefined) delete process.env.ELEVENLABS_STT_MODEL_ID; else process.env.ELEVENLABS_STT_MODEL_ID = saved.m;
  resetTranscribeStateForTests();
});

test('transcription: no speech key is a clean 503, never a crash', async () => {
  delete process.env.OPENAI_API_KEY; delete process.env.GOOGLE_GENERATIVE_AI_API_KEY; delete process.env.ELEVENLABS_API_KEY;
  assert.equal(transcriptionProvider(), null);
  await assert.rejects(transcribeAudio({ buffer: Buffer.from('x') }), (e) => e.statusCode === 503 && /type/i.test(e.message));
});

test('transcription: OpenAI preferred, Gemini fallback, codecs stripped', async () => {
  delete process.env.ELEVENLABS_API_KEY;
  assert.equal(baseMediaType('audio/webm;codecs=opus'), 'audio/webm');
  process.env.OPENAI_API_KEY = 'k'; process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'g';
  const openai = { transcription: (m) => ({ m }) };
  const ai = { experimental_transcribe: async ({ model }) => ({ text: ` two eggs (${model.m}) ` }) };
  assert.equal(await transcribeAudio({ buffer: Buffer.from('x') }, { ai, openai }), 'two eggs (gpt-4o-mini-transcribe)');

  delete process.env.OPENAI_API_KEY;
  let sent = null;
  const gai = { generateText: async (args) => { sent = args; return { text: 'a latte\n' }; } };
  const text = await transcribeAudio({ buffer: Buffer.from('x'), mediaType: 'audio/mp4' }, { ai: gai, google: (m) => m });
  assert.equal(text, 'a latte');
  assert.equal(sent.messages[0].content[1].mediaType, 'audio/mp4');
});

test('transcription: ElevenLabs Scribe first, iPhone m4a, keyterms, no key in body', async () => {
  process.env.ELEVENLABS_API_KEY = 'test-key';
  process.env.OPENAI_API_KEY = 'also-set';
  delete process.env.ELEVENLABS_STT_MODEL_ID;
  assert.equal(transcriptionProvider(), 'elevenlabs');
  let seen = null;
  const fetch = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, json: async () => ({ text: ' two eggs and sourdough ' }) };
  };
  const text = await transcribeAudio(
    { buffer: Buffer.from('audio'), mediaType: 'audio/mp4', userId: 'u1', durationMs: 4000 }, { fetch });
  assert.equal(text, 'two eggs and sourdough');
  assert.equal(seen.url, 'https://api.elevenlabs.io/v1/speech-to-text');
  assert.equal(seen.opts.headers['xi-api-key'], 'test-key');
  assert.equal(seen.opts.body.get('model_id'), 'scribe_v2');
  assert.equal(seen.opts.body.get('language_code'), 'en');
  assert.ok(seen.opts.body.getAll('keyterms').includes('sourdough'));
  assert.equal(seen.opts.body.get('file').name, 'voice.m4a');
});

test('transcription: Scribe failure falls to OpenAI; limits and formats fail clean', async () => {
  process.env.ELEVENLABS_API_KEY = 'test-key';
  process.env.OPENAI_API_KEY = 'test';
  const fetch = async () => ({ ok: false, status: 502 });
  const ai = { experimental_transcribe: async () => ({ text: 'a latte' }) };
  const openai = { transcription: (m) => ({ m }) };
  assert.equal(await transcribeAudio({ buffer: Buffer.from('x'), mediaType: 'audio/webm', userId: 'u2' }, { fetch, ai, openai }), 'a latte');
  await assert.rejects(transcribeAudio({ buffer: Buffer.from('x'), mediaType: 'text/plain' }), (e) => e.statusCode === 422);
  await assert.rejects(transcribeAudio({ buffer: Buffer.from('x'), mediaType: 'audio/mp4', durationMs: 999999 }), (e) => e.statusCode === 413);
  delete process.env.OPENAI_API_KEY; delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  await assert.rejects(
    transcribeAudio({ buffer: Buffer.from('x'), mediaType: 'audio/mp4', userId: 'u3' }, { fetch }),
    (e) => e.statusCode === 502 && e.code === 'TRANSCRIBE_UNAVAILABLE');
});
