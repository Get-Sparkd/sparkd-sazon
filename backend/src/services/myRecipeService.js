const mongoose = require('mongoose');
const MyRecipe = require('../models/MyRecipe');
const Meal = require('../models/Meal');
const mealService = require('./mealService');
const { normalizeFoodSnapshot } = require('../utils/foodSnapshot');
const { fixSnapshotUnit } = require('../utils/countUnits');
const { isRealDateString } = require('../utils/dates');
const { GridFSBucket } = require('mongodb');
const { inspectImage, MAX_BASE64_PHOTO_BYTES } = require('../mcp/photos');
const { isMenuOwner, resolveMenuOwner } = require('./sazon/menuOwner');
const { compressImage } = require('../utils/compressImage');

/**
 * My Recipes + the logger's fast paths (Jake 2026-12-10).
 *
 * One owner-scoped service behind /my-recipes:
 *  - a client's own recipes, saved from a meal she built in the logger or
 *    from foods already logged that day (server-side snapshots of HER meals);
 *  - logging a whole staged meal (or a saved recipe) in one call, so the
 *    day reflows once and the confirmation can show the real new day;
 *  - her recent foods, so the thing she eats every morning is one tap.
 *
 * Client privacy is structural: every client query carries
 * { userId, tenantId }, another client's id is a plain 404, and a client's
 * saved recipe can never appear on Diana's menu. The COACH is the one
 * deliberate exception (Jake, 2026-12-13): her profile recipes ARE global
 * CoachRecipes, published at the top of their category — see below.
 *
 * Snapshots are the source of truth. Search foods carry a foodId, but AI
 * estimates and quick adds have no database food at all, and a database
 * food may be corrected later — so items are validated for sanity and the
 * totals are recomputed HERE from the snapshots. Client-sent totals are
 * ignored entirely. No silent scaling anywhere: logging writes the saved
 * amounts times the multiplier the client picked, nothing else.
 */

const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'];
const SLOT_RE = /^(breakfast|lunch|dinner|snack)-[1-9]\d*$/;
const MACRO_CAPS = { calories: 5000, protein: 1000, carbs: 1000, fat: 1000, fiber: 1000, sugar: 1000, sodium: 50000 };
const MAX_ITEMS = 30;

function fail(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}
const bad = (m) => fail(400, m);
const round1 = (n) => Math.round(n * 10) / 10;

function validName(value) {
  const name = String(value || '').trim();
  if (!name) throw bad('Give your recipe a name.');
  if (name.length > 80) throw bad('That name is a little long — 80 characters or fewer.');
  return name;
}

function validMealType(value) {
  if (!MEAL_TYPES.includes(value)) throw bad('mealType must be breakfast, lunch, dinner or snack');
  return value;
}

/** One snapshot + amount, sane or a plain 400 — never dropped, never zeroed. */
function validItem(raw = {}, index) {
  const label = `Item ${index + 1}`;
  const source = raw.foodItem || raw;
  // The snapshot normaliser DROPS unparseable numbers; a calories of "lots"
  // must be a 400 here, never a quietly stored 0.
  for (const key of [...Object.keys(MACRO_CAPS), 'servingSize']) {
    if (source[key] !== undefined && source[key] !== null && source[key] !== ''
        && !Number.isFinite(Number(source[key]))) {
      throw bad(`${label} has an impossible ${key} value.`);
    }
  }
  const foodItem = normalizeFoodSnapshot(source);
  foodItem.name = String(foodItem.name || '').trim();
  if (!foodItem.name) throw bad(`${label} needs a food name.`);
  if (foodItem.name.length > 160) foodItem.name = foodItem.name.slice(0, 160);
  for (const key of ['foodId', 'gsId', 'brand', 'source', 'servingUnit', 'servingNote']) {
    if (foodItem[key] !== undefined) foodItem[key] = String(foodItem[key]).slice(0, 160);
  }
  foodItem.servingUnit = foodItem.servingUnit || 'serving';
  if (!(Number(foodItem.servingSize) > 0) || Number(foodItem.servingSize) > 10000) {
    throw bad(`${label} (${foodItem.name}) needs a serving size greater than zero.`);
  }
  for (const [key, cap] of Object.entries(MACRO_CAPS)) {
    const value = foodItem[key] === undefined ? 0 : Number(foodItem[key]);
    if (!Number.isFinite(value) || value < 0 || value > cap) {
      throw bad(`${label} (${foodItem.name}) has an impossible ${key} value.`);
    }
    foodItem[key] = value;
  }
  const quantity = Number(raw.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 10000) {
    throw bad(`${label} (${foodItem.name}) needs an amount greater than zero.`);
  }
  if (quantity / foodItem.servingSize > 100) {
    throw bad(`${label} (${foodItem.name}) is over 100 servings — check the amount.`);
  }
  // 3 whole eggs that arrived as 3 "g" are a count (utils/countUnits).
  return { foodItem: fixSnapshotUnit(foodItem, quantity), quantity };
}

