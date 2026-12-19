/**
 * Everfit bundle membership: the two signal paths (direct Stripe webhooks
 * for Diana's Everfit product in Sazon's Stripe account, and the Zapier
 * shared-secret endpoint for a separate account) feeding ONE bundle
 * service, pending records that link at registration, the coach panel
 * endpoints, and the reconcile. Mock Stripe injected via
 * billing.setStripeClient — no network. Integration: needs
 * SAZON_TEST_MONGODB_URI (own DB: name + "-bundle", dropped at start).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

function testUri() {
  const base = process.env.SAZON_TEST_MONGODB_URI;
  if (!base) return null;
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, '') || '/sazon-test'}-bundle`;
  return url.toString();
}
const URI = testUri();
const maybe = URI ? test : test.skip;
let server; let base; let mongoose; let User; let Subscription; let PendingBundle;
let AppSettings; let billing; let bundle; let jwt;
let coachToken; let seq = 0;
const nowS = () => Math.floor(Date.now() / 1000);
const BUNDLE_PRICE = 'price_bundle99';
const OWN_PRICE = 'price_ownmonth';

const customers = new Map(); // cus id -> email (as Stripe would report it)
let liveBundleSubs = []; // what subscriptions.list returns for the bundle price
const stripeMock = {
  prices: { retrieve: async (id) => ({ id, active: true, currency: 'usd',
    unit_amount: id === OWN_PRICE ? 2100 : 9900,
    recurring: { interval: 'month', interval_count: 1 } }) },
  customers: {
    create: async (a) => ({ id: `cus_new_${a.metadata.userId.slice(-6)}` }),
    retrieve: async (id) => ({ id, email: customers.get(id) || null }),
  },
  checkout: { sessions: { create: async () => ({ url: 'https://checkout.example/s' }) } },
  subscriptions: { list: async () => ({ data: liveBundleSubs }) },
  webhooks: { constructEvent: (raw) => JSON.parse(raw.toString()) },
};

function bundleSub(id, customerId, o = {}) {
  return { id, customer: customerId, status: o.status || 'active',
    cancel_at_period_end: Boolean(o.cancelAtPeriodEnd), metadata: {},
    current_period_start: nowS() - 86400, current_period_end: nowS() + 30 * 86400,
    trial_start: null, trial_end: null, canceled_at: null, cancel_at: null, ended_at: null,
    items: { data: [{ price: { id: o.priceId || BUNDLE_PRICE, product: 'prod_bundle99',
      unit_amount: 9900, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } } }] } };
}
function ownSub(id, user, o = {}) {
  return { id, customer: o.customer || `cus_own_${String(user._id).slice(-6)}`, status: o.status || 'active',
    cancel_at_period_end: Boolean(o.cancelAtPeriodEnd),
    metadata: { userId: String(user._id), plan: 'monthly' },
    current_period_start: nowS() - 86400, current_period_end: nowS() + 30 * 86400,
    trial_start: null, trial_end: null, canceled_at: null, cancel_at: null, ended_at: null,
    items: { data: [{ price: { id: OWN_PRICE, product: 'prod_sazon',
      unit_amount: 2100, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } } }] } };
}

async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, { method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text };
}
const webhook = (event) => call('POST', '/billing/webhook', { body: event });
const subEvent = (type, object, created) => ({ id: `evt_b${++seq}`, type, created: created ?? nowS(), data: { object } });
async function makeUser(name, extra = {}) {
  const user = await User.create({ tenantId: `t-${name}-${seq}`, email: `${name}${++seq}@test.local`,
    password: 'test-pass-1', firstName: name, phoneNumber: '+15125550147', ...extra });
  return { user, token: jwt.sign({ id: user._id }, process.env.JWT_SECRET) };
}
const statusOf = async (user) => billing.status(await User.findById(user._id));

async function reset() {
  await Promise.all([User.deleteMany({ role: { $ne: 'coach' } }), Subscription.deleteMany({}),
    PendingBundle.deleteMany({}), AppSettings.deleteMany({}),
    require('../src/models/StripeWebhookEvent').deleteMany({})]);
  customers.clear(); liveBundleSubs = [];
  process.env.STRIPE_SECRET_KEY = 'sk_test_BUNDLECANARY';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_BUNDLECANARY';
  process.env.STRIPE_PRICE_MONTHLY = OWN_PRICE;
  delete process.env.STRIPE_PRICE_YEARLY;
  process.env.SAZON_BUNDLE_PRICE_ID = BUNDLE_PRICE;
  delete process.env.SAZON_BUNDLE_PRODUCT_ID;
  process.env.INTEGRATIONS_SHARED_SECRET = 'bundle-test-secret';
  delete process.env.PAYWALL_ENABLED;
  billing.setStripeClient(stripeMock);
}

before(async () => {
  if (!URI) return;
  process.env.JWT_SECRET = 'bundle-test-secret-jwt';
  mongoose = require('mongoose'); jwt = require('jsonwebtoken');
  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();
  User = require('../src/models/User'); Subscription = require('../src/models/Subscription');
  PendingBundle = require('../src/models/PendingBundle');
  AppSettings = require('../src/models/AppSettings');
  billing = require('../src/services/stripeBilling');
  bundle = require('../src/services/bundleService');
  await Promise.all([User, Subscription, PendingBundle, AppSettings,
    require('../src/models/StripeWebhookEvent'),
    require('../src/models/Coupon'), require('../src/models/CouponRedemption')]
    .map((m) => m.createIndexes()));
  const express = require('express');
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/v1/auth', require('../src/routes/authRoutes'));
  app.use('/api/v1/billing', require('../src/routes/billingRoutes'));
  app.use('/api/v1/integrations', require('../src/routes/integrationRoutes'));
  app.use(require('../src/middleware/errorHandler'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  ({ token: coachToken } = await makeUser('diana', { role: 'coach' }));
  await reset();
});
after(async () => {
  if (billing) billing.setStripeClient(null);
  if (server) await new Promise((r) => server.close(r));
  if (mongoose) await mongoose.connection.close();
});

maybe('bundle webhook: created/active turns access ON (case-insensitive email), status shows bundle', async () => {
  await reset();
  const { user } = await makeUser('member');
  customers.set('cus_b1', user.email.toUpperCase()); // Stripe-side case differs
  const res = await webhook(subEvent('customer.subscription.created', bundleSub('sub_b1', 'cus_b1')));
  assert.equal(res.status, 200, res.text);
  const fresh = await User.findById(user._id);
  assert.equal(fresh.bundle.status, 'active');
  assert.equal(fresh.bundle.stripeSubscriptionId, 'sub_b1');
  assert.equal(fresh.bundle.source, 'stripe_webhook');
  const s = await statusOf(user);
  assert.equal(s.isActive, true);
  assert.equal(s.source, 'bundle');
  assert.equal(s.bundle.status, 'active');
  assert.equal(s.hasSubscription, false); // no own Sazon subscription exists
  assert.equal(await Subscription.countDocuments({}), 0); // never an own-sub record
});

maybe('cancel_at_period_end stays ON until the end; deleted turns OFF and the paywall returns', async () => {
  await reset();
  const { user } = await makeUser('leaver');
  customers.set('cus_b2', user.email);
  await webhook(subEvent('customer.subscription.created', bundleSub('sub_b2', 'cus_b2')));
  assert.equal((await statusOf(user)).isActive, true);
  const t1 = nowS() + 60;
  await webhook(subEvent('customer.subscription.updated',
    bundleSub('sub_b2', 'cus_b2', { cancelAtPeriodEnd: true }), t1));
  let s = await statusOf(user);
  assert.equal(s.isActive, true); // still on until period end
  assert.equal(s.bundle.cancelAtPeriodEnd, true);
  assert.ok(s.bundle.currentPeriodEnd);
  const t2 = nowS() + 120;
  await webhook(subEvent('customer.subscription.deleted',
    bundleSub('sub_b2', 'cus_b2', { status: 'canceled' }), t2));
  s = await statusOf(user);
  assert.equal(s.isActive, false);
  assert.equal(s.source, null);
  assert.equal(s.bundle.status, 'canceled');
  // A stale replay of the original created event must not resurrect access.
  await webhook(subEvent('customer.subscription.created', bundleSub('sub_b2', 'cus_b2'), nowS() - 3600));
  assert.equal((await statusOf(user)).isActive, false);
});

maybe('past_due turns bundle access OFF (no grace, same rule as own subs)', async () => {
  await reset();
  const { user } = await makeUser('overdue');
  customers.set('cus_b3', user.email);
  await webhook(subEvent('customer.subscription.created', bundleSub('sub_b3', 'cus_b3')));
  assert.equal((await statusOf(user)).isActive, true);
  await webhook(subEvent('customer.subscription.updated',
    bundleSub('sub_b3', 'cus_b3', { status: 'past_due' }), nowS() + 30));
  const s = await statusOf(user);
  assert.equal(s.isActive, false);
  assert.equal(s.bundle.status, 'past_due');
});

maybe('pending record: signal before registration links at signup and skips payment', async () => {
  await reset();
  customers.set('cus_b4', 'earlybird@test.local');
  await webhook(subEvent('customer.subscription.created', bundleSub('sub_b4', 'cus_b4')));
  const pending = await PendingBundle.findOne({ email: 'earlybird@test.local' });
  assert.ok(pending);
  assert.equal(pending.status, 'active');
  const reg = await call('POST', '/auth/register', { body: {
    email: 'EarlyBird@Test.local', password: 'test-pass-1', firstName: 'Early',
    phoneNumber: '+15125550147' } });
  assert.equal(reg.status, 201, reg.text);
  assert.equal(await PendingBundle.countDocuments({}), 0); // consumed by the link
  const s = await call('GET', '/billing/status', { token: reg.json.data.accessToken });
  assert.equal(s.json.data.source, 'bundle');
  assert.equal(s.json.data.isActive, true);
});

maybe('Zapier endpoint: 401 bad secret, 503 unconfigured, flips access on a good secret', async () => {
  await reset();
  const { user } = await makeUser('zapped');
  const path = '/integrations/bundle-access';
  const body = { email: user.email, status: 'active', externalSubscriptionId: 'sub_zap1' };
  assert.equal((await call('POST', path, { body })).status, 401); // no header
  assert.equal((await call('POST', path, { body,
    headers: { 'x-integrations-secret': 'wrong' } })).status, 401);
  const ok = await call('POST', path, { body,
    headers: { 'x-integrations-secret': 'bundle-test-secret' } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.data.applied, true);
  assert.equal((await statusOf(user)).source, 'bundle');
  const bad = await call('POST', path, { body: { email: 'not-an-email', status: 'active' },
    headers: { 'x-integrations-secret': 'bundle-test-secret' } });
  assert.equal(bad.status, 400);
  delete process.env.INTEGRATIONS_SHARED_SECRET;
  assert.equal((await call('POST', path, { body,
    headers: { 'x-integrations-secret': 'bundle-test-secret' } })).status, 503);
  process.env.INTEGRATIONS_SHARED_SECRET = 'bundle-test-secret';
  // And off again through the same path.
  const off = await call('POST', path, { body: { ...body, status: 'canceled' },
    headers: { 'x-integrations-secret': 'bundle-test-secret' } });
  assert.equal(off.status, 200);
  assert.equal((await statusOf(user)).isActive, false);
});

maybe('reconcile: Sync from Stripe repairs a missed cancellation', async () => {
  await reset();
  const { user } = await makeUser('missed');
  customers.set('cus_b5', user.email);
  await webhook(subEvent('customer.subscription.created', bundleSub('sub_b5', 'cus_b5')));
  assert.equal((await statusOf(user)).isActive, true);
  liveBundleSubs = []; // the deletion webhook never arrived; Stripe has nothing live
  const res = await call('POST', '/billing/bundle/sync', { token: coachToken, body: {} });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.data.turnedOff, 1);
  assert.equal(res.json.data.liveSubscriptions, 0);
  const s = await statusOf(user);
  assert.equal(s.isActive, false);
  assert.equal(s.bundle.status, 'canceled');
});

maybe('own subscriptions are untouched by the bundle routing; foreign products are ignored', async () => {
  await reset();
  const { user } = await makeUser('ownsub');
  const res = await webhook(subEvent('customer.subscription.created', ownSub('sub_own1', user)));
  assert.equal(res.status, 200, res.text);
  const doc = await Subscription.findOne({ stripeSubscriptionId: 'sub_own1' });
  assert.ok(doc); assert.equal(doc.plan, 'monthly');
  let s = await statusOf(user);
  assert.equal(s.source, 'stripe');
  // A subscription for some other product in the same account: ignored,
  // 200 (no retry storm), nothing recorded anywhere.
  customers.set('cus_other', 'someoneelse@test.local');
  const foreign = bundleSub('sub_other', 'cus_other', { priceId: 'price_unrelated' });
  const fres = await webhook(subEvent('customer.subscription.created', foreign));
  assert.equal(fres.status, 200, fres.text);
  assert.equal(fres.json.data.ignored, 'foreign subscription');
  assert.equal(await Subscription.countDocuments({ stripeSubscriptionId: 'sub_other' }), 0);
  assert.equal(await PendingBundle.countDocuments({}), 0);
  s = await statusOf(user);
  assert.equal(s.source, 'stripe'); // own sub undisturbed
});

maybe('coach bundle endpoints: settings round-trip, members list, manual grant/revoke, client 403', async () => {
  await reset();
  const { user, token: clientToken } = await makeUser('roster');
  assert.equal((await call('GET', '/billing/bundle/settings', { token: clientToken })).status, 403);
  assert.equal((await call('GET', '/billing/bundle/members', { token: clientToken })).status, 403);
  const put = await call('PUT', '/billing/bundle/settings', { token: coachToken,
    body: { bundleProductId: 'prod_bundle99' } });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.json.data.product.effectiveId, 'prod_bundle99');
  assert.equal(put.json.data.price.effectiveId, BUNDLE_PRICE); // env fallback intact
  const grant = await call('POST', '/billing/bundle/members/grant', { token: coachToken,
    body: { email: user.email } });
  assert.equal(grant.status, 200, grant.text);
  assert.equal((await statusOf(user)).source, 'bundle');
  const members = await call('GET', '/billing/bundle/members', { token: coachToken });
  const row = members.json.data.members.find((m) => m.email === user.email);
  assert.ok(row); assert.equal(row.access, true); assert.equal(row.source, 'manual');
  assert.equal(row.linked, true);
  const revoke = await call('POST', '/billing/bundle/members/revoke', { token: coachToken,
    body: { email: user.email } });
  assert.equal(revoke.status, 200, revoke.text);
  assert.equal((await statusOf(user)).isActive, false);
});

maybe('manual link: pending record attaches to a differently-emailed account', async () => {
  await reset();
  const grant = await bundle.grantBundle('everfit-payer@test.local'); // no account yet
  assert.equal(grant.pending, true);
  const { user } = await makeUser('different');
  const linked = await bundle.linkBundleMember({ pendingEmail: 'everfit-payer@test.local', userEmail: user.email });
  assert.equal(linked.linked, true);
  const s = await statusOf(user);
  assert.equal(s.source, 'bundle');
  assert.equal(s.bundle.status, 'active');
  assert.equal(await PendingBundle.countDocuments({}), 0);
});
