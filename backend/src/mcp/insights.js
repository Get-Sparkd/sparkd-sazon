/**
 * Coach-only, READ-ONLY client insights for the MCP server: what Diana's
 * clients are actually doing, from the records the app really stores.
 *
 * Sources, and only these: User (role/status/dates, plus the referral
 * code/attribution and the required phone + optional Instagram handle — coach-only here, no client endpoint exposes another client),
 * UserProfile (entered
 * targets + meal counts), SazonDayPlan (recipe snapshots still on a day),
 * Meal (off-menu logger), SazonPlanner (grocery planner picks/checks),
 * Subscription (status + plan only, no payment
 * details), CoachRecipe. There is no weight/activity/HealthKit data in
 * this product (Planner replaced Progress), so none is read here.
 *
 * Honest limits, repeated in tool output where they matter:
 *  - Targets are not snapshotted per day, so adherence is always against
 *    the client's CURRENT targets and meal counts.
 *  - There is no event log: menu views, clicks, swaps/clears and scaling
 *    fit at pick time are NOT tracked. A selection counted here is one
 *    still on a day plan in the range.
 *  - Planner/grocery usage is reported only if the Planner model stores it.
 *  - Dates are the client's YYYY-MM-DD day strings (logger entries without
 *    one fall back to their UTC date, exactly like the day ledger).
 *
 * Single-coach v1: "clients" = role 'client', excluding demo/dev accounts.
 * Nothing here writes, and no password, hash, auth/push token, receipt,
 * payment identifier, device id or location field is ever selected.
 */
const mongoose = require('mongoose');
const User = require('../models/User');
const UserProfile = require('../models/UserProfile');
const SazonDayPlan = require('../models/SazonDayPlan');
const Meal = require('../models/Meal');
const Subscription = require('../models/Subscription');
const CouponRedemption = require('../models/CouponRedemption');
const { entitlementFrom } = require('../services/entitlement');
const CoachRecipe = require('../models/CoachRecipe');
const SazonPlanner = require('../models/SazonPlanner');
const sazon = require('../services/sazon/sazonService');
const engine = require('../services/sazon/engine');
const { PLANNER_DAYS, normalizePlannerDays } = require('../services/sazon/config');
const { tabForCategory } = require('./recipes');
const { invalid, notFound } = require('./errors');

const MAX_RANGE_DAYS = 92;
const DAY_MS = 24 * 60 * 60 * 1000;
const dateStr = (d) => d.toISOString().slice(0, 10);
const parseDate = (s) => new Date(`${s}T00:00:00.000Z`);

function resolveRange({ startDate, endDate } = {}, defaultDays = 7) {
  const end = endDate || dateStr(new Date());
  const start = startDate || dateStr(new Date(parseDate(end).getTime() - (defaultDays - 1) * DAY_MS));
  for (const [field, value] of [['startDate', start], ['endDate', end]]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parseDate(value).getTime())
      || dateStr(parseDate(value)) !== value) {
      throw invalid(`${field} must be a real date as YYYY-MM-DD.`, { field });
    }
  }
  const days = Math.round((parseDate(end) - parseDate(start)) / DAY_MS) + 1;
  if (days < 1) throw invalid('startDate must be on or before endDate.', { field: 'startDate' });
  if (days > MAX_RANGE_DAYS) {
    throw invalid(`Range is ${days} days; the maximum is ${MAX_RANGE_DAYS}. Ask for a shorter window.`, { field: 'startDate', maxDays: MAX_RANGE_DAYS });
  }
  return { startDate: start, endDate: end, days };
}

const excludedEmails = () =>
  String(process.env.MCP_EXCLUDED_CLIENT_EMAILS || '')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

/** Real clients only: never the coach, never seeded demo/dev accounts. */
function clientFilter(extra = {}) {
  return {
    role: 'client',
    isDemoAccount: { $ne: true },
    email: { $not: /@sazon\.local$/i, ...(excludedEmails().length ? { $nin: excludedEmails() } : {}) },
    ...extra,
  };
}

// Explicit allowlist — a new sensitive User field can never leak by default.
const CLIENT_FIELDS = '_id tenantId email firstName lastName isActive createdAt lastLogin lastDailyActiveDate trialUsed referralCode referredBy socialLinks.instagram phoneNumber marketingConsent.texts.optedIn marketingConsent.texts.phoneNumber marketingConsent.emailOptedOut bundle.status bundle.currentPeriodEnd bundle.cancelAtPeriodEnd bundle.source';

