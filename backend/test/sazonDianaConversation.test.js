/** Diana taking the order: every turn talks, corrections revise, only a
 *  clean yes logs. Mocked only — no live AI or ElevenLabs spend. */
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { followUpRules } = require('../src/services/aiService');

let speech; let convo;
before(async () => {
  speech = await import('../../src/app/lib/speech.ts');
  convo = await import('../../src/app/lib/conversation.ts');
});
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const voice = () => read('../../src/app/components/log-food/VoiceDescribe.tsx');
const log = () => read('../../src/app/screens/LogFood.tsx');

const items = [
  { name: 'Eggs', quantity: 2, unit: 'whole', calories: 143, protein: 12.6, carbs: 0.7, fat: 9.5 },
  { name: 'Sourdough', quantity: 1, unit: 'slice', calories: 120, protein: 4, carbs: 22, fat: 1 },
];

test('a complete meal still gets a spoken read-back with real summed macros', () => {
  const text = convo.confirmationText('Got it: two eggs and a slice of sourdough.', items);
  assert.match(text, /two eggs/);
  assert.match(text, /about 263 calories, with 17 grams of protein, 23 carbs, and 11 fat\. Does that sound right\?/);
  assert.match(convo.confirmationText('', items), /2 whole Eggs/);
  // Done no longer clears the voice: it becomes a confirm turn.
  assert.match(log(), /kind: 'confirm', text/);
  assert.match(voice(), /Every Diana turn talks/);
});

test('only a clean yes logs; corrections go back to Diana', () => {
  for (const yes of ['Yes', 'yeah, log it', 'Sounds right.', 'perfect', 'ok log it please']) {
    assert.equal(convo.isLogConfirmation(yes), true, yes);
  }
  for (const no of ['yes, but no cheese', 'no, one egg', 'actually add a coffee', 'no', 'yes and a latte']) {
    assert.equal(convo.isLogConfirmation(no), false, no);
  }
  assert.match(log(), /turn\?\.kind === 'confirm' && isLogConfirmation\(message\)/);
  // Revisions replace the order, never duplicate it.
  assert.match(log(), /ai-conversation-/);
  assert.match(log(), /prev\.filter\(\(x\) => !x\.foodItem\.id\?\.startsWith\('ai-conversation-'\)\)/);
});

test('more than two questions allowed; skip means estimate; brake at eight', () => {
  const ai = read('../src/services/aiService.js');
  assert.match(followUpRules(Array(5).fill({ role: 'assistant', content: 'q' })),
    /Keep the conversation going/);
  assert.match(ai, /I don't know, skip/);
  assert.match(ai, /normal portions/);
  assert.match(ai, /butter or spray/);
  assert.match(ai, /Under 35 words/);
  assert.match(ai, /never lectures/);
});

test('one unlocked player reused; blocked autoplay is reported, not swallowed', async () => {
  let made = 0; const plays = [];
  const win = {
    URL: { createObjectURL: () => 'blob:turn', revokeObjectURL: () => {} },
    Audio: class {
      constructor() { made += 1; this.currentTime = 0; }
      async play() { plays.push(this.src); }
      pause() {}
    },
  };
  speech.prepareDianaAudio(win);
  speech.unlockDianaAudio(win); // Done-talking tap
  const first = await speech.playDianaAudio(win, new Blob(['a']));
  const second = await speech.playDianaAudio(win, new Blob(['b']));
  assert.equal(made, 1); // same element every turn
  assert.equal(first.error, null); assert.equal(second.error, null);
  assert.match(plays[0], /data:audio\/wav/);

  const blocked = {
    URL: win.URL,
    Audio: class { async play() { throw new Error('NotAllowedError'); } pause() {} },
  };
  const result = await speech.playDianaAudio(blocked, new Blob(['x']));
  assert.equal(result.playback, null);
  assert.equal(result.error, 'autoplay-blocked');
  assert.match(voice(), /Hear Diana/); // Play tap, clip already cached
  assert.match(voice(), /PHONE VOICE — not Diana/);
  assert.match(voice(), /Diana's voice · Eleven v4/);
  assert.match(voice(), /unlockDianaAudio\(win\(\)\)/);
});

test('quality: no review tap, fast text model, v4 reference TTS', () => {
  assert.doesNotMatch(voice(), /Here's what I heard/);
  assert.match(voice(), /if \(text\) onSubmit\(text\)/);
  assert.match(voice(), /Diana is thinking/); // thinking state immediately
  const ai = read('../src/services/aiService.js');
  assert.match(ai, /getModel\(hasImages \? 'default' : 'fast'\)/);
  const controller = read('../src/controllers/aiController.js');
  const chat = controller.slice(controller.indexOf('const logChat'), controller.indexOf('const logPhoto'));
  assert.doesNotMatch(chat, /getTodayConsumed/);
  const tts = read('../src/services/ai/dianaVoice.js');
  assert.match(tts, /DEFAULT_MODEL_ID = 'eleven_v4'/);
  assert.match(tts, /mp3_44100_128/);
  assert.doesNotMatch(tts, /output_format=mp3_22050_32/);
  assert.match(tts, /MAX_QUESTION_CHARS = 640/);
});

test('conversation visible, restart, logged confirmation, mic cleanup kept', () => {
  assert.match(voice(), /Your conversation with Diana/);
  assert.match(voice(), /Start over/);
  assert.match(voice(), /Sounds right — log it/);
  assert.match(voice(), /sessionRef\.current\?\.cancel\(\)/);
  assert.equal(convo.loggedText('Breakfast', 263),
    "Perfect, I logged your breakfast. That's 263 calories, and you're all set.");
  assert.match(log(), /kind: 'logged'/);
});
