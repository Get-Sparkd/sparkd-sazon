const mongoose = require('mongoose');

/** Stripe subscription state. Signed webhooks (and own-user resync) are the
 *  source of truth — never the deprecated embedded users.subscription. */
const STRIPE_STATUSES = ['incomplete', 'incomplete_expired', 'trialing', 'active',
  'past_due', 'canceled', 'unpaid', 'paused'];
const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tenantId: { type: String, required: true, index: true },
  provider: { type: String, enum: ['stripe'], required: true, default: 'stripe' },
  stripeCustomerId: { type: String, index: true },
  stripeSubscriptionId: { type: String },
  stripePriceId: { type: String },
  plan: { type: String, enum: ['monthly', 'program', null], default: null },
  status: { type: String, enum: STRIPE_STATUSES, default: 'incomplete' }, // Stripe's 8, verbatim
  currentPeriodStart: Date,
  currentPeriodEnd: Date,
  willCancelAtPeriodEnd: { type: Boolean, default: false },
  canceledAt: { type: Date, default: null },
  cancelAt: { type: Date, default: null },
  endedAt: { type: Date, default: null },
  trialStart: { type: Date, default: null },
  trialEnd: { type: Date, default: null },
  amount: { type: Number, default: null }, // minor units, Stripe unit_amount
  currency: { type: String, default: null },
  interval: { type: String, default: null },
  intervalCount: { type: Number, default: null },
  // Out-of-order guard: a webhook older than the last applied to THIS
  // subscription is ignored (Stripe does not guarantee delivery order).
  lastEventCreated: { type: Date, default: null },
  lastEventId: { type: String, default: null },
  lastEventType: { type: String, default: null },
  lastSyncedAt: Date,
}, { timestamps: true });
schema.index({ stripeSubscriptionId: 1 },
  { unique: true, partialFilterExpression: { stripeSubscriptionId: { $type: 'string' } } });
const Subscription = mongoose.model('Subscription', schema);
Subscription.STRIPE_STATUSES = STRIPE_STATUSES;
module.exports = Subscription;
