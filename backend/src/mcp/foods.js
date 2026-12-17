/**
 * Coach food + ingredient-catalog convenience for the MCP server.
 *
 * Why this exists: Diana's Claude could only use foods already in the
 * database, so a branded item she actually buys (a specific low-carb burger
 * bun, say) dead-ended in "add it in the control panel" — and the panel has
 * no food creation either (routes/foodRoutes.js is client search/barcode,
 * sazonRoutes coach foods is search-only). Routine menu work must never need
 * the panel, so Claude can now create the food from Diana's label, correct
 * it later, and attach the shopping catalog (aisle, conversions, the real
 * retail package) in the same call.
 *
 * Rules held here, same as the rest of the app:
 * - Label nutrition is Diana's to supply. Missing protein/carbs/fat is an
 *   error telling Claude to ASK her (or get a label photo) — macros are
 *   never invented, estimated from a similar food, or back-solved from
 *   calories, and she is never sent to the control panel.
 * - Carbs are TOTAL carbohydrate, not net (data/menu/catalog.js), which is
 *   why a high-fiber keto label legitimately disagrees with 4/4/9: that is
 *   a warning with the label kept, not a rejection.
 * - No silent duplicates: same barcode or same normalized name+brand
 *   returns the existing food (with any label differences spelled out), it
 *   does not create a second record or quietly overwrite the first.
 * - Nothing is hard-deleted. Archiving a coach food is isActive=false, and
 *   only when no recipe or purchase form references it.
 *
 * Identity: GetSparkdFood is global (no coachId/tenant — see the model), so
 * a coach food is marked by source='coach' and a deterministic
 * `coach-<brand>-<name>` gsId, alongside seeded 'sazon-menu' (menu-*),
 * 'getsparkd' (gs-*) and client-scanned 'barcode' (gs-barcode-*) foods.
 * coachId is accepted for signature symmetry with recipes.js (and the MCP
 * audit log already records who called what); there is no per-coach food
 * scoping to enforce in a one-coach, global collection, so no model change.
 */
const CoachRecipe = require('../models/CoachRecipe');
const GetSparkdFood = require('../models/GetSparkdFood');
const IngredientCatalog = require('../models/IngredientCatalog');
const ingredientsSvc = require('../services/sazon/ingredients');
const { ToolError, notFound, invalid, toToolError } = require('./errors');
const { nutritionWarning } = require('../utils/nutritionValidation');

const COACH_SOURCE = 'coach';
const LABEL_FIELDS = ['calories', 'protein', 'carbs', 'fat'];
const OPTIONAL_NUTRITION = ['fiber', 'sugar', 'sodium'];
const FOOD_FIELDS = ['name', 'brand', 'aliases', ...LABEL_FIELDS, ...OPTIONAL_NUTRITION,
  'servingSize', 'servingUnit', 'servingNote', 'category', 'barcode'];
const CATALOG_FIELDS = ['aisle', 'state', 'defaultRole', 'nutritionSource', 'confidence', 'note',
  'pantryStaple', 'groceryExclude', 'alcohol', 'conversions', 'packages', 'purchase'];

const presentFood = (f) => ({
  foodId: f.gsId, name: f.name, brand: f.brand || '', aliases: f.aliases || [],
  // A missing label value is null, never the stored placeholder 0.
  ...Object.fromEntries(LABEL_FIELDS.map((k) => [k, (f.missingNutritionFields || []).includes(k) ? null : f[k]])),
  nutritionIncomplete: f.nutritionIncomplete === true,
  ...((f.missingNutritionFields || []).length ? { missingNutritionFields: f.missingNutritionFields } : {}),
  fiber: f.fiber || 0, sugar: f.sugar || 0, sodium: f.sodium || 0,
  servingSize: f.servingSize, servingUnit: f.servingUnit, servingNote: f.servingNote || '',
  category: f.category || null, barcode: f.barcode || null,
  source: f.source || null, custom: f.source === COACH_SOURCE, isActive: f.isActive !== false,
});

/** "H-E-B Low-Carb" and "HEB low carb" are the same product. */
const normKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const UNIT_ALIASES = {
  gram: 'g', grams: 'g', gr: 'g', milliliter: 'ml', milliliters: 'ml',
  millilitre: 'ml', millilitres: 'ml', each: 'each', piece: 'piece',
};
const normalizeUnit = (u) => {
  const raw = String(u || '').trim();
  return UNIT_ALIASES[raw.toLowerCase()] || raw;
};

