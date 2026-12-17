/**
 * Spark'd Sazon DB layer over the pure engine: setup (UserProfile), the day
 * ledger (SazonDayPlan snapshots + Meal logger records), coach recipes and
 * menu scaling. Coach recipes are global; day plans and meals are per
 * user/tenant.
 */
const mongoose = require('mongoose');
const UserProfile = require('../../models/UserProfile');
const Meal = require('../../models/Meal');
const GetSparkdFood = require('../../models/GetSparkdFood');
const CoachRecipe = require('../../models/CoachRecipe');
const MyRecipe = require('../../models/MyRecipe');
const SazonDayPlan = require('../../models/SazonDayPlan');
const { MEAL_WEIGHTS, SLOT_TYPES, DEFAULT_MEAL_COUNTS, isPaywallEnabled } = require('./config');
const engine = require('./engine');
const guidanceSvc = require('./guidance');
const aiPlan = require('./aiPlan');
const ingredientsSvc = require('./ingredients');
const { calculateFiberTarget } = require('../macroTargets');
const { validateCalculatorInputs } = require('./macroCalculator');
const { isRealDateString } = require('../../utils/dates');
const { STATIC_MENU_PHOTOS } = require('../../data/menu/staticPhotos');
const { clientVisibleRecipes, menuOwnerIdOr, isMenuOwner } = require('./menuOwner');

const TABS = {
  breakfasts: { categories: ['breakfast'], slotTypes: ['breakfast'] },
  lunch_dinners: { categories: ['lunch', 'dinner'], slotTypes: ['lunch', 'dinner'] },
  snacks: { categories: ['snack'], slotTypes: ['snack'] },
};

const eligibleOf = (r) => (r?.eligibleCategories?.length ? r.eligibleCategories : [r?.category].filter(Boolean));
const inCategories = (categories) => ({ $or: [
  { eligibleCategories: { $in: categories } },
  { category: { $in: categories }, $or: [{ eligibleCategories: { $size: 0 } }, { eligibleCategories: { $exists: false } }] },
] });

/** Client menu order (Jake, 2026-12-13): dishes that newly joined the
 * menu lead their tab, newest first; everything else keeps Diana's
 * sortOrder (the seeded book order, or her explicit reorder), then
 * alphabetical. ONE comparator for the menu, planner and MCP. */
function menuOrder(a, b) {
  const at = a.menuTopAt ? new Date(a.menuTopAt).getTime() : null;
  const bt = b.menuTopAt ? new Date(b.menuTopAt).getTime() : null;
  if (at !== null || bt !== null) {
    if (at === null) return 1;
    if (bt === null) return -1;
    if (at !== bt) return bt - at;
  }
  return (a.sortOrder ?? Infinity) - (b.sortOrder ?? Infinity)
    || String(a.name).localeCompare(String(b.name));
}

// Strictly increasing within a process, so recipes created in the same
// millisecond (a batch import) still order newest first.
let lastMenuTopMs = 0;
function nextMenuTopAt() {
  lastMenuTopMs = Math.max(Date.now(), lastMenuTopMs + 1);
  return new Date(lastMenuTopMs);
}

const MENU_TABS_BY_CATEGORY = {
  breakfast: 'breakfasts', lunch: 'lunch_dinners', dinner: 'lunch_dinners', snack: 'snacks',
};

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function validDate(value) {
  const date = value || new Date().toISOString().slice(0, 10);
  // Round-trip check: 2026-02-31 parses as March in JS, it is not a date.
  if (!isRealDateString(date)) throw httpError(400, 'date must be a real YYYY-MM-DD date');
  return String(date);
}

// Sane ceilings, far above any real client: a typo'd extra zero is a 400,
// not a 18,000-calorie day ledger.
const TARGET_CEILINGS = { calories: 10000, protein: 1000, carbs: 1500, fat: 600 };

function validateTargets(targets) {
  const out = {};
  for (const key of engine.MACRO_KEYS) {
    const n = Number(targets?.[key]);
    if (!Number.isFinite(n) || n <= 0 || n > TARGET_CEILINGS[key]) {
      throw httpError(400, `targets.${key} must be a positive number up to ${TARGET_CEILINGS[key]}`);
    }
    out[key] = n;
  }
  return engine.roundMacros(out);
}

function validateMealCounts(mealCounts) {
  const out = {};
  for (const type of SLOT_TYPES) {
    const n = Number(mealCounts?.[type]);
    if (!Number.isInteger(n) || n < 0 || n > 4) {
      throw httpError(400, `mealCounts.${type} must be an integer 0-4`);
    }
    out[type] = n;
  }
  if (Object.values(out).reduce((a, b) => a + b, 0) < 1) {
    throw httpError(400, 'Configure at least one meal');
  }
  return out;
}

/**
 * Past-day setup snapshots (SazonDayPlan.setupSnapshot). A plan stores the
 * targets + meal counts at its first write, refreshed on writes while the
 * day is today/future (UTC); a past date computes from its snapshot, so a
 * later target change never rewrites history. saveSetup with the client's
 * own date refreshes that day explicitly, which also covers a client
 * whose today is already yesterday in UTC. Pre-snapshot plans (absent or
 * invalid snapshot) keep using the current setup.
 */
const utcToday = () => new Date().toISOString().slice(0, 10);
const snapshotOf = (setup) => ({ targets: { ...setup.targets }, mealCounts: { ...setup.mealCounts } });

function effectiveSetup(setup, plan, date) {
  if (!plan?.setupSnapshot || date >= utcToday()) return setup;
  try {
    return {
      ...setup, configured: true,
      targets: validateTargets(plan.setupSnapshot.targets),
      mealCounts: validateMealCounts(plan.setupSnapshot.mealCounts),
    };
  } catch (_) { return setup; }
}

// ── Setup (entered targets, shared with logger/planner via UserProfile) ────

function setupFromProfile(profile) {
  const prefs = profile?.mealPreferences || {};
  const mealCounts = {
    breakfast: prefs.breakfast ?? DEFAULT_MEAL_COUNTS.breakfast,
    lunch: prefs.lunch ?? DEFAULT_MEAL_COUNTS.lunch,
    dinner: prefs.dinner ?? DEFAULT_MEAL_COUNTS.dinner,
    snack: prefs.snacks ?? DEFAULT_MEAL_COUNTS.snack,
  };
  const targets = profile
    ? {
        calories: Number(profile.dailyCalories) || 0,
        protein: Number(profile.macros?.protein) || 0,
        carbs: Number(profile.macros?.carbs) || 0,
        fat: Number(profile.macros?.fat) || 0,
      }
    : null;
  const configured = Boolean(targets && engine.MACRO_KEYS.every((k) => targets[k] > 0));
  return {
    configured,
    targets: configured ? engine.roundMacros(targets) : null,
    // Pre-calculator profiles were all coach-entered. Body stats are NOT
    // echoed here: coach insights read getSetup, and calculator inputs are
    // the client's own profile detail, not setup data.
    targetsSource: configured ? (profile.targetsSource || 'coach') : null,
    mealCounts,
    weights: { ...MEAL_WEIGHTS },
  };
}

async function getSetup(userId, tenantId) {
  return setupFromProfile(await UserProfile.findOne({ userId, tenantId }).lean());
}

