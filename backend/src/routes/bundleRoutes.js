const express = require('express');
const router = express.Router();
const { protect, requireCoach } = require('../middleware/auth');
const bundle = require('../services/bundleService');

/** Everfit bundle membership, mounted at /billing/bundle. Coach-only: the
 *  identifiers Diana pastes from the Everfit product in Stripe, the member
 *  roster, manual grant/revoke/link for email mismatches, and the
 *  reconcile against Stripe. No secrets here — the Zapier shared secret is
 *  env-only and reported as a boolean by the settings view. */
const handle = (fn) => async (req, res, next) => {
  try { res.json({ success: true, data: await fn(req) }); } catch (err) { next(err); }
};
router.use(protect, requireCoach);
router.get('/settings', handle(() => bundle.bundleSettings()));
router.put('/settings', handle((req) => bundle.updateBundleSettings(req.user, req.body || {})));
router.get('/members', handle(async () => ({ members: await bundle.listMembers() })));
router.post('/members/grant', handle((req) => bundle.grantBundle(req.body?.email)));
router.post('/members/revoke', handle((req) => bundle.revokeBundle(req.body?.email)));
router.post('/members/link', handle((req) => bundle.linkBundleMember(req.body || {})));
router.post('/sync', handle(() => bundle.syncFromStripe()));
module.exports = router;