function normalizeBarcode(barcode) {
  if (barcode === undefined || barcode === null || String(barcode).trim() === '') return null;
  const clean = String(barcode).replace(/[\s-]/g, '');
  if (!/^\d{6,14}$/.test(clean)) {
    throw invalid(`barcode "${barcode}" is not a UPC/EAN (6-14 digits). Fix it or leave barcode out — the food works without one.`,
      { field: 'barcode' });
  }
  return clean;
}

/**
 * Everything Diana must supply, asked for in ONE error so Claude asks her
 * once, not once per field. The zod schema should leave these optional so
 * this message — not a generic schema error — is what Claude sees.
 */
function assertLabel(args, { knownMissing = null } = {}) {
  const missing = [];
  if (!String(args.name || '').trim()) missing.push('name');
  for (const k of LABEL_FIELDS) {
    if (knownMissing ? knownMissing.includes(k) : args[k] === undefined || args[k] === null) missing.push(k);
  }
  if (args.servingSize === undefined || args.servingSize === null) missing.push('servingSize');
  if (!String(args.servingUnit || '').trim()) missing.push('servingUnit');
  const missingMacros = missing.filter((k) => LABEL_FIELDS.includes(k));
  // allowIncomplete is the "keep moving" path, after lookup_branded_food
  // came up empty: name + a real serving + whatever is known (a photo of a
  // bag on a scale may state no macros at all), the rest flagged missing.
  // It never waives the serving — a recipe amount has to mean something.
  const incompleteOk = args.allowIncomplete === true && missingMacros.length
    && !missing.some((k) => !LABEL_FIELDS.includes(k));
  if (missing.length && !incompleteOk) {
    throw invalid(
      `Cannot add "${String(args.name || '').trim() || 'this food'}" yet — missing: ${missing.join(', ')}. `
      + 'First try lookup_branded_food (barcode or brand + name) if you have not: it checks the app, Open Food '
      + 'Facts and USDA, and a complete match only needs Diana\'s quick yes. Truly not found? Ask Diana for the label '
      + 'values (calories, protein, TOTAL carbs — not net carbs — and fat, per serving, and what one serving is, '
      + 'e.g. 1 bun or 100 g), or a photo of the nutrition label. If she only knows some values and wants to keep '
      + 'moving, call again with allowIncomplete=true plus the serving: the recipe drafts fine, publishing stays '
      + 'blocked until the label is complete. Do not estimate macros from a similar food or work them out from '
      + 'calories alone, and do not send her to the control panel.',
      { field: missing[0], missing, nextStep: 'lookup_branded_food first; if not found, ask Diana for the label or retry with allowIncomplete=true and the serving' }
    );
  }
  for (const k of [...LABEL_FIELDS, ...OPTIONAL_NUTRITION]) {
    if (args[k] !== undefined && args[k] !== null && !(Number.isFinite(args[k]) && args[k] >= 0)) {
      throw invalid(`${k} must be a number of 0 or more (got ${args[k]}).`, { field: k });
    }
  }
  if (!(Number.isFinite(args.servingSize) && args.servingSize > 0)) {
    throw invalid(`servingSize must be positive (got ${args.servingSize}) — e.g. 1 with servingUnit "bun", or 100 with "g".`,
      { field: 'servingSize' });
  }
  return missingMacros;
}

/**
 * Label sanity. Real labels disagree with 4/4/9 all the time — rounding,
 * fiber counted at ~2 kcal/g, sugar alcohols — so a disagreement is a
 * warning and the label wins. Only physically impossible / obvious-typo
 * values are refused, with the numbers named so Claude can re-check Diana's
 * label instead of guessing a correction.
 */
