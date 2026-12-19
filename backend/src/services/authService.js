const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { GridFSBucket } = require('mongodb');
const Sentry = require('../config/sentry');
const User = require('../models/User');
const Subscription = require('../models/Subscription');
const UserProfile = require('../models/UserProfile');
const UserSettings = require('../models/UserSettings');
const Meal = require('../models/Meal');
const Recipe = require('../models/Recipe');
const MyRecipe = require('../models/MyRecipe');
const Streak = require('../models/Streak');
const SazonDayPlan = require('../models/SazonDayPlan');
const SazonPlanner = require('../models/SazonPlanner');
const { roleForEmail } = require('./sazon/config');
const crypto = require('crypto');
const { generateUniqueUsername } = require('../utils/usernameGenerator');
const { ensureUserHasUsername } = require('./usernameService');
const {
  resolveReferrer, generateReferralCodeExcept, ensureUserHasReferralCode,
} = require('./referralService');
const {
  normalizeInstagramHandle, requirePhoneNumber, normalizeSocialText, socialLinksView,
} = require('../utils/contactFields');
const {
  initialMarketingConsent, applyMarketingConsent, marketingConsentView,
} = require('../utils/marketingConsent');
const { validateCouponForRegistration, redeemCoupon } = require('./couponService');

function httpError(statusCode, message, errorCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (errorCode) err.errorCode = errorCode;
  return err;
}
const emailTaken = () => httpError(409,
  'An account with this email already exists. Log in to finish setting up payment.',
  'email_already_registered');

// Generate access token
// A coach must own the starting menu, so the first coach to register or
// log in is what seeds a fresh database. Never blocks auth on failure.
async function seedMenuForCoach(user) {
  if (user.role !== 'coach') return;
  try {
    await require('../../scripts/seedMenu').ensureStartingMenu();
  } catch (err) {
    console.error('⚠️  Starting menu seed failed:', err.message);
  }
}

const generateAccessToken = (userId) => {
  return jwt.sign({ id: userId }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRE || '7d',
  });
};

// Generate refresh token
const generateRefreshToken = (userId) => {
  return jwt.sign({ id: userId }, process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_REFRESH_EXPIRE || '30d',
  });
};

// Register new user (step 1 of 2 when the paywall is on: account, then
// plan + Stripe Checkout in the registration flow). Entitlement is enforced
// on data routes, so an account that abandons Checkout has no client access
// until it finishes payment or redeems a coupon; logging back in resumes
// at the finish-payment screen, never a duplicate account.
// Coach role (COACH_EMAILS) bypasses entitlement entirely.
// Phone is REQUIRED; referral/Instagram are optional. All validated
// BEFORE anything is created, so a missing/bad phone, bad referral code
// or bad handle never leaves a half-made account:
//   referralCode    the code they were given (case/spaces/hyphens forgiven);
//                   unknown -> 400, known -> referredBy attribution only
//   instagramHandle "@name", "name" or an instagram.com URL -> bare handle
//   phoneNumber     US or +international -> E.164
// The new user always gets their OWN fresh referralCode in the response.
const registerUser = async (userData, requestMeta) => {
  const { email, password, firstName, lastName } = userData;
  const { code: enteredCode, referrer } = await resolveReferrer(userData.referralCode);
  const instagram = normalizeInstagramHandle(userData.instagramHandle);
  const phoneNumber = requirePhoneNumber(userData.phoneNumber);
  // Optional marketing consent, unchecked by default; never gates signup.
  const marketingConsent = initialMarketingConsent({
    texts: userData.marketingTextsConsent,
    phoneNumber, requestMeta,
  });
  // Optional OUR coupon (separate from referral): checked against the DB
  // BEFORE the account exists — invalid/expired/inactive/exhausted is a
  // clear 400 and no account. Redeemed (race-safely) right after creation.
  const coupon = await validateCouponForRegistration(userData.couponCode);
  if (await User.findOne({ email })) throw emailTaken();

  // Unique indexes are the real guarantee; a generated-code (or username)
  // collision just mints another. The own code is also never the entered
  // one, so self-referral cannot be constructed even by collision.
  let user = null;
  let username = await generateUniqueUsername(User);
  for (let attempt = 0; attempt < 10 && !user; attempt += 1) {
    try {
      user = await User.create({
        tenantId: crypto.randomUUID(), email, password, firstName, lastName,
        username,
        role: roleForEmail(email),
        referralCode: generateReferralCodeExcept(enteredCode),
        referredBy: referrer?._id || null,
        socialLinks: { instagram },
        phoneNumber,
        marketingConsent,
      });
    } catch (err) {
      if (err?.code === 11000 && err.keyPattern?.email) throw emailTaken();
      if (err?.code !== 11000 || !(err.keyPattern?.referralCode || err.keyPattern?.username)) throw err;
      if (err.keyPattern?.username) username = await generateUniqueUsername(User);
      if (attempt === 9) throw err;
    }
  }
  if (coupon) {
    try { await redeemCoupon(user, coupon.code, { source: 'registration' }); }
    catch (err) { await User.findByIdAndDelete(user._id); throw err; } // lost a race: no half account
  }
  // Everfit bundle: a signal may have arrived for this email before the
  // account existed (they pay Diana in Everfit first). Link it now so
  // entitlement routes them past payment like a coupon/coach account.
  await require('./bundleService').linkPendingForUser(user);
  const accessToken = generateAccessToken(user._id);
  const refreshToken = generateRefreshToken(user._id);
  user.refreshTokens.push({ token: refreshToken });
  await user.save();
  await seedMenuForCoach(user);
  return { user, accessToken, refreshToken };
};

