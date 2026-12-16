/** Voice logging: browser speech state machine (mocked recognition and
 *  synthesis), honest fallbacks, and the AI follow-up cap. No DB, no AI. */
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { followUpRules } = require('../src/services/aiService');

let speech;
before(async () => {
  speech = await import('../../src/app/lib/speech.ts');
});

function mockRecognition(script) {
  return class {
    constructor() { this.onresult = null; this.onerror = null; this.onend = null; }
    start() { script(this); }
    stop() { this.onend && this.onend(); }
    abort() { this.onend && this.onend(); }
  };
}
const result = (transcript, isFinal) => ({ isFinal, 0: { transcript } });

test('feature detection: prefixed Safari, standard, and absent (Firefox)', () => {
  const Ctor = class {};
  assert.equal(speech.recognitionCtor({ webkitSpeechRecognition: Ctor }), Ctor);
  assert.equal(speech.recognitionCtor({ SpeechRecognition: Ctor }), Ctor);
  assert.equal(speech.recognitionCtor({}), null);
});

test('one utterance: interim shown live, final handed back once', () => {
  const seen = [];
  let done = null;
  const Ctor = mockRecognition((r) => {
    assert.equal(r.continuous, false); // continuous hangs the iPhone mic
    assert.equal(r.interimResults, true);
    r.onresult({ resultIndex: 0, results: [result('two eggs', false)] });
    r.onresult({ resultIndex: 0, results: [result('two eggs and toast', true)] });
    r.onend(); r.onend();
  });
  speech.listenOnce(Ctor, {
    onTranscript: (t) => seen.push(t),
    onDone: (t) => { assert.equal(done, null); done = t; },
    onError: (m) => assert.fail(m),
  });
  assert.deepEqual(seen, ['two eggs', 'two eggs and toast']);
  assert.equal(done, 'two eggs and toast');
});

test('iOS ending without a final result keeps her words', () => {
  let done = null;
  const Ctor = mockRecognition((r) => {
    r.onresult({ resultIndex: 0, results: [result('a cheeseburger and fries', false)] });
    r.onend();
  });
  speech.listenOnce(Ctor, {
    onTranscript: () => {}, onDone: (t) => { done = t; }, onError: (m) => assert.fail(m),
  });
  assert.equal(done, 'a cheeseburger and fries');
});