function validItems(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw bad('Add at least one food first.');
  if (raw.length > MAX_ITEMS) throw bad(`A meal can hold up to ${MAX_ITEMS} foods.`);
  return raw.map(validItem);
}

/** Macros of one item at its amount — the same quantity/servingSize math the day ledger uses. */
function itemMacros({ foodItem, quantity }) {
  const factor = foodItem.servingSize > 0 ? quantity / foodItem.servingSize : 0;
  return Object.fromEntries(Object.keys(MACRO_CAPS)
    .map((key) => [key, round1((Number(foodItem[key]) || 0) * factor)]));
}

function totalsOf(items) {
  const totals = Object.fromEntries(Object.keys(MACRO_CAPS).map((key) => [key, 0]));
  for (const item of items) {
    const macros = itemMacros(item);
    for (const key of Object.keys(totals)) totals[key] += macros[key];
  }
  for (const key of Object.keys(totals)) totals[key] = round1(totals[key]);
  return totals;
}

function serialize(recipe) {
  const items = (recipe.items || []).map((item) => ({
    foodItem: item.foodItem?.toObject ? item.foodItem.toObject() : item.foodItem,
    quantity: item.quantity,
    macros: itemMacros(item),
  }));
  return {
    id: String(recipe._id),
    name: recipe.name,
    mealType: recipe.mealType,
    photoUrl: recipe.photoFileId ? `/my-recipes/${recipe._id}/photo?v=${recipe.photoFileId}` : null,
    items,
    totals: totalsOf(items),
    timesLogged: recipe.timesLogged || 0,
    lastLoggedAt: recipe.lastLoggedAt || null,
    ...(recipe.promotionSkippedReason
      ? { unpromoted: true, promotionSkippedReason: recipe.promotionSkippedReason } : {}),
    createdAt: recipe.createdAt,
    updatedAt: recipe.updatedAt,
  };
}

function ownerQuery(id, userId, tenantId) {
  if (!mongoose.isValidObjectId(id)) throw fail(404, 'Recipe not found');
  return { _id: id, userId, tenantId };
}

async function ownRecipe(id, userId, tenantId) {
  const recipe = await MyRecipe.findOne(ownerQuery(id, userId, tenantId));
  if (!recipe) throw fail(404, 'Recipe not found');
  return recipe;
}

// ── Required private photo ──────────────────────────────────────────────────

/** A new personal recipe must have a real photo (Jake 2026-12-10). Format
 *  is decided by magic bytes via the MCP photo validator, never the
 *  declared type; the client resizes on the phone before sending. */
