/**
 * Coach menu + recipe operations for the MCP server.
 *
 * Thin adapter over services/sazon/sazonService — the same validation,
 * food resolution, server-computed macros and scaling engine the coach
 * panel and client app use. Nothing here re-implements recipe math, and no
 * input accepts hand-typed macros, status or photo URLs (the zod schemas in
 * server.js are strict, and the service would drop those fields anyway).
 *
 * Menu model: a recipe is ON the menu when status='published'. Removing it
 * (unpublish) never deletes the recipe and never rewrites day-plan
 * snapshots clients already chose. Lifecycle tools below cover the whole
 * job in MCP — replace a live dish with a draft, duplicate, delete a
 * draft, add a recipe by ingredient NAME — so Diana is never sent to the
 * coach control panel to finish something Claude started. Every error
 * names the next MCP tool, not a dead end.
 */
const mongoose = require('mongoose');
const { GridFSBucket } = require('mongodb');
const CoachRecipe = require('../models/CoachRecipe');
const GetSparkdFood = require('../models/GetSparkdFood');
const SazonDayPlan = require('../models/SazonDayPlan');
const SazonPlanner = require('../models/SazonPlanner');
const sazon = require('../services/sazon/sazonService');
const ingredientsSvc = require('../services/sazon/ingredients');
const { menuOwnerIdOr, isMenuOwner } = require('../services/sazon/menuOwner');
const { SCALE_MIN, SCALE_MAX } = require('../services/sazon/config');
const { ToolError, invalid, toToolError, errorPayload } = require('./errors');
const foodsSvc = require('./foods');

// Tool names owned by sibling MCP modules, referenced in next-step text.
// Keep in sync with server.js registrations (foods.js / photos.js).
const CREATE_INGREDIENT_TOOL = 'create_ingredient';
const PHOTO_TOOL = 'create_recipe_photo_upload_url (or upload_recipe_photo_from_url for a public URL)';

const TABS = {
  breakfasts: { label: 'Breakfasts', categories: ['breakfast'] },
  lunch_dinners: { label: 'Lunch / Dinners', categories: ['lunch', 'dinner'] },
  snacks: { label: 'Snacks', categories: ['snack'] },
};
const tabForCategory = (c) =>
  Object.entries(TABS).find(([, t]) => t.categories.includes(c))?.[0] || null;

// Same order the client menu serves: new dishes first (newest first),
// then Diana's seeded / explicitly reordered menu (sazonService.menuOrder).
const menuOrder = sazon.menuOrder;

/** Serialized recipe + MCP-only fields the app serializer does not carry. */
const incompleteFoods = (ingredients) => sazon.incompleteIngredients(ingredients || []);
const incompleteWarnings = (list) => (list || []).map((f) =>
  `"${f.name}" has an incomplete label (missing ${f.missing.join(', ')}): macros shown are incomplete, nothing was estimated, and publishing is blocked until update_food completes it.`);

async function present(raw) {
  const out = await sazon.serializeCoachRecipe(raw);
  const incomplete = await incompleteFoods(raw.ingredients);
  return {
    ...(incomplete.length ? { macrosIncomplete: true, incompleteFoods: incomplete } : {}),
    ...out,
    externalId: raw.externalId || null,
    sortOrder: raw.sortOrder ?? null,
    tab: tabForCategory(raw.category),
    onMenu: raw.status === 'published',
    hasPhoto: Boolean(out.photoUrl), // GridFS upload OR static book photo
  };
}

/** Compact menu row: what Diana needs to talk about the menu, not the recipe. */
async function menuRow(raw, position) {
  try {
    const full = await present(raw);
    return {
      position: position ?? null,
      id: full.id,
      externalId: full.externalId,
      name: full.name,
      category: full.category,
      status: full.status,
      sortOrder: full.sortOrder,
      hasPhoto: full.hasPhoto,
      baseMacros: full.macros,
      ingredientCount: full.ingredients.length,
      ...(full.macrosIncomplete ? { macrosIncomplete: true, incompleteFoods: full.incompleteFoods } : {}),
      updatedAt: full.updatedAt,
    };
  } catch (err) {
    // One broken recipe (e.g. its food was removed) must not hide the menu.
    return {
      position: position ?? null,
      id: String(raw._id),
      externalId: raw.externalId || null,
      name: raw.name,
      category: raw.category,
      status: raw.status,
      sortOrder: raw.sortOrder ?? null,
      hasPhoto: Boolean(sazon.photoUrlFor(raw)),
      error: `Cannot compute macros: ${err.message}. Fix it with update_recipe (swap in a real foodId from search_foods, or ${CREATE_INGREDIENT_TOOL} for a food that is missing); it cannot be published until then.`,
    };
  }
}

async function getMenu({ tab } = {}) {
  const keys = tab ? [tab] : Object.keys(TABS);
  const tabs = {};
  for (const key of keys) {
    const recipes = await CoachRecipe.find(sazon.inCategories(TABS[key].categories)).lean();
    const published = recipes.filter((r) => r.status === 'published').sort(menuOrder);
    const drafts = recipes.filter((r) => r.status !== 'published')
      .sort((a, b) => a.name.localeCompare(b.name));
    tabs[key] = {
      label: TABS[key].label,
      categories: TABS[key].categories,
      onMenu: await Promise.all(published.map((r, i) => menuRow(r, i + 1))),
      draftsOffMenu: await Promise.all(drafts.map((r) => menuRow(r, null))),
    };
  }
  return {
    tabs,
    note: 'onMenu is exactly what clients see, in client order. Base macros are Diana\'s unscaled recipe; each client\'s portions are scaled to their own meal budget. Drafts are invisible to clients.',
  };
}

async function searchFoods({ query, limit = 25 } = {}) {
  const foods = await sazon.searchCoachFoods(query || '');
  const flags = new Map((await GetSparkdFood.find({ gsId: { $in: foods.map((f) => f.foodId) } })
    .select('gsId nutritionIncomplete missingNutritionFields').lean()).map((f) => [f.gsId, f]));
  const out = foods.map((f) => {
    const flag = flags.get(f.foodId);
    if (!flag?.nutritionIncomplete) return f;
    const missing = flag.missingNutritionFields || [];
    return { ...f, ...Object.fromEntries(missing.map((k) => [k, null])),
      nutritionIncomplete: true, missingNutritionFields: missing };
  });
  return { foods: out.slice(0, limit), count: Math.min(out.length, limit), truncated: out.length > limit };
}

async function getFood({ foodId }) {
  const f = await GetSparkdFood.findOne({ gsId: foodId }).lean();
  if (!f) {
    throw new ToolError('not_found',
      `Food not found: ${foodId}. Use search_foods for a real foodId, or ${CREATE_INGREDIENT_TOOL} if the food is not in the database yet.`,
      { field: 'foodId', id: String(foodId) });
  }
  return {
    foodId: f.gsId, name: f.name, brand: f.brand || '', aliases: f.aliases || [],
    ...Object.fromEntries(['calories', 'protein', 'carbs', 'fat']
      .map((k) => [k, (f.missingNutritionFields || []).includes(k) ? null : f[k]])),
    nutritionIncomplete: f.nutritionIncomplete === true,
    ...((f.missingNutritionFields || []).length ? { missingNutritionFields: f.missingNutritionFields } : {}),
    fiber: f.fiber || 0, servingSize: f.servingSize, servingUnit: f.servingUnit,
    servingNote: f.servingNote || '', isActive: f.isActive !== false,
    note: 'Macros are per servingSize in servingUnit. Recipe ingredient amounts use this unit.',
  };
}

/**
 * Every ingredient problem at once (missing food, inactive food, bad
 * amount), each with the fix and the MCP tool that does it — Claude should
 * never need one round trip per broken ingredient, and never a control
 * panel. Stricter than the panel in one way: inactive foods cannot enter
 * a recipe through MCP.
 */
async function ingredientProblems(ingredients) {
  if (!ingredients?.length) {
    return [{ problem: 'The recipe has no ingredients.', fix: 'Add at least one ingredient with update_recipe (foodIds from search_foods).' }];
  }
  const foods = await GetSparkdFood.find({ gsId: { $in: ingredients.map((i) => i.foodId) } }).lean();
  const byId = new Map(foods.map((f) => [f.gsId, f]));
  const problems = [];
  ingredients.forEach((ing, index) => {
    const food = byId.get(ing.foodId);
    // A coach logger snapshot is its own nutrition source; no food row
    // (or an inactive one) is not a problem for that ingredient.
    if (ing.snapshot?.name && Number(ing.snapshot.servingSize) > 0) {
      if (!Number.isFinite(Number(ing.amount)) || Number(ing.amount) <= 0) {
        problems.push({ index, foodId: ing.foodId, field: `ingredients[${index}].amount`,
          problem: `ingredients[${index}] "${ing.snapshot.name}" needs a positive amount (got ${ing.amount}).`,
          fix: `Set amount in ${ing.snapshot.servingUnit}.` });
      }
      return;
    }
    if (!food) {
      problems.push({
        index, foodId: ing.foodId, field: `ingredients[${index}].foodId`,
        problem: `ingredients[${index}].foodId "${ing.foodId}" is not in the food database.`,
        fix: `search_foods and pick a real foodId — do not invent one. If the food genuinely is not there, add it with ${CREATE_INGREDIENT_TOOL}, then retry.`,
      });
      return;
    }
    if (food.isActive === false) {
      problems.push({
        index, foodId: ing.foodId, field: `ingredients[${index}].foodId`,
        problem: `ingredients[${index}] "${food.name}" (${ing.foodId}) is inactive in the food database and cannot be used.`,
        fix: `Swap it for an active equivalent from search_foods, or add the food fresh with ${CREATE_INGREDIENT_TOOL}.`,
      });
    }
    if (!Number.isFinite(Number(ing.amount)) || Number(ing.amount) <= 0) {
      problems.push({
        index, foodId: ing.foodId, field: `ingredients[${index}].amount`,
        problem: `ingredients[${index}] "${food.name}" needs a positive amount (got ${ing.amount}).`,
        fix: `Set amount in the food's servingUnit (${food.servingUnit}; one serving is ${food.servingSize} ${food.servingUnit}).`,
      });
    }
  });
  return problems;
}