test('errors: permission/no-speech/network in plain language, heard words survive', () => {
  for (const [code, pattern] of [
    ['not-allowed', /microphone is blocked.*type/i],
    ['no-speech', /didn't hear anything/i],
    ['network', /connection.*type/i],
    ['audio-capture', /No microphone/],
  ]) {
    let message = null;
    const Ctor = mockRecognition((r) => { r.onerror({ error: code }); r.onend(); });
    speech.listenOnce(Ctor, {
      onTranscript: () => {}, onDone: () => assert.fail('done'), onError: (m) => { message = m; },
    });
    assert.match(message, pattern, code);
  }
  let done = null;
  const Ctor = mockRecognition((r) => {
    r.onresult({ resultIndex: 0, results: [result('grilled chicken', false)] });
    r.onerror({ error: 'network' }); r.onend();
  });
  speech.listenOnce(Ctor, {
    onTranscript: () => {}, onDone: (t) => { done = t; }, onError: (m) => assert.fail(m),
  });
  assert.equal(done, 'grilled chicken');
});

test('cancel throws the session away silently', () => {
  let instance;
  const Ctor = mockRecognition((r) => { instance = r; });
  const session = speech.listenOnce(Ctor, {
    onTranscript: () => {}, onDone: () => assert.fail('done'), onError: (m) => assert.fail(m),
  });
  instance.onresult({ resultIndex: 0, results: [result('pizza', false)] });
  session.cancel();
});

test('talk-back: speaks the question, stops before listening, absent is false', () => {
  const spoken = [];
  let cancels = 0;
  const win = {
    speechSynthesis: { cancel: () => { cancels += 1; }, speak: (u) => spoken.push(u) },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
  };
  assert.equal(speech.speakText(win, 'Was that a restaurant burger?'), true);
  assert.equal(spoken[0].text, 'Was that a restaurant burger?');
  speech.stopSpeaking(win);
  assert.ok(cancels >= 2);
  assert.equal(speech.speakText({}, 'hello'), false);
  speech.primeSpeech(win);
  assert.equal(spoken.at(-1).volume, 0); // silent iOS unlock inside the tap
});

test('AI follow-ups: material only, no two-question cap, runaway brake', () => {
  assert.match(followUpRules([]), /no two-question limit/);
  assert.match(followUpRules([]), /materially change/);
  const three = Array.from({ length: 3 }, (_, i) => ({ role: 'assistant', content: `q${i}` }));
  assert.match(followUpRules(three), /Keep the conversation going/);
  const capped = followUpRules(
    Array.from({ length: 8 }, (_, i) => ({ role: 'assistant', content: `q${i}` })));
  assert.match(capped, /Do NOT ask another/);
  assert.match(capped, /ready_to_log/);
  const src = fs.readFileSync(path.join(__dirname, '../src/services/aiService.js'), 'utf8');
  assert.match(src, /\$\{followUpRules\(history\)\}/);
  assert.match(src, /like a great waitress/);
});

test('logger wiring: big mic, big question, history kept, stay on Log', () => {
  const log = fs.readFileSync(
    path.join(__dirname, '../../src/app/screens/LogFood.tsx'), 'utf8');
  const voice = fs.readFileSync(
    path.join(__dirname, '../../src/app/components/log-food/VoiceDescribe.tsx'), 'utf8');
  assert.match(voice, /Tap and tell me what you ate/);
  assert.match(voice, /min-h-\[84px\]/);
  assert.match(voice, /Diana asks/);
  assert.match(voice, /text-\[24px\]/);
  assert.match(voice, /Tap and answer/);
  assert.match(voice, /scrollIntoView/);
  assert.match(voice, /ElevenLabs to turn into text/);
  assert.match(voice, /do not store the audio/);
  // Same AI conversation across answers; question is state, not a note.
  assert.match(log, /aiService\.logChat\(message, previous, choice\.type\)/);
  assert.match(log, /kind: 'question'/);
  assert.match(log, /setDescribeText\(message\);/); // failed call keeps her words
  // PR #24: logging still finishes in place, no navigation in finish().
  const finish = log.slice(log.indexOf('const finish'), log.indexOf('const logStaged'));
  assert.doesNotMatch(finish, /^\s*navigate\(/m);
  assert.match(finish, /setTurn\(null\)/);
});

/* Jake's iPhone, 2026-12-13: the initial mic heard him, the follow-up
 * mic never did. The only difference was the spoken question between
 * them — recognizer kept alive across TTS, cancel() and a silent prime
 * utterance queued in the same tap that started recognition. */

function trackedRecognition(instances, scripts) {
  return class {
    constructor() {
      this.onresult = null; this.onerror = null; this.onend = null;
      this.aborts = 0; this.starts = 0;
      instances.push(this);
    }
    start() { this.starts += 1; const script = scripts.shift(); if (script) script(this); }
    stop() { this.onend && this.onend(); }
    abort() { this.aborts += 1; this.onend && this.onend(); }
  };
}
function mockSynthesis() {
  const state = { utterances: [], cancels: 0, speaking: false, pending: false };
  const win = {
    speechSynthesis: {
      get speaking() { return state.speaking; },
      get pending() { return state.pending; },
      cancel: () => { state.cancels += 1; state.speaking = false; state.pending = false; },
      speak: (u) => { state.utterances.push(u); state.speaking = true; },
    },
    SpeechSynthesisUtterance: class {
      constructor(text) { this.text = text; this.onend = null; this.onerror = null; }
    },
  };
  return { win, state };
}

test('follow-up gate: tap while the question is speaking stops it, never starts the mic', () => {
  const { win, state } = mockSynthesis();
  let tracked = false;
  speech.speakText(win, 'How much peanut butter?', () => { tracked = false; });
  tracked = true;
  // First tap: voice stopped, recognition NOT started in the same tap.
  assert.equal(speech.listenGate(win, tracked), 'stopped-question');
  assert.equal(state.speaking, false);
  tracked = false;
  // Second tap is a fresh gesture: ready.
  assert.equal(speech.listenGate(win, tracked), 'ready');
  // Browser-reported speech counts even if tracking was lost.
  state.pending = true;
  assert.equal(speech.listenGate(win, false), 'stopped-question');
  assert.equal(speech.listenGate(win, false), 'ready');
});

test('spoken question reports its real end; silent prime never re-queues', () => {
  const { win, state } = mockSynthesis();
  let ends = 0;
  speech.speakText(win, 'How much banana?', () => { ends += 1; });
  const utterance = state.utterances.at(-1);
  utterance.onend(); utterance.onend(); utterance.onerror();
  assert.equal(ends, 1);
  // primed once earlier in this file: an answer tap queues nothing.
  const before = state.utterances.length;
  speech.primeSpeech(win);
  assert.equal(state.utterances.length, before);
});

test('iOS answer sequences: interim-only, error then words, silent end with a code', () => {
  // Interim only, no final, abrupt end.
  let done = null;
  let Ctor = mockRecognition((r) => {
    r.onresult({ resultIndex: 0, results: [result('two tablespoons', false)] });
    r.onend();
  });
  speech.listenOnce(Ctor, {
    onTranscript: () => {}, onDone: (t) => { done = t; }, onError: (m) => assert.fail(m),
  });
  assert.equal(done, 'two tablespoons');
  // Error first, words after, then end: words win, no failure shown.
  done = null;
  Ctor = mockRecognition((r) => {
    r.onerror({ error: 'no-speech' });
    r.onresult({ resultIndex: 0, results: [result('a whole banana', false)] });
    r.onend();
  });
  speech.listenOnce(Ctor, {
    onTranscript: () => {}, onDone: (t) => { done = t; }, onError: (m) => assert.fail(m),
  });
  assert.equal(done, 'a whole banana');
  // Replayed result lists do not duplicate finals.
  done = null;
  Ctor = mockRecognition((r) => {
    r.onresult({ resultIndex: 0, results: [result('two ', true)] });
    r.onresult({ resultIndex: 0, results: [result('two ', true), result('tablespoons', false)] });
    r.onend();
  });
  speech.listenOnce(Ctor, {
    onTranscript: () => {}, onDone: (t) => { done = t; }, onError: (m) => assert.fail(m),
  });
  assert.equal(done, 'two tablespoons');
  // Silent end carries a diagnostic code for Jake's next phone test.
  let failure = null;
  Ctor = mockRecognition((r) => r.onend());
  speech.listenOnce(Ctor, {
    onTranscript: () => {}, onDone: () => assert.fail('done'),
    onError: (message, code) => { failure = { message, code }; },
  });
  assert.equal(failure.code, 'ended-without-results');
  assert.match(failure.message, /didn't hear anything/);
});

test('full mocked flow: meal heard, recognizer released, question spoken, fresh mic answers', () => {
  const { win, state } = mockSynthesis();
  const instances = [];
  const Ctor = trackedRecognition(instances, [
    (r) => { r.onresult({ resultIndex: 0, results: [result('toast with peanut butter and banana', true)] }); r.onend(); },
    (r) => { r.onresult({ resultIndex: 0, results: [result('two tablespoons', false)] }); r.onend(); },
  ]);
  const history = [];
  let session = null;
  let speaking = false;
  const hear = () => new Promise((resolve, reject) => {
    session = speech.listenOnce(Ctor, {
      onTranscript: () => {}, onDone: resolve, onError: (m) => reject(new Error(m)),
    });
  });
  return (async () => {
    const meal = await hear();
    history.push({ role: 'user', content: meal });
    // Question arrives: meal recognizer aborted BEFORE any TTS.
    session.cancel(); session = null;
    assert.equal(instances[0].aborts, 1);
    assert.equal(state.utterances.length, 0);
    const question = 'How much peanut butter?';
    history.push({ role: 'assistant', content: question });
    speaking = true;
    speech.speakText(win, question, () => { speaking = false; });
    // Impatient tap mid-question: stops the voice, no mic yet.
    assert.equal(speech.listenGate(win, speaking), 'stopped-question');
    speaking = false;
    assert.equal(instances.length, 1);
    // Next tap: fresh recognizer, interim-only answer kept.
    assert.equal(speech.listenGate(win, speaking), 'ready');
    const answer = await hear();
    assert.equal(instances.length, 2);
    assert.notEqual(instances[1], instances[0]);
    assert.equal(answer, 'two tablespoons');
    history.push({ role: 'user', content: answer });
    assert.deepEqual(history.map((m) => m.role), ['user', 'assistant', 'user']);
  })();
});

test('follow-up wiring: no prime on answer, tap-again notice, batched related gaps', () => {
  const voice = fs.readFileSync(
    path.join(__dirname, '../../src/app/components/log-food/VoiceDescribe.tsx'), 'utf8');
  assert.match(voice, /if \(!question\) primeSpeech/);
  assert.match(voice, /listenGate\(win\(\), speakingRef\.current\) === 'stopped-question'/);
  assert.match(voice, /Diana stopped\. Tap the microphone again and answer\./);
  assert.match(voice, /\(voice: \{voiceError\.code\}\)/);
  assert.doesNotMatch(voice, /setTimeout/); // no timer breaks Safari's gesture
  const ai = fs.readFileSync(path.join(__dirname, '../src/services/aiService.js'), 'utf8');
  assert.match(ai, /batch them like a waitress/);
  assert.match(ai, /Never more than two/);
  assert.match(ai, /Infer the obvious/);
  assert.match(ai, /just estimate it/);
  assert.match(ai, /FULL revised meal/);
});
