// Sentry must initialize before any other require so it can instrument modules.
const Sentry = require('./config/sentry');

require('./config/loadEnv');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');
const mongoose = require('mongoose');
const connectDB = require('./config/database');
const { validateEnv, corsOrigins } = require('./config/env');
const errorHandler = require('./middleware/errorHandler');

// Import routes
const authRoutes = require('./routes/authRoutes');
const profileRoutes = require('./routes/profileRoutes');
const mealRoutes = require('./routes/mealRoutes');
const aiRoutes = require('./routes/aiRoutes');
const recipeRoutes = require('./routes/recipeRoutes');
const myRecipeRoutes = require('./routes/myRecipeRoutes');
const userSettingsRoutes = require('./routes/userSettingsRoutes');
const foodRoutes = require('./routes/foodRoutes');
const adminSubscriptionRoutes = require('./routes/adminSubscriptionRoutes');
const sazonRoutes = require('./routes/sazonRoutes');
const billingRoutes = require('./routes/billingRoutes');
const integrationRoutes = require('./routes/integrationRoutes');
const mcpRoutes = require('./mcp/http');

// Initialize Express app
const app = express();
// Vercel terminates TLS and forwards the client IP; without this req.ip
// (MCP rate limit, consent records) and req.protocol (media URLs) are the proxy's.
if (process.env.VERCEL) app.set('trust proxy', true);
const API_VERSION = process.env.API_VERSION || 'v1';

// MongoDB: start() before listen locally; first request on Vercel (below).

// Security headers. Cross-origin resource policy stays open so the web app
// can <img> recipe/meal photos served from this API origin.
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

// CORS: CORS_ORIGIN comma-separated allowlist (localhost dev by default).
// A disallowed origin simply gets no CORS headers; non-browser requests
// (no Origin) pass through.
const allowedOrigins = corsOrigins();
app.use(cors({
  origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin.replace(/\/$/, ''))),
}));

// Body parser. Photos upload as multipart (multer caps those); the only
// large JSON is the legacy base64 photo list on meals/recipes, so 10mb is
// generous without inviting 50mb payloads. rawBody is the Stripe webhook's.
app.use(
  express.json({
    limit: '10mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Compression middleware
app.use(compression());

// Logging middleware
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
} else {
  app.use(morgan('combined'));
}

// Book photos moved to static /menu-photos in PR #10, but a phone still
// running the previous bundle prefixes every photoUrl with /api/v1 and
// appends ?token= — that path 404'd through the function, so NO images
// loaded until a hard refresh. Redirect before DB init: old bundles land
// on the CDN file with no Mongo round trip, no cache clearing needed.
app.get(`/api/${API_VERSION}/menu-photos/:file`, (req, res) => {
  if (!/^[a-z0-9-]+\.webp$/.test(req.params.file)) {
    return res.status(404).json({ success: false, message: 'Route not found' });
  }
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  return res.redirect(308, `/menu-photos/${req.params.file}`);
});

// Serverless (Vercel): there is no start()/listen, so the first request in
// an instance validates env and awaits the one cached Mongo connection +
// init (config/database); warm requests reuse it. Locally start() already
// did this before listening, and tests manage their own connection.
if (process.env.VERCEL) {
  app.use(async (req, res, next) => {
    try {
      validateEnv();
      await connectDB();
      return next();
    } catch (err) {
      console.error('❌ Backend initialization failed:', err.message);
      return res.status(503).json({ success: false, message: 'Backend is not configured or the database is unavailable.' });
    }
  });
}

// Health: honest about the database — 503 when Mongo is not connected,
// with food/recipe counts when it is (an empty menu is a setup problem
// worth seeing here, not on the first client's phone).
app.get('/health', async (req, res) => {
  const base = { environment: process.env.NODE_ENV, timestamp: new Date().toISOString() };
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({ success: false, message: 'Database not connected', database: 'down', ...base });
  }
  try {
    const [foods, publishedRecipes] = await Promise.all([
      mongoose.models.GetSparkdFood.estimatedDocumentCount(),
      mongoose.models.CoachRecipe.countDocuments({ status: 'published' }),
    ]);
    return res.status(200).json({
      success: true, message: 'Server is running', database: 'up',
      counts: { foods, publishedRecipes }, ...base,
    });
  } catch (_) {
    return res.status(503).json({ success: false, message: 'Database check failed', database: 'down', ...base });
  }
});

// Coach MCP (Diana's Claude): stateless Streamable HTTP, coach-token auth
// inside the router. Top-level /mcp so the connector URL stays clean.
app.use('/mcp', mcpRoutes);

// API routes
app.use(`/api/${API_VERSION}/auth`, authRoutes);
app.use(`/api/${API_VERSION}/sazon`, sazonRoutes);
app.use(`/api/${API_VERSION}/profile`, profileRoutes);
app.use(`/api/${API_VERSION}/meals`, mealRoutes);
app.use(`/api/${API_VERSION}/ai`, aiRoutes);
app.use(`/api/${API_VERSION}/recipes`, recipeRoutes);
// A client's own saved recipes + logger fast paths — private, never the menu.
app.use(`/api/${API_VERSION}/my-recipes`, myRecipeRoutes);
app.use(`/api/${API_VERSION}/settings`, userSettingsRoutes);
app.use(`/api/${API_VERSION}/foods`, foodRoutes);
app.use(`/api/${API_VERSION}/billing`, billingRoutes);
app.use(`/api/${API_VERSION}/integrations`, integrationRoutes);
app.use(`/api/${API_VERSION}/admin/subscriptions`, adminSubscriptionRoutes);

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: 'Route not found',
  });
});

// Sentry error handler — must come before the app's own error handler so it
// sees the error first. No-op when SENTRY_DSN isn't configured.
Sentry.setupExpressErrorHandler(app);

// Error handler (must be last)
app.use(errorHandler);

// Start server: validate env and finish DB + legacy backfill + indexes
// BEFORE listening, so a misconfigured deploy fails at boot with a clear
// message instead of serving 500s.
const PORT = process.env.PORT || 8000;
let server = null;
async function start() {
  validateEnv();
  await connectDB();
  server = app.listen(PORT, () => {
    console.log(`🚀 Server running in ${process.env.NODE_ENV} mode on port ${PORT}`);
    console.log(`📡 API endpoint: http://localhost:${PORT}/api/${API_VERSION}`);
  });
  return server;
}
if (require.main === module) {
  start().catch((err) => {
    console.error(`❌ Server failed to start: ${err.message}`);
    process.exit(1);
  });
}

// Give Sentry up to 2s to ship the final event before the process dies.
async function flushSentryAndExit(code) {
  try {
    await Sentry.flush(2000);
  } catch (_) { /* swallow — we're already exiting */ }
  process.exit(code);
}

// Handle unhandled promise rejections
process.on('unhandledRejection', (err) => {
  console.error('❌ Unhandled Rejection:', err);
  Sentry.captureException(err);
  if (server) server.close(() => flushSentryAndExit(1)); else if (!process.env.VERCEL) flushSentryAndExit(1);
});

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  console.error('❌ Uncaught Exception:', err);
  Sentry.captureException(err);
  flushSentryAndExit(1);
});

module.exports = app;
module.exports.start = start;