function validPhoto(value) {
  if (!value || typeof value !== 'string') throw bad('Add a photo of your recipe first.');
  const payload = value.replace(/^data:[^;]+;base64,/, '').replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) throw bad('That photo did not come through — pick it again.');
  const buf = Buffer.from(payload, 'base64');
  if (!buf.length) throw bad('Add a photo of your recipe first.');
  if (buf.length > MAX_BASE64_PHOTO_BYTES) throw bad('That photo is too large — pick a smaller one.');
  let info;
  try { info = inspectImage(buf); }
  catch (_) { throw bad('That file is not a photo we can use — pick a JPEG, PNG or WebP.'); }
  return { buf, ...info };
}
const bucket = () => new GridFSBucket(mongoose.connection.db);
const deletePhotoQuietly = (id) => (id ? bucket().delete(new mongoose.Types.ObjectId(id)).catch(() => {}) : Promise.resolve());
async function storePhoto(userId, tenantId, photo) {
  // Compress before storing; photo is mutated so callers that read
  // photo.contentType after this resolves record the stored (WebP) type.
  const compressed = await compressImage({
    buffer: photo.buf,
    filename: `my-recipe-${userId}-${Date.now()}.${photo.extension}`,
    contentType: photo.contentType,
    metadata: { kind: 'my_recipe_photo', userId, tenantId },
  });
  photo.buf = compressed.buffer;
  photo.contentType = compressed.contentType;
  if (compressed.filename) photo.extension = compressed.filename.split('.').pop();
  return new Promise((resolve, reject) => {
    const stream = bucket().openUploadStream(compressed.filename, {
      contentType: photo.contentType,
      metadata: { kind: 'my_recipe_photo', userId, tenantId },
    });
    stream.on('finish', () => resolve(stream.id));
    stream.on('error', reject);
    stream.end(photo.buf);
  });
}

/** Owner-only: another client (or the coach) gets the same 404 as no recipe. */
async function getRecipePhoto(id, userId, tenantId) {
  const recipe = (await ownCoachPersonal(id, userId)) || await ownRecipe(id, userId, tenantId);
  if (!recipe.photoFileId) throw fail(404, 'Photo not found');
  return { fileId: recipe.photoFileId, contentType: recipe.photoContentType || 'image/jpeg' };
}

// ── The coach's profile recipes: the global record itself ──────────────────
//
// Jake (2026-12-13): "whenever she creates a recipe, that should
// automatically go into the menus... everything that she does needs to
// actually live inside the menu... all of her new things should go at the
// top". So the MENU_COACH_EMAIL coach alone (menuOwner.js — never a name
// or email in code, and never merely role === 'coach') has NO private
// MyRecipe: Menu > My Recipes, Save
// as my recipe from the logger and a logged meal all create/edit/delete the
// one published CoachRecipe clients see, at the top of its category.
// Clients are untouched: their rows, privacy and copy are exactly as before.

const sazonSvc = () => require('./sazon/sazonService');

// Menu ownership, NOT coach access: any other coach (Jake administering
// the app included) keeps personal recipes private like a client.
const isCoachUser = isMenuOwner;

/**
 * Macro roles for a logger recipe, deterministic and never invented
 * nutrition: the canonical catalog's defaultRole when the food has one
 * (fixed included); otherwise the biggest real contributor of each macro
 * that macro actually feeds (protein/fat >=15-20% of the item's calories,
 * carbs >=30% so an avocado is never the carb), protein first
 * like the MCP screenshot path. Everything else stays fixed — a dish with
 * no scalable ingredient is served as written, honestly, and groceries
 * show exact amounts where no package is known.
 */
function tagsForItems(items, catalogByFoodId = new Map()) {
  const tags = items.map((item) => {
    const id = item.foodItem.gsId || item.foodItem.foodId;
    return catalogByFoodId.get(id)?.defaultRole || null;
  });
  for (const [tag, key, kcalPerGram, share] of [['protein', 'protein', 4, 0.15], ['carb', 'carbs', 4, 0.3], ['fat', 'fat', 9, 0.2]]) {
    if (tags.includes(tag)) continue;
    let best = -1; let bestAmount = 0;
    items.forEach((item, i) => {
      if (tags[i]) return;
      const macros = itemMacros(item);
      if (!(macros.calories > 0) || macros[key] * kcalPerGram < macros.calories * share) return;
      if (macros[key] > bestAmount) { best = i; bestAmount = macros[key]; }
    });
    if (best >= 0) tags[best] = tag;
  }
  return tags.map((t) => t || 'fixed');
}

