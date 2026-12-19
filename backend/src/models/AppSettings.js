const mongoose = require('mongoose');

/** App-wide settings the coach can change without a deploy — ONE singleton
 *  document (`key: 'app'`): the Stripe Price IDs pasted in the coach panel
 *  Billing section (Sazon's own tiers + the Everfit bundle identifiers).
 *  A stored ID overrides the matching env fallback; clearing it (null)
 *  returns to env. Price/product IDs are not secrets. Stripe secret/webhook
 *  keys are NEVER stored here — env only (services/stripeBilling.js). */
module.exports = mongoose.model('AppSettings', new mongoose.Schema({
  key: { type: String, required: true, unique: true, default: 'app' },
  stripePriceMonthly: { type: String, default: null },
  // The $99 full-program tier's price ID (App + workouts, community,
  // coaching). stripePriceYearly below is legacy: a yearly plan was
  // planned but never configured or sold; nothing reads it anymore.
  stripePriceProgram: { type: String, default: null },
  stripePriceYearly: { type: String, default: null },
  // Everfit bundle identifiers (services/bundleService): the Stripe price
  // and/or product ID of Diana's Everfit membership, used to route its
  // webhook events to bundle access. Env fallbacks SAZON_BUNDLE_PRICE_ID /
  // SAZON_BUNDLE_PRODUCT_ID. Deliberately NOT verified against Stripe on
  // save — the Everfit product may live in a different Stripe account.
  bundlePriceId: { type: String, default: null },
  bundleProductId: { type: String, default: null },
  // Stripe Payment Link URLs per tier (secondary purchase path — Diana
  // may share them directly). Panel DB overrides env overrides the code
  // defaults in services/stripeBilling (PAYMENT_LINK_DEFAULTS).
  paymentLinkMonthly: { type: String, default: null },
  paymentLinkProgram: { type: String, default: null },
  // Learned price/product ID -> plan map for subscriptions that did not
  // come through our Checkout (payment-link purchases): recorded on first
  // sight (services/stripeBilling planForSubscription), coach-correctable
  // via the settings endpoint. Keys are price_ or prod_ IDs.
  pricePlanMap: { type: Object, default: {} },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true }));
