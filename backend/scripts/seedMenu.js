'use strict';
/**
 * Production menu seed: Diana's real 56 recipes (Protein Girl Summer +
 * Strong con Sazón), the canonical ingredient catalog and book photos.
 * NOT dev mock data; safe to run against a real database.
 *
 *   MENU_COACH_EMAIL=diana@example.com npm run seed:menu
 *   npm run seed:menu -- --refresh   # overwrite seeded fields with repo data
 *
 * Idempotent by externalId (book+page slug, e.g. scs-22-chicken-birria-tacos).
 * Default is insert-only, so Diana's panel/MCP edits survive a rerun;
 * --refresh deliberately re-applies the repo menu. Photos are uploaded to
 * GridFS from backend/assets/menu only when a recipe has none (a coach
 * upload is never overwritten). No source PDFs are in the repo. The coach
 * user must already exist (MENU_COACH_EMAIL, else the first COACH_EMAILS,
 * else the only coach in the DB).
 */
require('../src/config/loadEnv');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const { GridFSBucket } = require('mongodb');
const User = require('../src/models/User');
const GetSparkdFood = require('../src/models/GetSparkdFood');
const CoachRecipe = require('../src/models/CoachRecipe');
const IngredientCatalog = require('../src/models/IngredientCatalog');
const { CATALOG } = require('../src/data/menu/catalog');
const { MENU, menuReport } = require('../src/data/menu/menuData');
const { GETSPARKD_FOODS } = require('../src/data/getsparkdFoods');

const REFRESH = process.argv.includes('--refresh');

async function resolveCoach() {
  const email = process.env.MENU_COACH_EMAIL
    || String(process.env.COACH_EMAILS || '').split(',').map((e) => e.trim()).filter(Boolean)[0];
  if (email) {
    const coach = await User.findOne({ email: email.toLowerCase() });
    if (!coach) throw new Error(`No user ${email}. Create Diana's account first, then rerun.`);
    if (coach.role !== 'coach') throw new Error(`${email} is not a coach. Run scripts/promoteCoach.js ${email} first.`);
    return coach;
  }
  const coaches = await User.find({ role: 'coach' });
  if (coaches.length !== 1) {
    throw new Error(`Set MENU_COACH_EMAIL: found ${coaches.length} coach users.`);
  }
  return coaches[0];
}

async function seedMenu(coach) {
  // Bulk upserts: this also runs on a serverless cold start (see
  // ensureStartingMenu), where ~350 sequential Atlas round trips would
  // eat most of the function budget.
  const foodOps = CATALOG.map((c) => {
    const food = {
      gsId: c.foodId, name: c.name, brand: c.brand, calories: c.calories,
      protein: c.protein, carbs: c.carbs, fat: c.fat, fiber: 0, sugar: 0, sodium: 0,
      servingSize: c.servingSize, servingUnit: c.unit,
      servingNote: c.state !== 'as-purchased' ? c.state : (c.note || ''),
      category: c.aisle, source: 'sazon-menu', isActive: true,
    };
    return { updateOne: { filter: { gsId: c.foodId }, update: REFRESH ? { $set: food } : { $setOnInsert: food }, upsert: true } };
  });
  const catalogOps = CATALOG.map((c) => {
    const row = {
      foodId: c.foodId, name: c.name, aisle: c.aisle, state: c.state,
      defaultRole: c.defaultRole, nutritionSource: c.nutritionSource,
      confidence: c.confidence, note: c.note, pantryStaple: c.pantryStaple,
      groceryExclude: c.groceryExclude, alcohol: c.alcohol,
      conversions: c.conversions, packages: c.packages, purchase: c.purchase,
    };
    return { updateOne: { filter: { foodId: c.foodId }, update: REFRESH ? { $set: row } : { $setOnInsert: row }, upsert: true } };
  });
  const fr = await GetSparkdFood.bulkWrite(foodOps, { ordered: false, timestamps: false });
  const cr = await IngredientCatalog.bulkWrite(catalogOps, { ordered: false, timestamps: false });
  const foods = (fr.upsertedCount || 0) + (fr.modifiedCount || 0);
  const catalog = (cr.upsertedCount || 0) + (cr.modifiedCount || 0);

  let created = 0; let updated = 0; let photos = 0;
  const bucket = new GridFSBucket(mongoose.connection.db);
  for (const r of MENU) {
    const { sourceId, imageFile, computedMacros, ...fields } = r;
    const docFields = { ...fields, coachId: coach._id, externalId: sourceId };
    let doc = await CoachRecipe.findOne({ coachId: coach._id, externalId: sourceId });
    if (!doc) {
      try { doc = await CoachRecipe.create(docFields); created += 1; }
      catch (err) { // concurrent cold start won the unique index
        if (err?.code !== 11000) throw err;
        doc = await CoachRecipe.findOne({ coachId: coach._id, externalId: sourceId });
      }
    }
    else if (REFRESH) { Object.assign(doc, docFields); await doc.save(); updated += 1; }
    if (imageFile && !doc.photoFileId) {
      const bytes = fs.readFileSync(path.join(__dirname, '..', 'assets', 'menu', imageFile));
      doc.photoFileId = await new Promise((resolve, reject) => {
        const s = bucket.openUploadStream(`sazon-menu-${imageFile}`, {
          contentType: 'image/webp',
          metadata: { kind: 'sazon_recipe_photo', sourceId },
        });
        s.on('finish', () => resolve(s.id)); s.on('error', reject); s.end(bytes);
      });
      doc.photoContentType = 'image/webp';
      doc.photoIsCoachUpload = false; // book photo: served statically, GridFS copy is the archive
      await doc.save(); photos += 1;
    }
  }
  return { foods, catalog, created, updated, photos, report: menuReport() };
}

