const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { ensureUserHasUsername } = require('../services/usernameService');
const { ensureUserHasReferralCode } = require('../services/referralService');
const mixpanel = require('../config/mixpanel');
const { roleForEmail } = require('../services/sazon/config');

// Fire `user_daily_active` at most once per user per UTC day. The
// findOneAndUpdate is an atomic compare-and-swap: only the first request of
// the day flips the field, so the event fires exactly once regardless of how
// many dynos or concurrent requests there are.
async function trackDailyActiveOnce(user) {
  try {
    const today = new Date().toISOString().slice(0, 10);
    if (user.lastDailyActiveDate === today) return;

    const updated = await User.findOneAndUpdate(
      { _id: user._id, lastDailyActiveDate: { $ne: today } },
      { $set: { lastDailyActiveDate: today } },
      { new: false, projection: { _id: 1 } }
    );
    if (updated) mixpanel.trackDailyActive(user);
  } catch (_) { /* analytics must never block a request */ }
}

// Protect routes - verify JWT token
const protect = async (req, res, next) => {
  try {
    let token;

    // Check for token in Authorization header
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    // Fallback for browser-managed media requests (<img>, <video>, etc.)
    // that cannot set Authorization headers.
    if (!token && typeof req.query.token === 'string' && req.query.token.trim()) {
      token = req.query.token.trim();
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Not authorized to access this route',
      });
    }

    try {
      // Verify token
      const decoded = jwt.verify(token, process.env.JWT_SECRET);

      // Get user from token and add to request
      req.user = await User.findById(decoded.id).select('-password -refreshTokens');
      
      if (!req.user) {
        return res.status(401).json({
          success: false,
          message: 'User not found',
        });
      }

      if (!req.user.isActive) {
        return res.status(401).json({
          success: false,
          message: 'User account is deactivated',
        });
      }

      // COACH_EMAILS, applied on any authenticated request as well as
      // register/login (promotion only, case-insensitive): adding the
      // coach's email to the env recognises her existing session too,
      // with no email in code and no forced re-login.
      if (req.user.role !== 'coach' && roleForEmail(req.user.email) === 'coach') {
        req.user.role = 'coach';
        await User.updateOne({ _id: req.user._id }, { $set: { role: 'coach' } });
      }

      // Backfill legacy users that predate handle / referral-code generation.
      await ensureUserHasUsername(req.user);
      await ensureUserHasReferralCode(req.user);

      // Add tenantId to request for multi-tenancy
      req.tenantId = req.user.tenantId;

      // Fire-and-forget: don't await, so analytics can't slow the request.
      trackDailyActiveOnce(req.user);

      next();
    } catch (error) {
      return res.status(401).json({
        success: false,
        message: 'Invalid token',
      });
    }
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Server error in authentication',
    });
  }
};

// Tenant isolation middleware
const tenantIsolation = (req, res, next) => {
  if (!req.tenantId) {
    return res.status(403).json({
      success: false,
      message: 'Tenant ID is required',
    });
  }
  next();
};

// Coach-only routes (Diana's recipe panel). Enforced server-side on every
// /sazon/coach/* route — the frontend hiding a tab is not authorization.
// (The old internal-API-key bypass in protect was removed with the partner API;
// admin/subscriptions keeps its own key check.)
const requireCoach = (req, res, next) => {
  if (req.user?.role !== 'coach') {
    return res.status(403).json({ success: false, message: 'Coach access required' });
  }
  next();
};

module.exports = { protect, tenantIsolation, requireCoach };
