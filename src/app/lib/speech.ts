/**
 * Browser voice for the food logger (Jake, 2026-12-12: "an easy access
 * microphone button... they just click it and they just start telling the
 * AI what they ate").
 *
 * The Web Speech API, no new service and no key: Safari (iOS 14.5+,
 * macOS 14.1+) and Chrome/Edge expose webkitSpeechRecognition; Firefox
 * never shipped it, and installed-iOS-PWA support is unreliable, so the
 * mic is always feature-detected and typing stays right there.
 *
 * iOS quirks baked in: recognition must start inside the tap, and
 * `continuous` can hold the iPhone mic open without ever returning final
 * text — so one utterance per tap (continuous: false), interim results
 * shown live when the browser sends them. That path is fallback only
 * now; the recorder below is primary (see voiceMode).
 */

export interface RecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
export interface RecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<RecognitionResultLike>;
}
export interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
export type RecognitionCtor = new () => RecognitionLike;

export function recognitionCtor(win: Record<string, unknown>): RecognitionCtor | null {
  const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as RecognitionCtor) : null;
}

/** Plain language for every way listening can fail; typing is the way out. */
export function speechErrorMessage(code: string): string {
  if (code === 'not-allowed' || code === 'service-not-allowed') {
    return 'The microphone is blocked for this site. Allow it in your browser settings, or type what you ate below.';
  }
  if (code === 'no-speech') return "I didn't hear anything — tap the microphone and try again, or type it below.";
  if (code === 'audio-capture') return 'No microphone was found. Type what you ate below instead.';
  if (code === 'network') return 'Voice needs a connection and it dropped. Try again, or type it below.';
  if (code === 'aborted') return '';
  return 'Voice did not work just now. Try again, or type what you ate below.';
}

export interface ListenHandlers {
  onTranscript: (text: string) => void;
  onDone: (text: string) => void;
  onError: (message: string, code: string) => void;
}

/**
 * One tap, one utterance. Returns stop (keep what was heard) and cancel
 * (throw it away). onDone fires exactly once with the best transcript,
 * interim included — iOS sometimes ends without a final result, and her
 * words must not vanish because of it.
 */
export function listenOnce(Ctor: RecognitionCtor, handlers: ListenHandlers) {
  // A fresh recognizer every tap. Reusing one across spoken questions is
  // a known iOS Safari dead end (WebKit bug 321436): after TTS it can
  // start and then deliver no result, error, or end at all.
  const recognition = new Ctor();
  recognition.lang = 'en-US';
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  let heard = '';
  let settled = false;
  let cancelled = false;
  let errorCode = '';
  let errorTimer: ReturnType<typeof setTimeout> | null = null;

  const settle = () => {
    if (settled) return;
    settled = true;
    if (errorTimer) clearTimeout(errorTimer);
    if (cancelled) return;
    // Words already heard survive any error or abrupt end.
    if (heard) { handlers.onDone(heard); return; }
    const code = errorCode || 'ended-without-results';
    handlers.onError(
      speechErrorMessage(code === 'ended-without-results' ? 'no-speech' : code), code);
  };

  recognition.onresult = (event) => {
    // Rebuild from the whole result list, not resultIndex: iOS replays
    // earlier results, and accumulating finals can duplicate or drop
    // the interim words that are sometimes all we ever get.
    let text = '';
    for (let i = 0; i < event.results.length; i += 1) {
      text += event.results[i][0].transcript;
    }
    heard = text.trim();
    if (heard) handlers.onTranscript(heard);
  };
  recognition.onerror = (event) => {
    if (cancelled || event.error === 'aborted') return;
    // Do not fail yet: results can still arrive, and onend decides.
    // If onend never follows (iOS does this too), settle anyway.
    errorCode = event.error;
    if (!errorTimer) {
      errorTimer = setTimeout(settle, 1500);
      (errorTimer as { unref?: () => void }).unref?.();
    }
  };
  recognition.onend = settle;
  recognition.start();

  return {
    stop: () => { try { recognition.stop(); } catch { /* already ended */ } },
    // Abort even after a natural end: releasing the recognizer before a
    // question is spoken is the sequence iOS Safari recovers from.
    cancel: () => { cancelled = true; try { recognition.abort(); } catch { /* already ended */ } },
  };
}

