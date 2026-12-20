const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { GridFSBucket } = require('mongodb');
const multer = require('multer');
const { protect, tenantIsolation, requireCoach } = require('../middleware/auth');
const { requireEntitlement } = require('../middleware/entitlement');
const CoachRecipe = require('../models/CoachRecipe');
const sazon = require('../services/sazon/sazonService');
const planner = require('../services/sazon/planner');
const { clientVisibleRecipes } = require('../services/sazon/menuOwner');
const ingredientsSvc = require('../services/sazon/ingredients');
const { calculateMacros } = require('../services/sazon/macroCalculator');
const { compressImage } = require('../utils/compressImage');

/**
 * Spark'd Sazon API (base /api/v1, standard {success, data}).
 * Client: config, setup, today ledger, menu tabs, recipe detail, slot
 * select/clear. Coach (role enforced server-side): food picker, recipe CRUD,
 * publish, photo, preview. photoUrl values are relative to the API base
 * ('/sazon/recipes/<id>/photo'); the photo GET sits behind protect, which
 * accepts ?token= for <img> loads.
 */

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

const handle = (fn) => async (req, res, next) => {
  try {
    const { status = 200, data } = await fn(req);
    res.status(status).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

router.use(protect);
router.use(tenantIsolation);

router.get('/config', handle(async () => ({ data: sazon.getConfig() })));
// Everything below is client/coach data: Stripe entitlement when paywall on.
router.use(requireEntitlement);
router.get('/setup', handle(async (req) => ({ data: await sazon.getSetup(req.user._id, req.tenantId) })));
router.put('/setup', handle(async (req) => ({ data: await sazon.saveSetup(req.user._id, req.tenantId, req.body) })));
// Optional calculator preview (Nutra Vida math, services/sazon/macroCalculator).
// Behind the same entitlement as the rest of setup — onboarding itself is
// only reachable after the paywall, so the calculator must not be a hole in
// it. Writes nothing; PUT /setup stores what the client confirms.
router.post('/setup/calculate-macros', handle(async (req) => ({ data: calculateMacros(req.body || {}) })));

router.get('/today', handle(async (req) => ({ data: await sazon.getToday(req.user._id, req.tenantId, req.query.date) })));
router.post('/today/slots/:slotId/recipe', handle(async (req) => ({
  data: await sazon.selectRecipe(req.user._id, req.tenantId, req.params.slotId, req.body),
})));
// Clears the recipe snapshot; logged meals are unassigned, never deleted.
router.delete('/today/slots/:slotId', handle(async (req) => ({
  data: await sazon.clearSlot(req.user._id, req.tenantId, req.params.slotId, req.query.date || req.body?.date),
})));
// Planned vs eaten (Jake, 2026-12-17): hand-set portions freeze a meal at
// the client's amounts; base restores Diana's written amounts exactly;
// auto hands a still-planned meal back to the solver; eaten freezes the
// meal at the amounts showing. All return the full day, in place.
router.put('/today/slots/:slotId/portions', handle(async (req) => ({
  data: await sazon.setSlotPortions(req.user._id, req.tenantId, req.params.slotId, req.body || {}),
})));
router.post('/today/slots/:slotId/portions/base', handle(async (req) => ({
  data: await sazon.useBasePortions(req.user._id, req.tenantId, req.params.slotId, req.body || {}),
})));
router.post('/today/slots/:slotId/portions/auto', handle(async (req) => ({
  data: await sazon.resetSlotPortions(req.user._id, req.tenantId, req.params.slotId, req.body || {}),
})));
router.post('/today/slots/:slotId/eaten', handle(async (req) => ({
  data: await sazon.markSlotEaten(req.user._id, req.tenantId, req.params.slotId, req.body || {}),
})));

router.post('/today/plan', handle(async (req) => ({ data: await sazon.planDay(req.user._id, req.tenantId, req.body || {}) })));
router.post('/today/plan/apply', handle(async (req) => ({ data: await sazon.applyPlan(req.user._id, req.tenantId, req.body || {}) })));

router.get('/menu', handle(async (req) => ({
  data: await sazon.getMenu(req.user._id, req.tenantId, {
    tab: req.query.tab, date: req.query.date, slotId: req.query.slotId,
  }),
})));
router.get('/recipes/:id', handle(async (req) => ({
  data: await sazon.getClientRecipe(req.user._id, req.tenantId, req.params.id, {
    date: req.query.date, slotId: req.query.slotId,
  }),
})));

router.get('/planner', handle(async (req) => ({ data: await planner.getPlanner(req.user._id, req.tenantId) })));
router.put('/planner', handle(async (req) => ({ data: await planner.savePlanner(req.user._id, req.tenantId, req.body) })));
router.get('/planner/catalog', handle(async (req) => ({ data: await planner.searchCatalog(req.user._id, req.tenantId, req.query.q) })));
router.put('/planner/checks', handle(async (req) => ({ data: await planner.saveChecks(req.user._id, req.tenantId, req.body) })));

// Photo: published recipes for clients, any status for the coach.
router.get('/recipes/:id/photo', async (req, res, next) => {
  try {
    const query = { ...sazon.recipeByIdQuery(req.params.id) };
    if (req.user.role !== 'coach') { query.status = 'published'; query.$and = [await clientVisibleRecipes()]; }
    const recipe = await CoachRecipe.findOne(query).lean();
    if (!recipe?.photoFileId) return res.status(404).json({ success: false, message: 'Photo not found.' });
    const bucket = new GridFSBucket(mongoose.connection.db);
    const etag = `"${recipe.photoFileId}"`;
    res.set('Content-Type', recipe.photoContentType || 'image/jpeg');
    res.set('ETag', etag);
    // Versioned URLs (?v=<fileId>) never change bytes; unversioned legacy
    // snapshot paths get a day. Private: the route is behind auth.
    res.set('Cache-Control', req.query.v === String(recipe.photoFileId)
      ? 'private, max-age=31536000, immutable' : 'private, max-age=86400');
    if (req.get('if-none-match') === etag) return res.status(304).end();
    const stream = bucket.openDownloadStream(new mongoose.Types.ObjectId(recipe.photoFileId));
    stream.on('error', () => {
      if (res.headersSent) return res.end();
      res.status(404).json({ success: false, message: 'Photo not found.' });
    });
    stream.pipe(res);
  } catch (err) {
    next(err);
  }
});

// ── Coach panel ──────────────────────────────────────────────────────────────
router.use('/coach', requireCoach);

router.get('/coach/foods', handle(async (req) => ({ data: await sazon.searchCoachFoods(req.query.q) })));
// Canonical ingredients: conversions, packages, purchase form, completeness.
router.get('/coach/ingredients', handle(async (req) => ({ data: await ingredientsSvc.searchIngredients(req.query.q || '') })));
router.post('/coach/ingredients/validate', handle(async (req) => ({
  data: await ingredientsSvc.validateCompleteness(Array.isArray(req.body?.foodIds) ? req.body.foodIds : []),
})));
router.put('/coach/ingredients/:foodId', handle(async (req) => ({
  data: await ingredientsSvc.upsertIngredientCatalog({ ...req.body, foodId: req.params.foodId }),
})));
router.get('/coach/recipes', handle(async () => ({ data: await sazon.listCoachRecipes() })));
router.post('/coach/recipes', handle(async (req) => ({
  status: 201, data: await sazon.createCoachRecipe(req.user._id, req.body),
})));
router.post('/coach/preview', handle(async (req) => ({ data: await sazon.previewRecipe(req.body) })));
router.get('/coach/recipes/:id', handle(async (req) => ({
  data: await sazon.serializeCoachRecipe(await sazon.getCoachRecipe(req.params.id)),
})));
router.put('/coach/recipes/:id', handle(async (req) => ({ data: await sazon.updateCoachRecipe(req.params.id, req.body) })));
router.delete('/coach/recipes/:id', handle(async (req) => {
  const recipe = await CoachRecipe.findOneAndDelete(sazon.recipeByIdQuery(req.params.id)).lean();
  if (!recipe) throw sazon.httpError(404, 'Recipe not found');
  if (recipe.photoFileId) {
    try { await new GridFSBucket(mongoose.connection.db).delete(new mongoose.Types.ObjectId(recipe.photoFileId)); } catch (_) {}
  }
  // Day-plan snapshots keep their own copy; past days are untouched.
  return { data: { id: String(recipe._id), deleted: true } };
}));
router.post('/coach/recipes/:id/publish', handle(async (req) => {
  if (typeof req.body?.published !== 'boolean') throw sazon.httpError(400, 'published must be a boolean');
  // Validates every food before publishing (broken recipes stay drafts).
  return { data: await sazon.setCoachRecipePublished(req.params.id, req.body.published) };
}));
router.post('/coach/recipes/:id/photo', upload.single('photo'), handle(async (req) => {
  if (!req.file) throw sazon.httpError(400, "Multipart field 'photo' is required");
  const recipe = await CoachRecipe.findOne(sazon.recipeByIdQuery(req.params.id));
  if (!recipe) throw sazon.httpError(404, 'Recipe not found');
  const bucket = new GridFSBucket(mongoose.connection.db);
  const ext = (req.file.originalname || '').split('.').pop() || 'jpg';
  const photoMetadata = { kind: 'sazon_recipe_photo', recipeId: recipe._id, userId: req.user._id };
  const compressed = await compressImage({
    buffer: req.file.buffer,
    filename: `sazon-recipe-${recipe._id}-${Date.now()}.${ext}`,
    contentType: req.file.mimetype,
    metadata: photoMetadata,
  });
  const fileId = await new Promise((resolve, reject) => {
    const stream = bucket.openUploadStream(compressed.filename, {
      contentType: compressed.contentType,
      metadata: photoMetadata,
    });
    stream.on('finish', () => resolve(stream.id));
    stream.on('error', reject);
    stream.end(compressed.buffer);
  });
  if (recipe.photoFileId) {
    try { await bucket.delete(new mongoose.Types.ObjectId(recipe.photoFileId)); } catch (_) {}
  }
  recipe.photoFileId = fileId;
  recipe.photoContentType = compressed.contentType;
  recipe.photoIsCoachUpload = true; // overrides any static book photo
  await recipe.save();
  return { data: await sazon.serializeCoachRecipe(recipe.toObject()) };
}));

module.exports = router;
