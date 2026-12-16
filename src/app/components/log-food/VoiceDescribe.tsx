import { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, RotateCcw, Square, Volume2, VolumeX, X } from 'lucide-react';
import { Button } from '../ui/button';
import {
  canRecord, listenGate, listenOnce, primeSpeech, recognitionCtor, recognizerUnavailable,
  playQuestionAudio, recordOnce, speakText, speechErrorMessage, stopSpeaking,
  voiceMode, warmBrowserVoices,
} from '../../lib/speech';
import { aiService } from '../../services/aiService';

/**
 * The obvious microphone (Jake, 2026-12-12): a big leopard button at the
 * top of Describe it — tap, tell the AI what you ate, check the words,
 * send. When the AI has a follow-up question it takes over this spot as a
 * large written card, read aloud in Diana's voice, with the same
 * big microphone to answer. Typing below always works; voice is the fast
 * path, never the only one.
 */

const SOUND_KEY = 'sazon-voice-questions';

export function VoiceDescribe({ slotLabel, question, busy, onSubmit }: {
  slotLabel: string;
  question: string | null;
  busy: boolean;
  onSubmit: (text: string) => void;
}) {
  // Recorder first (clip -> our server -> ElevenLabs Scribe -> text);
  // browser speech only if recording/transcription is unavailable.
  const [mode, setMode] = useState(() => voiceMode(window as unknown as Record<string, unknown>));
  const supported = mode !== 'none';
  const [transcribing, setTranscribing] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');
  const [review, setReview] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<{ message: string; code: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem(SOUND_KEY) !== 'off');
  const sessionRef = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  const questionRef = useRef<HTMLElement>(null);
  const spokenRef = useRef<string | null>(null);
  const speakingRef = useRef(false);
  const speechTokenRef = useRef(0);
  const listeningRef = useRef(false);
  const playbackRef = useRef<{ stop: () => void } | null>(null);

  const win = () => window as unknown as Record<string, unknown>;
  const markSpeaking = (on: boolean) => { speakingRef.current = on; setSpeaking(on); };

  // Speak a question the iOS-safe way: release the recognizer that heard
  // the meal BEFORE any audio plays, and track the utterance to its real
  // end. A recognizer kept alive across TTS, or started while the voice
  // is still talking, is deaf on iPhone Safari (WebKit bug 321436;
  // Jake's phone, 2026-12-13: the follow-up mic never heard him).
  const stopQuestionAudio = () => {
    playbackRef.current?.stop();
    playbackRef.current = null;
    stopSpeaking(win());
  };

  const speakQuestion = (text: string) => {
    sessionRef.current?.cancel();
    sessionRef.current = null;
    listeningRef.current = false; setListening(false);
    stopQuestionAudio();
    const token = speechTokenRef.current + 1;
    speechTokenRef.current = token;
    markSpeaking(true);
    const finish = () => {
      if (speechTokenRef.current === token) {
        playbackRef.current = null;
        markSpeaking(false);
      }
    };
    const fallback = () => {
      if (speechTokenRef.current !== token) return;
      if (!speakText(win(), text, finish)) finish();
    };
    // Diana first. The token makes a mic tap, mute or newer question win
    // over audio that arrives late; missing ElevenLabs config, an API
    // failure or blocked autoplay uses the ranked browser voice.
    void (async () => {
      try {
        const audio = await aiService.questionVoice(text);
        if (speechTokenRef.current !== token) return;
        const playback = await playQuestionAudio(win(), audio, finish);
        if (speechTokenRef.current !== token) { playback?.stop(); return; }
        if (!playback) { fallback(); return; }
        playbackRef.current = playback;
      } catch {
        fallback();
      }
    })();
  };

  const silence = () => {
    speechTokenRef.current += 1;
    stopQuestionAudio();
    markSpeaking(false);
  };

  // A new question: bring it into view (no scroll hunting) and read it
  // aloud once. The written card is the truth either way.
  useEffect(() => {
    if (!question) { spokenRef.current = null; return; }
    questionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (spokenRef.current !== question) {
      spokenRef.current = question;
      // Release the meal recognizer either way; speak only after it.
      // Only on a new question, so muting mid-answer cannot kill the mic.
      sessionRef.current?.cancel();
      sessionRef.current = null;
      if (soundOn) speakQuestion(question);
    }
    // speakQuestion is stable enough for this effect; question drives it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [question, soundOn]);

  // Voices load asynchronously; warm the fallback before a question.
  useEffect(() => {
    warmBrowserVoices(window as unknown as Record<string, unknown>);
  }, []);

  // Leaving the screen mid-sentence must not leave the mic or voice on.
  useEffect(() => () => {
    sessionRef.current?.cancel();
    playbackRef.current?.stop();
    stopSpeaking(window as unknown as Record<string, unknown>);
  }, []);

  useEffect(() => {
    if (!listening || mode !== 'recorder') { setRecordSeconds(0); return; }
    const started = Date.now();
    const timer = window.setInterval(
      () => setRecordSeconds(Math.min(60, Math.floor((Date.now() - started) / 1000))), 250);
    return () => window.clearInterval(timer);
  }, [listening, mode]);

  const startRecorder = () => {
    setVoiceError(null); setNotice(null); setReview(null); setHeard('');
    listeningRef.current = true; setListening(true);
    const finishListening = () => { listeningRef.current = false; setListening(false); };
    sessionRef.current = recordOnce(win(), {
      onStarted: () => {},
      onAudio: async (audio, durationMs) => {
        if (durationMs > 0 && durationMs < 400) {
          finishListening(); sessionRef.current = null;
          setVoiceError({ message: 'That was too short to hear. Tap, say it, then tap Done.', code: 'too-short' });
          return;
        }
        finishListening();
        sessionRef.current = null;
        setTranscribing(true);
        try {
          const text = await aiService.transcribe(audio, durationMs);
          if (text) setReview(text);
          else setVoiceError({ message: speechErrorMessage('no-speech'), code: 'no-speech' });
        } catch (err) {
          // Scribe/config/network failure: browser speech is the next tap,
          // typing is always there. Never loop back into the same failure.
          if (recognitionCtor(win())) {
            setMode('browser');
            setNotice('Recording could not be turned into text. Tap the microphone again to try browser voice, or type it below.');
            return;
          }
          setVoiceError({
            message: err instanceof Error && err.message
              ? `${err.message.replace(/\.?$/, '.')} You can type it below.`
              : speechErrorMessage('transcribe-failed'),
            code: 'transcribe-failed',
          });
        } finally {
          setTranscribing(false);
        }
      },
      onError: (message, code) => {
        finishListening(); sessionRef.current = null;
        if ((code === 'record-failed' || code === 'audio-capture') && recognitionCtor(win())) {
          setMode('browser');
          setNotice('Switching to browser voice. Tap the microphone again, or type it below.');
          return;
        }
        setVoiceError({ message, code });
      },
    });
  };

  const start = () => {
    if (listeningRef.current || busy || transcribing) return;
    if (mode === 'none') return;
    // If the question is still being read aloud, this tap only stops it.
    // Starting the mic in the same tap is exactly what iOS would not
    // hear; the next tap is a fresh gesture with the voice stopped.
    if (listenGate(win(), speakingRef.current) === 'stopped-question') {
      speechTokenRef.current += 1;
      playbackRef.current?.stop();
      playbackRef.current = null;
      markSpeaking(false);
      setVoiceError(null);
      setNotice('Question stopped. Tap the microphone again and answer.');
      return;
    }
    // Silent TTS unlock only on the first, meal tap — never on an answer
    // tap, where queuing an utterance can steal the audio session back.
    // Recorder first, with no silent TTS unlock in the same tap: queuing
    // audio playback right before getUserMedia is the same audio-session
    // fight that left the iPhone mic deaf. The question card stays written.
    if (mode === 'recorder') { startRecorder(); return; }
    if (!question) primeSpeech(win());
    const Ctor = recognitionCtor(win());
    if (!Ctor) return;
    setVoiceError(null); setNotice(null); setReview(null); setHeard('');
    listeningRef.current = true; setListening(true);
    const finishListening = () => { listeningRef.current = false; setListening(false); };
    try {
      sessionRef.current = listenOnce(Ctor, {
        onTranscript: setHeard,
        onDone: (text) => { finishListening(); setHeard(''); setReview(text); },
        onError: (message, code) => {
          finishListening();
          // The browser's recognizer can't work here: switch this phone to
          // the recorder. Next tap is a fresh gesture for the mic prompt.
          if (recognizerUnavailable(code) && canRecord(win())) {
            setMode('recorder');
            setNotice('Switching to a different voice method. Tap the microphone again.');
            return;
          }
          setVoiceError({ message, code });
        },
      });
    } catch {
      finishListening();
      if (canRecord(win())) {
        setMode('recorder');
        setNotice('Switching to a different voice method. Tap the microphone again.');
        return;
      }
      setVoiceError({
        message: 'Voice did not start. Type what you ate below instead.', code: 'start-threw',
      });
    }
  };

  const cancel = () => {
    sessionRef.current?.cancel();
    sessionRef.current = null;
    listeningRef.current = false;
    setListening(false); setHeard(''); setReview(null);
  };

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    localStorage.setItem(SOUND_KEY, next ? 'on' : 'off');
    if (!next) silence();
  };

  const micButton = (label: string, hint: string) => (
    <button type="button" onClick={start} disabled={busy || transcribing}
      aria-label={label}
      className="sazon-leopard-cta w-full min-h-[84px] rounded-[22px] px-5 py-4 flex items-center gap-4 text-left disabled:opacity-60">
      <span className="w-14 h-14 rounded-full bg-white/95 grid place-items-center flex-shrink-0 shadow">
        <Mic className="w-8 h-8 text-[var(--sazon-burgundy)]" aria-hidden />
      </span>
      <span className="min-w-0">
        <span className="block text-[19px] font-extrabold leading-tight">{label}</span>
        <span className="block text-[13px] font-semibold opacity-90 mt-0.5">{hint}</span>
      </span>
    </button>
  );

  const listeningCard = (
    <div className="rounded-[22px] border-2 border-[var(--sazon-burgundy)] bg-[#F7ECEF] p-4" role="status">
      <p className="flex items-center gap-2.5 text-[17px] font-extrabold text-[var(--sazon-burgundy-deep)]">
        <span className="relative flex w-3.5 h-3.5" aria-hidden>
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--sazon-burgundy)] opacity-60" />
          <span className="relative inline-flex rounded-full w-3.5 h-3.5 bg-[var(--sazon-burgundy)]" />
        </span>
        {mode === 'recorder' ? `Recording ${recordSeconds}s… say it, then tap Done` : 'Listening… just say what you ate'}
      </p>
      <p className="text-[17px] leading-relaxed text-[var(--sazon-espresso)] mt-2.5 min-h-[52px]" aria-live="polite">
        {heard || <span className="text-[var(--sazon-muted)]">“Two eggs, sourdough toast with butter, and a latte…”</span>}
      </p>
      <div className="flex gap-2 mt-3">
        <Button variant="exotic" size="lg" className="flex-1" onClick={() => sessionRef.current?.stop()}>
          <Square className="w-4 h-4" /> Done talking
        </Button>
        <Button size="lg" variant="outline" onClick={cancel} aria-label="Cancel voice">
          <X className="w-5 h-5" />
        </Button>
      </div>
    </div>
  );

  const transcribingCard = (
    <div className="rounded-[22px] border border-[var(--sazon-border)] bg-[var(--sazon-surface)] p-4 flex items-center gap-3" role="status">
      <Loader2 className="w-5 h-5 animate-spin text-[var(--sazon-burgundy)]" aria-hidden />
      <p className="text-[16px] font-bold text-[var(--sazon-espresso)]">Turning your words into text…</p>
    </div>
  );

  const reviewCard = review !== null && (
    <div className="rounded-[22px] border border-[var(--sazon-border)] bg-[var(--sazon-surface)] p-4">
      <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-burgundy)]">
        Here's what I heard — fix anything
      </p>
      <textarea value={review} onChange={(e) => setReview(e.target.value)} rows={3}
        aria-label="What you said, editable"
        className="w-full mt-2 rounded-[16px] border border-[var(--sazon-border-soft)] bg-white px-3.5 py-3 text-[16px] leading-relaxed text-[var(--sazon-espresso)]" />
      <div className="flex gap-2 mt-3">
        <Button variant="exotic" size="lg" className="flex-1"
          disabled={!review.trim() || busy}
          onClick={() => { const text = review.trim(); setReview(null); onSubmit(text); }}>
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          {question ? 'Send answer' : "That's right — add it"}
        </Button>
        <Button size="lg" variant="outline" onClick={start} aria-label="Say it again">
          <RotateCcw className="w-5 h-5" />
        </Button>
        <Button size="lg" variant="outline" onClick={cancel} aria-label="Throw that away">
          <X className="w-5 h-5" />
        </Button>
      </div>
    </div>
  );

  if (question) {
    return (
      <section ref={questionRef} aria-label="One quick question"
        className="rounded-[24px] border-2 border-[var(--sazon-burgundy)] bg-[#F7ECEF] p-5 shadow-[0_14px_30px_rgba(92,17,32,0.14)]">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] font-black uppercase tracking-[0.16em] text-[var(--sazon-burgundy)]">
            One quick question
          </p>
          <div className="flex gap-1.5">
            {soundOn && (
              <button type="button" aria-label="Hear the question again"
                onClick={() => speakQuestion(question)}
                className="w-10 h-10 rounded-full bg-white border border-[var(--sazon-border)] grid place-items-center">
                <RotateCcw className="w-4.5 h-4.5 text-[var(--sazon-burgundy)]" />
              </button>
            )}
            <button type="button" onClick={toggleSound}
              aria-label={soundOn ? 'Mute spoken questions' : 'Read questions aloud'}
              aria-pressed={soundOn}
              className="w-10 h-10 rounded-full bg-white border border-[var(--sazon-border)] grid place-items-center">
              {soundOn
                ? <Volume2 className="w-5 h-5 text-[var(--sazon-burgundy)]" />
                : <VolumeX className="w-5 h-5 text-[var(--sazon-muted)]" />}
            </button>
          </div>
        </div>
        <p className="sazon-display text-[24px] leading-[1.25] text-[var(--sazon-espresso)] mt-2" aria-live="polite">
          {question}
        </p>
        <div className="mt-4">
          {listening ? listeningCard
            : transcribing ? transcribingCard
            : review !== null ? reviewCard
            : supported ? micButton('Tap and answer', speaking ? 'Tap to stop the question, then tap again' : 'Or type your answer below')
            : <p className="text-[15px] font-semibold text-[var(--sazon-espresso)]">Type your answer below.</p>}
        </div>
        {notice && <p className="text-sm font-semibold text-[var(--sazon-espresso)] leading-relaxed mt-3" role="status">{notice}</p>}
        {voiceError && (
          <p className="text-sm font-semibold text-[var(--sazon-burgundy)] leading-relaxed mt-3">
            {voiceError.message}{' '}
            <span className="text-[11px] font-medium text-[var(--sazon-faint)]">(voice: {voiceError.code})</span>
          </p>
        )}
      </section>
    );
  }

  return (
    <div>
      {listening ? listeningCard
        : transcribing ? transcribingCard
        : review !== null ? reviewCard
        : supported
          ? micButton('Tap and tell me what you ate', `Say your ${slotLabel.toLowerCase()} out loud — no typing`)
          : (
            <p className="rounded-[18px] bg-[var(--sazon-taupe-soft)] px-4 py-3 text-sm font-semibold text-[var(--sazon-espresso)] flex items-center gap-2.5">
              <Mic className="w-5 h-5 text-[var(--sazon-muted)] flex-shrink-0" aria-hidden />
              Voice isn't available in this browser — type what you ate below.
            </p>
          )}
      {notice && <p className="text-sm font-semibold text-[var(--sazon-espresso)] leading-relaxed mt-3" role="status">{notice}</p>}
        {voiceError && (
          <p className="text-sm font-semibold text-[var(--sazon-burgundy)] leading-relaxed mt-3">
            {voiceError.message}{' '}
            <span className="text-[11px] font-medium text-[var(--sazon-faint)]">(voice: {voiceError.code})</span>
          </p>
        )}
      {supported && !listening && !transcribing && review === null && (
        <p className="text-[11.5px] text-[var(--sazon-faint)] mt-2 px-1">
          {mode === 'recorder'
            ? 'Your short clip goes to our server and ElevenLabs to turn into text. We do not store the audio.'
            : 'Your browser turns speech into text; we only get the words, never a recording.'}
        </p>
      )}
    </div>
  );
}