/**
 * Look up a user by email, tolerating the Gmail dot-stripping dance that
 * express-validator.normalizeEmail() used to do.
 *
 * Background: the web /register route ran normalizeEmail() so it stored
 * "hellosmithjake@gmail.com" for "hello.smith.jake@gmail.com".
 * The iOS /register-iap route never ran validation, so its users were
 * stored with dots intact.
 *
 * To unblock both populations, we try the incoming email as-is, then
 * flip between the dotted and un-dotted forms if the domain is Gmail.
 * Matches are case-insensitive because the schema stores lowercase.
 */
const findUserByEmailFlexible = async (email) => {
  if (!email) return null;
  const normalized = String(email).trim().toLowerCase();

  // Exact match first
  let user = await User.findOne({ email: normalized }).select('+password');
  if (user) return user;

  // Only Gmail/Googlemail have the dot-equivalence rule
  const [local, domain] = normalized.split('@');
  if (!domain) return null;
  if (domain !== 'gmail.com' && domain !== 'googlemail.com') return null;

  const stripped = local.replace(/\./g, '');
  const alt = stripped === local
    ? // Input had no dots — try dotted candidates (we only know about
      // collapsed forms in our DB, so no dotted variants to try)
      null
    : `${stripped}@${domain}`;

  if (alt && alt !== normalized) {
    user = await User.findOne({ email: alt }).select('+password');
    if (user) return user;
  }

  return null;
};

// Login user
const loginUser = async (email, password) => {
  // Find user (tolerating Gmail dot-stripping mismatch between old/new accounts)
  const user = await findUserByEmailFlexible(email);

  if (!user) {
    throw httpError(401, 'Invalid credentials');
  }

  // Check if account is active
  if (!user.isActive) {
    throw httpError(403, 'Account is deactivated');
  }

  // Validate password
  const isPasswordValid = await user.comparePassword(password);
  if (!isPasswordValid) {
    throw httpError(401, 'Invalid credentials');
  }

  // Legacy/demo accounts predate usernames and referral codes; backfill
  // both only now that the password has checked out.
  await ensureUserHasUsername(user);
  await ensureUserHasReferralCode(user);

  if (user.role !== 'coach' && roleForEmail(user.email) === 'coach') user.role = 'coach';

  // Update last login
  await user.updateLastLogin();

  // Generate tokens
  const accessToken = generateAccessToken(user._id);
  const refreshToken = generateRefreshToken(user._id);

  // Save refresh token
  user.refreshTokens.push({ token: refreshToken });
  await user.save();

  await seedMenuForCoach(user);

  // Remove password from response
  user.password = undefined;

  return {
    user,
    accessToken,
    refreshToken,
  };
};

// Refresh access token
const refreshAccessToken = async (refreshToken) => {
  try {
    const decoded = jwt.verify(
      refreshToken,
      process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET
    );

    const user = await User.findById(decoded.id);
    if (!user || !user.isActive) {
      throw httpError(401, 'Invalid refresh token');
    }

    // Check if refresh token exists in user's tokens
    const tokenExists = user.refreshTokens.some((t) => t.token === refreshToken);
    if (!tokenExists) {
      throw httpError(401, 'Invalid refresh token');
    }
    await ensureUserHasUsername(user);
    await ensureUserHasReferralCode(user);

    // Generate new access token
    const accessToken = generateAccessToken(user._id);

    return { accessToken, user };
  } catch (error) {
    throw httpError(401, 'Invalid refresh token');
  }
};

// Change user password
const changePassword = async (userId, currentPassword, newPassword) => {
  const user = await User.findById(userId).select('+password');

  if (!user) {
    throw httpError(404, 'User not found');
  }

  const isPasswordValid = await user.comparePassword(currentPassword);
  if (!isPasswordValid) {
    throw httpError(401, 'Current password is incorrect');
  }

  user.password = newPassword;
  // Invalidate all existing refresh tokens on password change
  user.refreshTokens = [];
  await user.save();
};

