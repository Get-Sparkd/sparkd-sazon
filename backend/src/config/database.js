const mongoose = require('mongoose');

// Models whose indexes we want auto-reconciled on startup. Mongoose only
// CREATES missing indexes by default — it never drops or rewrites existing
// ones when the schema changes. syncIndexes() drops any live index that no
// longer matches the schema and rebuilds it. Add a model here when its
// index definition has been altered after the collection was already in use
// in production.
const MODELS_TO_SYNC_INDEXES = ['Subscription'];

function loadModels() {
  // Explicit requires, never fs.readdirSync + dynamic require: serverless
  // bundlers (Vercel Node file tracing) can only include files they can see
  // statically, and a directory scan would silently ship without models.
  require('../models/AppSettings');
  require('../models/CoachRecipe');
  require('../models/Coupon');
  require('../models/CouponRedemption');
  require('../models/DailyFoodDataset');
  require('../models/GetSparkdFood');
  require('../models/IngredientCatalog');
  require('../models/Meal');
  require('../models/MyRecipe');
  require('../models/PhotoUploadToken');
  require('../models/Recipe');
  require('../models/SazonDayPlan');
  require('../models/SazonPlanner');
  require('../models/Streak');
  require('../models/StripeWebhookEvent');
  require('../models/Subscription');
  require('../models/User');
  require('../models/UserProfile');
  require('../models/UserSettings');
  require('../mcp/CoachApiToken');
  return Object.values(mongoose.models);
}

/**
 * Legacy users can carry referralCode/username as null or '' (pre-rollout
 * docs, old seeds). Both fields are unique+sparse, and sparse still indexes
 * a stored null — two legacy docs would block the index build and collide
 * on save. Unset the empty values; the login backfills mint real ones.
 * No phone / a stray dietaryPreference needs nothing: phone has no schema
 * requirement and dietaryPreference is stripped on every read.
 */
async function backfillLegacyUsers() {
  const users = mongoose.connection.collection('users');
  let cleaned = 0;
  for (const field of ['referralCode', 'username']) {
    const res = await users.updateMany(
      { [field]: { $in: [null, ''] } },
      { $unset: { [field]: '' } }
    );
    cleaned += res.modifiedCount || 0;
  }
  if (cleaned) console.log(`🔧 Legacy user backfill: unset empty referralCode/username on ${cleaned} field(s)`);
  return cleaned;
}

/**
 * Build every model's indexes explicitly and FAIL LOUDLY: a server that
 * boots without its unique indexes silently allows duplicate accounts,
 * day plans and planners. Connection uses autoIndex:false so the legacy
 * backfill above always runs first.
 */
async function ensureIndexes() {
  const models = loadModels();
  for (const modelName of MODELS_TO_SYNC_INDEXES) {
    const dropped = await mongoose.models[modelName].syncIndexes();
    if (dropped && dropped.length) {
      console.log(`🔧 Synced ${modelName} indexes (dropped: ${JSON.stringify(dropped)})`);
    }
  }
  // Parallel: sequential index checks for ~18 models were a large slice
  // of every serverless cold start (one Atlas round trip each).
  await Promise.all(models.map((model) => model.createIndexes()));
  // User query indexes kept here with the boot step: coach insights filter
  // role/demo, password reset looks up the token hash (sparse: almost no
  // user has one at any moment).
  const users = mongoose.connection.collection('users');
  await users.createIndex({ role: 1, isDemoAccount: 1 });
  await users.createIndex({ passwordResetTokenHash: 1 }, { sparse: true });
}

let connectPromise = null;
let listenersAttached = false;

async function connectAndInitialize() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is not set (see .env.example).');
  }
  if (mongoose.connection.readyState !== 1) {
    // Small pool: many concurrent serverless instances each holding the
    // driver default (100) would exhaust Atlas connection limits.
    await mongoose.connect(process.env.MONGODB_URI, {
      autoIndex: false,
      maxPoolSize: process.env.VERCEL ? 5 : 100,
      serverSelectionTimeoutMS: 10000,
    });
    console.log(`✅ MongoDB Connected: ${mongoose.connection.host}`);
  }
  // All idempotent under concurrent cold starts: $unset backfill, Mongo
  // createIndexes (same definitions), $setOnInsert coupon (duplicate-key
  // race swallowed in couponService).
  await backfillLegacyUsers();
  await ensureIndexes();
  // Real lifetime coupon TITILOVESJAKE, once, any database (local or prod).
  // Sample coupons are NOT here — dev seed only.
  await require('../services/couponService').ensureBuiltInCoupons();
  // Diana's 56-recipe starting menu, photos, foods and catalog seed
  // themselves when missing (a coach must exist to own them; coach
  // register/login retries). Insert-only, lock-serialized, one query when
  // complete. A seed failure must not 503 the whole backend.
  try {
    await require('../../scripts/seedMenu').ensureStartingMenu();
  } catch (err) {
    console.error('⚠️  Starting menu seed failed (will retry on coach login):', err.message);
  }
  // Jake (2026-12-13): the coach has no private recipes. Sync COACH_EMAILS
  // roles, then promote any private coach MyRecipes onto the global menu
  // (idempotent; client rows never read; a row with no stored category
  // stays flagged). A failure retries next cold start, never 503s the app.
  try {
    const out = await require('../services/myRecipeService').promoteCoachPersonalRecipes();
    if (out.promoted || out.skipped) {
      console.log(`🍽️  Coach recipes: ${out.promoted} promoted to the menu, ${out.skipped} flagged unpromoted.`);
    }
  } catch (err) {
    console.error('⚠️  Coach recipe promotion failed (will retry):', err.message);
  }
  // Value-gated food data corrections (e.g. the Nestlé morsels record
  // whose macro fields contradicted its own package label). Idempotent;
  // a failure retries next cold start, never 503s the app.
  try {
    await require('../services/foodCorrections').runFoodCorrections();
  } catch (err) {
    console.error('⚠️  Food corrections failed (will retry):', err.message);
  }

  if (!listenersAttached) {
    listenersAttached = true;
    mongoose.connection.on('error', (err) => {
      console.error('❌ MongoDB connection error:', err);
    });
    mongoose.connection.on('disconnected', () => {
      console.warn('⚠️  MongoDB disconnected');
      connectPromise = null; // next request reconnects instead of reusing a dead pool
    });
    if (!process.env.VERCEL) {
      process.on('SIGINT', async () => {
        await mongoose.connection.close();
        console.log('MongoDB connection closed through app termination');
        process.exit(0);
      });
    }
  }
  return mongoose.connection;
}

/**
 * One cached connection+init promise per process. Locally start() awaits it
 * before listening; on Vercel the first request in a warm instance awaits
 * it and every later request reuses the same pool — never a connect (or
 * index build) per request. A failed init clears the cache so the next
 * request can retry after a transient Atlas/network failure.
 */
function connectDB() {
  if (!connectPromise) {
    connectPromise = connectAndInitialize().catch((err) => {
      connectPromise = null;
      throw err;
    });
  }
  return connectPromise;
}
module.exports = connectDB;
module.exports.backfillLegacyUsers = backfillLegacyUsers;
module.exports.ensureIndexes = ensureIndexes;
