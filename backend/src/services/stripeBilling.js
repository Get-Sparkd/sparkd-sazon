/**
 * Stripe subscriptions for the mobile web app, two monthly tiers —
 * $21/month App only and $99/month for the full program with Diana
 * (App + workouts, community, coaching) — with a
 * 7-day free trial for NEW App-tier subscribers (Society has no trial;
 * card required up front either way,
 * auto-renews unless canceled; once per user — any prior subscription or
 * trial means no trial on resubscribe). Free coupon time is OUR database
 * (services/couponService), never a Stripe promotion code, and never burns
 * the trial.
 *
 * Checkout (hosted, no card data here), Billing Portal, signed webhooks as
 * the source of truth, plus an own-user resync for missed webhooks. No
 * hardcoded keys or Price IDs: keys are env ONLY (never the DB or any UI);
 * Price IDs are coach-settable in the panel (models/AppSettings, read on
 * every billing call so a save needs no restart) with the
 * STRIPE_PRICE_MONTHLY / STRIPE_PRICE_PROGRAM env vars as fallback. Access
 * is decided ONLY by services/entitlement (active/trialing with a future
 * period end, an active Everfit bundle membership, or a coupon grant;
 * past_due has no access). Webhook events for subscriptions matching the
 * configured Everfit bundle identifiers route to services/bundleService
 * instead of the own-subscription sync.
 *
 * The Stripe client is injectable (setStripeClient) so invoice/checkout/
 * resync/price-verification paths are testable with a mock — tests never
 * call Stripe.
 */
const Stripe = require('stripe');
const { publicWebUrl } = require('../config/env');
const User = require('../models/User');
const Subscription = require('../models/Subscription');
const StripeWebhookEvent = require('../models/StripeWebhookEvent');
const AppSettings = require('../models/AppSettings');
const { getEntitlement, isStripeEntitled } = require('./entitlement');
const bundleService = require('./bundleService');
const { isPaywallEnabled } = require('./sazon/config');

// expected* is Jake's pricing, used only to WARN when a pasted Stripe price
// differs (the coach may deliberately charge something else) — the amount
// actually charged/displayed always comes from Stripe, never from here.
const PLANS = {
  monthly: { label: 'Sparkd Sazón App', tagline: 'App only', period: '/month', intended: '$21',
    env: 'STRIPE_PRICE_MONTHLY',
    appField: 'stripePriceMonthly', bodyField: 'monthlyPriceId',
    expectedAmount: 2100, expectedCurrency: 'usd', interval: 'month',
    // Jake's real Stripe IDs (2026-12-19) — public identifiers, committed
    // as the code-level default; panel DB and env still override.
    defaultPriceId: 'price_1UoWPlEM1EIS9JqMwPh292s6', defaultProductId: 'prod_VqCpSRqb5gL9G',
    trialDays: 7 },
  program: { label: 'Sparkd Society', tagline: 'App + workouts, community, coaching',
    period: '/month', intended: '$99',
    env: 'STRIPE_PRICE_PROGRAM',
    appField: 'stripePriceProgram', bodyField: 'programPriceId',
    expectedAmount: 9900, expectedCurrency: 'usd', interval: 'month',
    defaultPriceId: 'price_1UoWPjEM1EIS9JqMTHKL5soy', defaultProductId: 'prod_VqCprbcTtl6wHC',
    // No free trial on the Society tier (Jake, 2026-12-19): charges on
    // signup. Trial follows the subscription's own status either way —
    // a trialing sub has access, per services/entitlement.
    trialDays: 0 },
};
// Stripe Payment Links for the same tiers (secondary path: Diana may
// share them directly). Public URLs, committed as defaults; panel DB
// (AppSettings.paymentLink*) overrides env overrides these.
const PAYMENT_LINK_DEFAULTS = {
  monthly: 'https://buy.stripe.com/4gM14neba0w50UP6Na4Nj1O',
  program: 'https://buy.stripe.com/6oUeVd1oo4Mlbztdby4Nj1N',
};
const PAYMENT_LINK_FIELDS = {
  monthly: { appField: 'paymentLinkMonthly', bodyField: 'paymentLinkMonthly', env: 'STRIPE_PAYMENT_LINK_MONTHLY' },
  program: { appField: 'paymentLinkProgram', bodyField: 'paymentLinkProgram', env: 'STRIPE_PAYMENT_LINK_PROGRAM' },
};
const TRIAL_DAYS = 7;
const err = (msg, statusCode) => { const e = new Error(msg); e.statusCode = statusCode; return e; };
const envValue = (name) => String(process.env[name] || '').trim() || null;
let client = null;
let injected = null;
/** Test DI: pass a mock client, or null to restore the real one. */
/** Test DI: pass a mock client, or null to restore the real one. The
 *  bundle service shares the same mock (it reads customers/subscriptions
 *  for Everfit bundle signals and reconcile). */
