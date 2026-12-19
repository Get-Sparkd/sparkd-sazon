const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
  {
    tenantId: {
      type: String,
      required: true,
      index: true,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email'],
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [6, 'Password must be at least 6 characters'],
      select: false,
    },
    firstName: {
      type: String,
      trim: true,
    },
    lastName: {
      type: String,
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    lastLogin: {
      type: Date,
    },
    // UTC date string "YYYY-MM-DD" of the user's most recent authenticated
    // request. Used as a compare-and-swap key so we fire exactly one
    // `user_daily_active` analytics event per user per UTC day.
    lastDailyActiveDate: {
      type: String,
      default: null,
    },
    refreshTokens: [
      {
        token: String,
        createdAt: { type: Date, default: Date.now },
      },
    ],

    // Password reset — store a SHA-256 hash of the token so a DB leak doesn't
    // expose live reset links. Cleared on successful reset or when expired.
    passwordResetTokenHash: { type: String, default: null, select: false },
    passwordResetExpires:   { type: Date,   default: null, select: false },
    // Referral attribution only (services/referralService.js): this user's
    // own stable server-generated code, and who referred them at signup.
    // No rewards/coupons hang off either field. Sparse + no default, so
    // legacy docs without the field coexist until the backfill claims one
    // (a stored null would be indexed and collide).
    referralCode: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      trim: true,
    },
    // Coach-insights only: stripped from every client auth response below.
    referredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    // Contact detail: phone is required at registration (E.164, cannot be
    // blanked; null only on legacy docs predating the rule), Instagram is
    // optional (bare lowercase handle, no "@"). Both canonicalized in
    // utils/contactFields.js on every write. No schema `required` on phone
    // so legacy/demo docs without one still load and save.
    socialLinks: {
      instagram: { type: String, default: null },
      tiktok: { type: String, default: null },
      facebook: { type: String, default: null },
    },
    phoneNumber: { type: String, default: null },
    // Marketing consent (utils/marketingConsent.js). Separate, optional,
    // unchecked by default — never a condition of registration/purchase.
    // Texts consent is tied to the exact number consented for; a phone
    // change resets it. Capture only: no SMS provider/sending yet.
    marketingConsent: {
      texts: {
        optedIn: { type: Boolean, default: false },
        phoneNumber: { type: String, default: null },
        consentText: { type: String, default: null },
        consentVersion: { type: String, default: null },
        source: { type: String, default: null },
        optedInAt: { type: Date, default: null },
        optedOutAt: { type: Date, default: null },
        ip: { type: String, default: null },
        userAgent: { type: String, default: null },
      },
      // Marketing email is Privacy-Policy disclosed (CAN-SPAM unsubscribe
      // at send time); this is the Settings opt-out. Default: not opted out.
      emailOptedOut: { type: Boolean, default: false },
    },
    // Spark'd Sazon: Diana (coach) publishes recipes; everyone else is a client.
    role: {
      type: String,
      enum: ['client', 'coach'],
      default: 'client',
    },
    // Seeded dev/demo account (scripts/seedSazonDev.js). Coach insight
    // tools (src/mcp) always exclude these so demo data never reads as a
    // real client. Registration never sets it.
    isDemoAccount: {
      type: Boolean,
      default: false,
    },
    // Public handle — adjective-surname style, e.g. "clever-poincare"
    // Auto-generated on registration; globally unique across all tenants.
    username: {
      type: String,
      unique: true,
      sparse: true,       // allows existing docs without the field to coexist
      lowercase: true,
      trim: true,
      match: [/^[a-z0-9_-]+$/, 'Username may only contain lowercase letters, numbers, underscores and hyphens'],
    },

    // Profile photo — stored in GridFS, served via /api/v1/auth/avatar/:userId
    profilePhotoFileId:      { type: mongoose.Schema.Types.ObjectId, default: null },
    profilePhotoContentType: { type: String, default: null },
    profilePhotoUrl:         { type: String, default: null },



    stripeCustomerId: { type: String, index: true, sparse: true },
    // 7-day Stripe trial is once per user; stamped by webhooks when a
    // subscription first shows a trial. Coupon free time is NOT denormalized
    // here — CouponRedemption is its only record.
    trialUsed: { type: Boolean, default: false },
    trialUsedAt: { type: Date, default: null },
    // Everfit bundle membership (services/bundleService): Diana's Everfit
    // clients get Sazon free while their Everfit subscription is active.
    // Written ONLY by the bundle service (Stripe webhook / Zapier signal /
    // coach manual override); entitlement reads it via services/entitlement.
    bundle: {
      status: {
        type: String,
        enum: ['none', 'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused'],
        default: 'none',
      },
      stripeCustomerId: { type: String, default: null },
      stripeSubscriptionId: { type: String, default: null },
      // The email Everfit bills (matching key; may differ from the login
      // email until a coach links the records).
      email: { type: String, default: null },
      currentPeriodEnd: { type: Date, default: null },
      cancelAtPeriodEnd: { type: Boolean, default: false },
      source: { type: String, enum: ['stripe_webhook', 'zapier', 'manual', null], default: null },
      lastEventAt: { type: Date, default: null },
      lastEventId: { type: String, default: null },
      lastSyncedAt: { type: Date, default: null },
    },
    // DEPRECATED embedded summary: nothing reads or writes it any more
    // (Subscription + CouponRedemption are the truth; it went stale and its
    // enum broke admin deactivation). Kept only so legacy docs still load.
    subscription: {
      status: {
        type: String,
        enum: ['none', 'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused'],
        default: 'none',
      },
      currentPeriodEnd: { type: Date },
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: function (doc, ret) {
        delete ret.password;
        delete ret.refreshTokens;
        delete ret.passwordResetTokenHash;
        delete ret.passwordResetExpires;
        // Attribution is coach-facing (MCP insights read it lean); a client
        // response never names another client.
        delete ret.referredBy;
        // Removed from the product; a legacy DB value must never resurface.
        delete ret.dietaryPreference;
        delete ret.__v;
        // Stable client contract, legacy docs included: always the full
        // socialLinks object and an explicit phoneNumber (null when unset).
        ret.socialLinks = {
          instagram: ret.socialLinks?.instagram ?? null,
          tiktok: ret.socialLinks?.tiktok ?? null,
          facebook: ret.socialLinks?.facebook ?? null,
        };
        ret.phoneNumber = ret.phoneNumber ?? null;
        return ret;
      },
    },
  }
);

// Create compound index for multi-tenancy
userSchema.index({ tenantId: 1, email: 1 }, { unique: true });

// Hash password before saving
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) {
    return next();
  }
  
  try {
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (error) {
    next(error);
  }
});

// Compare password method
userSchema.methods.comparePassword = async function (candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

// Update last login
userSchema.methods.updateLastLogin = async function () {
  this.lastLogin = new Date();
  await this.save();
};

module.exports = mongoose.model('User', userSchema);
