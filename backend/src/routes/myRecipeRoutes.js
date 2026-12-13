const express = require('express');
const router = express.Router();
const { protect, tenantIsolation } = require('../middleware/auth');
const { requireEntitlement } = require('../middleware/entitlement');
const svc = require('../services/myRecipeService');
const mongoose = require('mongoose');
const { GridFSBucket } = require('mongodb');

/**
 * My Recipes + the logger's fast paths (base /api/v1/my-recipes).
 * Private to the client who saved them: same auth + tenant + entitlement
 * gate as /meals and /sazon, every query owner-scoped in the service, and
 * no CLIENT route here can reach Diana's menu. The coach's own saves are
 * the global menu record itself (Jake, 2026-12-13; service decides by role).
 */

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
router.use(requireEntitlement); // paywall: client data, same gate as /meals

router.get('/', handle(async (req) => ({ data: await svc.listRecipes(req.user._id, req.tenantId) })));
router.post('/', handle(async (req) => ({
  status: 201, data: await svc.createRecipe(req.user._id, req.tenantId, req.body || {}),
})));

// Named paths before /:id, or Express reads them as recipe ids.
router.get('/recent-foods', handle(async (req) => ({
  data: await svc.recentFoods(req.user._id, req.tenantId, req.query.limit),
})));
router.post('/from-meals', handle(async (req) => ({
  status: 201, data: await svc.createRecipeFromMeals(req.user._id, req.tenantId, req.body || {}),
})));
// A whole staged meal in one call: validated up front, reflowed once, and
// the real new day comes back for the confirmation.
router.post('/log-items', handle(async (req) => ({
  status: 201, data: await svc.logItems(req.user._id, req.tenantId, req.body || {}),
})));

router.get('/:id', handle(async (req) => ({
  data: await svc.getRecipe(req.params.id, req.user._id, req.tenantId),
})));
router.put('/:id', handle(async (req) => ({
  data: await svc.updateRecipe(req.params.id, req.user._id, req.tenantId, req.body || {}),
})));
router.delete('/:id', handle(async (req) => ({
  data: await svc.deleteRecipe(req.params.id, req.user._id, req.tenantId),
})));
// Private photo: auth + owner-scoped service query (?token= works for <img>).
router.get('/:id/photo', async (req, res, next) => {
  try {
    const { fileId, contentType } = await svc.getRecipePhoto(req.params.id, req.user._id, req.tenantId);
    const etag = `"${fileId}"`;
    res.set('Content-Type', contentType); res.set('ETag', etag);
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    if (req.get('if-none-match') === etag) return res.status(304).end();
    const stream = new GridFSBucket(mongoose.connection.db).openDownloadStream(new mongoose.Types.ObjectId(fileId));
    stream.on('error', () => (res.headersSent ? res.end() : res.status(404).json({ success: false, message: 'Photo not found.' })));
    stream.pipe(res);
  } catch (err) { next(err); }
});
router.post('/:id/log', handle(async (req) => ({
  status: 201, data: await svc.logRecipe(req.params.id, req.user._id, req.tenantId, req.body || {}),
})));

module.exports = router;