/** Base GetSparkd foods (seed:foods), insert-only so edits survive. */
async function seedBaseFoods() {
  const ops = GETSPARKD_FOODS.map((f) => ({ updateOne: {
    filter: { gsId: f.id },
    update: { $setOnInsert: {
      gsId: f.id, name: f.name, brand: f.brand || 'GetSparkd', aliases: f.aliases || [],
      calories: f.calories, protein: f.protein, carbs: f.carbs, fat: f.fat,
      fiber: f.fiber ?? 0, sugar: f.sugar ?? 0, sodium: f.sodium ?? 0,
      ...(f.barcode ? { barcode: f.barcode } : {}),
      ...(Array.isArray(f.barcodeIdentifiers) && f.barcodeIdentifiers.length
        ? { barcodeIdentifiers: f.barcodeIdentifiers }
        : {}),
      servingSize: f.servingSize, servingUnit: f.servingUnit,
      servingNote: f.servingNote || '', source: 'getsparkd', isActive: true,
    } },
    upsert: true,
  } }));
  const r = await GetSparkdFood.bulkWrite(ops, { ordered: false, timestamps: false });
  return r.upsertedCount || 0;
}

/**
 * Rows seeded before photoIsCoachUpload existed: decide from GridFS
 * metadata (seed uploads carry metadata.sourceId, coach uploads do not),
 * so a photo Diana already replaced is never shadowed by the static book
 * file. One query when nothing is unclassified.
 */
async function classifyRecipePhotos() {
  const rows = await CoachRecipe.find({
    photoFileId: { $ne: null },
    $or: [{ photoIsCoachUpload: null }, { photoIsCoachUpload: { $exists: false } }],
  }).select('photoFileId externalId').lean();
  if (!rows.length) return 0;
  const files = await mongoose.connection.collection('fs.files')
    .find({ _id: { $in: rows.map((r) => r.photoFileId) } })
    .project({ filename: 1, metadata: 1 }).toArray();
  const byId = new Map(files.map((x) => [String(x._id), x]));
  await CoachRecipe.bulkWrite(rows.map((r) => {
    const file = byId.get(String(r.photoFileId));
    const seeded = Boolean(file?.metadata?.sourceId) || String(file?.filename || '').startsWith('sazon-menu-');
    return { updateOne: { filter: { _id: r._id }, update: { $set: { photoIsCoachUpload: !seeded } } } };
  }), { ordered: false, timestamps: false });
  return rows.length;
}

