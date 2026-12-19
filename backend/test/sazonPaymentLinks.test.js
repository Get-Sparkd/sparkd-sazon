/**
 * Stripe Payment Links as the secondary purchase path: Diana may share
 * the buy.stripe.com links directly, so purchases arrive WITHOUT our
 * Checkout metadata. The webhook must still land them on the right Sazon
 * account (client_reference_id first, billed-email match as fallback) and
 * the right tier (committed price/product IDs, then the learned
 * price->plan map, then amount with learning). Mock Stripe via
 * billing.setStripeClient — no network. Integration: needs
 * SAZON_TEST_MONGODB_URI (own DB: name + "-paylinks", dropped at start).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

function testUri() {
  const base = process.env.SAZON_TEST_MONGODB_URI;
  if (!base) return null;
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, '') || '/sazon-test'}-paylinks`;
  return url.toString();
}
const URI = testUri();
const maybe = URI ? test : test.skip;
let server; let base; let mongoose; let User; let Subscription; let AppSettings;
let billing; let jwt; let seq = 0;
const nowS = () => Math.floor(Date.now() / 1000);
const SOCIETY_PRICE = 'price_1UoWPjEM1EIS9JqMTHKL5soy';
const SOCIETY_PRODUCT = 'prod_VqCprbcTtl6wHC';

const customers = new Map();
const stripeMock = {
  prices: { retrieve: async (id) => ({ id, active: true, currency: 'usd',
    unit_amount: 2100, recurring: { interval: 'month', interval_count: 1 } }) },
  customers: {
    create: async (a) => ({ id: `cus_new_${a.metadata.userId.slice(-6)}` }),
    retrieve: async (id) => ({ id, email: customers.get(id) || null }),
  },
  checkout: { sessions: { create: async () => ({ url: 'https://checkout.example/s' }) } },
  subscriptions: { list: async () => ({ data: [] }) },
  webhooks: { constructEvent: (raw) => JSON.parse(raw.toString()) },
};

function linkSub(id, customerId, o = {}) {
  return { id, customer: customerId, status: o.status || 'active',
    cancel_at_period_end: false, metadata: {}, // payment links set NO metadata
    current_period_start: nowS() - 86400, current_period_end: nowS() + 30 * 86400,
    trial_start: null, trial_end: null, canceled_at: null, cancel_at: null, ended_at: null,
    items: { data: [{ price: { id: o.priceId, product: o.productId,
      unit_amount: o.amount, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } } }] } };
}
async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${base}${path}`, { method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text };
}
const webhook = (event) => call('POST', '/billing/webhook', { body: event });
async function makeUser(name, extra = {}) {
  const user = await User.create({ tenantId: `t-${name}-${seq}`, email: `${name}${++seq}@test.local`,
    password: 'test-pass-1', firstName: name, phoneNumber: '+15125550147', ...extra });
  return { user, token: jwt.sign({ id: user._id }, process.env.JWT_SECRET) };
}
async function reset() {
  await Promise.all([User.deleteMany({}), Subscription.deleteMany({}), AppSettings.deleteMany({}),
    require('../src/models/StripeWebhookEvent').deleteMany({})]);
  customers.clear();
  process.env.STRIPE_SECRET_KEY = 'sk_test_LINKCANARY';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_LINKCANARY';
  // Deliberately NOT the real tier prices: panel-configured other prices
  // prove the tier comes from the committed product IDs / learned map.
  process.env.STRIPE_PRICE_MONTHLY = 'price_panel_month';
  process.env.STRIPE_PRICE_PROGRAM = 'price_panel_program';
  delete process.env.PAYWALL_ENABLED;
  billing.setStripeClient(stripeMock);
}

before(async () => {
  if (!URI) return;
  process.env.JWT_SECRET = 'paylinks-test-secret';
  mongoose = require('mongoose'); jwt = require('jsonwebtoken');
  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();
  User = require('../src/models/User'); Subscription = require('../src/models/Subscription');
  AppSettings = require('../src/models/AppSettings');
  billing = require('../src/services/stripeBilling');
  await Promise.all([User, Subscription, AppSettings,
    require('../src/models/StripeWebhookEvent')].map((m) => m.createIndexes()));
  const express = require('express');
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/v1/billing', require('../src/routes/billingRoutes'));
  app.use(require('../src/middleware/errorHandler'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  await reset();
});
after(async () => {
  if (billing) billing.setStripeClient(null);
  if (server) await new Promise((r) => server.close(r));
  if (mongoose) await mongoose.connection.close();
});

maybe('payment-link checkout.session.completed: client_reference_id links the account, Society tier by product ID', async () => {
  await reset();
  const { user } = await makeUser('society');
  customers.set('cus_link1', user.email);
  const sub = linkSub('sub_link1', 'cus_link1',
    { priceId: SOCIETY_PRICE, productId: SOCIETY_PRODUCT, amount: 9900 });
  const res = await webhook({ id: `evt_l${++seq}`, type: 'checkout.session.completed', created: nowS(),
    data: { object: { id: 'cs_link1', payment_link: 'plink_society', client_reference_id: String(user._id),
      metadata: {}, subscription: sub } } });
  assert.equal(res.status, 200, res.text);
  const doc = await Subscription.findOne({ stripeSubscriptionId: 'sub_link1' });
  assert.ok(doc); assert.equal(doc.plan, 'program'); assert.equal(doc.status, 'active');
  assert.equal(String(doc.userId), String(user._id));
  assert.equal((await User.findById(user._id)).stripeCustomerId, 'cus_link1'); // stamped for later events
  const s = await billing.status(await User.findById(user._id));
  assert.equal(s.isActive, true); assert.equal(s.plan, 'program'); assert.equal(s.amount, 9900);
});

maybe('subscription event with an unknown customer links by the billed email (link shared directly)', async () => {
  await reset();
  const { user } = await makeUser('direct');
  customers.set('cus_link2', user.email.toUpperCase()); // link checkout email, case differs
  const sub = linkSub('sub_link2', 'cus_link2',
    { priceId: 'price_1UoWPlEM1EIS9JqMwPh292s6', productId: 'prod_VqCpSRqb5gL9G', amount: 2100 });
  const res = await webhook({ id: `evt_l${++seq}`, type: 'customer.subscription.created', created: nowS(),
    data: { object: sub } });
  assert.equal(res.status, 200, res.text);
  const doc = await Subscription.findOne({ stripeSubscriptionId: 'sub_link2' });
  assert.ok(doc); assert.equal(doc.plan, 'monthly');
  assert.equal(String(doc.userId), String(user._id));
  assert.equal((await User.findById(user._id)).stripeCustomerId, 'cus_link2');
});

maybe('unknown price: tier learned from the amount and recorded in the price->plan map', async () => {
  await reset();
  const { user } = await makeUser('learner');
  customers.set('cus_link3', user.email);
  const sub = linkSub('sub_link3', 'cus_link3',
    { priceId: 'price_brand_new', productId: 'prod_brand_new', amount: 9900 });
  const res = await webhook({ id: `evt_l${++seq}`, type: 'customer.subscription.created', created: nowS(),
    data: { object: sub } });
  assert.equal(res.status, 200, res.text);
  assert.equal((await Subscription.findOne({ stripeSubscriptionId: 'sub_link3' })).plan, 'program');
  const settings = await AppSettings.findOne({ key: 'app' }).lean();
  assert.equal(settings.pricePlanMap.price_brand_new, 'program');
  assert.equal(settings.pricePlanMap.prod_brand_new, 'program');
  // A second sub on the same price resolves by the learned map even if
  // its amount were reported differently.
  const { user: user2 } = await makeUser('learner2');
  customers.set('cus_link4', user2.email);
  const sub2 = linkSub('sub_link4', 'cus_link4',
    { priceId: 'price_brand_new', productId: 'prod_brand_new', amount: 9900 });
  await webhook({ id: `evt_l${++seq}`, type: 'customer.subscription.created', created: nowS(),
    data: { object: sub2 } });
  assert.equal((await Subscription.findOne({ stripeSubscriptionId: 'sub_link4' })).plan, 'program');
});

maybe('trial follows the subscription Stripe reports: a trialing link purchase has access', async () => {
  await reset();
  const { user } = await makeUser('trialed');
  customers.set('cus_link5', user.email);
  const sub = linkSub('sub_link5', 'cus_link5',
    { priceId: 'price_1UoWPlEM1EIS9JqMwPh292s6', productId: 'prod_VqCpSRqb5gL9G', amount: 2100, status: 'trialing' });
  sub.trial_start = nowS(); sub.trial_end = nowS() + 7 * 86400;
  sub.current_period_end = nowS() + 7 * 86400;
  const res = await webhook({ id: `evt_l${++seq}`, type: 'customer.subscription.created', created: nowS(),
    data: { object: sub } });
  assert.equal(res.status, 200, res.text);
  const s = await billing.status(await User.findById(user._id));
  assert.equal(s.isActive, true); assert.equal(s.status, 'trialing');
  assert.equal((await User.findById(user._id)).trialUsed, true); // once-per-user stamp applies too
});
