const mongoose = require('mongoose');

/**
 * A bundle signal for an email that has no Sazon account yet. Everfit
 * clients pay Diana in Everfit BEFORE they ever open Sazon, so the first
 * webhook/Zapier signal usually lands here; when that email registers,
 * authService links the record onto the new user (bundleService
 * .linkPendingForUser) and deletes this row. Also the coach's manual-link
 * source when a client registered with a different email than Everfit
 * bills. One row per lowercase email.
 */
const schema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
  status: {
    type: String,
    enum: ['incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused'],
    default: 'incomplete',
  },
  stripeCustomerId: { type: String, default: null },
  stripeSubscriptionId: { type: String, default: null },
  currentPeriodEnd: { type: Date, default: null },
  cancelAtPeriodEnd: { type: Boolean, default: false },
  source: { type: String, enum: ['stripe_webhook', 'zapier', 'manual'], default: 'manual' },
  lastEventAt: { type: Date, default: null },
  lastEventId: { type: String, default: null },
  lastSyncedAt: { type: Date, default: null },
}, { timestamps: true });

module.exports = mongoose.model('PendingBundle', schema);
