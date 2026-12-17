/**
 * Grocery Planner (multi-select; 1, 3 or 7 days only). Clients pick as
 * many published menu recipes as they want across Breakfasts / Lunch-Dinners / Snacks, with
 * search and real recently-used history. Each recipe is portioned by the
 * tagged engine to the typical reserved budget for its meal kind (lunch
 * and dinner keep their own budgets inside the shared tab). Default times
 * split the period's occasions evenly among a kind's selections (7
 * breakfasts / 3 recipes = 3/2/2; more recipes than occasions = 1 each,
 * coverage shown honestly). Lunch/dinner dishes eligible for BOTH slots
 * (Diana's whole Lunch / Dinners book) pool the lunch+dinner occasions —
 * the two slots carry identical weight, so one portion size is honest for
 * either — instead of landing in lunch alone and shopping half the plan.
 * Lunch-only / dinner-only recipes stay capped to their own kind, and
 * coverage attributes dual portions across the two rows. Counts are editable; groceries shop the
 * explicit counts. Selected portions are then solved JOINTLY across kinds
 * (one representative pool: kind budgets x portions, so a fully covered
 * plan's average day approaches the targets instead of every kind missing
 * in the same direction, and a partial plan is never inflated to cover
 * meals not picked); the catalog keeps typical portions. Average deltas,
 * coverage and alcohol warnings are returned plainly. A meal-count change
 * re-derives the counts (14 snacks do not survive dropping to one a day).
 * Groceries consolidate on the PURCHASE ingredient (cooked chicken
 * shops as raw, cooked rice as dry, via IngredientCatalog yields). Retail
 * packages round up with exact need + leftover; pantry staples say check
 * the pantry; no known package = exact grams/ml, flagged. No prices.
 * Planner never writes Today.
 */
const mongoose = require('mongoose');
const CoachRecipe = require('../../models/CoachRecipe');
const { clientVisibleRecipes } = require('./menuOwner');
const SazonPlanner = require('../../models/SazonPlanner');
const SazonDayPlan = require('../../models/SazonDayPlan');
const engine = require('./engine');
const sazon = require('./sazonService');
const ingredientsSvc = require('./ingredients');
const { PLANNER_DAYS, normalizePlannerDays } = require('./config');

const KINDS = ['breakfast', 'lunch', 'dinner', 'snack'];
const fingerprint = (s) => JSON.stringify([s.targets, s.mealCounts]);
const round1 = (v) => Math.round(v * 10) / 10;

// A recipe that can fill lunch AND dinner shops from the pooled occasions.
const isDualLunchDinner = (eligible) =>
  eligible.includes('lunch') && eligible.includes('dinner');

/** Split `total` across weights, largest remainder, summing exactly. */
function splitByWeights(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!total) return weights.map(() => 0);
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? total : 0));
  const exact = weights.map((w) => (total * w) / sum);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((_, i) => i)
    .sort((a, b) => (exact[b] - out[b]) - (exact[a] - out[a]) || a - b);
  for (const i of order) { if (left <= 0) break; out[i] += 1; left -= 1; }
  return out;
}

/**
 * Attribute dual lunch/dinner portions to the two coverage rows: fill each
 * kind's unplanned deficit in proportion first (10 dual portions in a
 * 7+7 plan read 5/5, not 7/3), any excess in proportion to occasions.
 */
function attributeDual(total, occasions, singlePlanned) {
  const kinds = ['lunch', 'dinner'];
  const deficits = kinds.map((k) => Math.max(0, occasions[k] - singlePlanned[k]));
  const deficitSum = deficits.reduce((a, b) => a + b, 0);
  let parts;
  if (total <= deficitSum) {
    parts = splitByWeights(total, deficits);
  } else {
    const excess = splitByWeights(total - deficitSum, kinds.map((k) => occasions[k]));
    parts = deficits.map((d, i) => d + excess[i]);
  }
  return { lunch: parts[0], dinner: parts[1] };
}