async function assertIngredients(ingredients) {
  const problems = await ingredientProblems(ingredients);
  if (problems.length) {
    throw invalid(
      problems.map((p) => `${p.problem} ${p.fix}`).join(' '),
      { field: problems[0].field, foodId: problems[0].foodId, problems }
    );
  }
}
function recipeWarnings(recipe) {
  const warnings = [];
  const tags = new Set(recipe.ingredients.map((i) => i.tag));
  for (const tag of ['protein', 'carb', 'fat']) {
    if (!tags.has(tag)) {
      warnings.push(`No ${tag}-tagged ingredient: scaling cannot adjust ${tag === 'carb' ? 'carbs' : tag} independently for a client's budget.`);
    }
  }
  const seen = new Set();
  for (const ing of recipe.ingredients) {
    if (seen.has(ing.foodId)) warnings.push(`Food ${ing.foodId} appears more than once — usually one combined amount is clearer.`);
    seen.add(ing.foodId);
  }
  if (!recipe.instructions?.length) warnings.push('No instructions yet.');
  return warnings;
}

const EXAMPLE_TARGETS = { calories: 1800, protein: 150, carbs: 170, fat: 58 };
const EXAMPLE_COUNTS = { breakfast: 1, lunch: 1, dinner: 1, snack: 1 };

/**
 * Full validation without writing: service body validation + food resolution
 * + a real scaling preview, plus server-computed base macros.
 */
async function validateRecipe({ recipe, targets, mealCounts }) {
  await assertIngredients(recipe.ingredients);
  let preview;
  try {
    preview = await sazon.previewRecipe({
      recipe,
      targets: targets || EXAMPLE_TARGETS,
      mealCounts: mealCounts || EXAMPLE_COUNTS,
      slotType: recipe.category,
    });
  } catch (err) {
    throw toToolError(err) || err;
  }
  // Base macros via the app serializer on the (already validated) input.
  const base = await sazon.serializeCoachRecipe({ ...recipe, status: 'draft', ingredients: recipe.ingredients });
  const { id, photoUrl, createdAt, updatedAt, status, ...clean } = base;
  return {
    valid: true,
    recipe: clean,
    baseMacros: base.macros,
    warnings: [...recipeWarnings(recipe),
      ...(await ingredientsSvc.validateCompleteness(recipe.ingredients.map((i) => i.foodId)))
        .ingredients.flatMap((i) => i.issues.map((x) => `${i.name || i.foodId}: ${x}`))],
    scalingPreview: {
      forTargets: targets || EXAMPLE_TARGETS,
      forMealCounts: mealCounts || EXAMPLE_COUNTS,
      slotType: recipe.category,
      budget: preview.budget,
      scaledMacros: preview.scaled.macros,
      fit: preview.scaled.fit,
      scaledIngredients: preview.scaled.ingredients,
    },
    bounds: `Scalable ingredients move between ${SCALE_MIN}x and ${SCALE_MAX}x Diana's base amount; fixed produce/toppings and alcohol pours never move; fixed seasonings and liquids scale sublinearly with the portion so a small portion is not triple-salted or drowned.`,
  };
}

async function rawById(id) {
  try {
    return await sazon.getCoachRecipe(id);
  } catch (err) {
    if (err?.statusCode === 404) {
      throw new ToolError('not_found',
        `Recipe not found: ${id}. Find the real id with get_menu or list_recipes — do not invent one.`,
        { field: 'recipeId', id: String(id) });
    }
    throw toToolError(err) || err;
  }
}

/**
 * "The Korean sliders" should just work: resolve a recipe by id OR name.
 * An exact name wins; otherwise only a clear fuzzy winner, and ambiguity
 * comes back as a short list to pick from — never a guess between dishes.
 */
async function findRecipe({ recipeId, name } = {}, { status = null } = {}) {
  if (recipeId) return rawById(recipeId);
  if (!String(name || '').trim()) {
    throw invalid('Give recipeId or name (the dish as Diana calls it, e.g. "Korean BBQ Chicken Sliders").', { field: 'name' });
  }
  const all = await CoachRecipe.find(status ? { status } : {}).lean();
  const key = (t) => tokensOf(t).join(' ');
  const exact = all.filter((r) => key(r.name) === key(name));
  const row = (r) => ({ recipeId: String(r._id), name: r.name, category: r.category, status: r.status });
  if (exact.length === 1) return exact[0];
  const scored = (exact.length ? exact.map((r) => ({ food: r, score: 100 }))
    : all.map((r) => ({ food: r, ...scoreFood(tokensOf(name), r) })).filter((x) => x.score >= 45)
      .sort((a, b) => b.score - a.score || a.food.name.localeCompare(b.food.name)));
  const [top, second] = scored;
  if (top && ((top.score >= 65 && (!second || top.score - second.score >= 10)) || (!second && top.score >= 55))) return top.food;
  if (scored.length) {
    throw new ToolError('ambiguous',
      `"${name}" could be ${scored.slice(0, 5).map((x) => `"${x.food.name}" (${x.food.status})`).join(', ')}. `
      + 'Ask Diana which one, then call again with that recipeId.',
      { field: 'name', candidates: scored.slice(0, 5).map((x) => row(x.food)) });
  }
  throw new ToolError('not_found',
    `No ${status ? `${status} ` : ''}recipe matches "${name}". Check get_menu / list_recipes for the name Diana used.`,
    { field: 'name' });
}

async function getRecipe({ recipeId, name }) {
  return present(await findRecipe({ recipeId, name }));
}