const loadClients = (extra) => User.find(clientFilter(extra)).select(CLIENT_FIELDS).lean();

async function loadClient(clientId) {
  if (!mongoose.isValidObjectId(clientId)) throw notFound('Client', clientId);
  const [client] = await loadClients({ _id: clientId });
  if (!client) throw notFound('Client', clientId);
  return client;
}

const mealDate = (m) => m.sazonDate || dateStr(new Date(m.timestamp));
// Logger math, mirroring sazonService.mealMacros (not exported there):
// quantity is in the food's serving unit.
function mealMacros(meal) {
  const servingSize = Number(meal.foodItem?.servingSize) || 0;
  const factor = servingSize > 0 ? (Number(meal.quantity) || 0) / servingSize : 0;
  return engine.scaleMacros(meal.foodItem || {}, factor);
}

/** Plans + meals for a set of clients in a range, grouped userId -> date. */
async function loadDays(clients, range) {
  const ids = clients.map((c) => c._id);
  if (!ids.length) return new Map();
  const [plans, meals] = await Promise.all([
    SazonDayPlan.find({ userId: { $in: ids }, date: { $gte: range.startDate, $lte: range.endDate } }).lean(),
    Meal.find({
      userId: { $in: ids },
      $or: [
        { sazonDate: { $gte: range.startDate, $lte: range.endDate } },
        {
          $or: [{ sazonDate: null }, { sazonDate: { $exists: false } }],
          timestamp: { $gte: parseDate(range.startDate), $lt: new Date(parseDate(range.endDate).getTime() + DAY_MS) },
        },
      ],
    }).lean(),
  ]);
  const byUser = new Map(ids.map((id) => [String(id), new Map()]));
  const day = (userId, date) => {
    const days = byUser.get(String(userId));
    if (!days.has(date)) days.set(date, { date, selections: [], meals: [] });
    return days.get(date);
  };
  for (const p of plans) if (p.selections?.length) day(p.userId, p.date).selections = p.selections;
  for (const m of meals) day(m.userId, mealDate(m)).meals.push(m);
  for (const days of byUser.values()) {
    for (const [date, d] of days) if (!d.selections.length && !d.meals.length) days.delete(date);
  }
  return byUser;
}

/** One day through the app's own ledger engine (current targets/counts). */
function computeClientDay(setup, d) {
  if (!setup.configured) return null;
  const selections = {};
  for (const s of d.selections) {
    selections[s.slotId] = {
      recipeId: s.recipeId ? String(s.recipeId) : null,
      name: s.name, photoUrl: s.photoUrl || null, macros: s.macros,
      ingredients: s.ingredients || [], instructions: s.instructions || [],
    };
  }
  return engine.computeDay({
    targets: setup.targets,
    mealCounts: setup.mealCounts,
    selections,
    loggedMeals: d.meals.map((m) => ({
      slotId: m.sazonSlotId || null, mealId: String(m._id),
      name: m.foodItem?.name || 'Logged food', macros: mealMacros(m),
    })),
  });
}

const round1 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10);
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * Transparent per-client numbers over their active days in the range.
 * active = a recipe or logged food that day; planned = at least one recipe;
 * completed = every configured slot filled (recipe or logged).
 */
