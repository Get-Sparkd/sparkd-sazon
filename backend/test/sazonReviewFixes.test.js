/**
 * Review-fixes regression suite (backend core): planner lunch/dinner pool,
 * unassigned reflow, expected error codes, local usernames, boot/env,
 * legacy backfill + indexes, validation, past-day snapshots, seed/food/AI
 * setup, upsert races. Unit tests always run; integration needs a real
 * (local) Mongo and is skipped unless SAZON_TEST_MONGODB_URI points at a
 * throwaway database, e.g.
 *   SAZON_TEST_MONGODB_URI=mongodb://127.0.0.1:27099/sazon-test npm test
 * Own database (name + "-reviewfixes"), dropped at the start.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const path = require('path');

const { validateEnv, corsOrigins } = require('../src/config/env');
const { isRealDateString } = require('../src/utils/dates');
const planner = require('../src/services/sazon/planner');

test('env validation is clear; CORS is an allowlist with local dev default', () => {
  assert.throws(() => validateEnv({}), /MONGODB_URI, JWT_SECRET, JWT_REFRESH_SECRET/);
  assert.throws(() => validateEnv({ MONGODB_URI: 'postgres://x', JWT_SECRET: 'a', JWT_REFRESH_SECRET: 'b' }), /mongodb/);
  assert.equal(validateEnv({ MONGODB_URI: 'mongodb://127.0.0.1/db', JWT_SECRET: 'a', JWT_REFRESH_SECRET: 'b' }), true);
  assert.deepEqual(corsOrigins({}), ['http://localhost:5173', 'http://127.0.0.1:5173']);
  assert.deepEqual(corsOrigins({ CORS_ORIGIN: 'https://a.example.com/, https://b.example.com' }),
    ['https://a.example.com', 'https://b.example.com']);
});

test('real calendar dates only', () => {
  assert.equal(isRealDateString('2026-02-28'), true);
  assert.equal(isRealDateString('2026-02-31'), false);
  assert.equal(isRealDateString('2026-13-01'), false);
  assert.equal(isRealDateString('2026-2-3'), false);
});

test('planner pools dual lunch/dinner occasions, singles stay capped', () => {
  const dual = () => ({ group: 'lunch_dinner', category: 'lunch', times: null });
  const run = (group, occasions = { lunch: 7, dinner: 7 }) => {
    planner.defaultLunchDinnerTimes(group, occasions);
    return group.map((s) => s.times);
  };
  assert.deepEqual(run([dual()]), [14]); // was 7: half a week of groceries
  assert.deepEqual(run([dual(), dual()]), [7, 7]);
  assert.deepEqual(run([dual(), dual(), dual()]), [5, 5, 4]);
  assert.deepEqual(run([{ group: 'lunch', category: 'lunch', times: null }]), [7]);
  assert.deepEqual(run([{ group: 'lunch', category: 'lunch', times: null },
    { group: 'dinner', category: 'dinner', times: null }]), [7, 7]);
  assert.deepEqual(run([dual(), { group: 'dinner', category: 'dinner', times: null }]), [7, 7]);
  // Explicit dinner counts reserve their occasions; the dual fills the rest.
  assert.deepEqual(run([{ group: 'dinner', category: 'dinner', times: 7 }, dual()]), [7, 7]);
  assert.equal(run(Array.from({ length: 20 }, dual)).every((t) => t === 1), true);
  assert.deepEqual(run([dual()], { lunch: 0, dinner: 7 }), [7]);
  assert.deepEqual(planner.attributeDual(14, { lunch: 7, dinner: 7 }, { lunch: 0, dinner: 0 }),
    { lunch: 7, dinner: 7 });
  assert.deepEqual(planner.attributeDual(10, { lunch: 7, dinner: 7 }, { lunch: 0, dinner: 0 }),
    { lunch: 5, dinner: 5 });
});

test('usernames are local (no AI provider in the path)', async () => {
  const { generateUniqueUsername } = require('../src/utils/usernameGenerator');
  const saved = { ...process.env };
  delete process.env.ANTHROPIC_API_KEY; delete process.env.OPENAI_API_KEY;
  try {
    assert.match(await generateUniqueUsername(), /^[a-z]+-[a-z-]+-[a-z0-9]{5}$/);
  } finally { Object.assign(process.env, saved); }
});

test('AI with no key is a clean 503', () => {
  const { getModel } = require('../src/services/ai/provider');
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.AI_PROVIDER = 'anthropic';
  try {
    assert.throws(() => getModel(), (e) => e.statusCode === 503 && /not configured/.test(e.message));
  } finally {
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    delete process.env.AI_PROVIDER;
  }
});

test('dev seed refuses a non-local database by default', () => {
  let out = '';
  try {
    execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'seedSazonDev.js')], {
      env: { ...process.env, MONGODB_URI: 'mongodb+srv://u:p@cluster.example.net/db', NODE_ENV: 'development' },
      encoding: 'utf8', stdio: 'pipe',
    });
    assert.fail('seed should have refused');
  } catch (err) { out = `${err.stdout || ''}${err.stderr || ''}`; }
  assert.match(out, /refuses non-local/);
});

// ── Integration ──────────────────────────────────────────────────────────────

function testUri() {
  const base = process.env.SAZON_TEST_MONGODB_URI;
  if (!base) return null;
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, '') || '/sazon-test'}-reviewfixes`;
  return url.toString();
}
const URI = testUri();
const maybe = URI ? test : test.skip;
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const TODAY = day(0); const PAST = day(-3);
let server; let base; let mongoose; let coachToken; let clientToken;
let dualId; let lunchOnlyId; let breakfastId;

async function call(method, p, { token, body } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text, headers: res.headers };
}
const register = (email) => call('POST', '/auth/register',
  { body: { email, password: 'test-pass-1', firstName: 'T', phoneNumber: '512-555-0147' } });
const SETUP = { targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 },
  mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 2 } };
const ING = [
  { foodId: 't-chicken', amount: 150, tag: 'protein' },
  { foodId: 't-rice', amount: 150, tag: 'carb' },
  { foodId: 't-avo', amount: 50, tag: 'fat' },
  { foodId: 't-salsa', amount: 50, tag: 'fixed' },
];

before(async () => {
  if (!URI) return;
  process.env.JWT_SECRET = 'reviewfixes-test-secret';
  process.env.JWT_REFRESH_SECRET = 'reviewfixes-test-refresh';
  process.env.COACH_EMAILS = 'coach@fix.local';
  process.env.SAZON_AUTO_SEED_MENU = 'false'; // fixtures own their menu counts
  process.env.PAYWALL_ENABLED = 'false';
  process.env.CORS_ORIGIN = 'https://app.example.com';
  delete process.env.USDA_FDC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  mongoose = require('mongoose');
  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();
  const express = require('express');
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/v1/auth', require('../src/routes/authRoutes'));
  app.use('/api/v1/sazon', require('../src/routes/sazonRoutes'));
  app.use('/api/v1/meals', require('../src/routes/mealRoutes'));
  app.use('/api/v1/profile', require('../src/routes/profileRoutes'));
  app.use('/api/v1/foods', require('../src/routes/foodRoutes'));
  app.use('/api/v1/ai', require('../src/routes/aiRoutes'));
  app.use('/api/v1/settings', require('../src/routes/userSettingsRoutes'));
  app.use(require('../src/middleware/errorHandler'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  await require('../src/models/GetSparkdFood').create([
    { gsId: 't-chicken', name: 'Chicken Breast', calories: 136, protein: 28, carbs: 0, fat: 2.7, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-rice', name: 'Jasmine Rice', calories: 136, protein: 2.7, carbs: 30.7, fat: 0.3, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-avo', name: 'Avocado', calories: 160, protein: 2, carbs: 8, fat: 13.5, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-salsa', name: 'Salsa', calories: 36, protein: 1.5, carbs: 7, fat: 0.2, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-temp', name: 'Temp Food', calories: 100, protein: 10, carbs: 10, fat: 2, servingSize: 100, servingUnit: 'g' },
  ]);
  coachToken = (await register('coach@fix.local')).json.data.accessToken;
  clientToken = (await register('client@fix.local')).json.data.accessToken;
  assert.equal((await call('PUT', '/sazon/setup', { token: clientToken, body: SETUP })).status, 200);
});
after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (mongoose) await mongoose.connection.close();
});

maybe('expected failures are 409/401/404, never 500', async () => {
  assert.equal((await register('client@fix.local')).status, 409);
  assert.equal((await call('POST', '/auth/login',
    { body: { email: 'client@fix.local', password: 'wrong-pass' } })).status, 401);
  assert.equal((await call('POST', '/auth/login',
    { body: { email: 'nobody@fix.local', password: 'test-pass-1' } })).status, 401);
  assert.equal((await call('POST', '/auth/refresh', { body: { refreshToken: 'bogus.token.here' } })).status, 401);
  const oid = new mongoose.Types.ObjectId();
  assert.equal((await call('PUT', `/meals/${oid}`, { token: clientToken, body: { quantity: 2 } })).status, 404);
  assert.equal((await call('DELETE', '/meals/not-an-id', { token: clientToken })).status, 404);
});

maybe('validation: real dates, ceilings, profile, meals, slots', async () => {
  assert.equal((await call('GET', '/sazon/today?date=2026-02-31', { token: clientToken })).status, 400);
  assert.equal((await call('PUT', '/sazon/setup', { token: clientToken,
    body: { ...SETUP, targets: { ...SETUP.targets, calories: 18000 } } })).status, 400);
  assert.equal((await call('POST', '/profile', { token: clientToken,
    body: { dailyCalories: -5 } })).status, 400);
  assert.equal((await call('POST', '/profile', { token: clientToken,
    body: { macros: { protein: -1 } } })).status, 400);
  assert.equal((await call('POST', '/profile', { token: clientToken,
    body: { mealPreferences: { snacks: 99 } } })).status, 400);
  const meal = (body) => call('POST', '/meals', { token: clientToken, body: {
    type: 'snack', quantity: 100,
    foodItem: { name: 'X', servingSize: 100, servingUnit: 'g', calories: 100, protein: 5, carbs: 10, fat: 2 },
    ...body } });
  assert.equal((await meal({ quantity: -1 })).status, 400);
  assert.equal((await meal({ foodItem: { name: 'X', servingSize: 100, calories: -1 } })).status, 400);
  assert.equal((await meal({ sazonDate: '2026-02-31' })).status, 400);
  assert.equal((await meal({ sazonDate: TODAY, sazonSlotId: 'snack-9' })).status, 400);
  assert.equal((await meal({ sazonDate: TODAY, sazonSlotId: 'brunch-1' })).status, 400);
  // Food search merges verified in-memory foods when the DB has no gs-* seed.
  const foods = await call('GET', '/foods/search?q=chicken%20breast', { token: clientToken });
  assert.ok(foods.json.data.some((f) => f.id === 'gs-chicken-breast'), foods.text);
  // AI describe with no key: 503, not 500.
  assert.equal((await call('POST', '/ai/log-from-description', { token: clientToken,
    body: { description: 'two eggs', mealType: 'breakfast' } })).status, 503);
});

maybe('coach: complete publishes, publish validates, broken skipped+flagged, edits', async () => {
  const make = async (body) => {
    const r = await call('POST', '/sazon/coach/recipes', { token: coachToken,
      body: { instructions: ['Cook'], ingredients: ING, ...body } });
    assert.equal(r.status, 201, r.text);
    return r.json.data;
  };
  const dual = await make({ name: 'Dual Bowl', category: 'lunch',
    eligibleCategories: ['lunch', 'dinner'], status: 'published' });
  assert.equal(dual.status, 'published'); // complete coach creation = menu, at the top
  dualId = dual.id;
  lunchOnlyId = (await make({ name: 'Lunch Only', category: 'lunch' })).id;
  breakfastId = (await make({ name: 'Morning Bowl', category: 'breakfast' })).id;
  for (const id of [dualId, lunchOnlyId, breakfastId]) {
    assert.equal((await call('POST', `/sazon/coach/recipes/${id}/publish`,
      { token: coachToken, body: { published: true } })).status, 200);
  }
  // Broken: food deleted after the draft was made.
  const broken = await make({ name: 'Broken Bowl', category: 'lunch', status: 'draft',
    ingredients: [{ foodId: 't-temp', amount: 100, tag: 'protein' }] });
  await require('../src/models/GetSparkdFood').deleteOne({ gsId: 't-temp' });
  assert.equal((await call('POST', `/sazon/coach/recipes/${broken.id}/publish`,
    { token: coachToken, body: { published: true } })).status, 400);
  const CoachRecipe = require('../src/models/CoachRecipe');
  assert.equal((await CoachRecipe.findById(broken.id).lean()).status, 'draft');
  await CoachRecipe.updateOne({ _id: broken.id }, { $set: { status: 'published' } }); // legacy breakage
  const menu = await call('GET', `/sazon/menu?tab=lunch_dinners&date=${TODAY}`, { token: clientToken });
  assert.equal(menu.status, 200, menu.text);
  assert.ok(menu.json.data.recipes.some((r) => r.id === dualId));
  assert.ok(menu.json.data.unavailable.some((r) => r.id === broken.id));
  const list = await call('GET', '/sazon/coach/recipes', { token: coachToken });
  assert.equal(list.status, 200);
  assert.equal(list.json.data.find((r) => r.id === broken.id).broken, true);
  await CoachRecipe.updateOne({ _id: broken.id }, { $set: { status: 'draft' } });

  // Slot eligibility: breakfast cannot fill lunch; dinner menu hides lunch-only.
  assert.equal((await call('POST', '/sazon/today/slots/lunch-1/recipe',
    { token: clientToken, body: { date: TODAY, recipeId: breakfastId } })).status, 400);
  const dinnerMenu = (await call('GET',
    `/sazon/menu?tab=lunch_dinners&date=${TODAY}&slotId=dinner-1`, { token: clientToken })).json.data;
  assert.ok(dinnerMenu.recipes.some((r) => r.id === dualId));
  assert.ok(!dinnerMenu.recipes.some((r) => r.id === lunchOnlyId));

  // Category edit updates eligibility; dual lunch<->dinner stays dual.
  const moved = await call('PUT', `/sazon/coach/recipes/${lunchOnlyId}`,
    { token: coachToken, body: { category: 'snack' } });
  assert.deepEqual(moved.json.data.eligibleCategories, ['snack']);
  await call('PUT', `/sazon/coach/recipes/${lunchOnlyId}`, { token: coachToken, body: { category: 'lunch' } });
  const flipped = await call('PUT', `/sazon/coach/recipes/${dualId}`,
    { token: coachToken, body: { category: 'dinner' } });
  assert.deepEqual(flipped.json.data.eligibleCategories, ['lunch', 'dinner']);
  await call('PUT', `/sazon/coach/recipes/${dualId}`, { token: coachToken, body: { category: 'lunch' } });

  // Import provenance survives a panel ingredient edit of the same food.
  await CoachRecipe.updateOne({ _id: dualId, 'ingredients.foodId': 't-chicken' },
    { $set: { 'ingredients.$.originalText': '5 oz chicken', 'ingredients.$.scaleBounds': { min: 0.5, max: 2 } } });
  await call('PUT', `/sazon/coach/recipes/${dualId}`, { token: coachToken,
    body: { ingredients: ING.map((i) => (i.foodId === 't-chicken' ? { ...i, amount: 160 } : i)) } });
  const raw = await CoachRecipe.findById(dualId).lean();
  const chicken = raw.ingredients.find((i) => i.foodId === 't-chicken');
  assert.equal(chicken.originalText, '5 oz chicken');
  assert.deepEqual(chicken.scaleBounds, { min: 0.5, max: 2 });
  assert.equal(chicken.amount, 160);
});

maybe('unassigned off-menu log re-scales chosen recipes; edit and delete too', async () => {
  const token = (await register('reflow@fix.local')).json.data.accessToken;
  await call('PUT', '/sazon/setup', { token, body: SETUP });
  const dinner = async () => (await call('GET', `/sazon/today?date=${TODAY}`, { token }))
    .json.data.slots.find((s) => s.id === 'dinner-1').selection.macros;
  await call('POST', '/sazon/today/slots/dinner-1/recipe', { token, body: { date: TODAY, recipeId: dualId } });
  const before = await dinner();
  const meal = await call('POST', '/meals', { token, body: {
    type: 'lunch', quantity: 1, sazonDate: TODAY, // no slot: unassigned
    foodItem: { name: 'Pasta out', servingSize: 1, servingUnit: 'serving', calories: 650, protein: 20, carbs: 110, fat: 12 },
  } });
  assert.equal(meal.status, 201, meal.text);
  const shrunk = await dinner();
  assert.ok(shrunk.carbs < before.carbs - 10, `${before.carbs} -> ${shrunk.carbs}`);
  const id = meal.json.data._id;
  await call('PUT', `/meals/${id}`, { token, body: { quantity: 0.5 } });
  const edited = await dinner();
  assert.ok(edited.carbs > shrunk.carbs, `${shrunk.carbs} -> ${edited.carbs}`);
  await call('DELETE', `/meals/${id}`, { token });
  const restored = await dinner();
  assert.ok(Math.abs(restored.carbs - before.carbs) <= 1, `${before.carbs} vs ${restored.carbs}`);
});

maybe('past days keep their setup snapshot when targets change', async () => {
  const token = (await register('past@fix.local')).json.data.accessToken;
  await call('PUT', '/sazon/setup', { token, body: SETUP });
  await call('POST', '/sazon/today/slots/lunch-1/recipe', { token, body: { date: PAST, recipeId: dualId } });
  const pastBefore = (await call('GET', `/sazon/today?date=${PAST}`, { token })).json.data;
  await call('PUT', '/sazon/setup', { token, body: { date: TODAY,
    targets: { calories: 2600, protein: 220, carbs: 280, fat: 75 },
    mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 1 } } });
  const past = (await call('GET', `/sazon/today?date=${PAST}`, { token })).json.data;
  assert.equal(past.targets.calories, 1800);
  assert.ok(past.slots.some((s) => s.id === 'snack-2')); // counts snapshot too
  assert.deepEqual(past.slots.find((s) => s.id === 'lunch-1').selection.macros,
    pastBefore.slots.find((s) => s.id === 'lunch-1').selection.macros);
  const today = (await call('GET', `/sazon/today?date=${TODAY}`, { token })).json.data;
  assert.equal(today.targets.calories, 2600);
  assert.ok(!today.slots.some((s) => s.id === 'snack-2'));
});

maybe('legacy users: backfill unsets nulls, indexes build, login works', async () => {
  await register('legacy@fix.local');
  const users = mongoose.connection.collection('users');
  for (const idx of ['referralCode_1', 'username_1']) await users.dropIndex(idx).catch(() => {});
  await users.updateMany({ email: { $in: ['legacy@fix.local', 'client@fix.local'] } },
    { $set: { referralCode: null, username: '' } });
  await users.updateOne({ email: 'legacy@fix.local' },
    { $unset: { phoneNumber: '' }, $set: { dietaryPreference: 'keto' } });
  const db = require('../src/config/database');
  await db.backfillLegacyUsers();
  await db.ensureIndexes(); // must not throw on the two legacy docs
  const names = (await users.indexes()).map((i) => i.name);
  assert.ok(names.includes('referralCode_1') && names.includes('role_1_isDemoAccount_1')
    && names.includes('passwordResetTokenHash_1'), names.join(','));
  const login = await call('POST', '/auth/login',
    { body: { email: 'legacy@fix.local', password: 'test-pass-1' } });
  assert.equal(login.status, 200, login.text);
  assert.equal(login.json.data.user.phoneNumber, null);
  assert.ok(!('dietaryPreference' in login.json.data.user));
  assert.ok(login.json.data.user.username && login.json.data.user.referralCode);
});

maybe('first-GET races: planner, settings, streak', async () => {
  const reg = await register('race@fix.local');
  const token = reg.json.data.accessToken;
  await call('PUT', '/sazon/setup', { token, body: SETUP });
  const plans = await Promise.all(Array.from({ length: 5 }, () => call('GET', '/sazon/planner', { token })));
  assert.ok(plans.every((p) => p.status === 200), plans.map((p) => p.status).join(','));
  const settings = await Promise.all(Array.from({ length: 5 }, () => call('GET', '/settings', { token })));
  assert.ok(settings.every((p) => p.status === 200));
  const { recordActivity } = require('../src/services/streakService');
  const streaks = await Promise.all(Array.from({ length: 5 },
    () => recordActivity(reg.json.data.user._id)));
  assert.ok(streaks.every((s) => s.currentStreak === 1));
});

maybe('health reflects DB + counts; CORS allowlist and helmet on the real app', async () => {
  const app = require('../src/server');
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const url = `http://127.0.0.1:${srv.address().port}/health`;
    const ok = await fetch(url, { headers: { Origin: 'https://app.example.com' } });
    const json = await ok.json();
    assert.equal(ok.status, 200);
    assert.equal(json.database, 'up');
    assert.ok(json.counts.foods > 0 && json.counts.publishedRecipes > 0, JSON.stringify(json));
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://app.example.com');
    assert.ok(ok.headers.get('x-content-type-options')); // helmet
    const denied = await fetch(url, { headers: { Origin: 'https://evil.example.com' } });
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
  } finally { await new Promise((r) => srv.close(r)); }
});

maybe('real menu planner: dual dishes shop the whole week, not half', async () => {
  const User = require('../src/models/User');
  const coach = await User.findOne({ email: 'coach@fix.local' });
  await require('../scripts/seedMenu').seedMenu(coach);
  const CoachRecipe = require('../src/models/CoachRecipe');
  const duals = await CoachRecipe.find({ status: 'published', externalId: { $ne: null },
    eligibleCategories: { $all: ['lunch', 'dinner'] } }).limit(2).lean();
  assert.equal(duals.length, 2);
  const token = (await register('shopper@fix.local')).json.data.accessToken;
  await call('PUT', '/sazon/setup', { token, body: SETUP });
  const plan = (await call('PUT', '/sazon/planner', { token, body: { days: 7,
    selections: duals.map((r) => ({ recipeId: String(r._id), times: null })) } })).json.data;
  assert.deepEqual(plan.selections.map((s) => s.times), [7, 7]);
  assert.equal(plan.coverage.find((c) => c.kind === 'lunch').planned, 7);
  assert.equal(plan.coverage.find((c) => c.kind === 'dinner').planned, 7); // was 0/7
  assert.ok(plan.groceries.length > 0 && plan.summary.portions === 14);
  const one = (await call('PUT', '/sazon/planner', { token, body: { days: 7,
    selections: [{ recipeId: String(duals[0]._id), times: null }] } })).json.data;
  assert.equal(one.selections[0].times, 14);
});