async function listRecipes({ status, category, query, limit = 100 } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (category) filter.category = category;
  if (query) filter.name = new RegExp(String(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const total = await CoachRecipe.countDocuments(filter);
  const recipes = (await CoachRecipe.find(filter).lean()).sort(menuOrder).slice(0, limit);
  return {
    recipes: await Promise.all(recipes.map((r) => menuRow(r, null))),
    total,
    truncated: total > recipes.length,
  };
}

/**
 * Create one recipe. Default (Jake, 2026-12-13): a complete dish is
 * published at the top of its category; an incomplete label drafts it with
 * the missing fields named and publishes it when the label completes.
 * draft=true is the EXPLICIT draft (create_recipe_draft, publish=false, a
 * partial recipe). With an externalId this is idempotent: a rerun returns
 * the existing recipe unchanged — use update_recipe to change it on purpose.
 */
async function createRecipe(actingCoachId, { recipe, externalId, draft = false }) {
  const coachId = await menuOwnerIdOr(actingCoachId); // Diana's menu, whoever administers
  if (externalId) {
    const existing = await CoachRecipe.findOne({ coachId, externalId }).lean();
    if (existing) return { created: false, existing: true, recipe: await present(existing) };
  }
  await assertIngredients(recipe.ingredients);
  let created;
  try {
    created = await sazon.createCoachRecipe(coachId, { ...recipe, ...(draft ? { status: 'draft' } : {}) });
  } catch (err) {
    throw toToolError(err) || err;
  }
  if (externalId) {
    try {
      await CoachRecipe.updateOne({ _id: created.id }, { $set: { externalId } });
    } catch (err) {
      if (err.code === 11000) {
        // Lost an import race: drop the copy we just made, keep the winner.
        await CoachRecipe.deleteOne({ _id: created.id });
        const existing = await CoachRecipe.findOne({ coachId, externalId }).lean();
        return { created: false, existing: true, recipe: await present(existing) };
      }
      throw err;
    }
  }
  const out = await present(await CoachRecipe.findById(created.id).lean());
  return {
    created: true,
    recipe: out,
    warnings: [...recipeWarnings(recipe), ...incompleteWarnings(out.incompleteFoods)],
    ...(created.publishBlockedReason ? { publishBlockedReason: created.publishBlockedReason } : {}),
    note: out.status === 'published'
      ? `On everyone's menu now, at the top of ${TABS[tabForCategory(out.category)].label}. Add a photo with ${PHOTO_TOOL} if Diana has one; unpublish_recipe takes it off.`
      : created.publishBlockedReason
        ? `${created.publishBlockedReason} Complete it with update_food — no separate publish step is needed.`
        : `Draft — clients cannot see it. Add a photo with ${PHOTO_TOOL} if wanted, then publish_recipe (or replace_recipe if it takes a live dish's place).`,
  };
}

const createRecipeDraft = (coachId, args) => createRecipe(coachId, { ...args, draft: true });

/**
 * Partial spec edit by id or name: any recipe field (serving, category,
 * instructions, times, ingredients by foodId/name/inline food) plus
 * ingredientPackages to fix a store pack without resending the recipe.
 */
async function updateRecipe(coachId, { recipeId, name, patch }) {
  const before = await findRecipe({ recipeId, name });
  const { ingredientPackages, ...fields } = patch || {};
  if (fields.ingredients) {
    const { resolved, unresolved } = await resolveIngredients(fields.ingredients, coachId);
    if (unresolved.length) {
      throw invalid(
        `Recipe unchanged: ${unresolved.length} ingredient(s) need a decision — `
        + unresolved.map((u) => `${u.problem} ${u.nextStep}`).join(' '),
        { field: 'patch.ingredients', unresolvedIngredients: unresolved });
    }
    fields.ingredients = resolved.map((r) => ({ foodId: r.foodId, amount: r.amount, tag: r.tag }));
  }
  if (Object.keys(fields).length) {
    try {
      await sazon.updateCoachRecipe(String(before._id), fields); // status/externalId are not in the schema
    } catch (err) {
      throw toToolError(err) || err;
    }
  }
  const packageResults = [];
  for (const entry of ingredientPackages || []) {
    let foodId = entry.foodId;
    if (!foodId) {
      const current = await CoachRecipe.findById(before._id).lean();
      const foods = await GetSparkdFood.find({ gsId: { $in: current.ingredients.map((i) => i.foodId) } }).lean();
      const match = foods.find((f) => tokensOf(f.name).join(' ') === tokensOf(entry.name).join(' '))
        || foods.filter((f) => scoreFood(tokensOf(entry.name), f).score >= 65)[0];
      if (!match) throw invalid(`ingredientPackages: "${entry.name}" is not an ingredient of "${before.name}". Use its foodId from get_recipe.`, { field: 'patch.ingredientPackages' });
      foodId = match.gsId;
    }
    packageResults.push(await foodsSvc.createIngredient(coachId, { foodId, catalog: { packages: entry.packages } }));
  }
  const after = await CoachRecipe.findById(before._id).lean();
  const recipe = await present(after);
  return {
    recipe,
    ...(packageResults.length ? { packagesUpdated: packageResults.map((r) => ({ foodId: r.foodId, completeness: r.completeness })) } : {}),
    warnings: [...recipeWarnings(after), ...incompleteWarnings(recipe.incompleteFoods)],
    note: after.status === 'published' && before.status !== 'published'
      ? `That edit completed it, so it is on everyone's menu now, at the top of ${TABS[tabForCategory(after.category)].label}.`
      : before.status === 'published'
        ? 'This recipe is ON the menu, so the edit is live for clients choosing it from now on. Days clients already planned keep their snapshot.'
        : 'Draft updated; clients still cannot see it.',
  };
}

async function previewScaling({ recipeId, recipe, targets, mealCounts, slotType }) {
  if (!recipeId && !recipe) throw invalid('Give either recipeId (an existing recipe) or recipe (inline, unsaved).', { field: 'recipeId' });
  if (recipeId && recipe) throw invalid('Give recipeId or recipe, not both.', { field: 'recipe' });
  if (recipe) await assertIngredients(recipe.ingredients);
  const category = recipe ? recipe.category : (await rawById(recipeId)).category;
  try {
    const out = await sazon.previewRecipe({
      recipeId, recipe,
      targets: targets || EXAMPLE_TARGETS,
      mealCounts: mealCounts || EXAMPLE_COUNTS,
      slotType: slotType || category,
    });
    return {
      forTargets: targets || EXAMPLE_TARGETS,
      forMealCounts: mealCounts || EXAMPLE_COUNTS,
      slotType: slotType || category,
      ...out,
      note: 'Representative slot budget for those targets. A real client\'s budget also depends on what else they ate that day.',
    };
  } catch (err) {
    throw toToolError(err) || err;
  }
}

/** Why a recipe cannot go on the menu yet: [] = publishable. Foods may
 * have been removed/deactivated since the draft was written, so this
 * re-checks every ingredient and runs a real scaling preview. */
async function publishProblems(raw) {
  if (raw.coachPersonal && !(await isMenuOwner(raw.coachId))) {
    return [{ problem: 'That is a personal recipe, not the menu coach\'s.',
      fix: 'Personal food stays private; create the dish as a menu recipe if Diana wants it on her menu.' }];
  }
  const problems = await ingredientProblems(raw.ingredients);
  if (problems.length) return problems;
  const incomplete = await incompleteFoods(raw.ingredients);
  if (incomplete.length) {
    return incomplete.map((f) => ({
      foodId: f.foodId,
      problem: `"${f.name}" has an incomplete label (missing ${f.missing.join(', ')}), so this recipe's macros are not real yet.`,
      fix: `Complete it with update_food (foodId "${f.foodId}") from lookup_branded_food or Diana's label, then publish. The draft and photo are kept as they are.`,
    }));
  }
  try {
    await sazon.previewRecipe({
      recipeId: String(raw._id), targets: EXAMPLE_TARGETS,
      mealCounts: EXAMPLE_COUNTS, slotType: raw.category,
    });
  } catch (err) {
    const toolErr = toToolError(err);
    if (!toolErr) throw err;
    return [{ problem: `Scaling preview failed: ${toolErr.message}`, fix: 'Correct the recipe with update_recipe, then publish again.' }];
  }
  return [];
}

async function assertPublishable(raw) {
  const problems = await publishProblems(raw);
  if (problems.length) {
    throw invalid(
      `"${raw.name}" cannot go on the menu yet — nothing was published. `
      + problems.map((p) => `${p.problem} ${p.fix}`).join(' '),
      { recipeId: String(raw._id), problems }
    );
  }
}

async function setPublished(raw, published) {
  if (published) await assertPublishable(raw);
  await CoachRecipe.updateOne({ _id: raw._id }, { $set: published
    ? { status: 'published', publishWhenComplete: false,
        ...(raw.status === 'published' ? {} : { menuTopAt: sazon.nextMenuTopAt(), sortOrder: null }) }
    : { status: 'draft', publishWhenComplete: false, menuTopAt: null } });
  return CoachRecipe.findById(raw._id).lean();
}

async function publishRecipe({ recipeId, name }) {
  const raw = await findRecipe({ recipeId, name });
  const after = await setPublished(raw, true);
  return {
    recipe: await present(after),
    wasAlreadyOnMenu: raw.status === 'published',
    warnings: recipeWarnings(after),
    note: `On the ${TABS[tabForCategory(after.category)].label} menu now${raw.status === 'published' ? '' : ', at the top'}${sazon.photoUrlFor(after) ? '' : ` (no photo yet — add one with ${PHOTO_TOOL}; clients see the dish either way)`}.`,
  };
}

async function unpublishRecipe({ recipeId, name }) {
  const raw = await findRecipe({ recipeId, name });
  const after = await setPublished(raw, false);
  return {
    recipe: await present(after),
    wasOnMenu: raw.status === 'published',
    note: 'Off the menu. The recipe is kept as a draft and days clients already planned keep their snapshot — nothing was deleted.',
  };
}

/**
 * Reorder one client tab. Listed recipes go first in the given order; any
 * published recipe in the tab that was not listed keeps its relative order
 * after them. Drafts cannot be ordered (publish first).
 */
async function reorderMenu({ tab, recipeIds }) {
  if (new Set(recipeIds).size !== recipeIds.length) {
    throw invalid('recipeIds contains a duplicate.', { field: 'recipeIds' });
  }
  const published = (await CoachRecipe.find({
    status: 'published', ...sazon.inCategories(TABS[tab].categories),
  }).lean()).sort(menuOrder);
  const byId = new Map(published.map((r) => [String(r._id), r]));
  for (const [index, id] of recipeIds.entries()) {
    if (!byId.has(String(id))) {
      const raw = await CoachRecipe.findById(id).lean().catch(() => null);
      throw invalid(
        raw
          ? `recipeIds[${index}] "${raw.name}" is ${raw.status === 'published' ? `in the ${TABS[tabForCategory(raw.category)].label} tab — reorder that tab, or drop it from this list` : `a draft — publish_recipe it first, or drop it from this list`}, not on the ${TABS[tab].label} menu.`
          : `recipeIds[${index}] ${id} is not a recipe. Get real ids from get_menu.`,
        { field: `recipeIds[${index}]`, recipeId: String(id) }
      );
    }
  }
  const listed = recipeIds.map((id) => byId.get(String(id)));
  const rest = published.filter((r) => !recipeIds.map(String).includes(String(r._id)));
  const ordered = [...listed, ...rest];
  await CoachRecipe.bulkWrite(ordered.map((r, i) => ({
    // Her explicit order wins over new-at-top for this tab, from now on.
    updateOne: { filter: { _id: r._id }, update: { $set: { sortOrder: (i + 1) * 10, menuTopAt: null } } },
  })));
  return getMenu({ tab });
}

/**
 * Bulk menu change with a preview. dryRun (the default) reports exactly
 * what would go on/off the menu and any problem, writing nothing.
 */
async function updateMenu({ publishRecipeIds = [], unpublishRecipeIds = [], dryRun = true }) {
  if (!publishRecipeIds.length && !unpublishRecipeIds.length) {
    throw invalid('Give at least one of publishRecipeIds or unpublishRecipeIds.', { field: 'publishRecipeIds' });
  }
  const overlap = publishRecipeIds.filter((id) => unpublishRecipeIds.map(String).includes(String(id)));
  if (overlap.length) throw invalid(`Recipe ${overlap[0]} is in both lists.`, { field: 'unpublishRecipeIds' });

  const plan = [];
  for (const [ids, action] of [[publishRecipeIds, 'publish'], [unpublishRecipeIds, 'unpublish']]) {
    for (const id of ids) {
      try {
        const raw = await rawById(id);
        if (action === 'publish') {
          const problems = await publishProblems(raw);
          if (problems.length) throw invalid(problems.map((x) => `${x.problem} ${x.fix}`).join(' '), { problems });
        }
        plan.push({
          action, recipeId: String(raw._id), name: raw.name, category: raw.category,
          tab: tabForCategory(raw.category),
          change: (action === 'publish') === (raw.status === 'published') ? 'no change (already there)' : action === 'publish' ? 'goes on the menu' : 'comes off the menu (kept as draft)',
          raw,
        });
      } catch (err) {
        const toolErr = toToolError(err);
        if (!toolErr) throw err;
        plan.push({ action, recipeId: String(id), ...errorPayload(toolErr) });
      }
    }
  }
  const errors = plan.filter((p) => p.error);
  const view = plan.map(({ raw, ...p }) => p);
  if (dryRun) {
    return { dryRun: true, applied: false, changes: view, errorCount: errors.length,
      note: 'Nothing was written. Call again with dryRun=false to apply.' };
  }
  if (errors.length) {
    return { dryRun: false, applied: false, changes: view, errorCount: errors.length,
      note: 'Nothing was applied because at least one recipe has a problem — fix it and rerun, so the menu never half-changes.' };
  }
  for (const p of plan) await setPublished(p.raw, p.action === 'publish');
  return { dryRun: false, applied: true, changes: view, errorCount: 0, menu: (await getMenu({})).tabs };
}

/**
 * Bulk import, idempotent by externalId. Complete dishes go straight on
 * the menu (newest first, so the last in the batch leads its category);
 * an incomplete label drafts that one dish with the missing fields named,
 * and draft=true keeps a whole batch off the menu on purpose. Per-item
 * results: one bad recipe never blocks the rest, a rerun creates no
 * duplicates. dryRun validates everything and writes nothing.
 */
async function importRecipes(actingCoachId, { recipes, dryRun = false, draft = false }) {
  const coachId = await menuOwnerIdOr(actingCoachId);
  const results = [];
  for (const [index, item] of recipes.entries()) {
    try {
      if (dryRun) {
        const existing = await CoachRecipe.findOne({ coachId, externalId: item.externalId }).lean();
        if (existing) {
          results.push({ index, externalId: item.externalId, status: 'existing', recipeId: String(existing._id), name: existing.name });
        } else {
          const v = await validateRecipe({ recipe: item.recipe });
          const incomplete = draft ? [] : await incompleteFoods(item.recipe.ingredients);
          results.push({ index, externalId: item.externalId,
            status: draft || incomplete.length ? 'would_create_draft' : 'would_publish',
            name: item.recipe.name, baseMacros: v.baseMacros, warnings: v.warnings,
            ...(incomplete.length ? { incompleteFoods: incomplete } : {}) });
        }
      } else {
        const out = await createRecipe(coachId, { ...item, draft });
        results.push({
          index, externalId: item.externalId,
          status: !out.created ? 'existing' : out.recipe.status === 'published' ? 'created_published' : 'created_draft',
          recipeId: out.recipe.id, name: out.recipe.name,
          recipeStatus: out.recipe.status, baseMacros: out.recipe.macros,
          ...(out.publishBlockedReason ? { publishBlockedReason: out.publishBlockedReason } : {}),
          ...(out.warnings ? { warnings: out.warnings } : {}),
        });
      }
    } catch (err) {
      const toolErr = toToolError(err);
      if (!toolErr) throw err;
      results.push({ index, externalId: item.externalId, status: 'error', ...errorPayload(toolErr) });
    }
  }
  const count = (st) => results.filter((r) => r.status === st).length;
  return {
    dryRun,
    summary: {
      total: results.length,
      createdPublished: count('created_published'),
      createdDrafts: count('created_draft'),
      wouldPublish: count('would_publish'),
      wouldCreateDrafts: count('would_create_draft'),
      existing: count('existing'),
      errors: count('error'),
    },
    results,
    note: dryRun
      ? 'Nothing was written. Complete dishes would go straight on the menu at the top of their category unless draft=true.'
      : draft
        ? 'Everything imported is a DRAFT, invisible to clients, as asked. Publish with update_menu (preview first) or publish_recipe.'
        : 'Complete dishes are on the menu now, newest first in their category. Any draft above names the incomplete label holding it back and publishes itself when that label completes.',
  };
}

// ── Lifecycle: replace / duplicate / delete a draft ─────────────────────────

/** Compact row + tab/eligibility, safe even when a recipe's foods are gone. */
async function lifecycleRow(raw) {
  return {
    ...(await menuRow(raw, null)),
    tab: tabForCategory(raw.category),
    eligibleCategories: sazon.eligibleOf(raw),
  };
}

/** Client records pointing at a recipe. Day plans are self-contained
 * snapshots (name, macros, scaled ingredients); planner selections to an
 * off-menu recipe show as unavailable and are not shopped (planner.js). */
async function referenceCounts(raw) {
  const [dayPlanSnapshots, plannerSelections, plannerRecents] = await Promise.all([
    SazonDayPlan.countDocuments({ 'selections.recipeId': raw._id }),
    SazonPlanner.countDocuments({ 'selections.recipeId': raw._id }),
    SazonPlanner.countDocuments({ 'recent.recipeId': raw._id }),
  ]);
  return { dayPlanSnapshots, plannerSelections, plannerRecents };
}

const changedUnderUs = (raw, tool) => new ToolError('conflict',
  `"${raw.name}" changed while this was running, so ${tool} stopped rather than guess. Check get_menu and call it again.`,
  { recipeId: String(raw._id) });

/**
 * Diana's "yes, replace it" in one tool: publish the new dish, take the old
 * one off the menu (kept as a draft, never deleted), optionally in the old
 * dish's menu position. dryRun (the default) previews both dishes, the
 * position, client impact and every problem, writing nothing. Applying
 * re-loads and re-validates from scratch — a stale preview is never trusted.
 *
 * Deliberately NOT done: the new recipe's category is never rewritten to
 * the old one's (she created it in a category on purpose; a cross-tab
 * replace with keepMenuPosition is a problem to fix, not a silent move),
 * the photo is never carried over (different dish, and a shared GridFS
 * file dies when either recipe's photo is replaced/deleted), day-plan
 * snapshots are untouched, and clients' grocery planners are not silently
 * repointed at a different dish — their count is reported instead.
 */
async function replaceRecipe({ newRecipeId, oldRecipeId, dryRun = true, keepMenuPosition = true }) {
  if (String(newRecipeId) === String(oldRecipeId)) {
    throw invalid('newRecipeId and oldRecipeId are the same recipe. Give the draft that goes on and the live dish that comes off (ids from get_menu).',
      { field: 'oldRecipeId' });
  }
  const next = await rawById(newRecipeId);
  const old = await rawById(oldRecipeId);
  const newTab = tabForCategory(next.category);
  const oldTab = tabForCategory(old.category);
  const problems = [];
  const warnings = [];

  if (old.status !== 'published') {
    problems.push({
      recipeId: String(old._id),
      problem: `"${old.name}" is a draft, so there is nothing to take off the menu.`,
      fix: `If Diana just wants the new dish live, publish_recipe ${next._id}. If the ids are wrong, get the live dish's id from get_menu.`,
    });
  }
  problems.push(...(await publishProblems(next)).map((p) => ({ recipeId: String(next._id), ...p })));
  if (newTab !== oldTab) {
    const cross = {
      problem: `"${next.name}" is in the ${TABS[newTab].label} tab and "${old.name}" is in ${TABS[oldTab].label}; a menu position does not carry across tabs.`,
      fix: `If the new dish belongs in ${TABS[oldTab].label}, move it first with update_recipe (category). If replacing across tabs is really intended, call again with keepMenuPosition=false.`,
    };
    if (keepMenuPosition) problems.push(cross);
    else warnings.push(`${cross.problem} Replacing across tabs anyway, as asked.`);
  } else if (sazon.eligibleOf(next).slice().sort().join() !== sazon.eligibleOf(old).slice().sort().join()) {
    warnings.push(`Slot eligibility changes: "${old.name}" filled ${sazon.eligibleOf(old).join('/')}, "${next.name}" fills ${sazon.eligibleOf(next).join('/')}. Adjust with update_recipe (eligibleCategories) if that is not intended.`);
  }
  if (next.status === 'published') warnings.push(`"${next.name}" is already on the menu; replacing only takes "${old.name}" off${keepMenuPosition ? ' and moves the new dish into its position' : ''}.`);
  if (!sazon.photoUrlFor(next)) warnings.push(`"${next.name}" has no photo — add one with ${PHOTO_TOOL}. The old dish's photo is not carried over.`);
  warnings.push(...recipeWarnings(next));

  const carry = Boolean(keepMenuPosition && newTab === oldTab && old.sortOrder != null);
  const position = {
    keepMenuPosition,
    carriedSortOrder: carry ? old.sortOrder : null,
    note: carry
      ? `The new dish takes sortOrder ${old.sortOrder} in ${TABS[newTab].label}; the old dish's position is cleared so a later republish does not tie with it.`
      : !keepMenuPosition ? 'Positions left as they are.'
        : newTab !== oldTab ? 'No position carried across tabs.'
          : `"${old.name}" had no explicit menu position (alphabetical tail), so there is nothing to carry; reorder_menu can place the new dish.`,
  };
  const impact = {
    ...(await referenceCounts(old)),
    note: 'Day-plan snapshots keep the old dish exactly as clients chose it. Planner selections of the old dish will show as no longer on the menu and will not be shopped; they are not repointed at the new dish.',
  };
  const base = {
    dryRun, canApply: !problems.length, problems, warnings, position, impact,
    newRecipe: await lifecycleRow(next), oldRecipe: await lifecycleRow(old),
  };
  if (dryRun) {
    return { ...base, applied: false,
      applyMethod: 'One Mongo transaction where the deployment supports it (replica set); otherwise publish-new-then-unpublish-old with a rollback attempt, so the menu briefly has both dishes, never neither.',
      note: problems.length
        ? 'Nothing was written, and this cannot be applied until the problems are fixed.'
        : `Nothing was written. Show Diana this preview; when she agrees, call replace_recipe again with dryRun=false. "${old.name}" stays as a draft — nothing is deleted.` };
  }
  if (problems.length) {
    return { ...base, applied: false,
      note: 'Nothing was applied because of the problems above — fix them and rerun, so the menu never half-changes.' };
  }

  const newSet = { status: 'published', publishWhenComplete: false,
    ...(carry ? { sortOrder: old.sortOrder, menuTopAt: null }
      : next.status === 'published' ? {} : { menuTopAt: sazon.nextMenuTopAt(), sortOrder: null }) };
  const oldSet = { status: 'draft', publishWhenComplete: false, menuTopAt: null, ...(carry ? { sortOrder: null } : {}) };
  // Status-guarded writes: a concurrent publish/unpublish loses cleanly
  // instead of being overwritten.
  const write = async (raw, set, session) => (await CoachRecipe.updateOne(
    { _id: raw._id, status: raw.status }, { $set: set }, session ? { session } : {}
  )).matchedCount;

  let applyMethod = 'transaction';
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      if (!await write(next, newSet, session)) throw changedUnderUs(next, 'replace_recipe');
      if (!await write(old, oldSet, session)) throw changedUnderUs(old, 'replace_recipe');
    });
  } catch (err) {
    const unsupported = err?.code === 20
      || /Transaction numbers are only allowed|transactions are not supported|replica set member or mongos/i.test(err?.message || '');
    if (!unsupported) throw err;
    // Standalone Mongo (local/tests): the transaction wrote nothing. Publish
    // the new dish first, then unpublish the old; on any failure of the
    // second write, put the new dish back exactly as it was.
    applyMethod = 'ordered_publish_then_unpublish_with_rollback';
    if (!await write(next, newSet)) throw changedUnderUs(next, 'replace_recipe');
    let secondError = null;
    try {
      if (!await write(old, oldSet)) secondError = changedUnderUs(old, 'replace_recipe');
    } catch (e) { secondError = e; }
    if (secondError) {
      const rolledBack = await CoachRecipe.updateOne(
        { _id: next._id }, { $set: { status: next.status, sortOrder: next.sortOrder ?? null, menuTopAt: next.menuTopAt ?? null, publishWhenComplete: Boolean(next.publishWhenComplete) } }
      ).then((r) => r.matchedCount > 0).catch(() => false);
      if (!rolledBack) {
        throw new ToolError('partial_failure',
          `"${next.name}" was published but "${old.name}" could not be taken off and the rollback also failed, so both may be on the menu. Check get_menu, then unpublish_recipe ${old._id} to finish the replace.`,
          { newRecipeId: String(next._id), oldRecipeId: String(old._id) });
      }
      if (secondError instanceof ToolError) throw secondError;
      throw new ToolError('replace_failed',
        `Replacing failed (${secondError.message}); "${next.name}" was put back as it was and the menu is unchanged. Try replace_recipe again.`,
        { newRecipeId: String(next._id), oldRecipeId: String(old._id) });
    }
  } finally {
    await session.endSession().catch(() => {});
  }

  const menus = { [newTab]: (await getMenu({ tab: newTab })).tabs[newTab] };
  if (oldTab !== newTab) menus[oldTab] = (await getMenu({ tab: oldTab })).tabs[oldTab];
  return {
    ...base, applied: true, applyMethod,
    newRecipe: await lifecycleRow(await CoachRecipe.findById(next._id).lean()),
    oldRecipe: await lifecycleRow(await CoachRecipe.findById(old._id).lean()),
    menus,
    note: `"${next.name}" is on the ${TABS[newTab].label} menu and "${old.name}" is off it, kept as a draft (delete_draft_recipe can remove it for good if Diana wants). Days clients already planned keep their snapshot.`,
  };
}

