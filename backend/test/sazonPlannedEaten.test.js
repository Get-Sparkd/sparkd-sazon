/** Jake 2026-12-17: planned vs eaten. What she already ate must never be
 * auto-scaled; only what is still planned re-solves around it. Everything
 * in the log stays editable, portions on a chosen meal can be set by hand
 * (or restored to Diana's base amounts in one tap), and a meal can be
 * marked eaten to freeze it at the amounts showing.
 *
 * Part A is pure (engine + the DB-free joint solve) and always runs.
 * Part B is the service-level suite on its own DB; skips without Mongo,
 * like the repo's other DB suites. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const engine = require('../src/services/sazon/engine');

// ── Part A: pure ─────────────────────────────────────────────────────────────

test('repriceIngredients: count units snap to practical amounts (2.4 eggs -> 2)', () => {
  const eggs = {
    foodId: 'egg', name: 'Egg', unit: 'eggs', amount: 3, baseAmount: 3, tag: 'protein',
    macros: { calories: 210, protein: 18, carbs: 1.2, fat: 15 },
  };
  const [out] = engine.repriceIngredients([eggs], [2.4]);
  assert.equal(out.amount, 2);
  // Repriced from the snapshot's own rate: 2/3 of the saved macros.
  assert.deepEqual(out.macros, { calories: 140, protein: 12, carbs: 0.8, fat: 10 });
});

test('repriceIngredients: continuous amounts round the engine way, macros follow the rate', () => {
  const beef = {
    foodId: 'beef', name: 'Beef', unit: 'g', amount: 100, baseAmount: 80, tag: 'protein',
    macros: { calories: 250, protein: 26, carbs: 0, fat: 16 },
  };
  const [out] = engine.repriceIngredients([beef], [83.33]);
  assert.equal(out.amount, 83); // >=10 g rounds to whole grams
  assert.equal(out.macros.calories, Math.round(250 * 0.83));
  assert.equal(out.macros.protein, 21.6);
});

test('repriceIngredients: base amounts are restored exactly (37.5 g stays 37.5 g)', () => {
  const onion = {
    foodId: 'onion', name: 'Onion', unit: 'g', amount: 20, baseAmount: 37.5, tag: 'fixed',
    macros: { calories: 8, protein: 0.2, carbs: 1.9, fat: 0 },
  };
  const [out] = engine.repriceIngredients([onion], [37.5], { exact: true });
  assert.equal(out.amount, 37.5);
  assert.equal(out.macros.calories, 15);
});

test('repriceIngredients: an ingredient with no saved nutrition cannot be repriced', () => {
  const mystery = { foodId: 'x', name: 'Mystery', unit: 'g', amount: 50, baseAmount: 50, tag: 'fixed' };
  assert.equal(engine.ingredientAdjustable(mystery), false);
  assert.throws(() => engine.repriceIngredients([mystery], [60]), /no saved nutrition/);
  // Already at the asked amount is a no-op, not an error (base restore).
  const [same] = engine.repriceIngredients([mystery], [50], { exact: true });
  assert.equal(same.amount, 50);
});

test('computeDay: state values — planned, eaten, logged eaten, empty null', () => {
  const day = engine.computeDay({
    targets: { calories: 1900, protein: 180, carbs: 220, fat: 60 },
    mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 0 },
    selections: {
      'lunch-1': { recipeId: 'r1', name: 'Planned', macros: { calories: 500, protein: 40, carbs: 50, fat: 15 }, ingredients: [] },
      'dinner-1': { recipeId: 'r2', name: 'Eaten', state: 'eaten', portionsManual: false, macros: { calories: 600, protein: 50, carbs: 60, fat: 18 }, ingredients: [] },
    },
    loggedMeals: [{ slotId: 'breakfast-1', mealId: 'm1', name: 'Eggs', macros: { calories: 300, protein: 20, carbs: 10, fat: 18 } }],
  });
  const byId = Object.fromEntries(day.slots.map((s) => [s.id, s]));
  assert.equal(byId['breakfast-1'].state, 'eaten'); // logged food is eaten
  assert.equal(byId['breakfast-1'].selection.state, 'eaten');
  assert.equal(byId['lunch-1'].state, 'planned');
  assert.equal(byId['lunch-1'].selection.portionsManual, false);
  assert.equal(byId['dinner-1'].state, 'eaten');
  assert.equal(byId['dinner-1'].selection.state, 'eaten');
});

// The joint solve needs the service module but no DB connection.
const svc = require('../src/services/sazon/sazonService');
const FOODS = {
  chicken: { gsId: 'chicken', name: 'Chicken', servingSize: 100, servingUnit: 'g', calories: 136, protein: 28, carbs: 0, fat: 2.7 },
  rice: { gsId: 'rice', name: 'Rice', servingSize: 100, servingUnit: 'g', calories: 136, protein: 2.7, carbs: 30.7, fat: 0.3 },
};
const foodMap = new Map(Object.values(FOODS).map((f) => [f.gsId, f]));
const dinnerRecipe = {
  _id: 'dinnerR', name: 'Chicken Rice', category: 'dinner', alcohol: false, instructions: [],
  ingredients: [{ foodId: 'chicken', amount: 150, tag: 'protein' }, { foodId: 'rice', amount: 150, tag: 'carb' }],
};

function dayWithFrozen(frozenSel) {
  return engine.computeDay({
    targets: { calories: 1900, protein: 180, carbs: 220, fat: 60 },
    mealCounts: { breakfast: 0, lunch: 1, dinner: 1, snack: 0 },
    selections: {
      'lunch-1': frozenSel,
      'dinner-1': { recipeId: 'dinnerR', name: 'Chicken Rice', macros: { calories: 400, protein: 40, carbs: 40, fat: 5 }, ingredients: [] },
    },
    loggedMeals: [],
  });
}

for (const [label, frozenSel] of [
  ['hand-portioned', { recipeId: 'rX', name: 'Frozen', state: 'planned', portionsManual: true, macros: { calories: 500, protein: 50, carbs: 55, fat: 15 }, ingredients: [] }],
  ['marked eaten', { recipeId: 'rX', name: 'Frozen', state: 'eaten', portionsManual: false, macros: { calories: 500, protein: 50, carbs: 55, fat: 15 }, ingredients: [] }],
]) {
  test(`jointScaleDay: a ${label} selection is frozen out of the solve`, () => {
    const day = dayWithFrozen(frozenSel);
    const recipeBySlot = new Map([['lunch-1', dinnerRecipe], ['dinner-1', dinnerRecipe]]);
    const { scaled, budgets } = svc.jointScaleDay({
      targets: { calories: 1900, protein: 180, carbs: 220, fat: 60 }, day, recipeBySlot, foodMap,
    });
    assert.equal(scaled.has('lunch-1'), false, 'frozen slot is never re-portioned');
    assert.equal(scaled.has('dinner-1'), true, 'planned slot still solves');
    // The planned slot's pool is what remains after the frozen actuals.
    assert.equal(budgets.get('dinner-1').calories, 1900 - 500);
    assert.equal(budgets.get('dinner-1').protein, 180 - 50);
  });
}

// ── Part B: service level (own DB, skips without Mongo) ─────────────────────

const base = process.env.SAZON_TEST_MONGODB_URI;
const DATE = '2026-12-15';
const DATE2 = '2026-12-16';
const TARGETS = { calories: 1900, protein: 180, carbs: 220, fat: 60 };
const COUNTS = { breakfast: 1, lunch: 1, dinner: 1, snack: 1 };
let mongoose; let mealSvc; let DayPlan; let userId; let dianaId; let dinnerId;

before(async () => {
  if (!base) return;
  process.env.SAZON_AUTO_SEED_MENU = 'false';
  mongoose = require('mongoose');
  await mongoose.connect(`${base.replace(/\/$/, '')}-planned-eaten`);
  await mongoose.connection.dropDatabase();
  const Food = require('../src/models/GetSparkdFood');
  const Recipe = require('../src/models/CoachRecipe');
  DayPlan = require('../src/models/SazonDayPlan');
  await Food.create([
    { gsId: 'd-beef', name: 'Ground beef', calories: 250, protein: 26, carbs: 0, fat: 16, servingSize: 100, servingUnit: 'g' },
    { gsId: 'd-plantain', name: 'Plantain', calories: 122, protein: 1.3, carbs: 32, fat: 0.4, servingSize: 100, servingUnit: 'g' },
    { gsId: 'd-cotija', name: 'Cotija', calories: 366, protein: 20, carbs: 4, fat: 30, servingSize: 100, servingUnit: 'g' },
    { gsId: 'd-chicken', name: 'Chicken', calories: 136, protein: 28, carbs: 0, fat: 2.7, servingSize: 100, servingUnit: 'g' },
    { gsId: 'd-rice', name: 'Rice', calories: 136, protein: 2.7, carbs: 30.7, fat: 0.3, servingSize: 100, servingUnit: 'g' },
  ]);
  const coachId = new mongoose.Types.ObjectId();
  // Diana's dish, exactly her base amounts: beef 80 g, plantain 125 g, cotija 5 g.
  const diana = await Recipe.create({
    coachId, name: 'Diana Lunch', category: 'lunch', status: 'published',
    eligibleCategories: ['lunch', 'dinner'],
    ingredients: [
      { foodId: 'd-beef', amount: 80, tag: 'protein' },
      { foodId: 'd-plantain', amount: 125, tag: 'carb' },
      { foodId: 'd-cotija', amount: 5, tag: 'fat' },
    ],
  });
  const dinner = await Recipe.create({
    coachId, name: 'Dinner A', category: 'dinner', status: 'published',
    eligibleCategories: ['lunch', 'dinner'],
    ingredients: [
      { foodId: 'd-chicken', amount: 150, tag: 'protein' },
      { foodId: 'd-rice', amount: 150, tag: 'carb' },
    ],
  });
  dianaId = String(diana._id); dinnerId = String(dinner._id);
  mealSvc = require('../src/services/mealService');
  userId = new mongoose.Types.ObjectId();
  await svc.saveSetup(userId, 't1', { targets: TARGETS, mealCounts: COUNTS });
});
after(async () => { if (mongoose) await mongoose.connection.close(); });
const maybe = base ? test : test.skip;

const slotOf = (day, id) => day.slots.find((s) => s.id === id);
const amountsOf = (slot) => slot.selection.ingredients.map((i) => i.amount);

maybe('Diana case: base amounts restore exactly, mark eaten freezes through log, select and setup change', async () => {
  let day = await svc.selectRecipe(userId, 't1', 'lunch-1', { date: DATE, recipeId: dianaId });
  let lunch = slotOf(day, 'lunch-1');
  assert.equal(lunch.state, 'planned');
  assert.equal(lunch.selection.state, 'planned');
  assert.equal(lunch.selection.portionsManual, false);
  assert.equal(slotOf(day, 'snack-1').state, null); // empty slot: neither

  // One tap back to what she actually ate: 80 / 125 / 5, exactly.
  day = await svc.useBasePortions(userId, 't1', 'lunch-1', { date: DATE });
  lunch = slotOf(day, 'lunch-1');
  assert.deepEqual(amountsOf(lunch), [80, 125, 5]);
  assert.equal(lunch.selection.portionsManual, true);
  // Macros repriced from the foods at those amounts (rate math, small
  // tolerance for the snapshot's own rounding).
  assert.ok(Math.abs(lunch.selection.macros.calories - 371) <= 3, `calories ${lunch.selection.macros.calories}`);
  assert.ok(Math.abs(lunch.selection.macros.protein - 23.4) <= 0.4, `protein ${lunch.selection.macros.protein}`);
  const frozenAmounts = amountsOf(lunch);
  const frozenMacros = { ...lunch.selection.macros };

  // Mark as eaten — idempotent.
  day = await svc.markSlotEaten(userId, 't1', 'lunch-1', { date: DATE });
  assert.equal(slotOf(day, 'lunch-1').state, 'eaten');
  day = await svc.markSlotEaten(userId, 't1', 'lunch-1', { date: DATE });
  assert.equal(slotOf(day, 'lunch-1').state, 'eaten');

  // Trigger 1: an off-menu log lands (the meal controller reflows after it).
  await mealSvc.createMeal(userId, 't1', {
    type: 'snack', quantity: 100, sazonDate: DATE, sazonSlotId: 'snack-1',
    foodItem: { name: 'Apple', calories: 95, protein: 0.5, carbs: 25, fat: 0.3, servingSize: 100, servingUnit: 'g' },
  });
  day = await svc.reflowDay(userId, 't1', DATE, 'snack-1');
  lunch = slotOf(day, 'lunch-1');
  assert.deepEqual(amountsOf(lunch), frozenAmounts);
  assert.deepEqual(lunch.selection.macros, frozenMacros);

  // Trigger 2: a new selection elsewhere.
  day = await svc.selectRecipe(userId, 't1', 'dinner-1', { date: DATE, recipeId: dinnerId });
  lunch = slotOf(day, 'lunch-1');
  assert.deepEqual(amountsOf(lunch), frozenAmounts);
  assert.deepEqual(lunch.selection.macros, frozenMacros);
  assert.equal(slotOf(day, 'dinner-1').state, 'planned');

  // Trigger 3: a setup change (saveSetup reflows today + future plans and,
  // with an explicit date, that date's plan too).
  await svc.saveSetup(userId, 't1', {
    targets: { calories: 2100, protein: 190, carbs: 240, fat: 70 }, mealCounts: COUNTS, date: DATE,
  });
  day = await svc.getToday(userId, 't1', DATE);
  lunch = slotOf(day, 'lunch-1');
  assert.deepEqual(amountsOf(lunch), frozenAmounts);
  assert.deepEqual(lunch.selection.macros, frozenMacros);
  assert.equal(lunch.state, 'eaten');
});

maybe('an eaten meal cannot be swapped or reset to auto', async () => {
  await assert.rejects(
    svc.selectRecipe(userId, 't1', 'lunch-1', { date: DATE, recipeId: dinnerId }),
    (err) => err.statusCode === 400 && /marked as eaten/.test(err.message));
  await assert.rejects(
    svc.resetSlotPortions(userId, 't1', 'lunch-1', { date: DATE }),
    (err) => err.statusCode === 400 && /marked as eaten/.test(err.message));
});

maybe('hand-set portions freeze a planned meal; reset to auto hands it back', async () => {
  // Dinner is planned: set the chicken by hand (index + foodId match).
  let day = await svc.setSlotPortions(userId, 't1', 'dinner-1', {
    date: DATE, portions: [{ index: 0, foodId: 'd-chicken', amount: 200 }],
  });
  let dinner = slotOf(day, 'dinner-1');
  assert.equal(dinner.selection.portionsManual, true);
  assert.equal(dinner.selection.ingredients[0].amount, 200);
  assert.equal(dinner.selection.ingredients[0].adjustable, true);

  // An unassigned off-menu log reflows the day; the hand-set dinner holds.
  await mealSvc.createMeal(userId, 't1', {
    type: 'snack', quantity: 50, sazonDate: DATE,
    foodItem: { name: 'Nuts', calories: 300, protein: 10, carbs: 10, fat: 26, servingSize: 100, servingUnit: 'g' },
  });
  day = await svc.reflowDay(userId, 't1', DATE, null);
  dinner = slotOf(day, 'dinner-1');
  assert.equal(dinner.selection.ingredients[0].amount, 200);
  assert.equal(dinner.selection.portionsManual, true);

  // Reset to auto: the solver owns the portions again.
  day = await svc.resetSlotPortions(userId, 't1', 'dinner-1', { date: DATE });
  dinner = slotOf(day, 'dinner-1');
  assert.equal(dinner.selection.portionsManual, false);
  assert.equal(dinner.state, 'planned');
  assert.notEqual(dinner.selection.ingredients[0].amount, 200);
});

maybe('editing an eaten (logged) meal reflows planned meals only', async () => {
  const meal = await mealSvc.createMeal(userId, 't1', {
    type: 'breakfast', quantity: 100, sazonDate: DATE2, sazonSlotId: 'breakfast-1',
    foodItem: { name: 'Eggs plate', calories: 320, protein: 24, carbs: 30, fat: 10, servingSize: 100, servingUnit: 'g' },
  });
  let day = await svc.selectRecipe(userId, 't1', 'dinner-1', { date: DATE2, recipeId: dinnerId });
  const before = { ...slotOf(day, 'dinner-1').selection.macros };
  assert.equal(slotOf(day, 'breakfast-1').state, 'eaten'); // logged = eaten

  // Double the logged breakfast (the meal controller reflows after an edit).
  await mealSvc.updateMeal(String(meal._id), userId, 't1', { quantity: 200 });
  day = await svc.reflowDay(userId, 't1', DATE2, 'breakfast-1');
  assert.equal(slotOf(day, 'breakfast-1').selection.macros.calories, 640); // the edit itself
  assert.notDeepEqual(slotOf(day, 'dinner-1').selection.macros, before); // planned re-solved around it
});

maybe('an ingredient with no saved nutrition is not editable', async () => {
  await DayPlan.create({
    tenantId: 't1', userId, date: '2026-12-14',
    selections: [{
      slotId: 'lunch-1', recipeId: null, name: 'Handmade', macros: { calories: 100, protein: 5, carbs: 10, fat: 4 },
      ingredients: [{ foodId: 'mystery', name: 'Mystery', amount: 50, unit: 'g', baseAmount: 50, tag: 'fixed' }],
    }],
  });
  await assert.rejects(
    svc.setSlotPortions(userId, 't1', 'lunch-1', {
      date: '2026-12-14', portions: [{ foodId: 'mystery', amount: 60 }],
    }),
    (err) => err.statusCode === 400 && /no saved nutrition/.test(err.message));
  const day = await svc.getToday(userId, 't1', '2026-12-14');
  assert.equal(slotOf(day, 'lunch-1').selection.ingredients[0].adjustable, false);
});
