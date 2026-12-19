const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const bundle = require('../services/bundleService');

const router = express.Router();

/**
 * Machine-to-machine signals from OUTSIDE systems, mounted at
 * /api/v1/integrations. No user auth — every route authenticates with the
 * INTEGRATIONS_SHARED_SECRET env value in the `x-integrations-secret`
 * header (timing-safe compare). Fail closed: no secret configured on the
 * server = 503 for everything, a wrong secret = 401.
 */
function requireIntegrationSecret(req, res, next) {
  const expected = String(process.env.INTEGRATIONS_SHARED_SECRET || '');
  if (!expected) {
    return res.status(503).json({ success: false, message: 'INTEGRATIONS_SHARED_SECRET is not configured on this server.' });
  }
  const given = String(req.headers['x-integrations-secret'] || '');
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ success: false, message: 'Invalid integration secret.' });
  }
  return next();
}
router.use(requireIntegrationSecret);

const bundleAccessSchema = z.object({
  email: z.string().trim().email(),
  status: z.enum(bundle.BUNDLE_STATUSES),
  externalSubscriptionId: z.string().trim().min(1).optional(),
  currentPeriodEnd: z.string().datetime().optional(),
  cancelAtPeriodEnd: z.boolean().optional(),
  // When the outside system observed the change; ordering guard input.
  // Omitted = the signal is current truth as of now.
  eventAt: z.string().datetime().optional(),
});

/**
 * POST /api/v1/integrations/bundle-access — the Zapier path for the
 * separate-Stripe-account case: a Zap on Diana's Everfit Stripe account
 * (subscription created/canceled, payment failed) posts the client's
 * email + new status here, and the ONE bundle apply function does the
 * rest (services/bundleService).
 */
router.post('/bundle-access', async (req, res, next) => {
  try {
    const parsed = bundleAccessSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ success: false,
        message: `Invalid bundle-access payload: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` });
    }
    const body = parsed.data;
    const result = await bundle.applyBundleSignal({
      email: body.email,
      status: body.status,
      stripeCustomerId: null,
      stripeSubscriptionId: body.externalSubscriptionId || null,
      currentPeriodEnd: body.currentPeriodEnd ? new Date(body.currentPeriodEnd) : null,
      cancelAtPeriodEnd: Boolean(body.cancelAtPeriodEnd),
      source: 'zapier',
      eventAt: body.eventAt ? new Date(body.eventAt) : new Date(),
      eventId: null,
    });
    return res.json({ success: true, data: result });
  } catch (err) { return next(err); }
});

module.exports = router;
