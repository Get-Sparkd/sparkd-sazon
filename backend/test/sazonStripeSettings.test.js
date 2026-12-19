/**
 * Coach Stripe Price ID setup: DB (AppSettings) overrides env, verified
 * against a MOCK Stripe injected via setStripeClient — no network, no live
 * keys (the env "keys" here are leak canaries). Integration needs
 * SAZON_TEST_MONGODB_URI (own DB: name + "-stripesettings", dropped at start).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

function testUri() {
  const base = process.env.SAZON_TEST_MONGODB_URI;
  if (!base) return null;
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, '') || '/sazon-test'}-stripesettings`;
  return url.toString();
}
const URI = testUri();
const maybe = URI ? test : test.skip;
let server; let base; let mongoose; let User; let Subscription; let AppSettings;
let billing; let jwt; let coach; let coachToken; let clientToken;
let seq = 0;
const nowS = () => Math.floor(Date.now() / 1000);

const price = (id, o = {}) => ({ id, active: o.active !== false,
  currency: o.currency || 'usd', unit_amount: o.amount === undefined ? 2100 : o.amount,
  recurring: o.recurring === null ? null
    : { interval: o.interval || 'month', interval_count: o.count || 1 } });
const PRICES = new Map([
  price('price_1UoWPlEM1EIS9JqMwPh292s6'), price('price_1UoWPjEM1EIS9JqMTHKL5soy', { amount: 9900 }),
  price('price_envmonth'), price('price_envprogram', { amount: 9900 }),
  price('price_dbmonth'), price('price_dbprogram', { amount: 9900 }),
  price('price_yearinterval', { amount: 5000, interval: 'year' }),
  price('price_twentyone', { amount: 2100 }), price('price_nine', { amount: 900 }), price('price_euros', { currency: 'eur' }),
  price('price_inactive', { active: false }), price('price_onetime', { recurring: null }),
  price('price_quarter', { count: 3 }), price('price_tiered', { amount: null }),
].map((p) => [p.id, p]));
const mock = { checkouts: [], retrieved: [], lists: new Map() };
const stripeMock = {
  prices: { retrieve: async (id) => {
    mock.retrieved.push(id);
    if (id === 'price_boom') { const e = new Error('boom sk_test_SETTINGSSECRET'); e.type = 'StripeAPIError'; e.statusCode = 500; throw e; }
    if (id === 'price_authfail') { const e = new Error('Invalid API Key provided: sk_test_SETTINGSSECRET'); e.type = 'StripeAuthenticationError'; e.statusCode = 401; throw e; }
    const p = PRICES.get(id);
    if (!p) { const e = new Error(`No such price: '${id}'`); e.code = 'resource_missing'; e.statusCode = 404; throw e; }
    return p;
  } },
  customers: { create: async (a) => ({ id: `cus_${a.metadata.userId.slice(-8)}` }) },
  checkout: { sessions: { create: async (p) => { mock.checkouts.push(p); return { url: 'https://checkout.example/s' }; } } },
  subscriptions: { list: async ({ customer }) => ({ data: mock.lists.get(customer) || [] }) },
  webhooks: { constructEvent: (raw) => JSON.parse(raw.toString()) },
};

async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${base}${path}`, { method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text };
}
const settings = (m = 'GET', body, path = '/billing/stripe-settings') =>
  call(m, path, { token: coachToken, body });
async function makeUser(name, extra = {}) {
  const user = await User.create({ tenantId: `t-${name}-${seq}`, email: `${name}${++seq}@test.local`,
    password: 'test-pass-1', firstName: name, phoneNumber: '+15125550147', ...extra });
  return { user, token: jwt.sign({ id: user._id }, process.env.JWT_SECRET) };
}
/** Known state per test: no app IDs, env fallback + mock + canary keys. */
async function reset() {
  await AppSettings.deleteMany({});
  process.env.STRIPE_SECRET_KEY = 'sk_test_SETTINGSSECRET';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_SETTINGSSECRET';
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_settingscanary';
  process.env.STRIPE_PRICE_MONTHLY = 'price_envmonth';
  process.env.STRIPE_PRICE_PROGRAM = 'price_envprogram';
  delete process.env.PAYWALL_ENABLED;
  billing.setStripeClient(stripeMock);
}
function subObj(id, user, { priceId, interval, metaPlan = 'program', customer } = {}) {
  return { id, customer: customer || `cus_${String(user._id).slice(-8)}`, status: 'active',
    cancel_at_period_end: false, metadata: { userId: String(user._id), plan: metaPlan },
    current_period_start: nowS() - 86400, current_period_end: nowS() + 30 * 86400,
    trial_start: null, trial_end: null, canceled_at: null, cancel_at: null, ended_at: null,
    items: { data: [{ price: { id: priceId, unit_amount: 500, currency: 'usd',
      recurring: { interval, interval_count: 1 } } }] } };
}

