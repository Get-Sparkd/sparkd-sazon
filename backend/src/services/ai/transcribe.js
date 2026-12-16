/**
 * Speech-to-text for the food logger's recorder fallback.
 *
 * Recorder first (Jake's iPhone, 2026-12-16): a Safari tab got Web
 * Speech only, it ended without results, and that error never triggered
 * PR #28's recorder. Web Speech is the ceiling, not the product. The
 * phone now records one short clip (MediaRecorder, manual Done, max
 * 60s) and posts it here once; we turn it into text and throw the audio
 * away. Nothing is stored or logged. Browser speech is fallback only.
 *
 * Providers, independent of AI_PROVIDER:
 *   1. ELEVENLABS_API_KEY -> Scribe (scribe_v2), same key as Diana's voice
 *   2. OPENAI_API_KEY  -> OpenAI transcription (gpt-4o-mini-transcribe)
 *   3. GOOGLE_GENERATIVE_AI_API_KEY -> Gemini, audio in, words out
 * With none, a clean 503 and the app falls back to browser speech/typing.
 */

const OPENAI_MODEL = 'gpt-4o-mini-transcribe';
const GEMINI_MODEL = 'gemini-2.0-flash';
const DEFAULT_STT_MODEL_ID = 'scribe_v2';
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const MAX_DURATION_MS = 65_000;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT = 30;
const TIMEOUT_MS = 25_000;
const ALLOWED_TYPES = new Set([
  'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'audio/webm',
  'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/mpeg',
]);
// Food words Scribe can mishear. Bias only; the transcript stays editable.
const FOOD_KEYTERMS = [
  'sourdough', 'tortilla', 'quesadilla', 'chilaquiles', 'tostones',
  'chicharrones', 'Greek yogurt', 'cottage cheese', 'protein shake',
  'egg whites', 'avocado', 'jalapeño', 'chipotle', 'salsa verde',
  'grams', 'ounces', 'tablespoons', 'teaspoons',
];
const requests = new Map();