function setStripeClient(mock) { injected = mock || null; bundleService.setStripeClient(mock); }
function stripe() {
  if (injected) return injected;
  if (!process.env.STRIPE_SECRET_KEY) throw err('Stripe is not configured on this server.', 503);
  client = client || new Stripe(process.env.STRIPE_SECRET_KEY);
  return client;
}
const webUrl = () => publicWebUrl();
// Back-compat name; the decision itself lives in services/entitlement.
const isActive = (sub) => isStripeEntitled(sub);

// ---- Stripe Price IDs: coach panel (DB) overrides env, read per call ----

/** Effective Price ID per plan. No cache: one singleton read per billing
 *  call, so a coach save (or clear) applies immediately, no restart. */
async function effectivePrices() {
  const doc = await AppSettings.findOne({ key: 'app' }).lean();
  const out = {};
  for (const [id, p] of Object.entries(PLANS)) {
    const appPriceId = String(doc?.[p.appField] || '').trim() || null;
    const envPriceId = envValue(p.env);
    out[id] = { effectivePriceId: appPriceId || envPriceId || p.defaultPriceId || null,
      appPriceId, envPriceId, defaultPriceId: p.defaultPriceId || null,
      source: appPriceId ? 'app' : envPriceId ? 'env' : p.defaultPriceId ? 'default' : null };
  }
  return out;
}

/** Payment Link URL per plan, same resolution as price IDs:
 *  panel DB -> env -> committed default. */
async function effectivePaymentLinks() {
  const doc = await AppSettings.findOne({ key: 'app' }).lean();
  const out = {};
  for (const [id, f] of Object.entries(PAYMENT_LINK_FIELDS)) {
    const appUrl = String(doc?.[f.appField] || '').trim() || null;
    const envUrl = envValue(f.env);
    out[id] = { url: appUrl || envUrl || PAYMENT_LINK_DEFAULTS[id], appUrl, envUrl,
      defaultUrl: PAYMENT_LINK_DEFAULTS[id],
      source: appUrl ? 'app' : envUrl ? 'env' : 'default' };
  }
  return out;
}

/** Learned price/product ID -> plan map (payment-link purchases and any
 *  price the panel has not configured). */
async function storedPricePlanMap() {
  const doc = await AppSettings.findOne({ key: 'app' }).lean();
  return (doc?.pricePlanMap && typeof doc.pricePlanMap === 'object') ? doc.pricePlanMap : {};
}
async function learnPricePlan(id, plan) {
  if (!id || !PLANS[plan]) return;
  const map = await storedPricePlanMap();
  if (map[id] === plan) return;
  await AppSettings.findOneAndUpdate({ key: 'app' },
    { $set: { [`pricePlanMap.${id}`]: plan } },
    { upsert: true, setDefaultsOnInsert: true }).catch(() => {});
}
// An injected mock counts as a usable client (tests); production needs the key.
const stripeUsable = () => Boolean(injected || envValue('STRIPE_SECRET_KEY'));
/** Async now that Price IDs can live in the DB. Pass prices to reuse a read. */
async function configured(prices) {
  const p = prices || await effectivePrices();
  return Boolean(stripeUsable() && p.monthly.effectivePriceId && p.program.effectivePriceId);
}
const isTestMode = () => /^(sk|rk)_test_/.test(envValue('STRIPE_SECRET_KEY') || '');

/** Coach-only settings view. Price IDs in full (not secrets); keys as
 *  booleans ONLY — no secret/webhook value ever leaves this function. */
async function stripeSettings() {
  const prices = await effectivePrices();
  const [paymentLinks, planMap] = await Promise.all([effectivePaymentLinks(), storedPricePlanMap()]);
  return {
    prices: Object.fromEntries(Object.entries(PLANS).map(([id, p]) => [id, {
      ...prices[id], expectedAmount: p.expectedAmount,
      expectedCurrency: p.expectedCurrency, interval: p.interval }])),
    paymentLinks,
    // Learned price/product ID -> tier attributions (payment-link
    // purchases), as a list for the panel; correctable via the save.
    pricePlanMap: Object.entries(planMap).map(([id, plan]) => ({ id, plan })),
    stripe: {
      secretKeyConfigured: Boolean(envValue('STRIPE_SECRET_KEY')),
      webhookSecretConfigured: Boolean(envValue('STRIPE_WEBHOOK_SECRET')),
      publishableKeyConfigured: Boolean(envValue('STRIPE_PUBLISHABLE_KEY')),
      paywallEnabled: isPaywallEnabled(),
      testMode: isTestMode(),
    },
  };
}