async function startingMenuState() {
  const docs = await CoachRecipe.find({ externalId: { $in: MENU.map((r) => r.sourceId) } })
    .select('externalId photoFileId coachId').lean();
  const byId = new Map(docs.map((d) => [d.externalId, d]));
  const complete = MENU.every((r) => {
    const d = byId.get(r.sourceId);
    return d && (!r.imageFile || d.photoFileId);
  });
  return { complete, docs };
}

/**
 * The starting menu reaches every database by itself — no manual seed
 * step to forget (production shipped with 0 recipes exactly that way).
 * Called at backend init and when a coach registers/logs in (a coach must
 * own the recipes, so before the first coach exists this is a no-op).
 *
 * Insert-only: Diana's edits, unpublishes and photo uploads survive;
 * unpublishing keeps the document, so nothing she takes off the menu is
 * ever resurrected. A partial seed (timeout mid-run) is completed on the
 * next call. One Mongo lock serializes concurrent serverless cold starts;
 * other instances wait for the winner instead of racing upserts.
 * Complete database = one indexed query per cold start.
 */
let ensurePromise = null;
function ensureStartingMenu() {
  if (!ensurePromise) {
    ensurePromise = ensureStartingMenuOnce().finally(() => { ensurePromise = null; });
  }
  return ensurePromise;
}

async function ensureStartingMenuOnce() {
  await classifyRecipePhotos();
  if (process.env.SAZON_AUTO_SEED_MENU === 'false') return { complete: false, seeded: false, skipped: 'disabled' };
  let state = await startingMenuState();
  if (state.complete) return { complete: true, seeded: false };

  // Owner: whoever already owns seeded recipes (partial seed), else the
  // configured coach email if that coach exists, else the earliest coach.
  let coach = state.docs.length ? await User.findById(state.docs[0].coachId) : null;
  if (!coach) {
    const emails = [process.env.MENU_COACH_EMAIL,
      ...String(process.env.COACH_EMAILS || '').split(',')]
      .map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
    for (const email of emails) {
      coach = await User.findOne({ email, role: 'coach' });
      if (coach) break;
    }
  }
  if (!coach) coach = await User.findOne({ role: 'coach' }).sort({ createdAt: 1 });
  if (!coach) return { complete: false, seeded: false, skipped: 'no_coach' };

  const locks = mongoose.connection.collection('sazon_seed_locks');
  const deadline = Date.now() + 50000;
  for (;;) {
    try {
      await locks.insertOne({ _id: 'starting-menu', at: new Date() });
      break;
    } catch (err) {
      if (err?.code !== 11000) throw err;
      const lock = await locks.findOne({ _id: 'starting-menu' });
      if (lock && Date.now() - new Date(lock.at).getTime() > 120000) {
        await locks.deleteOne({ _id: 'starting-menu', at: lock.at }); // stale: seeder died
        continue;
      }
      if (Date.now() > deadline) return { complete: false, seeded: false, skipped: 'in_progress' };
      await new Promise((r) => setTimeout(r, 500));
      state = await startingMenuState();
      if (state.complete) return { complete: true, seeded: false };
    }
  }
  try {
    state = await startingMenuState();
    if (state.complete) return { complete: true, seeded: false };
    const baseFoods = await seedBaseFoods();
    const out = await seedMenu(coach);
    console.log(`🌱 Starting menu seeded for ${coach.email}: ${out.created} recipes, ${out.photos} photos, ${out.foods} menu foods, ${baseFoods} base foods.`);
    return { complete: true, seeded: true, baseFoods, ...out };
  } finally {
    await locks.deleteOne({ _id: 'starting-menu' });
  }
}


async function main() {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/sparkd-sazon');
  const coach = await resolveCoach();
  const out = await seedMenu(coach);
  console.log(`Menu seed for ${coach.email}: ${out.created} recipes created, ${out.updated} refreshed, ${out.photos} photos uploaded, ${out.foods} foods, ${out.catalog} catalog rows touched.`);
  console.log(JSON.stringify(out.report, null, 2));
  await mongoose.connection.close();
}

if (require.main === module) main().catch((err) => { console.error(err.message); process.exit(1); });
module.exports = { seedMenu, ensureStartingMenu, seedBaseFoods, classifyRecipePhotos };