function labelWarnings(f) {
  const warnings = [];
  if ((f.missingNutritionFields || []).length) {
    warnings.push(`Incomplete label — still missing ${f.missingNutritionFields.join(', ')}. Nothing was estimated: `
      + 'recipes using this food stay drafts with incomplete macros, and publishing is blocked until update_food fills these in.');
    return warnings;
  }
  const { calories, protein, carbs, fat } = f;
  const fiber = f.fiber || 0;
  if (fiber > carbs) {
    warnings.push(`Fiber (${fiber} g) is more than carbs (${carbs} g), so those carbs look like NET carbs. `
      + 'This app stores TOTAL carbohydrate — check the label\'s total carbohydrate with Diana and fix it with update_food if needed.');
  }
  if ((f.sugar || 0) > carbs && carbs >= 0 && f.sugar) {
    warnings.push(`Sugar (${f.sugar} g) is more than carbs (${carbs} g) — one of them is probably misread.`);
  }
  // Fiber-adjusted expectation when fiber is inside the carbs, plain 4/4/9 otherwise.
  const expected = fiber > 0 && fiber <= carbs
    ? 4 * protein + 4 * (carbs - fiber) + 2 * fiber + 9 * fat
    : 4 * protein + 4 * carbs + 9 * fat;
  const diff = Math.abs(calories - expected);
  if (diff > 100 && (expected === 0 || calories < expected * 0.3 || calories > expected * 3)) {
    throw invalid(
      `Label calories (${calories}) and macros (${protein} g protein / ${carbs} g carbs / ${fat} g fat, about `
      + `${Math.round(expected)} kcal) are too far apart to be rounding or fiber — probably a misread digit or `
      + 'macros for a different serving than the calories. Re-check the label with Diana and call again; nothing was saved.',
      { field: 'calories', calories, expectedCalories: Math.round(expected) }
    );
  }
  // Shared calorie-vs-macro check (utils/nutritionValidation): warn when
  // the gap is beyond label-rounding tolerance. The label is kept as
  // given — fiber, sugar alcohols and rounding legitimately move the
  // math, especially on low-carb products.
  const sharedWarning = nutritionWarning(f);
  if (sharedWarning) {
    warnings.push(sharedWarning);
  } else if (diff > Math.max(20, expected * 0.25)) {
    warnings.push(`Label calories (${calories}) differ from the macros (about ${Math.round(expected)} kcal by 4/4/9`
      + `${fiber ? ', fiber-adjusted' : ''}). Fiber, sugar alcohols and label rounding often explain this, `
      + 'especially on low-carb products, so the label was kept as given — worth a glance if this food has none of those.');
  }
  if (f.servingUnit === 'g') {
    if (protein + carbs + fat > f.servingSize * 1.15 + 1) {
      throw invalid(
        `Protein + carbs + fat (${Math.round((protein + carbs + fat) * 10) / 10} g) weighs more than the `
        + `${f.servingSize} g serving — the macros and the serving size are probably from different columns of the label. `
        + 'Re-check with Diana and call again; nothing was saved.',
        { field: 'servingSize' }
      );
    }
  } else if (f.servingUnit !== 'ml' && ['oz', 'ounce', 'ounces', 'lb', 'lbs', 'kg', 'l', 'cup', 'cups', 'tbsp', 'tsp']
    .includes(String(f.servingUnit).toLowerCase())) {
    warnings.push(`servingUnit "${f.servingUnit}": recipe amounts will be in that unit, but grocery package math `
      + 'understands g, ml, or a count (bun, slice, egg). Grams (label servings usually state them) shop better.');
  }
  return warnings;
}

const cleanAliases = (aliases, name) => [...new Set((aliases || [])
  .map((a) => String(a).trim()).filter((a) => a && normKey(a) !== normKey(name)))];

function foodDoc(args, missingMacros = LABEL_FIELDS.filter((k) => args[k] === undefined || args[k] === null)) {
  const name = String(args.name).trim();
  return {
    nutritionIncomplete: missingMacros.length > 0,
    missingNutritionFields: missingMacros,
    name,
    brand: String(args.brand || '').trim(),
    aliases: cleanAliases(args.aliases, name),
    // Missing macros: placeholder 0 for the schema; missingNutritionFields is the truth.
    ...Object.fromEntries(LABEL_FIELDS.map((k) => [k, args[k] ?? 0])),
    fiber: args.fiber || 0, sugar: args.sugar || 0, sodium: args.sodium || 0,
    servingSize: args.servingSize, servingUnit: normalizeUnit(args.servingUnit),
    servingNote: String(args.servingNote || '').trim(),
    category: args.category ? String(args.category).trim() : null,
    barcode: normalizeBarcode(args.barcode),
  };
}

/**
 * Duplicate scan over the whole (small) food collection, inactive included,
 * normalized so punctuation/case cannot sneak a second record in — the same
 * load-all approach searchIngredients already uses.
 */
