/**
 * Stripe trial/billing + OUR database coupons. Stripe is a MOCK injected via
 * setStripeClient — no network, no live keys, no seeded codes (every coupon
 * here is created in the throwaway DB by the test). Integration needs
 * SAZON_TEST_MONGODB_URI (own DB: name + "-billing", dropped at start), e.g.
 *   SAZON_TEST_MONGODB_URI=mongodb://127.0.0.1:27099/sazon-fix-b node --test test/sazonBillingCoupons.test.js
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { addDuration } = require('../src/services/couponService');

test('coupon calendar math is UTC with day clamping', () => {
  assert.equal(addDuration(new Date('2026-01-20T12:00:00Z'), { amount: 14, unit: 'days' }).toISOString(), '2026-02-03T12:00:00.000Z');
  assert.equal(addDuration(new Date('2026-01-31T00:00:00Z'), { amount: 1, unit: 'months' }).toISOString(), '2026-02-28T00:00:00.000Z');
  assert.equal(addDuration(new Date('2026-03-15T00:00:00Z'), { amount: 1, unit: 'months' }).toISOString(), '2026-04-15T00:00:00.000Z');
  assert.equal(addDuration(new Date('2028-02-29T00:00:00Z'), { amount: 1, unit: 'years' }).toISOString(), '2029-02-28T00:00:00.000Z');
  assert.equal(addDuration(new Date('2026-12-10T00:00:00Z'), { amount: 1, unit: 'years' }).toISOString(), '2027-12-10T00:00:00.000Z');
});

function testUri() {
  const base = process.env.SAZON_TEST_MONGODB_URI;
  if (!base) return null;
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, '') || '/sazon-test'}-billing`;
  return url.toString();
}
const URI = testUri();
const maybe = URI ? test : test.skip;
let server; let base; let mongoose; let User; let Subscription; let Coupon; let Redemption;
let WebhookEvent; let billing; let coupons; let jwt; let coach; let coachToken;
const DAY = 86400;
const nowS = () => Math.floor(Date.now() / 1000);
let seq = 0;
const uniq = (p) => `${p}_${++seq}`;

// Mock Stripe: records checkout params; subscription objects served by id.
const mock = { checkouts: [], subs: new Map(), lists: new Map(), sessions: new Map() };
const stripeMock = {
  prices: { retrieve: async (id) => ({ id, active: true, currency: 'usd', unit_amount: id.includes('year') ? 5000 : 500 }) },
  customers: { create: async (a) => ({ id: `cus_${a.metadata.userId.slice(-8)}` }) },
  checkout: { sessions: { create: async (p) => { mock.checkouts.push(p); return { url: 'https://checkout.example/s' }; },
    retrieve: async (id) => { const s = mock.sessions.get(id); if (!s) throw new Error('no session'); return s; } } },
  billingPortal: { sessions: { create: async () => ({ url: 'https://portal.example' }) } },
  subscriptions: {
    retrieve: async (id) => { const s = mock.subs.get(id); if (!s) throw new Error(`no mock sub ${id}`); return s; },
    list: async ({ customer }) => ({ data: mock.lists.get(customer) || [] }),
  },
  webhooks: { constructEvent: (raw) => JSON.parse(raw.toString()) }, // real signature covered in sazonApi
};

async function call(method, path, { token, body, headers } = {}) {
  const res = await fetch(`${base}${path}`, { method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text };
}
async function makeUser(name, extra = {}) {
  const user = await User.create({ tenantId: `t-${name}-${seq}`, email: `${name}${++seq}@test.local`,
    password: 'test-pass-1', firstName: name, phoneNumber: '+15125550147', ...extra });
  return { user, token: jwt.sign({ id: user._id }, process.env.JWT_SECRET) };
}
function subObj(id, user, o = {}) {
  const price = o.price || 'price_month';
  return { id, customer: o.customer || user.stripeCustomerId || `cus_${String(user._id).slice(-8)}`,
    status: o.status || 'active', cancel_at_period_end: Boolean(o.cancelAtPeriodEnd),
    metadata: { userId: String(user._id), plan: o.metaPlan || 'monthly' },
    current_period_start: nowS() - DAY,
    current_period_end: o.periodEnd === null ? null : (o.periodEnd ?? nowS() + 30 * DAY),
    trial_start: o.trialStart ?? null, trial_end: o.trialEnd ?? null,
    canceled_at: o.canceledAt ?? null, cancel_at: null, ended_at: o.endedAt ?? null,
    items: { data: [{ price: { id: price, unit_amount: price === 'price_program' ? 9900 : 2100, currency: 'usd',
      recurring: { interval: 'month', interval_count: 1 } } }] } };
}
const evt = (type, object, created = nowS(), id = uniq('evt')) => ({ id, type, created, data: { object } });
const hook = (event) => billing.webhook({ rawBody: Buffer.from(JSON.stringify(event)), headers: { 'stripe-signature': 'mock' } });
const fresh = (u) => User.findById(u._id);

before(async () => {
  if (!URI) return;
  process.env.JWT_SECRET = 'billing-test-secret';
  process.env.STRIPE_SECRET_KEY = 'sk_test_mockonly';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_mockonly';
  process.env.STRIPE_PRICE_MONTHLY = 'price_month';
  process.env.STRIPE_PRICE_PROGRAM = 'price_program';
  process.env.INTERNAL_API_KEY = 'billing-test-internal';
  delete process.env.PAYWALL_ENABLED;
  mongoose = require('mongoose'); jwt = require('jsonwebtoken');
  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();
  User = require('../src/models/User'); Subscription = require('../src/models/Subscription');
  Coupon = require('../src/models/Coupon'); Redemption = require('../src/models/CouponRedemption');
  WebhookEvent = require('../src/models/StripeWebhookEvent');
  billing = require('../src/services/stripeBilling'); coupons = require('../src/services/couponService');
  billing.setStripeClient(stripeMock);
  await Promise.all([User, Subscription, Coupon, Redemption, WebhookEvent].map((m) => m.createIndexes()));
  const express = require('express');
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/v1/auth', require('../src/routes/authRoutes'));
  app.use('/api/v1/billing', require('../src/routes/billingRoutes'));
  app.use('/api/v1/meals', require('../src/routes/mealRoutes'));
  app.use('/api/v1/foods', require('../src/routes/foodRoutes'));
  app.use('/api/v1/ai', require('../src/routes/aiRoutes'));
  app.use('/api/v1/recipes', require('../src/routes/recipeRoutes'));
  app.use('/api/v1/my-recipes', require('../src/routes/myRecipeRoutes'));
  app.use('/api/v1/profile', require('../src/routes/profileRoutes'));
  app.use('/api/v1/settings', require('../src/routes/userSettingsRoutes'));
  app.use('/api/v1/admin/subscriptions', require('../src/routes/adminSubscriptionRoutes'));
  app.use(require('../src/middleware/errorHandler'));
  // Ephemeral port: 8022 is Scout Ops' live port on the dev VM, and a
  // fixed port makes the suite hang wherever something else holds it.
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  ({ user: coach, token: coachToken } = await makeUser('diana', { role: 'coach' }));
});
after(async () => {
  if (billing) billing.setStripeClient(null);
  if (server) await new Promise((r) => server.close(r));
  if (mongoose) await mongoose.connection.close();
});

maybe('trial: new user both plans, card always; returning user none; active guard', async () => {
  for (const plan of ['monthly', 'program']) {
    const { user } = await makeUser(`new${plan}`);
    const out = await billing.checkout(user, plan);
    const p = mock.checkouts.at(-1);
    // The 7-day trial is App-tier only (Jake, 2026-12-19): Society
    // charges on signup, no trial_period_days at all.
    assert.equal(out.trialDays, plan === 'monthly' ? 7 : 0);
    assert.equal(p.subscription_data.trial_period_days, plan === 'monthly' ? 7 : undefined);
    assert.equal(p.payment_method_collection, 'always');
    assert.equal(p.allow_promotion_codes, false);
    assert.equal(p.line_items[0].price, plan === 'monthly' ? 'price_month' : 'price_program');
  }
  const { user } = await makeUser('returning');
  await billing.syncSubscription(subObj(uniq('sub'), user, { status: 'canceled', periodEnd: nowS() - DAY }));
  const out = await billing.checkout(await fresh(user), 'monthly');
  assert.equal(out.trialDays, 0);
  assert.equal(mock.checkouts.at(-1).subscription_data.trial_period_days, undefined);
  assert.equal(mock.checkouts.at(-1).payment_method_collection, 'always');
  const { user: live } = await makeUser('live');
  await billing.syncSubscription(subObj(uniq('sub'), live));
  await assert.rejects(async () => billing.checkout(await fresh(live), 'monthly'), /already have an active subscription/);
});

maybe('trialing = access, trialUsed stamped, trial_will_end, then active; past_due = none', async () => {
  const { user, token } = await makeUser('trialer');
  const id = uniq('sub');
  const t = { trialStart: nowS(), trialEnd: nowS() + 7 * DAY };
  await hook(evt('customer.subscription.created', subObj(id, user, { status: 'trialing', periodEnd: t.trialEnd, ...t })));
  let s = (await call('GET', '/billing/status', { token })).json.data;
  assert.equal(s.isActive, true); assert.equal(s.status, 'trialing'); assert.ok(s.trialEnd);
  assert.equal(s.trialUsed, true); assert.equal(s.trialEligible, false);
  await hook(evt('customer.subscription.trial_will_end', subObj(id, user, { status: 'trialing', periodEnd: t.trialEnd, ...t }), nowS() + 10));
  await hook(evt('customer.subscription.updated', subObj(id, user, { status: 'active', ...t }), nowS() + 20));
  s = await billing.status(await fresh(user));
  assert.equal(s.isActive, true); assert.equal(s.status, 'active');
  // Payment failure via mocked invoice -> subscription re-read as past_due.
  mock.subs.set(id, subObj(id, user, { status: 'past_due', ...t }));
  await hook(evt('invoice.payment_failed', { id: uniq('in'), subscription: id }, nowS() + 30));
  s = await billing.status(await fresh(user));
  assert.equal(s.status, 'past_due'); assert.equal(s.isActive, false);
  mock.subs.set(id, subObj(id, user, { status: 'active', ...t }));
  await hook(evt('invoice.paid', { id: uniq('in'), parent: { subscription_details: { subscription: id } } }, nowS() + 40));
  assert.equal((await billing.status(await fresh(user))).isActive, true);
});

maybe('entitlement: stale canceled never locks out; null period end never forever', async () => {
  const { user } = await makeUser('twosubs');
  await billing.syncSubscription(subObj(uniq('sub'), user)); // live, first
  await new Promise((r) => setTimeout(r, 10));
  await billing.syncSubscription(subObj(uniq('sub'), user, { status: 'canceled', periodEnd: nowS() - DAY })); // updated LATER
  const s = await billing.status(await fresh(user));
  assert.equal(s.isActive, true); assert.equal(s.status, 'active'); // current prefers entitled
  const { user: noEnd } = await makeUser('noend');
  await billing.syncSubscription(subObj(uniq('sub'), noEnd, { periodEnd: null }));
  assert.equal((await billing.status(await fresh(noEnd))).isActive, false);
});

maybe('webhooks: out-of-order ignored, plan switch by price, duplicate, unknown user retries', async () => {
  const { user } = await makeUser('order');
  const id = uniq('sub'); const t0 = nowS();
  await hook(evt('customer.subscription.updated', subObj(id, user), t0 + 100));
  const old = await hook(evt('customer.subscription.deleted', subObj(id, user, { status: 'canceled' }), t0));
  assert.equal(old.ignored, 'out-of-order event');
  assert.equal((await Subscription.findOne({ stripeSubscriptionId: id })).status, 'active');
  // Portal switch to the program tier: price beats stale metadata plan=monthly.
  const ev = evt('customer.subscription.updated', subObj(id, user, { price: 'price_program', metaPlan: 'monthly' }), t0 + 200);
  await hook(ev);
  const sub = await Subscription.findOne({ stripeSubscriptionId: id }).lean();
  assert.equal(sub.plan, 'program'); assert.equal(sub.amount, 9900); assert.equal(sub.interval, 'month');
  assert.equal((await hook(ev)).duplicate, true);
  // Checkout session with subscription as a STRING (mocked retrieve).
  const { user: co } = await makeUser('checkoutstr');
  const coId = uniq('sub'); mock.subs.set(coId, subObj(coId, co, { status: 'trialing', trialStart: nowS(), trialEnd: nowS() + 7 * DAY, periodEnd: nowS() + 7 * DAY }));
  await hook(evt('checkout.session.completed', { id: uniq('cs'), subscription: coId, client_reference_id: String(co._id) }));
  assert.equal((await billing.status(await fresh(co))).status, 'trialing');
  // Unknown user: event FAILS (Stripe retries), then the link lands and the
  // same event id is reclaimed and processed — never lost.
  const ghostId = new mongoose.Types.ObjectId();
  const ghost = evt('customer.subscription.created',
    subObj(uniq('sub'), { _id: ghostId }, { customer: 'cus_ghost' }));
  await assert.rejects(async () => hook(ghost), /no known user/);
  assert.equal((await WebhookEvent.findOne({ eventId: ghost.id })).status, 'failed');
  await User.create({ _id: ghostId, tenantId: 't-ghost', email: 'ghost@test.local', password: 'test-pass-1' });
  await hook(ghost);
  assert.equal((await WebhookEvent.findOne({ eventId: ghost.id })).status, 'processed');
  assert.equal((await billing.status(ghostId)).isActive, true);
});

maybe('customer.deleted cancels + detaches; resync recovers a missed webhook', async () => {
  const { user } = await makeUser('deleted');
  const id = uniq('sub');
  await billing.syncSubscription(subObj(id, user, { customer: 'cus_del1' }));
  assert.equal((await fresh(user)).stripeCustomerId, 'cus_del1');
  await hook(evt('customer.deleted', { id: 'cus_del1', deleted: true }, nowS() + 50));
  assert.equal((await Subscription.findOne({ stripeSubscriptionId: id })).status, 'canceled');
  assert.equal((await fresh(user)).stripeCustomerId, undefined);
  assert.equal((await billing.status(await fresh(user))).isActive, false);

  const { user: r, token } = await makeUser('resync', { stripeCustomerId: 'cus_resync' });
  mock.lists.set('cus_resync', [subObj(uniq('sub'), r, { customer: 'cus_resync' })]);
  assert.equal((await billing.status(r)).isActive, false);
  const out = await call('POST', '/billing/resync', { token });
  assert.equal(out.status, 200, out.text);
  assert.equal(out.json.data.isActive, true);
});

maybe('admin deactivate: valid status, one write, no embedded summary', async () => {
  const { user } = await makeUser('adminoff');
  await billing.syncSubscription(subObj(uniq('sub'), user));
  const res = await call('POST', '/admin/subscriptions/deactivate',
    { body: { userId: String(user._id) }, headers: { 'x-internal-api-key': 'billing-test-internal' } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.data.subscriptionStatus, 'canceled');
  assert.equal((await billing.status(await fresh(user))).isActive, false);
  assert.equal((await fresh(user)).subscription.status, 'none'); // deprecated, untouched
});

maybe('coupons: coach-only CRUD, registration, limits, stacking, deactivation', async () => {
  const { token: clientToken } = await makeUser('nosy');
  assert.equal((await call('GET', '/billing/coupons', { token: clientToken })).status, 403);
  assert.equal((await call('POST', '/billing/coupons', { token: clientToken, body: { code: 'HACK1', durationAmount: 1, durationUnit: 'years' } })).status, 403);
  const created = await call('POST', '/billing/coupons', { token: coachToken,
    body: { code: 'hola14', description: 'two weeks', durationAmount: 14, durationUnit: 'days', maxRedemptions: 2 } });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.data.code, 'HOLA14');
  assert.equal((await call('POST', '/billing/coupons', { token: coachToken,
    body: { code: 'HOLA14', durationAmount: 1, durationUnit: 'days' } })).status, 409);

  // Registration: valid code (separate from referral) grants, no card/sub.
  const reg = await call('POST', '/auth/register', { body: { email: 'couponreg@test.local',
    password: 'test-pass-1', firstName: 'Coco', phoneNumber: '512-555-0147', couponCode: ' hola14 ' } });
  assert.equal(reg.status, 201, reg.text);
  const s = (await call('GET', '/billing/status', { token: reg.json.data.accessToken })).json.data;
  assert.equal(s.isActive, true); assert.equal(s.source, 'coupon'); assert.equal(s.coupon.code, 'HOLA14');
  assert.ok(Math.abs(new Date(s.coupon.freeUntil) - Date.now() - 14 * DAY * 1000) < 60000);
  assert.equal(s.trialEligible, true);
  // Bad codes at registration: clear 400, NO account.
  await coupons.createCoupon(coach._id, { code: 'OLDCODE', durationAmount: 1, durationUnit: 'months', validUntil: new Date(Date.now() - DAY * 1000) });
  await coupons.createCoupon(coach._id, { code: 'OFFCODE', durationAmount: 1, durationUnit: 'months', active: false });
  for (const [code, pattern] of [['NOPE99', /not recognized/], ['OLDCODE', /expired/], ['OFFCODE', /no longer active/]]) {
    const email = `bad-${code.toLowerCase()}@test.local`;
    const res = await call('POST', '/auth/register', { body: { email, password: 'test-pass-1', phoneNumber: '512-555-0147', couponCode: code } });
    assert.equal(res.status, 400, res.text); assert.match(res.json.message, pattern);
    assert.equal(await User.findOne({ email }), null);
  }
  // Per-user limit (1) and global cap (2: reg + one more, third refused).
  const coco = await User.findOne({ email: 'couponreg@test.local' });
  await assert.rejects(async () => coupons.redeemCoupon(coco, 'HOLA14'), /already redeemed/);
  const { user: second } = await makeUser('second');
  await coupons.redeemCoupon(second, 'HOLA14', { source: 'paywall' });
  const { user: third } = await makeUser('third');
  await assert.rejects(async () => coupons.redeemCoupon(third, 'HOLA14'), /fully redeemed/);
  assert.equal((await Coupon.findOne({ code: 'HOLA14' })).redemptionCount, 2);

  // Stacking extends from current free-until; deactivation never revokes.
  const month = await coupons.createCoupon(coach._id, { code: 'MES1', durationAmount: 1, durationUnit: 'months' });
  const before = (await billing.status(coco)).coupon.freeUntil;
  const grant = await coupons.redeemCoupon(coco, 'MES1', { source: 'settings' });
  assert.equal(new Date(grant.freeFrom).toISOString(), new Date(before).toISOString());
  assert.equal(new Date(grant.freeUntil).toISOString(), addDuration(new Date(before), { amount: 1, unit: 'months' }).toISOString());
  await call('POST', `/billing/coupons/${month.id}/deactivate`, { token: coachToken });
  assert.equal((await billing.status(coco)).isActive, true);
  const reds = (await call('GET', `/billing/coupons/${month.id}/redemptions`, { token: coachToken })).json.data.redemptions;
  assert.equal(reds[0].user.email, 'couponreg@test.local');
  // Edit works, code immutable.
  const upd = await call('PUT', `/billing/coupons/${month.id}`, { token: coachToken, body: { description: 'edited', code: 'OTHER' } });
  assert.equal(upd.json.data.code, 'MES1'); assert.equal(upd.json.data.description, 'edited');
});

maybe('coupons: newUsersOnly, Stripe-active block, 1yr, expiry then trial still offered', async () => {
  await coupons.createCoupon(coach._id, { code: 'NUEVA', durationAmount: 1, durationUnit: 'years', newUsersOnly: true });
  const { user: old } = await makeUser('oldtimer');
  await billing.syncSubscription(subObj(uniq('sub'), old, { status: 'canceled', periodEnd: nowS() - DAY }));
  await assert.rejects(async () => coupons.redeemCoupon(old, 'NUEVA'), /new users only/);
  const { user: paid } = await makeUser('paidup');
  await billing.syncSubscription(subObj(uniq('sub'), paid));
  await assert.rejects(async () => coupons.redeemCoupon(await fresh(paid), 'NUEVA'), /already have an active subscription/);

  const { user } = await makeUser('yearfree');
  const grant = await coupons.redeemCoupon(user, 'NUEVA', { source: 'paywall' });
  assert.equal(new Date(grant.freeUntil).toISOString(),
    addDuration(new Date(grant.freeFrom), { amount: 1, unit: 'years' }).toISOString());
  assert.equal((await billing.status(user)).source, 'coupon');
  // Coupon expires -> no access, and the 7-day trial was never burned.
  await Redemption.updateMany({ userId: user._id }, { freeUntil: new Date(Date.now() - 1000) });
  const s = await billing.status(await fresh(user));
  assert.equal(s.isActive, false); assert.equal(s.trialEligible, true);
  const out = await billing.checkout(await fresh(user), 'monthly');
  assert.equal(out.trialDays, 7);
  assert.equal(mock.checkouts.at(-1).subscription_data.trial_period_days, 7);
  assert.equal(mock.checkouts.at(-1).payment_method_collection, 'always');
});

maybe('paywall gates meals/foods/ai/legacy recipes; profile/settings/billing open', async () => {
  process.env.PAYWALL_ENABLED = 'true';
  try {
    const { user, token } = await makeUser('locked');
    for (const [m, p, body] of [['GET', '/meals'], ['GET', '/foods/search?q=x'], ['GET', '/recipes'], ['GET', '/my-recipes'], ['GET', '/my-recipes/recent-foods'],
      ['POST', '/ai/log-from-description', { description: 'tacos' }]]) {
      assert.equal((await call(m, p, { token, body })).status, 402, `${m} ${p}`);
    }
    assert.notEqual((await call('GET', '/profile', { token })).status, 402);
    assert.notEqual((await call('GET', '/settings', { token })).status, 402);
    assert.equal((await call('GET', '/billing/status', { token })).status, 200);
    // Coupon redeemed at the paywall opens the same routes; coach bypasses.
    await coupons.createCoupon(coach._id, { code: 'ABRE7', durationAmount: 7, durationUnit: 'days' });
    const r = await call('POST', '/billing/coupons/redeem', { token, body: { code: 'abre7', source: 'paywall' } });
    assert.equal(r.status, 200, r.text);
    assert.notEqual((await call('GET', '/meals', { token })).status, 402);
    assert.notEqual((await call('GET', '/meals', { token: coachToken })).status, 402);
    assert.ok(user);
  } finally { delete process.env.PAYWALL_ENABLED; }
});

maybe('lifetime: TITILOVESJAKE at registration, never expires, blocks coupons+checkout', async () => {
  await coupons.ensureBuiltInCoupons();
  await coupons.ensureBuiltInCoupons(); // idempotent
  assert.equal(await Coupon.countDocuments({ code: 'TITILOVESJAKE' }), 1);
  const reg = await call('POST', '/auth/register', { body: { email: 'titi@test.local',
    password: 'test-pass-1', firstName: 'Titi', phoneNumber: '512-555-0148', couponCode: 'titilovesjake' } });
  assert.equal(reg.status, 201, reg.text);
  const user = await User.findOne({ email: 'titi@test.local' });
  const s = await billing.status(user);
  assert.equal(s.isActive, true); assert.equal(s.source, 'coupon');
  assert.deepEqual(s.coupon, { code: 'TITILOVESJAKE', freeUntil: null, lifetime: true });
  // Entitled in the far future, no fake date.
  const { getEntitlement } = require('../src/services/entitlement');
  assert.equal((await getEntitlement(user, { now: new Date('2126-01-01T00:00:00Z') })).billingActive, true);
  // No more coupons (incl. the same one), no Stripe checkout.
  await assert.rejects(async () => coupons.redeemCoupon(user, 'TITILOVESJAKE'), /free access for life/);
  await assert.rejects(async () => billing.checkout(await fresh(user), 'monthly'), /free access for life/);
  // Diana's MCP insights see lifetime.
  const summary = await require('../src/mcp/insights').getClientSummary({ clientId: String(user._id) });
  assert.equal(summary.subscription.coupon.lifetime, true);
  assert.equal(summary.subscription.coupon.freeUntil, null);
  // Deactivation keeps the grant and boot-ensure never resurrects it.
  const titi = await Coupon.findOne({ code: 'TITILOVESJAKE' });
  await coupons.deactivateCoupon(titi._id);
  await coupons.ensureBuiltInCoupons();
  assert.equal((await Coupon.findOne({ code: 'TITILOVESJAKE' }).lean()).active, false);
  assert.equal((await billing.status(user)).coupon.lifetime, true);
  // Coach can create another lifetime coupon; Stripe-active still blocks.
  const made = await coupons.createCoupon(coach._id, { code: 'FOREVER', durationUnit: 'lifetime' });
  assert.deepEqual(made.duration, { amount: null, unit: 'lifetime' });
  const { user: paid } = await makeUser('paidlife');
  await billing.syncSubscription(subObj(uniq('sub'), paid));
  await assert.rejects(async () => coupons.redeemCoupon(await fresh(paid), 'FOREVER'), /already have an active subscription/);
});

maybe('sample coupons: every use case, dev-seed only, idempotent, failures fail', async () => {
  const fs = require('fs'); const path = require('path');
  const { seedSampleCoupons, sampleCoupons } = require('../scripts/sampleCoupons');
  // Production boot never touches samples.
  assert.ok(!fs.readFileSync(path.join(__dirname, '../src/config/database.js'), 'utf8').includes('sampleCoupons'));
  const first = await seedSampleCoupons();
  const again = await seedSampleCoupons();
  assert.equal(first.length, sampleCoupons().length);
  assert.equal(await Coupon.countDocuments({ code: /^SAMPLE/ }), first.length);
  assert.deepEqual(again.map((c) => c.redemptionCount), first.map((c) => c.redemptionCount));
  for (const [code, msg] of [['SAMPLEEXPIRED', /expired/], ['SAMPLEINACTIVE', /no longer active/],
    ['SAMPLENOTSTARTED', /not active yet/], ['SAMPLEEXHAUSTED', /fully redeemed/]]) {
    const { user } = await makeUser(`s${code.slice(6).toLowerCase()}`);
    await assert.rejects(async () => coupons.redeemCoupon(user, code), msg, code);
  }
  // Stacking sample: 3x per person, 4th refused.
  const { user: stacker } = await makeUser('stacker');
  for (let i = 0; i < 3; i += 1) await coupons.redeemCoupon(stacker, 'SAMPLESTACK');
  await assert.rejects(async () => coupons.redeemCoupon(stacker, 'SAMPLESTACK'), /already redeemed/);
  // Single-use sample: second person refused.
  const { user: a } = await makeUser('singlea'); const { user: b } = await makeUser('singleb');
  await coupons.redeemCoupon(a, 'SAMPLESINGLEUSE');
  await assert.rejects(async () => coupons.redeemCoupon(b, 'SAMPLESINGLEUSE'), /fully redeemed/);
  // Welcome is new-users-only; lifetime sample is lifetime.
  await assert.rejects(async () => coupons.redeemCoupon(stacker, 'SAMPLEWELCOME'), /new users only/);
  const { user: life } = await makeUser('samplelife');
  assert.equal((await coupons.redeemCoupon(life, 'SAMPLELIFETIME')).lifetime, true);
});

maybe('registration payment: checkout trial+card, abandoned locked, resume, verify-session, duplicate, coupon/dev', async () => {
  process.env.PAYWALL_ENABLED = 'true';
  try {
    // Public config is the frontend's source of truth (no Vite flag).
    const cfg = await call('GET', '/billing/config');
    assert.equal(cfg.status, 200); assert.equal(cfg.json.data.paywallEnabled, true);
    const reg = await call('POST', '/auth/register', { body: { email: 'payflow@test.local',
      password: 'test-pass-1', firstName: 'Pay', phoneNumber: '512-555-0149' } });
    assert.equal(reg.status, 201, reg.text);
    let token = reg.json.data.accessToken;
    // Not entitled: data routes locked until payment or coupon.
    assert.equal((await call('GET', '/meals', { token })).status, 402);
    const co = await call('POST', '/billing/checkout', { token, body: { plan: 'monthly', flow: 'registration' } });
    assert.equal(co.status, 200, co.text);
    const p = mock.checkouts.at(-1);
    assert.equal(p.subscription_data.trial_period_days, 7);
    assert.equal(p.payment_method_collection, 'always');
    assert.match(p.cancel_url, /\/register\/payment\?canceled=1$/);
    // Abandoned: duplicate registration directs to login; login resumes, still locked.
    const dup = await call('POST', '/auth/register', { body: { email: 'payflow@test.local',
      password: 'test-pass-1', phoneNumber: '512-555-0149' } });
    assert.equal(dup.status, 409); assert.equal(dup.json.code, 'email_already_registered');
    assert.match(dup.json.message, /Log in to finish setting up payment/);
    const login = await call('POST', '/auth/login', { body: { email: 'payflow@test.local', password: 'test-pass-1' } });
    assert.equal(login.status, 200, login.text); token = login.json.data.accessToken;
    assert.equal((await call('GET', '/meals', { token })).status, 402);
    assert.equal((await call('POST', '/billing/checkout', { token, body: { plan: 'program' } })).status, 200);
    // Success BEFORE webhook: server verifies the session with Stripe.
    const user = await User.findOne({ email: 'payflow@test.local' });
    const sub = subObj(uniq('sub'), user, { status: 'trialing', price: 'price_program',
      trialStart: nowS(), trialEnd: nowS() + 7 * DAY });
    mock.sessions.set('cs_test_payflow', { id: 'cs_test_payflow', status: 'complete',
      client_reference_id: String(user._id), metadata: { userId: String(user._id) }, subscription: sub });
    const v = await call('POST', '/billing/verify-session', { token, body: { sessionId: 'cs_test_payflow' } });
    assert.equal(v.status, 200, v.text); assert.equal(v.json.data.isActive, true);
    assert.notEqual((await call('GET', '/meals', { token })).status, 402);
    // Someone else's session is refused; late webhook applies idempotently.
    const { token: other } = await makeUser('sessionthief');
    assert.equal((await call('POST', '/billing/verify-session', { token: other, body: { sessionId: 'cs_test_payflow' } })).status, 403);
    await hook(evt('customer.subscription.updated', sub));
    assert.equal((await billing.status(await fresh(user))).isActive, true);
    // Coupon at registration skips Stripe entirely.
    await coupons.createCoupon(coach._id, { code: 'SKIPPAY', durationAmount: 30, durationUnit: 'days' });
    const before = mock.checkouts.length;
    const creg = await call('POST', '/auth/register', { body: { email: 'couponpay@test.local',
      password: 'test-pass-1', phoneNumber: '512-555-0150', couponCode: 'SKIPPAY' } });
    assert.equal(creg.status, 201, creg.text); assert.equal(mock.checkouts.length, before);
    assert.notEqual((await call('GET', '/meals', { token: creg.json.data.accessToken })).status, 402);
  } finally { delete process.env.PAYWALL_ENABLED; }
  // Paywall off (local dev): config says so and data routes are open.
  assert.equal((await call('GET', '/billing/config')).json.data.paywallEnabled, false);
  const { token } = await makeUser('devopen');
  assert.notEqual((await call('GET', '/meals', { token })).status, 402);
});

maybe('flag mismatch repro: backend paywall on, no Vite flag — config true, 402 subscription_required, payment reachable', async () => {
  // Jake's exact state: backend PAYWALL_ENABLED=true, frontend built with no
  // paywall flag. There is no Vite flag anymore; public config says true,
  // data routes answer 402+code (the frontend redirects any such response
  // to /resubscribe), and billing stays reachable so the locked account
  // recovers on refresh/login instead of a Try again dead end.
  const fs = require('fs'); const path = require('path');
  const api = fs.readFileSync(path.join(__dirname, '../../src/app/services/api.ts'), 'utf8');
  assert.match(api, /subscription_required/); assert.match(api, /assign\('\/resubscribe'\)/);
  assert.ok(!fs.readFileSync(path.join(__dirname, '../../src/app/lib/paywall.ts'), 'utf8').includes('import.meta.env'));
  process.env.PAYWALL_ENABLED = 'true';
  try {
    const reg = await call('POST', '/auth/register', { body: { email: 'mismatch@test.local',
      password: 'test-pass-1', phoneNumber: '512-555-0151' } });
    assert.equal(reg.status, 201, reg.text);
    const token = reg.json.data.accessToken;
    assert.equal((await call('GET', '/billing/config')).json.data.paywallEnabled, true);
    const locked = await call('GET', '/meals', { token });
    assert.equal(locked.status, 402); assert.equal(locked.json.code, 'subscription_required');
    assert.equal((await call('GET', '/billing/status', { token })).json.data.isActive, false);
    assert.equal((await call('POST', '/billing/checkout', { token, body: { plan: 'monthly' } })).status, 200);
  } finally { delete process.env.PAYWALL_ENABLED; }
});
