const express = require('express');
const router = express.Router();
const { protect, requireCoach } = require('../middleware/auth');
const billing = require('../services/stripeBilling');
const couponRoutes = require('./couponRoutes');

const handle = (fn) => async (req, res, next) => {
  try { res.json({ success: true, data: await fn(req) }); } catch (err) { next(err); }
};
// Signed by Stripe (raw body captured in server.js); no user auth.
router.post('/webhook', handle((req) => billing.webhook(req)));
// Public: registration needs paywall/plans before an account exists. Plans,
 // intended/live prices and the publishable key only — no IDs, no secrets.
router.get('/config', handle(() => billing.config()));
router.get('/status', protect, handle((req) => billing.status(req.user)));
router.post('/checkout', protect, handle((req) => billing.checkout(req.user, req.body?.plan, req.body?.flow)));
router.post('/verify-session', protect, handle((req) => billing.verifySession(req.user, req.body?.sessionId))); // own session only
router.post('/portal', protect, handle((req) => billing.portal(req.user)));
router.post('/resync', protect, handle((req) => billing.resync(req.user))); // own user only
// Coach-only Stripe Price ID setup (panel Billing section). Price IDs only —
// secret/webhook keys stay env-only and are reported as booleans, never values.
router.get('/stripe-settings', protect, requireCoach, handle(() => billing.stripeSettings()));
router.put('/stripe-settings', protect, requireCoach,
  handle((req) => billing.updateStripeSettings(req.user, req.body || {})));
router.post('/stripe-settings/test', protect, requireCoach,
  handle((req) => billing.testStripeSettings(req.body || {})));
router.use('/coupons', couponRoutes);
// Coach-only Everfit bundle membership (identifiers, roster, sync).
router.use('/bundle', require('./bundleRoutes'));
module.exports = router;
