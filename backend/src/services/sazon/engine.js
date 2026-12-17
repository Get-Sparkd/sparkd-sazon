/**
 * Spark'd Sazon macro engine — pure, no DB, no env.
 *
 * Rules it enforces:
 *  - Empty slots RESERVE a share of what remains (by meal weight). The next
 *    meal never gets all the remaining macros.
 *  - Anything eaten — a scaled coach recipe or off-menu logged food —
 *    deducts from the same daily ledger, the slots still empty re-split
 *    what is left, and every flexible selected recipe is re-solved
 *    JOINTLY against the day (sazonService.reflowDay), so no last snack
 *    ever absorbs the whole residual.
 *  - Recipe scaling: protein/carb/fat-tagged ingredients are solved
 *    together (cross-macro contributions included, e.g. chicken's fat
 *    counts against the fat budget) within sane bounds — one recipe, a
 *    whole day, or a grocery plan, through the same bounded least
 *    squares. A recipe that cannot hit a budget says so via fit — never
 *    faked. See the scaling section for counts, seasonings and drinks.
 *  - Rounding: calories whole, grams to 0.1. Empty-slot budgets are split
 *    with largest-remainder so they sum to remaining exactly (a macro
 *    already over target floors its budgets at 0 instead of going negative).
 *  - No activity calories exist in this product: nothing here ever
 *    adds burned calories back to a budget.
 */

const { MEAL_WEIGHTS, SLOT_TYPES, SCALE_MIN, SCALE_MAX } = require('./config');

const MACRO_KEYS = ['calories', 'protein', 'carbs', 'fat'];
const TAGS = ['protein', 'carb', 'fat'];
const LABELS = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack' };

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round1 = (v) => Math.round(num(v) * 10) / 10;
const zeroMacros = () => ({ calories: 0, protein: 0, carbs: 0, fat: 0 });
const roundMacros = (m = {}) => ({
  calories: Math.round(num(m.calories)),
  protein: round1(m.protein),
  carbs: round1(m.carbs),
  fat: round1(m.fat),
});
const addMacros = (a, b) => {
  const out = {};
  for (const k of MACRO_KEYS) out[k] = num(a?.[k]) + num(b?.[k]);
  return out;
};
const subMacros = (a, b) => {
  const out = {};
  for (const k of MACRO_KEYS) out[k] = num(a?.[k]) - num(b?.[k]);
  return out;
};
const scaleMacros = (m, f) => {
  const out = {};
  for (const k of MACRO_KEYS) out[k] = num(m?.[k]) * f;
  return out;
};
const sumMacros = (list) => list.reduce(addMacros, zeroMacros());

/** Slots for a configured day, in eating order. Index is 1-based. */
function buildSlots(mealCounts = {}, weights = MEAL_WEIGHTS) {
  const slots = [];
  for (const type of SLOT_TYPES) {
    const count = Math.max(0, Math.trunc(num(mealCounts[type])));
    for (let i = 1; i <= count; i += 1) {
      slots.push({
        id: `${type}-${i}`,
        type,
        index: i,
        label: count > 1 ? `${LABELS[type]} ${i}` : LABELS[type],
        weight: num(weights[type]),
      });
    }
  }
  return slots;
}

/**
 * Split `remaining` across `slots` by weight. Largest-remainder per macro
 * (calories in 1 kcal units, grams in 0.1 g units) so the parts sum to the
 * whole exactly. Returns a Map slotId -> Macros.
 */
function distributeBudgets(remaining, slots) {
  const budgets = new Map(slots.map((s) => [s.id, zeroMacros()]));
  const totalWeight = slots.reduce((sum, s) => sum + s.weight, 0);
  if (!slots.length || totalWeight <= 0) return budgets;

  for (const key of MACRO_KEYS) {
    const unit = key === 'calories' ? 1 : 0.1;
    const totalUnits = Math.max(0, Math.round(num(remaining[key]) / unit));
    const exact = slots.map((s) => (totalUnits * s.weight) / totalWeight);
    const units = exact.map(Math.floor);
    let leftover = totalUnits - units.reduce((a, b) => a + b, 0);
    const byRemainder = slots
      .map((_, i) => i)
      .sort((a, b) => (exact[b] - units[b]) - (exact[a] - units[a]) || a - b);
    for (const i of byRemainder) {
      if (leftover <= 0) break;
      units[i] += 1;
      leftover -= 1;
    }
    slots.forEach((s, i) => { budgets.get(s.id)[key] = round1(units[i] * unit); });
  }
  return budgets;
}