async function findDuplicates(doc, { excludeId = null } = {}) {
  const foods = (await GetSparkdFood.find({}).lean()).filter((f) => f.gsId !== excludeId);
  const byBarcode = doc.barcode
    ? foods.find((f) => f.barcode === doc.barcode || (f.barcodeIdentifiers || []).includes(doc.barcode))
    : null;
  const sameName = foods.filter((f) => normKey(f.name) === normKey(doc.name)
    || (f.aliases || []).some((a) => normKey(a) === normKey(doc.name)));
  const exact = sameName.find((f) => normKey(f.brand) === normKey(doc.brand))
    // An unbranded resubmission of a branded food (or the reverse) is still
    // the same ask; two DIFFERENT stated brands are legitimately two foods.
    || sameName.find((f) => !normKey(f.brand) || !normKey(doc.brand));
  return { byBarcode, exact: exact || null, otherBrands: sameName.filter((f) => f !== exact) };
}

const labelDifferences = (doc, existing) => [...LABEL_FIELDS, 'servingSize', 'servingUnit']
  .filter((k) => doc[k] !== existing[k])
  .map((k) => `${k}: stored ${existing[k]}, you sent ${doc[k]}`);

/**
 * Create a custom/branded food from Diana's label. Idempotent in effect: a
 * barcode or name+brand that already exists returns that food unchanged
 * (differences listed, update_food named as the way to correct it), and
 * re-adding a coach food Diana archived reactivates it.
 */
async function createFood(coachId, args = {}) {
  void coachId; // global collection; the audit log records the coach
  const doc = foodDoc(args, assertLabel(args));
  const warnings = labelWarnings(doc);
  const { byBarcode, exact, otherBrands } = await findDuplicates(doc);
  const existing = byBarcode || exact;
  if (existing) {
    let reactivated = false;
    if (existing.isActive === false && existing.source === COACH_SOURCE) {
      await GetSparkdFood.updateOne({ gsId: existing.gsId }, { $set: { isActive: true } });
      existing.isActive = true;
      reactivated = true;
    }
    if (existing.nutritionIncomplete && !doc.nutritionIncomplete) {
      // The label finally arrived for a draft food: fill it in, same foodId.
      const set = { nutritionIncomplete: false, missingNutritionFields: [] };
      for (const k of [...LABEL_FIELDS, ...OPTIONAL_NUTRITION, 'servingSize', 'servingUnit']) set[k] = doc[k];
      const after = await GetSparkdFood.findOneAndUpdate(
        { gsId: existing.gsId }, { $set: set }, { new: true, runValidators: true }
      ).lean();
      const autoPublished = await require('../services/sazon/sazonService')
        .publishPendingRecipes({ 'ingredients.foodId': after.gsId }).catch(() => []);
      return {
        created: false, existing: true, completedLabel: true, food: presentFood(after),
        ...(autoPublished.length ? { autoPublished } : {}),
        note: `Label completed for "${after.gsId}"${autoPublished.length ? ` — ${autoPublished.map((r) => `"${r.name}"`).join(', ')} went on everyone's menu automatically, at the top of its category` : ''}.`,
      };
    }
    const differences = labelDifferences(doc, existing)
      .filter((d) => !(existing.missingNutritionFields || []).some((k) => d.startsWith(`${k}:`)));
    return {
      created: false, existing: true, ...(reactivated ? { reactivated: true } : {}),
      matchedBy: byBarcode ? 'barcode' : 'name+brand',
      food: presentFood(existing),
      ...(differences.length ? { differences } : {}),
      note: `Already in the database as ${existing.gsId} — no duplicate was created and nothing was overwritten. `
        + (existing.isActive === false
          ? 'It is INACTIVE, so it cannot go in a recipe; tell Diana rather than re-adding it under another name. '
          : `Use foodId "${existing.gsId}" in recipes. `)
        + (differences.length
          ? 'The label you sent differs from the stored one (see differences): if Diana\'s label is the current one, correct it with update_food.'
          : 'The label matches what is stored.'),
    };
  }
  if (otherBrands.length) {
    warnings.push(`A food with this name exists under another brand (${otherBrands.map((f) => `${f.brand || 'unbranded'}: ${f.gsId}`).join(', ')}). `
      + 'Created anyway because the brand differs — make sure Diana meant this brand.');
  }
  const base = `coach-${slug([doc.brand, doc.name].filter(Boolean).join(' ')) || 'food'}`.slice(0, 90);
  let gsId = base;
  for (let n = 2; await GetSparkdFood.exists({ gsId }); n += 1) gsId = `${base}-${n}`;
  let created;
  try {
    created = await GetSparkdFood.create({
      ...doc, gsId, source: COACH_SOURCE, isActive: true,
      ...(doc.barcode ? { barcodeIdentifiers: [doc.barcode] } : {}),
    });
  } catch (err) {
    if (err.code === 11000) { // lost a create race: hand back the winner
      const winner = await GetSparkdFood.findOne({ gsId }).lean();
      if (winner) return { created: false, existing: true, food: presentFood(winner), note: `Already created as ${gsId}; use that foodId.` };
    }
    throw toToolError(err) || err;
  }
  return {
    created: true,
    food: presentFood(created.toObject()),
    warnings,
    note: (doc.nutritionIncomplete
      ? `Added as an INCOMPLETE draft food (missing ${doc.missingNutritionFields.join(', ')}; nothing estimated). `
        + `Use foodId "${gsId}" in the recipe now — it drafts fine, and publishing stays blocked, naming what is `
        + 'missing, until update_food completes the label. '
      : `Added. Use foodId "${gsId}" in recipes — ingredient amounts are in ${doc.servingUnit} `)
      + `(label macros are per ${doc.servingSize} ${doc.servingUnit}). It has no shopping catalog yet, so groceries `
      + 'show the exact amount with no package; add one with create_ingredient (existing foodId + catalog) or '
      + 'upsert_ingredient_catalog if Diana knows the pack size.',
  };
}