export interface BrowserVoiceLike {
  name: string;
  lang: string;
  localService?: boolean;
  default?: boolean;
}

export interface SynthesisLike {
  cancel: () => void;
  speak: (utterance: unknown) => void;
  speaking?: boolean;
  pending?: boolean;
  getVoices?: () => BrowserVoiceLike[];
  addEventListener?: (type: string, listener: () => void) => void;
}

/** Spoken copy only; the written question is never changed. */
export function cleanSpokenText(text: string): string {
  return String(text || '')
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

const PREFERRED_VOICES = [
  'microsoft aria', 'microsoft jenny', 'ava', 'google us english',
  'samantha', 'allison', 'susan', 'zoe', 'nicky', 'karen', 'moira',
];
const AVOID_VOICES = [
  'compact', 'espeak', 'robot', 'fred', 'albert', 'bad news', 'bahh',
  'bells', 'boing', 'bubbles', 'cellos', 'deranged', 'hysterical',
  'organ', 'trinoids', 'whisper', 'zarvox',
];

export function browserVoiceScore(voice: BrowserVoiceLike): number {
  const name = String(voice.name || '').toLowerCase();
  const lang = String(voice.lang || '').replace('_', '-').toLowerCase();
  if (!lang.startsWith('en')) return -1000;
  let score = lang === 'en-us' ? 60 : 25;
  const preferred = PREFERRED_VOICES.findIndex((item) => name.includes(item));
  if (preferred >= 0) score += 70 - preferred * 3;
  if (/natural|neural|premium|enhanced/.test(name)) score += 45;
  if (name.includes('google')) score += 18;
  if (name.includes('microsoft')) score += 12;
  if (AVOID_VOICES.some((item) => name.includes(item))) score -= 100;
  if (voice.localService) score += 3;
  if (voice.default) score += 1;
  return score;
}

export function pickBrowserVoice(
  voices: BrowserVoiceLike[],
): BrowserVoiceLike | null {
  const english = (voices || []).filter((voice) => browserVoiceScore(voice) > -1000);
  if (!english.length) return null;
  return [...english].sort((a, b) => browserVoiceScore(b) - browserVoiceScore(a))[0];
}

let cachedVoices: BrowserVoiceLike[] = [];
let warming: SynthesisLike | null = null;

/** Browsers populate voices asynchronously. Warm on screen mount so a
 *  question never has to delay speech (or fall back to the awful default)
 *  while waiting for voiceschanged. */
export function warmBrowserVoices(win: Record<string, unknown>): void {
  const synthesis = win.speechSynthesis as SynthesisLike | undefined;
  if (!synthesis?.getVoices) return;
  cachedVoices = synthesis.getVoices() || [];
  if (warming === synthesis) return;
  warming = synthesis;
  synthesis.addEventListener?.('voiceschanged', () => {
    cachedVoices = synthesis.getVoices?.() || [];
  });
}

/** Browser fallback when Diana's voice is unavailable. Written question
 *  always shows; this is only the audio. onDone fires when the utterance
 *  ends or errors, so the mic knows the voice has actually finished —
 *  starting recognition while iOS is still speaking is what left the
 *  follow-up mic deaf. Returns false when the browser cannot speak. */
export function speakText(
  win: Record<string, unknown>,
  text: string,
  onDone?: () => void,
): boolean {
  const synthesis = win.speechSynthesis as SynthesisLike | undefined;
  const Utterance = win.SpeechSynthesisUtterance as
    (new (t: string) => {
      lang: string; rate: number; pitch: number; voice: BrowserVoiceLike | null;
      onend: (() => void) | null; onerror: (() => void) | null;
    }) | undefined;
  const spoken = cleanSpokenText(text);
  if (!synthesis || !Utterance || !spoken) return false;
  warmBrowserVoices(win);
  synthesis.cancel();
  const utterance = new Utterance(spoken);
  const voice = pickBrowserVoice(synthesis.getVoices?.() || cachedVoices);
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang || 'en-US';
  utterance.rate = 0.97; // smooth and calm, matching Diana's ElevenLabs tuning
  utterance.pitch = 1;
  let done = false;
  const finish = () => { if (!done) { done = true; onDone?.(); } };
  utterance.onend = finish;
  utterance.onerror = finish;
  synthesis.speak(utterance);
  return true;
}

export interface QuestionPlayback { stop: () => void }

interface PlayerLike {
  src: string;
  play: () => Promise<void>; pause: () => void; currentTime: number;
  preload?: string;
  onended: (() => void) | null; onerror: (() => void) | null;
}

// ONE audio element per page, unlocked inside a tap and reused for every
// Diana turn. PR #29 created a brand-new Audio() after transcription +
// AI + TTS had all finished — far outside any user gesture — so iOS
// could simply refuse it, and the failure was swallowed (Jake,
// 2026-12-16: "i don't hear diana's voice talk back"). An element that
// has played inside a gesture stays allowed to play new sources.
const players = new WeakMap<object, PlayerLike>();
// A few milliseconds of silence, for the unlock play inside the tap.
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

function dianaPlayer(win: Record<string, unknown>): PlayerLike | null {
  const existing = players.get(win);
  if (existing) return existing;
  const AudioCtor = win.Audio as (new () => PlayerLike) | undefined;
  if (!AudioCtor) return null;
  const player = new AudioCtor();
  player.preload = 'auto';
  players.set(win, player);
  return player;
}

/** Create the shared player (mic tap; no playback, so no audio-session
 *  fight with the microphone that is about to open). */
export function prepareDianaAudio(win: Record<string, unknown>): void {
  dianaPlayer(win);
}

/**
 * Unlock playback inside a user gesture — the Done-talking tap, a typed
 * send, Log it, or replay. The mic has just been released, so a silent
 * beat here costs nothing and Diana can talk when the network answers.
 */
export function unlockDianaAudio(win: Record<string, unknown>): void {
  const player = dianaPlayer(win);
  if (!player) return;
  try {
    player.src = SILENT_WAV;
    const played = player.play();
    if (played && typeof played.then === 'function') {
      played.then(() => {
        // Only pause the silence, never a real turn that replaced it.
        if (player.src === SILENT_WAV) player.pause();
      }).catch(() => { /* still locked; replay tap will say so */ });
    }
  } catch { /* no playback here; written turn still shows */ }
}

export interface DianaPlaybackResult {
  playback: QuestionPlayback | null;
  /** Why nothing played: 'autoplay-blocked' | 'no-audio' | null. */
  error: string | null;
}

/** Play one Diana turn on the shared unlocked element. Blocked playback
 *  is reported, never swallowed, so the app can show a Play tap. */
export async function playDianaAudio(
  win: Record<string, unknown>,
  audio: Blob,
  onDone?: () => void,
): Promise<DianaPlaybackResult> {
  const player = dianaPlayer(win);
  const urlApi = win.URL as {
    createObjectURL: (blob: Blob) => string; revokeObjectURL: (url: string) => void;
  } | undefined;
  if (!player || !urlApi) return { playback: null, error: 'no-audio' };
  const url = urlApi.createObjectURL(audio);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    urlApi.revokeObjectURL(url);
    onDone?.();
  };
  player.onended = finish;
  player.onerror = finish;
  player.src = url;
  try {
    await player.play();
  } catch {
    done = true;
    urlApi.revokeObjectURL(url);
    return { playback: null, error: 'autoplay-blocked' };
  }
  return {
    error: null,
    playback: {
      stop: () => {
        try { player.pause(); player.currentTime = 0; } catch { /* already stopped */ }
        finish();
      },
    },
  };
}