/** One slot's share of a fresh day — menu budget when no empty slot matches. */
function representativeBudget(targets, mealCounts, type, weights = MEAL_WEIGHTS) {
  const slots = buildSlots(mealCounts, weights);
  const match = slots.find((s) => s.type === type);
  if (match) return distributeBudgets(targets, slots).get(match.id);
  const synthetic = { id: `${type}-representative`, type, index: 1, label: LABELS[type], weight: num(weights[type]) };
  return distributeBudgets(targets, [...slots, synthetic]).get(synthetic.id);
}

/**
 * The day ledger.
 *
 * @param selections  Map/object slotId -> snapshotted recipe selection
 *                    ({kind:'recipe', recipeId, name, photoUrl, macros, ingredients, instructions})
 * @param loggedMeals [{slotId|null, mealId, name, macros}] real logger records
 *
 * Choices, deliberately: logged food beats a recipe selection in the same
 * slot (what was actually eaten wins); recipe selections for slots that no
 * longer exist after a count change are ignored (not deducted), while logged
 * meals for a vanished slot become unassigned — real food always deducts.
 */
function computeDay({ targets, mealCounts, selections = {}, loggedMeals = [], weights = MEAL_WEIGHTS }) {
  const slots = buildSlots(mealCounts, weights);
  const slotIds = new Set(slots.map((s) => s.id));
  const getSelection = (id) => (selections instanceof Map ? selections.get(id) : selections[id]);

  const loggedBySlot = new Map();
  const unassignedMeals = [];
  for (const meal of loggedMeals) {
    if (meal.slotId && slotIds.has(meal.slotId)) {
      if (!loggedBySlot.has(meal.slotId)) loggedBySlot.set(meal.slotId, []);
      loggedBySlot.get(meal.slotId).push(meal);
    } else {
      unassignedMeals.push(meal);
    }
  }

  const filled = new Map();
  for (const slot of slots) {
    const meals = loggedBySlot.get(slot.id);
    if (meals?.length) {
      filled.set(slot.id, {
        status: 'logged',
        selection: {
          kind: 'logged',
          // Logged food was eaten by definition — the day says so plainly.
          state: 'eaten',
          portionsManual: false,
          name: meals.length === 1 ? meals[0].name : `${meals[0].name} + ${meals.length - 1} more`,
          // Logged from her own recipe: its photo is the meal's photo.
          photoUrl: meals.find((m) => m.photoUrl)?.photoUrl || null,
          myRecipeId: meals.find((m) => m.myRecipeId)?.myRecipeId || null,
          myRecipeName: meals.find((m) => m.myRecipeName)?.myRecipeName || null,
          macros: roundMacros(sumMacros(meals.map((m) => m.macros))),
          mealIds: meals.map((m) => m.mealId),
          items: meals.map((m) => ({ mealId: m.mealId, name: m.name, macros: roundMacros(m.macros) })),
        },
      });
    } else if (getSelection(slot.id)) {
      const sel = getSelection(slot.id);
      filled.set(slot.id, {
        status: 'recipe',
        selection: {
          ...sel, kind: 'recipe', macros: roundMacros(sel.macros),
          state: sel.state === 'eaten' ? 'eaten' : 'planned',
          portionsManual: Boolean(sel.portionsManual),
        },
      });
    }
  }

  const unassigned = roundMacros(sumMacros(unassignedMeals.map((m) => m.macros)));
  const consumed = roundMacros(addMacros(
    sumMacros([...filled.values()].map((f) => f.selection.macros)),
    unassigned
  ));
  const cleanTargets = roundMacros(targets);
  const remaining = roundMacros(subMacros(cleanTargets, consumed));
  const budgets = distributeBudgets(remaining, slots.filter((s) => !filled.has(s.id)));

  return {
    targets: cleanTargets,
    consumed,
    remaining,
    unassigned,
    // Real food is never invisible: Today/My Day render these by name.
    unassignedMeals: unassignedMeals.map((m) => ({
      mealId: m.mealId, name: m.name, type: m.type || null, macros: roundMacros(m.macros),
      myRecipeId: m.myRecipeId || null, myRecipeName: m.myRecipeName || null, photoUrl: m.photoUrl || null,
    })),
    slots: slots.map((slot) => ({
      ...slot,
      status: filled.get(slot.id)?.status || 'empty',
      // Planned vs eaten, one field on every slot: 'eaten' for logged food
      // and for a recipe the client marked eaten, 'planned' for a picked
      // recipe not yet eaten, null while the slot is empty.
      state: filled.get(slot.id)?.selection?.state || null,
      budget: filled.has(slot.id) ? null : budgets.get(slot.id),
      selection: filled.get(slot.id)?.selection || null,
    })),
  };
}