/**
 * Draft copy of any recipe — the safe way to rework a live dish. Content is
 * copied whole (ingredient provenance, scale bounds, purchase forms,
 * servings, eligibility), so scaling and groceries behave identically.
 * NOT copied: status (always draft), sortOrder, externalId (unique, and it
 * keys the static book photo), the book provenance (source/statedMacros/
 * variance/reviewFlags — the copy is Diana's derivative, not the printed
 * recipe), and the photo. A photo is never shared by reference: replacing
 * or deleting either recipe deletes its GridFS file unconditionally
 * (sazonRoutes), which would break the other dish's photo.
 */
async function duplicateRecipe(actingCoachId, { recipeId, recipeName, name }) {
  const coachId = await menuOwnerIdOr(actingCoachId);
  const raw = await findRecipe({ recipeId, name: recipeName });
  let copyName = String(name || '').trim();
  if (!copyName) {
    const taken = new Set((await CoachRecipe.find({ coachId }).select('name').lean())
      .map((r) => r.name.toLowerCase()));
    copyName = `${raw.name} (copy)`;
    for (let n = 2; taken.has(copyName.toLowerCase()); n += 1) copyName = `${raw.name} (copy ${n})`;
  }
  const doc = {
    coachId, name: copyName, status: 'draft',
    externalId: null, sortOrder: null, menuTopAt: null, coachPersonal: false,
    publishWhenComplete: false, promotedFromMyRecipeId: null,
    photoFileId: null, photoContentType: null, photoIsCoachUpload: null,
  };
  for (const field of ['description', 'category', 'prepTimeMinutes', 'cookTimeMinutes',
    'instructions', 'ingredients', 'eligibleCategories', 'tags', 'alcohol',
    'servingsMade', 'servingDefinition', 'unquantifiedIngredients']) {
    if (raw[field] !== undefined) doc[field] = raw[field];
  }
  const created = await CoachRecipe.create(doc);
  const copy = await CoachRecipe.findById(created._id).lean();
  const problems = await publishProblems(copy);
  let recipe;
  try { recipe = await present(copy); } catch (_) { recipe = await lifecycleRow(copy); }
  return {
    recipe,
    duplicatedFrom: { id: String(raw._id), name: raw.name, status: raw.status },
    publishProblems: problems,
    warnings: recipeWarnings(copy),
    photoCopied: false,
    note: `Draft copy — clients cannot see it and "${raw.name}" is untouched. The photo was not copied (a shared photo file would break when either dish's photo changes); add one with ${PHOTO_TOOL}. Edit with update_recipe, then publish_recipe, or replace_recipe to swap it in for the original.`,
  };
}