const PRICE_ID_RE = /^price_[A-Za-z0-9][A-Za-z0-9_]*$/;
/** Minor units -> "$5.00" (divisor from the currency itself, so zero-decimal
 *  currencies are not divided by 100). */
function formatAmount(amount, currency) {
  if (amount == null || !currency) return null;
  try {
    const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    return fmt.format(amount / 10 ** fmt.resolvedOptions().maximumFractionDigits);
  } catch { return null; }
}

/**
 * Verify one Price ID for one plan against Stripe. Throws 400 (clear,
 * coach-facing) for bad format / not found / inactive / not recurring /
 * wrong interval or interval_count / no fixed amount, 502 when Stripe
 * itself cannot answer. A differing amount/currency is NOT an error — it
 * comes back as a warning. Without a secret key (and no injected mock)
 * only the format can be checked: status 'unverified'.
 */
async function verifyPrice(plan, priceId) {
  const p = PLANS[plan];
  if (!PRICE_ID_RE.test(priceId)) {
    // Never echo the rejected value: a pasted API key must not land in logs.
    throw err(`${p.label} price ID must be a Stripe Price ID like price_…. `
      + 'Copy the Price ID from the price in the Stripe Dashboard — not the product ID (prod_…) or an API key.', 400);
  }
  const unverified = { status: 'unverified', priceId, active: null, amount: null, currency: null,
    interval: null, intervalCount: null, formattedAmount: null,
    warning: 'Stripe secret key is not configured on the server, so this price ID could not be verified with Stripe.' };
  if (!stripeUsable()) return unverified;
  let obj;
  try {
    obj = await stripe().prices.retrieve(priceId);
  } catch (e) {
    if (e?.code === 'resource_missing' || e?.statusCode === 404) {
      throw err(`Stripe price ${priceId} was not found. Check the ID, and that it belongs to the same `
        + `Stripe account and mode (${isTestMode() ? 'test' : 'live'}) as the server's secret key.`, 400);
    }
    // Never echo Stripe's raw message: an auth error contains part of the key.
    console.error(`[billing] price verification failed type=${e?.type || 'unknown'} code=${e?.code || 'unknown'} status=${e?.statusCode || 'unknown'}`);
    throw err(e?.type === 'StripeAuthenticationError' || e?.statusCode === 401
      ? "Stripe rejected the server's secret key, so the price could not be verified. Fix STRIPE_SECRET_KEY on the server first."
      : 'Could not verify the price with Stripe right now. Nothing was saved — please try again.', 502);
  }
  if (!obj.active) {
    throw err(`Stripe price ${priceId} is inactive (archived). Reactivate it in Stripe or paste an active ${plan} price ID.`, 400);
  }
  if (!obj.recurring) {
    throw err(`Stripe price ${priceId} is a one-time price, not recurring. The ${plan} plan needs a recurring price billed every ${p.interval}.`, 400);
  }
  const { interval, interval_count: intervalCount } = obj.recurring;
  if (interval !== p.interval || intervalCount !== 1) {
    throw err(`Stripe price ${priceId} bills every ${intervalCount} ${interval}${intervalCount === 1 ? '' : 's'}, `
      + `but the ${plan} plan needs a price billed every 1 ${p.interval}.`, 400);
  }
  if (obj.unit_amount == null) {
    throw err(`Stripe price ${priceId} has no fixed amount (tiered or metered pricing). The ${plan} plan needs a flat recurring price.`, 400);
  }
  const currency = String(obj.currency || '').toLowerCase() || null;
  const formattedAmount = formatAmount(obj.unit_amount, currency);
  const warning = (obj.unit_amount !== p.expectedAmount || currency !== p.expectedCurrency)
    ? `Expected ${formatAmount(p.expectedAmount, p.expectedCurrency)} (${p.expectedCurrency.toUpperCase()}) for the ${plan} plan, `
      + `but this Stripe price is ${formattedAmount} (${String(currency).toUpperCase()}). Clients will be charged the Stripe amount.`
    : null;
  return { status: 'verified', priceId, active: true, amount: obj.unit_amount, currency,
    interval, intervalCount, formattedAmount, warning };
}

/** One body field -> {present, value}: absent = unchanged, null/'' = clear. */
function priceIdField(body, plan) {
  const field = PLANS[plan].bodyField;
  if (!body || !Object.prototype.hasOwnProperty.call(body, field)) return { present: false, value: null };
  const raw = body[field];
  if (raw === null) return { present: true, value: null };
  if (typeof raw !== 'string') throw err(`${field} must be a Stripe Price ID string, or null to clear it.`, 400);
  return { present: true, value: raw.trim() || null };
}

/**
 * Coach save: verify every ID being set BEFORE writing anything (a bad
 * program never half-saves a good monthly), reject a newly set ID that is
 * also the other plan's resulting effective ID, then upsert the singleton.
 * Clears/absent fields verify as null. An empty body is a no-op read.
 */
