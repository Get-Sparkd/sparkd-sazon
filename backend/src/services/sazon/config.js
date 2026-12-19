/**
 * Spark'd Sazon — the ONE source for meal weights, the paywall flag and the
 * coach allowlist. Served to the frontend via GET /sazon/config; nothing
 * else in the codebase may hard-code these numbers.
 */

// Relative share of the day per slot, before normalising over the slots a
// client actually configured.
const MEAL_WEIGHTS = Object.freeze({ breakfast: 25, lunch: 30, dinner: 30, snack: 7.5 });

const SLOT_TYPES = Object.freeze(['breakfast', 'lunch', 'dinner', 'snack']);

// Grocery Planner horizons (Jake, 2026-12-10): exactly 1, 3 or 7 days.
const PLANNER_DAYS = Object.freeze([1, 3, 7]);
const DEFAULT_PLANNER_DAYS = 7;

/**
 * A stored horizon as one of PLANNER_DAYS: unsupported values clamp DOWN
 * to the largest allowed horizon not above them (a legacy 30-day plan
 * becomes 7, never a longer shop than was saved); missing/corrupt values
 * take the default. planner.js re-derives the portion counts to match.
 */
function normalizePlannerDays(days) {
  const n = Number(days);
  if (PLANNER_DAYS.includes(n)) return n;
  if (!Number.isFinite(n) || n < 1) return DEFAULT_PLANNER_DAYS;
  return [...PLANNER_DAYS].reverse().find((d) => d <= n) ?? PLANNER_DAYS[0];
}
// New/missing setups only (Jake, 2026-12-11): 1 breakfast, 1 lunch,
// 1 dinner, 1 snack. Saved counts are never overwritten by this.
const DEFAULT_MEAL_COUNTS = Object.freeze({ breakfast: 1, lunch: 1, dinner: 1, snack: 1 });

// Scaled ingredient bounds, as a multiple of Diana's base amount.
const SCALE_MIN = 0.25;
const SCALE_MAX = 3;

// Jake's pricing: two monthly tiers via Stripe (mobile web) — $21
// App only, $99 full program with Diana — and a 7-day
// card-required trial for new subscribers (once per user) and coach coupons
// in our own DB (services/entitlement.js). Gate off unless
// PAYWALL_ENABLED=true; coach bypasses.
const isPaywallEnabled = () => String(process.env.PAYWALL_ENABLED || '').toLowerCase() === 'true';

// COACH_EMAILS: comma-separated allowlist. Applied at registration and on
// login (promotion only — a stored coach is never demoted by env changes).
// scripts/promoteCoach.js is the manual alternative.
const coachEmails = () =>
  String(process.env.COACH_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

const roleForEmail = (email) =>
  coachEmails().includes(String(email || '').trim().toLowerCase()) ? 'coach' : 'client';

// MENU_COACH_EMAIL: the single coach whose personal recipes are the global
// menu (see menuOwner.js). COACH_EMAILS grants coach access; this grants
// menu ownership, and only to this exact account.
const menuCoachEmail = () => String(process.env.MENU_COACH_EMAIL || '').trim().toLowerCase() || null;

module.exports = {
  MEAL_WEIGHTS,
  SLOT_TYPES,
  PLANNER_DAYS,
  DEFAULT_PLANNER_DAYS,
  normalizePlannerDays,
  DEFAULT_MEAL_COUNTS,
  SCALE_MIN,
  SCALE_MAX,
  isPaywallEnabled,
  coachEmails,
  roleForEmail,
  menuCoachEmail,
};