export async function playQuestionAudio(
  win: Record<string, unknown>,
  audio: Blob,
  onDone?: () => void,
): Promise<QuestionPlayback | null> {
  return (await playDianaAudio(win, audio, onDone)).playback;
}

export function stopSpeaking(win: Record<string, unknown>): void {
  (win.speechSynthesis as SynthesisLike | undefined)?.cancel();
}

export function synthesisBusy(win: Record<string, unknown>): boolean {
  const synthesis = win.speechSynthesis as SynthesisLike | undefined;
  return Boolean(synthesis && (synthesis.speaking || synthesis.pending));
}

/**
 * The gate before every mic tap. If a question is still being spoken
 * (tracked by its utterance, or the browser says so), cancel it and
 * report 'stopped-question': the caller must NOT start recognition in
 * that same tap. iOS cancel() is asynchronous and the audio session is
 * still playback, so a recognizer started in the same breath hears
 * nothing and ends with no-speech (Jake's phone, 2026-12-13). The next
 * tap is a fresh user gesture with the voice fully stopped, which also
 * keeps Safari's gesture requirement — no timers, no auto-restart.
 */
export function listenGate(
  win: Record<string, unknown>,
  trackedSpeaking: boolean,
): 'ready' | 'stopped-question' {
  if (!trackedSpeaking && !synthesisBusy(win)) return 'ready';
  stopSpeaking(win);
  return 'stopped-question';
}