async function updateStripeSettings(user, body) {
  const fields = { monthly: priceIdField(body, 'monthly'), program: priceIdField(body, 'program') };
  const before = await effectivePrices();
  const resulting = {};
  for (const id of Object.keys(PLANS)) {
    resulting[id] = fields[id].present ? (fields[id].value || before[id].envPriceId)
      : before[id].effectivePriceId;
  }
  for (const [id, other] of [['monthly', 'program'], ['program', 'monthly']]) {
    if (fields[id].present && fields[id].value && fields[id].value === resulting[other]) {
      throw err(`The App only and full program plans cannot use the same Stripe price (${fields[id].value}). `
        + 'Create two recurring monthly prices in Stripe — $21/month (App only) and $99/month (full program) — and paste each ID in its own field.', 400);
    }
  }
  const verification = { monthly: null, program: null };
  for (const id of Object.keys(PLANS)) {
    if (fields[id].present && fields[id].value) verification[id] = await verifyPrice(id, fields[id].value);
  }
  const set = {};
  for (const [id, p] of Object.entries(PLANS)) if (fields[id].present) set[p.appField] = fields[id].value;
  // Payment Link URLs: same save, URL-validated (public links, not
  // secrets). Absent = unchanged, null/'' = clear back to env/default.
  for (const [id, f] of Object.entries(PAYMENT_LINK_FIELDS)) {
    if (!body || !Object.prototype.hasOwnProperty.call(body, f.bodyField)) continue;
    const raw = body[f.bodyField];
    if (raw === null || raw === '') { set[f.appField] = null; continue; }
    if (typeof raw !== 'string' || !/^https:\/\/buy\.stripe\.com\/\S+$/.test(raw.trim())) {
      throw err(`${f.bodyField} must be a Stripe Payment Link URL (https://buy.stripe.com/…), or null to clear it.`, 400);
    }
    set[f.appField] = raw.trim();
  }
  // Learned price/product -> plan attributions: an object of
  // { priceOrProductId: 'monthly' | 'program' | null } (null removes).
  const unset = {};
  if (body && body.pricePlanMap !== undefined) {
    if (!body.pricePlanMap || typeof body.pricePlanMap !== 'object' || Array.isArray(body.pricePlanMap)) {
      throw err('pricePlanMap must be an object of { priceOrProductId: plan } entries.', 400);
    }
    for (const [id, plan] of Object.entries(body.pricePlanMap)) {
      if (!/^(price|prod)_[A-Za-z0-9][A-Za-z0-9_]*$/.test(id)) throw err(`pricePlanMap key ${id} is not a Stripe price/product ID.`, 400);
      if (plan === null) unset[`pricePlanMap.${id}`] = '';
      else if (PLANS[plan]) set[`pricePlanMap.${id}`] = plan;
      else throw err(`pricePlanMap[${id}] must be 'monthly', 'program' or null.`, 400);
    }
  }
  if (Object.keys(set).length || Object.keys(unset).length) {
    await AppSettings.findOneAndUpdate({ key: 'app' },
      { ...(Object.keys(set).length ? { $set: { ...set, updatedBy: user?._id || null } } : {}),
        ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true });
  }
  return { ...(await stripeSettings()), verification };
}

/** Coach test: supplied IDs, else (absent/null/'') the effective ID; null
 *  when a plan has no ID anywhere to test. Writes nothing. */
async function testStripeSettings(body) {
  const prices = await effectivePrices();
  const verification = { monthly: null, program: null };
  for (const id of Object.keys(PLANS)) {
    const field = priceIdField(body, id);
    const priceId = (field.present && field.value) || prices[id].effectivePriceId;
    if (priceId) verification[id] = await verifyPrice(id, priceId);
  }
  return { verification };
}

async function config() {
  const prices = await effectivePrices();
  const plans = [];
  for (const [id, p] of Object.entries(PLANS)) {
    // Per plan, Nutra Vida style: the amount shown is the STORE's amount or
    // nothing — never our intended prices dressed up as real. One good plan
    // is purchasable even when the other is broken, and the reason code lets
    // coach/dev see exactly which piece is missing (no IDs or secrets here).
    let price = null; let amount = null; let reason = null;
    if (!stripeUsable()) reason = 'key_missing';
    else if (!prices[id].effectivePriceId) reason = 'id_missing';
    else {
      try {
        const obj = await stripe().prices.retrieve(prices[id].effectivePriceId);
        if (!obj.active) reason = 'inactive';
        else if (obj.unit_amount == null) reason = 'unavailable';
        else { amount = obj.unit_amount; price = formatAmount(obj.unit_amount, obj.currency); }
      } catch { reason = 'unavailable'; } // wrong ID, or test ID with live key (or reverse)
    }
    plans.push({ id, label: p.label, name: p.label, tagline: p.tagline, period: p.period,
      intended: p.intended, price, amount,
      available: Boolean(price), reason,
      paymentLink: (await effectivePaymentLinks())[id].url, trialDays: p.trialDays,
      differsFromIntended: amount != null && amount !== p.expectedAmount });
  }
  return { configured: (await configured(prices)) && plans.every((p) => p.price),
    testMode: isTestMode(),
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || null, trialDays: TRIAL_DAYS, plans,
    // THE source of truth: the frontend reads this, no Vite flag to forget.
    anyAvailable: plans.some((p) => p.available), paywallEnabled: isPaywallEnabled() };
}