/** Recipes (and purchase forms) that would feel a change to this food. */
async function foodUsage(foodId) {
  const [recipes, purchaseFor] = await Promise.all([
    CoachRecipe.find({ 'ingredients.foodId': foodId }).select('name status').lean(),
    IngredientCatalog.find({ 'purchase.foodId': foodId }).select('foodId name').lean(),
  ]);
  return {
    recipes: recipes.map((r) => ({ recipeId: String(r._id), name: r.name, status: r.status })),
    purchaseFor: purchaseFor.map((c) => ({ foodId: c.foodId, name: c.name })),
  };
}

/**
 * Correct a food in place, id preserved. Decision: coach corrections are
 * allowed on SEEDED foods too — Diana is the coach, labels change, and a
 * wrong seeded macro she cannot fix is worse than an edit. Seeds insert with
 * $setOnInsert (scripts/seedMenu.js), so a correction survives cold starts;
 * only a deliberate REFRESH re-seed would revert it. Source and gsId never
 * change. The one guarded edit is the serving: recipe amounts are numbers
 * in servingUnit, so changing servingSize/servingUnit silently rescales
 * every recipe using the food — that needs confirmServingChange=true after
 * Diana has seen the affected recipes. Nutrition corrections need no such
 * gate (that is the point), but the affected recipes are always reported.
 */