const snapshotFoodId = (foodItem) => foodItem.gsId || foodItem.foodId
  || `coach-snapshot-${require('crypto').createHash('sha256')
    .update(JSON.stringify(foodItem)).digest('hex').slice(0, 24)}`;

async function ingredientsFromItems(items) {
  const ids = items.map((i) => i.foodItem.gsId || i.foodItem.foodId).filter(Boolean);
  const catalog = await require('./sazon/ingredients').catalogById(ids).catch(() => new Map());
  const tags = tagsForItems(items, catalog);
  return items.map((item, i) => ({
    foodId: snapshotFoodId(item.foodItem),
    amount: item.quantity,
    tag: tags[i],
    snapshot: item.foodItem,
  }));
}

function assertPublishableItems(items) {
  if (!(totalsOf(items).calories > 0)) {
    throw bad('That recipe has no nutrition yet — add the calories and macros first, then it can go on everyone\'s menu.');
  }
}

/** A global coach recipe in the My Recipes shape the profile screens use,
 *  plus where it lives on the menu. Items are the effective nutrition
 *  source (live food record, or her saved snapshot), so what she edits is
 *  exactly what clients are portioned from. */
async function serializeCoachPersonal(recipe, global = null) {
  if (global === null) global = await isMenuOwner(recipe.coachId);
  const sazon = sazonSvc();
  const foodMap = await sazon.foodsById((recipe.ingredients || []).map((i) => i.foodId));
  const items = (recipe.ingredients || []).map((ing) => {
    const food = sazon.ingredientFood(ing, foodMap) || ing.snapshot || { name: ing.foodId, servingSize: 1, servingUnit: 'serving' };
    const foodItem = {
      foodId: ing.foodId, gsId: ing.foodId, name: food.name,
      ...(food.brand ? { brand: food.brand } : {}),
      ...(food.source ? { source: food.source } : {}),
      servingSize: food.servingSize, servingUnit: food.servingUnit,
      ...(food.servingNote ? { servingNote: food.servingNote } : {}),
      ...Object.fromEntries(Object.keys(MACRO_CAPS).map((k) => [k, Number(food[k]) || 0])),
    };
    return { foodItem, quantity: ing.amount, tag: ing.tag || 'fixed', macros: itemMacros({ foodItem, quantity: ing.amount }) };
  });
  return {
    id: String(recipe._id),
    name: recipe.name,
    mealType: recipe.category,
    category: recipe.category,
    status: recipe.status,
    global,
    coachPersonal: true,
    menuTab: sazon.MENU_TABS_BY_CATEGORY[recipe.category] || null,
    menuTopAt: recipe.menuTopAt || null,
    photoUrl: sazon.photoUrlFor(recipe),
    items,
    totals: totalsOf(items),
    timesLogged: recipe.timesLogged || 0,
    lastLoggedAt: recipe.lastLoggedAt || null,
    createdAt: recipe.createdAt,
    updatedAt: recipe.updatedAt,
  };
}

const coachPersonalQuery = (id, userId) => {
  if (!mongoose.isValidObjectId(id)) throw fail(404, 'Recipe not found');
  return { _id: id, coachId: userId, coachPersonal: true };
};
async function ownCoachPersonal(id, userId) {
  return require('../models/CoachRecipe').findOne(coachPersonalQuery(id, userId));
}

async function createCoachPersonal(userId, { name, mealType, items, photoFileId, photoContentType }) {
  assertPublishableItems(items);
  const recipe = await require('../models/CoachRecipe').create({
    coachId: userId, name, category: mealType, eligibleCategories: [mealType],
    status: 'published', coachPersonal: true, publishWhenComplete: false,
    menuTopAt: sazonSvc().nextMenuTopAt(), sortOrder: null,
    ingredients: await ingredientsFromItems(items),
    photoFileId: photoFileId || null, photoContentType: photoContentType || null,
    photoIsCoachUpload: photoFileId ? true : null,
  });
  return serializeCoachPersonal(recipe.toObject());
}

