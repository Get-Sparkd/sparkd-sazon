/**
 * Everfit bundle membership: Diana's $99/month Everfit clients get Sazon
 * free while that Everfit subscription is active, and lose it when the
 * subscription lapses — everyone else pays through Sazon's own tiers
 * ($21/month App only, $99/month full program; services/stripeBilling).
 *
 * Two signal paths, ONE apply function (applyBundleSignal):
 *  a) Direct Stripe webhooks — when the Everfit product lives in Sazon's
 *     own Stripe account, stripeBilling's webhook handler recognizes the
 *     subscription (configured price/product ID) and routes its events
 *     here instead of the own-subscription sync.
 *  b) A Zapier-posted signal (routes/integrationRoutes) for the case where
 *     Everfit bills through a SEPARATE Stripe account whose webhooks
 *     Sazon cannot receive.
 * Plus coach manual grant/revoke/link (panel + MCP) and a reconcile
 * against Stripe (syncFromStripe) that repairs missed webhooks.
 *
 * Status rule — the app's existing no-grace rule, same as own subs:
 * active/trialing with a future period end = access; past_due and every
 * other status = no access; cancel_at_period_end stays ON until the
 * period end (Stripe keeps the status 'active' until then).
 *
 * Matching is by the email Everfit bills, case-insensitive, against Sazon
 * user emails. A signal for an unknown email becomes a PendingBundle row
 * and links automatically when that email registers.
 *
 * Ordering: every record carries lastEventAt; a signal older than the
 * last applied one is ignored (Stripe does not guarantee delivery
 * order), unless `force` is set (coach override, reconcile, manual link).
 * A coach manual fix stamps lastEventAt = now, so a stale webhook cannot
 * undo it — but a NEWER Stripe event still wins, because Stripe is the
 * truth about whether Diana is being paid.
 */
const Stripe = require('stripe');
const User = require('../models/User');
const PendingBundle = require('../models/PendingBundle');
const AppSettings = require('../models/AppSettings');
const Subscription = require('../models/Subscription');

const BUNDLE_STATUSES = Subscription.STRIPE_STATUSES;
const err = (msg, statusCode) => { const e = new Error(msg); e.statusCode = statusCode; return e; };
const envValue = (name) => String(process.env[name] || '').trim() || null;
const normEmail = (email) => String(email || '').trim().toLowerCase() || null;

// The Stripe client is injectable so tests never call Stripe; the billing
// service forwards its own mock here (stripeBilling.setStripeClient).
let injected = null;
function setStripeClient(mock) { injected = mock || null; }
let client = null;
function stripe() {
  if (injected) return injected;
  if (!process.env.STRIPE_SECRET_KEY) throw err('Stripe is not configured on this server.', 503);
  client = client || new Stripe(process.env.STRIPE_SECRET_KEY);
  return client;
}
const stripeUsable = () => Boolean(injected || envValue('STRIPE_SECRET_KEY'));

/**
 * THE bundle access test (pure): active/trialing AND a period end in the
 * future. A null period end counts ONLY for coach/Zapier records, where a
 * human or Diana's own automation vouches for the membership and no
 * Stripe clock exists; a Stripe-sourced record without a period end is
 * not trusted (mirrors entitlement's own-sub rule: null end = no access).
 */
function isBundleEntitled(bundle, now = new Date()) {
  if (!bundle || !['active', 'trialing'].includes(bundle.status)) return false;
  if (bundle.currentPeriodEnd) return new Date(bundle.currentPeriodEnd) > now;
  return bundle.source === 'manual' || bundle.source === 'zapier';
}

// ---- Bundle identifiers: coach panel (DB) overrides env, read per call ----

async function effectiveBundleIds() {
  const doc = await AppSettings.findOne({ key: 'app' }).lean();
  const pick = (appVal, envName) => {
    const app = String(appVal || '').trim() || null;
    const env = envValue(envName);
    return { effectiveId: app || env, appId: app, envId: env, source: app ? 'app' : env ? 'env' : null };
  };
  return {
    price: pick(doc?.bundlePriceId, 'SAZON_BUNDLE_PRICE_ID'),
    product: pick(doc?.bundleProductId, 'SAZON_BUNDLE_PRODUCT_ID'),
  };
}