// ── Recipe scaling ───────────────────────────────────────────────────────────
//
// One bounded-least-squares core serves a single recipe, a whole day and
// the grocery planner, so portion math can never drift between surfaces.
//
//  - Variables: one factor per present tag per recipe (ingredients sharing
//    a tag keep Diana's proportions), bounded SCALE_MIN..SCALE_MAX. The
//    solver is a PROPER bounded least squares: <=3 factors enumerate every
//    bound state (the old clamp-all-violators-at-once pass could pin a
//    factor at 3x that the true optimum leaves free — Loaded Chili Fries
//    at a lean budget), larger problems run a primal active-set method
//    that can release a bound again.
//  - Missing tags: every macro row stays, but a macro no tag can supply
//    (and calories, when any tag is missing) is ONE-SIDED — overshoot is
//    penalised, unreachable undershoot is never chased by blowing up the
//    tags that do exist. Fit reports the gap honestly.
//  - Joint solves (day / planner): a heavily weighted total row per macro
//    plus a soft row per recipe against its nominal share, so recipes
//    compensate each other (a fat-less lunch is covered by dinner, a fixed
//    drink's calories come out of the meals) while staying as close to
//    their own shares as the total allows. Fixed entries (drinks, vanished
//    snapshots) are constants against the same pool — never re-portioned,
//    never ignored.
//  - Practical quantities: count units land on whole/half increments
//    (eggs, tortillas, discos whole; slices, cans, wraps by half), then
//    the continuous ingredients are RE-SOLVED around the rounded counts.
//    Grams/ml round to 5 at >=100, 1 at >=10, 0.1 below (spices). Macros
//    are always recomputed from the final amounts the client will use.
//  - Fixed seasonings/liquids scale sublinearly with the portion (a 0.25x
//    portion does not keep 120 ml of water or 35 g of sweetener; a 3x
//    portion is not triple-salted). Fixed produce/toppings stay as
//    written, and an alcohol pour NEVER moves.

/** Gaussian elimination for the small dense normal equations. */
function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    if (Math.abs(M[pivot][col]) < 1e-12) continue;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const f = M[r][col] / M[col][col];
      for (let c = col; c <= n; c += 1) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 1 : row[n] / row[i]));
}

const RIDGE = 0.0005; // tie-break toward Diana's base amounts only

// Rows are {a: [coeff per variable], b, hinge} meaning a.x ~= b; a hinge
// row only penalises a.x > b (overshoot). Objective adds RIDGE*|x-1|^2.
const rowResidual = (row, x) => row.a.reduce((s, v, i) => s + v * x[i], -row.b);
function objectiveOf(rows, x) {
  let total = RIDGE * x.reduce((s, v) => s + (v - 1) ** 2, 0);
  for (const row of rows) {
    const r = rowResidual(row, x);
    total += (row.hinge ? Math.max(0, r) : r) ** 2;
  }
  return total;
}
function normalEquations(rows, n) {
  const H = Array.from({ length: n }, () => Array(n).fill(0));
  const c = Array(n).fill(0);
  for (const { a, b } of rows) {
    for (let i = 0; i < n; i += 1) {
      if (!a[i]) continue;
      c[i] += a[i] * b;
      for (let j = i; j < n; j += 1) H[i][j] += a[i] * a[j];
    }
  }
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < i; j += 1) H[i][j] = H[j][i];
    H[i][i] += RIDGE;
    c[i] += RIDGE; // ridge pulls toward 1, not 0
  }
  return { H, c };
}