/**
 * Delete a DRAFT for good. Published recipes are refused, and so are
 * starting-menu (book) recipes in any status: the menu seed re-creates a
 * missing book recipe on the next cold start / coach login — published, if
 * that is how the book has it — so unpublishing is the permanent way off
 * the menu for those. Client references do not block a draft delete: day
 * snapshots are self-contained, and planner selections of an off-menu
 * recipe already show as unavailable; the counts are reported, and no
 * client record is rewritten.
 */
async function deleteDraftRecipe({ recipeId, name }) {
  // By name, drafts only: "delete the sliders draft" must never land on a
  // similar live dish. A live-only match says so instead of deleting.
  let raw;
  if (!recipeId && name) {
    try { raw = await findRecipe({ name }, { status: 'draft' }); } catch (err) {
      if (err.code !== 'not_found') throw err;
      const live = await findRecipe({ name }).catch(() => null);
      if (live) {
        throw new ToolError('conflict',
          `"${live.name}" is ON the menu, not a draft, so nothing was deleted. unpublish_recipe it first if Diana really wants it gone.`,
          { recipeId: String(live._id) });
      }
      throw err;
    }
  } else raw = await rawById(recipeId);
  if (raw.externalId) {
    // Lazy: menuData pulls in the whole book JSON; only this path needs it.
    const { MENU } = require('../data/menu/menuData');
    if (MENU.some((r) => r.sourceId === raw.externalId)) {
      throw new ToolError('conflict',
        `"${raw.name}" is a starting-menu book recipe and cannot be deleted — the menu seed would re-create it on the next restart. unpublish_recipe takes it off the menu permanently, and replace_recipe swaps a new dish into its place.`,
        { recipeId: String(raw._id), externalId: raw.externalId });
    }
  }
  if (raw.status === 'published') {
    throw new ToolError('conflict',
      `"${raw.name}" is ON the ${TABS[tabForCategory(raw.category)].label} menu, so it was not deleted. If Diana is swapping in a new dish, use replace_recipe. If it should simply go, unpublish_recipe it first, then delete_draft_recipe.`,
      { recipeId: String(raw._id) });
  }
  const references = await referenceCounts(raw);
  const deleted = await CoachRecipe.findOneAndDelete({ _id: raw._id, status: 'draft' }).lean();
  if (!deleted) throw changedUnderUs(raw, 'delete_draft_recipe');

  const photo = { hadPhoto: Boolean(raw.photoFileId), gridFsFileDeleted: false };
  if (raw.photoFileId) {
    const others = await CoachRecipe.countDocuments({ photoFileId: raw.photoFileId });
    if (others) photo.note = 'Photo file kept: another recipe still references it.';
    else if (mongoose.connection.db) {
      try {
        await new GridFSBucket(mongoose.connection.db).delete(new mongoose.Types.ObjectId(raw.photoFileId));
        photo.gridFsFileDeleted = true;
      } catch (_) { photo.note = 'Recipe deleted; its photo file could not be cleaned up and is orphaned in GridFS.'; }
    }
  }
  return {
    deleted: true,
    recipe: { id: String(raw._id), name: raw.name, category: raw.category, externalId: raw.externalId || null },
    references, photo,
    note: 'Draft deleted for good. Day-plan snapshots clients already chose keep their own copy of the dish; nothing a client planned was rewritten.',
  };
}

// ── add_recipe: one call, ingredients by name or foodId ──────────────────────

const stem = (t) => (t.length > 4 && t.endsWith('ies') ? `${t.slice(0, -3)}y`
  : t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);
const tokensOf = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean).map(stem);

const UNIT_SYNONYMS = {
  gram: 'g', grams: 'g', milliliter: 'ml', milliliters: 'ml', millilitre: 'ml', millilitres: 'ml',
  ounce: 'oz', ounces: 'oz', pieces: 'piece', slices: 'slice', servings: 'serving', cloves: 'clove',
};
const canonicalUnit = (u) => {
  const k = String(u || '').trim().toLowerCase();
  return UNIT_SYNONYMS[k] || k;
};

const foodCandidate = (f) => ({
  foodId: f.gsId, name: f.name, brand: f.brand || '',
  servingSize: f.servingSize, servingUnit: f.servingUnit, servingNote: f.servingNote || '',
  macrosPerServing: { calories: f.calories, protein: f.protein, carbs: f.carbs, fat: f.fat },
});

/** Name/alias match score. Exact 100; a phrase inside a longer name ~80;
 * all query words present ~68; partial words below that. Raw vs cooked
 * variants of one food score alike ON PURPOSE — that tie is ambiguity to
 * report, never a guess, because the macros differ. */
function scoreFood(queryTokens, food) {
  const query = queryTokens.join(' ');
  let best = { score: 0, matchedBy: null };
  for (const [text, kind] of [[food.name, 'name'], ...(food.brand ? [[`${food.brand} ${food.name}`, 'brand_name']] : []), ...(food.aliases || []).map((a) => [a, 'alias'])]) {
    const tokens = tokensOf(text);
    if (!tokens.length) continue;
    const norm = tokens.join(' ');
    const extra = Math.abs(tokens.length - queryTokens.length);
    let score = 0; let matchedBy = null;
    if (norm === query) { score = 100; matchedBy = `exact_${kind}`; }
    else if (norm.includes(query) || query.includes(norm)) { score = 80 - Math.min(12, extra * 3); matchedBy = `close_${kind}`; }
    else {
      const have = new Set(tokens);
      const matched = queryTokens.filter((t) => have.has(t)).length;
      if (matched === queryTokens.length) { score = 68 - Math.min(12, extra * 3); matchedBy = `close_${kind}`; }
      else if (matched) score = Math.round(45 * (matched / queryTokens.length));
    }
    if (score > best.score) best = { score, matchedBy };
  }
  return best;
}

/**
 * Resolve [{foodId?|name?, amount, unit?, tag}] against the food database
 * in one pass. The existing coach search is substring-only ("cooked chicken
 * breast" misses "Chicken Breast, Cooked"), so like ingredients.js this
 * loads the active foods once and scores them. Auto-resolve only a clear
 * winner (score >= 65 and >= 10 ahead of the runner-up); everything else
 * comes back unresolved with candidates and the next tool.
 */
