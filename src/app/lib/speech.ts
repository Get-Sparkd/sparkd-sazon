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
 * shown live when the browser sends them, and the session ends itself
 * when she stops talking. No raw audio ever reaches our server: the
 * browser vendor transcribes (Apple in Safari, Google in Chrome) and we
 * only receive text.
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

export interface SynthesisLike {
  cancel: () => void;
  speak: (utterance: unknown) => void;
  speaking?: boolean;
  pending?: boolean;
}

/** Talk-back with the phone's own voice. Written question always shows;
 *  this is only the audio. onDone fires when the utterance ends or
 *  errors, so the mic knows the voice has actually finished — starting
 *  recognition while iOS is still speaking is what left the follow-up
 *  mic deaf. Returns false when the browser cannot speak. */
export function speakText(
  win: Record<string, unknown>,
  text: string,
  onDone?: () => void,
): boolean {
  const synthesis = win.speechSynthesis as SynthesisLike | undefined;
  const Utterance = win.SpeechSynthesisUtterance as
    (new (t: string) => {
      lang: string; rate: number;
      onend: (() => void) | null; onerror: (() => void) | null;
    }) | undefined;
  if (!synthesis || !Utterance || !text.trim()) return false;
  synthesis.cancel();
  const utterance = new Utterance(text);
  utterance.lang = 'en-US';
  utterance.rate = 1;
  let done = false;
  const finish = () => { if (!done) { done = true; onDone?.(); } };
  utterance.onend = finish;
  utterance.onerror = finish;
  synthesis.speak(utterance);
  return true;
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
