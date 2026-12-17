/**
 * Diana's voice for AI follow-up questions (ElevenLabs).
 *
 * Jake, 2026-12-16: the browser-default voice "sounds awful" and Diana
 * already has an ElevenLabs voice. This is deliberately NOT a general
 * text-to-speech proxy: the route sits behind auth, tenant isolation and
 * entitlement, and this service only accepts one short turn, rate
 * limits each user, times out, and caches identical questions briefly in
 * memory. The API key and voice ID live only in backend env; neither is
 * logged or sent to the browser. Missing config or an ElevenLabs failure
 * is a clean error and the app falls back to a ranked natural browser
 * voice, with the written question always on screen.
 */

const crypto = require('crypto');

const DEFAULT_MODEL_ID = 'eleven_v4'; // Jake's reference clip model
const FALLBACK_MODEL_ID = 'eleven_flash_v2_5';
const OUTPUT_FORMAT = 'mp3_44100_128'; // reference clip: 44.1kHz, 128kbps
const MAX_QUESTION_CHARS = 640; // a question, or a read-back with macros
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT = 60; // a conversation is several short turns
const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 50;
const TIMEOUT_MS = 20000; // v4 is standard latency, not Flash

/**
 * Jake, 2026-12-17: still robotic, with a Diana reference clip made on
 * Eleven v4 at 44.1kHz/128kbps. The app had traded quality away twice:
 * Flash v2.5 plus the smallest 22.05kHz/32kbps MP3, then stability 0.70
 * and low style flattened her further. Match the reference instead:
 * eleven_v4, 128kbps, and near-default settings. V4 supports only
 * stability and similarity_boost here (no style, speed or speaker
 * boost); 0.50 stability is ElevenLabs' expressive/consistent default,
 * 0.80 similarity stays close to Diana without pushing clone artifacts
 * like 0.88 can. Chill, calm and smooth come from the spoken lines.
 * Flash remains only if v4 is unavailable on the account.
 */
const VOICE_SETTINGS = Object.freeze({
  stability: 0.50,
  similarity_boost: 0.80,
});
const FLASH_VOICE_SETTINGS = Object.freeze({
  stability: 0.50,
  similarity_boost: 0.80,
  style: 0.20,
  use_speaker_boost: true,
  speed: 0.97,
});
const VOICE_TUNING_VERSION = 'diana-v4-reference-v4';

/** Only fields each model actually controls; unsupported sliders fail silently. */
function voiceSettingsForModel(modelId) {
  const id = String(modelId || '');
  if (/^eleven_v4/.test(id)) return VOICE_SETTINGS;
  if (/^eleven_v3/.test(id)) return { stability: VOICE_SETTINGS.stability };
  return FLASH_VOICE_SETTINGS;
}

const cache = new Map();
const requests = new Map();

function voiceError(message, statusCode, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function env(name) {
  return String(process.env[name] || '').trim();
}

function dianaVoiceConfigured() {
  return Boolean(env('ELEVENLABS_API_KEY') && env('ELEVENLABS_DIANA_VOICE_ID'));
}

/** Spoken copy only; the written question is never changed. */
function cleanSpokenText(text) {
  return String(text || '')
    // Stage directions are stripped for every model: the fallback
    // would read them aloud, and Diana needs no acted tags.
    .replace(/\[[^\]]{1,60}\]/g, ' ')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/(\d+(?:\.\d+)?)\s*g\b/gi, '$1 grams')
    .replace(/(\d+(?:\.\d+)?)\s*oz\b/gi, '$1 ounces')
    .replace(/(\d+(?:\.\d+)?)\s*tbsp\b/gi, '$1 tablespoons')
    .replace(/(\d+(?:\.\d+)?)\s*tsp\b/gi, '$1 teaspoons')
    .replace(/(\d+(?:\.\d+)?)\s*kcal\b/gi, '$1 calories')
    .trim();
}

function validateQuestion(text) {
  if (typeof text !== 'string') {
    throw voiceError('1. A question is required.', 422, 'DIANA_VOICE_INVALID');
  }
  const cleaned = cleanSpokenText(text);
  if (!cleaned) throw voiceError('1. A question is required.', 422, 'DIANA_VOICE_INVALID');
  if (cleaned.length > MAX_QUESTION_CHARS) {
    throw voiceError('1. That turn is too long to read aloud.', 422, 'DIANA_VOICE_TOO_LONG');
  }
  if (/https?:\/\/|www\./i.test(cleaned)) {
    throw voiceError('1. Links are not read aloud.', 422, 'DIANA_VOICE_INVALID');
  }
  return cleaned;
}