function dayStats(setup, daysMap) {
  const days = [...(daysMap?.values() || [])].sort((a, b) => a.date.localeCompare(b.date));
  const computed = days.map((d) => ({ d, c: computeClientDay(setup, d) }));
  const withLedger = computed.filter((x) => x.c);
  const completed = withLedger.filter((x) => x.c.slots.every((s) => s.status !== 'empty'));
  const pct = (x, k) => (x.c.targets[k] > 0 ? (x.c.consumed[k] / x.c.targets[k]) * 100 : null);
  const recipeSlots = withLedger.flatMap((x) => x.c.slots.filter((s) => s.status === 'recipe'));
  const loggedSlots = withLedger.flatMap((x) => x.c.slots.filter((s) => s.status === 'logged'));
  return {
    activeDays: days.length,
    plannedDays: days.filter((d) => d.selections.length).length,
    completedDays: setup.configured ? completed.length : null,
    incompleteActiveDays: setup.configured ? withLedger.length - completed.length : null,
    lastFoodActivityDate: days.length ? days[days.length - 1].date : null,
    consecutiveActiveDaysAtLastActivity: (() => {
      let n = 0;
      for (let i = days.length - 1; i >= 0; i -= 1) {
        if (i < days.length - 1
          && parseDate(days[i + 1].date) - parseDate(days[i].date) !== DAY_MS) break;
        n += 1;
      }
      return n;
    })(),
    recipePicks: days.reduce((n, d) => n + d.selections.length, 0),
    offMenuLogs: days.reduce((n, d) => n + d.meals.length, 0),
    menuVsOffMenu: setup.configured ? {
      recipeSlots: recipeSlots.length,
      loggedSlots: loggedSlots.length,
      recipeCalories: Math.round(recipeSlots.reduce((n, s) => n + (s.selection.macros.calories || 0), 0)),
      offMenuCalories: Math.round(
        loggedSlots.reduce((n, s) => n + (s.selection.macros.calories || 0), 0)
        + withLedger.reduce((n, x) => n + (x.c.unassigned.calories || 0), 0)),
    } : null,
    adherence: withLedger.length ? {
      basis: 'active days, against CURRENT targets (targets are not snapshotted per day)',
      avgActualPerActiveDay: Object.fromEntries(engine.MACRO_KEYS.map((k) =>
        [k, round1(avg(withLedger.map((x) => x.c.consumed[k])))])),
      avgPercentOfTarget: Object.fromEntries(engine.MACRO_KEYS.map((k) =>
        [k, round1(avg(withLedger.map((x) => pct(x, k)).filter((v) => v != null)))])),
      daysWithin10PercentOfCalorieTarget: withLedger.filter((x) => Math.abs(pct(x, 'calories') - 100) <= 10).length,
    } : null,
    _computed: computed,
  };
}
const publicStats = ({ _computed, ...s }) => s;

/** Same one entitlement decision as the app gate: ANY entitled Stripe sub
 *  (not the most recently updated) or an unexpired coupon grant. */
async function subscriptionsByUser(clients) {
  const ids = clients.map((c) => c._id);
  const [subs, grants] = await Promise.all([
    Subscription.find({ userId: { $in: ids } })
      .select('userId status plan currentPeriodEnd willCancelAtPeriodEnd trialEnd updatedAt').lean(),
    CouponRedemption.find({ userId: { $in: ids } }).select('userId code freeUntil lifetime').lean(),
  ]);
  const by = (rows) => rows.reduce((m, r) => m.set(String(r.userId), [...(m.get(String(r.userId)) || []), r]), new Map());
  const [sBy, gBy] = [by(subs), by(grants)];
  return new Map(clients.map((c) => [String(c._id),
    entitlementFrom({ role: 'client', subscriptions: sBy.get(String(c._id)) || [], grants: gBy.get(String(c._id)) || [], bundle: c.bundle || null })]));
}

const subscriptionView = (client, ent) => ({
  status: ent?.subscription?.status || 'none',
  plan: ent?.subscription?.plan || null,
  currentPeriodEnd: ent?.subscription?.currentPeriodEnd || null,
  willCancelAtPeriodEnd: Boolean(ent?.subscription?.willCancelAtPeriodEnd),
  trialEnd: ent?.subscription?.trialEnd || null,
  trialUsed: Boolean(client.trialUsed),
  hasAccess: Boolean(ent?.billingActive),
  accessSource: ent?.stripeActive ? 'stripe' : ent?.bundleActive ? 'bundle' : ent?.coupon ? 'coupon' : null,
  coupon: ent?.coupon ? { code: ent.coupon.code, freeUntil: ent.coupon.freeUntil, lifetime: Boolean(ent.coupon.lifetime) } : null,
  bundle: ent?.bundle ? { status: ent.bundle.status, currentPeriodEnd: ent.bundle.currentPeriodEnd || null,
    cancelAtPeriodEnd: Boolean(ent.bundle.cancelAtPeriodEnd), source: ent.bundle.source || null } : null,
});

/**
 * Who referred these clients, by referrer id. The referrer may be the
 * coach or a since-deactivated client, so this lookup is deliberately not
 * clientFilter-scoped — but it selects identity fields only.
 */
async function referrersFor(clients) {
  const ids = [...new Set(clients.map((c) => c.referredBy && String(c.referredBy)).filter(Boolean))];
  if (!ids.length) return new Map();
  const referrers = await User.find({ _id: { $in: ids } })
    .select('_id email firstName lastName role referralCode').lean();
  return new Map(referrers.map((r) => [String(r._id), r]));
}