before(async () => {
  if (!URI) return;
  process.env.JWT_SECRET = 'stripe-settings-test-secret';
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
  ({ user: coach, token: coachToken } = await makeUser('diana', { role: 'coach' }));
  ({ token: clientToken } = await makeUser('client'));
  await reset();
});
after(async () => {
  if (billing) billing.setStripeClient(null);
  if (server) await new Promise((r) => server.close(r));
  if (mongoose) await mongoose.connection.close();
});

maybe('coach-only; GET shape, env fallback, booleans only — no secret values', async () => {
  await reset();
  assert.equal((await call('GET', '/billing/stripe-settings')).status, 401);
  for (const [m, p, body] of [['GET', '/billing/stripe-settings'],
    ['PUT', '/billing/stripe-settings', { monthlyPriceId: 'price_dbmonth' }],
    ['POST', '/billing/stripe-settings/test', {}]]) {
    assert.equal((await call(m, p, { token: clientToken, body })).status, 403, `${m} ${p}`);
  }
  assert.equal(await AppSettings.countDocuments({}), 0); // client PUT wrote nothing
  const res = await settings();
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json.data.prices.monthly, { effectivePriceId: 'price_envmonth',
    appPriceId: null, envPriceId: 'price_envmonth', source: 'env',
    defaultPriceId: 'price_1UoWPlEM1EIS9JqMwPh292s6',
    expectedAmount: 2100, expectedCurrency: 'usd', interval: 'month' });
  assert.deepEqual(res.json.data.prices.program, { effectivePriceId: 'price_envprogram',
    appPriceId: null, envPriceId: 'price_envprogram', source: 'env',
    defaultPriceId: 'price_1UoWPjEM1EIS9JqMTHKL5soy',
    expectedAmount: 9900, expectedCurrency: 'usd', interval: 'month' });
  assert.deepEqual(res.json.data.stripe, { secretKeyConfigured: true,
    webhookSecretConfigured: true, publishableKeyConfigured: true,
    paywallEnabled: false, testMode: true });
  assert.ok(!res.text.includes('SETTINGSSECRET') && !res.text.includes('settingscanary'), res.text);
  process.env.PAYWALL_ENABLED = 'true';
  assert.equal((await settings()).json.data.stripe.paywallEnabled, true);
});

