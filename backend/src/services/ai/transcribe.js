/**
 * Speech-to-text for the food logger's recorder fallback.
 *
 * The browser's own speech recognition (Web Speech API) is the first
 * choice and never touches this server. It does not work in places a lot
 * of clients actually use: the app saved to the iPhone home screen, many
 * Android web views, and Firefox. There the phone records a short clip
 * (MediaRecorder) and posts it here once; we turn it into text and throw
 * the audio away. Nothing is stored or logged.
 *
 * Anthropic models cannot hear audio, so this uses whichever speech-capable
 * key the server has, independent of AI_PROVIDER:
 *   1. OPENAI_API_KEY  -> OpenAI transcription (gpt-4o-mini-transcribe)
 *   2. GOOGLE_GENERATIVE_AI_API_KEY -> Gemini, audio in, words out
 * With neither, a clean 503 and the app tells her to type instead.
 */

const OPENAI_MODEL = 'gpt-4o-mini-transcribe';
const GEMINI_MODEL = 'gemini-2.0-flash';

function has(name) {
  return Boolean(String(process.env[name] || '').trim());
}

function transcriptionProvider() {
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
  const provider = transcriptionProvider();
  if (!provider) throw notConfigured();
  const mediaType = baseMediaType(audio.mediaType);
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

module.exports = { transcribeAudio, transcriptionProvider, baseMediaType };