// Logout user (remove refresh token)
const logoutUser = async (userId, refreshToken) => {
  const user = await User.findById(userId);
  if (user) {
    user.refreshTokens = user.refreshTokens.filter((t) => t.token !== refreshToken);
    await user.save();
  }
};

// Delete user account and all associated data
const deleteAccount = async (userId) => {
  const user = await User.findById(userId);
  if (!user) throw httpError(404, 'User not found');

  // Stripe subscription records are deleted below; Settings tells users to
  // cancel in the Billing Portal first.

  // ── 2. GridFS cleanup ──────────────────────────────────────────────────────
  try {
    const db = mongoose.connection.db;
    const bucket = new GridFSBucket(db);

    // Delete profile photo
    if (user.profilePhotoFileId) {
      try { await bucket.delete(new mongoose.Types.ObjectId(user.profilePhotoFileId)); } catch (_) { /* non-fatal */ }
    }

    // Delete all GridFS files uploaded by this user
    const userFiles = await db.collection('fs.files')
      .find({ 'metadata.userId': userId.toString() })
      .toArray();
    for (const file of userFiles) {
      try { await bucket.delete(file._id); } catch (_) { /* non-fatal */ }
    }

    // Also check for ObjectId-based userId in metadata
    const userFilesById = await db.collection('fs.files')
      .find({ 'metadata.userId': new mongoose.Types.ObjectId(userId) })
      .toArray();
    for (const file of userFilesById) {
      try { await bucket.delete(file._id); } catch (_) { /* non-fatal */ }
    }
  } catch (_) { /* GridFS errors should not block deletion */ }

  // ── 3. Delete all user data from collections ───────────────────────────────
  await Promise.all([
    UserProfile.deleteMany({ userId }),
    UserSettings.deleteMany({ userId }),
    Subscription.deleteMany({ userId }),
    Meal.deleteMany({ userId }),
    Recipe.deleteMany({ userId }),
    MyRecipe.deleteMany({ userId }),
    Streak.deleteMany({ userId }),
    SazonDayPlan.deleteMany({ userId }),
    SazonPlanner.deleteMany({ userId }),
  ]);

  // ── 4. Delete the user document ────────────────────────────────────────────
  await User.findByIdAndDelete(userId);

  return { deleted: true };
};

/**
 * PUT /auth/contact — the client's own Instagram handle / phone. Either
 * key may be sent alone; Instagram ''/null clears, phone is required and
 * cannot be blanked, an absent key is left alone (so a legacy account
 * without a phone is never locked out — Settings prompts them to add one).
 * Both are validated before either is saved.
 */
const updateContact = async (userId, body = {}, requestMeta) => {
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
  const instagram = has('instagramHandle') ? normalizeInstagramHandle(body.instagramHandle) : undefined;
  const phoneNumber = has('phoneNumber') ? requirePhoneNumber(body.phoneNumber) : undefined;
  const user = await User.findById(userId);
  if (!user) throw httpError(404, 'User not found');
  const phoneChanged = phoneNumber !== undefined && phoneNumber !== (user.phoneNumber ?? null);
  if (instagram !== undefined) user.socialLinks.instagram = instagram;
  if (phoneNumber !== undefined) user.phoneNumber = phoneNumber;
  applyMarketingConsent(user, {
    texts: has('marketingTextsConsent') ? body.marketingTextsConsent : undefined,
    emailOptedOut: has('marketingEmailOptedOut') ? body.marketingEmailOptedOut : undefined,
    effectivePhone: user.phoneNumber ?? null, phoneChanged, requestMeta,
  });
  await user.save();
  return {
    socialLinks: socialLinksView(user), phoneNumber: user.phoneNumber ?? null,
    marketingConsent: marketingConsentView(user),
  };
};

/**
 * PUT /auth/social-links — the Settings screen's three fields. Instagram
 * goes through the same canonicalization as everywhere else; TikTok and
 * Facebook stay free-form. Absent keys are preserved, ''/null clears.
 */
const updateSocialLinks = async (userId, body = {}) => {
  const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
  const next = {};
  if (has('instagram')) next.instagram = normalizeInstagramHandle(body.instagram);
  if (has('tiktok')) next.tiktok = normalizeSocialText(body.tiktok, 'TikTok');
  if (has('facebook')) next.facebook = normalizeSocialText(body.facebook, 'Facebook');
  const user = await User.findById(userId);
  if (!user) throw httpError(404, 'User not found');
  Object.assign(user.socialLinks, next);
  await user.save();
  return { socialLinks: socialLinksView(user) };
};

module.exports = {
  registerUser,
  loginUser,
  refreshAccessToken,
  logoutUser,
  changePassword,
  deleteAccount,
  updateContact,
  updateSocialLinks,
};