function groupFor(food) {
  const c = String(food?.category || '').toLowerCase();
  if (/produce|fruit|vegetable/.test(c)) return 'Produce';
  if (/protein|meat|seafood|dairy|egg/.test(c)) return 'Protein & dairy';
  if (c) return 'Pantry';
  const n = String(food?.name || '').toLowerCase();
  if (/\b(avocado|berry|berries|blueberries|strawberries|raspberries|banana|apple|lemon|lime|cilantro|parsley|onion|garlic|tomato|pepper|spinach|lettuce|cucumber|carrot|potato|camote|broccoli|broccolini|zucchini|mushroom|fruit|vegetable|pl[aá]tano|cebolla|ajo)\b/.test(n)) return 'Produce';
  if (/\b(chicken|beef|pork|salmon|fish|tuna|shrimp|egg|eggs|yogurt|cheese|cotija|milk|turkey|pollo|huevo|queso|salm[oó]n)\b/.test(n)) return 'Protein & dairy';
  return 'Pantry';
}
function display(amount, unit) {
  const u = String(unit || '').toLowerCase();
  if (u === 'g' && amount >= 1000) return `${round1(amount / 1000)} kg`;
  if (u === 'ml' && amount >= 1000) return `${round1(amount / 1000)} L`;
  return `${round1(amount)} ${unit}`;
}

async function publishedValid() {
  const recipes = await CoachRecipe.find({ status: 'published', $and: [await clientVisibleRecipes()] }).lean();
  recipes.sort(sazon.menuOrder); // new dishes lead, same as the Menu
  const foodMap = await sazon.foodsById(recipes.flatMap((r) => (r.ingredients || []).map((i) => i.foodId)));
  const valid = []; const unavailable = [];
  for (const r of recipes) {
    try {
      if (!r.ingredients?.length || !sazon.baseIngredients(r.ingredients, foodMap).length) throw new Error('No ingredients');
      valid.push(r);
    } catch (err) {
      // Passed to the client, never silently missing from the catalog.
      unavailable.push({ id: String(r._id), name: r.name,
        message: 'This recipe is temporarily unavailable.', error: err.message });
    }
  }
  return { valid, foodMap, unavailable };
}

function budgetsByKind(setup) {
  const slots = engine.buildSlots(setup.mealCounts);
  const budgets = engine.distributeBudgets(setup.targets, slots);
  const out = {};
  for (const kind of KINDS) {
    const slot = slots.find((s) => s.type === kind);
    out[kind] = slot ? budgets.get(slot.id)
      : engine.representativeBudget(setup.targets, setup.mealCounts, kind);
  }
  return out;
}

async function catalog(setup, valid, foodMap) {
  const budgets = budgetsByKind(setup);
  const rows = [];
  for (const r of valid) {
    const eligible = sazon.eligibleOf(r);
    const dual = isDualLunchDinner(eligible);
    // Dual dishes: lunch and dinner weights are identical, so the lunch
    // budget (dinner when no lunch is configured) is the portion for either.
    const plannerKind = dual
      ? ((setup.mealCounts.lunch || 0) > 0 ? 'lunch' : 'dinner')
      : eligible.find((k) => (setup.mealCounts[k] || 0) > 0) || r.category;
    const portion = await sazon.scaledRecipe(r, budgets[plannerKind], foodMap, { budgetKind: 'typical' });
    rows.push({
      id: String(r._id), name: r.name, description: r.description || '',
      category: r.category, eligibleCategories: eligible, plannerKind,
      plannerGroup: dual ? 'lunch_dinner' : plannerKind,
      tags: r.tags || [], alcohol: Boolean(r.alcohol), photoUrl: sazon.photoUrlFor(r), menuTopAt: r.menuTopAt || null,
      budget: portion.budget, budgetKind: 'typical', macros: portion.macros, fit: portion.fit,
      scaling: portion.scaling, caution: portion.caution, isBestFit: false, compensated: false,
      instructions: portion.instructions, description: portion.description,
      prepTimeMinutes: portion.prepTimeMinutes, cookTimeMinutes: portion.cookTimeMinutes,
      servingDefinition: portion.servingDefinition,
      unquantifiedIngredients: portion.unquantifiedIngredients, unquantified: portion.unquantified,
      ingredients: portion.ingredients,
      ingredientNames: portion.ingredients.map((i) => i.name),
    });
  }
  // One badge per meal kind, only for an actually decent fit — the same
  // rule as the menu list, never a recipe badging itself.
  for (const kind of KINDS) {
    const ofKind = rows.filter((r) => r.plannerKind === kind && !r.alcohol);
    const best = ofKind.reduce((m, r) => (!m || r.fit.score > m.fit.score ? r : m), null);
    if (best && best.fit.label !== 'poor') best.isBestFit = true;
  }
  return rows;
}