/**
 * COACH_EMAILS is the recognition mechanism (config.roleForEmail,
 * case-insensitive, promotion only). Registration and login already apply
 * it; this applies it to existing accounts at boot / before a backfill too,
 * so adding the coach's email to the production env is enough — she does
 * not have to log in again first, and no email lives in code.
 */
async function syncCoachRoles() {
  const { coachEmails } = require('./sazon/config');
  const emails = coachEmails();
  if (!emails.length) return 0;
  const out = await require('../models/User').updateMany(
    { email: { $in: emails }, role: { $ne: 'coach' } }, { $set: { role: 'coach' } });
  return out.modifiedCount || 0;
}

/**
 * Idempotent promotion of private recipes the menu owner saved before
 * she was configured. Scope, exactly: MyRecipe rows owned by the
 * MENU_COACH_EMAIL account become published coachPersonal CoachRecipes in
 * their STORED category, photo and amounts carried over, top-placed by
 * their original creation time; that coach's logged meals are repointed at
 * the global record and the private row is deleted. A row with no stored
 * category or unusable items is left in place, flagged — never guessed.
 * Client rows are never read here. Re-running creates no duplicates
 * (promotedFromMyRecipeId is unique, and promoted rows are gone).
 */
async function promoteCoachPersonalRecipes(onlyCoachId = null) {
  await syncCoachRoles();
  const CoachRecipe = require('../models/CoachRecipe');
  const { owner } = await resolveMenuOwner();
  const out = { promoted: 0, skipped: 0, remediated: 0 };
  if (!owner) return out; // fail closed: nobody auto-publishes
  // Reversible cleanup of the 2026-12-17 bug, provable from stored fields
  // alone: a PERSONAL record not owned by the menu owner comes off the
  // global menu (draft, never deleted; its owner still sees and can log
  // it, and past day-plan snapshots are untouched). Intentional panel/MCP
  // and seeded records are not coachPersonal and are never touched here.
  out.remediated = (await CoachRecipe.updateMany(
    { coachPersonal: true, coachId: { $ne: owner._id }, status: 'published' },
    { $set: { status: 'draft', menuTopAt: null } })).modifiedCount || 0;
  if (onlyCoachId && String(onlyCoachId) !== String(owner._id)) return out;
  const coaches = [owner];
  const rows = await MyRecipe.find({ userId: { $in: coaches.map((c) => c._id) } })
    .sort({ createdAt: 1 }).lean();
  for (const row of rows) {
    let recipe = await CoachRecipe.findOne({ promotedFromMyRecipeId: row._id }).lean();
    if (!recipe) {
      let items;
      try {
        if (!MEAL_TYPES.includes(row.mealType)) throw bad('no stored category');
        items = validItems((row.items || []).map((i) => ({ foodItem: i.foodItem, quantity: i.quantity })));
        assertPublishableItems(items);
      } catch (err) {
        out.skipped += 1;
        await MyRecipe.updateOne({ _id: row._id },
          { $set: { promotionSkippedReason: `Not put on the menu: ${err.message}` } });
        continue;
      }
      try {
        recipe = (await CoachRecipe.create({
          coachId: row.userId, name: row.name, category: row.mealType,
          eligibleCategories: [row.mealType], status: 'published',
          coachPersonal: true, promotedFromMyRecipeId: row._id,
          menuTopAt: row.createdAt || sazonSvc().nextMenuTopAt(), sortOrder: null,
          ingredients: await ingredientsFromItems(items),
          photoFileId: row.photoFileId || null, photoContentType: row.photoContentType || null,
          photoIsCoachUpload: row.photoFileId ? true : null,
          timesLogged: row.timesLogged || 0, lastLoggedAt: row.lastLoggedAt || null,
        })).toObject();
      } catch (err) {
        if (err?.code !== 11000) throw err; // a concurrent cold start won
        recipe = await CoachRecipe.findOne({ promotedFromMyRecipeId: row._id }).lean();
      }
    }
    await Meal.updateMany({ userId: row.userId, myRecipeId: row._id },
      { $set: { myRecipeId: recipe._id } });
    await MyRecipe.deleteOne({ _id: row._id });
    out.promoted += 1;
  }
  return out;
}