maybe('PUT trims, DB overrides env immediately; checkout+config use it; clear restores env', async () => {
  await reset();
  const res = await settings('PUT', { monthlyPriceId: '  price_dbmonth  ' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.data.prices.monthly.effectivePriceId, 'price_dbmonth');
  assert.equal(res.json.data.prices.monthly.appPriceId, 'price_dbmonth');
  assert.equal(res.json.data.prices.monthly.envPriceId, 'price_envmonth');
  assert.equal(res.json.data.prices.monthly.source, 'app');
  assert.equal(res.json.data.prices.program.source, 'env'); // absent = unchanged
  assert.deepEqual(res.json.data.verification.monthly, { status: 'verified',
    priceId: 'price_dbmonth', active: true, amount: 2100, currency: 'usd',
    interval: 'month', intervalCount: 1, formattedAmount: '$21.00', warning: null });
  assert.equal(res.json.data.verification.program, null);
  const doc = await AppSettings.findOne({ key: 'app' }).lean();
  assert.equal(String(doc.updatedBy), String(coach._id));
  assert.equal(await AppSettings.countDocuments({}), 1);

  const { user } = await makeUser('buyer');
  await billing.checkout(user, 'monthly'); // no restart, no env change
  assert.equal(mock.checkouts.at(-1).line_items[0].price, 'price_dbmonth');
  mock.retrieved.length = 0;
  const cfg = (await call('GET', '/billing/config', { token: clientToken })).json.data;
  assert.equal(cfg.configured, true);
  assert.deepEqual(mock.retrieved, ['price_dbmonth', 'price_envprogram']);
  assert.deepEqual(cfg.plans.map((p) => p.price), ['$21.00', '$99.00']);
  assert.ok(!JSON.stringify(cfg).includes('price_dbmonth')); // clients never see IDs

  const cleared = await settings('PUT', { monthlyPriceId: '' });
  assert.equal(cleared.json.data.prices.monthly.effectivePriceId, 'price_envmonth');
  assert.equal(cleared.json.data.prices.monthly.source, 'env');
  assert.equal(cleared.json.data.verification.monthly, null);
  await settings('PUT', { programPriceId: 'price_dbprogram' });
  const nullCleared = await settings('PUT', { programPriceId: null });
  assert.equal(nullCleared.json.data.prices.program.source, 'env');
  const noop = await settings('PUT', {});
  assert.equal(noop.status, 200); assert.deepEqual(noop.json.data.verification, { monthly: null, program: null });
});

maybe('400s: format, not found, inactive, one-time, interval, count, tiered, same ID; atomic', async () => {
  await reset();
  const cases = [
    [{ monthlyPriceId: 'prod_abc123' }, /must be a Stripe Price ID like price_/],
    [{ monthlyPriceId: 'price_' }, /must be a Stripe Price ID/],
    [{ monthlyPriceId: 'price has spaces' }, /must be a Stripe Price ID/],
    [{ monthlyPriceId: 123 }, /must be a Stripe Price ID string/],
    [{ monthlyPriceId: 'price_nope' }, /was not found.*test/],
    [{ monthlyPriceId: 'price_inactive' }, /inactive \(archived\)/],
    [{ monthlyPriceId: 'price_onetime' }, /one-time price, not recurring/],
    [{ monthlyPriceId: 'price_yearinterval' }, /bills every 1 year, but the monthly plan needs a price billed every 1 month/],
    [{ monthlyPriceId: 'price_quarter' }, /bills every 3 months/],
    [{ monthlyPriceId: 'price_tiered' }, /no fixed amount/],
    [{ monthlyPriceId: 'price_dbmonth', programPriceId: 'price_dbmonth' }, /cannot use the same Stripe price/],
    [{ monthlyPriceId: 'price_envprogram' }, /cannot use the same Stripe price/], // = other effective
  ];
  for (const [body, pattern] of cases) {
    const res = await settings('PUT', body);
    assert.equal(res.status, 400, `${JSON.stringify(body)} -> ${res.text}`);
    assert.match(res.json.message, pattern);
  }
  // A pasted API key is rejected without echoing it (response or logs).
  const key = await settings('PUT', { monthlyPriceId: 'sk_live_PASTEDSECRET' });
  assert.equal(key.status, 400); assert.ok(!key.text.includes('PASTEDSECRET'));
  // Stripe-side failures: 502, raw Stripe message (partial key) never echoed.
  for (const [id, pattern] of [['price_boom', /Could not verify/], ['price_authfail', /rejected the server's secret key/]]) {
    const res = await settings('PUT', { monthlyPriceId: id });
    assert.equal(res.status, 502, res.text);
    assert.match(res.json.message, pattern);
    assert.ok(!res.text.includes('SETTINGSSECRET'));
  }
  // All-or-nothing: a bad program price does not half-save a good monthly.
  const res = await settings('PUT', { monthlyPriceId: 'price_dbmonth', programPriceId: 'price_inactive' });
  assert.equal(res.status, 400);
  assert.equal((await settings()).json.data.prices.monthly.source, 'env');
});

maybe('amount/currency mismatch saves with a clear warning; test endpoint writes nothing', async () => {
  await reset();
  const res = await settings('PUT', { monthlyPriceId: 'price_nine' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.data.prices.monthly.effectivePriceId, 'price_nine');
  assert.match(res.json.data.verification.monthly.warning,
    /Expected \$21\.00 \(USD\) for the monthly plan, but this Stripe price is \$9\.00 \(USD\)/);
  // Test: supplied ID beats effective, absent = effective, nothing saved.
  const t = await settings('POST', { monthlyPriceId: 'price_euros' }, '/billing/stripe-settings/test');
  assert.equal(t.status, 200, t.text);
  assert.equal(t.json.data.verification.monthly.currency, 'eur');
  assert.match(t.json.data.verification.monthly.warning, /Expected \$21\.00 \(USD\).*\(EUR\)/);
  assert.equal(t.json.data.verification.program.priceId, 'price_envprogram');
  assert.equal(t.json.data.verification.program.formattedAmount, '$99.00');
  assert.equal((await settings()).json.data.prices.monthly.effectivePriceId, 'price_nine');
  assert.equal((await settings('POST', { monthlyPriceId: 'prod_x' }, '/billing/stripe-settings/test')).status, 400);
  // Env cleared for a plan: the committed default is what gets tested.
  delete process.env.STRIPE_PRICE_PROGRAM;
  const partial = await settings('POST', {}, '/billing/stripe-settings/test');
  assert.equal(partial.json.data.verification.program.priceId, 'price_1UoWPjEM1EIS9JqMTHKL5soy');
  assert.equal(partial.json.data.verification.program.formattedAmount, '$99.00');
  assert.equal(partial.json.data.verification.monthly.priceId, 'price_nine');
});

maybe('no secret key: format-only unverified save; checkout 503 clean', async () => {
  await reset();
  billing.setStripeClient(null);
  delete process.env.STRIPE_SECRET_KEY;
  const res = await settings('PUT', { monthlyPriceId: ' price_dbmonth ' });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json.data.verification.monthly, { status: 'unverified',
    priceId: 'price_dbmonth', active: null, amount: null, currency: null, interval: null,
    intervalCount: null, formattedAmount: null,
    warning: 'Stripe secret key is not configured on the server, so this price ID could not be verified with Stripe.' });
  assert.equal(res.json.data.prices.monthly.source, 'app'); // saved anyway
  assert.equal(res.json.data.stripe.secretKeyConfigured, false);
  assert.equal(res.json.data.stripe.testMode, false);
  assert.equal((await settings('PUT', { programPriceId: 'nope' })).status, 400); // format still enforced
  const { user } = await makeUser('nokey');
  await assert.rejects(async () => billing.checkout(user, 'monthly'),
    (e) => e.statusCode === 503 && /Subscription setup is incomplete/.test(e.message));
});

maybe('code defaults: no app/env IDs — the committed defaults sell both tiers', async () => {
  await reset();
  delete process.env.STRIPE_PRICE_MONTHLY; delete process.env.STRIPE_PRICE_PROGRAM;
  const s = (await settings()).json.data;
  assert.deepEqual([s.prices.monthly.source, s.prices.program.source], ['default', 'default']);
  assert.equal(s.prices.monthly.effectivePriceId, 'price_1UoWPlEM1EIS9JqMwPh292s6');
  assert.equal(s.prices.program.effectivePriceId, 'price_1UoWPjEM1EIS9JqMTHKL5soy');
  assert.equal(s.stripe.secretKeyConfigured, true);
  const cfg = (await call('GET', '/billing/config', { token: clientToken })).json.data;
  assert.equal(cfg.configured, true);
  assert.deepEqual(cfg.plans.map((p) => p.price), ['$21.00', '$99.00']);
  assert.deepEqual(cfg.plans.map((p) => p.name), ['Sparkd Sazón App', 'Sparkd Society']);
  assert.deepEqual(cfg.plans.map((p) => p.trialDays), [7, 0]); // trial is App-tier only
  assert.ok(cfg.plans.every((p) => p.paymentLink.startsWith('https://buy.stripe.com/')));
  assert.ok(!JSON.stringify(cfg).includes('price_1Uo')); // clients never see price IDs
  const { user } = await makeUser('defaults');
  await billing.checkout(user, 'monthly');
  assert.equal(mock.checkouts.at(-1).line_items[0].price, 'price_1UoWPlEM1EIS9JqMwPh292s6');
  await billing.checkout(user, 'program');
  assert.equal(mock.checkouts.at(-1).line_items[0].price, 'price_1UoWPjEM1EIS9JqMTHKL5soy');
  // A pasted app ID still beats the default immediately.
  await settings('PUT', { monthlyPriceId: 'price_dbmonth' });
  const s2 = (await settings()).json.data;
  assert.equal(s2.prices.monthly.source, 'app');
  assert.equal(s2.prices.monthly.effectivePriceId, 'price_dbmonth');
  assert.equal(await billing.configured(), true);
});

maybe('webhook/sync/resync: effective DB ID first, metadata next, interval default last', async () => {
  await reset();
  await settings('PUT', { monthlyPriceId: 'price_dbmonth', programPriceId: 'price_dbprogram' });
  assert.equal(await billing.configured(), true);
  // Webhook on the DB monthly ID, stale metadata: monthly. (Interval is
  // deliberately 'year' to lock effective-ID-before-interval ordering.)
  const { user } = await makeUser('hooked');
  const event = { id: `evt_settings${++seq}`, type: 'customer.subscription.created', created: nowS(),
    data: { object: subObj(`sub_settings${seq}`, user,
      { priceId: 'price_dbmonth', interval: 'year', metaPlan: 'program' }) } };
  await billing.webhook({ rawBody: Buffer.from(JSON.stringify(event)), headers: { 'stripe-signature': 'mock' } });
  assert.equal((await Subscription.findOne({ stripeSubscriptionId: event.data.object.id })).plan, 'monthly');
  // Subscriptions still on PREVIOUS price IDs: an old program price maps
  // by its checkout metadata; an old price whose metadata names no current
  // plan (legacy 'yearly') falls back to the App-only monthly default
  // (both tiers bill monthly, so interval alone cannot split them).
  for (const [priceId, interval, metaPlan, plan] of [['price_envmonth', 'month', 'yearly', 'monthly'],
    ['price_oldprogram', 'month', 'program', 'program']]) {
    const { user: u } = await makeUser(`old${plan}`);
    const id = `sub_old${++seq}`;
    await billing.syncSubscription(subObj(id, u, { priceId, interval, metaPlan }));
    assert.equal((await Subscription.findOne({ stripeSubscriptionId: id })).plan, plan);
  }
  // Resync inherits the same mapping.
  const { user: r } = await makeUser('resynced', { stripeCustomerId: 'cus_settings_resync' });
  mock.lists.set('cus_settings_resync',
    [subObj(`sub_resync${++seq}`, r, { priceId: 'price_dbprogram', interval: 'month', customer: 'cus_settings_resync' })]);
  assert.equal((await billing.resync(r)).plan, 'program');
});

maybe("Jake's screen: $21 App only in Stripe, program on its committed default — both purchasable, reasons named", async () => {
  await reset();
  delete process.env.STRIPE_PRICE_PROGRAM;
  process.env.STRIPE_PRICE_MONTHLY = 'price_twentyone';
  const cfg = (await call('GET', '/billing/config')).json.data; // public, no token
  const [m, y] = cfg.plans;
  assert.equal(m.price, '$21.00'); // Stripe's real amount, Stripe's real amount
  assert.equal(m.available, true); assert.equal(m.differsFromIntended, false);
  assert.equal(y.price, '$99.00'); assert.equal(y.available, true); assert.equal(y.reason, null);
  assert.equal(cfg.anyAvailable, true); assert.equal(cfg.configured, true);
  const { user } = await makeUser('sevenbucks');
  await billing.checkout(user, 'monthly', 'registration'); // one good plan checks out
  assert.equal(mock.checkouts.at(-1).line_items[0].price, 'price_twentyone');
  // Test/live-style mismatch and inactive get their own reasons.
  process.env.STRIPE_PRICE_PROGRAM = 'price_notinthismode';
  assert.equal((await billing.config()).plans[1].reason, 'unavailable');
  process.env.STRIPE_PRICE_PROGRAM = 'price_inactive';
  assert.equal((await billing.config()).plans[1].reason, 'inactive');
});
