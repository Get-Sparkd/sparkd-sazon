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
  onError: (message: string) => void;
}

/**
 * One tap, one utterance. Returns stop (keep what was heard) and cancel
 * (throw it away). onDone fires exactly once with the best transcript,
 * interim included — iOS sometimes ends without a final result, and her
 * words must not vanish because of it.
 */
export function listenOnce(Ctor: RecognitionCtor, handlers: ListenHandlers) {
  const recognition = new Ctor();
  recognition.lang = 'en-US';
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  let finalText = '';
  let heard = '';
  let settled = false;
  let cancelled = false;
  let failed = false;

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      if (result.isFinal) finalText += result[0].transcript;
      else interim += result[0].transcript;
    }
    heard = `${finalText}${interim}`.trim();
    handlers.onTranscript(heard);
  };
  recognition.onerror = (event) => {
    if (cancelled || event.error === 'aborted') return;
    failed = true;
    // Words already heard survive an error: hand them back for review
    // instead of replacing them with a failure note.
    if (!heard) handlers.onError(speechErrorMessage(event.error));
  };
  recognition.onend = () => {
    if (settled) return;
    settled = true;
    if (cancelled) return;
    if (heard) handlers.onDone(heard);
    else if (!failed) handlers.onError(speechErrorMessage('no-speech'));
  };
  recognition.start();

  return {
    stop: () => { try { recognition.stop(); } catch { /* already ended */ } },
    cancel: () => { cancelled = true; try { recognition.abort(); } catch { /* already ended */ } },
  };
}

export interface SynthesisLike {
  cancel: () => void;
  speak: (utterance: unknown) => void;
}

/** Talk-back with the phone's own voice. Written question always shows;
 *  this is only the audio. Returns false when the browser cannot speak. */
export function speakText(
  win: Record<string, unknown>,
  text: string,
): boolean {
  const synthesis = win.speechSynthesis as SynthesisLike | undefined;
  const Utterance = win.SpeechSynthesisUtterance as
    (new (t: string) => { lang: string; rate: number }) | undefined;
  if (!synthesis || !Utterance || !text.trim()) return false;
  synthesis.cancel();
  const utterance = new Utterance(text);
  utterance.lang = 'en-US';
  utterance.rate = 1;
  synthesis.speak(utterance);
  return true;
}

export function stopSpeaking(win: Record<string, unknown>): void {
  (win.speechSynthesis as SynthesisLike | undefined)?.cancel();
}

/**
 * iOS only lets speechSynthesis talk after a user gesture, and the
 * follow-up question arrives after a network round trip — outside the
 * tap. Speaking a silent beat inside the mic tap unlocks it.
 */
export function primeSpeech(win: Record<string, unknown>): void {
  const synthesis = win.speechSynthesis as SynthesisLike | undefined;
  const Utterance = win.SpeechSynthesisUtterance as
    (new (t: string) => { volume: number }) | undefined;
  if (!synthesis || !Utterance) return;
  const utterance = new Utterance(' ');
  utterance.volume = 0;
  synthesis.speak(utterance);
}