async function saveSetup(userId, tenantId, { targets, mealCounts, date, targetsSource, calculatorInputs } = {}) {
  const cleanTargets = validateTargets(targets);
  const cleanCounts = validateMealCounts(mealCounts);
  if (targetsSource !== undefined && !['coach', 'calculated'].includes(targetsSource)) {
    throw httpError(400, "targetsSource must be 'coach' or 'calculated'");
  }
  const existing = await UserProfile.findOne({ userId, tenantId }).lean();
  // Absent source (older client): keep what is stored, else coach — every
  // pre-calculator target was coach-entered. The targets themselves are
  // stored exactly as confirmed either way: a calculated result the client
  // then edited is never recomputed back over their edit.
  const source = targetsSource || existing?.targetsSource || 'coach';
  // Calculator inputs are stored only with a calculated save, into the
  // profile's existing body-stat fields (height cm, weight kg). A coach
  // save neither writes nor clears them; a calculated re-save without new
  // inputs keeps the ones already there.
  const inputs = source === 'calculated' && calculatorInputs
    ? validateCalculatorInputs(calculatorInputs)
    : null;
  const profile = await UserProfile.findOneAndUpdate(
    { userId, tenantId },
    {
      $set: {
        dailyCalories: cleanTargets.calories,
        targetsSource: source,
        ...(inputs ? {
          height: inputs.heightCm, weight: inputs.weightKg, age: inputs.age,
          gender: inputs.gender, activityLevel: inputs.activityLevel, goal: inputs.goal,
        } : {}),
        macros: {
          protein: cleanTargets.protein,
          carbs: cleanTargets.carbs,
          fat: cleanTargets.fat,
          // Fiber is the one derived goal (never entered). A calculated
          // save always re-derives it from the confirmed calories, so a
          // stale fiber goal never rides along; a coach save keeps an
          // existing one, else derives it (no 0g fiber target).
          fiber: source === 'calculated' || !(Number(existing?.macros?.fiber) > 0)
            ? calculateFiberTarget(cleanTargets.calories)
            : Number(existing.macros.fiber),
        },
        mealPreferences: {
          breakfast: cleanCounts.breakfast,
          lunch: cleanCounts.lunch,
          dinner: cleanCounts.dinner,
          snacks: cleanCounts.snack,
        },
      },
      $setOnInsert: { userId, tenantId },
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
  ).lean();
  const setup = setupFromProfile(profile);
  // Targets/counts changed: keep filled meals that still exist and reflow
  // the client's today (when supplied, else UTC today) AND every future
  // plan — a week planned ahead must not keep last month's targets —
  // refreshing each setup snapshot first. Past days stay snapshot-fixed.
  const anchor = date ? validDate(date) : utcToday();
  const upcoming = await SazonDayPlan.find({ userId, tenantId, date: { $gte: anchor } })
    .select('date').sort({ date: 1 }).lean();
  for (const { date: day } of upcoming) {
    await SazonDayPlan.updateOne({ userId, tenantId, date: day },
      { $set: { setupSnapshot: snapshotOf(setup) } });
    await reflowDay(userId, tenantId, day, null).catch(() => {});
  }
  return setup;
}

async function requireSetup(userId, tenantId) {
  const setup = await getSetup(userId, tenantId);
  if (!setup.configured) throw httpError(400, 'Sazon setup required: enter daily targets and meal counts first');
  return setup;
}

// ── Day ledger ───────────────────────────────────────────────────────────────

/** Logger math: quantity is in the food's serving unit. */
function mealMacros(meal) {
  const servingSize = Number(meal.foodItem?.servingSize) || 0;
  const factor = servingSize > 0 ? (Number(meal.quantity) || 0) / servingSize : 0;
  return engine.scaleMacros(meal.foodItem || {}, factor);
}

/**
 * Meals counting toward `date`: sazonDate when present, else the timestamp's
 * UTC date (the logger sends sazonDate for slot logging, so the fallback only
 * catches plain logger entries).
 */
async function mealsForDate(userId, tenantId, date) {
  const start = new Date(`${date}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return Meal.find({
    userId,
    tenantId,
    $or: [
      { sazonDate: date },
      { sazonDate: null, timestamp: { $gte: start, $lt: end } },
      { sazonDate: { $exists: false }, timestamp: { $gte: start, $lt: end } },
    ],
  }).sort({ timestamp: 1 }).lean();
}

async function loadDay(userId, tenantId, date, setup) {
  const [plan, meals] = await Promise.all([
    SazonDayPlan.findOne({ userId, tenantId, date }).lean(),
    mealsForDate(userId, tenantId, date),
  ]);
  // Snapshots taken before static photos carry the slow GridFS API path;
  // swap in the CDN file for book photos (coach uploads keep their path).
  const snapRecipes = plan?.selections?.length
    ? await CoachRecipe.find({ _id: { $in: plan.selections.map((s) => s.recipeId).filter(Boolean) } })
      .select('externalId photoFileId photoIsCoachUpload').lean()
    : [];
  const snapById = new Map(snapRecipes.map((r) => [String(r._id), r]));
  const selections = {};
  for (const sel of plan?.selections || []) {
    const current = sel.recipeId ? snapById.get(String(sel.recipeId)) : null;
    const currentUrl = current ? photoUrlFor(current) : null;
    selections[sel.slotId] = {
      recipeId: sel.recipeId ? String(sel.recipeId) : null,
      name: sel.name,
      photoUrl: (currentUrl && currentUrl.startsWith('/menu-photos/') ? currentUrl : sel.photoUrl) || null,
      macros: sel.macros,
      // Planned vs eaten rides along so the engine, the joint solve and
      // the client all read the same state. adjustable is per ingredient:
      // the portion editor only offers steppers where the snapshot's own
      // saved nutrition can reprice the amount (engine.ingredientAdjustable).
      state: sel.state === 'eaten' ? 'eaten' : 'planned',
      portionsManual: Boolean(sel.portionsManual),
      eatenAt: sel.eatenAt || null,
      ingredients: (sel.ingredients || []).map((ing) => ({
        ...ing, adjustable: engine.ingredientAdjustable(ing),
      })),
      instructions: sel.instructions || [],
      description: sel.description || '',
      prepTimeMinutes: sel.prepTimeMinutes || 0,
      cookTimeMinutes: sel.cookTimeMinutes || 0,
      alcohol: Boolean(sel.alcohol),
      scaling: sel.scaling || null,
      servingDefinition: sel.servingDefinition || null,
      unquantifiedIngredients: sel.unquantifiedIngredients || [],
      unquantified: (sel.unquantifiedIngredients || []).map((text) => ({ text, countedInMacros: false })),
      budget: sel.budget || null,
      budgetKind: 'slot',
      fit: sel.fit || null,
      caution: sel.caution || null,
      source: sel.source === 'plan' ? 'plan' : 'manual',
    };
  }
  const daySetup = effectiveSetup(setup, plan, date);
  // A logger entry with a meal type but no slot (Log tab: Breakfast picked
  // in the meal-type selector, no slot chip) IS that meal — map it into a
  // slot of its type at read time, so records already logged that way show
  // up too. Only the explicit 'unassigned' sentinel (slot cleared/swapped)
  // stays out of slots, and it is still rendered by name.
  const slots = daySetup.configured ? engine.buildSlots(daySetup.mealCounts) : [];
  const explicit = new Set(meals.map((m) => m.sazonSlotId).filter(Boolean));
  const targetByType = new Map();
  const slotForType = (type) => {
    if (!targetByType.has(type)) {
      const ofType = slots.filter((x) => x.type === type);
      const pick = ofType.find((x) => !selections[x.id] && !explicit.has(x.id)) || ofType[0];
      targetByType.set(type, pick ? pick.id : null);
    }
    return targetByType.get(type);
  };
  // Her own recipe behind a log, resolved owner-scoped: another client's
  // id (or a deleted recipe) simply has no photo here.
  const myIds = [...new Set(meals.map((m) => m.myRecipeId).filter(Boolean).map(String))];
  const mine = myIds.length
    ? await MyRecipe.find({ _id: { $in: myIds }, userId, tenantId }).select('name photoFileId').lean()
    : [];
  // The coach's profile recipes are global CoachRecipes (2026-12-13); a
  // log of one resolves the same way, scoped to the coach who logged it.
  const coachMine = myIds.length
    ? await CoachRecipe.find({ _id: { $in: myIds }, coachId: userId, coachPersonal: true })
      .select('name photoFileId photoIsCoachUpload externalId coachPersonal').lean()
    : [];
  const myById = new Map([...mine, ...coachMine].map((r) => [String(r._id), r]));
  const loggedMeals = meals.map((m) => {
    const own = m.myRecipeId ? myById.get(String(m.myRecipeId)) : null;
    return {
      slotId: m.sazonSlotId === 'unassigned' ? null : (m.sazonSlotId || slotForType(m.type)),
      mealId: String(m._id),
      name: m.foodItem?.name || 'Logged food',
      type: m.type || null,
      macros: mealMacros(m),
      myRecipeId: own ? String(own._id) : null,
      myRecipeName: own ? own.name : null,
      photoUrl: own?.coachPersonal ? photoUrlFor(own)
        : own?.photoFileId ? `/my-recipes/${own._id}/photo?v=${own.photoFileId}` : null,
    };
  });
  return { plan, selections, loggedMeals, setup: daySetup, currentSetup: setup };
}

const dayObject = (date, setup, selections, loggedMeals) => ({
  date,
  ...engine.computeDay({ targets: setup.targets, mealCounts: setup.mealCounts, selections, loggedMeals }),
});

async function getToday(userId, tenantId, dateInput) {
  const date = validDate(dateInput);
  const { selections, loggedMeals, setup } = await loadDay(userId, tenantId, date, await getSetup(userId, tenantId));
  if (!setup.configured) throw httpError(400, 'Sazon setup required: enter daily targets and meal counts first');
  const day = dayObject(date, setup, selections, loggedMeals);
  for (const slot of day.slots) slot.suggestions = [];
  Object.assign(day, await buildGuidance(day).catch(() => ({ guidance: null, quickAdds: [] })));
  return day;
}

/**
 * Automatic suggestions for the slots still open (Jake, 2026-12-11: "if we
 * went out for lunch and went off the menu we need the dinner to
 * automatically adjust proportions and meal suggestions"). A selected
 * dinner already re-solves jointly the moment the off-menu lunch is logged
 * (reflowDay); an EMPTY dinner gets real published Diana recipes portioned
 * to its actual remaining reserve and ranked by how well they close the
 * gap (guidance focus included — a carb-heavy lunch surfaces lower-carb,
 * protein-carrying dinners). Non-alcohol only, dishes already on the day
 * excluded, no slot leads with a dish another slot already leads with.
 * DB-free so tests run the identical math on the real menu.
 *
 * Shape, on every slot of the day response (filled and blank slots []):
 *   slot.suggestions: [{recipeId, name, photoUrl, macros, fit, caution,
 *                       why, budget, budgetKind: 'slot', scaling}]  (top 3)
 * Selecting one is the normal selectRecipe call, which re-solves the whole
 * day jointly — the suggestion portion is the honest preview, not a promise
 * the other meals will not move.
 */
function suggestionsForDay(day, recipes, foodMap, g) {
  const empty = day.slots.filter((x) => x.status === 'empty');
  const chosen = new Set(day.slots.map((x) => x.selection?.recipeId).filter(Boolean).map(String));
  const cache = new Map(); // same type + reserve (two snacks) scales once
  const leadUsed = new Set();
  const out = new Map(day.slots.map((x) => [x.id, []]));
  for (const slot of empty) {
    const key = `${slot.type}|${JSON.stringify(slot.budget)}`;
    if (!cache.has(key)) {
      const scaled = [];
      for (const recipe of recipes) {
        if (recipe.alcohol || !eligibleOf(recipe).includes(slot.type)
          || chosen.has(String(recipe._id))) continue;
        try {
          const base = baseIngredients(recipe.ingredients, foodMap);
          scaled.push(serializeScaled(recipe,
            engine.scaleRecipe(base, slot.budget, { alcohol: false }), base,
            { budgetKind: 'slot', isLastSlot: empty.length === 1 }));
        } catch (_) { /* a broken recipe is simply not suggested */ }
      }
      cache.set(key, scaled);
    }
    const pool = cache.get(key).filter((x) => !leadUsed.has(x.id));
    const ranked = guidanceSvc.rankCandidates(pool.length ? pool : cache.get(key), g).slice(0, 3);
    if (ranked[0]) leadUsed.add(ranked[0].id);
    out.set(slot.id, ranked.map((x) => ({
      recipeId: x.id, name: x.name, photoUrl: x.photoUrl, macros: x.macros,
      fit: x.fit, caution: x.caution, why: x.why, budget: x.budget,
      budgetKind: 'slot', scaling: x.scaling,
    })));
  }
  return out;
}

/**
 * Guidance + automatic suggestions. Blank day -> no box and NO suggestions
 * (Jake, 2026-12-10: leave a blank day alone until Plan My Day). The moment
 * the day has any actuals — off-menu logged food or a chosen meal — every
 * remaining empty slot carries suggestions (above), from one recipe query
 * and one food query; photos are CDN paths, so no per-image backend calls.
 */
async function buildGuidance(day) {
  for (const slot of day.slots) slot.suggestions = [];
  const g = guidanceSvc.analyzeDay(day);
  if (!g) return { guidance: null, quickAdds: [] };
  const { empty, ratios, ...pub } = g;
  const guidance = ['blank', 'on_track'].includes(g.state) ? null : { ...pub, suggestions: [] };
  if (g.state !== 'blank' && empty.length) {
    const types = [...new Set(empty.map((x) => x.type))];
    const recipes = await CoachRecipe.find({
      status: 'published', alcohol: { $ne: true },
      $and: [inCategories(types), await clientVisibleRecipes()],
    }).lean();
    const foodMap = await foodsById(recipes.flatMap((r) => (r.ingredients || []).map((x) => x.foodId)));
    const bySlot = suggestionsForDay(day, recipes, foodMap, g);
    for (const slot of day.slots) slot.suggestions = bySlot.get(slot.id) || [];
  }
  return { guidance, quickAdds: [] };
}

/** Does that day have this slot? Current setup, or a past day's snapshot. */
async function slotExistsForDate(userId, tenantId, date, slotId) {
  const current = await getSetup(userId, tenantId);
  const plan = date && isRealDateString(date)
    ? await SazonDayPlan.findOne({ userId, tenantId, date }).lean() : null;
  const setup = plan ? effectiveSetup(current, plan, date) : current;
  if (!setup.configured) return true; // no setup to check against (plain logger)
  return engine.buildSlots(setup.mealCounts).some((s) => s.id === slotId);
}

/**
 * Budget a slot would reserve if it were empty — so swapping a filled slot
 * scales the new recipe to the slot's real share, not to what is left over
 * after the old selection.
 */
function budgetForSlot(setup, selections, loggedMeals, slotId) {
  const rest = { ...selections };
  delete rest[slotId];
  const day = engine.computeDay({
    targets: setup.targets,
    mealCounts: setup.mealCounts,
    selections: rest,
    // Logged food in the slot is real and stays deducted (as unassigned);
    // only the old recipe snapshot leaves the ledger.
    loggedMeals: loggedMeals.map((m) => (m.slotId === slotId ? { ...m, slotId: null } : m)),
  });
  const slot = day.slots.find((s) => s.id === slotId);
  if (!slot) throw httpError(400, `Unknown slot ${slotId} for the configured meals`);
  return { slot, budget: slot.budget, day };
}


/**
 * REFLOW: re-portion a day after anything on it changes — a select, swap,
 * remove, off-menu log/edit/delete (slotted, unassigned, or plain logger),
 * or a setup change. Rule (documented, deterministic):
 *  - Logged food never moves; unassigned food always deducts.
 *  - A frozen selection (marked eaten, or portions set by hand) never
 *    moves either: it leaves the solve pool as a fixed actual and the
 *    still-planned recipes re-solve around it (jointScaleDay).
 *  - EVERY flexible selected recipe re-solves JOINTLY against the day
 *    (jointScaleDay), not just the ones after the changed slot: the old
 *    eating-order walk dumped the whole residual into the last snack and
 *    made portions depend on pick order. afterSlotId is kept for callers
 *    but no longer anchors anything — an unknown or 'unassigned' anchor
 *    reflows the day exactly like any other change, never a silent no-op.
 *  - Empty slots keep their weight reserve; a drink's fixed pour and a
 *    deleted/unpublished/broken recipe's snapshot are constants the meals
 *    compensate around.
 *  - Only the acted-on date is touched, under that day's setup snapshot;
 *    setup changes call this for today + future plans only.
 */
async function reflowDay(userId, tenantId, date, afterSlotId) { // eslint-disable-line no-unused-vars
  const { plan, selections, loggedMeals, setup, currentSetup } =
    await loadDay(userId, tenantId, date, await getSetup(userId, tenantId));
  if (!setup.configured) return null;
  // A write to today/future keeps the plan's snapshot at the current setup.
  if (plan && currentSetup.configured && date >= utcToday()) {
    await SazonDayPlan.updateOne({ userId, tenantId, date },
      { $set: { setupSnapshot: snapshotOf(currentSetup) } });
  }
  const day = dayObject(date, setup, selections, loggedMeals);
  const recipeSlots = day.slots.filter((x) => x.status === 'recipe');
  if (!recipeSlots.length) return day;
  const recipes = await CoachRecipe.find({
    _id: { $in: recipeSlots.map((x) => x.selection.recipeId).filter((id) => mongoose.isValidObjectId(id)) },
    status: 'published',
  }).lean();
  const recipeMap = new Map(recipes.map((r) => [String(r._id), r]));
  const foodMap = await foodsById(recipes.flatMap((r) => (r.ingredients || []).map((x) => x.foodId)));
  const recipeBySlot = new Map(recipeSlots.map((slot) => {
    const recipe = recipeMap.get(String(slot.selection.recipeId)) || null;
    // A recipe whose food was deleted keeps its snapshot (like a vanished
    // recipe) instead of failing the whole day's reflow.
    try { if (recipe) baseIngredients(recipe.ingredients, foodMap); } catch (_) { return [slot.id, null]; }
    return [slot.id, recipe];
  }));
  const { scaled } = jointScaleDay({ targets: setup.targets, day, recipeBySlot, foodMap });
  const updates = new Map();
  for (const slot of recipeSlots) {
    const out = scaled.get(slot.id);
    if (out) updates.set(slot.id, snapshotSelection(slot.id, recipeBySlot.get(slot.id), out, slot.selection.source));
  }
  if (updates.size) {
    const doc = await SazonDayPlan.findOne({ userId, tenantId, date });
    if (doc) {
      doc.selections = doc.selections.map((x) => updates.get(x.slotId) || x);
      await doc.save();
    }
  }
  return getToday(userId, tenantId, date);
}

// ── Coach recipes ────────────────────────────────────────────────────────────

/**
 * Built-in book photos are static CDN files (public/menu-photos), never a
 * per-card Express + auth + entitlement + GridFS round trip — a Menu tab
 * fires ~30 of those at once against a 5-connection serverless pool, which
 * is exactly what left cards blank for seconds. Diana's own upload wins
 * over the book photo, versioned by file id so it can cache immutably.
 */
function photoUrlFor(recipe) {
  if (!recipe) return null;
  const uploaded = recipe.photoFileId
    ? `/sazon/recipes/${recipe._id}/photo?v=${recipe.photoFileId}` : null;
  if (recipe.photoIsCoachUpload && uploaded) return uploaded;
  if (STATIC_MENU_PHOTOS.has(recipe.externalId)) return `/menu-photos/${recipe.externalId}.webp`;
  return uploaded;
}

async function foodsById(foodIds) {
  const foods = await GetSparkdFood.find({ gsId: { $in: [...new Set(foodIds)] } }).lean();
  return new Map(foods.map((f) => [f.gsId, f]));
}

/** The nutrition source for one ingredient: the live food record when it
 * exists, is complete and still measures the amount the way the recipe
 * was written; otherwise the exact snapshot the coach saved from her
 * logger (USDA / daily-dataset / AI / quick-add foods have no food row,
 * and a later serving change must not silently rescale her dish). */
function ingredientFood(ing, foodMap) {
  const food = foodMap.get(ing.foodId);
  const snap = ing.snapshot?.name && Number(ing.snapshot.servingSize) > 0 ? ing.snapshot : null;
  if (food && !food.nutritionIncomplete
      && (!snap || (String(food.servingUnit) === String(snap.servingUnit)
        && Number(food.servingSize) === Number(snap.servingSize)))) return food;
  if (snap) return { ...snap, gsId: ing.foodId };
  return food || null;
}

/** Base ingredients with macros computed from the food records (or the
 * coach's saved snapshot), never typed totals. */
function baseIngredients(ingredients, foodMap) {
  return (ingredients || []).map((ing) => {
    const food = ingredientFood(ing, foodMap);
    if (!food) throw httpError(400, `Unknown foodId ${ing.foodId}`);
    const amount = Number(ing.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw httpError(400, `Ingredient ${ing.foodId} needs a positive amount`);
    const factor = food.servingSize > 0 ? amount / food.servingSize : 0;
    return {
      foodId: food.gsId,
      name: food.name,
      unit: food.servingUnit,
      baseAmount: amount,
      tag: ['protein', 'carb', 'fat', 'fixed'].includes(ing.tag) ? ing.tag : 'fixed',
      baseMacros: engine.scaleMacros(food, factor),
      servingNote: food.servingNote || '',
      category: food.category || null,
      servingSize: food.servingSize,
    };
  });
}

async function serializeCoachRecipe(recipe) {
  const foodMap = await foodsById((recipe.ingredients || []).map((i) => i.foodId));
  const base = baseIngredients(recipe.ingredients, foodMap);
  return {
    id: String(recipe._id),
    name: recipe.name,
    description: recipe.description || '',
    category: recipe.category,
    status: recipe.status,
    photoUrl: photoUrlFor(recipe),
    prepTimeMinutes: recipe.prepTimeMinutes || 0,
    cookTimeMinutes: recipe.cookTimeMinutes || 0,
    instructions: recipe.instructions || [],
    ingredients: base.map((i) => ({
      foodId: i.foodId,
      name: i.name,
      amount: i.baseAmount,
      unit: i.unit,
      tag: i.tag,
      macros: engine.roundMacros(i.baseMacros),
    })),
    macros: engine.roundMacros(engine.sumMacros(base.map((i) => i.baseMacros))),
    eligibleCategories: eligibleOf(recipe), tags: recipe.tags || [], alcohol: Boolean(recipe.alcohol),
    servingsMade: recipe.servingsMade ?? null, servingDefinition: recipe.servingDefinition || null,
    statedMacros: recipe.statedMacros || null, variancePercent: recipe.variancePercent ?? null,
    source: recipe.source || null, sourceIngredients: recipe.sourceIngredients || [],
    unquantifiedIngredients: unquantifiedFor(recipe, base), reviewFlags: recipe.reviewFlags || [],
    externalId: recipe.externalId || null,
    menuTopAt: recipe.menuTopAt || null,
    menuTab: MENU_TABS_BY_CATEGORY[recipe.category] || null,
    coachPersonal: Boolean(recipe.coachPersonal),
    publishWhenComplete: Boolean(recipe.publishWhenComplete),
    createdAt: recipe.createdAt,
    updatedAt: recipe.updatedAt,
  };
}

/**
 * Book lines with no usable quantity, marked NOT counted in the macros.
 * A line that does carry a quantity for an ingredient already structured
 * (Mini Baleadas' "1 cup black beans", weighed in the ingredient list) is
 * a duplicate of the real line, not an extra — dropped rather than shown
 * twice. To-taste lines always stay.
 */
function unquantifiedFor(recipe, base = []) {
  const cores = base.map((i) => String(i.name || '').split('(')[0].trim().toLowerCase())
    .filter((n) => n.length >= 4);
  return (recipe.unquantifiedIngredients || []).filter((line) => {
    const text = String(line).trim().toLowerCase();
    if (!/^[\d½¼¾⅓⅔]/.test(text)) return true;
    return !cores.some((core) => text.includes(core));
  });
}

/** One scaled recipe as the API serves it, whatever solved the portion. */
function serializeScaled(recipe, scaled, base, opts = {}) {
  const unquantified = unquantifiedFor(recipe, base);
  const budgetKind = opts.budgetKind || 'slot';
  const out = {
    id: recipe._id ? String(recipe._id) : null,
    name: recipe.name,
    description: recipe.description || '',
    category: recipe.category,
    menuTopAt: recipe.menuTopAt || null,
    photoUrl: recipe._id ? photoUrlFor(recipe) : null,
    prepTimeMinutes: recipe.prepTimeMinutes || 0,
    cookTimeMinutes: recipe.cookTimeMinutes || 0,
    instructions: recipe.instructions || [],
    budget: scaled.budget,
    // 'slot' = this day's real reserve; 'typical' = a normal meal of this
    // kind (browsing with no open slot, coach preview, planner catalog).
    budgetKind,
    macros: scaled.macros,
    fit: scaled.fit,
    // Only a LIST can name its best fit (getMenu / planner catalog set the
    // one badge); a lone recipe never badges itself.
    isBestFit: false,
    scaling: scaled.scaling,
    eligibleCategories: eligibleOf(recipe), tags: recipe.tags || [], alcohol: Boolean(recipe.alcohol),
    servingDefinition: recipe.servingDefinition || null,
    unquantifiedIngredients: unquantified,
    unquantified: unquantified.map((text) => ({ text, countedInMacros: false })),
    ingredients: scaled.ingredients,
  };
  out.caution = guidanceSvc.cautionFor(out, {
    isLastSlot: Boolean(opts.isLastSlot), alcohol: out.alcohol,
    scaling: out.scaling, budgetKind,
  });
  return out;
}

async function scaledRecipe(recipe, budget, foodMap, opts = {}) {
  const map = foodMap || (await foodsById((recipe.ingredients || []).map((i) => i.foodId)));
  const base = baseIngredients(recipe.ingredients, map);
  const scaled = engine.scaleRecipe(base, budget, { alcohol: Boolean(recipe.alcohol) });
  return serializeScaled(recipe, scaled, base, opts);
}

/**
 * Several recipes portioned JOINTLY (engine.solvePortions): the total pool
 * is the sum of their budgets x times, each recipe soft-anchored to its own
 * share. An item with fixedMacros and no recipe is a constant against the
 * pool (a vanished snapshot); a drink is a recipe with no scalable tag, so
 * its calories come out of the meals around it. Recipes must be valid —
 * callers turn a broken one into a constant first.
 * items: [{key, recipe, budget, times, fixedMacros, budgetKind, isLastSlot}]
 * Returns a Map key -> serialized scaled recipe (null for a constant).
 */
function jointScaledRecipes(items, foodMap) {
  const prepared = items.map((item) => ({
    ...item,
    base: item.recipe ? baseIngredients(item.recipe.ingredients, foodMap) : [],
  }));
  const solved = engine.solvePortions(prepared.map((item) => ({
    key: item.key, ingredients: item.base, budget: item.budget, times: item.times,
    alcohol: Boolean(item.recipe?.alcohol), fixedMacros: item.fixedMacros,
  })));
  return new Map(prepared.map((item, i) => [item.key,
    item.recipe ? serializeScaled(item.recipe, solved[i], item.base, item) : null]));
}

/**
 * The day's joint solve, DB-free so the service and the audit measurement
 * run the identical math. Logged/unassigned food is fixed, and so is any
 * FROZEN recipe selection (marked eaten, or portions set by hand); what remains is
 * split by weight over recipe + empty slots (empty slots keep their
 * reserve outside the pool), and EVERY flexible selected recipe is solved
 * against the selected pool at once — no eating-order walk, no last snack
 * absorbing the whole residual, no dependence on which meal was picked
 * first. recipeBySlot: Map slotId -> published recipe, or null to keep a
 * snapshot as a constant.
 */
/** Frozen = eaten or hand-portioned (Jake, 2026-12-17): what she actually
 * ate — or set herself — never re-scales. Planned meals re-solve around it. */
const isFrozenSelection = (slot) =>
  slot.selection?.state === 'eaten' || slot.selection?.portionsManual === true;

function jointScaleDay({ targets, day, recipeBySlot, foodMap }) {
  const frozen = day.slots.filter((x) => x.status === 'recipe' && isFrozenSelection(x));
  const flexible = day.slots.filter((x) =>
    x.status === 'empty' || (x.status === 'recipe' && !isFrozenSelection(x)));
  // Frozen recipe selections count as fixed actuals, exactly like logged
  // food: their macros leave the pool before anything flexible is solved.
  const fixed = engine.addMacros(
    engine.addMacros(
      engine.sumMacros(day.slots.filter((x) => x.status === 'logged').map((x) => x.selection.macros)),
      engine.sumMacros(frozen.map((x) => x.selection.macros))),
    day.unassigned);
  const budgets = engine.distributeBudgets(engine.subMacros(targets, fixed), flexible);
  const open = flexible.filter((x) => x.status === 'empty').length;
  const items = day.slots.filter((x) => x.status === 'recipe' && !isFrozenSelection(x)).map((slot) => ({
    key: slot.id,
    recipe: recipeBySlot.get(slot.id) || null,
    fixedMacros: recipeBySlot.get(slot.id) ? undefined : slot.selection.macros,
    budget: budgets.get(slot.id),
    budgetKind: 'slot',
    isLastSlot: open === 0,
  }));
  return { scaled: jointScaledRecipes(items, foodMap), budgets };
}

/** A day-plan snapshot: everything the client needs to cook it, as solved. */
function snapshotSelection(slotId, recipe, scaled, source) {
  return {
    slotId, recipeId: recipe._id, name: scaled.name, photoUrl: scaled.photoUrl,
    macros: scaled.macros, ingredients: scaled.ingredients, instructions: scaled.instructions,
    description: scaled.description, prepTimeMinutes: scaled.prepTimeMinutes,
    cookTimeMinutes: scaled.cookTimeMinutes, alcohol: scaled.alcohol, scaling: scaled.scaling,
    servingDefinition: scaled.servingDefinition,
    unquantifiedIngredients: scaled.unquantifiedIngredients,
    budget: scaled.budget, fit: scaled.fit, caution: scaled.caution || null,
    source: source === 'plan' ? 'plan' : 'manual',
    // A fresh pick is planned and auto-portioned until the client says
    // otherwise (hand-set portions or Mark as eaten freeze it).
    state: 'planned', portionsManual: false, eatenAt: null,
  };
}

function validateRecipeBody(body = {}, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    if (!String(body.name || '').trim()) throw httpError(400, 'name is required');
    out.name = String(body.name).trim();
  }
  if (!partial || body.category !== undefined) {
    if (!SLOT_TYPES.includes(body.category)) throw httpError(400, 'category must be breakfast, lunch, dinner or snack');
    out.category = body.category;
  }
  if (body.description !== undefined) out.description = String(body.description || '');
  for (const key of ['prepTimeMinutes', 'cookTimeMinutes']) {
    if (body[key] !== undefined) {
      const n = Number(body[key]);
      if (!Number.isFinite(n) || n < 0) throw httpError(400, `${key} must be a non-negative number`);
      out[key] = n;
    }
  }
  if (body.instructions !== undefined) {
    if (!Array.isArray(body.instructions)) throw httpError(400, 'instructions must be an array');
    out.instructions = body.instructions.map((s) => String(s)).filter((s) => s.trim());
  }
  if (!partial || body.ingredients !== undefined) {
    if (!Array.isArray(body.ingredients) || !body.ingredients.length) {
      throw httpError(400, 'At least one ingredient is required');
    }
    out.ingredients = body.ingredients.map((ing) => {
      if (!ing?.foodId) throw httpError(400, 'Each ingredient needs a foodId');
      if (!['protein', 'carb', 'fat', 'fixed'].includes(ing.tag || 'fixed')) {
        throw httpError(400, 'Ingredient tag must be protein, carb, fat or fixed');
      }
      return { foodId: String(ing.foodId), amount: Number(ing.amount), tag: ing.tag || 'fixed' };
    });
  }
  if (body.eligibleCategories !== undefined) {
    if (!Array.isArray(body.eligibleCategories) || !body.eligibleCategories.length
      || body.eligibleCategories.some((c) => !SLOT_TYPES.includes(c))) {
      throw httpError(400, 'eligibleCategories must be a non-empty list of breakfast, lunch, dinner, snack');
    }
    out.eligibleCategories = [...new Set(body.eligibleCategories)];
  }
  if (body.tags !== undefined) out.tags = Array.isArray(body.tags) ? body.tags.map(String) : [];
  if (body.servingsMade !== undefined) {
    const n = body.servingsMade === null ? null : Number(body.servingsMade);
    if (n !== null && (!Number.isFinite(n) || n <= 0)) throw httpError(400, 'servingsMade must be a positive number');
    out.servingsMade = n;
  }
  if (body.servingDefinition !== undefined) {
    out.servingDefinition = body.servingDefinition === null ? null : String(body.servingDefinition);
  }
  if (body.alcohol !== undefined) out.alcohol = Boolean(body.alcohol);
  if (body.status !== undefined) {
    if (!['draft', 'published'].includes(body.status)) throw httpError(400, 'status must be draft or published');
    out.status = body.status;
  }
  return out;
}

async function assertFoodsExist(ingredients) {
  if (!ingredients) return;
  baseIngredients(ingredients, await foodsById(ingredients.map((i) => i.foodId)));
}

/** Ingredient labels still missing nutrition, named field by field. A
 * saved snapshot is complete by construction (the logger validated it),
 * so only bare food-record ingredients can block a publish. */
async function incompleteIngredients(ingredients = []) {
  const bare = ingredients.filter((i) => !i.snapshot?.name);
  if (!bare.length) return [];
  const foods = await GetSparkdFood.find({
    gsId: { $in: bare.map((i) => i.foodId) }, nutritionIncomplete: true,
  }).lean();
  return foods.map((f) => ({ foodId: f.gsId, name: f.name, missing: f.missingNutritionFields || [] }));
}
const incompleteText = (list) => list
  .map((f) => `"${f.name}" is missing ${(f.missing || []).join(', ') || 'nutrition'}`).join('; ');

/** A dish held back only by an incomplete label goes on the menu, at the
 * top, the moment the label completes. Explicit drafts never carry
 * publishWhenComplete, so they are untouched. Returns what published. */
async function publishPendingRecipes(filter = {}) {
  const pending = await CoachRecipe.find({ status: 'draft', publishWhenComplete: true, ...filter }).lean();
  const published = [];
  for (const recipe of pending) {
    try {
      await assertFoodsExist(recipe.ingredients);
      if (!recipe.ingredients?.length || (await incompleteIngredients(recipe.ingredients)).length) continue;
    } catch (_) { continue; }
    const after = await CoachRecipe.findOneAndUpdate(
      { _id: recipe._id, status: 'draft', publishWhenComplete: true },
      { $set: { status: 'published', publishWhenComplete: false, menuTopAt: nextMenuTopAt(), sortOrder: null } },
      { new: true }
    ).lean();
    if (after) published.push({ id: String(after._id), name: after.name, category: after.category });
  }
  return published;
}

function recipeByIdQuery(id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Recipe not found');
  return { _id: id };
}

// ── Client menu / selections ─────────────────────────────────────────────────

async function resolveBudget(userId, tenantId, { date, slotId, slotTypes }) {
  const { selections, loggedMeals, setup } =
    await loadDay(userId, tenantId, date, await getSetup(userId, tenantId));
  if (!setup.configured) throw httpError(400, 'Sazon setup required: enter daily targets and meal counts first');
  if (slotId) {
    const { slot, budget, day } = budgetForSlot(setup, selections, loggedMeals, slotId);
    return { setup, slotId, slotType: slot.type, budget, budgetKind: 'slot',
      isLastSlot: day.slots.filter((x) => x.status === 'empty').length <= 1 };
  }
  const day = dayObject(date, setup, selections, loggedMeals);
  const empty = day.slots.find((x) => x.status === 'empty' && slotTypes.includes(x.type));
  if (empty) {
    return { setup, slotId: empty.id, slotType: empty.type, budget: empty.budget, budgetKind: 'slot',
      isLastSlot: day.slots.filter((x) => x.status === 'empty').length <= 1 };
  }
  return {
    setup,
    slotId: null,
    slotType: slotTypes[0],
    budget: engine.representativeBudget(setup.targets, setup.mealCounts, slotTypes[0]),
    budgetKind: 'typical',
    isLastSlot: false,
  };
}

async function getMenu(userId, tenantId, { tab, date: dateInput, slotId }) {
  if (!TABS[tab]) throw httpError(400, 'tab must be breakfasts, lunch_dinners or snacks');
  const date = validDate(dateInput);
  const resolved = await resolveBudget(userId, tenantId, { date, slotId, slotTypes: TABS[tab].slotTypes });
  const recipes = await CoachRecipe.find({ status: 'published',
    $and: [inCategories(TABS[tab].categories), await clientVisibleRecipes()] })
    .sort({ name: 1 })
    .lean();
  // New dishes first (newest first), then Diana's seeded / reordered
  // menu. The best-fit badge is still computed from fit alone.
  recipes.sort(menuOrder);
  // A resolved slot — chosen explicitly OR the day's next open one — only
  // offers recipes that can fill it (a lunch-only dish is not dinner, even
  // when dinner is simply the slot that happened to be open). Browsing
  // with no open slot (a typical budget) shows the whole tab.
  const offered = resolved.slotId
    ? recipes.filter((r) => eligibleOf(r).includes(resolved.slotType)) : recipes;
  const foodMap = await foodsById(offered.flatMap((r) => (r.ingredients || []).map((i) => i.foodId)));
  const scaled = []; const unavailable = [];
  for (const recipe of offered) {
    try { scaled.push(await scaledRecipe(recipe, resolved.budget, foodMap, resolved)); }
    catch (err) {
      // One broken recipe (deleted food) must not 400 the whole menu.
      unavailable.push({ id: String(recipe._id), name: recipe.name,
        message: 'This recipe is temporarily unavailable.', error: err.message });
    }
  }
  // Exactly one badge, and only when the closest recipe is actually a
  // decent fit — the least-poor of a poor list is not a "best fit".
  const best = scaled.reduce((m, r) => (!m || r.fit.score > m.fit.score ? r : m), null);
  scaled.forEach((r) => { r.isBestFit = r === best && r.fit.label !== 'poor'; });
  return { tab, slotId: resolved.slotId, slotType: resolved.slotType, budget: resolved.budget,
    budgetKind: resolved.budgetKind, isLastSlot: resolved.isLastSlot, recipes: scaled, unavailable };
}

async function getClientRecipe(userId, tenantId, id, { date: dateInput, slotId }) {
  const recipe = await CoachRecipe.findOne({ ...recipeByIdQuery(id), status: 'published',
    $and: [await clientVisibleRecipes()] }).lean();
  if (!recipe) throw httpError(404, 'Recipe not found');
  const date = validDate(dateInput);
  const resolved = await resolveBudget(userId, tenantId, { date, slotId, slotTypes: eligibleOf(recipe) });
  // A broken recipe (deleted food) says so, like the menu list does,
  // instead of a bare 400 with no recipe on it.
  try {
    return { ...(await scaledRecipe(recipe, resolved.budget, null, resolved)),
      slotId: resolved.slotId, unavailable: false };
  } catch (err) {
    return { id: String(recipe._id), name: recipe.name, photoUrl: photoUrlFor(recipe),
      unavailable: true, message: 'This recipe is temporarily unavailable.', error: err.message,
      budget: resolved.budget, budgetKind: resolved.budgetKind, slotId: resolved.slotId };
  }
}

async function selectRecipe(userId, tenantId, slotId, { date: dateInput, recipeId, source } = {}) {
  const date = validDate(dateInput);
  const recipe = await CoachRecipe.findOne({ ...recipeByIdQuery(recipeId), status: 'published',
    $and: [await clientVisibleRecipes()] }).lean();
  if (!recipe) throw httpError(404, 'Recipe not found');
  const { selections, loggedMeals, setup, currentSetup } =
    await loadDay(userId, tenantId, date, await getSetup(userId, tenantId));
  if (!setup.configured) throw httpError(400, 'Sazon setup required: enter daily targets and meal counts first');
  const { slot, budget } = budgetForSlot(setup, selections, loggedMeals, slotId);
  if (!eligibleOf(recipe).includes(slot.type)) {
    throw httpError(400, `${recipe.name} cannot fill a ${slot.type} slot`);
  }
  const scaled = await scaledRecipe(recipe, budget);

  const plan = (await SazonDayPlan.findOne({ userId, tenantId, date }))
    || new SazonDayPlan({ userId, tenantId, date, selections: [], setupSnapshot: snapshotOf(setup) });
  // Eaten is locked: a recipe she already ate cannot be swapped out from
  // under the day. Removing it (clearSlot) stays possible — that is her
  // correcting the record, not the app rewriting what she ate.
  if (plan.selections.find((x) => x.slotId === slotId)?.state === 'eaten') {
    throw httpError(400, 'That meal is marked as eaten, so it cannot be swapped. Remove it first if it needs correcting.');
  }
  if (!plan.setupSnapshot) plan.setupSnapshot = snapshotOf(setup);
  else if (date >= utcToday() && currentSetup.configured) plan.setupSnapshot = snapshotOf(currentSetup);
  plan.selections = [
    ...plan.selections.filter((x) => x.slotId !== slotId),
    snapshotSelection(slotId, recipe, scaled, source),
  ];
  await plan.save();
  // A recipe chosen for a slot replaces its off-menu assignment (the Meal
  // records themselves are kept, just unassigned — see clearSlot).
  await Meal.updateMany(
    { userId, tenantId, _id: { $in: loggedMeals.filter((m) => m.slotId === slotId).map((m) => m.mealId) } },
    { $set: { sazonSlotId: 'unassigned' } }
  );
  await reflowDay(userId, tenantId, date, slotId);
  return getToday(userId, tenantId, date);
}

/**
 * Clear a slot: the recipe snapshot is removed and any logged meals are
 * UNASSIGNED, never deleted — the food logger's records stay intact and the
 * food keeps deducting as unassigned until the client deletes it in the
 * logger itself.
 */
async function clearSlot(userId, tenantId, slotId, dateInput) {
  const date = validDate(dateInput);
  const { setup, currentSetup, loggedMeals } = await loadDay(userId, tenantId, date, await getSetup(userId, tenantId));
  if (!setup.configured) throw httpError(400, 'Sazon setup required: enter daily targets and meal counts first');
  if (!engine.buildSlots(setup.mealCounts).some((s) => s.id === slotId)) {
    throw httpError(400, `Unknown slot ${slotId} for the configured meals`);
  }
  await SazonDayPlan.updateOne(
    { userId, tenantId, date },
    { $pull: { selections: { slotId } },
      ...(date >= utcToday() && currentSetup.configured
        ? { $set: { setupSnapshot: snapshotOf(currentSetup) } } : {}) }
  );
  await Meal.updateMany(
    { userId, tenantId, _id: { $in: loggedMeals.filter((m) => m.slotId === slotId).map((m) => m.mealId) } },
    { $set: { sazonSlotId: 'unassigned' } }
  );
  await reflowDay(userId, tenantId, date, slotId);
  return getToday(userId, tenantId, date);
}

// ── Planned vs eaten: hand-set portions, base amounts, mark as eaten ───────
//
// Jake, 2026-12-17: what she already ate must never be auto-scaled, only
// what is still planned re-solves around it, and everything must be
// editable. These writes are the client-facing half of that: hand-set
// portions and "Use base amounts" freeze a meal at the amounts she chose;
// "Mark as eaten" freezes it at the amounts showing; "Reset to auto
// portion" hands a still-planned meal back to the solver.

/** The plan doc + the selection entry for one slot, or a plain-words 400. */
async function slotSelectionDoc(userId, tenantId, date, slotId) {
  const plan = await SazonDayPlan.findOne({ userId, tenantId, date });
  const entry = plan?.selections.find((x) => x.slotId === slotId);
  if (!plan || !entry) throw httpError(400, 'No meal is chosen for that slot yet');
  return { plan, entry };
}

/** The snapshot-refresh rule selectRecipe uses: a write to today/future
 * keeps the plan's setup snapshot at the current setup; a past day's write
 * leaves its snapshot alone (the day still computes from it). */
function touchPlanSnapshot(plan, date, setup, currentSetup) {
  if (!plan.setupSnapshot) plan.setupSnapshot = snapshotOf(setup);
  else if (date >= utcToday() && currentSetup.configured) plan.setupSnapshot = snapshotOf(currentSetup);
}

async function requireDaySetup(userId, tenantId, date) {
  const loaded = await loadDay(userId, tenantId, date, await getSetup(userId, tenantId));
  if (!loaded.setup.configured) {
    throw httpError(400, 'Sazon setup required: enter daily targets and meal counts first');
  }
  return loaded;
}

/**
 * Shared write behind setSlotPortions / useBasePortions: reprice the
 * snapshot from hand-set amounts, mark the portions manual (frozen), save,
 * then reflow so the still-planned meals re-solve around this one.
 * amounts is parallel to the snapshot's ingredients (null = keep).
 */
async function applyHandPortions(userId, tenantId, slotId, date, amounts, { exact = false } = {}) {
  const { setup, currentSetup } = await requireDaySetup(userId, tenantId, date);
  const { plan, entry } = await slotSelectionDoc(userId, tenantId, date, slotId);
  let ingredients;
  try {
    ingredients = engine.repriceIngredients(
      (entry.ingredients || []).map((i) => ({ ...i })), amounts, { exact });
  } catch (err) { throw httpError(400, err.message); }
  entry.ingredients = ingredients;
  entry.macros = engine.roundMacros(engine.sumMacros(ingredients.map((i) => i.macros)));
  if (entry.budget) entry.fit = engine.fitFor(entry.macros, entry.budget);
  entry.portionsManual = true;
  touchPlanSnapshot(plan, date, setup, currentSetup);
  plan.markModified('selections'); // fit/ingredients are Mixed: say so
  await plan.save();
  await reflowDay(userId, tenantId, date, slotId);
  return getToday(userId, tenantId, date);
}

/**
 * Hand-set portions for one chosen meal. Body portions:
 * [{foodId, amount, index?}] — an entry matches a snapshot ingredient by
 * index+foodId when an index is given, else by foodId; only the listed
 * ingredients change. Macros reprice in code from the snapshot's own
 * per-amount nutrition — never estimated.
 */
async function setSlotPortions(userId, tenantId, slotId, { date: dateInput, portions } = {}) {
  const date = validDate(dateInput);
  if (!Array.isArray(portions) || !portions.length) {
    throw httpError(400, 'portions must be a non-empty list of {foodId, amount}');
  }
  await requireDaySetup(userId, tenantId, date);
  const { entry } = await slotSelectionDoc(userId, tenantId, date, slotId);
  const ingredients = entry.ingredients || [];
  const amounts = ingredients.map(() => null);
  const used = new Set();
  for (const p of portions) {
    if (!p?.foodId || !Number.isFinite(Number(p.amount)) || Number(p.amount) <= 0) {
      throw httpError(400, 'Each portion needs a foodId and a positive amount');
    }
    let idx = -1;
    if (Number.isInteger(p.index) && ingredients[p.index]?.foodId === p.foodId && !used.has(p.index)) {
      idx = p.index;
    } else {
      idx = ingredients.findIndex((ing, i) => ing.foodId === p.foodId && !used.has(i));
    }
    if (idx < 0) throw httpError(400, `"${p.foodId}" is not an ingredient of this meal`);
    used.add(idx);
    amounts[idx] = Number(p.amount);
  }
  return applyHandPortions(userId, tenantId, slotId, date, amounts);
}

/** One tap back to Diana's written amounts, exactly (Diana's case: the
 * app had scaled beef 80 g to 100 g; the base amounts were what she ate). */
async function useBasePortions(userId, tenantId, slotId, { date: dateInput } = {}) {
  const date = validDate(dateInput);
  await requireDaySetup(userId, tenantId, date);
  const { entry } = await slotSelectionDoc(userId, tenantId, date, slotId);
  const amounts = (entry.ingredients || []).map((ing) => Number(ing.baseAmount));
  return applyHandPortions(userId, tenantId, slotId, date, amounts, { exact: true });
}

/** Hand a still-planned meal back to the solver. An eaten meal's portions
 * stay as eaten — resetting them would rewrite what she already had. */
async function resetSlotPortions(userId, tenantId, slotId, { date: dateInput } = {}) {
  const date = validDate(dateInput);
  const { setup, currentSetup } = await requireDaySetup(userId, tenantId, date);
  const { plan, entry } = await slotSelectionDoc(userId, tenantId, date, slotId);
  if (entry.state === 'eaten') {
    throw httpError(400, 'That meal is marked as eaten, so its portions stay as eaten.');
  }
  entry.portionsManual = false;
  touchPlanSnapshot(plan, date, setup, currentSetup);
  plan.markModified('selections');
  await plan.save();
  await reflowDay(userId, tenantId, date, slotId);
  return getToday(userId, tenantId, date);
}

/** Freeze a planned meal at the amounts showing. Idempotent: marking an
 * already-eaten meal eaten again just returns the day. */
async function markSlotEaten(userId, tenantId, slotId, { date: dateInput } = {}) {
  const date = validDate(dateInput);
  const { setup, currentSetup } = await requireDaySetup(userId, tenantId, date);
  const { plan, entry } = await slotSelectionDoc(userId, tenantId, date, slotId);
  if (entry.state === 'eaten') return getToday(userId, tenantId, date);
  entry.state = 'eaten';
  entry.eatenAt = new Date();
  touchPlanSnapshot(plan, date, setup, currentSetup);
  plan.markModified('selections');
  await plan.save();
  // Freezing this meal changes the pool: the still-planned meals re-solve
  // around what she actually ate.
  await reflowDay(userId, tenantId, date, slotId);
  return getToday(userId, tenantId, date);
}

// ── Coach panel ──────────────────────────────────────────────────────────────

async function searchCoachFoods(q) {
  const query = { isActive: true };
  if (q && String(q).trim()) {
    const escaped = String(q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = [{ name: new RegExp(escaped, 'i') }, { aliases: new RegExp(escaped, 'i') }, { brand: new RegExp(escaped, 'i') }];
  }
  const foods = await GetSparkdFood.find(query).sort({ name: 1 }).limit(50).lean();
  const cats = await ingredientsSvc.catalogById(foods.map((f) => f.gsId));
  return foods.map((f) => ({
    foodId: f.gsId,
    name: f.name,
    brand: f.brand || '',
    calories: f.calories,
    protein: f.protein,
    carbs: f.carbs,
    fat: f.fat,
    servingSize: f.servingSize,
    servingUnit: f.servingUnit,
    servingNote: f.servingNote || '',
    catalog: ingredientsSvc.completenessOf(cats.get(f.gsId)),
  }));
}

/**
 * A recipe whose food was deleted, flagged instead of 400ing the whole
 * panel. Macros are zeroed only so list UIs render; `broken` + `error`
 * say plainly they are not real, and publish re-validates before it can
 * reach a client.
 */
function brokenCoachRecipe(r, err) {
  return {
    id: String(r._id), name: r.name, description: r.description || '',
    category: r.category, status: r.status, photoUrl: photoUrlFor(r),
    prepTimeMinutes: r.prepTimeMinutes || 0, cookTimeMinutes: r.cookTimeMinutes || 0,
    instructions: r.instructions || [],
    ingredients: (r.ingredients || []).map((i) => ({
      foodId: i.foodId, name: i.foodId, amount: i.amount, unit: '',
      tag: i.tag || 'fixed', macros: engine.zeroMacros(),
    })),
    macros: engine.zeroMacros(), broken: true, error: err.message,
    eligibleCategories: eligibleOf(r), tags: r.tags || [], alcohol: Boolean(r.alcohol),
    servingsMade: r.servingsMade ?? null, servingDefinition: r.servingDefinition || null,
    statedMacros: r.statedMacros || null, variancePercent: r.variancePercent ?? null,
    source: r.source || null, sourceIngredients: r.sourceIngredients || [],
    unquantifiedIngredients: r.unquantifiedIngredients || [], reviewFlags: r.reviewFlags || [],
    externalId: r.externalId || null, menuTopAt: r.menuTopAt || null,
    menuTab: MENU_TABS_BY_CATEGORY[r.category] || null,
    coachPersonal: Boolean(r.coachPersonal), publishWhenComplete: Boolean(r.publishWhenComplete),
    createdAt: r.createdAt, updatedAt: r.updatedAt,
  };
}

async function listCoachRecipes() {
  const recipes = (await CoachRecipe.find({}).lean())
    .sort((a, b) => a.category.localeCompare(b.category) || menuOrder(a, b));
  const out = [];
  for (const r of recipes) {
    try { out.push(await serializeCoachRecipe(r)); }
    catch (err) { out.push(brokenCoachRecipe(r, err)); }
  }
  return out;
}

async function getCoachRecipe(id) {
  const recipe = await CoachRecipe.findOne(recipeByIdQuery(id)).lean();
  if (!recipe) throw httpError(404, 'Recipe not found');
  return recipe;
}

/**
 * Create a coach recipe (Jake, 2026-12-13): a complete dish goes straight
 * onto everyone's menu, at the top of its category — panel, MCP and
 * profile paths all land here or in the same model. The only drafts are
 * an EXPLICIT status:'draft' (the panel's "Save as draft instead", MCP
 * create_recipe_draft / duplicate / publish=false) and a dish whose
 * ingredient label is still incomplete, which names the missing fields
 * and publishes itself when the label completes. No accidental silo.
 */
async function createCoachRecipe(coachId, body) {
  const data = validateRecipeBody(body);
  const explicitDraft = data.status === 'draft';
  if (data.eligibleCategories && !data.eligibleCategories.includes(data.category)) {
    data.eligibleCategories = [data.category, ...data.eligibleCategories];
  }
  await assertFoodsExist(data.ingredients);
  const incomplete = explicitDraft ? [] : await incompleteIngredients(data.ingredients);
  data.status = explicitDraft || incomplete.length ? 'draft' : 'published';
  data.publishWhenComplete = Boolean(incomplete.length);
  data.menuTopAt = data.status === 'published' ? nextMenuTopAt() : null;
  data.sortOrder = null;
  // Intentional panel/MCP menu work belongs to the menu owner, whoever
  // is administering; personal food never comes through here.
  const recipe = await CoachRecipe.create({ ...data, coachId: await menuOwnerIdOr(coachId) });
  return {
    ...(await serializeCoachRecipe(recipe.toObject())),
    ...(incomplete.length ? {
      incompleteFoods: incomplete,
      publishBlockedReason: `Saved as a draft for now: ${incompleteText(incomplete)}. It goes on the menu automatically when the label is complete.`,
    } : {}),
  };
}

const PROVENANCE = ['originalText', 'writtenQuantity', 'writtenUnit', 'normalizedAmount',
  'normalizedUnit', 'wholeRecipeAmount', 'prepNote', 'optional', 'substitution',
  'conversion', 'scaleBounds', 'purchaseFoodId'];

async function updateCoachRecipe(id, body) {
  const existing = await getCoachRecipe(id);
  const data = validateRecipeBody(body, { partial: true });
  delete data.status; // status moves only through publish/unpublish/auto-complete
  const category = data.category || existing.category;
  if (data.eligibleCategories) {
    if (!data.eligibleCategories.includes(category)) {
      data.eligibleCategories = [category, ...data.eligibleCategories];
    }
  } else if (data.category && data.category !== existing.category) {
    // A category move without explicit eligibility: lunch<->dinner keeps a
    // dual dish dual; any other move resets to the new category alone, so
    // a breakfast never stays eligible for dinner by stale data.
    const was = eligibleOf(existing);
    data.eligibleCategories = was.includes('lunch') && was.includes('dinner')
      && ['lunch', 'dinner'].includes(category) ? was : [category];
  }
  if (data.ingredients) {
    // Menu-import provenance survives a panel edit of the same food: the
    // line as Diana wrote it and its scale bounds always; the written/
    // normalized amounts only when the amount itself did not change
    // (they would be stale numbers otherwise).
    const prior = [...(existing.ingredients || [])];
    data.ingredients = data.ingredients.map((ing) => {
      const i = prior.findIndex((p) => p.foodId === ing.foodId);
      if (i < 0) return ing;
      const [old] = prior.splice(i, 1);
      // A logger snapshot always survives: it may be the ingredient's
      // only nutrition source, and the panel only sends foodId/amount/tag.
      const keep = ing.amount === old.amount ? [...PROVENANCE, 'snapshot']
        : ['originalText', 'prepNote', 'optional', 'substitution', 'scaleBounds', 'purchaseFoodId', 'snapshot'];
      return { ...Object.fromEntries(keep.filter((k) => old[k] !== undefined).map((k) => [k, old[k]])), ...ing };
    });
  }
  await assertFoodsExist(data.ingredients);
  if (existing.status === 'published' && data.ingredients) {
    const incomplete = await incompleteIngredients(data.ingredients);
    if (incomplete.length) {
      throw httpError(400, `This dish is on the menu, so that edit was not saved: ${incompleteText(incomplete)}. Complete the label first, or take the dish off the menu.`);
    }
  }
  if (existing.status === 'published' && data.category && data.category !== existing.category) {
    // New to that category, so it leads it; the old tab's position is gone.
    data.menuTopAt = nextMenuTopAt(); data.sortOrder = null;
  }
  const recipe = await CoachRecipe.findOneAndUpdate(recipeByIdQuery(id), { $set: data }, { new: true, runValidators: true }).lean();
  if (!recipe) throw httpError(404, 'Recipe not found');
  // An edit that completes a held-back dish (a real food swapped in) puts
  // it on the menu at the top, exactly as a completed label does.
  if (recipe.status === 'draft' && recipe.publishWhenComplete) {
    await publishPendingRecipes({ _id: recipe._id });
    return serializeCoachRecipe(await getCoachRecipe(id));
  }
  return serializeCoachRecipe(recipe);
}

/** Panel publish/unpublish. Publishing validates every food BEFORE the
 * status changes, so a broken recipe can never reach the client menu. */
async function setCoachRecipePublished(id, published) {
  const existing = await getCoachRecipe(id);
  if (published) {
    if (existing.coachPersonal && !(await isMenuOwner(existing.coachId))) {
      throw httpError(400, 'That is a personal recipe, not the menu coach\'s, so it cannot go on everyone\'s menu.');
    }
    if (!existing.ingredients?.length) throw httpError(400, 'At least one ingredient is required');
    await assertFoodsExist(existing.ingredients);
    // A draft food with an incomplete label (MCP allowIncomplete) has
    // placeholder zeros; no publish path may put those in front of clients.
    const incomplete = await incompleteIngredients(existing.ingredients);
    if (incomplete.length) {
      throw httpError(400, `Cannot publish yet: ${incompleteText(incomplete)}. Complete the label first.`);
    }
  }
  const recipe = await CoachRecipe.findOneAndUpdate(
    recipeByIdQuery(id),
    { $set: published
      // Joining the menu is new, so it leads its category; already on the
      // menu keeps the place it has. Coming off clears both, so a later
      // publish is new again rather than resuming a stale position.
      ? { status: 'published', publishWhenComplete: false,
          ...(existing.status === 'published' ? {} : { menuTopAt: nextMenuTopAt(), sortOrder: null }) }
      : { status: 'draft', publishWhenComplete: false, menuTopAt: null } },
    { new: true }
  ).lean();
  return serializeCoachRecipe(recipe);
}

async function previewRecipe({ recipeId, recipe, targets, mealCounts, slotType } = {}) {
  if (!SLOT_TYPES.includes(slotType)) throw httpError(400, 'slotType must be breakfast, lunch, dinner or snack');
  const budget = engine.representativeBudget(validateTargets(targets), validateMealCounts(mealCounts), slotType);
  const source = recipeId
    ? await getCoachRecipe(recipeId)
    : { ...validateRecipeBody(recipe || {}), _id: null };
  return { budget, budgetKind: 'typical', scaled: await scaledRecipe(source, budget, null, { budgetKind: 'typical' }) };
}

// ── Plan My Day (AI picks real recipes; engine portions them) ──────────────
const planCalls = new Map(); // per-user, per-instance abuse brake
function rateLimitPlan(userId) {
  const now = Date.now(); const key = String(userId);
  const hits = (planCalls.get(key) || []).filter((t) => now - t < 60000);
  if (hits.length >= 10) throw httpError(429, 'Give Diana a moment — try Plan My Day again in a minute.');
  hits.push(now); planCalls.set(key, hits);
}

async function planDay(userId, tenantId, { date: dateInput, nonce, previousPlan, shuffleHistory, apply, shuffle } = {}) {
  rateLimitPlan(userId);
  const date = validDate(dateInput);
  const loaded = await loadDay(userId, tenantId, date, await getSetup(userId, tenantId));
  const { loggedMeals, setup } = loaded;
  if (!setup.configured) throw httpError(400, 'Sazon setup required: enter daily targets and meal counts first');
  // Shuffle re-plans ONLY auto-applied meals: manual dishes are never
  // replaced and logged food never moves (manual portions still re-solve
  // jointly with the new day). Current auto dishes become the exclusions.
  // A FROZEN auto dish (marked eaten, or portions set by hand) is never
  // shuffled away either — frozen beats auto.
  const selections = { ...loaded.selections };
  const previousAuto = shuffle
    ? Object.entries(selections)
      .filter(([, v]) => v.source === 'plan' && v.state !== 'eaten' && !v.portionsManual)
      .map(([slotId, v]) => ({ slotId, recipeId: String(v.recipeId) }))
    : [];
  for (const { slotId } of previousAuto) delete selections[slotId];
  const day = dayObject(date, setup, selections, loggedMeals);
  const empty = day.slots.filter((x) => x.status === 'empty');
  if (!empty.length) throw httpError(400, 'Every meal is already chosen. Remove one first if you want a new plan.');
  // Backend defense (the frontend hides the button): with no calories left
  // there is no honest plan to portion — every pick would be squeezed
  // against a zero budget and applied on top of a finished day.
  if ((day.remaining?.calories ?? 0) <= 0) {
    const over = Math.round(-day.remaining.calories);
    throw httpError(400, over > 0
      ? `You're already ${over} kcal over today's target, so there's nothing left to plan. Add a meal manually if you still want one, or remove something first.`
      : "You've already reached today's calorie target, so there's nothing left to plan. Add a meal manually if you still want one, or remove something first.");
  }
  const g = guidanceSvc.analyzeDay(day);
  // Recently used (last 7 days of plans) — deprioritized, never a hard ban
  // if the menu is small.
  const since = new Date(`${date}T00:00:00Z`); since.setUTCDate(since.getUTCDate() - 7);
  const recentPlans = await SazonDayPlan.find({
    userId, tenantId, date: { $gte: since.toISOString().slice(0, 10), $lt: date },
  }).lean();
  const recentIds = new Set(recentPlans.flatMap((x) => (x.selections || []).map((y) => String(y.recipeId))));
  const recentNames = [...new Set(recentPlans.flatMap((x) => (x.selections || []).map((y) => y.name)))].slice(0, 20);

  const types = [...new Set(empty.map((x) => x.type))];
  const recipes = await CoachRecipe.find({ status: 'published', alcohol: { $ne: true },
    $and: [inCategories(types), await clientVisibleRecipes()] }).lean();
  // Kept meals re-solve jointly with the new picks (a manual drink included),
  // so their recipes are loaded too — preview then equals applying.
  const keptIds = day.slots.filter((x) => x.status === 'recipe')
    .map((x) => x.selection.recipeId).filter((id) => mongoose.isValidObjectId(id));
  const keptRecipes = keptIds.length
    ? await CoachRecipe.find({ _id: { $in: keptIds }, status: 'published' }).lean() : [];
  const foodMap = await foodsById([...recipes, ...keptRecipes]
    .flatMap((r) => (r.ingredients || []).map((i) => i.foodId)));
  const recipeById = new Map([...recipes, ...keptRecipes].map((r) => [String(r._id), r]));
  const unavailable = [];
  const chosenToday = new Set(day.slots.map((x) => x.selection?.recipeId).filter(Boolean).map(String));
  const slots = [];
  for (const slot of empty) {
    const scaled = [];
    for (const recipe of recipes.filter((r) => eligibleOf(r).includes(slot.type) && !chosenToday.has(String(r._id)))) {
      try { scaled.push(await scaledRecipe(recipe, slot.budget, foodMap)); } catch (err) {
        if (!unavailable.some((x) => x.id === String(recipe._id))) {
          unavailable.push({ id: String(recipe._id), name: recipe.name,
            message: 'This recipe is temporarily unavailable.', error: err.message });
        }
      }
    }
    const ranked = guidanceSvc.rankCandidates(scaled, g)
      .sort((a, b) => (recentIds.has(a.id) ? 1 : 0) - (recentIds.has(b.id) ? 1 : 0));
    slots.push({ ...slot, candidates: ranked.slice(0, 8) });
  }
  if (slots.some((x) => !x.candidates.length)) throw httpError(400, 'Diana has no published recipe for one of your meals yet.');

  // Shuffle memory: the plan on screen plus the ones before it. Empty
  // on a first plan; aiPlan turns it into hard exclusions on every path.
  const shufflePlans = aiPlan.parseShufflePlans(shuffle
    ? { previousPlan: previousAuto, shuffleHistory: loaded.plan?.shuffleHistory || [] }
    : { previousPlan, shuffleHistory });
  let source = 'ai'; let note = null; let picks;
  try {
    picks = await aiPlan.chooseWithAI({ date, nonce: String(nonce || ''), targets: setup.targets, guidance: g, slots, recentNames, shufflePlans });
  } catch (err) {
    source = 'fallback';
    note = 'Diana\u2019s AI planner is unavailable right now, so this day was built from your best-fitting menu picks instead.';
    console.warn('[planDay] AI unavailable, deterministic fallback:', err.message);
    picks = [];
  }
  const chosen = aiPlan.validatePicks(picks, slots, `${userId}:${date}:${nonce || ''}`, shufflePlans);
  note = [note, aiPlan.repeatNote(slots, chosen, shufflePlans)].filter(Boolean).join(' ') || null;

  // Preview exactly like applying: the new picks and every kept recipe
  // solved JOINTLY against the day (reflowDay's identical math), so the
  // items shown are the portions that land, never a sequential estimate.
  const simSelections = { ...selections };
  for (const slot of slots) {
    const pick = chosen.get(slot.id);
    simSelections[slot.id] = { recipeId: pick.id, name: pick.name, macros: engine.zeroMacros() };
  }
  const simDay = engine.computeDay({ targets: setup.targets, mealCounts: setup.mealCounts,
    selections: simSelections, loggedMeals });
  const recipeBySlot = new Map(simDay.slots.filter((x) => x.status === 'recipe').map((slot) => {
    const recipe = recipeById.get(String(slot.selection.recipeId)) || null;
    try { if (recipe) baseIngredients(recipe.ingredients, foodMap); } catch (_) { return [slot.id, null]; }
    return [slot.id, recipe];
  }));
  const { scaled: joint } = jointScaleDay({ targets: setup.targets, day: simDay, recipeBySlot, foodMap });
  for (const slot of simDay.slots.filter((x) => x.status === 'recipe')) {
    const out = joint.get(slot.id);
    if (out) simSelections[slot.id] = { ...selections[slot.id], recipeId: out.id, name: out.name,
      photoUrl: out.photoUrl, macros: out.macros, ingredients: out.ingredients, instructions: out.instructions };
    else if (selections[slot.id]) simSelections[slot.id] = selections[slot.id];
  }
  const itemOf = (slot, out) => ({ slotId: slot.id, slotLabel: slot.label, slotType: slot.type,
    recipeId: out.id || out.recipeId, name: out.name, photoUrl: out.photoUrl, macros: out.macros,
    ingredients: out.ingredients || [], instructions: out.instructions || [],
    budget: out.budget, budgetKind: 'slot', fit: out.fit, scaling: out.scaling || null,
    caution: out.caution || null, why: chosen.get(slot.id)?.why });
  const items = slots.map((slot) => itemOf(slot, joint.get(slot.id)));
  const final = engine.computeDay({ targets: setup.targets, mealCounts: setup.mealCounts, selections: simSelections, loggedMeals });
  if (apply) {
    // Jake: Plan My Day auto-selects and applies — no preview step.
    if (previousAuto.length) {
      await SazonDayPlan.updateOne({ userId, tenantId, date },
        { $pull: { selections: { slotId: { $in: previousAuto.map((x) => x.slotId) } } } });
    }
    let dayAfter = null;
    for (const item of items) {
      dayAfter = await selectRecipe(userId, tenantId, item.slotId, { date, recipeId: item.recipeId, source: 'plan' });
    }
    await SazonDayPlan.updateOne({ userId, tenantId, date }, { $set: { shuffleHistory:
      [...(previousAuto.length ? [previousAuto] : []), ...(loaded.plan?.shuffleHistory || [])].slice(0, 5) } });
    dayAfter = dayAfter || await getToday(userId, tenantId, date);
    // Items rebuilt from the FINAL day: each select re-solved the whole
    // day, so the pre-apply portions are already history.
    const finalItems = slots.map((slot) => {
      const sel = dayAfter.slots.find((x) => x.id === slot.id)?.selection;
      return sel ? itemOf(slot, sel) : items.find((x) => x.slotId === slot.id);
    });
    return { date, source, note, items: finalItems, unavailable,
      plannedSlotIds: finalItems.map((i) => i.slotId), day: dayAfter };
  }
  return {
    date, source, note, items, unavailable,
    kept: final.slots.filter((x) => x.selection && !slots.some((y) => y.id === x.id)).map((x) => ({
      slotId: x.id, slotLabel: x.label, name: x.selection.name, macros: x.selection.macros })),
    totals: final.consumed, targets: setup.targets, remainingAfter: final.remaining,
  };
}