/** <=3 factors: enumerate bound states x hinge subsets, keep the true best. */
function solveByEnumeration(rows, n, lo, hi) {
  const hinges = rows.filter((r) => r.hinge);
  const plain = rows.filter((r) => !r.hinge);
  let best = null;
  for (let mask = 0; mask < 2 ** hinges.length; mask += 1) {
    const active = [...plain, ...hinges.filter((_, i) => mask & (1 << i))];
    const { H, c } = normalEquations(active, n);
    for (let state = 0; state < 3 ** n; state += 1) {
      const bounds = Array.from({ length: n }, (_, i) => Math.floor(state / 3 ** i) % 3); // 0 low 1 free 2 high
      const x = bounds.map((s) => (s === 0 ? lo : hi));
      const free = bounds.map((s, i) => (s === 1 ? i : -1)).filter((i) => i >= 0);
      if (free.length) {
        const solved = solveLinear(
          free.map((i) => free.map((j) => H[i][j])),
          free.map((i) => c[i] - bounds.reduce((s, st, j) => (st === 1 ? s : s + H[i][j] * x[j]), 0))
        );
        free.forEach((i, k) => { x[i] = solved[k]; });
      }
      if (x.some((v) => v < lo - 1e-9 || v > hi + 1e-9)) continue;
      const clamped = x.map((v) => Math.min(hi, Math.max(lo, v)));
      const score = objectiveOf(rows, clamped);
      if (!best || score < best.score - 1e-12) best = { x: clamped, score };
    }
  }
  return best.x;
}

/** Primal active-set bounded QP for the joint solves (bounds can release). */
function solveActiveSet(rows, n, lo, hi) {
  const { H, c } = normalEquations(rows, n);
  const x = Array(n).fill(Math.min(hi, Math.max(lo, 1)));
  const fixed = new Map(); // index -> 'low' | 'high'
  for (let iter = 0; iter < 20 * n + 50; iter += 1) {
    const g = H.map((row, i) => row.reduce((s, v, j) => s + v * x[j], -c[i]));
    const free = x.map((_, i) => i).filter((i) => !fixed.has(i));
    const p = Array(n).fill(0);
    if (free.length) {
      const solved = solveLinear(free.map((i) => free.map((j) => H[i][j])), free.map((i) => -g[i]));
      free.forEach((i, k) => { p[i] = solved[k]; });
    }
    if (Math.max(...p.map(Math.abs), 0) < 1e-10) {
      // Stationary on the working set: release the bound whose multiplier
      // most wants back in, or we are at the optimum.
      let release = null;
      for (const [i, side] of fixed) {
        const want = side === 'low' ? -g[i] : g[i];
        if (want > 1e-10 && (!release || want > release.want)) release = { i, want };
      }
      if (!release) break;
      fixed.delete(release.i);
      continue;
    }
    let alpha = 1; let blocking = null;
    for (const i of free) {
      if (p[i] > 1e-12 && (hi - x[i]) / p[i] < alpha) { alpha = Math.max(0, (hi - x[i]) / p[i]); blocking = [i, 'high']; }
      if (p[i] < -1e-12 && (lo - x[i]) / p[i] < alpha) { alpha = Math.max(0, (lo - x[i]) / p[i]); blocking = [i, 'low']; }
    }
    for (let i = 0; i < n; i += 1) x[i] = Math.min(hi, Math.max(lo, x[i] + alpha * p[i]));
    if (blocking && alpha < 1) fixed.set(blocking[0], blocking[1]);
  }
  return x;
}

/** Bounded weighted least squares with one-sided (hinge) rows. */
function solveBoundedLSQ(rows, n, lo = SCALE_MIN, hi = SCALE_MAX) {
  if (!n) return [];
  const hingeCount = rows.filter((r) => r.hinge).length;
  if (n <= 3 && hingeCount <= 6) return solveByEnumeration(rows, n, lo, hi);
  // Joint: iterate the hinge active set, keeping the best true objective
  // seen so a cycling active set can never return a worse point.
  let x = Array(n).fill(1);
  let best = null;
  let lastKey = null;
  for (let pass = 0; pass < 8; pass += 1) {
    const active = rows.filter((r) => !r.hinge || rowResidual(r, x) > 0);
    const key = active.length + ':' + rows.map((r) => (active.includes(r) ? 1 : 0)).join('');
    x = solveActiveSet(active, n, lo, hi);
    const score = objectiveOf(rows, x);
    if (!best || score < best.score) best = { x: [...x], score };
    if (key === lastKey) break;
    lastKey = key;
  }
  return best.x;
}