async function bundleSettings() {
  const ids = await effectiveBundleIds();
  return { ...ids,
    integrationsSecretConfigured: Boolean(envValue('INTEGRATIONS_SHARED_SECRET')),
    stripeUsable: stripeUsable() };
}

const PRICE_ID_RE = /^price_[A-Za-z0-9][A-Za-z0-9_]*$/;
const PRODUCT_ID_RE = /^prod_[A-Za-z0-9][A-Za-z0-9_]*$/;
/** One settings field -> {present, value}: absent = unchanged, null/'' =
 *  clear. Format-checked ONLY (never verified against Sazon's Stripe: the
 *  Everfit product may live in another account, where the ID legitimately
 *  does not resolve here). */
function bundleIdField(body, field, re, kind) {
  if (!body || !Object.prototype.hasOwnProperty.call(body, field)) return { present: false, value: null };
  const raw = body[field];
  if (raw === null) return { present: true, value: null };
  if (typeof raw !== 'string') throw err(`${field} must be a Stripe ${kind} ID string, or null to clear it.`, 400);
  const value = raw.trim() || null;
  if (value && !re.test(value)) {
    // Never echo the rejected value: a pasted API key must not land in logs.
    throw err(`${field} must be a Stripe ${kind} ID like ${kind === 'price' ? 'price_' : 'prod_'}…. `
      + 'Copy it from the Everfit product in Stripe — not an API key.', 400);
  }
  return { present: true, value };
}

async function updateBundleSettings(user, body) {
  const price = bundleIdField(body, 'bundlePriceId', PRICE_ID_RE, 'price');
  const product = bundleIdField(body, 'bundleProductId', PRODUCT_ID_RE, 'product');
  const before = await effectiveBundleIds();
  const resultingPrice = price.present ? (price.value || before.price.envId) : before.price.effectiveId;
  const resultingProduct = product.present ? (product.value || before.product.envId) : before.product.effectiveId;
  if (resultingPrice && resultingPrice === resultingProduct) {
    throw err('The bundle price ID and product ID cannot be the same value — one is the price (price_…), the other the product (prod_…).', 400);
  }
  const set = {};
  if (price.present) set.bundlePriceId = price.value;
  if (product.present) set.bundleProductId = product.value;
  if (Object.keys(set).length) {
    await AppSettings.findOneAndUpdate({ key: 'app' },
      { $set: { ...set, updatedBy: user?._id || null } },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true });
  }
  return bundleSettings();
}

/** Does this Stripe subscription object belong to the Everfit bundle?
 *  Any line item whose price ID or product ID matches a configured
 *  identifier. With nothing configured, nothing matches — own-sub
 *  handling is completely undisturbed until Diana sets the IDs. */
function matchesBundle(obj, ids) {
  const priceId = ids?.price?.effectiveId || null;
  const productId = ids?.product?.effectiveId || null;
  if (!priceId && !productId) return false;
  const items = obj?.items?.data || [];
  return items.some((item) => {
    const price = item?.price || {};
    return (priceId && price.id === priceId) || (productId && price.product === productId);
  });
}

// ---- The ONE apply function ----

