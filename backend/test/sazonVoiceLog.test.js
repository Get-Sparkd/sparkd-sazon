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

test('AI follow-ups: material only, two max, then editable estimate', () => {
  assert.match(followUpRules([]), /at most 2 more/);
  assert.match(followUpRules([]), /materially change/);
  assert.match(followUpRules([{ role: 'assistant', content: 'q' }]), /at most 1 more follow-up question,/);
  const capped = followUpRules([
    { role: 'user', content: 'burger' }, { role: 'assistant', content: 'q1' },
    { role: 'user', content: 'big' }, { role: 'assistant', content: 'q2' },
  ]);
  assert.match(capped, /Do NOT ask another/);
  assert.match(capped, /ready_to_log/);
  assert.match(capped, /correct every amount/);
  const src = fs.readFileSync(path.join(__dirname, '../src/services/aiService.js'), 'utf8');
  assert.match(src, /\$\{followUpRules\(history\)\}/);
  assert.match(src, /read aloud: one plain spoken sentence/);
});

test('logger wiring: big mic, big question, history kept, stay on Log', () => {
  const log = fs.readFileSync(
    path.join(__dirname, '../../src/app/screens/LogFood.tsx'), 'utf8');
  const voice = fs.readFileSync(
    path.join(__dirname, '../../src/app/components/log-food/VoiceDescribe.tsx'), 'utf8');
  assert.match(voice, /Tap and tell me what you ate/);
  assert.match(voice, /min-h-\[84px\]/);
  assert.match(voice, /One quick question/);
  assert.match(voice, /text-\[24px\]/);
  assert.match(voice, /Tap and answer/);
  assert.match(voice, /scrollIntoView/);
  assert.match(voice, /never a recording/);
  // Same AI conversation across answers; question is state, not a note.
  assert.match(log, /aiService\.logChat\(message, historyRef\.current, choice\.type\)/);
  assert.match(log, /else setQuestion\(result\.reply/);
  assert.match(log, /setDescribeText\(message\);/); // failed call keeps her words
  // PR #24: logging still finishes in place, no navigation in finish().
  const finish = log.slice(log.indexOf('const finish'), log.indexOf('const logStaged'));
  assert.doesNotMatch(finish, /^\s*navigate\(/m);
  assert.match(finish, /setQuestion\(null\)/);
});