function transcribeError(message, statusCode, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function checkRateLimit(userId, now) {
  const key = String(userId || 'unknown');
  const recent = (requests.get(key) || []).filter((at) => now - at < RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    throw transcribeError('2. Too many voice clips just now.', 429, 'TRANSCRIBE_RATE_LIMITED');
  }
  recent.push(now);
  requests.set(key, recent);
}

function audioFileName(mediaType) {
  if (/mp4|m4a|aac/.test(mediaType)) return 'voice.m4a';
  if (mediaType.includes('ogg')) return 'voice.ogg';
  if (mediaType.includes('wav')) return 'voice.wav';
  if (mediaType.includes('mpeg')) return 'voice.mp3';
  return 'voice.webm';
}

async function transcribeElevenLabs(audio, mediaType, deps) {
  const fetchFn = deps.fetch || globalThis.fetch;
  const form = new FormData();
  form.append('model_id', String(process.env.ELEVENLABS_STT_MODEL_ID || '').trim() || DEFAULT_STT_MODEL_ID);
  form.append('language_code', 'en');
  form.append('tag_audio_events', 'false');
  form.append('diarize', 'false');
  for (const term of FOOD_KEYTERMS) form.append('keyterms', term);
  form.append('file', new Blob([audio.buffer], { type: mediaType }), audioFileName(mediaType));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  if (typeof timer.unref === 'function') timer.unref();
  let response;
  try {
    response = await fetchFn('https://api.elevenlabs.io/v1/speech-to-text', {
      method: 'POST',
      headers: { 'xi-api-key': String(process.env.ELEVENLABS_API_KEY || '').trim() },
      body: form,
      signal: controller.signal,
    });
  } catch {
    throw transcribeError('3. Voice transcription did not answer.', 502, 'TRANSCRIBE_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }
  // Upstream bodies are never forwarded or logged.
  if (!response || !response.ok) {
    throw transcribeError('3. Voice transcription did not answer.', 502, 'TRANSCRIBE_UNAVAILABLE');
  }
  const result = await response.json();
  return String(result?.text || '').trim();
}

function has(name) {
  return Boolean(String(process.env[name] || '').trim());
}

function transcriptionProvider() {
  if (has('ELEVENLABS_API_KEY')) return 'elevenlabs';
  if (has('OPENAI_API_KEY')) return 'openai';
  if (has('GOOGLE_GENERATIVE_AI_API_KEY')) return 'google';
  return null;
}

/** Plain base type, no codecs: 'audio/webm;codecs=opus' -> 'audio/webm'. */
function baseMediaType(mediaType) {
  const base = String(mediaType || '').split(';')[0].trim().toLowerCase();
  return base || 'audio/webm';
}

function notConfigured() {
  const err = new Error('Voice is not set up on this server yet. Type what you ate instead.');
  err.statusCode = 503;
  err.code = 'TRANSCRIBE_NOT_CONFIGURED';
  return err;
}

/**
 * @param {{ buffer: Buffer, mediaType?: string }} audio
 * @param {{ ai?: object, openai?: Function, google?: Function }} [deps] test seams
 * @returns {Promise<string>} trimmed transcript ('' when nothing was said)
 */
async function transcribeAudio(audio, deps = {}) {
  // 1. Validate before config or network, so bad input costs nothing.
  if (!audio?.buffer?.length) throw transcribeError('1. No audio was received.', 422, 'TRANSCRIBE_INVALID');
  if (audio.buffer.length > MAX_AUDIO_BYTES) throw transcribeError('1. That voice clip is too long.', 413, 'TRANSCRIBE_TOO_LONG');
  if (audio.durationMs && audio.durationMs > MAX_DURATION_MS) throw transcribeError('1. That voice clip is too long.', 413, 'TRANSCRIBE_TOO_LONG');
  const mediaType = baseMediaType(audio.mediaType);
  if (!ALLOWED_TYPES.has(mediaType)) throw transcribeError('1. That audio format is not supported.', 422, 'TRANSCRIBE_INVALID');
  let provider = transcriptionProvider();
  if (!provider) throw notConfigured();
  checkRateLimit(audio.userId, deps.now ? deps.now() : Date.now());
  if (provider === 'elevenlabs') {
    try {
      return await transcribeElevenLabs(audio, mediaType, deps);
    } catch (error) {
      // A Scribe outage should not lose the clip when another key exists.
      if (has('OPENAI_API_KEY')) provider = 'openai';
      else if (has('GOOGLE_GENERATIVE_AI_API_KEY')) provider = 'google';
      else throw error;
    }
  }
  const ai = deps.ai || require('ai');

  if (provider === 'openai') {
    const openai = deps.openai
      || require('@ai-sdk/openai').createOpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const result = await ai.experimental_transcribe({
      model: openai.transcription(OPENAI_MODEL),
      audio: audio.buffer,
      // Food names and portions, so the model expects them.
      providerOptions: { openai: { language: 'en', prompt: 'A person describing what they ate: foods, brands, portions, grams, ounces, cups.' } },
    });
    return String(result.text || '').trim();
  }

  const google = deps.google
    || require('@ai-sdk/google').createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY });
  const result = await ai.generateText({
    model: google(GEMINI_MODEL),
    temperature: 0,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Transcribe this audio exactly, word for word. It is a person saying what they ate. Reply with only the words spoken, nothing else. If nobody speaks, reply with nothing.' },
        { type: 'file', data: audio.buffer, mediaType },
      ],
    }],
  });
  return String(result.text || '').trim();
}

function resetTranscribeStateForTests() { requests.clear(); }

module.exports = {
  transcribeAudio, transcriptionProvider, baseMediaType,
  resetTranscribeStateForTests, DEFAULT_STT_MODEL_ID, MAX_AUDIO_BYTES, RATE_LIMIT,
};