async function resolveIngredients(inputIngredients, coachId = null) {
  const ingredients = inputIngredients.map((i) => ({ ...i }));
  // Inline foods first: a missing branded item with its label (from
  // lookup_branded_food, Diana, or a screenshot) is created in this same
  // call — deduped by foods.js, pack included — not a separate round trip.
  const inlineErrors = new Map();
  for (const [index, ing] of ingredients.entries()) {
    if (!ing.food || ing.foodId) continue;
    try {
      const made = await foodsSvc.createIngredient(coachId, {
        food: { ...(ing.name ? { name: ing.name } : {}), ...ing.food },
        ...(ing.packages ? { catalog: { packages: ing.packages } } : {}),
      });
      ing.foodId = made.foodId; ing._inline = made;
    } catch (err) {
      const e = toToolError(err);
      if (!e) throw err;
      inlineErrors.set(index, e);
    }
  }
  const givenIds = ingredients.map((i) => i.foodId).filter(Boolean);
  const byId = new Map((givenIds.length
    ? await GetSparkdFood.find({ gsId: { $in: givenIds } }).lean() : []).map((f) => [f.gsId, f]));
  const pool = ingredients.some((i) => !i.foodId && i.name)
    ? await GetSparkdFood.find({ isActive: true }).lean() : [];
  const resolved = []; const unresolved = [];

  ingredients.forEach((ing, index) => {
    const input = { foodId: ing.foodId || null, name: ing.name || null, amount: ing.amount, unit: ing.unit || null, tag: ing.tag };
    const fail = (status, problem, nextStep, extra = {}) => unresolved.push({ index, input, status, problem, nextStep, ...extra });
    if (inlineErrors.has(index)) {
      const e = inlineErrors.get(index);
      return fail('invalid_inline_food', e.message, e.details?.nextStep || 'Fix the inline food and call again.');
    }
    if (!Number.isFinite(Number(ing.amount)) || Number(ing.amount) <= 0) {
      return fail('invalid_amount', `ingredients[${index}] needs a positive amount (got ${ing.amount}).`,
        'Set the base amount for one serving, in the food\'s servingUnit, and call add_recipe again.');
    }
    let food = null; let matchedBy = null;
    if (ing.foodId) {
      food = byId.get(ing.foodId); matchedBy = ing._inline ? 'inline_food' : 'foodId';
      if (!food) {
        return fail('unknown_food_id', `ingredients[${index}].foodId "${ing.foodId}" is not in the food database.`,
          `search_foods for a real foodId (never invent one), pass the ingredient by name instead, or add the food with ${CREATE_INGREDIENT_TOOL}.`);
      }
      if (food.isActive === false) {
        return fail('inactive', `ingredients[${index}] "${food.name}" (${ing.foodId}) is inactive and cannot be used.`,
          `Swap in an active equivalent from search_foods, or add the food fresh with ${CREATE_INGREDIENT_TOOL}.`, { food: foodCandidate(food) });
      }
    } else if (ing.name) {
      const queryTokens = tokensOf(ing.name);
      const scored = pool.map((f) => ({ food: f, ...scoreFood(queryTokens, f) }))
        .filter((x) => x.score >= 30)
        .sort((a, b) => b.score - a.score || a.food.name.localeCompare(b.food.name));
      const [top, second] = scored;
      if (top && top.score >= 65 && (!second || top.score - second.score >= 10)) {
        food = top.food; matchedBy = top.matchedBy;
      } else if (top && top.score >= 45) {
        return fail('ambiguous',
          `ingredients[${index}] "${ing.name}" could be more than one food (raw vs cooked and brand variants have different macros), so nothing was guessed.`,
          'Pick the right candidate with Diana and call add_recipe again with its foodId.',
          { candidates: scored.slice(0, 5).map((x) => foodCandidate(x.food)) });
      } else {
        return fail('unmatched', `ingredients[${index}] "${ing.name}" is not in the food database.`,
          `Try lookup_branded_food for its label, then call add_recipe again with that label inline as the ingredient's food (or ${CREATE_INGREDIENT_TOOL}). Not found anywhere and Diana only knows calories? Inline food with allowIncomplete=true and the serving drafts it honestly.`,
          scored.length ? { candidates: scored.slice(0, 5).map((x) => foodCandidate(x.food)) } : {});
      }
    } else {
      return fail('missing_reference', `ingredients[${index}] has neither foodId nor name.`,
        'Give a foodId from search_foods or the ingredient name as Diana wrote it.');
    }
    if (ing.unit && canonicalUnit(ing.unit) !== canonicalUnit(food.servingUnit)) {
      return fail('unit_mismatch',
        `ingredients[${index}] "${food.name}" is measured in ${food.servingUnit} (one serving ${food.servingSize} ${food.servingUnit}${food.servingNote ? `, ${food.servingNote}` : ''}), but amount ${ing.amount} was given in ${ing.unit}. Amounts are never silently converted.`,
        `Convert the amount to ${food.servingUnit} yourself and call add_recipe again (get_food ${food.gsId} has the serving detail), or drop unit if the amount is already in ${food.servingUnit}.`,
        { food: foodCandidate(food) });
    }
    resolved.push({
      index, input, foodId: food.gsId, name: food.name, matchedBy,
      amount: Number(ing.amount), unit: food.servingUnit, tag: ing.tag || 'fixed',
      ...(food.nutritionIncomplete ? { nutritionIncomplete: true, missing: food.missingNutritionFields || [] } : {}),
      ...(ing._inline ? { createdFood: ing._inline.created } : {}),
    });
  });
  for (const r of resolved) {
    const ing = ingredients[r.index];
    if (ing.packages && !ing._inline) {
      await foodsSvc.createIngredient(coachId, { foodId: r.foodId, catalog: { packages: ing.packages } });
      r.packagesUpdated = true;
    }
  }
  return { resolved, unresolved };
}

const NAME_STOPWORDS = new Set(['with', 'and', 'the', 'a', 'of', 'in', 'de', 'con', 'y']);
/** Live/draft dishes whose names overlap — "Korean BBQ Chicken Sliders" vs
 * the live "BBQ Chicken Sliders with Cabbage Slaw" must surface BEFORE a
 * duplicate lands on the menu, with replace_recipe as the obvious next step. */
async function similarRecipes(name) {
  const mine = new Set(tokensOf(name).filter((t) => !NAME_STOPWORDS.has(t)));
  if (!mine.size) return [];
  const all = await CoachRecipe.find({}).select('name category status').lean();
  return all.map((r) => {
    const theirs = new Set(tokensOf(r.name).filter((t) => !NAME_STOPWORDS.has(t)));
    const shared = [...mine].filter((t) => theirs.has(t)).length;
    const similarity = shared / new Set([...mine, ...theirs]).size;
    return { r, similarity };
  }).filter((x) => x.similarity >= 0.5)
    .sort((a, b) => b.similarity - a.similarity).slice(0, 3)
    .map(({ r, similarity }) => ({
      id: String(r._id), name: r.name, category: r.category, status: r.status,
      onMenu: r.status === 'published', similarity: Math.round(similarity * 100) / 100,
    }));
}

/**
 * The few-calls path Diana actually asks for: one recipe, ingredients by
 * foodId OR by name. A complete dish goes straight on everyone's menu at
 * the top of its category (Jake, 2026-12-13); publish=false is an explicit
 * draft, and an incomplete label drafts it until the label completes.
 * Unresolved
 * ingredients write NOTHING by default and come back with candidates and
 * the next tool per ingredient; allowPartial=true drafts what resolved and
 * never publishes a partial recipe. Returns server-computed macros,
 * warnings, grocery completeness and similar existing dishes.
 */
async function addRecipe(coachId, { recipe, externalId, publish, allowPartial = false }) {
  if (!recipe?.ingredients?.length) {
    throw invalid('recipe.ingredients needs at least one ingredient ({foodId or name, amount, tag}).', { field: 'recipe.ingredients' });
  }
  const { resolved, unresolved } = await resolveIngredients(recipe.ingredients, coachId);
  const similar = await similarRecipes(recipe.name);
  const similarNote = similar.length
    ? `Similar dish already exists: ${similar.map((x) => `"${x.name}" (${x.onMenu ? 'ON the menu' : 'draft'}, ${x.id})`).join('; ')}. If Diana means this to take its place, use replace_recipe instead of leaving both live.`
    : null;
  if (unresolved.length && (!allowPartial || !resolved.length)) {
    return {
      created: false, published: false,
      resolvedIngredients: resolved, unresolvedIngredients: unresolved, similarRecipes: similar,
      note: `Nothing was written: ${unresolved.length} ingredient(s) need a decision first (each says its next step). Resolve them and call add_recipe again${resolved.length ? ', or pass allowPartial=true to draft only what resolved' : ''}.${similarNote ? ` ${similarNote}` : ''}`,
    };
  }

  const clean = {
    ...recipe,
    ingredients: resolved.map((r) => ({ foodId: r.foodId, amount: r.amount, tag: r.tag })),
  };
  const out = await createRecipe(coachId, { recipe: clean, externalId, draft: publish === false || unresolved.length > 0 });
  if (!out.created) {
    return {
      created: false, existing: true, published: false, recipe: out.recipe,
      resolvedIngredients: resolved, unresolvedIngredients: unresolved, similarRecipes: similar,
      note: `externalId "${externalId}" already exists, so the existing recipe is returned unchanged — this call's content was NOT written and nothing was published. Check it with get_recipe; update_recipe to change it, publish_recipe to put it on the menu.`,
    };
  }

  const completeness = await ingredientsSvc.validateCompleteness(resolved.map((r) => r.foodId));
  const warnings = [...recipeWarnings(clean), ...incompleteWarnings(out.recipe.incompleteFoods),
    ...(unresolved.length ? [`Partial draft: ${unresolved.length} ingredient(s) were left out (${unresolved.map((u) => u.input.name || u.input.foodId).join(', ')}). Add them with update_recipe once resolved; a partial recipe is never published by add_recipe.`] : []),
    ...(similarNote ? [similarNote] : [])];
  const recipeOut = out.recipe;
  const published = recipeOut.status === 'published';
  const publishError = out.publishBlockedReason || null;
  return {
    created: true, published, recipe: recipeOut, baseMacros: recipeOut.macros,
    resolvedIngredients: resolved, unresolvedIngredients: unresolved, similarRecipes: similar,
    completeness: {
      complete: completeness.complete, gramsOnly: completeness.gramsOnly,
      issues: completeness.ingredients.flatMap((i) => i.issues.map((x) => `${i.name || i.foodId}: ${x}`)),
      note: completeness.note,
    },
    warnings,
    ...(publishError ? { publishError } : {}),
    note: published
      ? `On everyone's menu now, at the top of ${TABS[tabForCategory(recipeOut.category)].label}. Add a photo with ${PHOTO_TOOL} if Diana has one${similar.some((x) => x.onMenu) ? '; a similar dish is also live — replace_recipe or unpublish_recipe if she only wants one' : ''}.`
      : publishError
        ? `${publishError} Complete it with update_food — no separate publish step is needed.`
        : `Draft — clients cannot see it${unresolved.length ? ' because ingredients were left out; add them with update_recipe, then publish_recipe' : ', as asked; publish_recipe puts it on the menu'}. Add a photo with ${PHOTO_TOOL} if wanted.`,
  };
}