function referredByView(c, referrers) {
  if (!c.referredBy) return null;
  const r = referrers?.get(String(c.referredBy));
  // Deleted referrer: keep the id so the attribution is not silently lost.
  return r ? {
    id: String(r._id),
    name: [r.firstName, r.lastName].filter(Boolean).join(' ') || null,
    email: r.email,
    role: r.role,
    referralCode: r.referralCode || null,
  } : { id: String(c.referredBy), name: null, email: null, role: null, referralCode: null };
}

const clientIdentity = (c, referrers) => ({
  id: String(c._id),
  name: [c.firstName, c.lastName].filter(Boolean).join(' ') || null,
  email: c.email,
  referralCode: c.referralCode || null,
  referredBy: referredByView(c, referrers),
  instagram: c.socialLinks?.instagram || null,
  phoneNumber: c.phoneNumber || null,
  // Only opted-in clients may get marketing texts/emails.
  marketingTextsOptedIn: !!c.marketingConsent?.texts?.optedIn,
  marketingTextsPhone: c.marketingConsent?.texts?.optedIn ? c.marketingConsent.texts.phoneNumber : null,
  marketingEmailOptedOut: !!c.marketingConsent?.emailOptedOut,
  accountActive: c.isActive !== false,
  joinedAt: c.createdAt,
  lastAppActiveDate: c.lastDailyActiveDate || (c.lastLogin ? dateStr(new Date(c.lastLogin)) : null),
});

async function setupsFor(clients) {
  const setups = await Promise.all(clients.map((c) => sazon.getSetup(c._id, c.tenantId)));
  return new Map(clients.map((c, i) => [String(c._id), setups[i]]));
}

/**
 * Grocery Planner usage (SazonPlanner: one planner per client, 1/3/7-day
 * horizon, recipe selections with portion counts, checked grocery items). A
 * legacy 30-day row the client has not reopened yet reports as 7 days here
 * (read-only — planner.js re-derives its counts on the client's next read),
 * so its portion total can still be the old one until then. Current state
 * only — the app stores no planner history, so "in range" means the planner
 * was last updated then.
 */
async function plannerUsage(clients, range) {
  const planners = await SazonPlanner.find({ userId: { $in: clients.map((c) => c._id) } }).lean();
  const withPicks = planners.filter((x) => x.selections?.length);
  const out = {
    clientsWithPlannerPicks: withPicks.length,
    plannersUpdatedInRange: planners.filter((x) => x.updatedAt >= parseDate(range.startDate)
      && x.updatedAt < new Date(parseDate(range.endDate).getTime() + DAY_MS)).length,
    byHorizonDays: Object.fromEntries(PLANNER_DAYS.map((d) =>
      [d, withPicks.filter((x) => normalizePlannerDays(x.days) === d).length])),
    totalSelections: withPicks.reduce((n, x) => n + x.selections.length, 0),
    totalPortions: withPicks.reduce((n, x) => n + x.selections.reduce((m, y) => m + (y.times || 0), 0), 0),
    checkedGroceryItems: planners.reduce((n, x) => n + (x.checked?.length || 0), 0),
    note: 'Current planner state; no planner history is stored.',
  };
  if (clients.length === 1) {
    const planner = planners[0] || null;
    if (!planner) return { ...out, planner: null };
    const recipes = await CoachRecipe.find({
      _id: { $in: (planner.selections || []).map((x) => x.recipeId).filter(Boolean) },
    }).select('name category status').lean();
    const byId = new Map(recipes.map((r) => [String(r._id), r]));
    out.planner = {
      horizonDays: normalizePlannerDays(planner.days),
      selections: (planner.selections || []).map((x) => ({
        times: x.times,
        recipeId: x.recipeId ? String(x.recipeId) : null,
        name: byId.get(String(x.recipeId))?.name || null,
        category: byId.get(String(x.recipeId))?.category || null,
        currentlyOnMenu: byId.get(String(x.recipeId))?.status === 'published',
      })),
      checkedGroceryItems: planner.checked?.length || 0,
      recentlyUsedCount: planner.recent?.length || 0,
      updatedAt: planner.updatedAt,
    };
  }
  return out;
}