const findUserByEmail = (email) => (email
  ? User.findOne({ email: new RegExp(`^${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') })
  : null);

/**
 * Apply one bundle status signal to a user (matched) or a pending record
 * (unmatched). Signal: { email, status, stripeCustomerId,
 * stripeSubscriptionId, currentPeriodEnd, cancelAtPeriodEnd, source,
 * eventAt, eventId, force }. Stale signals (eventAt older than the
 * record's lastEventAt) are ignored unless force. Fields a signal omits
 * keep their already-known values — a cancellation signal that lacks the
 * customer id must not erase it.
 */
async function applyBundleSignal(signal) {
  const status = signal.status;
  if (!BUNDLE_STATUSES.includes(status)) throw err(`Unknown bundle status: ${status}`, 400);
  const eventAt = signal.eventAt ? new Date(signal.eventAt) : new Date();

  // Target resolution, strongest identity first: the subscription id we
  // already know (email changes happen), then the billed email.
  let user = null; let pending = null;
  if (signal.stripeSubscriptionId) {
    user = await User.findOne({ 'bundle.stripeSubscriptionId': signal.stripeSubscriptionId });
    if (!user) pending = await PendingBundle.findOne({ stripeSubscriptionId: signal.stripeSubscriptionId });
  }
  const email = normEmail(signal.email) || normEmail(user?.bundle?.email) || normEmail(pending?.email);
  if (!user && email) user = await findUserByEmail(email);
  if (!user && !pending && email) pending = await PendingBundle.findOne({ email });
  if (!user && !pending && !email) return { applied: false, ignored: 'no email or known subscription' };

  const current = user ? user.bundle : pending;
  if (!signal.force && current?.lastEventAt && eventAt < new Date(current.lastEventAt)) {
    return { applied: false, ignored: 'stale signal', email: email || current.email || null };
  }
  const next = {
    status,
    stripeCustomerId: signal.stripeCustomerId ?? current?.stripeCustomerId ?? null,
    stripeSubscriptionId: signal.stripeSubscriptionId ?? current?.stripeSubscriptionId ?? null,
    currentPeriodEnd: signal.currentPeriodEnd !== undefined ? signal.currentPeriodEnd : (current?.currentPeriodEnd ?? null),
    cancelAtPeriodEnd: signal.cancelAtPeriodEnd !== undefined ? Boolean(signal.cancelAtPeriodEnd) : Boolean(current?.cancelAtPeriodEnd),
    source: signal.source,
    lastEventAt: eventAt,
    lastEventId: signal.eventId ?? current?.lastEventId ?? null,
    lastSyncedAt: new Date(),
  };
  if (user) {
    user.bundle = { ...next, email: email || user.bundle?.email || user.email };
    await user.save();
    return { applied: true, linked: true, userId: user._id, email: user.bundle.email, status };
  }
  const saved = await PendingBundle.findOneAndUpdate({ email },
    { $set: { ...next } }, { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true });
  return { applied: true, pending: true, email: saved.email, status };
}

/** Webhook path: a Stripe subscription object -> bundle signal. The
 *  billed email comes from the Stripe Customer (subscriptions do not
 *  carry one); if it cannot be read, fall back to matching by the
 *  subscription id alone. */
async function applyStripeSubscription(obj, { event } = {}) {
  let email = null;
  const customerId = typeof obj?.customer === 'string' ? obj.customer : obj?.customer?.id || null;
  if (customerId) {
    try { email = normEmail((await stripe().customers.retrieve(customerId))?.email); } catch { email = null; }
  }
  const item = obj?.items?.data?.[0] || {};
  return applyBundleSignal({
    email,
    status: obj.status,
    stripeCustomerId: customerId,
    stripeSubscriptionId: obj.id,
    currentPeriodEnd: obj.current_period_end ? new Date(obj.current_period_end * 1000)
      : item.current_period_end ? new Date(item.current_period_end * 1000) : null,
    cancelAtPeriodEnd: Boolean(obj.cancel_at_period_end),
    source: 'stripe_webhook',
    eventAt: event?.created ? new Date(event.created * 1000) : new Date(),
    eventId: event?.id || null,
  });
}

/** Registration hook: if a pending record exists for this user's email,
 *  move it onto the account and delete the pending row. Returns the
 *  apply result or null. Never throws into the registration flow's caller
 *  beyond what registration already surfaces — a link failure must not
 *  strand a half-created account, so callers may ignore the result. */
async function linkPendingForUser(user) {
  const email = normEmail(user?.email);
  if (!email) return null;
  const pending = await PendingBundle.findOne({ email });
  if (!pending) return null;
  const result = await applyBundleSignal({
    email,
    status: pending.status,
    stripeCustomerId: pending.stripeCustomerId,
    stripeSubscriptionId: pending.stripeSubscriptionId,
    currentPeriodEnd: pending.currentPeriodEnd,
    cancelAtPeriodEnd: pending.cancelAtPeriodEnd,
    source: pending.source,
    eventAt: pending.lastEventAt || new Date(),
    eventId: pending.lastEventId,
    force: true,
  });
  if (result.applied) await PendingBundle.deleteOne({ _id: pending._id });
  return result;
}

// ---- Coach manual overrides (panel + MCP) ----

/** Manual grant: access ON as of now (source 'manual', no period end —
 *  isBundleEntitled trusts manual records without one). Works before the
 *  client registers (pending record, links at signup). */
async function grantBundle(rawEmail) {
  const email = normEmail(rawEmail);
  if (!email) throw err('An email is required.', 400);
  return applyBundleSignal({ email, status: 'active', currentPeriodEnd: null,
    cancelAtPeriodEnd: false, source: 'manual', eventAt: new Date(), force: true });
}

/** Manual revoke: access OFF now. The account and its data stay; the
 *  normal paywall returns. */
async function revokeBundle(rawEmail) {
  const email = normEmail(rawEmail);
  if (!email) throw err('An email is required.', 400);
  const user = await findUserByEmail(email);
  if (user) {
    return applyBundleSignal({ email, status: 'canceled',
      stripeCustomerId: user.bundle?.stripeCustomerId ?? null,
      stripeSubscriptionId: user.bundle?.stripeSubscriptionId ?? null,
      currentPeriodEnd: null, cancelAtPeriodEnd: false,
      source: 'manual', eventAt: new Date(), force: true });
  }
  return applyBundleSignal({ email, status: 'canceled', currentPeriodEnd: null,
    cancelAtPeriodEnd: false, source: 'manual', eventAt: new Date(), force: true });
}

/** Manual link for email mismatches: attach the pending record billed
 *  under `pendingEmail` to the Sazon account registered as `userEmail`. */
async function linkBundleMember({ pendingEmail, userEmail } = {}) {
  const pEmail = normEmail(pendingEmail);
  const uEmail = normEmail(userEmail);
  if (!pEmail || !uEmail) throw err('Both the pending (Everfit) email and the account email are required.', 400);
  const pending = await PendingBundle.findOne({ email: pEmail });
  if (!pending) throw err(`No pending bundle record for ${pEmail}.`, 404);
  const user = await findUserByEmail(uEmail);
  if (!user) throw err(`No Sazon account with email ${uEmail}.`, 404);
  const result = await applyBundleSignal({
    email: uEmail,
    status: pending.status,
    stripeCustomerId: pending.stripeCustomerId,
    stripeSubscriptionId: pending.stripeSubscriptionId,
    currentPeriodEnd: pending.currentPeriodEnd,
    cancelAtPeriodEnd: pending.cancelAtPeriodEnd,
    source: pending.source,
    eventAt: new Date(), eventId: pending.lastEventId, force: true,
  });
  // The record now lives on the account under the EVERFIT email as its
  // matching key (signals keep arriving addressed to the billed email and
  // resolve by subscription id / that email).
  await User.updateOne({ _id: user._id }, { $set: { 'bundle.email': pEmail } });
  await PendingBundle.deleteOne({ _id: pending._id });
  return { ...result, linked: true, userId: user._id, email: uEmail, bundleEmail: pEmail };
}

// ---- Roster + reconcile ----

function memberRow({ email, linked, userId = null, name = null, bundle, updatedAt }) {
  return { email, linked, userId, name,
    status: bundle?.status || 'none',
    access: isBundleEntitled(bundle),
    stripeCustomerId: bundle?.stripeCustomerId || null,
    stripeSubscriptionId: bundle?.stripeSubscriptionId || null,
    bundleEmail: bundle?.email || null,
    currentPeriodEnd: bundle?.currentPeriodEnd || null,
    cancelAtPeriodEnd: Boolean(bundle?.cancelAtPeriodEnd),
    source: bundle?.source || null,
    lastEventAt: bundle?.lastEventAt || null,
    lastSyncedAt: bundle?.lastSyncedAt || null,
    updatedAt: updatedAt || null };
}

async function listMembers() {
  const [users, pendings] = await Promise.all([
    User.find({ 'bundle.status': { $ne: 'none' } })
      .select('email firstName lastName bundle updatedAt').lean(),
    PendingBundle.find({}).lean(),
  ]);
  const rows = [
    ...users.map((u) => memberRow({ email: u.email, linked: true, userId: u._id,
      name: [u.firstName, u.lastName].filter(Boolean).join(' ') || null,
      bundle: u.bundle, updatedAt: u.updatedAt })),
    ...pendings.map((p) => memberRow({ email: p.email, linked: false,
      bundle: p, updatedAt: p.updatedAt })),
  ];
  return rows.sort((a, b) => String(b.lastEventAt || b.updatedAt || '').localeCompare(String(a.lastEventAt || a.updatedAt || '')));
}

/**
 * Reconcile against Stripe: list the LIVE subscriptions for the
 * configured bundle price (or every subscription, filtered by product)
 * and force-apply their true state; then any local non-manual member
 * whose subscription is no longer live is re-read from Stripe — a
 * subscription Stripe no longer returns at all is a missed cancellation
 * and turns OFF. Manual records are the coach's word and are never
 * touched. Returns the change summary the panel shows.
 */
async function syncFromStripe() {
  if (!stripeUsable()) throw err('Stripe is not configured on this server.', 503);
  const ids = await effectiveBundleIds();
  if (!ids.price.effectiveId && !ids.product.effectiveId) {
    throw err('Set the Everfit bundle price ID or product ID first (coach panel → Bundle), then sync.', 400);
  }
  const params = ids.price.effectiveId
    ? { price: ids.price.effectiveId, status: 'all', limit: 100 }
    : { status: 'all', limit: 100 };
  const listed = await stripe().subscriptions.list(params);
  const live = new Map();
  for (const sub of listed.data || []) {
    if (ids.price.effectiveId || matchesBundle(sub, ids)) live.set(sub.id, sub);
  }
  const beforeRows = await listMembers();
  const beforeAccess = new Map(beforeRows.map((m) => [m.stripeSubscriptionId || `email:${m.email}`, m.access]));
  let turnedOn = 0; let turnedOff = 0; let unchanged = 0;
  const tally = (wasOn, isOn) => { if (isOn && !wasOn) turnedOn += 1; else if (!isOn && wasOn) turnedOff += 1; else unchanged += 1; };

  for (const sub of live.values()) {
    const result = await applyStripeSubscription(sub, {});
    // Force live truth over any stale local ordering state.
    if (result.applied === false && result.ignored === 'stale signal') {
      await applyBundleSignal({ email: result.email, status: sub.status,
        stripeSubscriptionId: sub.id, source: 'stripe_webhook', eventAt: new Date(), force: true });
    }
    const row = (await listMembers()).find((m) => m.stripeSubscriptionId === sub.id);
    tally(beforeAccess.get(sub.id) ?? false, Boolean(row?.access));
  }
  // Local members whose subscription is NOT live anymore.
  const members = await listMembers();
  for (const m of members) {
    if (m.source === 'manual' || !m.stripeSubscriptionId || live.has(m.stripeSubscriptionId)) continue;
    const result = await applyBundleSignal({ email: m.bundleEmail || m.email, status: 'canceled',
      stripeSubscriptionId: m.stripeSubscriptionId, source: 'stripe_webhook',
      eventAt: new Date(), force: true });
    if (result.applied) tally(m.access, false);
  }
  return { checked: members.length, turnedOn, turnedOff, unchanged, liveSubscriptions: live.size };
}

module.exports = {
  BUNDLE_STATUSES, isBundleEntitled, setStripeClient,
  effectiveBundleIds, bundleSettings, updateBundleSettings, matchesBundle,
  applyBundleSignal, applyStripeSubscription, linkPendingForUser,
  grantBundle, revokeBundle, linkBundleMember, listMembers, syncFromStripe,
};
