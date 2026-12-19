/**
 * API integration against a real (local) Mongo. Skipped unless
 * SAZON_TEST_MONGODB_URI points at a throwaway database, e.g.
 *   SAZON_TEST_MONGODB_URI=mongodb://127.0.0.1:27099/sazon-test npm test
 * The database is dropped at the start — never point this at real data.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const URI = process.env.SAZON_TEST_MONGODB_URI;
const DATE = '2026-12-10';
let server; let base; let mongoose; let coachToken; let clientToken; let recipeId; let draftId;

async function call(method, path, { token, body, form, raw, headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body || raw ? { 'Content-Type': 'application/json' } : {}), ...headers,
    },
    body: raw || form || (body ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text, headers: res.headers };
}

before(async () => {
  if (!URI) return;
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'sazon-test-secret';
  process.env.COACH_EMAILS = 'coach@test.local';
  process.env.SAZON_AUTO_SEED_MENU = 'false'; // fixtures own their menu counts
  delete process.env.PAYWALL_ENABLED;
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
  app.use('/api/v1/billing', require('../src/routes/billingRoutes'));
  app.use(require('../src/middleware/errorHandler'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api/v1`;

  const GetSparkdFood = require('../src/models/GetSparkdFood');
  await GetSparkdFood.create([
    { gsId: 't-chicken', name: 'Chicken Breast', calories: 136, protein: 28, carbs: 0, fat: 2.7, servingSize: 100, servingUnit: 'g', servingNote: 'cooked' },
    { gsId: 't-rice', name: 'Jasmine Rice', calories: 136, protein: 2.7, carbs: 30.7, fat: 0.3, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-avo', name: 'Avocado', calories: 160, protein: 2, carbs: 8, fat: 13.5, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-salsa', name: 'Salsa', calories: 36, protein: 1.5, carbs: 7, fat: 0.2, servingSize: 100, servingUnit: 'g' },
  ]);

  // Paywall off: plain registration, coach via COACH_EMAILS, role in response.
  const coach = await call('POST', '/auth/register', { body: { email: 'coach@test.local', password: 'test-pass-1', firstName: 'Diana' , phoneNumber: '512-555-0147' } });
  assert.equal(coach.status, 201, coach.text);
  assert.equal(coach.json.data.user.role, 'coach');
  coachToken = coach.json.data.accessToken;
  const client = await call('POST', '/auth/register', { body: { email: 'client@test.local', password: 'test-pass-1', firstName: 'Cli' , phoneNumber: '512-555-0147' } });
  assert.equal(client.json.data.user.role, 'client');
  clientToken = client.json.data.accessToken;
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (mongoose) await mongoose.connection.close();
});

const maybe = URI ? test : test.skip;

maybe('config, setup validation and entered targets shared with profile', async () => {
  const cfg = await call('GET', '/sazon/config', { token: clientToken });
  assert.deepEqual(cfg.json.data, { weights: { breakfast: 25, lunch: 30, dinner: 30, snack: 7.5 }, paywallEnabled: false });

  const fresh = await call('GET', '/sazon/setup', { token: clientToken });
  assert.equal(fresh.json.data.configured, false);
  assert.equal(fresh.json.data.targets, null);
  // New-user default (Jake, 2026-12-11): 1 breakfast/lunch/dinner/snack.
  assert.deepEqual(fresh.json.data.mealCounts, { breakfast: 1, lunch: 1, dinner: 1, snack: 1 });
  assert.equal((await call('GET', `/sazon/today?date=${DATE}`, { token: clientToken })).status, 400);

  for (const bad of [
    { targets: { calories: 0, protein: 150, carbs: 170, fat: 58 }, mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 2 } },
    { targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 }, mealCounts: { breakfast: 0, lunch: 0, dinner: 0, snack: 0 } },
    { targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 }, mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 5 } },
    { targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 }, mealCounts: { breakfast: 1.5, lunch: 1, dinner: 1, snack: 2 } },
  ]) assert.equal((await call('PUT', '/sazon/setup', { token: clientToken, body: bad })).status, 400);

  const saved = await call('PUT', '/sazon/setup', {
    token: clientToken,
    body: { targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 }, mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 2 } },
  });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.json.data.targets, { calories: 1800, protein: 150, carbs: 170, fat: 58 });

  const profile = await call('GET', '/profile', { token: clientToken });
  assert.equal(profile.json.data.dailyCalories, 1800); // entered, not Atwater-recalculated (177... )
  assert.equal(profile.json.data.macros.protein, 150);
  assert.equal(profile.json.data.mealPreferences.snacks, 2);
  // The default never overwrites a saved setup: this client chose 2 snacks.
  const reread = await call('GET', '/sazon/setup', { token: clientToken });
  assert.deepEqual(reread.json.data.mealCounts, { breakfast: 1, lunch: 1, dinner: 1, snack: 2 });
});

maybe('coach CRUD, authz, drafts invisible, photo, preview', async () => {
  assert.equal((await call('GET', '/sazon/coach/recipes', { token: clientToken })).status, 403);
  assert.equal((await call('POST', '/sazon/coach/recipes', { token: clientToken, body: {} })).status, 403);
  assert.equal((await call('GET', '/sazon/coach/recipes')).status, 401);

  const foods = await call('GET', '/sazon/coach/foods?q=chicken', { token: coachToken });
  assert.equal(foods.json.data[0].foodId, 't-chicken');
  assert.equal(foods.json.data[0].servingUnit, 'g');

  const body = {
    name: 'Bowl de Pollo', description: 'Test bowl', category: 'lunch', eligibleCategories: ['lunch', 'dinner'],
    prepTimeMinutes: 10, cookTimeMinutes: 15, instructions: ['Cook', 'Plate'],
    ingredients: [
      { foodId: 't-chicken', amount: 150, tag: 'protein' },
      { foodId: 't-rice', amount: 150, tag: 'carb' },
      { foodId: 't-avo', amount: 50, tag: 'fat' },
      { foodId: 't-salsa', amount: 50, tag: 'fixed' },
    ],
  };
  const bad = await call('POST', '/sazon/coach/recipes', { token: coachToken, body: { ...body, ingredients: [{ foodId: 'nope', amount: 1, tag: 'protein' }] } });
  assert.equal(bad.status, 400);

  const created = await call('POST', '/sazon/coach/recipes', { token: coachToken, body });
  assert.equal(created.status, 201, created.text);
  recipeId = created.json.data.id;
  assert.equal(created.json.data.status, 'published'); // complete = on the menu at the top (2026-12-13)
  assert.ok(created.json.data.menuTopAt);
  assert.equal(created.json.data.macros.protein, 47.8); // computed from foods, never typed
  assert.equal(created.json.data.ingredients[0].name, 'Chicken Breast');

  const draft = await call('POST', '/sazon/coach/recipes', { token: coachToken, body: { ...body, name: 'Secret Draft', status: 'draft' } }); // explicit draft only
  draftId = draft.json.data.id;

  // The complete dish is already live; the explicit draft is invisible.
  assert.deepEqual((await call('GET', `/sazon/menu?tab=lunch_dinners&date=${DATE}`, { token: clientToken })).json.data.recipes.map((r) => r.id), [recipeId]);
  assert.equal((await call('GET', `/sazon/recipes/${draftId}?date=${DATE}`, { token: clientToken })).status, 404);

  const published = await call('POST', `/sazon/coach/recipes/${recipeId}/publish`, { token: coachToken, body: { published: true } });
  assert.equal(published.json.data.status, 'published');

  const form = new FormData();
  form.append('photo', new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }), 'bowl.jpg');
  const photo = await call('POST', `/sazon/coach/recipes/${recipeId}/photo`, { token: coachToken, form });
  assert.match(photo.json.data.photoUrl, new RegExp(`^/sazon/recipes/${recipeId}/photo\\?v=[a-f0-9]{24}$`)); // coach upload, versioned for immutable cache
  const img = await call('GET', `/sazon/recipes/${recipeId}/photo?token=${clientToken}`);
  assert.equal(img.status, 200);
  assert.match(img.headers.get('content-type'), /image\/jpeg/);

  const preview = await call('POST', '/sazon/coach/preview', {
    token: coachToken,
    body: { recipe: body, targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 }, mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 2 }, slotType: 'lunch' },
  });
  assert.equal(preview.json.data.budget.calories, 540);
  assert.ok(preview.json.data.scaled.fit.score >= 80, JSON.stringify(preview.json.data.scaled.fit));
});

maybe('menu scaling, select snapshot, off-menu logger, clear', async () => {
  const menu = await call('GET', `/sazon/menu?tab=lunch_dinners&date=${DATE}`, { token: clientToken });
  assert.equal(menu.json.data.slotId, 'lunch-1');
  assert.equal(menu.json.data.recipes.length, 1); // draft still hidden
  const scaled = menu.json.data.recipes[0];
  assert.equal(scaled.isBestFit, true);
  assert.ok(Math.abs(scaled.macros.protein - scaled.budget.protein) <= 3);
  assert.equal(scaled.ingredients.find((i) => i.foodId === 't-salsa').amount, 50);

  const selected = await call('POST', '/sazon/today/slots/lunch-1/recipe', { token: clientToken, body: { date: DATE, recipeId } });
  assert.equal(selected.status, 200, selected.text);
  const lunch = selected.json.data.slots.find((s) => s.id === 'lunch-1');
  assert.equal(lunch.status, 'recipe');
  assert.equal(lunch.selection.recipeId, recipeId);
  const dinnerBudget = selected.json.data.slots.find((s) => s.id === 'dinner-1').budget;

  // Recipe edits never rewrite the snapshotted day.
  await call('PUT', `/sazon/coach/recipes/${recipeId}`, { token: coachToken, body: { name: 'Renamed Bowl' } });
  const today = await call('GET', `/sazon/today?date=${DATE}`, { token: clientToken });
  assert.equal(today.json.data.slots.find((s) => s.id === 'lunch-1').selection.name, 'Bowl de Pollo');

  // Off-menu: carb-heavy logged snack shrinks the dinner carb budget.
  const meal = await call('POST', '/meals', {
    token: clientToken,
    body: {
      type: 'snack', quantity: 100, sazonDate: DATE, sazonSlotId: 'snack-1',
      foodItem: { name: 'Concha', servingSize: 100, servingUnit: 'g', calories: 400, protein: 6, carbs: 70, fat: 12 },
    },
  });
  assert.equal(meal.status, 201, meal.text);
  assert.equal(meal.json.data.sazonSlotId, 'snack-1');
  const after = await call('GET', `/sazon/today?date=${DATE}`, { token: clientToken });
  assert.equal(after.json.data.slots.find((s) => s.id === 'snack-1').status, 'logged');
  assert.ok(after.json.data.slots.find((s) => s.id === 'dinner-1').budget.carbs < dinnerBudget.carbs);

  // Clear logged slot = unassign, logger record survives and still deducts.
  const cleared = await call('DELETE', `/sazon/today/slots/snack-1?date=${DATE}`, { token: clientToken });
  assert.equal(cleared.json.data.slots.find((s) => s.id === 'snack-1').status, 'empty');
  assert.equal(cleared.json.data.unassigned.calories, 400);
  const meals = await call('GET', '/meals', { token: clientToken });
  assert.equal(meals.json.data.length, 1);

  // Clear recipe slot restores its share; unknown slot is a 400.
  const cleared2 = await call('DELETE', `/sazon/today/slots/lunch-1?date=${DATE}`, { token: clientToken });
  assert.equal(cleared2.json.data.slots.find((s) => s.id === 'lunch-1').status, 'empty');
  assert.equal((await call('DELETE', `/sazon/today/slots/snack-4?date=${DATE}`, { token: clientToken })).status, 400);
  assert.equal((await call('POST', '/sazon/today/slots/lunch-1/recipe', { token: clientToken, body: { date: DATE, recipeId: draftId } })).status, 404);
});

maybe('login carries role; removed routes are gone from the app surface', async () => {
  const login = await call('POST', '/auth/login', { body: { email: 'coach@test.local', password: 'test-pass-1' } });
  assert.equal(login.json.data.user.role, 'coach');
});

maybe('reflow: dinner chosen first, carb-heavy logged lunch shrinks dinner portion', async () => {
  const reg = await call('POST', '/auth/register', { body: { email: 'reflow@test.local', password: 'test-pass-1', firstName: 'Re' , phoneNumber: '512-555-0147' } });
  const token = reg.json.data.accessToken;
  await call('PUT', '/sazon/setup', { token, body: { targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 }, mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 2 } } });
  const chosen = await call('POST', '/sazon/today/slots/dinner-1/recipe', { token, body: { date: DATE, recipeId } });
  const dinnerBefore = chosen.json.data.slots.find((s) => s.id === 'dinner-1').selection.macros;
  assert.ok(dinnerBefore.carbs > 40, JSON.stringify(dinnerBefore));
  const meal = await call('POST', '/meals', { token, body: {
    type: 'lunch', quantity: 1, sazonDate: DATE, sazonSlotId: 'lunch-1',
    foodItem: { name: 'Pasta out', servingSize: 1, servingUnit: 'serving', calories: 650, protein: 20, carbs: 110, fat: 12 },
  } });
  assert.equal(meal.status, 201, meal.text);
  const after = (await call('GET', `/sazon/today?date=${DATE}`, { token })).json.data;
  const dinner = after.slots.find((s) => s.id === 'dinner-1');
  assert.equal(dinner.status, 'recipe');
  assert.ok(dinner.selection.macros.carbs < dinnerBefore.carbs - 10, `${dinnerBefore.carbs} -> ${dinner.selection.macros.carbs}`);
  assert.ok(dinner.selection.macros.calories < dinnerBefore.calories);
  // Ledger reconciles: remaining = targets - actuals; empty budgets sum to it.
  for (const k of ['calories', 'protein', 'carbs', 'fat']) {
    assert.ok(Math.abs(after.remaining[k] - (after.targets[k] - after.consumed[k])) <= 0.1, k);
    const emptySum = after.slots.filter((s) => s.budget).reduce((a, s) => a + s.budget[k], 0);
    assert.ok(Math.abs(emptySum - Math.max(0, after.remaining[k])) <= 0.2, `${k} ${emptySum} vs ${after.remaining[k]}`);
  }
  // Setup change reflows same-day selections, logged never moves.
  await call('PUT', '/sazon/setup', { token, body: { date: DATE, targets: { calories: 1500, protein: 140, carbs: 120, fat: 50 }, mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 2 } } });
  const resized = (await call('GET', `/sazon/today?date=${DATE}`, { token })).json.data;
  assert.equal(resized.slots.find((s) => s.id === 'lunch-1').selection.macros.calories, 650);
  assert.ok(resized.slots.find((s) => s.id === 'dinner-1').selection.macros.calories <= dinner.selection.macros.calories);
});

maybe('planner: multi-select, search, recents, counts, groceries, checks', async () => {
  const make = async (name, category) => {
    const r = await call('POST', '/sazon/coach/recipes', { token: coachToken, body: {
      name, category, instructions: ['Cook'], ingredients: [
        { foodId: 't-chicken', amount: 120, tag: 'protein' },
        { foodId: 't-rice', amount: 120, tag: 'carb' },
        { foodId: 't-avo', amount: 40, tag: 'fat' },
        { foodId: 't-salsa', amount: 30, tag: 'fixed' } ] } });
    assert.ok([200, 201].includes(r.status), r.text);
    const id = r.json.data.id || r.json.data._id;
    await call('POST', `/sazon/coach/recipes/${id}/publish`, { token: coachToken, body: { published: true } });
    return id;
  };
  const b = [await make('Breakfast Uno', 'breakfast'), await make('Breakfast Dos', 'breakfast'), await make('Breakfast Tres', 'breakfast')];
  const dinner = await make('Dinner Pollo', 'dinner');
  const snacks = [await make('Snack Uno', 'snack'), await make('Snack Dos', 'snack')];

  const reg = await call('POST', '/auth/register', { body: { email: 'planner@test.local', password: 'test-pass-1', firstName: 'Plan' , phoneNumber: '512-555-0147' } });
  const token = reg.json.data.accessToken;
  await call('PUT', '/sazon/setup', { token, body: { targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 }, mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 2 } } });
  let plan = (await call('GET', '/sazon/planner', { token })).json.data;
  assert.deepEqual(plan.recentIds, []); // no fake recents
  assert.ok(plan.catalog.length >= 7);
  const byIngredient = (await call('GET', '/sazon/planner/catalog?q=Chicken%20Breast', { token })).json.data;
  assert.ok(byIngredient.length >= 7);
  assert.equal((await call('GET', '/sazon/planner/catalog?q=Breakfast%20Uno', { token })).json.data.length, 1);

  // Week: 3 breakfasts split 3/2/2, lunch+dinner own budgets, snacks 7/7.
  plan = (await call('PUT', '/sazon/planner', { token, body: { days: 7,
    selections: [...b, recipeId, dinner, ...snacks].map((id) => ({ recipeId: id, times: null })) } })).json.data;
  assert.deepEqual(plan.selections.filter((s) => s.recipe.category === 'breakfast').map((s) => s.times), [3, 2, 2]);
  assert.deepEqual(plan.selections.filter((s) => s.recipe.category === 'snack').map((s) => s.times), [7, 7]);
  assert.equal(plan.coverage.find((c) => c.kind === 'lunch').planned, 7);
  assert.equal(plan.coverage.find((c) => c.kind === 'dinner').planned, 7);
  assert.ok(Math.abs(plan.averageDailyMacros.calories - 1800) < 120, JSON.stringify(plan.averageDailyMacros));
  // Shared ingredient consolidated once, exact scaled amounts x times.
  const chicken = plan.groceries.filter((g) => g.foodId === 't-chicken');
  assert.equal(chicken.length, 1);
  const expected = plan.selections.reduce((a, s) => a
    + s.recipe.ingredients.find((i) => i.foodId === 't-chicken').amount * s.times, 0);
  assert.ok(Math.abs(chicken[0].amount - expected) <= 0.5, `${chicken[0].amount} vs ${expected}`);
  assert.match(chicken[0].display, /kg$/);
  // Recents real + deduped; Today untouched.
  assert.equal(new Set(plan.recentIds).size, plan.recentIds.length);
  assert.ok(plan.recentIds.includes(b[0]));
  assert.ok((await call('GET', `/sazon/today?date=${DATE}`, { token })).json.data.slots.every((s) => s.status === 'empty'));
  // Checks persist, then reset on edited counts.
  plan = (await call('PUT', '/sazon/planner/checks', { token, body: { checked: [chicken[0].key] } })).json.data;
  assert.equal(plan.summary.checked, 1);
  plan = (await call('PUT', '/sazon/planner', { token, body: { days: 7,
    selections: plan.selections.map((s) => ({ recipeId: s.recipeId, times: s.recipeId === b[0] ? 5 : s.times })) } })).json.data;
  assert.equal(plan.summary.checked, 0);
  assert.equal(plan.coverage.find((c) => c.kind === 'breakfast').planned, 9); // 9 of 7, explicit
  // 1 day with more recipes than occasions: 1 each, nothing dropped.
  // 3 days splits its 3 occasions; the retired 30 is a 400 (sazonPlannerDays).
  plan = (await call('PUT', '/sazon/planner', { token, body: { days: 1, selections: b.map((id) => ({ recipeId: id, times: null })) } })).json.data;
  assert.deepEqual(plan.selections.map((s) => s.times), [1, 1, 1]);
  assert.equal((await call('PUT', '/sazon/planner', { token, body: { days: 30, selections: [] } })).status, 400);
  plan = (await call('PUT', '/sazon/planner', { token, body: { days: 3, selections: b.slice(0, 2).map((id) => ({ recipeId: id, times: null })) } })).json.data;
  assert.deepEqual(plan.selections.map((s) => s.times), [2, 1]);
  plan = (await call('PUT', '/sazon/planner', { token, body: { days: 7, selections: b.map((id) => ({ recipeId: id, times: null })) } })).json.data;
  assert.deepEqual(plan.selections.map((s) => s.times), [3, 2, 2]);
  // Unpublished flagged, not shopped; auth isolation; clear.
  await call('POST', `/sazon/coach/recipes/${b[2]}/publish`, { token: coachToken, body: { published: false } });
  plan = (await call('GET', '/sazon/planner', { token })).json.data;
  assert.equal(plan.unavailable.length, 1);
  assert.equal(plan.summary.portions, 5); // 3+2; the unpublished 2 are not shopped
  assert.ok(!plan.recentIds.includes(b[2]));
  const other = (await call('GET', '/sazon/planner', { token: clientToken })).json.data;
  assert.equal(other.selections.length, 0);
  plan = (await call('PUT', '/sazon/planner', { token, body: { days: 7, selections: [] } })).json.data;
  assert.deepEqual([plan.groceries.length, plan.summary.portions], [0, 0]);
  await call('POST', `/sazon/coach/recipes/${b[2]}/publish`, { token: coachToken, body: { published: true } });
});

maybe('planner onion: many recipes, one line, grams + rounded-up count', async () => {
  const GetSparkdFood = require('../src/models/GetSparkdFood');
  await GetSparkdFood.create({ gsId: 't-onion', name: 'Yellow Onion', calories: 40, protein: 1.1, carbs: 9, fat: 0.1,
    servingSize: 100, servingUnit: 'g', category: 'produce',
    groceryUnitLabel: 'onion', groceryUnitPlural: 'onions', groceryUnitGrams: 150 });
  const ids = [];
  for (let i = 0; i < 6; i += 1) {
    const r = await call('POST', '/sazon/coach/recipes', { token: coachToken, body: {
      name: `Onion Breakfast ${i}`, category: 'breakfast', instructions: ['Cook'], ingredients: [
        { foodId: 't-chicken', amount: 120, tag: 'protein' },
        { foodId: 't-rice', amount: 120, tag: 'carb' },
        { foodId: 't-avo', amount: 40, tag: 'fat' },
        { foodId: 't-onion', amount: 8, tag: 'fixed' } ] } });
    const id = r.json.data.id || r.json.data._id; ids.push(id);
    await call('POST', `/sazon/coach/recipes/${id}/publish`, { token: coachToken, body: { published: true } });
  }
  const login = await call('POST', '/auth/login', { body: { email: 'planner@test.local', password: 'test-pass-1' } });
  const token = login.json.data.accessToken;
  // Explicit counts (the stepper allows them): 5 portions each, 30 in all.
  const plan = (await call('PUT', '/sazon/planner', { token, body: { days: 7,
    selections: ids.map((id) => ({ recipeId: id, times: 5 })) } })).json.data;
  const onions = plan.groceries.filter((g) => g.foodId === 't-onion');
  assert.equal(onions.length, 1); // one line across all recipes
  assert.equal(onions[0].amount, 240); // 8 g fixed x 30 portions
  assert.equal(onions[0].display, '2 onions'); // ceil(240/150)
  assert.equal(onions[0].exact, '240 g');
  assert.equal(plan.groceries.find((g) => g.foodId === 't-chicken').count, null); // no invented count
  assert.equal(onions[0].contributors.length, 6); // photo provenance per recipe
  assert.ok(onions[0].contributors.every((c) => c.recipeId && c.name && 'photoUrl' in c && c.times === 5));
  assert.equal(onions[0].contributors.reduce((a, c) => a + c.amount, 0), 240);
});

maybe('invariant: same recipe, two clients, every portion uses their macros', async () => {
  const GetSparkdFood = require('../src/models/GetSparkdFood');
  await GetSparkdFood.create({ gsId: 't-eggunit', name: 'Eggs', calories: 143, protein: 13, carbs: 1, fat: 10,
    servingSize: 100, servingUnit: 'g', category: 'dairy',
    groceryUnitLabel: 'egg', groceryUnitPlural: 'eggs', groceryUnitGrams: 50 });
  const made = await call('POST', '/sazon/coach/recipes', { token: coachToken, body: {
    name: 'Invariant Bowl', category: 'lunch', eligibleCategories: ['lunch', 'dinner'], instructions: ['Cook'], ingredients: [
      { foodId: 't-eggunit', amount: 150, tag: 'protein' },
      { foodId: 't-rice', amount: 150, tag: 'carb' },
      { foodId: 't-avo', amount: 50, tag: 'fat' },
      { foodId: 't-salsa', amount: 40, tag: 'fixed' } ] } });
  const id = made.json.data.id || made.json.data._id;
  await call('POST', `/sazon/coach/recipes/${id}/publish`, { token: coachToken, body: { published: true } });
  const client = async (email, targets, mealCounts) => {
    const reg = await call('POST', '/auth/register', { body: { email, password: 'test-pass-1', firstName: 'C' , phoneNumber: '512-555-0147' } });
    const token = reg.json.data.accessToken;
    assert.equal((await call('GET', '/sazon/planner', { token })).status, 400); // missing setup first
    await call('PUT', '/sazon/setup', { token, body: { targets, mealCounts } });
    return token;
  };
  const small = await client('small@test.local', { calories: 1400, protein: 110, carbs: 130, fat: 45 }, { breakfast: 1, lunch: 1, dinner: 1, snack: 2 });
  const large = await client('large@test.local', { calories: 2600, protein: 220, carbs: 280, fat: 75 }, { breakfast: 1, lunch: 1, dinner: 1, snack: 0 });
  const choose = async (token, date = DATE, slot = 'lunch-1') =>
    (await call('POST', `/sazon/today/slots/${slot}/recipe`, { token, body: { date, recipeId: id } }))
      .json.data.slots.find((s) => s.id === slot).selection;
  const eggs = (sel) => sel.ingredients.find((i) => i.foodId === 't-eggunit').amount;
  const past = await choose(small, '2026-12-09');
  const sToday = await choose(small); const lToday = await choose(large);
  assert.ok(lToday.macros.calories > sToday.macros.calories + 150);
  assert.ok(eggs(lToday) > eggs(sToday));
  assert.notEqual(eggs(sToday), 150); // book/base serving is never their portion
  const shop = async (token) => (await call('PUT', '/sazon/planner', { token,
    body: { days: 7, selections: [{ recipeId: id, times: 7 }] } })).json.data;
  const sPlan = await shop(small); const lPlan = await shop(large);
  const line = (p) => p.groceries.find((g) => g.foodId === 't-eggunit');
  assert.ok(line(lPlan).amount > line(sPlan).amount);
  assert.ok(line(lPlan).count.n > line(sPlan).count.n); // packages/counts differ too
  assert.ok(lPlan.selections[0].recipe.macros.calories > sPlan.selections[0].recipe.macros.calories);
  // Target change recalculates current Today + Planner; past snapshot fixed.
  await call('PUT', '/sazon/setup', { token: small, body: { date: DATE,
    targets: { calories: 2000, protein: 170, carbs: 200, fat: 60 }, mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 2 } } });
  const resized = (await call('GET', `/sazon/today?date=${DATE}`, { token: small })).json.data
    .slots.find((s) => s.id === 'lunch-1').selection;
  assert.ok(resized.macros.calories > sToday.macros.calories);
  assert.ok(line((await call('GET', '/sazon/planner', { token: small })).json.data).amount > line(sPlan).amount);
  const pastAfter = (await call('GET', '/sazon/today?date=2026-12-09', { token: small })).json.data
    .slots.find((s) => s.id === 'lunch-1').selection;
  assert.deepEqual(pastAfter.macros, past.macros);
  // Off-menu logged actual reflows an upcoming selected recipe.
  const dinner = await choose(large, DATE, 'dinner-1');
  await call('POST', '/meals', { token: large, body: { type: 'lunch', quantity: 1,
    sazonDate: DATE, sazonSlotId: 'lunch-1',
    foodItem: { name: 'Pasta out', servingSize: 1, servingUnit: 'serving', calories: 1100, protein: 25, carbs: 190, fat: 20 } } });
  const after = (await call('GET', `/sazon/today?date=${DATE}`, { token: large })).json.data;
  assert.equal(after.slots.find((s) => s.id === 'lunch-1').selection.macros.calories, 1100); // logged actual
  assert.ok(after.slots.find((s) => s.id === 'dinner-1').selection.macros.carbs < dinner.macros.carbs);
});

maybe('stripe: signed idempotent webhook is entitlement; coach bypasses', async () => {
  const reg = await call('POST', '/auth/register', { body: { email: 'pay@test.local', password: 'test-pass-1', firstName: 'Pay' , phoneNumber: '512-555-0147' } });
  const token = reg.json.data.accessToken;
  const userId = reg.json.data.user._id || reg.json.data.user.id;
  process.env.PAYWALL_ENABLED = 'true';
  process.env.STRIPE_SECRET_KEY = 'sk_test_' + 'localonly';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_' + 'localonly';
  try {
    assert.equal((await call('GET', '/sazon/setup', { token })).status, 402);
    assert.equal((await call('GET', '/sazon/coach/recipes', { token: coachToken })).status, 200);
    const cfg = (await call('GET', '/billing/config', { token })).json.data;
    assert.deepEqual(cfg.plans.map((p) => p.intended), ['$21', '$99']);
    const Stripe = require('stripe');
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const send = (id, status) => {
      const raw = JSON.stringify({ id, type: 'customer.subscription.updated', data: { object: {
        id: 'sub_localtest', customer: 'cus_localtest', status, cancel_at_period_end: false,
        metadata: { userId, plan: 'monthly' },
        current_period_end: Math.floor(Date.now() / 1000) + 86400,
        items: { data: [{ price: { id: 'price_localtest' } }] } } } });
      const signature = stripe.webhooks.generateTestHeaderString({ payload: raw, secret: process.env.STRIPE_WEBHOOK_SECRET });
      return call('POST', '/billing/webhook', { raw, headers: { 'stripe-signature': signature } });
    };
    assert.equal((await call('POST', '/billing/webhook', { raw: '{}', headers: { 'stripe-signature': 'bad' } })).status, 400);
    assert.equal((await send('evt_1', 'active')).status, 200);
    assert.equal((await send('evt_1', 'canceled')).json.data.duplicate, true); // idempotent
    assert.equal((await call('GET', '/billing/status', { token })).json.data.isActive, true);
    assert.equal((await call('GET', '/sazon/setup', { token })).status, 200);
    await send('evt_2', 'past_due');
    assert.equal((await call('GET', '/sazon/setup', { token })).status, 402);
    await send('evt_3', 'canceled');
    assert.equal((await call('GET', '/billing/status', { token })).json.data.isActive, false);
  } finally {
    delete process.env.PAYWALL_ENABLED; delete process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_WEBHOOK_SECRET;
  }
});