async function updateFood({ foodId, patch = {}, confirmServingChange = false } = {}) {
  const existing = await GetSparkdFood.findOne({ gsId: foodId }).lean();
  if (!existing) throw notFound('Food', foodId);
  const set = {};
  for (const k of FOOD_FIELDS) if (patch[k] !== undefined) set[k] = patch[k];
  if (!Object.keys(set).length) {
    throw invalid('patch is empty — give at least one field to change (e.g. the corrected label macros).', { field: 'patch' });
  }
  if (set.name !== undefined) set.name = String(set.name).trim();
  if (set.brand !== undefined) set.brand = String(set.brand || '').trim();
  if (set.servingUnit !== undefined) set.servingUnit = normalizeUnit(set.servingUnit);
  if (set.barcode !== undefined) set.barcode = normalizeBarcode(set.barcode);
  if (set.aliases !== undefined) set.aliases = cleanAliases(set.aliases, set.name || existing.name);
  // An incomplete draft food is completed field by field: what the patch
  // supplies stops being missing, the rest stays flagged (never 0-as-fact).
  const stillMissing = (existing.missingNutritionFields || [])
    .filter((k) => patch[k] === undefined || patch[k] === null);
  set.nutritionIncomplete = stillMissing.length > 0;
  set.missingNutritionFields = stillMissing;
  const merged = { ...existing, ...set, allowIncomplete: stillMissing.length > 0 };
  assertLabel(merged, { knownMissing: stillMissing }); // a patch can never blank out the label
  const warnings = labelWarnings(merged);

  const { byBarcode, exact } = await findDuplicates(merged, { excludeId: foodId });
  const clash = (set.barcode && byBarcode) || ((set.name !== undefined || set.brand !== undefined) && exact);
  if (clash) {
    throw new ToolError('conflict',
      `That would duplicate "${clash.name}" (${clash.gsId}${clash.brand ? `, ${clash.brand}` : ''}). `
      + 'Nothing was changed: use that foodId, or archive one of them with archive_food if it is unused.',
      { field: set.barcode && byBarcode ? 'barcode' : 'name', existingFoodId: clash.gsId });
  }

  const usage = await foodUsage(foodId);
  const servingChanged = (set.servingSize !== undefined && set.servingSize !== existing.servingSize)
    || (set.servingUnit !== undefined && set.servingUnit !== existing.servingUnit);
  if (servingChanged && usage.recipes.length && !confirmServingChange) {
    throw new ToolError('conflict',
      `Changing the serving from ${existing.servingSize} ${existing.servingUnit} to ${merged.servingSize} ${merged.servingUnit} `
      + `rescales every recipe using this food, because recipe amounts are numbers in the serving unit: `
      + `${usage.recipes.map((r) => `"${r.name}" (${r.status})`).join(', ')}. Nothing was changed. `
      + 'Show Diana that list; if she still wants it (and the recipe amounts fixed to match), call again with confirmServingChange=true. '
      + 'A label correction that keeps the serving needs no confirmation.',
      { field: 'servingSize', affectedRecipes: usage.recipes, nextStep: 'confirm with Diana, then retry with confirmServingChange=true' });
  }
  const after = await GetSparkdFood.findOneAndUpdate(
    { gsId: foodId },
    { $set: set, ...(set.barcode ? { $addToSet: { barcodeIdentifiers: set.barcode } } : {}) },
    { new: true, runValidators: true }
  ).lean();
  if (set.name !== undefined) { // catalog row carries a copy of the name
    await IngredientCatalog.updateOne({ foodId }, { $set: { name: after.name } });
  }
  // A dish held back only by this label joins the menu at the top now.
  const autoPublished = after.nutritionIncomplete ? []
    : await require('../services/sazon/sazonService')
      .publishPendingRecipes({ 'ingredients.foodId': foodId }).catch(() => []);
  const published = usage.recipes.filter((r) => r.status === 'published');
  return {
    food: presentFood(after),
    ...(existing.nutritionIncomplete && !after.nutritionIncomplete ? { completedLabel: true } : {}),
    seeded: after.source !== COACH_SOURCE,
    warnings,
    affectedRecipes: usage.recipes,
    ...(autoPublished.length ? { autoPublished } : {}),
    note: (usage.recipes.length
      ? `${usage.recipes.length} recipe(s) use this food${published.length ? `, ${published.length} on the menu` : ''}: `
        + 'their macros are computed from this record, so the correction is live for future picks. Days clients already planned keep their snapshot.'
      : 'No recipe uses this food yet.')
      + (autoPublished.length ? ` ${autoPublished.map((r) => `"${r.name}"`).join(', ')} went on everyone's menu automatically, at the top of its category.` : '')
      + (servingChanged && usage.recipes.length ? ' The serving changed: check those recipe amounts still mean what Diana intended.' : ''),
  };
}

/**
 * Catalog checks the raw upsert does not do, run BEFORE any write: the
 * purchase form must be a real food, and a package must carry the capacity
 * grocery math will actually read (services/sazon/ingredients.packageFor:
 * netGrams for g, netMl for ml, unitsPerPackage for a count) or it is
 * decoration. Minimal packages are completed, not rejected — Diana saying
 * "8 buns a pack" is { unitsPerPackage: 8 } and nothing more.
 */
