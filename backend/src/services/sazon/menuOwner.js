'use strict';
/**
 * The ONE menu-owning coach (Jake, 2026-12-17).
 *
 * COACH_EMAILS / role==='coach' is an access level — Jake can administer
 * the app with it — but it must never decide whose personal food lands on
 * everyone's menu. That is MENU_COACH_EMAIL alone, matched exactly and
 * case-insensitively against the stored (lowercased) account email. No
 * email lives in code.
 *
 * Fail closed: with MENU_COACH_EMAIL unset, nobody auto-publishes personal
 * recipes and no coachPersonal record is client-visible; with it set but
 * matching no account, only the provably seeded book menu (its stable
 * externalIds) is client-visible. A server diagnostic names the problem
 * once per configuration state. Private use is never blocked.
 *
 * Intentional menu work is different from personal food: coach-panel and
 * MCP recipes (coachPersonal !== true) were created to be the menu, so
 * legacy ones stay visible whoever was administering at the time, and new
 * ones are recorded under the menu owner. The seeded book recipes stay
 * visible by externalId even if an old seed resolved a different coach.
 */
const mongoose = require('mongoose');
const User = require('../../models/User');
const { menuCoachEmail } = require('./config');

const SEEDED_EXTERNAL_IDS = require('../../data/menu/recipes.json').map((r) => r.sourceId);

let lastDiagnostic = null;
function diagnose(state, message) {
  if (lastDiagnostic === state) return;
  lastDiagnostic = state;
  if (message) console.error(`⚠️  Sazon menu owner: ${message}`);
}

/** { configured, owner } — owner is the exact MENU_COACH_EMAIL account. */
async function resolveMenuOwner() {
  const email = menuCoachEmail();
  if (!email) {
    diagnose('unset', 'MENU_COACH_EMAIL is not set; personal recipes will not auto-publish.');
    return { configured: false, owner: null };
  }
  const owner = await User.findOne({ email }).select('_id role').lean();
  if (!owner) {
    diagnose(`missing:${email}`, 'MENU_COACH_EMAIL matches no account; only the seeded menu is client-visible.');
    return { configured: true, owner: null };
  }
  diagnose(`ok:${owner._id}`, null);
  return { configured: true, owner };
}

async function isMenuOwner(userId) {
  if (!mongoose.isValidObjectId(userId)) return false;
  const { owner } = await resolveMenuOwner();
  return Boolean(owner && String(owner._id) === String(userId));
}

/** Owner id for intentional panel/MCP menu records, else the acting coach. */
async function menuOwnerIdOr(fallbackId) {
  const { owner } = await resolveMenuOwner();
  return owner?._id || fallbackId;
}

/**
 * Mongo condition for recipes a client may see, to combine (via $and) with
 * status/category conditions. Personal records: the menu owner's alone.
 */
async function clientVisibleRecipes() {
  const { configured, owner } = await resolveMenuOwner();
  if (!configured) return { coachPersonal: { $ne: true } };
  if (!owner) return { externalId: { $in: SEEDED_EXTERNAL_IDS } };
  return { $or: [
    { coachId: owner._id },
    { externalId: { $in: SEEDED_EXTERNAL_IDS } },
    { coachPersonal: { $ne: true } },
  ] };
}

module.exports = { resolveMenuOwner, isMenuOwner, menuOwnerIdOr, clientVisibleRecipes, SEEDED_EXTERNAL_IDS };