function checkRateLimit(userId, now) {
  const key = String(userId || 'unknown');
  const recent = (requests.get(key) || []).filter((at) => now - at < RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    throw voiceError('2. Too many spoken questions just now.', 429, 'DIANA_VOICE_RATE_LIMITED');
  }
  recent.push(now);
  requests.set(key, recent);
}

/**
 * One short question in Diana's voice.
 * @param {string} text
 * @param {string} userId rate-limit identity
 * @param {{ fetch?: Function, now?: Function }} [deps] test seams
 * @returns {Promise<{ audio: Buffer, contentType: string, cached: boolean }>}
 */
async function synthesizeQuestion(text, userId, deps = {}) {
  // 1. Validate before config or network, so bad input costs nothing.
  const question = validateQuestion(text);
  if (!dianaVoiceConfigured()) {
    throw voiceError(
      "Diana's voice is not set up on this server yet.",
      503,
      'DIANA_VOICE_NOT_CONFIGURED',
    );
  }

  const now = deps.now ? deps.now() : Date.now();
  const modelId = env('ELEVENLABS_MODEL_ID') || DEFAULT_MODEL_ID;
  const voiceId = env('ELEVENLABS_DIANA_VOICE_ID');
  const voiceSettings = voiceSettingsForModel(modelId);
  // Settings and tuning version are in the key: retuning Diana must
  // never serve an hour of the old voice from cache.
  const cacheKey = crypto.createHash('sha256')
    .update(`${VOICE_TUNING_VERSION}\n${JSON.stringify(voiceSettings)}\n${modelId}\n${voiceId}\n${question}`)
    .digest('hex');
  const hit = cache.get(cacheKey);
  if (hit && now - hit.at < CACHE_TTL_MS) {
    return { audio: hit.audio, contentType: hit.contentType, modelId: hit.modelId, cached: true };
  }
  if (hit) cache.delete(cacheKey);

  // 2. Only uncached generations count against the user.
  checkRateLimit(userId, now);

  // 3. ElevenLabs, backend only. Upstream bodies are never forwarded:
  //    they can carry account detail and the app only needs fallback.
  const fetchFn = deps.fetch || globalThis.fetch;
  const models = env('ELEVENLABS_MODEL_ID') ? [modelId] : [DEFAULT_MODEL_ID, FALLBACK_MODEL_ID];
  let audio;
  let contentType;
  let usedModelId;
  for (const attemptModelId of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const response = await fetchFn(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${OUTPUT_FORMAT}`,
        {
          method: 'POST',
          headers: {
            'xi-api-key': env('ELEVENLABS_API_KEY'),
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify({
            text: question,
            model_id: attemptModelId,
            apply_text_normalization: 'on',
            ...(/^(eleven_v4|eleven_flash_v2_5)/.test(attemptModelId)
              ? { language_code: 'en' } : {}),
            voice_settings: voiceSettingsForModel(attemptModelId),
          }),
          signal: controller.signal,
        },
      );
      if (!response || !response.ok) continue;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length) continue;
      audio = bytes;
      usedModelId = attemptModelId;
      contentType = String(response.headers?.get?.('content-type') || 'audio/mpeg')
        .split(';')[0].trim() || 'audio/mpeg';
      break;
    } catch {
      // V4 access/network failure gets one Flash attempt; an explicit
      // env model is respected and never silently swapped.
    } finally {
      clearTimeout(timer);
    }
  }
  if (!audio) {
    throw voiceError("3. Diana's voice did not answer.", 502, 'DIANA_VOICE_UNAVAILABLE');
  }
  cache.set(cacheKey, { audio, contentType, modelId: usedModelId, at: now });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return { audio, contentType, modelId: usedModelId, cached: false };
}

function resetDianaVoiceStateForTests() {
  cache.clear();
  requests.clear();
}

module.exports = {
  synthesizeQuestion,
  dianaVoiceConfigured,
  cleanSpokenText,
  validateQuestion,
  resetDianaVoiceStateForTests,
  DEFAULT_MODEL_ID,
  FALLBACK_MODEL_ID,
  OUTPUT_FORMAT,
  VOICE_SETTINGS,
  VOICE_TUNING_VERSION,
  voiceSettingsForModel,
  MAX_QUESTION_CHARS,
  RATE_LIMIT,
};