/**
 * Selected portions solved together across kinds (sazonService's joint
 * solve): budgets x portions is the pool, drinks are fixed constants whose
 * calories come out of the meals. items: [{key, recipe, budget, times}].
 */
function compensatedPortions(items, foodMap) {
  return sazon.jointScaledRecipes(items.map((x) => ({ ...x, budgetKind: 'typical' })), foodMap);
}

async function recentlyUsed(userId, tenantId, plan, publishedIds) {
  const plans = await SazonDayPlan.find({ userId, tenantId }).sort({ date: -1, updatedAt: -1 }).lean();
  const events = [];
  for (const p of plans) for (const s of p.selections || []) {
    if (s.recipeId) events.push({ id: String(s.recipeId), at: new Date(`${p.date}T12:00:00Z`), source: 'day' });
  }
  for (const r of plan.recent || []) events.push({ id: String(r.recipeId), at: new Date(r.at), source: 'planner' });
  events.sort((a, b) => b.at - a.at);
  const seen = new Set(); const out = [];
  for (const e of events) {
    if (seen.has(e.id) || !publishedIds.has(e.id)) continue;
    seen.add(e.id); out.push(e.id);
  }
  return out;
}

/** Which occasion pool a recipe shops from for this client's meal counts. */
function classify(recipe, setup) {
  const eligible = sazon.eligibleOf(recipe);
  const dual = isDualLunchDinner(eligible);
  const category = dual
    ? ((setup.mealCounts.lunch || 0) > 0 ? 'lunch' : 'dinner')
    : eligible.find((k) => (setup.mealCounts[k] || 0) > 0) || recipe.category;
  return { category, group: dual ? 'lunch_dinner' : category };
}

/**
 * Fill null times for a horizon: breakfasts/snacks sent all-null get the
 * even default split of their occasions (a lone null beside explicit
 * counts shops once); lunch/dinner is one pooled system (dual dishes).
 * Explicit counts are never touched.
 */
function assignDefaultTimes(clean, setup, days) {
  for (const kind of ['breakfast', 'snack']) {
    const group = clean.filter((s) => s.group === kind);
    if (group.length && group.every((s) => s.times == null)) {
      const defaults = defaultTimes(group.length, (setup.mealCounts[kind] || 0) * days);
      group.forEach((s, i) => { s.times = defaults[i]; });
    }
    group.forEach((s) => { if (s.times == null) s.times = 1; });
  }
  defaultLunchDinnerTimes(
    clean.filter((s) => ['lunch', 'dinner', 'lunch_dinner'].includes(s.group)),
    { lunch: (setup.mealCounts.lunch || 0) * days,
      dinner: (setup.mealCounts.dinner || 0) * days });
}

/**
 * A plan saved under a retired horizon (30 days) migrates on first read:
 * the horizon clamps to 7 and the stored portion counts are RE-DERIVED
 * for 7 days with the same default-split engine a duration change uses —
 * never the old 30-day counts shopped as a 7-day list, and no pool left
 * over its occasions except the designed 1-each when more recipes are
 * picked than occasions exist. Every selection is kept, in order: a
 * recipe the client stepped to 0 stays 0 (and takes no occasions),
 * off-menu recipes re-derive by their kind and still show unavailable,
 * and a recipe that no longer exists at all is kept at 1 portion,
 * unshopped, rather than silently dropped. Checked items clear, exactly
 * like an edited plan — the amounts changed. The conditional update
 * makes two concurrent first reads migrate once.
 */