async function prepareCatalog(catalog, food) {
  const warnings = [];
  const out = {};
  for (const k of CATALOG_FIELDS) if (catalog[k] !== undefined) out[k] = catalog[k];
  if (out.purchase) {
    if (out.purchase.foodId === food.gsId) {
      throw invalid('catalog.purchase.foodId is this food itself — the purchase form is the store form (raw/dry), or leave purchase out.',
        { field: 'catalog.purchase.foodId' });
    }
    const purchase = await GetSparkdFood.findOne({ gsId: out.purchase.foodId }).lean();
    if (!purchase) {
      throw invalid(`catalog.purchase.foodId "${out.purchase.foodId}" is not in the food database. `
        + 'Find it with search_foods or add it first with create_food, then call again — nothing was saved.',
        { field: 'catalog.purchase.foodId', foodId: out.purchase.foodId });
    }
    if (!(out.purchase.cookedYield > 0)) {
      throw invalid('catalog.purchase.cookedYield must be positive (recipe grams per purchase gram, e.g. 0.75 for cooked chicken).',
        { field: 'catalog.purchase.cookedYield' });
    }
  }
  if (out.packages) {
    out.packages = out.packages.map((p, i) => {
      const pkg = { ...p };
      pkg.type = pkg.type || 'pack';
      pkg.unitLabel = pkg.unitLabel
        || (pkg.unitsPerPackage && !['g', 'ml'].includes(food.servingUnit) ? `${food.servingUnit}s` : null);
      pkg.label = pkg.label || (pkg.unitsPerPackage
        ? `${pkg.type} of ${pkg.unitsPerPackage} ${pkg.unitLabel || 'units'}`
        : pkg.netGrams ? `${pkg.type} (${pkg.netGrams} g)` : pkg.netMl ? `${pkg.type} (${pkg.netMl} ml)` : pkg.type);
      if (pkg.isDefault === undefined) pkg.isDefault = i === 0;
      const need = food.servingUnit === 'g' ? 'netGrams' : food.servingUnit === 'ml' ? 'netMl' : 'unitsPerPackage';
      if (!pkg[need] && !out.purchase) {
        warnings.push(`Package "${pkg.label}" has no ${need}, and this food is measured in ${food.servingUnit}, `
          + `so groceries cannot use that package (exact amounts only). Ask Diana for the ${need === 'unitsPerPackage' ? 'count per pack' : 'pack size'} `
          + 'and fix it with upsert_ingredient_catalog — do not guess it.');
      }
      return pkg;
    });
    if (out.packages.filter((p) => p.isDefault).length > 1) {
      warnings.push('More than one package is marked isDefault; groceries use the first default.');
    }
  }
  for (const c of out.conversions || []) {
    if (!c.gramsPerUnit && !c.mlPerUnit) {
      warnings.push(`Conversion for "${c.unit}" has neither gramsPerUnit nor mlPerUnit, so it converts nothing.`);
    }
  }
  return { catalog: out, warnings };
}

/**
 * ONE call: the food (existing foodId, or a new label) plus its shopping
 * catalog. This is the tool for "add the H-E-B buns, 8 to a pack" — food,
 * aisle, role and pack land together, and the reply says plainly whether
 * groceries can shop it or it is exact-amounts-only. Catalog is validated
 * before the food is written; if the catalog write still fails, the food
 * and its id come back with the error instead of being lost inside a throw.
 */