/** Once per user: trialUsed (webhook-stamped) or ANY prior Stripe
 *  subscription record disqualifies. Coupon grants do not. */
const trialEligible = (user, subscriptions) => !user?.trialUsed && subscriptions.length === 0;

async function status(userOrId) {
  const user = userOrId?._id ? userOrId : await User.findById(userOrId).lean();
  const ent = await getEntitlement(user || userOrId);
  const sub = ent.subscription;
  return {
    hasSubscription: Boolean(sub),
    status: sub?.status || 'none',
    // Real billing access (Stripe or coupon), not the dev/coach bypass —
    // the guard only runs when the paywall is on and bypasses coach itself.
    isActive: ent.billingActive,
    source: ent.stripeActive ? 'stripe' : ent.bundleActive ? 'bundle' : ent.coupon ? 'coupon' : null,
    bundle: ent.bundle ? { status: ent.bundle.status,
      currentPeriodEnd: ent.bundle.currentPeriodEnd || null,
      cancelAtPeriodEnd: Boolean(ent.bundle.cancelAtPeriodEnd),
      source: ent.bundle.source || null } : null,
    provider: sub ? 'stripe' : null, plan: sub?.plan || null,
    amount: sub?.amount ?? null, currency: sub?.currency || null,
    currentPeriodEnd: sub?.currentPeriodEnd || null,
    willCancelAtPeriodEnd: Boolean(sub?.willCancelAtPeriodEnd),
    trialEnd: sub?.trialEnd || null,
    trialUsed: Boolean(user?.trialUsed),
    trialEligible: trialEligible(user, ent.subscriptions),
    trialDays: TRIAL_DAYS,
    coupon: ent.coupon ? { code: ent.coupon.code, freeUntil: ent.coupon.freeUntil, lifetime: Boolean(ent.coupon.lifetime) } : null,
    hasStripeCustomer: Boolean(user?.stripeCustomerId),
  };
}

async function customerFor(user) {
  if (user.stripeCustomerId) return user.stripeCustomerId;
  const customer = await stripe().customers.create(
    { email: user.email, name: [user.firstName, user.lastName].filter(Boolean).join(' ') || undefined,
      metadata: { userId: String(user._id) } },
    { idempotencyKey: `sazon-customer-${user._id}` });
  await User.findByIdAndUpdate(user._id, { stripeCustomerId: customer.id });
  return customer.id;
}