// Relative error per macro, protein weighted most. Calories carry nearly
// as much: food records are not exact Atwater, but a drink's ethanol
// calories must really come out of the meals, and the calorie row is what
// anchors a portion's overall size while the grams trade inside it.
const MACRO_ROWS = {
  protein: { tag: 'protein', w: 1.5, floor: 5 },
  carbs: { tag: 'carb', w: 1, floor: 5 },
  fat: { tag: 'fat', w: 1, floor: 3 },
  calories: { tag: null, w: 1.4, floor: 50 },
};
// Total rows vs per-recipe soft rows. Scales are relative (a slot budget is
// ~1/4 of the day), so the total needs a large multiplier to lead; the soft
// rows then pick the least-distorted portions among near-exact totals.
// Tuned on the audit measurement: at 16 random days land in tolerance
// ~89% with 9% median slot deviation, at 40 ~95% with 10%, and past ~80
// the day stops improving while portions keep distorting.
const TOTAL_WEIGHT = 40;

const WHOLE_UNITS = new Set(['egg', 'eggs', 'tortilla', 'tortillas', 'disco', 'discos',
  'bun', 'buns', 'wedge', 'wedges']);
const HALF_UNITS = new Set(['slice', 'slices', 'can', 'cans', 'wrap', 'wraps', 'bag', 'bags',
  'sausage', 'sausages', 'lime', 'limes', 'lemon', 'lemons', 'avocado', 'banana', 'apple',
  'onion', 'pepper', 'potato', 'piece', 'pieces', 'link', 'patty', 'fillet', 'breast', 'thigh']);
const CONTINUOUS_UNITS = new Set(['g', 'gram', 'grams', 'ml', 'kg', 'l', 'oz', 'lb', 'lbs',
  'cup', 'cups', 'tbsp', 'tsp', 'stick', '']);

/** Count increment for a scalable ingredient, or null when continuous. */
function discreteIncrement(ing) {
  const unit = String(ing.unit || '').toLowerCase().trim();
  if (CONTINUOUS_UNITS.has(unit)) return null;
  if (WHOLE_UNITS.has(unit)) return 1;
  if (HALF_UNITS.has(unit)) return 0.5;
  if (unit === 'bottle' || unit === 'bottles' || unit === 'shake') return num(ing.baseAmount) < 1 ? 0.25 : 0.5;
  return 0.5; // an unknown count unit is still a count, never 1.37 of a thing
}

/** An amount a client can actually measure. */
function practicalAmount(ing, raw) {
  const inc = discreteIncrement(ing);
  if (inc) {
    const max = Math.max(inc, Math.ceil((num(ing.baseAmount) * SCALE_MAX) / inc) * inc);
    return Math.round(Math.min(max, Math.max(inc, Math.round(raw / inc) * inc)) * 100) / 100;
  }
  const step = raw >= 100 ? 5 : raw >= 10 ? 1 : 0.1;
  return Math.max(0.1, round1(Math.round(raw / step) * step));
}

const SEASONING = /seasoning|powder|paprika|cumin|cinnamon|salt|sweetener|mustard|ketchup|syrup|extract|vinegar|oregano|black pepper|baking (powder|soda)|cornstarch|cocoa|taj[ií]n|adobo|saz[oó]n|zest|sesame seeds|tomato paste|chipotle|ginger paste|\bsauce\b|stevia|monk fruit/i;

/**
 * How a fixed ingredient moves with the portion: alcohol and produce never,
 * liquids at portion^0.75, seasonings/sweeteners/sauces at portion^0.5.
 */
function fixedFactor(ing, overall, alcohol) {
  if (alcohol) return 1;
  const unit = String(ing.unit || '').toLowerCase().trim();
  const f = Math.min(SCALE_MAX, Math.max(SCALE_MIN, overall || 1));
  if (unit === 'ml' || unit === 'l') return f ** 0.75;
  if (SEASONING.test(String(ing.name || ''))) return f ** 0.5;
  return 1;
}