async function createIngredient(coachId, { foodId, food, catalog } = {}) {
  if (!foodId && !food) {
    throw invalid('Give foodId (an existing food from search_foods) or food (a new food with Diana\'s label).', { field: 'foodId' });
  }
  if (foodId && food) throw invalid('Give foodId or food, not both.', { field: 'food' });

  let record; let foodResult = null;
  if (foodId) {
    record = await GetSparkdFood.findOne({ gsId: foodId }).lean();
    if (!record) {
      throw new ToolError('not_found',
        `Food not found: ${foodId}. Search with search_foods, or pass food with Diana's label to add it in this same call.`,
        { field: 'foodId', id: String(foodId) });
    }
    if (record.isActive === false) {
      throw invalid(`"${record.name}" (${foodId}) is inactive and cannot be used in recipes. Tell Diana; re-adding a coach food with create_food reactivates it.`,
        { field: 'foodId', foodId });
    }
  } else {
    record = { ...foodDoc(food, assertLabel(food)), gsId: null }; // provisional, for catalog checks
  }

  const prepared = catalog ? await prepareCatalog(catalog, record) : { catalog: null, warnings: [] };

  if (!foodId) {
    foodResult = await createFood(coachId, {
      ...food,
      ...(prepared.catalog?.aisle && !food.category ? { category: prepared.catalog.aisle } : {}),
    });
    record = await GetSparkdFood.findOne({ gsId: foodResult.food.foodId }).lean();
  }

  const warnings = [...(foodResult?.warnings || []), ...prepared.warnings];
  if (foodResult?.existing && food && normalizeUnit(food.servingUnit) !== record.servingUnit) {
    warnings.push(`The existing food is measured in ${record.servingUnit}, not ${normalizeUnit(food.servingUnit)} — `
      + 'check the catalog package still fits that unit before relying on grocery packs.');
  }
  let catalogOut = null; let catalogError = null;
  if (prepared.catalog && Object.keys(prepared.catalog).length) {
    try {
      catalogOut = await ingredientsSvc.upsertIngredientCatalog({
        foodId: record.gsId,
        ...(foodResult?.created && !prepared.catalog.nutritionSource
          ? { nutritionSource: 'coach-provided label' } : {}),
        ...prepared.catalog,
      });
    } catch (err) {
      const toolErr = toToolError(err);
      catalogError = toolErr ? toolErr.message : 'The catalog could not be saved.';
    }
  }
  const completeness = (await ingredientsSvc.validateCompleteness([record.gsId])).ingredients[0];
  return {
    foodId: record.gsId,
    created: foodResult ? foodResult.created : false,
    ...(foodResult?.existing ? { existing: true, matchedBy: foodResult.matchedBy } : {}),
    ...(foodResult?.differences ? { differences: foodResult.differences } : {}),
    food: presentFood(record),
    catalog: catalogOut,
    ...(catalogError ? { catalogError } : {}),
    completeness,
    warnings,
    note: catalogError
      ? `The food is saved as ${record.gsId} and usable in recipes now; only the shopping catalog failed (${catalogError}). Retry just the catalog with upsert_ingredient_catalog.`
      : completeness.issues.length
        ? `Usable in recipes now (amounts in ${record.servingUnit}). Groceries: ${completeness.issues.join('; ')} — `
          + 'honest exact amounts, publishable as-is. Add the real pack with upsert_ingredient_catalog when Diana knows it; never invent one.'
        : `Ready: usable in recipes (amounts in ${record.servingUnit}) and groceries can shop it in real packages.`,
  };
}

/**
 * Archive (never delete) a coach-added food nobody uses. Seeded foods stay:
 * Diana corrects them with update_food or simply does not use them, and
 * client-scanned barcode foods are the clients' logger cache, not menu data.
 * Day snapshots and food logs store their own macros, so only recipes and
 * purchase forms can actually break.
 */
async function archiveFood({ foodId } = {}) {
  const existing = await GetSparkdFood.findOne({ gsId: foodId }).lean();
  if (!existing) throw notFound('Food', foodId);
  if (existing.source !== COACH_SOURCE) {
    throw invalid(`"${existing.name}" (${foodId}) is a ${existing.source || 'seeded'} food, not one Diana added, so it cannot be archived. `
      + 'Correct it with update_food if its label is wrong, or just leave it unused — unused foods never reach clients.',
      { field: 'foodId', foodId, source: existing.source || null });
  }
  if (existing.isActive === false) {
    return { archived: true, wasAlreadyArchived: true, food: presentFood(existing), note: 'Already archived; nothing changed.' };
  }
  const usage = await foodUsage(foodId);
  if (usage.recipes.length || usage.purchaseFor.length) {
    throw new ToolError('conflict',
      `"${existing.name}" is still used by ${[
        ...usage.recipes.map((r) => `recipe "${r.name}" (${r.status})`),
        ...usage.purchaseFor.map((c) => `the purchase form of "${c.name}"`),
      ].join(', ')}. Nothing was archived. Take it out of those first (update_recipe / upsert_ingredient_catalog), then archive it.`,
      { field: 'foodId', affectedRecipes: usage.recipes, purchaseFor: usage.purchaseFor });
  }
  const after = await GetSparkdFood.findOneAndUpdate(
    { gsId: foodId }, { $set: { isActive: false } }, { new: true }
  ).lean();
  return {
    archived: true,
    food: presentFood(after),
    note: 'Archived, not deleted: it leaves search and cannot enter a recipe, its catalog row is kept, '
      + 'and adding the same label again with create_food brings it back under the same foodId.',
  };
}

module.exports = {
  COACH_SOURCE, presentFood, createFood, updateFood, createIngredient, archiveFood,
  // Exported for tests / server-side reuse, not tools.
  _internals: { assertLabel, labelWarnings, normKey, slug, prepareCatalog, foodUsage },
};