async function checkout(user, plan, flow) {
  if (!PLANS[plan]) throw err('plan must be monthly or program', 400);
  // Per-plan: a set App-only price checks out even if program is still missing.
  // Client-clean message either way; the coach settings endpoint says which
  // piece (key vs price ID) is actually missing.
  const priceId = (await effectivePrices())[plan].effectivePriceId;
  if (!stripeUsable() || !priceId) {
    throw err('Subscription setup is incomplete, so checkout is not available yet. Please try again later.', 503);
  }
  const ent = await getEntitlement(user);
  if (ent.coupon?.lifetime) {
    throw err('You have free access for life — there is nothing to subscribe to.', 409);
  }
  if (ent.stripeActive) {
    throw err('You already have an active subscription — manage it in the Billing Portal instead of subscribing twice.', 409);
  }
  // The 7-day trial is an App-tier perk only (Jake, 2026-12-19): Sparkd
  // Society charges on signup. Once-per-user still applies within the
  // App tier — any prior subscription or trial means no second trial.
  const trial = PLANS[plan].trialDays > 0 && trialEligible(user, ent.subscriptions);
  const session = await stripe().checkout.sessions.create({
    mode: 'subscription',
    customer: await customerFor(user),
    client_reference_id: String(user._id),
    line_items: [{ price: priceId, quantity: 1 }],
    allow_promotion_codes: false, // coupons are ours, in-app
    payment_method_collection: 'always', // card required up front
    metadata: { userId: String(user._id), plan },
    subscription_data: {
      metadata: { userId: String(user._id), plan },
      ...(trial ? { trial_period_days: PLANS[plan].trialDays } : {}),
    },
    success_url: `${webUrl()}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    // Cancel returns to the screen they came from: registration step 2 or
    // the finish-payment screen. Enum only, never a caller-supplied URL.
    cancel_url: `${webUrl()}${flow === 'registration' ? '/register/payment' : '/resubscribe'}?canceled=1`,
  });
  return { url: session.url, trialDays: trial ? PLANS[plan].trialDays : 0 };
}

async function portal(user) {
  if (!user.stripeCustomerId) throw err('No Stripe customer for this account yet.', 400);
  const session = await stripe().billingPortal.sessions.create(
    { customer: user.stripeCustomerId, return_url: `${webUrl()}/settings` });
  return { url: session.url };
}

const ts = (v) => (v ? new Date(v * 1000) : null);

/**
 * Apply one Stripe subscription object. Returns {applied|ignored|unknownUser}.
 * Ordering: an event strictly older than the last applied to this sub is
 * ignored (equal timestamps apply — Stripe `created` is second-granular).
 * `force` (resync: authoritative current state) always applies and never
 * regresses lastEventCreated. Unknown user is reported, never swallowed.
 */
const ciEmail = (email) => new RegExp(`^${String(email).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');

/** Which plan does this subscription's price belong to? Effective
 *  (panel/env/default) price IDs first, then the learned price/product
 *  map (payment-link purchases), then the committed product IDs, then
 *  checkout metadata, then — for a price never seen before — the amount:
 *  $21.00 is the App tier, $99.00 is Society, and the attribution is
 *  LEARNED (stored) so later events resolve by ID. Last resort: the
 *  App-only monthly default. */
async function planForSubscription(price, effective, obj) {
  if (price.id && price.id === effective.monthly.effectivePriceId) return 'monthly';
  if (price.id && price.id === effective.program.effectivePriceId) return 'program';
  const map = await storedPricePlanMap();
  if (price.id && map[price.id]) return map[price.id];
  if (price.product && map[price.product]) return map[price.product];
  if (price.product && price.product === PLANS.monthly.defaultProductId) return 'monthly';
  if (price.product && price.product === PLANS.program.defaultProductId) return 'program';
  if (['monthly', 'program'].includes(obj.metadata?.plan)) return obj.metadata.plan;
  if (price.unit_amount != null) {
    const byAmount = Object.entries(PLANS).find(([, p]) => p.expectedAmount === price.unit_amount);
    if (byAmount) {
      await learnPricePlan(price.id, byAmount[0]);
      if (price.product) await learnPricePlan(price.product, byAmount[0]);
      return byAmount[0];
    }
  }
  return price.recurring?.interval === 'month' ? 'monthly' : null;
}

async function syncSubscription(obj, fallbackUserId, { event = null, force = false } = {}) {
  if (!obj?.id) return { ignored: 'no subscription id' };
  const customerId = typeof obj.customer === 'string' ? obj.customer : obj.customer?.id;
  let user = (obj.metadata?.userId && await User.findById(obj.metadata.userId).catch(() => null))
    || (fallbackUserId && await User.findById(fallbackUserId).catch(() => null))
    || (customerId && await User.findOne({ stripeCustomerId: customerId }));
  if (!user && customerId) {
    // Payment-link purchases carry no metadata and an unknown customer:
    // fall back to the email Stripe collected at the link checkout. On a
    // match the sync below stamps the customer id onto the account, so
    // later events resolve directly.
    try {
      const cust = await stripe().customers.retrieve(customerId);
      if (cust?.email) user = await User.findOne({ email: ciEmail(cust.email) });
    } catch { /* no email route — stays unknownUser */ }
  }
  if (!user) return { unknownUser: true, stripeSubscriptionId: obj.id };

  const existing = await Subscription.findOne({ stripeSubscriptionId: obj.id }).lean();
  const eventCreated = event?.created ? ts(event.created) : null;
  if (!force && eventCreated && existing?.lastEventCreated
      && eventCreated < new Date(existing.lastEventCreated)) {
    return { ignored: 'out-of-order event', stripeSubscriptionId: obj.id };
  }

  const item = obj.items?.data?.[0] || {};
  const price = item.price || {};
  const effective = await effectivePrices();
  const plan = await planForSubscription(price, effective, obj);
  const fields = {
    userId: user._id, tenantId: user.tenantId, provider: 'stripe',
    stripeCustomerId: customerId, stripeSubscriptionId: obj.id, stripePriceId: price.id || null,
    plan, status: obj.status,
    currentPeriodStart: ts(obj.current_period_start || item.current_period_start),
    currentPeriodEnd: ts(obj.current_period_end || item.current_period_end),
    willCancelAtPeriodEnd: Boolean(obj.cancel_at_period_end),
    canceledAt: ts(obj.canceled_at), cancelAt: ts(obj.cancel_at), endedAt: ts(obj.ended_at),
    trialStart: ts(obj.trial_start), trialEnd: ts(obj.trial_end),
    amount: price.unit_amount ?? null, currency: price.currency || null,
    interval: price.recurring?.interval || null, intervalCount: price.recurring?.interval_count ?? null,
    lastSyncedAt: new Date(),
    ...(eventCreated && (!existing?.lastEventCreated || eventCreated >= new Date(existing.lastEventCreated))
      ? { lastEventCreated: eventCreated, lastEventId: event.id, lastEventType: event.type } : {}),
  };
  await Subscription.findOneAndUpdate({ stripeSubscriptionId: obj.id }, fields,
    { upsert: true, new: true, runValidators: true });
  // Customer id + trial stamp only. users.subscription is deprecated:
  // nothing reads or writes it; Subscription + CouponRedemption are truth.
  const trialed = obj.status === 'trialing' || obj.trial_start || obj.trial_end;
  await User.findByIdAndUpdate(user._id, {
    ...(customerId ? { stripeCustomerId: customerId } : {}),
    ...(trialed && !user.trialUsed ? { trialUsed: true, trialUsedAt: ts(obj.trial_start) || new Date() } : {}),
  });
  return { applied: true, stripeSubscriptionId: obj.id };
}

async function handleCustomerDeleted(obj, event) {
  const customerId = obj.id;
  const eventCreated = event?.created ? ts(event.created) : new Date();
  const subs = await Subscription.find({ stripeCustomerId: customerId }).lean();
  for (const sub of subs) {
    if (sub.lastEventCreated && eventCreated < new Date(sub.lastEventCreated)) continue;
    await Subscription.findByIdAndUpdate(sub._id, {
      status: 'canceled', endedAt: sub.endedAt || eventCreated, canceledAt: sub.canceledAt || eventCreated,
      willCancelAtPeriodEnd: false, lastSyncedAt: new Date(),
      lastEventCreated: eventCreated, lastEventId: event?.id, lastEventType: event?.type,
    });
  }
  // Detach the dead customer so a future checkout mints a fresh one.
  // trialUsed and subscription history stay — no second trial via deletion.
  await User.updateMany({ stripeCustomerId: customerId }, { $unset: { stripeCustomerId: '' } });
  return { applied: true };
}

/** Route one subscription object: Everfit bundle subscriptions (price or
 *  product matches the configured bundle identifiers) go to the bundle
 *  service; everything else is an own Sazon subscription. */
async function routeSubscription(subObj, hint, opts) {
  if (subObj && bundleService.matchesBundle(subObj, await bundleService.effectiveBundleIds())) {
    return bundleService.applyStripeSubscription(subObj, opts);
  }
  return syncSubscription(subObj, hint, opts);
}

/** Heuristic for the unknown-user branch: does this subscription look
 *  like one of OURS (checkout metadata, a known Stripe customer, or one
 *  of the configured plan prices)? A subscription that is none of those —
 *  some other product sharing Diana's Stripe account — is foreign: its
 *  events are acknowledged and ignored, never retried forever as
 *  "unknown user". Bundle subscriptions never reach this check (they are
 *  routed first and matched by email instead). */
async function looksLikeOwnSubscription(obj) {
  if (obj?.metadata?.userId) return true;
  const customerId = typeof obj?.customer === 'string' ? obj.customer : obj?.customer?.id;
  if (customerId && await User.findOne({ stripeCustomerId: customerId }).select('_id').lean()) return true;
  const priceId = obj?.items?.data?.[0]?.price?.id;
  if (priceId) {
    const prices = await effectivePrices();
    if ([prices.monthly.effectivePriceId, prices.program.effectivePriceId].includes(priceId)) return true;
  }
  return false;
}

async function handleEvent(event) {
  const obj = event.data.object;
  let result = { ignored: 'unhandled type' };
  let subObj = null; // the subscription behind the event, for the foreign check
  if (event.type === 'checkout.session.completed' && obj.subscription) {
    subObj = typeof obj.subscription === 'string'
      ? await stripe().subscriptions.retrieve(obj.subscription) : obj.subscription;
    result = await routeSubscription(subObj, obj.client_reference_id || obj.metadata?.userId, { event });
  } else if (event.type === 'customer.subscription.trial_will_end') {
    subObj = obj;
    result = await routeSubscription(obj, null, { event });
    console.info(`[billing] trial_will_end sub=${obj.id} trialEnd=${ts(obj.trial_end)?.toISOString() || 'unknown'}`);
  } else if (event.type.startsWith('customer.subscription.')) {
    subObj = obj;
    result = await routeSubscription(obj, null, { event });
  } else if (['invoice.paid', 'invoice.payment_failed'].includes(event.type)) {
    const id = (typeof obj.subscription === 'string' ? obj.subscription : obj.subscription?.id)
      || obj.parent?.subscription_details?.subscription;
    // Re-read the subscription: trial->active, or payment failure -> past_due
    // (which entitlement treats as no access) comes from Stripe, not a guess.
    if (id) {
      subObj = await stripe().subscriptions.retrieve(id);
      result = await routeSubscription(subObj, null, { event });
    } else result = { ignored: 'invoice without subscription' };
  } else if (event.type === 'customer.deleted') {
    result = await handleCustomerDeleted(obj, event);
  }
  if (result.unknownUser) {
    if (subObj && !(await looksLikeOwnSubscription(subObj))) return { ignored: 'foreign subscription' };
    // Fail the delivery so Stripe retries (the user/customer link may land
    // moments later) instead of marking it processed and losing it forever.
    throw err(`Stripe event ${event.id} (${event.type}) has no known user yet; retry.`, 503);
  }
  return result;
}

/** Claim an event: fresh insert, or reclaim failed/stale-processing. Only a
 *  processed event (or one actively processing; legacy no-status rows count as processed) is a duplicate. */
async function claimEvent(event) {
  try {
    await StripeWebhookEvent.create({ eventId: event.id, type: event.type, status: 'processing' });
    return true;
  } catch (e) { if (e.code !== 11000) throw e; }
  const stale = new Date(Date.now() - 5 * 60 * 1000);
  const reclaimed = await StripeWebhookEvent.findOneAndUpdate(
    { eventId: event.id, $or: [{ status: 'failed' }, { status: 'processing', updatedAt: { $lt: stale } }] },
    { $set: { status: 'processing', type: event.type }, $inc: { attempts: 1 } }, { new: true });
  return Boolean(reclaimed);
}

async function webhook(req) {
  if (!process.env.STRIPE_WEBHOOK_SECRET) throw err('STRIPE_WEBHOOK_SECRET is not configured.', 503);
  let event;
  try {
    event = stripe().webhooks.constructEvent(req.rawBody, req.headers['stripe-signature'],
      process.env.STRIPE_WEBHOOK_SECRET);
  } catch { throw err('Invalid Stripe signature.', 400); }
  if (!(await claimEvent(event))) return { received: true, duplicate: true };
  try {
    const result = await handleEvent(event);
    await StripeWebhookEvent.findOneAndUpdate({ eventId: event.id },
      { status: 'processed', processedAt: new Date(), lastError: null });
    return { received: true, ...(result.ignored ? { ignored: result.ignored } : {}) };
  } catch (e) {
    await StripeWebhookEvent.findOneAndUpdate({ eventId: event.id },
      { status: 'failed', lastError: String(e.message || e).slice(0, 500) });
    throw e;
  }
}

/** Own-user resync after a missed webhook: re-read this customer's
 *  subscriptions from Stripe and apply them as current truth. */
async function resync(user) {
  if (!user.stripeCustomerId) return status(user);
  const list = await stripe().subscriptions.list(
    { customer: user.stripeCustomerId, status: 'all', limit: 100 });
  for (const sub of list.data || []) await syncSubscription(sub, user._id, { force: true });
  return status(await User.findById(user._id).lean() || user);
}

/** Success return before the webhook: verify the Checkout Session with
 *  Stripe server-side (never trust the redirect), confirm it belongs to
 *  THIS user, and sync its subscription as current truth. The webhook
 *  landing later applies the same state idempotently — no bounce loop. */
async function verifySession(user, sessionId) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(String(sessionId || ''))) throw err('A valid Checkout session id is required.', 400);
  if (!stripeUsable()) throw err('Subscription setup is incomplete, so checkout is not available yet. Please try again later.', 503);
  let session;
  try { session = await stripe().checkout.sessions.retrieve(sessionId, { expand: ['subscription'] }); }
  catch { throw err('That Checkout session could not be verified.', 404); }
  const owner = session.client_reference_id || session.metadata?.userId;
  if (String(owner || '') !== String(user._id)) throw err('That Checkout session belongs to a different account.', 403);
  if (session.status === 'complete' && session.subscription) {
    const sub = typeof session.subscription === 'string'
      ? await stripe().subscriptions.retrieve(session.subscription) : session.subscription;
    await syncSubscription(sub, user._id, { force: true });
  }
  return status(await User.findById(user._id).lean() || user);
}

module.exports = {
  config, status, checkout, portal, webhook, resync, verifySession, isActive, configured,
  syncSubscription, handleEvent, setStripeClient, trialEligible, TRIAL_DAYS,
  effectivePrices, stripeSettings, updateStripeSettings, testStripeSettings,
  effectivePaymentLinks, planForSubscription, PAYMENT_LINK_DEFAULTS,
};