let primed = false;

/**
 * iOS only lets speechSynthesis talk after a user gesture, and the
 * follow-up question arrives after a network round trip — outside the
 * tap. Speaking a silent beat inside the first mic tap unlocks it.
 * Once per page, and the caller never primes on an answer tap: queuing
 * even a silent utterance right before recognition puts the audio
 * session back into playback on the exact tap that needs the mic.
 */
export function primeSpeech(win: Record<string, unknown>): void {
  if (primed) return;
  const synthesis = win.speechSynthesis as SynthesisLike | undefined;
  const Utterance = win.SpeechSynthesisUtterance as
    (new (t: string) => { volume: number }) | undefined;
  if (!synthesis || !Utterance) return;
  primed = true;
  const utterance = new Utterance(' ');
  utterance.volume = 0;
  synthesis.speak(utterance);
}

/* ── Recorder fallback ────────────────────────────────────────────────
 * Where the browser can't transcribe (no Web Speech API, or the app is
 * opened from the iPhone home screen, where Apple's recognizer is
 * unreliable and often silently deaf), the phone records one short clip
 * with the normal mic permission and our server turns it into text. The
 * clip is sent once and never stored.
 */

export type VoiceMode = 'browser' | 'recorder' | 'none';

interface NavigatorLike {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  mediaDevices?: { getUserMedia?: (c: { audio: boolean }) => Promise<MediaStreamLike> };
}
interface MediaStreamLike { getTracks: () => { stop: () => void }[] }

function nav(win: Record<string, unknown>): NavigatorLike {
  return (win.navigator ?? {}) as NavigatorLike;
}

export function isIOS(win: Record<string, unknown>): boolean {
  const n = nav(win);
  const ua = n.userAgent ?? '';
  return /iPhone|iPad|iPod/.test(ua)
    || (n.platform === 'MacIntel' && (n.maxTouchPoints ?? 0) > 1); // iPadOS
}

/** Opened from the home-screen icon (display: standalone). */
export function isInstalledApp(win: Record<string, unknown>): boolean {
  if (nav(win).standalone === true) return true;
  const mm = win.matchMedia as ((q: string) => { matches: boolean }) | undefined;
  try { return Boolean(mm?.('(display-mode: standalone)').matches); } catch { return false; }
}

export function canRecord(win: Record<string, unknown>): boolean {
  return typeof win.MediaRecorder === 'function'
    && typeof nav(win).mediaDevices?.getUserMedia === 'function';
}

/** Which mic this device gets. Recorder FIRST wherever it exists:
 *  Jake's iPhone Safari tab (2026-12-16) had a recognizer, so PR #28
 *  never recorded, and Web Speech ended without results. A clip the
 *  user starts and stops herself does not cut off on pauses or go deaf
 *  in Private Safari / the home-screen app. Browser speech only when
 *  recording is unavailable or transcription fails; 'none' if neither. */
export function voiceMode(win: Record<string, unknown>): VoiceMode {
  if (canRecord(win)) return 'recorder';
  if (recognitionCtor(win) !== null) return 'browser';
  return 'none';
}