// ── One call from Diana's meal screenshot ────────────────────────────────────
//
// Her real input (2026-12-10): a recipe photo plus a tracker screenshot —
// "MEAL 2, 419 cal, C48 F11 P58; Chicken Breast 155g cooked 211; Low-Carb
// Lifestyle Burger Buns, Higher Harvest by H-E-B, 2 bun, 120; Zero Sugar
// Korean BBQ Sauce, G Hughes, 35g, 22; Light Mayonnaise, Hellmann's, 20g,
// 47; Cabbage 80g, 20". That is ONE flow, not a label interrogation:
// app foods first (the screenshot's item calories disambiguate raw/cooked
// and reject a wrong generic), then Open Food Facts / USDA for the branded
// items, missing foods and packs created where a source states them, the
// screenshot's item calories kept with the lookup's macros, computed vs
// printed totals reconciled and flagged — never a stop. Macros no source
// states are flagged incomplete (draft continues, publishing blocked,
// printed totals stored); per-item P/C/F is never invented or back-solved
// from the totals. Only a truly ambiguous item asks one question.

const shotUnit = (u) => {
  const k = canonicalUnit(u || 'g');
  return k.length > 2 && k.endsWith('s') && !k.endsWith('ss') ? k.slice(0, -1) : k;
};
const calClose = (actual, stated, tolerance = 0.35) =>
  !stated || Math.abs(actual - stated) <= Math.max(30, stated * tolerance);
const round1 = (v) => Math.round(v * 10) / 10;

function packageFromQuantity(candidate, ing) {
  // Package text Claude read in the photo wins over the database's.
  const q = String(ing.packageQuantity || candidate?.packageQuantity || '');
  const unit = shotUnit(ing.unit);
  const count = q.match(/(\d+)\s*(?:ct|count|buns?|slices?|pack)/i);
  if (count && !['g', 'ml'].includes(unit)) return [{ unitsPerPackage: Number(count[1]) }];
  const mass = q.match(/([\d.]+)\s*(g|ml)\b/i) || q.match(/([\d.]+)\s*(kg|oz|l)\b/i);
  if (!mass) return null;
  const grams = Number(mass[1]) * { kg: 1000, g: 1, oz: 28.3495, ml: 1, l: 1000 }[mass[2].toLowerCase()];
  if (unit === 'g') return [{ netGrams: Math.round(grams) }];
  if (unit === 'ml') return [{ netMl: Math.round(grams) }];
  // "368 g" of 46 g buns is 8 to a pack — arithmetic on stated numbers,
  // only when it lands on a whole count.
  const serving = candidate.suggestedFood;
  if (serving.servingUnit === 'g' && serving.servingSize) {
    const n = grams / serving.servingSize;
    if (n >= 2 && n <= 24 && Math.abs(n - Math.round(n)) < 0.1) return [{ unitsPerPackage: Math.round(n) }];
  }
  return null;
}

/** A lookup label restated in the screenshot's unit, or null if the source
 * does not state enough to convert honestly. */
function foodFromCandidate(candidate, ing) {
  const f = candidate.suggestedFood;
  const unit = shotUnit(ing.unit);
  let factor; let servingSize; let servingUnit;
  if (['g', 'ml'].includes(unit)) {
    if (f.servingUnit !== unit || !f.servingSize) return null;
    factor = 100 / f.servingSize; servingSize = 100; servingUnit = unit;
  } else {
    // A count (2 buns): the candidate's serving must be one of them — its
    // serving text says so, or its serving calories match the screenshot's
    // per-item calories. Otherwise we would be guessing what a serving is.
    const perItem = ing.calories ? ing.calories / ing.amount : null;
    const named = new RegExp(`\\b1\\s*${unit}`).test(String(f.servingNote || '').toLowerCase())
      || canonicalUnit(f.servingUnit) === unit;
    if (!named && !(perItem && f.calories && calClose(f.calories / (canonicalUnit(f.servingUnit) === unit ? f.servingSize : 1), perItem))) return null;
    factor = canonicalUnit(f.servingUnit) === unit ? 1 / f.servingSize : 1;
    servingSize = 1; servingUnit = unit;
  }
  const food = {
    name: ing.name, ...(ing.brand || candidate.brand ? { brand: ing.brand || candidate.brand } : {}),
    servingSize, servingUnit,
    servingNote: `${candidate.labelBasis}${f.servingNote ? `; ${f.servingNote}` : ''}${ing.labelClaims ? `; package: ${ing.labelClaims}` : ''}`,
    ...(candidate.barcode ? { barcode: String(candidate.barcode) } : {}),
  };
  for (const k of ['protein', 'carbs', 'fat', 'fiber', 'sugar', 'sodium']) {
    if (f[k] !== undefined && f[k] !== null) food[k] = round1(f[k] * factor);
  }
  // Diana's tracker calories for the item win; the macros are the lookup's.
  food.calories = ing.calories
    ? round1(['g', 'ml'].includes(unit) ? (ing.calories / ing.amount) * 100 : ing.calories / ing.amount)
    : (f.calories !== undefined ? round1(f.calories * factor) : undefined);
  if (['protein', 'carbs', 'fat'].some((k) => food[k] === undefined)) food.allowIncomplete = true;
  return food;
}

async function planScreenshotIngredient(ing, pool, lookupExternal) {
  const unit = shotUnit(ing.unit);
  const query = [ing.brand, ing.name].filter(Boolean).join(' ');
  const app = pool
    .map((f) => ({ f, score: Math.max(scoreFood(tokensOf(`${ing.name} ${ing.note || ''}`), f).score, scoreFood(tokensOf(query), f).score) }))
    .filter((x) => x.score >= 60 && shotUnit(x.f.servingUnit) === unit && !x.f.nutritionIncomplete)
    .map((x) => ({ ...x, calories: (x.f.calories * ing.amount) / x.f.servingSize }))
    .filter((x) => calClose(x.calories, ing.calories))
    .sort((a, b) => b.score - a.score
      || Math.abs(a.calories - (ing.calories || 0)) - Math.abs(b.calories - (ing.calories || 0)));
  if (app.length) {
    const [top, second] = app;
    const rival = second && top.score - second.score < 10
      && ['protein', 'carbs', 'fat'].some((k) =>
        Math.abs((top.f[k] * ing.amount) / top.f.servingSize - (second.f[k] * ing.amount) / second.f.servingSize) > 5);
    if (rival && !ing.calories) {
      return { question: { ingredient: ing.name, options: app.slice(0, 3).map((x) => foodCandidate(x.f)),
        ask: `Which ${ing.name} — ${app.slice(0, 3).map((x) => `"${x.f.name}"`).join(' or ')}?` } };
    }
    return { foodId: top.f.gsId, food: top.f, source: 'app', matchedName: top.f.name, packages: packageFromQuantity(null, ing) };
  }

  const words = String(ing.name).split(/\s+/);
  const { candidates, sources } = await lookupExternal({
    query, barcode: ing.barcode || null, limit: 8,
    // No two-word tail: "H-E-B Chile Lime" returns pita chips and cookies.
    fallbackQueries: [ing.name,
      ...(ing.brand ? [`${ing.brand} ${words.slice(-3).join(' ')}`, `${ing.brand} ${words.slice(0, 3).join(' ')}`] : [])],
  });
  const usable = candidates
    .map((c) => {
      // "Zero Sugar Korean BBQ Sauce" vs the label's "Korean Style BBQ
      // Sauce": word overlap, not phrase score, is what recognises it
      // (item calories below still have to agree).
      const want = tokensOf(ing.name);
      const have = new Set(tokensOf(c.name));
      const overlap = want.length ? (want.filter((w) => have.has(w)).length / want.length) * 100 : 0;
      // Brand must agree ("Higher Harvest by H-E-B" ~ "H-E-B": one token set
      // inside the other). A wrong-brand or wrong-flavor label is worse than
      // an incomplete draft: without screenshot calories to corroborate,
      // only a near-exact product name is accepted.
      const brandWant = tokensOf(ing.brand).filter((w) => !['by', 'the'].includes(w));
      const brandHave = tokensOf(c.brand);
      const brandOk = !brandWant.length
        || brandWant.every((w) => brandHave.includes(w))
        || (brandHave.length > 0 && brandHave.every((w) => brandWant.includes(w)));
      const barcodeOk = ing.barcode && String(c.barcode || '').replace(/^0+/, '') === String(ing.barcode).replace(/^0+/, '');
      return { c, food: foodFromCandidate(c, ing), overlap, brandOk, barcodeOk,
        // Overlap recognises it; phrase score penalises extra words, so
        // "Light Mayonnaise" beats "Light Dressing French Style Mayonnaise".
        score: overlap * 0.7 + scoreFood(tokensOf(ing.name), c).score * 0.3 };
    })
    .filter((x) => x.food && (x.barcodeOk || (x.brandOk && x.overlap >= (ing.calories ? 50 : 80))))
    .map((x) => ({ ...x, lookupCalories: x.c.suggestedFood.calories === undefined ? null
      : ['g', 'ml'].includes(unit)
        ? (x.c.suggestedFood.calories / x.c.suggestedFood.servingSize) * ing.amount
        : x.c.suggestedFood.calories * ing.amount }))
    .filter((x) => x.lookupCalories === null || calClose(x.lookupCalories, ing.calories, 0.5))
    .sort((a, b) => Number(b.c.complete) - Number(a.c.complete) || b.score - a.score
      || Math.abs((a.lookupCalories || 0) - (ing.calories || 0)) - Math.abs((b.lookupCalories || 0) - (ing.calories || 0)));
  if (usable.length) {
    const top = usable[0];
    return {
      create: top.food, packages: packageFromQuantity(top.c, ing),
      source: top.c.source, matchedName: `${top.c.brand} ${top.c.name}`.trim(),
      sourceUrl: top.c.sourceUrl, complete: top.c.complete, lookupSources: sources,
    };
  }
  // No exact label anywhere: draft it anyway with what is known (screenshot
  // calories, or a photo's product + package text) and flag the rest. A
  // close flavor or another brand is never substituted silently.
  return {
    create: {
      name: ing.name, ...(ing.brand ? { brand: ing.brand } : {}),
      ...(ing.calories ? { calories: round1(['g', 'ml'].includes(unit) ? (ing.calories / ing.amount) * 100 : ing.calories / ing.amount) } : {}),
      servingSize: ['g', 'ml'].includes(unit) ? 100 : 1, servingUnit: unit,
      servingNote: [ing.calories ? 'calories from Diana\'s meal screenshot' : 'product photo only',
        ing.labelClaims, 'label lookup found no exact macros'].filter(Boolean).join('; '),
      ...(ing.barcode ? { barcode: String(ing.barcode) } : {}),
      allowIncomplete: true,
    },
    packages: packageFromQuantity(null, ing),
    source: ing.calories ? 'screenshot_calories_only' : 'photo_only_incomplete',
    complete: false, lookupSources: sources,
  };
}

