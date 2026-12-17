/** Jake 2026-12-13: everything the coach creates lives in the global menu,
 *  at the top of its category — panel, MCP, My Recipes and the logger —
 *  while clients' own recipes stay strictly private. Own DB; skips
 *  without Mongo. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const base = process.env.SAZON_TEST_MONGODB_URI;
let server; let api; let mongoose; let ana; let coach; let coachId; let anaId;
const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text, data: json?.data };
}

const YOGURT = { foodId: 'cg-yogurt', name: 'Greek Yogurt 0%', calories: 59, protein: 10.3, carbs: 3.6, fat: 0.4, servingSize: 100, servingUnit: 'g' };
const GRANOLA = { foodId: 'ai-log-granola-9', name: 'Granola', calories: 190, protein: 5, carbs: 28, fat: 7, servingSize: 45, servingUnit: 'g' };
const CHICKEN = { foodId: 'cg-chicken', name: 'Chicken Breast', calories: 136, protein: 28, carbs: 0, fat: 2.7, servingSize: 100, servingUnit: 'g' };
const RICE = { foodId: 'cg-rice', name: 'Jasmine Rice', calories: 136, protein: 2.7, carbs: 30.7, fat: 0.3, servingSize: 100, servingUnit: 'g' };
const AVO = { foodId: 'cg-avo', name: 'Avocado', calories: 160, protein: 2, carbs: 9, fat: 15, servingSize: 100, servingUnit: 'g' };
const BOWL = [{ foodItem: CHICKEN, quantity: 150 }, { foodItem: RICE, quantity: 150 }, { foodItem: AVO, quantity: 50 }];

before(async () => {
  if (!base) return;
  process.env.JWT_SECRET = 'test-secret';
  process.env.SAZON_AUTO_SEED_MENU = 'false';
  delete process.env.PAYWALL_ENABLED;
  process.env.COACH_EMAILS = ' Coach@Global.Test ';
  process.env.MENU_COACH_EMAIL = ' COACH@global.TEST '; // exact owner, case-insensitive
  mongoose = require('mongoose');
  await mongoose.connect(`${base.replace(/\/$/, '')}-coachglobal`);
  await mongoose.connection.dropDatabase();
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/auth', require('../src/routes/authRoutes'));
  app.use('/api/v1/sazon', require('../src/routes/sazonRoutes'));
  app.use('/api/v1/meals', require('../src/routes/mealRoutes'));
  app.use('/api/v1/my-recipes', require('../src/routes/myRecipeRoutes'));
  app.use(require('../src/middleware/errorHandler'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  api = `http://127.0.0.1:${server.address().port}/api/v1`;

  await require('../src/models/GetSparkdFood').create([
    { gsId: 'cg-yogurt', name: YOGURT.name, calories: 59, protein: 10.3, carbs: 3.6, fat: 0.4, servingSize: 100, servingUnit: 'g' },
    { gsId: 'cg-chicken', name: CHICKEN.name, calories: 136, protein: 28, carbs: 0, fat: 2.7, servingSize: 100, servingUnit: 'g' },
    { gsId: 'cg-rice', name: RICE.name, calories: 136, protein: 2.7, carbs: 30.7, fat: 0.3, servingSize: 100, servingUnit: 'g' },
    { gsId: 'cg-avo', name: AVO.name, calories: 160, protein: 2, carbs: 9, fat: 15, servingSize: 100, servingUnit: 'g' },
    { gsId: 'cg-bun', name: 'Mystery Bun', calories: 60, protein: 0, carbs: 0, fat: 0, servingSize: 1, servingUnit: 'bun',
      nutritionIncomplete: true, missingNutritionFields: ['protein', 'carbs', 'fat'] },
  ]);
  await require('../src/models/IngredientCatalog').create({
    foodId: 'cg-yogurt', name: YOGURT.name, defaultRole: 'protein',
  });

  const register = async (email) => {
    const r = await call('POST', '/auth/register', { body: { email, password: 'test-pass-1', firstName: 'Cli', phoneNumber: '512-555-0147' } });
    assert.equal(r.status, 201, r.text);
    const token = r.data.accessToken;
    assert.equal((await call('PUT', '/sazon/setup', { token, body: {
      targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 },
      mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 1 } } })).status, 200);
    return { token, user: r.data.user };
  };
  const c = await register('coach@global.test'); coach = c.token; coachId = c.user.id || c.user._id;
  const a = await register('ana@global.test'); ana = a.token; anaId = a.user.id || a.user._id;
  if (!coachId || !anaId) {
    const User = require('../src/models/User');
    coachId = String((await User.findOne({ email: 'coach@global.test' }))._id);
    anaId = String((await User.findOne({ email: 'ana@global.test' }))._id);
  }
  // The existing seeded menu, with Diana's order on it.
  const CoachRecipe = require('../src/models/CoachRecipe');
  for (const [name, category, sortOrder] of [
    ['Seeded Breakfast A', 'breakfast', 10], ['Seeded Breakfast B', 'breakfast', 20],
    ['Seeded Lunch', 'lunch', 10], ['Seeded Snack', 'snack', 10],
  ]) {
    await CoachRecipe.create({ coachId, name, category, status: 'published', sortOrder,
      ingredients: [{ foodId: 'cg-yogurt', amount: 200, tag: 'protein' }] });
  }
});
after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (mongoose) await mongoose.connection.close();
});
const maybe = base ? test : test.skip;
const menu = async (tab, slotId, date = '2026-12-20') =>
  (await call('GET', `/sazon/menu?tab=${tab}&date=${date}${slotId ? `&slotId=${slotId}` : ''}`, { token: ana })).data;

let breakfastId;
maybe('coach recognition: COACH_EMAILS case-insensitive, existing session too', async () => {
  assert.equal((await call('GET', '/sazon/coach/recipes', { token: coach })).status, 200);
  const r = await call('POST', '/auth/register', { body: { email: 'late@global.test', password: 'test-pass-1', firstName: 'Late', phoneNumber: '512-555-0148' } });
  const late = r.data.accessToken;
  assert.equal((await call('GET', '/sazon/coach/recipes', { token: late })).status, 403);
  process.env.COACH_EMAILS = 'Coach@Global.Test, LATE@global.TEST';
  // No re-login: the authenticated request itself recognises the account.
  assert.equal((await call('GET', '/sazon/coach/recipes', { token: late })).status, 200);
  assert.equal((await require('../src/models/User').findOne({ email: 'late@global.test' })).role, 'coach');
});

maybe('My Recipes builder: one global record, top of Breakfasts, photo + scaling', async () => {
  const saved = await call('POST', '/my-recipes', { token: coach, body: {
    name: 'Diana Yogurt Bowl', mealType: 'breakfast', photoBase64: PHOTO,
    items: [{ foodItem: YOGURT, quantity: 200 }, { foodItem: GRANOLA, quantity: 45 }],
  } });
  assert.equal(saved.status, 201, saved.text);
  breakfastId = saved.data.id;
  assert.equal(saved.data.global, true);
  assert.equal(saved.data.status, 'published');
  assert.equal(saved.data.menuTab, 'breakfasts');
  assert.equal(saved.data.totals.calories, 308);
  assert.match(saved.data.photoUrl, /^\/sazon\/recipes\/[a-f0-9]+\/photo\?v=/);
  assert.equal(await require('../src/models/MyRecipe').countDocuments({ userId: coachId }), 0);
  const raw = await require('../src/models/CoachRecipe').findById(breakfastId).lean();
  assert.equal(raw.coachPersonal, true);
  // Catalog role for the yogurt, biggest real carb contributor for the
  // AI-estimate granola (snapshot kept, no food invented).
  assert.deepEqual(raw.ingredients.map((i) => i.tag), ['protein', 'carb']);
  assert.equal(raw.ingredients[1].snapshot.name, 'Granola');
  assert.equal(await require('../src/models/GetSparkdFood').countDocuments({ gsId: 'ai-log-granola-9' }), 0);

  const m = await menu('breakfasts', 'breakfast-1');
  assert.deepEqual(m.recipes.map((r) => r.name),
    ['Diana Yogurt Bowl', 'Seeded Breakfast A', 'Seeded Breakfast B']); // seeded order preserved below
  assert.ok(m.recipes[0].macros.calories > 0 && m.recipes[0].ingredients.length === 2);
  assert.notEqual(m.recipes[0].ingredients[0].amount, 200); // portioned, not frozen
  assert.equal((await call('GET', `/sazon/recipes/${breakfastId}/photo`, { token: ana })).status, 200);
  // Planner catalog and suggestions see it too, without any AI bias.
  const planner = (await call('GET', '/sazon/planner', { token: ana })).data;
  assert.equal(planner.catalog.filter((r) => r.category === 'breakfast')[0].id, breakfastId);
  await call('POST', '/my-recipes/log-items', { token: ana, body: {
    date: '2026-12-21', slotId: 'snack-1', mealType: 'snack',
    items: [{ foodItem: GRANOLA, quantity: 45 }] } });
  const day = (await call('GET', '/sazon/today?date=2026-12-21', { token: ana })).data;
  assert.ok(day.slots.find((x) => x.id === 'breakfast-1').suggestions
    .some((x) => x.recipeId === breakfastId), JSON.stringify(day.slots.find((x) => x.id === 'breakfast-1').suggestions));
});

maybe('categories stay distinct; newest first among new', async () => {
  const make = async (name, mealType, items = BOWL) => {
    const r = await call('POST', '/my-recipes', { token: coach, body: { name, mealType, items, photoBase64: PHOTO } });
    assert.equal(r.status, 201, r.text);
    return r.data;
  };
  const lunch = await make('New Lunch Bowl', 'lunch');
  const dinner = await make('New Dinner Bowl', 'dinner');
  await make('Snack One', 'snack', [{ foodItem: YOGURT, quantity: 150 }]);
  await make('Snack Two', 'snack', [{ foodItem: YOGURT, quantity: 170 }]);
  assert.deepEqual([lunch.menuTab, dinner.menuTab], ['lunch_dinners', 'lunch_dinners']);
  const lunches = await menu('lunch_dinners', 'lunch-1');
  assert.equal(lunches.recipes[0].name, 'New Lunch Bowl');
  assert.ok(!lunches.recipes.some((r) => r.name === 'New Dinner Bowl')); // lunch is not dinner
  const dinners = await menu('lunch_dinners', 'dinner-1');
  assert.equal(dinners.recipes[0].name, 'New Dinner Bowl');
  assert.deepEqual((await menu('snacks', 'snack-1')).recipes.map((r) => r.name),
    ['Snack Two', 'Snack One', 'Seeded Snack']);
  const raw = await require('../src/models/CoachRecipe').findById(lunch.id).lean();
  assert.deepEqual(raw.ingredients.map((i) => i.tag), ['protein', 'carb', 'fat']);
});

maybe('logger: save a logged meal, category defaults to its slot', async () => {
  const logged = await call('POST', '/my-recipes/log-items', { token: coach, body: {
    date: '2026-12-20', slotId: 'dinner-1', mealType: 'dinner', items: BOWL } });
  assert.equal(logged.status, 201, logged.text);
  const ids = logged.data.meals.map((m) => m._id || m.id);
  const saved = await call('POST', '/my-recipes/from-meals', { token: coach, body: {
    name: 'Logged Dinner', mealIds: ids, photoBase64: PHOTO } }); // no mealType sent
  assert.equal(saved.status, 201, saved.text);
  assert.equal(saved.data.category, 'dinner');
  assert.equal(saved.data.global, true);
  assert.equal((await menu('lunch_dinners', 'dinner-1')).recipes[0].name, 'Logged Dinner');
});

maybe('client My Recipes stay private, never global', async () => {
  const saved = await call('POST', '/my-recipes', { token: ana, body: {
    name: 'Ana Secret Bowl', mealType: 'breakfast', photoBase64: PHOTO,
    items: [{ foodItem: YOGURT, quantity: 200 }] } });
  assert.equal(saved.status, 201, saved.text);
  assert.equal(saved.data.global, undefined);
  assert.equal(await require('../src/models/CoachRecipe').countDocuments({ name: 'Ana Secret Bowl' }), 0);
  assert.ok(!JSON.stringify(await menu('breakfasts', 'breakfast-1')).includes('Ana Secret'));
  assert.ok(!JSON.stringify((await call('GET', '/sazon/coach/recipes', { token: coach })).data).includes('Ana Secret'));
  assert.equal((await call('GET', `/my-recipes/${saved.data.id}`, { token: coach })).status, 404);
});

maybe('panel + MCP: complete publishes, explicit draft, incomplete completes itself', async () => {
  const panel = await call('POST', '/sazon/coach/recipes', { token: coach, body: {
    name: 'Panel Breakfast', category: 'breakfast',
    ingredients: [{ foodId: 'cg-yogurt', amount: 250, tag: 'protein' }] } });
  assert.equal(panel.data.status, 'published', panel.text);
  assert.equal((await menu('breakfasts', 'breakfast-1')).recipes[0].name, 'Panel Breakfast');
  const draft = await call('POST', '/sazon/coach/recipes', { token: coach, body: {
    name: 'Panel Draft', category: 'breakfast', status: 'draft',
    ingredients: [{ foodId: 'cg-yogurt', amount: 250, tag: 'protein' }] } });
  assert.equal(draft.data.status, 'draft');
  assert.ok(!(await menu('breakfasts', 'breakfast-1')).recipes.some((r) => r.name === 'Panel Draft'));

  const mcp = require('../src/mcp/recipes');
  const added = await mcp.addRecipe(coachId, { recipe: {
    name: 'Claude Snack', category: 'snack',
    ingredients: [{ name: 'Greek Yogurt 0%', amount: 180, tag: 'protein' }] } });
  assert.equal(added.published, true, JSON.stringify(added).slice(0, 500));
  assert.equal((await menu('snacks', 'snack-1')).recipes[0].name, 'Claude Snack');

  const held = await call('POST', '/sazon/coach/recipes', { token: coach, body: {
    name: 'Bun Snack', category: 'snack',
    ingredients: [{ foodId: 'cg-bun', amount: 1, tag: 'fixed' }] } });
  assert.equal(held.data.status, 'draft', held.text);
  assert.match(held.data.publishBlockedReason, /Mystery Bun.*missing protein, carbs, fat/);
  assert.ok(!(await menu('snacks', 'snack-1')).recipes.some((r) => r.name === 'Bun Snack'));
  const fixed = await require('../src/mcp/foods').updateFood({
    foodId: 'cg-bun', patch: { protein: 5, carbs: 19, fat: 2 } });
  assert.equal(fixed.autoPublished?.[0]?.name, 'Bun Snack');
  assert.equal((await menu('snacks', 'snack-1')).recipes[0].name, 'Bun Snack');
});

maybe('edits sync one record; past snapshots unchanged; unpublish/delete', async () => {
  const chosen = await call('POST', '/sazon/today/slots/breakfast-1/recipe',
    { token: ana, body: { date: '2026-12-22', recipeId: breakfastId } });
  assert.equal(chosen.status, 200, chosen.text);
  const before = chosen.data.slots.find((x) => x.id === 'breakfast-1').selection;

  const edited = await call('PUT', `/my-recipes/${breakfastId}`, { token: coach, body: {
    name: 'Diana Yogurt Bowl Deluxe',
    items: [{ foodItem: YOGURT, quantity: 300 }, { foodItem: GRANOLA, quantity: 45 }] } });
  assert.equal(edited.status, 200, edited.text);
  assert.equal(edited.data.totals.calories, 367);
  assert.ok((await menu('breakfasts', 'breakfast-1')).recipes.some((r) => r.name === 'Diana Yogurt Bowl Deluxe'));
  // Panel edit of the same record (snapshot ingredient included) shows in My Recipes.
  const panelEdit = await call('PUT', `/sazon/coach/recipes/${breakfastId}`, { token: coach, body: {
    description: 'Now with a description',
    ingredients: [
      { foodId: 'cg-yogurt', amount: 300, tag: 'protein' },
      { foodId: 'ai-log-granola-9', amount: 50, tag: 'carb' },
    ] } });
  assert.equal(panelEdit.status, 200, panelEdit.text);
  const mine = (await call('GET', '/my-recipes', { token: coach })).data.find((r) => r.id === breakfastId);
  assert.equal(mine.items[1].quantity, 50);
  assert.equal(await require('../src/models/CoachRecipe').countDocuments({ name: /Yogurt Bowl/ }), 1);

  const day = (await call('GET', '/sazon/today?date=2026-12-22', { token: ana })).data;
  const after = day.slots.find((x) => x.id === 'breakfast-1').selection;
  assert.equal(after.name, before.name);
  assert.deepEqual(after.macros, before.macros);

  await call('POST', `/sazon/coach/recipes/${breakfastId}/publish`, { token: coach, body: { published: false } });
  assert.ok(!(await menu('breakfasts', 'breakfast-1')).recipes.some((r) => r.id === breakfastId));
  assert.equal((await call('GET', '/my-recipes', { token: coach })).data
    .find((r) => r.id === breakfastId).status, 'draft');
  await call('POST', `/sazon/coach/recipes/${breakfastId}/publish`, { token: coach, body: { published: true } });
  assert.equal((await menu('breakfasts', 'breakfast-1')).recipes[0].id, breakfastId); // new again, at the top
  assert.equal((await call('DELETE', `/my-recipes/${breakfastId}`, { token: coach })).status, 200);
  assert.equal(await require('../src/models/CoachRecipe').countDocuments({ _id: breakfastId }), 0);
});

maybe('backfill: idempotent, stored category, client untouched, unknown flagged', async () => {
  const MyRecipe = require('../src/models/MyRecipe');
  const User = require('../src/models/User');
  const coachUser = await User.findById(coachId).lean();
  const old = await MyRecipe.create({
    tenantId: coachUser.tenantId, userId: coachId, name: 'Old Private Snack', mealType: 'snack',
    items: [{ foodItem: YOGURT, quantity: 200 }],
    totals: { calories: 118, protein: 20.6, carbs: 7.2, fat: 0.8 },
  });
  await MyRecipe.updateOne({ _id: old._id }, { $set: { createdAt: new Date('2026-12-01T12:00:00Z') } },
    { timestamps: false });
  await mongoose.connection.collection('myrecipes').insertOne({
    tenantId: coachUser.tenantId, userId: new mongoose.Types.ObjectId(coachId),
    name: 'Category Unknown', items: [{ foodItem: YOGURT, quantity: 100 }],
    createdAt: new Date(), updatedAt: new Date(),
  });
  const svc = require('../src/services/myRecipeService');
  const first = await svc.promoteCoachPersonalRecipes();
  assert.deepEqual(first, { promoted: 1, skipped: 1, remediated: 0 });
  const second = await svc.promoteCoachPersonalRecipes();
  assert.deepEqual(second, { promoted: 0, skipped: 1, remediated: 0 });
  const promoted = await require('../src/models/CoachRecipe').find({ name: 'Old Private Snack' }).lean();
  assert.equal(promoted.length, 1);
  assert.equal(promoted[0].category, 'snack');
  assert.equal(promoted[0].status, 'published');
  assert.ok((await menu('snacks', 'snack-1')).recipes.some((r) => r.name === 'Old Private Snack'));
  assert.equal(await MyRecipe.countDocuments({ userId: anaId, name: 'Ana Secret Bowl' }), 1);
  const flagged = await MyRecipe.findOne({ name: 'Category Unknown' }).lean();
  assert.match(flagged.promotionSkippedReason, /no stored category/);
  assert.equal(await require('../src/models/CoachRecipe').countDocuments({ name: 'Category Unknown' }), 0);
});

test('tags: catalog fixed respected, no macro invented for a plain apple', () => {
  const { tagsForItems } = require('../src/services/myRecipeService')._internals;
  const apple = { foodItem: { foodId: 'x-apple', name: 'Apple', calories: 52, protein: 0.3, carbs: 14, fat: 0.2, servingSize: 100, servingUnit: 'g' }, quantity: 150 };
  assert.deepEqual(tagsForItems([apple]), ['carb']);
  assert.deepEqual(tagsForItems(BOWL, new Map([['cg-rice', { defaultRole: 'fixed' }]])),
    ['protein', 'fixed', 'fat']);
});

maybe('menu owner only: other coach personal/logger private, legacy hidden, panel is Diana\'s', async () => {
  const User = require('../src/models/User');
  const CoachRecipe = require('../src/models/CoachRecipe');
  const MyRecipe = require('../src/models/MyRecipe');
  // late@global.test was promoted to coach above — coach access, not menu ownership.
  const adminUser = await User.findOne({ email: 'late@global.test' }).lean();
  assert.equal(adminUser.role, 'coach');
  const login = await call('POST', '/auth/login', { body: { email: 'late@global.test', password: 'test-pass-1' } });
  assert.equal(login.status, 200, login.text);
  const admin = login.data.accessToken;
  await call('PUT', '/sazon/setup', { token: admin, body: {
    targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 },
    mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 1 } } });

  const mine = await call('POST', '/my-recipes', { token: admin, body: {
    name: 'Admin Private Bowl', mealType: 'breakfast', photoBase64: PHOTO,
    items: [{ foodItem: YOGURT, quantity: 200 }] } });
  assert.equal(mine.status, 201, mine.text);
  assert.notEqual(mine.data.global, true);
  assert.equal(await MyRecipe.countDocuments({ userId: adminUser._id, name: 'Admin Private Bowl' }), 1);
  assert.equal(await CoachRecipe.countDocuments({ name: 'Admin Private Bowl' }), 0);

  // Logger save path: log, then save those meals as a recipe.
  const logged = await call('POST', '/my-recipes/log-items', { token: admin, body: {
    date: '2026-12-20', mealType: 'breakfast', items: [{ foodItem: YOGURT, quantity: 200 }] } });
  assert.ok([200, 201].includes(logged.status), logged.text);
  const mealIds = (logged.data.meals || []).map((m) => m._id || m.id);
  const fromMeals = await call('POST', '/my-recipes/from-meals', { token: admin, body: {
    name: 'Admin Logger Bowl', mealType: 'breakfast', photoBase64: PHOTO, mealIds } });
  assert.equal(fromMeals.status, 201, fromMeals.text);
  assert.equal(await CoachRecipe.countDocuments({ name: 'Admin Logger Bowl' }), 0);

  // Legacy bug record + a seeded book record under the wrong coach.
  const legacy = await CoachRecipe.create({ coachId: adminUser._id, name: 'Legacy Admin Global',
    category: 'breakfast', status: 'published', coachPersonal: true, menuTopAt: new Date(),
    ingredients: [{ foodId: 'cg-yogurt', amount: 200, tag: 'protein' }] });
  const seededId = require('../src/data/menu/recipes.json')[0].sourceId;
  await CoachRecipe.create({ coachId: adminUser._id, name: 'Seeded Under Admin', externalId: seededId,
    category: 'breakfast', status: 'published', sortOrder: 5,
    ingredients: [{ foodId: 'cg-yogurt', amount: 200, tag: 'protein' }] });
  let names = (await menu('breakfasts', 'breakfast-1')).recipes.map((r) => r.name);
  assert.ok(!names.includes('Admin Private Bowl') && !names.includes('Admin Logger Bowl')
    && !names.includes('Legacy Admin Global') && !names.includes('Ana Secret Bowl'), names.join(','));
  assert.ok(names.includes('Seeded Under Admin'));
  assert.equal((await call('GET', `/sazon/recipes/${legacy._id}?date=2026-12-20`, { token: ana })).status, 404);

  const out = await require('../src/services/myRecipeService').promoteCoachPersonalRecipes();
  assert.equal(out.remediated, 1);
  assert.equal((await CoachRecipe.findById(legacy._id).lean()).status, 'draft'); // kept, not deleted
  assert.ok((await call('GET', '/my-recipes', { token: admin })).data
    .some((r) => r.name === 'Legacy Admin Global' && r.global === false));
  assert.equal((await call('POST', `/sazon/coach/recipes/${legacy._id}/publish`,
    { token: admin, body: { published: true } })).status, 400);

  // Intentional panel menu work by the admin is recorded as Diana's.
  const panel = await call('POST', '/sazon/coach/recipes', { token: admin, body: {
    name: 'Admin Panel Dish', category: 'breakfast',
    ingredients: [{ foodId: 'cg-yogurt', amount: 200, tag: 'protein' }] } });
  assert.equal(panel.status, 201, panel.text);
  assert.equal(String((await CoachRecipe.findById(panel.data.id).lean()).coachId), String(coachId));
  names = (await menu('breakfasts', 'breakfast-1')).recipes.map((r) => r.name);
  assert.equal(names[0], 'Admin Panel Dish');
  const viaMcp = await require('../src/mcp/recipes').addRecipe(adminUser._id, { recipe: {
    name: 'Admin MCP Snack', category: 'snack',
    ingredients: [{ name: 'Greek Yogurt 0%', amount: 180, tag: 'protein' }] } });
  assert.equal(viaMcp.published, true, JSON.stringify(viaMcp).slice(0, 500));
  assert.equal(String((await CoachRecipe.findOne({ name: 'Admin MCP Snack' }).lean()).coachId), String(coachId));
});
