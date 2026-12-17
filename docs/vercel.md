# Vercel deployment (Services, beta)

One GitHub repo, one Vercel project, two services, one domain, one shared
dashboard env (the same names as the single root `.env` locally; Vite only
exposes `VITE_`-prefixed names and this app needs none). **Not deployed yet** — this
configuration is prepared in `vercel.json` and must be confirmed before the
first deploy. Vercel Services is in beta on all plans
(https://vercel.com/docs/services).

## Services and public paths

| Service | Root | Framework | Public paths |
| --- | --- | --- | --- |
| `app` | `.` | `vite` | Everything not claimed by the backend (`/(.*)`, last) |
| `backend` | `backend` | `express`, entrypoint `src/server.js` | `/api`, `/api/(.*)`, `/mcp`, `/mcp/(.*)`, `/health` |

Top-level rewrites are the only public ingress and are evaluated in order,
most specific first. A service receives the **original** path (Vercel does
not strip `/api`), which is what this Express app already expects:
`/api/v1/*` (including the Stripe webhook `POST /api/v1/billing/webhook` and
all GridFS photo routes), stateless coach MCP at `POST /mcp`, and `GET
/health`. There are no backend static/upload paths outside `/api` — uploads
are multer memory storage into Mongo GridFS.

The Vite SPA has a service-scoped `/(.*)` → `/index.html` rewrite so deep
links (`/coach`, `/reset-password`, …) resolve; real static assets are
served before rewrites.

## No bindings, deliberately

Bindings inject an internal service URL into a calling service's
**server-side function code** at runtime. Nothing here can use one:

- `app` is a static Vite SPA. API calls happen in the client's **browser**,
  which cannot reach an internal binding and never sees build-time binding
  variables. The browser calls same-origin `/api/v1`, routed publicly to
  `backend`.
- `backend` never calls `app` (no SSR, no server-to-server calls between
  the services; its outbound calls are Stripe, AI providers, USDA/Open Food
  Facts, Resend).

So both services are public on their paths above and there are no
`bindings`. Diana's Claude and Stripe also need `/mcp` and the webhook
public anyway; both are authenticated in the app (coach token, Stripe
signature).

## How the code adapts

- Frontend API base is one place (`src/app/services/apiBase.ts`): default
  same-origin `/api/v1`; `VITE_API_URL` overrides. Locally the Vite dev
  proxy forwards `/api`, `/mcp`, `/health` to `localhost:8000`, so
  root `npm run dev` (concurrently, both) works unchanged.
- Express exports the app (`module.exports = app`); `listen` only runs when
  `src/server.js` is the main module. On Vercel (`VERCEL` env) the first
  request in an instance validates env and awaits one cached Mongo
  connection + init; warm requests reuse the pool (`maxPoolSize: 5` per
  instance). Backfill, index creation and the built-in coupon are idempotent
  under concurrent cold starts. One caveat: `Subscription.syncIndexes()`
  also runs per cold start — a no-op when indexes match, but after a
  future Subscription index change, concurrent cold starts could race
  the drop/rebuild; deploy such a change with a quiet window or run the
  sync once from a local machine first.
- Models are required explicitly, never by directory scan, so Vercel's Node
  file tracing bundles them; `src/data/**` is in `includeFiles`. Recipe
  photos in `backend/assets/` are seed-time only (seeded into GridFS), not
  read at runtime.
- `trust proxy` on Vercel, so `req.ip`/`req.protocol` are the client's.
- `PUBLIC_WEB_URL` wins for password-reset/Stripe return URLs; unset on
  Vercel falls back to `VERCEL_PROJECT_PRODUCTION_URL`, then `VERCEL_URL`.
- Backend function: 1024 MB, `maxDuration` 60s (AI food logging and MCP
  insights are the slow paths; raise in `vercel.json` if the plan allows
  and real calls need it).

## Environment variables (Vercel dashboard, names only)

Required:

- `MONGODB_URI` — **Atlas** (or another hosted Mongo); localhost cannot
  work. Vercel functions have no fixed egress IPs on most plans, so the
  Atlas IP allowlist generally needs `0.0.0.0/0` with a strong database
  user password (or Vercel/Atlas private networking if the plan has it).
- `JWT_SECRET`, `JWT_REFRESH_SECRET`
- `PUBLIC_WEB_URL` — the production origin, e.g. `https://<domain>`
  (recommended even though a Vercel fallback exists)
- `CORS_ORIGIN` — same origin; same-origin browser calls do not need CORS,
  but set it so the allowlist is explicit
- `COACH_EMAILS`, and `MENU_COACH_EMAIL` — the one menu-owning coach;
  coach access alone never publishes personal recipes
- `PAYWALL_ENABLED=true` — required for real use, and the ONLY paywall
  switch: the frontend reads it from `GET /billing/config`, so there is no
  Vite flag. Unset/false means registration skips payment entirely (only
  for a deliberate open smoke deploy).

Stripe (test mode first, see README): `STRIPE_SECRET_KEY`,
`STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`; price IDs can be pasted
in the coach panel instead of `STRIPE_PRICE_MONTHLY` / `STRIPE_PRICE_YEARLY`.
Webhook URL becomes `https://<domain>/api/v1/billing/webhook`.

Optional: `AI_PROVIDER` + one of `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` /
`GOOGLE_GENERATIVE_AI_API_KEY`, Diana's question voice
`ELEVENLABS_API_KEY` + `ELEVENLABS_DIANA_VOICE_ID` (optional
`ELEVENLABS_MODEL_ID`, default `eleven_v4`; backend only, browser
voice fallback when unset; same key transcribes recorder clips via Scribe, optional `ELEVENLABS_STT_MODEL_ID` default `scribe_v2`), `USDA_FDC_API_KEY` (and `FDC_API_KEY` for
barcode USDA lookups), `RESEND_API_KEY`, `EMAIL_FROM`, `INTERNAL_API_KEY`,
`SENTRY_DSN`, `MIXPANEL_TOKEN`, `MCP_ALLOWED_HOSTS`,
`MCP_RATE_LIMIT_PER_MINUTE`, `MCP_EXCLUDED_CLIENT_EMAILS`,
`PUBLIC_API_BASE_URL` (normally unset same-origin), `JWT_EXPIRE`,
`JWT_REFRESH_EXPIRE`, `API_VERSION` (leave `v1`/unset).

Do **not** set `VITE_API_URL` on Vercel (same-origin default), `PORT`, or
any binding variable (there are none). `VITE_*` values are baked in at build
time; everything else is read at runtime. Preview deployments share
whatever env scope you give them — point previews at a separate database
and Stripe test mode, never production.

## Database setup

The starting menu seeds itself: backend init (and coach register/login)
insert-only seeds Diana's 56 recipes, book photos, foods and catalog when
missing, once a coach account exists to own them. No manual seed step;
`SAZON_AUTO_SEED_MENU=false` opts out, and `npm run seed:menu` /
`seed:foods` still work locally (e.g. `--refresh`).

`seed:sazon-dev` refuses a non-local database unless `ALLOW_DEV_SEED=true` —
that guard is deliberate; demo users and SAMPLE coupons must not reach
production. Coach promotion via `COACH_EMAILS`, MCP token via
`npm run mcp:token` against the same database.

## Serverless risks / limits

- **Request body cap:** Vercel functions cap request bodies at 4.5 MB, below
  this app's multer 20 MB/file and 10 MB JSON limits. Large photo uploads
  will 413 at Vercel before Express sees them. Phone photos often exceed
  this; client-side downscaling is the real fix and is not in this change.
- **Cold starts:** first request per instance pays Mongo connect + index
  check. Fluid compute keeps instances warm under load, but an idle app's
  first hit will be slower.
- **MCP/AI timeout:** 60s `maxDuration`. Stateless MCP fits serverless (no
  sessions/SSE), but a very large insights call or slow AI provider can
  time out; the in-memory MCP rate limiter is per instance, so the effective
  limit multiplies with instances (abuse protection only, token is the
  boundary).
- **Atlas connections:** 5 per instance; many concurrent instances still add
  up against the Atlas tier's connection limit.
- No cron, websockets, or background jobs exist in this codebase, so nothing
  needs Daemons. Stripe trial reminders are Stripe's own emails.
- Services is **beta**; `app` root is the repo root (which contains
  `backend/`), exactly as Vercel's auto-detection suggested — confirm the
  first build does not try to build the backend inside the Vite service.

## Local checks

`vercel dev --local` runs both services together without Vercel auth (needs
the Vercel CLI and a local Mongo + env). Ordinary split dev
(root `npm run dev`, concurrently) keeps working via the Vite proxy. The
app service pins `devCommand: vite` / `buildCommand: vite build` so Vercel
never runs the root both-servers script inside the frontend service.