/** Portion counts re-derived for a horizon + meal counts (see above). */
async function rederivedSelections(plan, setup, days) {
  const recipes = await CoachRecipe.find({
    _id: { $in: (plan.selections || []).map((x) => x.recipeId).filter(Boolean) },
  }).lean();
  const byId = new Map(recipes.map((r) => [String(r._id), r]));
  const clean = (plan.selections || []).map((x) => {
    const recipe = byId.get(String(x.recipeId));
    if (!recipe) return { recipeId: x.recipeId, times: x.times > 0 ? 1 : 0, group: null };
    return { recipeId: x.recipeId, times: x.times > 0 ? null : 0, ...classify(recipe, setup) };
  });
  // Zeroed and vanished selections take no occasions from the remaining picks.
  assignDefaultTimes(clean.filter((x) => x.group && x.times == null), setup, days);
  return clean.map(({ recipeId, times }) => ({ recipeId, times }));
}

async function migrateLegacyHorizon(plan, setup) {
  const days = normalizePlannerDays(plan.days);
  const migrated = await SazonPlanner.findOneAndUpdate(
    { _id: plan._id, days: plan.days },
    { $set: { days, checked: [], selections: await rederivedSelections(plan, setup, days) } },
    { new: true }
  );
  return migrated || SazonPlanner.findById(plan._id); // a concurrent read won
}