// A fixed ingredient that does not move keeps Diana's written amount
// exactly (37.5 g of onion, a third of a cinnamon stick); one that scales
// sublinearly lands on a measurable amount.
const fixedAmount = (ing, overall, alcohol) => {
  const f = fixedFactor(ing, overall, alcohol);
  return f === 1 ? num(ing.baseAmount) : practicalAmount(ing, num(ing.baseAmount) * f);
};

const macrosAt = (ing, amount) =>
  scaleMacros(ing.baseMacros, num(ing.baseAmount) > 0 ? amount / num(ing.baseAmount) : 0);

/**
 * Solve portions for one or many recipes together.
 *
 * entries: [{key, ingredients, budget, times=1, alcohol, fixedMacros}]
 *   ingredients are base ingredients (see scaleRecipe); an entry with
 *   fixedMacros and no ingredients is a constant (a vanished snapshot).
 *   The total pool is the sum of budget x times, so a day passes nominal
 *   slot shares (empty slots keep their reserve outside the pool) and the
 *   planner passes kind budgets x portions (a fully covered plan's pool IS
 *   days x targets; a partial plan is never inflated to cover meals the
 *   client did not pick).
 * Returns one result per entry: {key, budget, macros, fit, scaling,
 * ingredients, times} — macros/ingredients null/[] for a constant entry.
 */