async function addRecipeFromScreenshot(coachId, args = {}, deps = {}) {
  const { name, category, printedTotals, ingredients } = args;
  if (!ingredients?.length) throw invalid('ingredients needs the screenshot lines ({name, brand?, amount, unit, calories}).', { field: 'ingredients' });
  const lookupExternal = deps.lookupExternal || require('./foodLookup').lookupExternal;
  const pool = await GetSparkdFood.find({ isActive: true }).lean();
  const plans = [];
  for (const ing of ingredients) plans.push({ ing, ...(await planScreenshotIngredient(ing, pool, lookupExternal)) });

  const questions = plans.filter((x) => x.question).map((x) => x.question);
  if (questions.length) {
    return {
      created: false, needsConfirmation: true, questions,
      note: 'One quick question for Diana (above), then call again with her answer in the ingredient name. Nothing was written.',
    };
  }

  const detail = []; const recipeIngredients = [];
  for (const plan of plans) {
    const { ing } = plan;
    if (plan.unresolved) {
      detail.push({ name: ing.name, source: 'unresolved', flag: 'No app food, no label, no screenshot calories — left out of the draft, add it with update_recipe.' });
      continue;
    }
    let food = plan.food; let createdFood = false;
    if (plan.create) {
      const made = await foodsSvc.createIngredient(coachId, {
        food: plan.create, ...(plan.packages ? { catalog: { packages: plan.packages } } : {}),
      });
      createdFood = made.created;
      food = await GetSparkdFood.findOne({ gsId: made.foodId }).lean();
    }
    if (!plan.create && plan.packages) {
      await foodsSvc.createIngredient(coachId, { foodId: food.gsId, catalog: { packages: plan.packages } });
    }
    const amount = Number(ing.amount);
    const row = {
      name: ing.name, brand: ing.brand || null, amount, unit: shotUnit(ing.unit),
      screenshotCalories: ing.calories ?? null,
      computedCalories: round1((food.calories * amount) / food.servingSize),
      source: plan.source, matchedName: plan.matchedName || food.name, foodId: food.gsId,
      ...(createdFood ? { createdFood: true } : {}),
      ...(plan.packages ? { package: plan.packages } : {}),
      ...(plan.sourceUrl ? { sourceUrl: plan.sourceUrl } : {}),
      ...(food.nutritionIncomplete
        ? { nutritionIncomplete: true, missing: food.missingNutritionFields || [],
            flag: 'No source states these macros — flagged, not estimated. Publishing is blocked until the label is completed.' }
        : {}),
    };
    detail.push(row);
    recipeIngredients.push({ foodId: food.gsId, amount, tag: ing.tag || null, _food: food, _row: row });
  }
  if (!recipeIngredients.length) {
    throw invalid('No screenshot ingredient could be resolved. Check the lines and call again.', { field: 'ingredients' });
  }
  // Tags Diana/Claude did not state: the biggest stated contributor of each
  // macro moves for it, the rest stay fixed. Reported, easy to change.
  for (const [tag, key] of [['protein', 'protein'], ['carb', 'carbs'], ['fat', 'fat']]) {
    if (recipeIngredients.some((i) => i.tag === tag)) continue;
    // Count items (a bun) stay fixed unless Claude tagged them.
    const best = recipeIngredients.filter((i) => !i.tag && ['g', 'ml'].includes(shotUnit(i._row.unit)))
      .sort((a, b) => (b._food[key] * b.amount) / b._food.servingSize - (a._food[key] * a.amount) / a._food.servingSize)[0];
    if (best && (best._food[key] * best.amount) / best._food.servingSize > 0) best.tag = tag;
  }
  recipeIngredients.forEach((i) => { i.tag = i.tag || 'fixed'; i._row.tag = i.tag; delete i._food; delete i._row; });

  const unresolvedLines = detail.filter((d) => d.source === 'unresolved');
  const out = await createRecipe(coachId, {
    draft: unresolvedLines.length > 0, // a dish missing a line is never auto-published
    recipe: {
      name, category,
      ...(args.description ? { description: args.description } : {}),
      ...(args.eligibleCategories ? { eligibleCategories: args.eligibleCategories } : {}),
      ...(args.instructions ? { instructions: args.instructions } : {}),
      ...(args.prepTimeMinutes !== undefined ? { prepTimeMinutes: args.prepTimeMinutes } : {}),
      ...(args.cookTimeMinutes !== undefined ? { cookTimeMinutes: args.cookTimeMinutes } : {}),
      ...(args.servingsMade !== undefined ? { servingsMade: args.servingsMade } : {}),
      ...(args.servingDefinition ? { servingDefinition: args.servingDefinition }
        : recipeIngredients.length === 1 ? { servingDefinition: `${recipeIngredients[0].amount} ${detail[0].unit}` } : {}),
      ...(args.tags ? { tags: args.tags } : {}),
      ingredients: recipeIngredients,
    },
    externalId: args.externalId,
  });
  const recipe = out.recipe;
  let reconciliation = null;
  if (printedTotals) {
    const keys = ['calories', 'protein', 'carbs', 'fat'];
    const differences = Object.fromEntries(keys.filter((k) => printedTotals[k] !== undefined)
      .map((k) => [k, round1(recipe.macros[k] - printedTotals[k])]));
    const flags = keys.filter((k) => printedTotals[k]
      && Math.abs(differences[k]) > Math.max(k === 'calories' ? 25 : 5, printedTotals[k] * 0.1))
      .map((k) => `${k}: computed ${recipe.macros[k]} vs screenshot ${printedTotals[k]} (${differences[k] > 0 ? '+' : ''}${differences[k]})`);
    reconciliation = {
      printedTotals, computedMacros: recipe.macros, differences,
      ...(recipe.macrosIncomplete ? { computedIncomplete: true } : {}),
      flags,
      note: flags.length
        ? 'Variance flagged, not blocking: the screenshot totals are stored on the draft, and the app scales from ingredient labels. Mention it to Diana in one line; do not adjust foods to force a match.'
        : 'Computed macros line up with the screenshot totals.',
    };
    if (out.created) {
      await CoachRecipe.updateOne({ _id: recipe.id }, {
        $set: {
          statedMacros: { ...printedTotals, source: 'meal screenshot' },
          variancePercent: printedTotals.calories
            ? round1(((recipe.macros.calories - printedTotals.calories) / printedTotals.calories) * 100) : null,
          reviewFlags: [...flags, ...detail.filter((d) => d.flag).map((d) => `${d.name}: ${d.flag}`)],
        },
      });
    }
  }
  const similar = (await similarRecipes(name)).filter((x) => x.id !== recipe.id);
  let photoUploadLink = null;
  try {
    photoUploadLink = (await require('./photos').createPhotoUploadLink(coachId, { recipeId: recipe.id })).uploadLink;
  } catch (_) { /* link tool can be called next; the draft is the point */ }
  const live = similar.find((x) => x.onMenu);
  const photoLine = detail.length === 1
    ? `I read ${detail[0].amount} ${detail[0].unit} of ${[detail[0].brand, detail[0].name].filter(Boolean).join(' ')} as a ${category}`
    : null;
  return {
    created: out.created, ...(out.existing ? { existing: true } : {}),
    recipe, ingredients: detail, reconciliation, similarRecipes: similar,
    warnings: [...(out.warnings || []).filter((w) => recipeIngredients.length > 1 || !/tagged ingredient/.test(w)),
      ...incompleteWarnings(recipe.incompleteFoods)],
    photoUploadLink,
    oneQuestion: recipe.status === 'published'
      ? `No publish question needed: it is on everyone's menu at the top of ${TABS[tabForCategory(recipe.category)].label}. Ask Diana only ${live ? `whether the similar live "${live.name}" should come off (unpublish_recipe), or both stay` : 'for the photo, if she has one'}.`
      : args.source === 'photo' && photoLine
        ? (recipe.macrosIncomplete
          ? `Ask Diana ONE question only, everything together: "${photoLine} and drafted it — lookup found no exact label, so it cannot publish until that is completed. Is the amount and category right?"`
          : `Ask Diana ONE question only, everything together: "${photoLine} — a line could not be resolved, so it is a draft until that is added. Is the amount and category right?"`)
        : 'Ask Diana one question only, about the missing label or line named above; it publishes itself when an incomplete label completes, and a missing line needs update_recipe then publish_recipe.',
    note: (recipe.status === 'published'
      ? `On everyone's menu now, at the top of ${TABS[tabForCategory(recipe.category)].label} — do not ask Diana for any label or a publish yes. `
      : 'Draft saved in one call, with the missing label or line named above — do not ask Diana for any label. ')
      + 'Send her photoUploadLink in one short line (tap, pick the recipe photo, done), mention any reconciliation flag plainly, then ask the oneQuestion if there is one.',
  };
}


module.exports = {
  TABS, tabForCategory, menuOrder, EXAMPLE_TARGETS, EXAMPLE_COUNTS,
  getMenu, searchFoods, getFood, validateRecipe, getRecipe, listRecipes,
  createRecipeDraft, updateRecipe, previewScaling, publishRecipe,
  unpublishRecipe, reorderMenu, updateMenu, importRecipes,
  replaceRecipe, duplicateRecipe, deleteDraftRecipe, addRecipe, publishProblems, findRecipe,
  addRecipeFromScreenshot,
  _internals: { resolveIngredients, scoreFood, tokensOf, incompleteFoods, planScreenshotIngredient, foodFromCandidate },
};