async function getUserOverview(input = {}) {
  const range = resolveRange(input, 7);
  const clients = await loadClients();
  const [setups, daysByUser] = await Promise.all([setupsFor(clients), loadDays(clients, range)]);
  const stats = clients.map((c) => dayStats(setups.get(String(c._id)), daysByUser.get(String(c._id))));
  const active = stats.filter((s) => s.activeDays > 0);
  const ledgerDays = stats.flatMap((s) => s._computed.filter((x) => x.c));
  const sum = (xs, f) => xs.reduce((n, x) => n + (f(x) || 0), 0);
  return {
    range,
    clients: {
      total: clients.length,
      newInRange: clients.filter((c) => c.createdAt >= parseDate(range.startDate)
        && c.createdAt < new Date(parseDate(range.endDate).getTime() + DAY_MS)).length,
      activeInRange: active.length,
      inactiveInRange: clients.length - active.length,
      deactivatedAccounts: clients.filter((c) => c.isActive === false).length,
      setupComplete: clients.filter((c) => setups.get(String(c._id)).configured).length,
      setupMissing: clients.filter((c) => !setups.get(String(c._id)).configured).length,
    },
    days: {
      activeClientDays: sum(stats, (s) => s.activeDays),
      plannedClientDays: sum(stats, (s) => s.plannedDays),
      completedClientDays: sum(stats, (s) => s.completedDays),
      recipePicks: sum(stats, (s) => s.recipePicks),
      offMenuLogs: sum(stats, (s) => s.offMenuLogs),
      recipeCalories: sum(stats, (s) => s.menuVsOffMenu?.recipeCalories),
      offMenuCalories: sum(stats, (s) => s.menuVsOffMenu?.offMenuCalories),
    },
    adherence: ledgerDays.length ? {
      basis: 'active client-days with setup complete, against each client\'s CURRENT targets',
      clientDays: ledgerDays.length,
      avgActualPerActiveDay: Object.fromEntries(engine.MACRO_KEYS.map((k) =>
        [k, round1(avg(ledgerDays.map((x) => x.c.consumed[k])))])),
      avgPercentOfTarget: Object.fromEntries(engine.MACRO_KEYS.map((k) =>
        [k, round1(avg(ledgerDays.filter((x) => x.c.targets[k] > 0)
          .map((x) => (x.c.consumed[k] / x.c.targets[k]) * 100)))])),
      clientDaysWithin10PercentOfCalorieTarget: ledgerDays.filter((x) =>
        x.c.targets.calories > 0 && Math.abs((x.c.consumed.calories / x.c.targets.calories) * 100 - 100) <= 10).length,
    } : null,
    consistency: {
      note: 'Consecutive days with a recipe or logged food, ending at each client\'s last active day in the range (computed from records, no stored streak).',
      avgConsecutiveActiveDays: round1(avg(active.map((x) => x.consecutiveActiveDaysAtLastActivity))),
      longestConsecutiveActiveDays: active.length ? Math.max(...active.map((x) => x.consecutiveActiveDaysAtLastActivity)) : 0,
    },
    planner: await plannerUsage(clients, range),
    notTracked: ['menu views', 'clicks', 'recipe swaps/clears', 'scaling fit at pick time', 'historical targets'],
  };
}

async function listClients(input = {}) {
  const range = resolveRange(input, 28);
  const { query, setupStatus, includeDeactivated = false, page = 1, pageSize = 25 } = input;
  let clients = await loadClients();
  if (!includeDeactivated) clients = clients.filter((c) => c.isActive !== false);
  if (query) {
    const q = String(query).toLowerCase();
    clients = clients.filter((c) =>
      [c.email, c.firstName, c.lastName, c.referralCode, c.socialLinks?.instagram, c.phoneNumber]
        .filter(Boolean).join(' ').toLowerCase().includes(q));
  }
  const [setups, daysByUser, subs] = await Promise.all([
    setupsFor(clients), loadDays(clients, range), subscriptionsByUser(clients),
  ]);
  if (setupStatus) {
    clients = clients.filter((c) =>
      setups.get(String(c._id)).configured === (setupStatus === 'complete'));
  }
  clients.sort((a, b) => String(a.email).localeCompare(String(b.email)));
  const total = clients.length;
  const pageClients = clients.slice((page - 1) * pageSize, page * pageSize);
  const referrers = await referrersFor(pageClients);
  return {
    range,
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    clients: pageClients.map((c) => {
      const setup = setups.get(String(c._id));
      const s = publicStats(dayStats(setup, daysByUser.get(String(c._id))));
      return {
        ...clientIdentity(c, referrers),
        setupComplete: setup.configured,
        targetsSource: setup.targetsSource ?? null,
        subscription: subscriptionView(c, subs.get(String(c._id))),
        recent: {
          activeDays: s.activeDays, plannedDays: s.plannedDays, completedDays: s.completedDays,
          lastFoodActivityDate: s.lastFoodActivityDate,
          consecutiveActiveDaysAtLastActivity: s.consecutiveActiveDaysAtLastActivity,
          avgPercentOfCalorieTarget: s.adherence?.avgPercentOfTarget.calories ?? null,
        },
      };
    }),
  };
}