function solvePortions(entries = [], { totalWeight = TOTAL_WEIGHT } = {}) {
  const states = entries.map((entry) => {
    const ingredients = entry.ingredients || [];
    const tags = TAGS.filter((t) => ingredients.some((i) => i.tag === t));
    const baseCalories = sumMacros(ingredients.map((i) => i.baseMacros)).calories;
    return {
      ...entry,
      times: num(entry.times) > 0 ? num(entry.times) : 1,
      budget: roundMacros(entry.budget),
      ingredients,
      tags,
      alcohol: Boolean(entry.alcohol),
      // First guess at portion size, for the sublinear fixed ingredients.
      overall: baseCalories > 0 && num(entry.budget?.calories) > 0
        ? Math.min(SCALE_MAX, Math.max(SCALE_MIN, num(entry.budget.calories) / baseCalories)) : 1,
      discrete: new Map(), // ingredient index -> rounded amount (stage 2)
      factors: {},
    };
  });
  const joint = states.length > 1;

  const constantsOf = (st, withDiscrete) => {
    if (!st.ingredients.length) return { ...zeroMacros(), ...st.fixedMacros };
    let total = zeroMacros();
    st.ingredients.forEach((ing, i) => {
      if (!TAGS.includes(ing.tag)) {
        total = addMacros(total, macrosAt(ing, fixedAmount(ing, st.overall, st.alcohol)));
      } else if (withDiscrete && st.discrete.has(i)) {
        total = addMacros(total, macrosAt(ing, st.discrete.get(i)));
      }
    });
    return total;
  };

  function solveOnce(withDiscrete) {
    const vars = [];
    states.forEach((st, e) => {
      for (const tag of st.tags) {
        const group = st.ingredients.filter((ing, i) =>
          ing.tag === tag && !(withDiscrete && st.discrete.has(i)));
        if (group.length) vars.push({ e, tag, macros: sumMacros(group.map((i) => i.baseMacros)) });
      }
    });
    const constants = states.map((st) => constantsOf(st, withDiscrete));
    const rows = [];
    const addRow = (key, budget, constant, coeffOf, multiplier, tagsPresent) => {
      const spec = MACRO_ROWS[key];
      const w = (spec.w * multiplier) / Math.max(num(budget[key]), spec.floor);
      rows.push({
        a: vars.map((v) => w * coeffOf(v)),
        b: w * (num(budget[key]) - num(constant[key])),
        // One-sided when no tag can supply this macro — and for calories
        // whenever any tag is missing, so a fat-less recipe is not inflated
        // chasing the fat calories it cannot contain.
        hinge: spec.tag ? !tagsPresent.includes(spec.tag) : tagsPresent.length < TAGS.length,
      });
    };
    states.forEach((st, e) => {
      if (!vars.some((v) => v.e === e)) return; // a drink/snapshot has no say
      for (const key of MACRO_KEYS) {
        addRow(key, st.budget, constants[e],
          (v) => (v.e === e ? num(v.macros[key]) : 0), Math.sqrt(st.times), st.tags);
      }
    });
    if (joint) {
      const pool = sumMacros(states.map((st) => scaleMacros(st.budget, st.times)));
      const constant = sumMacros(constants.map((c, e) => scaleMacros(c, states[e].times)));
      const tagsPresent = TAGS.filter((t) => states.some((st) => st.tags.includes(t)));
      for (const key of MACRO_KEYS) {
        addRow(key, pool, constant,
          (v) => num(v.macros[key]) * states[v.e].times, totalWeight, tagsPresent);
      }
    }
    const x = solveBoundedLSQ(rows, vars.length);
    states.forEach((st) => { st.factors = {}; });
    vars.forEach((v, i) => { states[v.e].factors[v.tag] = x[i]; });
    return vars;
  }

  solveOnce(false);
  // Rounded counts from the continuous optimum, the fixed seasonings
  // re-anchored on the portion that actually solved, then the continuous
  // ingredients re-solved around both.
  let redo = false;
  for (const st of states) {
    const solved = st.tags.filter((t) => st.factors[t] != null);
    if (solved.length) {
      const weights = solved.map((t) => Math.max(1,
        sumMacros(st.ingredients.filter((i) => i.tag === t).map((i) => i.baseMacros)).calories));
      const overall = solved.reduce((s, t, i) => s + st.factors[t] * weights[i], 0)
        / weights.reduce((a, b) => a + b, 0);
      if (Math.abs(overall - st.overall) > 0.02) redo = true;
      st.overall = overall;
    }
    st.ingredients.forEach((ing, i) => {
      if (TAGS.includes(ing.tag) && discreteIncrement(ing)) {
        st.discrete.set(i, practicalAmount(ing, num(ing.baseAmount) * (st.factors[ing.tag] ?? 1)));
        redo = true;
      }
    });
  }
  if (redo) {
    const before = states.map((st) => ({ ...st.factors }));
    solveOnce(true);
    // A tag that was all counts keeps its stage-1 factor for the record.
    states.forEach((st, e) => { st.factors = { ...before[e], ...st.factors }; });
  }

  return states.map((st) => {
    if (!st.ingredients.length) {
      return { key: st.key, budget: st.budget, macros: null, fit: null, scaling: 'fixed',
        ingredients: [], times: st.times };
    }
    const scaled = st.ingredients.map((ing, i) => {
      const baseAmount = num(ing.baseAmount);
      const amount = baseAmount <= 0 ? 0
        : st.discrete.has(i) ? st.discrete.get(i)
        : TAGS.includes(ing.tag) ? practicalAmount(ing, baseAmount * (st.factors[ing.tag] ?? 1))
        : fixedAmount(ing, st.overall, st.alcohol);
      return {
        foodId: ing.foodId,
        name: ing.name,
        amount,
        unit: ing.unit,
        baseAmount,
        tag: TAGS.includes(ing.tag) ? ing.tag : 'fixed',
        macros: roundMacros(macrosAt(ing, amount)),
        servingNote: ing.servingNote || '',
      };
    });
    const macros = roundMacros(sumMacros(scaled.map((i) => i.macros)));
    return {
      key: st.key,
      budget: st.budget,
      macros,
      fit: fitFor(macros, st.budget),
      // fixed = served as written (a drink); partial = some macro has no
      // ingredient to scale, so other meals must carry it; scaled = all three.
      scaling: !st.tags.length ? 'fixed' : st.tags.length < TAGS.length ? 'partial' : 'scaled',
      ingredients: scaled,
      times: st.times,
    };
  });
}

/**
 * Honest fit: actual vs budget. The score blends the average macro error
 * with the WORST macro, and the label is capped by the worst macro — a
 * recipe 30% short on protein is never "good" because its fat landed.
 * Small absolute slack first, so a snack 1 g over a 3 g fat share is not
 * branded poor for a gram.
 */