/** Browser recognizer errors that mean "this recognizer can't work here"
 *  rather than "she didn't say anything": worth retrying with the recorder. */
export function recognizerUnavailable(code: string): boolean {
  return code === 'service-not-allowed' || code === 'network' || code === 'start-threw'
    || code === 'language-not-supported';
}

const RECORDER_TYPES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];

export function pickRecorderType(win: Record<string, unknown>): string {
  const MR = win.MediaRecorder as { isTypeSupported?: (t: string) => boolean } | undefined;
  for (const t of RECORDER_TYPES) {
    try { if (MR?.isTypeSupported?.(t)) return t; } catch { /* keep looking */ }
  }
  return '';
}

export function recorderErrorCode(err: unknown): string {
  const name = (err as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'not-allowed';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'audio-capture';
  if (name === 'NotReadableError') return 'audio-capture';
  return 'record-failed';
}

export interface RecordHandlers {
  onStarted: () => void;
  onAudio: (audio: Blob, durationMs: number) => void;
  onError: (message: string, code: string) => void;
}

interface RecorderLike {
  mimeType?: string;
  state: string;
  ondataavailable: ((e: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

/** Longest clip: manual Done, generous 60 seconds, never a pause cutoff. */
export const MAX_RECORD_MS = 60_000;

/**
 * One tap, one clip. getUserMedia is called inside the tap (iOS needs the
 * gesture). stop() keeps the clip and hands it to onAudio; cancel()
 * throws it away. The mic is always released when the clip ends.
 */
export function recordOnce(win: Record<string, unknown>, handlers: RecordHandlers) {
  const MR = win.MediaRecorder as new (s: MediaStreamLike, o?: { mimeType: string }) => RecorderLike;
  const timers = win as unknown as {
    setTimeout: (f: () => void, ms: number) => unknown; clearTimeout: (t: unknown) => void;
  };
  let stream: MediaStreamLike | null = null;
  let recorder: RecorderLike | null = null;
  let cancelled = false;
  let stopRequested = false;
  let limit: unknown = null;
  let startedAt = 0;
  const chunks: Blob[] = [];

  const release = () => {
    if (limit !== null) { timers.clearTimeout(limit); limit = null; }
    stream?.getTracks().forEach((t) => { try { t.stop(); } catch { /* gone */ } });
    stream = null;
  };
  const stopRecorder = () => {
    stopRequested = true;
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch { release(); }
    } else {
      release();
    }
  };

  nav(win).mediaDevices!.getUserMedia!({ audio: true }).then((s) => {
    stream = s;
    if (cancelled) { release(); return; }
    const type = pickRecorderType(win);
    recorder = type ? new MR(s, { mimeType: type }) : new MR(s);
    recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
    recorder.onerror = () => {
      release();
      if (!cancelled) handlers.onError(speechErrorMessage('record-failed'), 'record-failed');
    };
    recorder.onstop = () => {
      release();
      if (cancelled) return;
      const mime = recorder?.mimeType || type || 'audio/webm';
      const blob = new Blob(chunks, { type: mime });
      if (blob.size === 0) { handlers.onError(speechErrorMessage('no-speech'), 'no-speech'); return; }
      handlers.onAudio(blob, startedAt ? Date.now() - startedAt : 0);
    };
    startedAt = Date.now();
    recorder.start();
    limit = timers.setTimeout(stopRecorder, MAX_RECORD_MS);
    handlers.onStarted();
    if (stopRequested) stopRecorder(); // Done tapped before the mic opened
  }).catch((err: unknown) => {
    release();
    if (cancelled) return;
    const code = recorderErrorCode(err);
    handlers.onError(speechErrorMessage(code), code);
  });

  return {
    stop: stopRecorder,
    cancel: () => { cancelled = true; stopRecorder(); },
  };
}

/** File extension the server and transcription APIs recognise. */
export function audioFileName(type: string): string {
  if (type.includes('mp4') || type.includes('aac') || type.includes('m4a')) return 'voice.m4a';
  if (type.includes('ogg')) return 'voice.ogg';
  if (type.includes('wav')) return 'voice.wav';
  return 'voice.webm';
}