// ── CRUD ────────────────────────────────────────────────────────────────────

async function createRecipe(userId, tenantId, body = {}) {
  const items = validItems(body.items);
  const name = validName(body.name);
  const mealType = validMealType(body.mealType);
  const photo = validPhoto(body.photoBase64); // required, validated before any write
  const coach = await isCoachUser(userId);
  if (coach) assertPublishableItems(items); // before the photo write, not after
  const photoFileId = await storePhoto(userId, tenantId, photo);
  try {
    if (coach) {
      return await createCoachPersonal(userId,
        { name, mealType, items, photoFileId, photoContentType: photo.contentType });
    }
    const recipe = await MyRecipe.create({
      userId, tenantId, name, mealType, items, totals: totalsOf(items),
      photoFileId, photoContentType: photo.contentType,
    });
    return serialize(recipe);
  } catch (err) { await deletePhotoQuietly(photoFileId); throw err; }
}

/**
 * Save foods already logged (today's breakfast, say) as a recipe. The
 * snapshots come from HER stored meals, not from the request body, and a
 * meal id that is not hers is a 404 — same as one that never existed.
 */
async function createRecipeFromMeals(userId, tenantId, body = {}) {
  const ids = Array.isArray(body.mealIds) ? [...new Set(body.mealIds.map(String))] : [];
  if (!ids.length) throw bad('Pick at least one logged food first.');
  if (ids.length > MAX_ITEMS) throw bad(`A meal can hold up to ${MAX_ITEMS} foods.`);
  if (!ids.every((id) => mongoose.isValidObjectId(id))) throw fail(404, 'Meal not found');
  const meals = await Meal.find({ _id: { $in: ids }, userId, tenantId }).lean();
  if (meals.length !== ids.length) throw fail(404, 'Meal not found');
  const byId = new Map(meals.map((m) => [String(m._id), m]));
  return createRecipe(userId, tenantId, {
    name: body.name,
    mealType: body.mealType || byId.get(ids[0]).type,
    items: ids.map((id) => ({ foodItem: byId.get(id).foodItem, quantity: byId.get(id).quantity })),
    photoBase64: body.photoBase64,
  });
}

async function listRecipes(userId, tenantId) {
  const owner = await isCoachUser(userId);
  if (owner) await promoteCoachPersonalRecipes(userId).catch(() => {});
  const [personal, recipes] = await Promise.all([
    // The menu owner's global records; for anyone else only legacy
    // personal records the old any-coach rule created, still theirs alone.
    require('../models/CoachRecipe').find({ coachId: userId, coachPersonal: true })
      .sort({ lastLoggedAt: -1, updatedAt: -1 }).limit(200).lean(),
    MyRecipe.find({ userId, tenantId })
      .sort({ lastLoggedAt: -1, updatedAt: -1 }).limit(200),
  ]);
  return [...(await Promise.all(personal.map((r) => serializeCoachPersonal(r, owner)))),
    ...recipes.map(serialize)];
}

async function getRecipe(id, userId, tenantId) {
  const global = await ownCoachPersonal(id, userId);
  if (global) return serializeCoachPersonal(global.toObject());
  return serialize(await ownRecipe(id, userId, tenantId));
}