/** Apply a preview: EMPTY slots only — a client's picks are never overwritten. */
async function applyPlan(userId, tenantId, { date: dateInput, selections: picks } = {}) {
  const date = validDate(dateInput);
  if (!Array.isArray(picks) || !picks.length) throw httpError(400, 'selections are required');
  const day = await getToday(userId, tenantId, date);
  const emptyIds = new Set(day.slots.filter((x) => x.status === 'empty').map((x) => x.id));
  let result = day;
  for (const pick of picks) {
    if (!emptyIds.has(pick?.slotId)) continue; // filled since preview: keep theirs
    result = await selectRecipe(userId, tenantId, pick.slotId, { date, recipeId: pick.recipeId, source: 'plan' });
  }
  return result;
}


module.exports = {
  TABS,
  httpError,
  validDate,
  getConfig: () => ({ weights: { ...MEAL_WEIGHTS }, paywallEnabled: isPaywallEnabled() }),
  getSetup,
  saveSetup,
  getToday,
  getMenu,
  getClientRecipe,
  selectRecipe,
  planDay,
  applyPlan,
  clearSlot,
  setSlotPortions,
  useBasePortions,
  resetSlotPortions,
  markSlotEaten,
  reflowDay,
  searchCoachFoods,
  listCoachRecipes,
  getCoachRecipe,
  serializeCoachRecipe,
  createCoachRecipe,
  updateCoachRecipe,
  setCoachRecipePublished,
  slotExistsForDate,
  previewRecipe,
  recipeByIdQuery,
  // Shared with planner.js (same engine, same food records)
  requireSetup, foodsById, baseIngredients, scaledRecipe, photoUrlFor, eligibleOf, inCategories,
  menuOrder, nextMenuTopAt, incompleteIngredients, publishPendingRecipes, ingredientFood, MENU_TABS_BY_CATEGORY,
  // DB-free joint solves, shared with planner.js and the audit measurement
  jointScaledRecipes, jointScaleDay, unquantifiedFor, suggestionsForDay,
};