async function getClientSummary({ clientId, ...input }) {
  const range = resolveRange(input, 28);
  const client = await loadClient(clientId);
  const [setup, daysByUser, subs, profile, referrers] = await Promise.all([
    sazon.getSetup(client._id, client.tenantId), loadDays([client], range),
    subscriptionsByUser([client]),
    UserProfile.findOne({ userId: client._id, tenantId: client.tenantId })
      .select('goal').lean(),
    referrersFor([client]),
  ]);
  return {
    range,
    client: clientIdentity(client, referrers),
    goal: profile?.goal || null,
    setup: { complete: setup.configured, targets: setup.targets, mealCounts: setup.mealCounts, targetsSource: setup.targetsSource ?? null },
    subscription: subscriptionView(client, subs.get(String(client._id))),
    planner: await plannerUsage([client], range),
    stats: publicStats(dayStats(setup, daysByUser.get(String(client._id)))),
    notTracked: ['recipe swaps/clears (only what is still on each day)', 'historical targets'],
  };
}

async function getClientDays({ clientId, ...input }) {
  const range = resolveRange(input, 7);
  const client = await loadClient(clientId);
  const [setup, daysByUser, referrers] = await Promise.all([
    sazon.getSetup(client._id, client.tenantId), loadDays([client], range), referrersFor([client]),
  ]);
  const days = [...(daysByUser.get(String(client._id))?.values() || [])]
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    range,
    client: clientIdentity(client, referrers),
    setup: { complete: setup.configured, targets: setup.targets, mealCounts: setup.mealCounts, targetsSource: setup.targetsSource ?? null },
    days: days.map((d) => {
      const c = computeClientDay(setup, d);
      return {
        date: d.date,
        completed: c ? c.slots.every((s) => s.status !== 'empty') : null,
        targets: c?.targets || null,
        actual: c?.consumed || null,
        remaining: c?.remaining || null,
        percentOfTarget: c ? Object.fromEntries(engine.MACRO_KEYS.map((k) =>
          [k, c.targets[k] > 0 ? round1((c.consumed[k] / c.targets[k]) * 100) : null])) : null,
        slots: c ? c.slots.map((s) => ({
          slotId: s.id, type: s.type, label: s.label, status: s.status,
          recipe: s.status === 'recipe'
            ? { recipeId: s.selection.recipeId, name: s.selection.name, macros: s.selection.macros }
            : null,
          loggedMacros: s.status === 'logged' ? s.selection.macros : null,
        })) : null,
        recipeSnapshots: d.selections.map((s) => ({
          slotId: s.slotId, recipeId: s.recipeId ? String(s.recipeId) : null,
          name: s.name, macros: engine.roundMacros(s.macros),
        })),
        offMenuLogs: d.meals.map((m) => ({
          name: m.foodItem?.name || 'Logged food',
          slotId: m.sazonSlotId || null,
          mealType: m.type,
          quantity: m.quantity,
          unit: m.foodItem?.servingUnit || null,
          macros: engine.roundMacros(mealMacros(m)),
        })),
      };
    }),
    note: 'Only days with a recipe or logged food are listed. Targets shown are the client\'s current targets. Swaps/clears are not tracked — this is what is still on each day.',
  };
}

/**
 * Meal-adherence progress over time (this product has no weight/activity
 * tracking): the range split into consecutive 7-day buckets so Diana can
 * see direction, plus planner usage if stored.
 */