async function updateRecipe(id, userId, tenantId, body = {}) {
  const global = await ownCoachPersonal(id, userId);
  if (global) {
    // One global record: this edit is what clients see from now on.
    // Days already planned/logged keep their own snapshots.
    if (body.name !== undefined) global.name = validName(body.name);
    if (body.mealType !== undefined) {
      const category = validMealType(body.mealType);
      if (category !== global.category) {
        global.category = category;
        global.eligibleCategories = [category];
        if (global.status === 'published') { global.menuTopAt = sazonSvc().nextMenuTopAt(); global.sortOrder = null; }
      }
    }
    if (body.items !== undefined) {
      const items = validItems(body.items);
      assertPublishableItems(items);
      global.ingredients = await ingredientsFromItems(items);
    }
    let old = null;
    if (body.photoBase64 !== undefined) {
      const photo = validPhoto(body.photoBase64);
      old = global.photoFileId;
      global.photoFileId = await storePhoto(userId, tenantId, photo);
      global.photoContentType = photo.contentType;
      global.photoIsCoachUpload = true;
    }
    await global.save();
    if (old) await deletePhotoQuietly(old);
    return serializeCoachPersonal(global.toObject());
  }
  const recipe = await ownRecipe(id, userId, tenantId);
  if (body.name !== undefined) recipe.name = validName(body.name);
  if (body.mealType !== undefined) recipe.mealType = validMealType(body.mealType);
  if (body.items !== undefined) {
    recipe.items = validItems(body.items);
    recipe.totals = totalsOf(recipe.items);
  }
  // A replacement photo, validated like the first one; the old file goes
  // only after the new one is stored and saved.
  let oldPhoto = null;
  if (body.photoBase64 !== undefined) {
    const photo = validPhoto(body.photoBase64);
    oldPhoto = recipe.photoFileId;
    recipe.photoFileId = await storePhoto(userId, tenantId, photo);
    recipe.photoContentType = photo.contentType;
  }
  await recipe.save();
  if (oldPhoto) await deletePhotoQuietly(oldPhoto);
  if (await isCoachUser(userId)) {
    // A flagged row she just fixed (a category, real nutrition) joins the
    // menu now instead of waiting for a restart.
    await promoteCoachPersonalRecipes(userId).catch(() => {});
    const promoted = await require('../models/CoachRecipe')
      .findOne({ promotedFromMyRecipeId: recipe._id }).lean();
    if (promoted) return serializeCoachPersonal(promoted);
  }
  return serialize(recipe);
}

async function deleteRecipe(id, userId, tenantId) {
  const global = await require('../models/CoachRecipe')
    .findOneAndDelete(coachPersonalQuery(id, userId));
  if (global) {
    await deletePhotoQuietly(global.photoFileId);
    return { id: String(global._id), deleted: true, global: await isCoachUser(userId) };
  }
  const recipe = await MyRecipe.findOneAndDelete(ownerQuery(id, userId, tenantId));
  if (!recipe) throw fail(404, 'Recipe not found');
  await deletePhotoQuietly(recipe.photoFileId);
  return { id: String(recipe._id), deleted: true };
}

// ── Logging ─────────────────────────────────────────────────────────────────

/**
 * Log a whole meal into one slot (or slotless, by meal type — the day
 * ledger maps it, PR #16) and reflow ONCE. Everything is validated before
 * the first write, so a bad item can never leave half a meal logged. The
 * returned day is the server's real ledger after the reflow: the
 * confirmation shows what actually changed, not client arithmetic.
 */
async function logItems(userId, tenantId, body = {}, { myRecipeId = null } = {}) {
  const items = validItems(body.items);
  const date = body.date;
  if (!isRealDateString(date)) throw bad('date must be a real YYYY-MM-DD date');
  const slotId = body.slotId || null;
  if (slotId && !SLOT_RE.test(String(slotId))) throw bad('slotId must look like lunch-1');
  const slotType = slotId ? String(slotId).split('-')[0] : null;
  if (slotType && body.mealType && body.mealType !== slotType) {
    throw bad(`That meal is ${slotType}, not ${body.mealType}.`);
  }
  const type = slotType || validMealType(body.mealType);

  // Lazy, like mealService: the day ledger owns slots and reflow.
  const sazon = require('./sazon/sazonService');
  if (slotId && !(await sazon.slotExistsForDate(userId, tenantId, date, slotId))) {
    throw bad(`Unknown slot ${slotId} for the configured meals`);
  }

  const meals = [];
  for (const item of items) {
    meals.push(await mealService.createMeal(userId, tenantId, {
      type,
      foodItem: item.foodItem,
      quantity: item.quantity,
      timestamp: new Date(),
      sazonDate: date,
      ...(slotId ? { sazonSlotId: slotId } : {}),
      ...(myRecipeId ? { myRecipeId } : {}),
    }));
  }
  await sazon.reflowDay(userId, tenantId, date, slotId).catch(() => {});
  require('./streakService').recordActivity(userId).catch(() => {});
  const day = await sazon.getToday(userId, tenantId, date).catch(() => null);
  return { meals, totals: totalsOf(items), date, slotId, mealType: type, day };
}