function fitFor(macros, budget) {
  const deltas = roundMacros(subMacros(macros, budget));
  const floors = { calories: 50, protein: 5, carbs: 5, fat: 3 };
  const slack = { calories: 25, protein: 3, carbs: 3, fat: 1.5 };
  const rels = MACRO_KEYS.map((k) =>
    Math.max(0, Math.abs(num(macros[k]) - num(budget[k])) - slack[k])
      / Math.max(num(budget[k]), floors[k]));
  const avg = rels.reduce((a, b) => a + b, 0) / rels.length;
  const worst = Math.max(...rels);
  const score = Math.round(Math.min(100, Math.max(0, 100 - (0.35 * avg + 0.65 * worst) * 100)));
  let label = score >= 90 ? 'best' : score >= 80 ? 'good' : score >= 65 ? 'fair' : 'poor';
  const cap = worst > 0.5 ? 'poor' : worst > 0.25 ? 'fair' : worst > 0.15 ? 'good' : 'best';
  const order = ['poor', 'fair', 'good', 'best'];
  if (order.indexOf(label) > order.indexOf(cap)) label = cap;
  return { score, label, deltas, worstMacro: MACRO_KEYS[rels.indexOf(worst)] };
}

/**
 * Scale a recipe's ingredients to a slot budget.
 * Ingredient in:  {foodId, name, unit, baseAmount, tag, baseMacros, servingNote}
 * Ingredient out: {foodId, name, amount, unit, baseAmount, tag, macros, servingNote}
 * Macros are recomputed from the rounded amount the client will actually use.
 */
function scaleRecipe(ingredients = [], budget, { alcohol = false } = {}) {
  const [out] = solvePortions([{ ingredients, budget, alcohol }]);
  return { budget: out.budget, macros: out.macros, fit: out.fit, scaling: out.scaling, ingredients: out.ingredients };
}

// ── Hand-set portions (Planned/Eaten, Jake 2026-12-17) ──────────────────────
//
// A client can set a planned meal's portions herself — steppers/direct
// entry, or one tap back to Diana's base amounts. The math is never
// guessed: each snapshot ingredient carries its own per-amount nutrition
// (its saved macros at its saved amount), so a new amount reprices from
// that rate in code. An ingredient whose snapshot has no usable rate
// (no macros, or a zero amount to divide by) cannot be repriced and is
// NOT adjustable — the service refuses rather than inventing numbers.

/** True when a snapshot ingredient's own saved nutrition can reprice it. */
function ingredientAdjustable(ing) {
  if (!ing || !(Number(ing.amount) > 0) || !ing.macros) return false;
  return MACRO_KEYS.every((k) => Number.isFinite(Number(ing.macros[k])));
}

/**
 * Apply hand-set amounts to a snapshot's ingredients.
 * amounts: array parallel to `ingredients`; a null/undefined entry keeps
 * the current amount. Manual amounts land on practical quantities (count
 * units snap to whole/half — 2.4 eggs becomes 2; continuous amounts round
 * the engine's usual way). With {exact:true} the amount is used verbatim
 * ("Use base amounts" restores Diana's written amounts exactly, 37.5 g of
 * onion included). Returns a NEW ingredients array; throws Error on an
 * unusable amount or a non-adjustable ingredient being changed.
 */
function repriceIngredients(ingredients = [], amounts = [], { exact = false } = {}) {
  return ingredients.map((ing, i) => {
    const raw = amounts[i];
    if (raw === null || raw === undefined) return { ...ing };
    const wanted = Number(raw);
    if (!Number.isFinite(wanted) || wanted <= 0) {
      throw new Error(`Amount for ${ing.name || 'an ingredient'} must be a positive number`);
    }
    const amount = exact ? wanted : practicalAmount(ing, wanted);
    if (amount === Number(ing.amount)) return { ...ing }; // already there: nothing to reprice
    if (!ingredientAdjustable(ing)) {
      throw new Error(`"${ing.name || 'That ingredient'}" has no saved nutrition to reprice from, so its amount cannot be changed here`);
    }
    return { ...ing, amount, macros: roundMacros(scaleMacros(ing.macros, amount / Number(ing.amount))) };
  });
}

module.exports = {
  MACRO_KEYS,
  zeroMacros,
  roundMacros,
  addMacros,
  subMacros,
  scaleMacros,
  sumMacros,
  buildSlots,
  distributeBudgets,
  representativeBudget,
  computeDay,
  scaleRecipe,
  solvePortions,
  solveBoundedLSQ,
  practicalAmount,
  fitFor,
  ingredientAdjustable,
  repriceIngredients,
};