async function getClientProgress({ clientId, ...input }) {
  const range = resolveRange(input, 28);
  const client = await loadClient(clientId);
  const [setup, daysByUser, referrers] = await Promise.all([
    sazon.getSetup(client._id, client.tenantId), loadDays([client], range), referrersFor([client]),
  ]);
  const daysMap = daysByUser.get(String(client._id)) || new Map();
  const buckets = [];
  for (let start = parseDate(range.startDate); start <= parseDate(range.endDate); start = new Date(start.getTime() + 7 * DAY_MS)) {
    const from = dateStr(start);
    const to = dateStr(new Date(Math.min(start.getTime() + 6 * DAY_MS, parseDate(range.endDate).getTime())));
    const subset = new Map([...daysMap].filter(([d]) => d >= from && d <= to));
    const s = publicStats(dayStats(setup, subset));
    buckets.push({
      from, to,
      activeDays: s.activeDays, plannedDays: s.plannedDays, completedDays: s.completedDays,
      recipePicks: s.recipePicks, offMenuLogs: s.offMenuLogs,
      avgPercentOfTarget: s.adherence?.avgPercentOfTarget || null,
      daysWithin10PercentOfCalorieTarget: s.adherence?.daysWithin10PercentOfCalorieTarget ?? null,
    });
  }
  return {
    range,
    client: clientIdentity(client, referrers),
    setup: { complete: setup.configured, targets: setup.targets, mealCounts: setup.mealCounts, targetsSource: setup.targetsSource ?? null },
    overall: publicStats(dayStats(setup, daysMap)),
    weeklyBuckets: buckets,
    planner: await plannerUsage([client], range),
    note: 'Meal adherence only, against current targets. Insights read meals and setup only; optional macro-calculator body stats may be stored on a profile but are never read here.',
  };
}

async function getMenuAnalytics(input = {}) {
  const range = resolveRange(input, 28);
  const clients = await loadClients();
  const [daysByUser, recipes] = await Promise.all([
    loadDays(clients, range), CoachRecipe.find({}).lean(),
  ]);
  const recipeById = new Map(recipes.map((r) => [String(r._id), r]));
  const picks = new Map(); // recipeId -> aggregate
  const offMenuBySlot = {};
  let totalPicks = 0;
  for (const [userId, days] of daysByUser) {
    for (const d of days.values()) {
      for (const s of d.selections) {
        totalPicks += 1;
        const id = s.recipeId ? String(s.recipeId) : `snapshot:${s.name}`;
        const raw = recipeById.get(id);
        const slotType = String(s.slotId).split('-')[0];
        if (!picks.has(id)) {
          picks.set(id, {
            recipeId: s.recipeId ? id : null,
            name: raw?.name || s.name,
            category: raw?.category || slotType,
            tab: tabForCategory(raw?.category || slotType),
            currentlyOnMenu: raw ? raw.status === 'published' : false,
            recipeStillExists: Boolean(raw),
            picks: 0, clients: new Map(),
          });
        }
        const p = picks.get(id);
        p.picks += 1;
        p.clients.set(userId, (p.clients.get(userId) || 0) + 1);
      }
      for (const m of d.meals) {
        const slot = m.sazonSlotId ? String(m.sazonSlotId).split('-')[0] : 'unassigned';
        offMenuBySlot[slot] = (offMenuBySlot[slot] || 0) + 1;
      }
    }
  }
  const view = (p) => {
    const { clients: byClient, ...rest } = p;
    return {
      ...rest,
      uniqueClients: byClient.size,
      repeatClients: [...byClient.values()].filter((n) => n > 1).length,
      maxPicksByOneClient: byClient.size ? Math.max(...byClient.values()) : 0,
    };
  };
  const ranked = [...picks.values()].map(view)
    .sort((a, b) => b.picks - a.picks || a.name.localeCompare(b.name));
  const publishedZero = recipes
    .filter((r) => r.status === 'published' && !picks.has(String(r._id)))
    .map((r) => ({
      recipeId: String(r._id), name: r.name, category: r.category,
      tab: tabForCategory(r.category), currentlyOnMenu: true, recipeStillExists: true,
      picks: 0, uniqueClients: 0, repeatClients: 0, maxPicksByOneClient: 0,
    }));
  const group = (key) => Object.fromEntries(
    [...new Set(ranked.map((p) => p[key]))].map((k) =>
      [k, ranked.filter((p) => p[key] === k).reduce((n, p) => n + p.picks, 0)]));
  return {
    range,
    basis: 'Recipe snapshots still on client day plans in the range (demo accounts excluded). A pick a client later swapped or cleared is gone — there is no event log.',
    totalPicks,
    clientsWhoPicked: new Set([...daysByUser].filter(([, days]) =>
      [...days.values()].some((d) => d.selections.length)).map(([id]) => id)).size,
    picksByTab: group('tab'),
    picksByCategory: group('category'),
    mostPicked: ranked.slice(0, 10),
    leastPickedOnMenu: [...ranked.filter((p) => p.currentlyOnMenu)].reverse().concat(publishedZero)
      .sort((a, b) => a.picks - b.picks || a.name.localeCompare(b.name)).slice(0, 10),
    allPicked: ranked,
    offMenuLogsBySlot: offMenuBySlot,
    unavailable: {
      menuViewsAndClicks: 'Not tracked — the app stores no view/click events.',
      swapsAndClears: 'Not tracked — only the selection still on a day is stored.',
      poorFitAtPickTime: 'Not recorded — day snapshots keep macros, not the scaling fit label. Use preview_recipe_scaling to check fit for sample targets.',
    },
  };
}