async function load(userId, tenantId, setup) {
  // Atomic first-GET: two concurrent loads must not race the unique index.
  let plan = await SazonPlanner.findOneAndUpdate(
    { userId, tenantId },
    { $setOnInsert: { userId, tenantId, setupFingerprint: fingerprint(setup) } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  if (!PLANNER_DAYS.includes(plan.days)) plan = await migrateLegacyHorizon(plan, setup);
  if (plan.setupFingerprint !== fingerprint(setup)) {
    // Meal counts changed: the stored counts were derived for other
    // occasions (14 snacks in a 7-day plan after dropping to one snack a
    // day), so re-derive them with the same engine a horizon change uses.
    // A targets-only change keeps the client's explicit counts; portions
    // re-solve at read time either way. Checked items clear — amounts moved.
    let previousCounts = null;
    try { previousCounts = JSON.parse(plan.setupFingerprint)?.[1] || null; } catch (_) {}
    if (previousCounts && JSON.stringify(previousCounts) !== JSON.stringify(setup.mealCounts)
      && plan.selections?.length) {
      plan.selections = await rederivedSelections(plan, setup, plan.days);
    }
    plan.checked = []; plan.setupFingerprint = fingerprint(setup); await plan.save();
  }
  return plan;
}

async function compute(userId, tenantId, plan, setup) {
  const { valid, foodMap, unavailable: catalogUnavailable } = await publishedValid();
  const rows = await catalog(setup, valid, foodMap);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const docById = new Map(valid.map((r) => [String(r._id), r]));
  // Selected portions compensated across kinds; the catalog above keeps
  // typical portions for browsing. Zeroed selections shop nothing and take
  // no part in the pool.
  const shopped = (plan.selections || []).filter((x) => x.times > 0 && byId.has(String(x.recipeId)));
  const compensated = shopped.length ? compensatedPortions(shopped.map((x) => ({
    key: String(x.recipeId), recipe: docById.get(String(x.recipeId)),
    budget: byId.get(String(x.recipeId)).budget, times: x.times,
  })), foodMap) : new Map();
  const portionOf = (row) => {
    const out = compensated.get(row.id);
    return out ? { ...row, macros: out.macros, ingredients: out.ingredients, fit: out.fit,
      scaling: out.scaling, caution: out.caution, compensated: true } : row;
  };
  const catMap = await ingredientsSvc.catalogWithPurchases([...foodMap.keys()]);
  const extra = await sazon.foodsById([...catMap.keys()].filter((id) => !foodMap.has(id)));
  for (const [k, v] of extra) foodMap.set(k, v);
  const groceries = new Map();
  let totalMacros = engine.zeroMacros(); let portions = 0;
  const selections = []; const unavailable = [];
  for (const sel of plan.selections) {
    const recipe = byId.get(String(sel.recipeId));
    if (!recipe) {
      unavailable.push({ recipeId: String(sel.recipeId), times: sel.times,
        message: 'A recipe in this plan is no longer on the menu and is not shopped.' });
      continue;
    }
    const portioned = portionOf(recipe);
    selections.push({ recipeId: recipe.id, times: sel.times, recipe: portioned });
    portions += sel.times;
    totalMacros = engine.addMacros(totalMacros, engine.scaleMacros(portioned.macros, sel.times));
    for (const ing of portioned.ingredients) {
      if (!sel.times) continue;
      const cat = catMap.get(ing.foodId);
      if (cat?.groceryExclude) continue; // water, reserved broth
      // Aggregate on the store form: cooked -> raw/dry through the yield.
      const purchaseId = cat?.purchase?.foodId || ing.foodId;
      const purchaseCat = catMap.get(purchaseId) || cat;
      const food = foodMap.get(purchaseId) || foodMap.get(ing.foodId);
      const unit = food?.servingUnit || ing.unit;
      const perPortion = cat?.purchase?.cookedYield
        ? ing.amount / cat.purchase.cookedYield : ing.amount;
      const key = `${purchaseId}|${unit}`;
      if (!groceries.has(key)) groceries.set(key, { key, foodId: purchaseId,
        name: food?.name || ing.name, unit, amount: 0,
        group: purchaseCat?.aisle || groupFor(food), servingNote: '',
        servingSize: food?.servingSize || null, food, cat: purchaseCat,
        purchaseNote: cat?.purchase?.note || null, contributors: new Map() });
      const line = groceries.get(key);
      if (cat?.purchase?.note && !line.purchaseNote) line.purchaseNote = cat.purchase.note;
      line.amount = round1(line.amount + perPortion * sel.times);
      const prior = line.contributors.get(recipe.id);
      line.contributors.set(recipe.id, {
        recipeId: recipe.id, name: recipe.name, photoUrl: recipe.photoUrl || null,
        category: recipe.category, times: sel.times, unit,
        amountPerPortion: round1((prior?.amountPerPortion || 0) + perPortion),
        amount: round1((prior?.amount || 0) + perPortion * sel.times),
      });
    }
  }
  const checked = new Set(plan.checked);
  const groceryRows = [...groceries.values()].map(({ food, cat, contributors, ...g }) => {
    const buy = ingredientsSvc.packageFor(g.amount, g.unit, cat);
    let count = null;
    if (!buy && String(g.unit).toLowerCase() === 'g' && food?.groceryUnitGrams > 0 && food.groceryUnitLabel) {
      const n = Math.ceil(g.amount / food.groceryUnitGrams);
      count = { n, label: n === 1 ? food.groceryUnitLabel : (food.groceryUnitPlural || `${food.groceryUnitLabel}s`) };
    } else if (!buy && !['g', 'kg', 'ml', 'l'].includes(String(g.unit).toLowerCase())) {
      count = { n: Math.ceil(g.amount), label: g.unit };
    }
    const checkPantry = Boolean(cat?.pantryStaple);
    return { ...g, count, exact: display(g.amount, g.unit),
    need: { amount: g.amount, unit: g.unit, display: display(g.amount, g.unit) },
    buy, checkPantry, pantryStaple: checkPantry,
    gramsOnly: !buy && !count,
    contributors: [...contributors.values()].map((c) => ({ ...c, display: display(c.amount, c.unit) }))
      .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name)),
    display: buy ? buy.display : count ? `${count.n} ${count.label}` : display(g.amount, g.unit),
    checked: checked.has(g.key),
    household: null };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const plannedByKind = { breakfast: 0, lunch: 0, dinner: 0, snack: 0 };
  let dualPlanned = 0;
  for (const s of selections) {
    if (s.recipe.plannerGroup === 'lunch_dinner') dualPlanned += s.times;
    else plannedByKind[s.recipe.plannerKind || s.recipe.category] += s.times;
  }
  const occasionsByKind = Object.fromEntries(
    KINDS.map((k) => [k, (setup.mealCounts[k] || 0) * plan.days]));
  const dualRows = attributeDual(dualPlanned, occasionsByKind, plannedByKind);
  plannedByKind.lunch += dualRows.lunch;
  plannedByKind.dinner += dualRows.dinner;
  const coverage = KINDS.map((kind) => {
    const occasions = occasionsByKind[kind];
    const planned = plannedByKind[kind];
    return { kind, occasions, planned, unplanned: Math.max(0, occasions - planned),
      over: Math.max(0, planned - occasions) };
  });
  const averageDailyMacros = engine.roundMacros(engine.scaleMacros(totalMacros, 1 / plan.days));
  const averageDailyDeltas = engine.roundMacros(engine.subMacros(averageDailyMacros, setup.targets));
  const warnings = [];
  for (const c of coverage) {
    if (c.unplanned > 0 && selections.length) warnings.push({ code: 'coverage_under', kind: c.kind,
      message: `${c.unplanned} of ${c.occasions} ${c.kind} meals are not in this plan, so the daily average covers only what is picked.` });
    if (c.over > 0) warnings.push({ code: 'coverage_over', kind: c.kind,
      message: `${c.planned} ${c.kind} portions for ${c.occasions} meals — more than the plan needs.` });
  }
  const drinks = selections.filter((x) => x.recipe.alcohol && x.times > 0);
  if (drinks.length) warnings.push({ code: 'alcohol',
    recipeIds: drinks.map((x) => x.recipeId),
    message: 'Drinks are fixed pours: their calories count and the meals adjust around them, but a drink cannot carry protein, carbs or fat — expect the average day to land a little short on macros.' });
  if (unavailable.length) warnings.push({ code: 'unavailable',
    message: 'A recipe in this plan is no longer on the menu and is not shopped.' });
  const tolerance = { calories: Math.max(75, setup.targets.calories * 0.05), protein: 10, carbs: 10, fat: 5 };
  const off = engine.MACRO_KEYS.filter((k) => Math.abs(averageDailyDeltas[k]) > tolerance[k]);
  if (selections.some((x) => x.times > 0) && off.length) warnings.push({ code: 'average_off_target',
    macros: off, deltas: averageDailyDeltas,
    message: `The average day lands ${off.map((k) => `${Math.abs(Math.round(averageDailyDeltas[k]))}${k === 'calories' ? ' kcal' : `g ${k}`} ${averageDailyDeltas[k] > 0 ? 'over' : 'short'}`).join(', ')} — these recipes cannot carry every macro at once; swapping one for a closer fit helps.` });
  return {
    days: plan.days, targets: setup.targets, mealCounts: setup.mealCounts,
    catalog: rows, selections, unavailable, catalogUnavailable, warnings,
    recentIds: await recentlyUsed(userId, tenantId, plan, new Set(byId.keys())),
    groceries: groceryRows, coverage,
    averageDailyMacros, averageDailyDeltas,
    summary: { days: plan.days, portions, ingredients: groceryRows.length,
      checked: groceryRows.filter((g) => g.checked).length,
      occasions: coverage.reduce((a, c) => a + c.occasions, 0) },
  };
}

async function getPlanner(userId, tenantId) {
  const setup = await sazon.requireSetup(userId, tenantId);
  return compute(userId, tenantId, await load(userId, tenantId, setup), setup);
}

async function searchCatalog(userId, tenantId, q = '') {
  const setup = await sazon.requireSetup(userId, tenantId);
  const { valid, foodMap } = await publishedValid();
  const rows = await catalog(setup, valid, foodMap);
  const needle = String(q).trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((r) => r.name.toLowerCase().includes(needle)
    || r.category.includes(needle)
    || r.ingredientNames.some((n) => n.toLowerCase().includes(needle)));
}

function defaultTimes(count, occasions) {
  if (!count) return [];
  const total = Math.max(occasions, count); // never drop a chosen recipe to 0
  const base = Math.floor(total / count); const extra = total % count;
  return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

/**
 * Default times for the lunch/dinner system. Explicit counts reserve their
 * occasions first (dual explicit counts attributed like coverage); the
 * remaining lunch and dinner occasions are then dealt one by one to the
 * null-times recipe with the fewest so far that can fill that kind
 * (single-kind recipes win ties, they have nowhere else to go). So two
 * dual dishes in a 1-lunch/1-dinner 7 days get 7 each (14 pooled), a
 * lunch-only dish alone gets 7, and mixed picks cover 14 between them.
 * More null recipes than occasions left = 1 each, nothing dropped.
 */
function defaultLunchDinnerTimes(group, occasions) {
  const nulls = group.filter((s) => s.times == null);
  if (!nulls.length) return;
  const single = { lunch: 0, dinner: 0 };
  let dualExplicit = 0;
  for (const s of group) {
    if (s.times == null) continue;
    if (s.group === 'lunch_dinner') dualExplicit += s.times;
    else single[s.category] += s.times;
  }
  const dualRows = attributeDual(dualExplicit, occasions, single);
  const remaining = {
    lunch: Math.max(0, occasions.lunch - single.lunch - dualRows.lunch),
    dinner: Math.max(0, occasions.dinner - single.dinner - dualRows.dinner),
  };
  const totalLeft = remaining.lunch + remaining.dinner;
  if (nulls.length >= totalLeft) { nulls.forEach((s) => { s.times = 1; }); return; }
  nulls.forEach((s) => { s.times = 0; });
  const canFill = (s, kind) => s.group === 'lunch_dinner' || s.category === kind;
  while (remaining.lunch + remaining.dinner > 0) {
    // Alternate kinds in proportion: deal the kind with more left first.
    const kind = remaining.lunch >= remaining.dinner && remaining.lunch > 0 ? 'lunch' : 'dinner';
    remaining[kind] -= 1;
    const eligible = nulls.filter((s) => canFill(s, kind));
    if (!eligible.length) continue; // e.g. lunch-only picks, dinner occasions
    eligible.sort((a, b) => a.times - b.times
      || (a.group === 'lunch_dinner') - (b.group === 'lunch_dinner')
      || nulls.indexOf(a) - nulls.indexOf(b));
    eligible[0].times += 1;
  }
  // A null recipe can only end at 0 when its kind had no occasions left
  // (explicit counts took them); a chosen recipe still shops once.
  nulls.forEach((s) => { if (!s.times) s.times = 1; });
}

async function savePlanner(userId, tenantId, { days, selections } = {}) {
  const setup = await sazon.requireSetup(userId, tenantId);
  if (!PLANNER_DAYS.includes(Number(days))) throw sazon.httpError(400, 'days must be 1, 3 or 7');
  if (!Array.isArray(selections)) throw sazon.httpError(400, 'selections must be an array');
  const { valid } = await publishedValid();
  const byId = new Map(valid.map((r) => [String(r._id), r]));
  const seen = new Set(); const clean = [];
  for (const sel of selections) {
    const id = String(sel?.recipeId || '');
    if (seen.has(id)) continue; seen.add(id);
    if (!mongoose.isValidObjectId(id) || !byId.has(id)) throw sazon.httpError(400, 'Selections must be published menu recipes');
    const times = sel.times == null ? null : Number(sel.times);
    if (times != null && (!Number.isInteger(times) || times < 0 || times > 500)) {
      throw sazon.httpError(400, 'times must be a whole number 0-500');
    }
    clean.push({ recipeId: id, times, ...classify(byId.get(id), setup) });
  }
  assignDefaultTimes(clean, setup, Number(days));
  const plan = await load(userId, tenantId, setup);
  plan.days = Number(days);
  plan.selections = clean.map(({ recipeId, times }) => ({ recipeId, times }));
  plan.checked = []; plan.setupFingerprint = fingerprint(setup);
  const now = new Date();
  const recent = [...clean.map((s) => ({ recipeId: s.recipeId, at: now })), ...(plan.recent || [])];
  const rSeen = new Set();
  plan.recent = recent.filter((r) => !rSeen.has(String(r.recipeId)) && rSeen.add(String(r.recipeId))).slice(0, 50);
  await plan.save();
  return compute(userId, tenantId, plan, setup);
}

async function saveChecks(userId, tenantId, { checked } = {}) {
  const setup = await sazon.requireSetup(userId, tenantId);
  const plan = await load(userId, tenantId, setup);
  const keys = new Set((await compute(userId, tenantId, plan, setup)).groceries.map((g) => g.key));
  plan.checked = [...new Set(Array.isArray(checked) ? checked : [])].filter((k) => keys.has(k));
  await plan.save();
  return compute(userId, tenantId, plan, setup);
}

module.exports = { getPlanner, savePlanner, saveChecks, searchCatalog, defaultTimes, attributeDual, defaultLunchDinnerTimes, assignDefaultTimes, compensatedPortions, budgetsByKind };