/**
 * Log a saved recipe: the saved amounts times the multiplier she picked
 * (½, 1, 1½, 2…), labelled as exactly that. Her macros are never quietly
 * re-portioned to the slot budget — Diana's recipes scale, hers are hers.
 */
async function logRecipe(id, userId, tenantId, body = {}) {
  const global = await ownCoachPersonal(id, userId);
  const recipe = global
    ? { _id: global._id, mealType: global.category,
        items: (await serializeCoachPersonal(global.toObject())).items,
        timesLogged: global.timesLogged, lastLoggedAt: global.lastLoggedAt }
    : await ownRecipe(id, userId, tenantId);
  const multiplier = body.multiplier === undefined ? 1 : Number(body.multiplier);
  if (!Number.isFinite(multiplier) || multiplier < 0.25 || multiplier > 4) {
    throw bad('Servings must be between ¼ and 4.');
  }
  const result = await logItems(userId, tenantId, {
    date: body.date,
    slotId: body.slotId || null,
    // A named slot decides the type (her breakfast bowl can be lunch);
    // slotless, the recipe's own meal type is the default.
    mealType: body.mealType || (body.slotId ? undefined : recipe.mealType),
    items: recipe.items.map((item) => ({
      foodItem: item.foodItem.toObject ? item.foodItem.toObject() : item.foodItem,
      quantity: Math.round(item.quantity * multiplier * 1000) / 1000,
    })),
  }, { myRecipeId: recipe._id });
  if (global) {
    global.timesLogged = (global.timesLogged || 0) + 1;
    global.lastLoggedAt = new Date();
    await global.save();
    return { ...result, multiplier, recipe: await serializeCoachPersonal(global.toObject()) };
  }
  recipe.timesLogged = (recipe.timesLogged || 0) + 1;
  recipe.lastLoggedAt = new Date();
  await recipe.save();
  return { ...result, multiplier, recipe: serialize(recipe) };
}

// ── Recent foods ────────────────────────────────────────────────────────────

/**
 * Her recent foods at the amount she last logged them — the fastest path in
 * the logger. AI estimates and quick adds mint a fresh id every time, so
 * those dedupe by name; database foods dedupe by food id.
 */
async function recentFoods(userId, tenantId, limitInput) {
  const limit = Math.min(24, Math.max(1, Number(limitInput) || 12));
  const meals = await Meal.find({ userId, tenantId }).sort({ timestamp: -1 }).limit(200).lean();
  const byKey = new Map();
  for (const meal of meals) {
    const food = meal.foodItem || {};
    if (!food.name || !(Number(food.servingSize) > 0) || !(Number(meal.quantity) > 0)) continue;
    const id = String(food.foodId || food.gsId || '');
    const key = id && !/^(ai-log|quick-add)-/.test(id)
      ? `id:${id}`
      : `name:${String(food.name).trim().toLowerCase()}|${String(food.brand || '').trim().toLowerCase()}`;
    const seen = byKey.get(key);
    if (seen) { seen.timesLogged += 1; continue; }
    byKey.set(key, {
      foodItem: food,
      quantity: meal.quantity,
      macros: itemMacros({ foodItem: food, quantity: meal.quantity }),
      mealType: meal.type,
      lastLoggedAt: meal.timestamp,
      timesLogged: 1,
    });
  }
  return [...byKey.values()].slice(0, limit);
}

module.exports = {
  createRecipe, createRecipeFromMeals, listRecipes, getRecipe, updateRecipe,
  deleteRecipe, logItems, logRecipe, recentFoods, getRecipePhoto,
  promoteCoachPersonalRecipes, syncCoachRoles,
  _internals: { validItems, totalsOf, itemMacros, tagsForItems },
};