/**
 * Deterministic, transparent flags with the evidence attached. No hidden
 * score, no health judgement — just "these records say this".
 */
async function clientsNeedingAttention(input = {}) {
  const range = resolveRange(input, 28);
  const {
    inactiveDays = 7, minIncompleteDays = 3,
    variancePercent = 20, minVarianceDays = 2, limit = 50,
  } = input;
  const clients = (await loadClients()).filter((c) => c.isActive !== false);
  const [setups, daysByUser, referrers] = await Promise.all([setupsFor(clients), loadDays(clients, range), referrersFor(clients)]);
  const inactiveSince = dateStr(new Date(parseDate(range.endDate).getTime() - (inactiveDays - 1) * DAY_MS));
  const flagged = [];
  for (const c of clients) {
    const setup = setups.get(String(c._id));
    const s = dayStats(setup, daysByUser.get(String(c._id)));
    const flags = [];
    if (!setup.configured) {
      flags.push({ flag: 'no_setup', evidence: 'No daily targets/meal counts entered yet.' });
    }
    if (!s.lastFoodActivityDate || s.lastFoodActivityDate < inactiveSince) {
      flags.push({
        flag: 'inactive',
        evidence: s.lastFoodActivityDate
          ? `Last recipe/logged food in range was ${s.lastFoodActivityDate} (nothing in the last ${inactiveDays} days of the range).`
          : `No recipe or logged food at all in ${range.startDate}..${range.endDate}.`,
        lastFoodActivityDate: s.lastFoodActivityDate,
      });
    }
    if (setup.configured && s.incompleteActiveDays >= minIncompleteDays) {
      flags.push({
        flag: 'incomplete_days',
        evidence: `${s.incompleteActiveDays} of ${s.activeDays} active days ended with an empty slot.`,
        dates: s._computed.filter((x) => x.c && x.c.slots.some((sl) => sl.status === 'empty')).map((x) => x.d.date),
      });
    }
    if (setup.configured) {
      const varianceDays = s._computed
        .filter((x) => x.c && x.c.slots.every((sl) => sl.status !== 'empty') && x.c.targets.calories > 0)
        .map((x) => ({
          date: x.d.date,
          percentOfCalorieTarget: round1((x.c.consumed.calories / x.c.targets.calories) * 100),
        }))
        .filter((x) => Math.abs(x.percentOfCalorieTarget - 100) > variancePercent);
      if (varianceDays.length >= minVarianceDays) {
        flags.push({
          flag: 'repeated_calorie_variance',
          evidence: `${varianceDays.length} completed days landed more than ${variancePercent}% from the current calorie target.`,
          days: varianceDays,
        });
      }
    }
    if (flags.length) flagged.push({ client: clientIdentity(c, referrers), flags });
  }
  return {
    range,
    criteria: { inactiveDays, minIncompleteDays, variancePercent, minVarianceDays },
    note: 'Plain record checks with the thresholds above — no score and no health conclusion. Variance uses completed days only, against current targets.',
    totalFlagged: flagged.length,
    clients: flagged.slice(0, limit),
  };
}

module.exports = {
  MAX_RANGE_DAYS, resolveRange,
  getUserOverview, listClients, getClientSummary, getClientDays,
  getClientProgress, getMenuAnalytics, clientsNeedingAttention,
};
