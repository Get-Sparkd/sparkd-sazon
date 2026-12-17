import { useEffect, useRef, useState } from 'react';
import { Check, Loader2, Mic, Play, RotateCcw, Square, Volume2, VolumeX, X } from 'lucide-react';
import { Button } from '../ui/button';
import {
  canRecord, listenGate, listenOnce, playDianaAudio, prepareDianaAudio,
  primeSpeech, recognitionCtor, recognizerUnavailable, recordOnce, speakText,
  speechErrorMessage, stopSpeaking, unlockDianaAudio, voiceMode, warmBrowserVoices,
} from '../../lib/speech';
import { aiService, type ChatMessage } from '../../services/aiService';
import type { DianaTurn } from '../../lib/conversation';

/**
 * Talking to Diana (Jake, 2026-12-16: "more conversational until it
 * gets the information it needs... smart too and quick like a waitress
 * taking an order"). One big mic: speak, tap Done, and she ALWAYS talks
 * back — a short question when something material is missing, the
 * read-back with macros when the order is complete, a quick "logged"
 * after. No review tap in between; the conversation stays written on
 * screen, corrections are just the next thing you say, and typing below
 * always works.
 */

const SOUND_KEY = 'sazon-voice-questions';

export function VoiceDescribe({ slotLabel, turn, turns, busy, onSubmit, onLogIt, onRestart }: {
  slotLabel: string;
  turn: DianaTurn | null;
  turns: ChatMessage[];
  busy: boolean;
  onSubmit: (text: string) => void;
  onLogIt: () => void;
  onRestart: () => void;
}) {
  const question = turn?.kind === 'question' ? turn.text : null;
  // Recorder first (clip -> our server -> ElevenLabs Scribe -> text);
  // browser speech only if recording/transcription is unavailable.
  const [mode, setMode] = useState(() => voiceMode(window as unknown as Record<string, unknown>));
  const supported = mode !== 'none';
  const [transcribing, setTranscribing] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');
  const [voiceError, setVoiceError] = useState<{ message: string; code: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem(SOUND_KEY) !== 'off');
  const sessionRef = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  const questionRef = useRef<HTMLElement>(null);
  const spokenRef = useRef<number | null>(null);
  const [audioNote, setAudioNote] = useState<string | null>(null);
  const [needsPlayTap, setNeedsPlayTap] = useState(false);
  // The turn's generated audio, kept so replay / a blocked-autoplay Play
  // tap is instant and never pays for the same sentence twice.
  const clipRef = useRef<{ id: number; audio: Blob; model: string } | null>(null);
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

  const speakTurn = (next: DianaTurn) => {
    sessionRef.current?.cancel();
    sessionRef.current = null;
    listeningRef.current = false; setListening(false);
    stopQuestionAudio();
    setNeedsPlayTap(false);
    const token = speechTokenRef.current + 1;
    speechTokenRef.current = token;
    markSpeaking(true);
    const finish = () => {
      if (speechTokenRef.current === token) {
        playbackRef.current = null;
        markSpeaking(false);
      }
    };
    const fallback = (code: string) => {
      if (speechTokenRef.current !== token) return;
      // Never silent about silence: say whose voice this is and why.
      setAudioNote(`PHONE VOICE — not Diana. Her voice was unavailable (${code}).`);
      if (!speakText(win(), next.text, finish)) finish();
    };
    void (async () => {
      try {
        const clip = clipRef.current?.id === next.id
          ? clipRef.current
          : { id: next.id, ...(await aiService.questionVoice(next.text)) };
        if (speechTokenRef.current !== token) return;
        clipRef.current = clip;
        const { audio, model } = clip;
        const { playback, error } = await playDianaAudio(win(), audio, finish);
        if (speechTokenRef.current !== token) { playback?.stop(); return; }
        if (!playback) {
          // iOS refused playback outside the tap. The clip is already
          // here, so one Play tap plays Diana instantly.
          finish();
          setNeedsPlayTap(true);
          setAudioNote(`Your phone blocked automatic audio (${error || 'autoplay-blocked'}).`);
          return;
        }
        setAudioNote(model === 'eleven_v4'
          ? "Diana's voice · Eleven v4"
          : `Diana's voice · backup model${model ? ` (${model})` : ''} — not v4.`);
        playbackRef.current = playback;
      } catch (err) {
        const code = (err as { code?: string; status?: number })?.code
          || String((err as { status?: number })?.status || 'voice-failed');
        fallback(code);
      }
    })();
  };

  const silence = () => {
    speechTokenRef.current += 1;
    stopQuestionAudio();
    markSpeaking(false);
  };

  // Every Diana turn talks: question, read-back, or logged. Bring it
  // into view and speak it once; the written card is the truth either way.
  useEffect(() => {
    if (!turn) { spokenRef.current = null; return; }
    questionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (spokenRef.current !== turn.id) {
      spokenRef.current = turn.id;
      sessionRef.current?.cancel();
      sessionRef.current = null;
      if (soundOn) speakTurn(turn);
    }
    // speakTurn is stable enough for this effect; the turn drives it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turn, soundOn]);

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
    setVoiceError(null); setNotice(null); setHeard('');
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
          if (text) onSubmit(text); // straight to Diana, no review tap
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
    prepareDianaAudio(win()); // shared player exists before any turn
    // If the question is still being read aloud, this tap only stops it.
    // Starting the mic in the same tap is exactly what iOS would not
    // hear; the next tap is a fresh gesture with the voice stopped.
    if (listenGate(win(), speakingRef.current) === 'stopped-question') {
      speechTokenRef.current += 1;
      playbackRef.current?.stop();
      playbackRef.current = null;
      markSpeaking(false);
      setVoiceError(null);
      setNotice('Diana stopped. Tap the microphone again and answer.');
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
    setVoiceError(null); setNotice(null); setHeard('');
    listeningRef.current = true; setListening(true);
    const finishListening = () => { listeningRef.current = false; setListening(false); };
    try {
      sessionRef.current = listenOnce(Ctor, {
        onTranscript: setHeard,
        onDone: (text) => { finishListening(); setHeard(''); onSubmit(text); },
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
    setListening(false); setHeard('');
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
        {mode === 'recorder' ? `Listening ${recordSeconds}s… tap Done when you're finished` : 'Listening… just talk to Diana'}
      </p>
      <p className="text-[17px] leading-relaxed text-[var(--sazon-espresso)] mt-2.5 min-h-[52px]" aria-live="polite">
        {heard || <span className="text-[var(--sazon-muted)]">“Two eggs, sourdough toast with butter, and a latte…”</span>}
      </p>
      <div className="flex gap-2 mt-3">
        <Button variant="exotic" size="lg" className="flex-1" onClick={() => { sessionRef.current?.stop(); unlockDianaAudio(win()); }}>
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
      <p className="text-[16px] font-bold text-[var(--sazon-espresso)]">Got it — one sec…</p>
    </div>
  );

  const thinkingCard = (
    <div className="rounded-[22px] border border-[var(--sazon-border)] bg-[var(--sazon-surface)] p-4 flex items-center gap-3" role="status">
      <Loader2 className="w-5 h-5 animate-spin text-[var(--sazon-burgundy)]" aria-hidden />
      <p className="text-[16px] font-bold text-[var(--sazon-espresso)]">Diana is thinking…</p>
    </div>
  );

  // The conversation so far, written. The current Diana turn is the big
  // card below, so it is not repeated here.
  const prior = turn && turn.kind !== 'logged' && turns.at(-1)?.role === 'assistant'
    ? turns.slice(0, -1) : turns;
  const transcript = prior.length > 0 && (
    <ol className="space-y-1.5 mb-3" aria-label="Your conversation with Diana">
      {prior.map((m, i) => (
        <li key={i} className={`text-[13.5px] leading-relaxed ${m.role === 'user'
          ? 'text-[var(--sazon-espresso)] font-semibold'
          : 'text-[var(--sazon-muted)]'}`}>
          <span className="font-black uppercase tracking-wider text-[10px] text-[var(--sazon-burgundy)]">
            {m.role === 'user' ? 'You ' : 'Diana '}
          </span>
          {m.content}
        </li>
      ))}
    </ol>
  );

  const notes = (
    <>
      {audioNote && <p className="text-sm font-black text-[var(--sazon-burgundy)] bg-white border border-[var(--sazon-burgundy)] rounded-[14px] px-3 py-2 leading-relaxed mt-3" role="status">{audioNote}</p>}
      {notice && <p className="text-sm font-semibold text-[var(--sazon-espresso)] leading-relaxed mt-3" role="status">{notice}</p>}
      {voiceError && (
        <p className="text-sm font-semibold text-[var(--sazon-burgundy)] leading-relaxed mt-3">
          {voiceError.message}{' '}
          <span className="text-[11px] font-medium text-[var(--sazon-faint)]">(voice: {voiceError.code})</span>
        </p>
      )}
    </>
  );

  if (turn) {
    const heading = turn.kind === 'question' ? 'Diana asks'
      : turn.kind === 'confirm' ? 'Diana reads it back' : 'Done';
    return (
      <div>
        {transcript}
        <section ref={questionRef} aria-label={heading}
          className="rounded-[24px] border-2 border-[var(--sazon-burgundy)] bg-[#F7ECEF] p-5 shadow-[0_14px_30px_rgba(92,17,32,0.14)]">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[11px] font-black uppercase tracking-[0.16em] text-[var(--sazon-burgundy)]">
              {heading}{speaking ? ' · talking…' : ''}
            </p>
            <div className="flex gap-1.5">
              {soundOn && (
                <button type="button" aria-label="Hear Diana again"
                  onClick={() => { unlockDianaAudio(win()); speakTurn(turn); }}
                  className="w-10 h-10 rounded-full bg-white border border-[var(--sazon-border)] grid place-items-center">
                  <RotateCcw className="w-4.5 h-4.5 text-[var(--sazon-burgundy)]" />
                </button>
              )}
              <button type="button" onClick={toggleSound}
                aria-label={soundOn ? 'Mute Diana' : 'Hear Diana aloud'}
                aria-pressed={soundOn}
                className="w-10 h-10 rounded-full bg-white border border-[var(--sazon-border)] grid place-items-center">
                {soundOn
                  ? <Volume2 className="w-5 h-5 text-[var(--sazon-burgundy)]" />
                  : <VolumeX className="w-5 h-5 text-[var(--sazon-muted)]" />}
              </button>
            </div>
          </div>
          <p className="sazon-display text-[24px] leading-[1.25] text-[var(--sazon-espresso)] mt-2" aria-live="polite">
            {turn.text}
          </p>
          {needsPlayTap && soundOn && (
            <Button variant="exotic" size="lg" className="w-full mt-3"
              onClick={() => { unlockDianaAudio(win()); speakTurn(turn); }}>
              <Play className="w-4 h-4" /> Hear Diana
            </Button>
          )}
          <div className="mt-4 space-y-2">
            {listening ? listeningCard
              : transcribing ? transcribingCard
              : busy ? thinkingCard
              : (
                <>
                  {supported
                    ? micButton(
                      speaking ? 'Diana is speaking…'
                        : turn.kind === 'logged' ? 'Tap to talk to Diana'
                        : 'Tap to answer Diana',
                      speaking ? 'Tap to interrupt her, then tap again to talk'
                        : turn.kind === 'confirm' ? 'Say “yes” to log it, or tell her what to change'
                        : 'Same button, whole conversation — or type below')
                    : <p className="text-[15px] font-semibold text-[var(--sazon-espresso)]">Type below.</p>}
                  {turn.kind === 'confirm' && (
                    <Button variant="outline" size="lg" className="w-full"
                      onClick={() => { unlockDianaAudio(win()); silence(); onLogIt(); }}>
                      <Check className="w-4 h-4" /> Sounds right — log it
                    </Button>
                  )}
                  {turn.kind !== 'logged' && (
                    <button type="button" onClick={() => { silence(); onRestart(); }}
                      className="text-[13px] font-bold text-[var(--sazon-muted)] px-1 py-1">
                      Start over
                    </button>
                  )}
                </>
              )}
          </div>
          {notes}
        </section>
      </div>
    );
  }

  return (
    <div>
      {transcript}
      {listening ? listeningCard
        : transcribing ? transcribingCard
        : busy ? thinkingCard
        : supported
          ? micButton('Tap to talk to Diana', `Two-way: she takes your ${slotLabel.toLowerCase()} order and talks back`)
          : (
            <p className="rounded-[18px] bg-[var(--sazon-taupe-soft)] px-4 py-3 text-sm font-semibold text-[var(--sazon-espresso)] flex items-center gap-2.5">
              <Mic className="w-5 h-5 text-[var(--sazon-muted)] flex-shrink-0" aria-hidden />
              Voice isn't available in this browser — type what you ate below.
            </p>
          )}
      {notes}
      {supported && !listening && !transcribing && !busy && (
        <p className="text-[11.5px] text-[var(--sazon-faint)] mt-2 px-1">
          {mode === 'recorder'
            ? 'Your short clip goes to our server and ElevenLabs to turn into text. We do not store the audio.'
            : 'Your browser turns speech into text; we only get the words, never a recording.'}
        </p>
      )}
    </div>
  );
}
