# Spark'd Sazon

Diana's coach recipe and macro mini app. Diana uploads her recipes once, by
category (breakfast, lunch, dinner, snacks), in a coach control panel. Her
clients already know their daily targets: they enter them, set how many
breakfasts, lunches, dinners and snacks they eat, and pick from three menu
tabs — **Breakfasts**, **Lunch / Dinners**, **Snacks**. Every recipe is
portion-scaled to that meal's reserved share of the day (ingredients are
tagged protein / carb / fat / fixed, so all three macros are hit, not just
calories), and the rest of the day rebalances around whatever actually
happens — including off-menu food logged in the kept Nutra Vida logger.

## Status: v1 built and integration-tested locally (2026-12-10)

Not deployed. No production database, API, or credentials anywhere in the repo.

**Architecture: the Nutra Vida port is the base.** Real JWT auth, Express +
MongoDB, the verified food database, the full food logger (search, AI
describe, browser barcode scan, quick add) and profile/settings are kept.
It is a **mobile web app** (Jake, 2026-12-10): Planner replaced Progress,
and Progress/Metrics/weight/activity/Apple Health/Face ID/Capacitor/iOS were
removed rather than left dormant. Payments are Stripe subscriptions. Jake's Figma Make prototype contributed UI elegance,
journey and copy only — no sample data, no prototype scaling. The Sazon
engine is server-side (`backend/src/services/sazon/`); the client renders
budgets and portions exactly as returned.

### Client (bottom nav: Today · Menu · Log · My Day · Planner; profile = header avatar)

- **Set up my day**, two steps, reusable in edit mode (also Daily targets /
  Meals per day rows in Profile): big numeric targets ("the targets we set
  together" — coach macros are the main path; a quiet optional calculator
  link previews targets with Nutra Vida's Mifflin-St Jeor default math,
  `POST /sazon/setup/calculate-macros`, writing nothing until the client
  confirms — `targetsSource: coach|calculated`, calculator inputs stored on
  the profile only on a calculated save, no calorie floor added), then meal
  steppers with a
  live "How your calories are reserved" preview. Saving keeps filled meals
  that still exist and reflows the day.
- **Today:** serif greeting/date, Daily Balance (big black remaining kcal,
  slim rings showing grams remaining + target, Edit targets), a dynamic
  **Up Next shortcut card** — always the first unfilled slot, a real recipe
  photo for that meal, reserved kcal, one-tap burgundy-leopard
  "Choose \<meal\>" into the menu preselected, plus "Log something else"
  (all filled → "Your day is all set") — then modern slot cards (icons,
  Up next/Selected/Logged/Reserved pills, "x of y chosen", actual macros if
  filled else budget, swap/remove/log). No dashed empty states anywhere.
- **Menu:** three segmented tabs, "Choosing for \<slot\>" + reserved budget,
  a slot selector when a tab has several slots, scaled recipe cards with an
  honest Best fit badge, browsing state when no slot is open.
- **Recipe:** photo, Your portion tiles vs budget, honest fit ("add it and
  we'll adjust your other meals"), adjusted ingredients with base amounts,
  numbered steps, sticky "Add to \<slot\>"; already-chosen shows Swap/Remove.
- **Adjustment reveal** after choosing, swapping, logging, removing, or a
  setup change: "We've adjusted the rest of your day" with before → after
  kcal per remaining slot, the new macro line, and a tappable preview
  (the re-scaled selected recipe, or the menu's best fit for empty slots).
- **My Day** (its own screen): Target/Planned/Remaining breakdown including
  logged food, every meal with swap/remove, all-set state.
- **Log:** the same slots, budgets and cards as Today — one selector, the
  meal already right on arrival (the slot she came from, or the open meal
  for this time of day), then the fastest paths first: **My recipes** (her
  own saved meals — a client's are private snapshots never on Diana's menu;
  the coach's are the global menu record itself, published at the top of
  their category (Jake, 2026-12-13) — logged at the
  saved amounts x the servings she picks), recent foods, describe it in
  words or a photo, search, barcode, quick-add macros. Everything builds
  one list with portions and a sticky total against the slot budget; one
  button logs the whole meal, the day reflows once, and the confirmation
  shows the real new day before sending her back where she came from
  (Today, Menu or My Day). Amounts are exactly what gets deducted — her
  food is never re-portioned.
- **Planner (simple first):** add as many menu recipes as you want —
  Breakfasts / Lunch-Dinners / Snacks, search by recipe or ingredient,
  real recently used — and the grocery list builds itself for 1, 3 or 7
  days, portioned to the client's targets by the tagged engine. (A plan
  saved under the retired 30-day horizon migrates on first read: 7 days,
  selections kept, portion counts re-derived for 7 days.) Times
  per recipe default to an even split of the period's occasions and stay
  editable; coverage is a quiet line and never blocks adding. Same food
  across every recipe is one grocery line on the purchase ingredient
  (cooked chicken shops as raw, cooked rice as dry); retail packages
  (loaves, cartons, tortilla packs, cans, pounds) round up with exact need
  and leftover, pantry staples say check the pantry, and anything without
  a known package stays exact g/kg/ml/L, flagged. Check-off persists server-side; unpublished
  recipes are flagged and not shopped; Planner never overwrites Today.

### Core invariant: your portion, always

A book/coach serving is base data only — never shown or shopped unscaled as
a client's portion. Today, Up Next, Menu, recipe detail, My Day, Planner,
groceries, recents, swap and reflow all go through the same server scaling
service with the client's current targets and meal setup (Today uses the
live slot budget; Planner the typical reserved budget for the meal kind).
Target/count changes recalculate the current/upcoming day and Planner; past
days stay snapshots and logged food stays actual. Missing setup routes to
"Set up my day" before any client screen. Tested with one recipe across two
clients with different macros/counts: Today and Planner portions, grams and
whole-unit counts all differ.

### Reflow semantics (server, deterministic)

Logged food never moves; unassigned food always deducts. Recipe selections
at/before the changed slot are completed and fixed; selections **after** it
are upcoming and re-scaled to their new budgets — not just empty slots
re-budgeted. A setup/target change reflows every same-day selection. Slots
are walked in eating order: each flexible slot gets its weight share of the
pool left, empty slots reserve their share, recipes deduct real scaled
actuals (honest poor fit included), so remaining = targets − actuals and
empty budgets sum to remaining exactly. Deleted/unpublished recipes keep
their snapshot; only the acted-on date is touched, past days stay snapshots.
Tested: dinner chosen first, carb-heavy lunch logged → dinner portion
shrinks and the ledger reconciles (`backend/test/sazonApi.test.js`).

### Coach

`/coach`: recipes by category, editor with food-database ingredients and
protein/carb/fat/fixed tags, photo upload, a Coupons section, and a live preview
scaled to sample targets. A complete recipe goes straight on everyone's
menu at the top of its category (explicit draft and incomplete-label
exceptions in docs/mcp-diana.md). Clients never see drafts
(403/404 enforced server-side).

### Defaults

- Pricing (Jake, 2026-12-19): **two monthly tiers via Stripe — $21/month Sparkd Sazón App,
  $99/month Sparkd Society (App + workouts, community, coaching)**, a 7-day
  card-required trial for new subscribers (once per user) and coach coupons
  in our own DB. Locally the gate is **OFF** so dev/demo stay open.
- Meal weights **25 / 30 / 30 / 7.5** (breakfast/lunch/dinner/snack),
  normalised for the client's counts.
- Design: white, sleek, lux; black original SPARK'D logo with gold SAZON
  (gold is accent only — hairlines, dividers, slim rings), burgundy leopard
  primary CTAs, Fraunces serif display + DM Sans bundled locally (no runtime
  font URLs), 24px rounded cards, soft shadows. The logo is Jake's real
  uploaded file (`src/assets/sparkd-logo-original.jpg`); the transparent
  lockup, mark, favicon and PWA icons are derived from those original
  pixels only, never redrawn. The source JPEG is small — get a vector or
  high-resolution master before launch.

## One repo, one .env, one Vercel project

Frontend (repo root) and backend (`backend/`) already live in this one
GitHub repo. Locally there is ONE root `.env` for both, and on Vercel
Services it is one project, one domain, one shared dashboard env
(docs/vercel.md). Vite only exposes `VITE_`-prefixed names to the browser;
every secret is unprefixed and server-only, and the frontend normally needs
no `VITE_` vars at all (same-origin `/api/v1`, paywall from the backend).
Precedence: shell/dashboard > root `.env` > legacy `backend/.env` — move
old `backend/.env` values into the root file and delete the backend one.

## Run locally

One setup, Mac or Linux. Prereqs: Node 18+ and MongoDB.

```bash
# 1. MongoDB. Mac: brew tap mongodb/brew && brew install mongodb-community
#    then `brew services start mongodb-community` (runs on 27017), or any
#    Mongo you already have running. No install handy? A throwaway instance:
#    mongod --dbpath /tmp/sazon-mongo --port 27099 --bind_ip 127.0.0.1 --fork --logpath /tmp/sazon-mongo.log
#    (then use port 27099 in MONGODB_URI below)

# 2. One .env, one install, seeds and both servers — all from the root
cp .env.example .env
#    Edit .env — boot REQUIRES these three (clear error, no listen, without):
#      MONGODB_URI=mongodb://127.0.0.1:27017/sazon-dev
#      JWT_SECRET=<long random string>
#      JWT_REFRESH_SECRET=<different long random string>
#    Everything else can stay unset locally (paywall off, no AI/Stripe keys).
npm run setup          # installs root + backend
npm run seed:sazon-dev # demo coach+client (prints their referral codes, labeled)
npm run seed:menu      # Diana's REAL 56-recipe menu + catalog + photos (docs/menu.md)
npm run seed:foods     # verified food DB into Mongo (coach food picker is DB-only)
npm run dev            # concurrently: backend :8000 + Vite :5173 (proxy /api)
```

Check it: `curl localhost:8000/health` → `database:"up"` with
`counts:{foods, publishedRecipes}` (503 when Mongo is down; an empty menu
means the seeds did not run against this database). All three seeds are safe
to re-run (upsert / insert-only, no duplicates, Diana's edits survive). The
dev seed refuses a non-local `MONGODB_URI` unless `ALLOW_DEV_SEED=true`.
AI food logging without a provider key returns 503 "not configured" and the
app falls back to search. `CORS_ORIGIN` is a comma-separated allowlist; unset
= `localhost:5173` + `127.0.0.1:5173` only — production must set the web origin.

Demo logins: coach `diana@sazon.local` / `sazon-demo-coach`, client
`client@sazon.local` / `sazon-demo-client` (1800/150/170/58, 1/1/1/1).
Registering a fresh account? **Leave the referral code blank** — it is
optional. To test one, use a code `seed:sazon-dev` printed (re-run it to see
them again), or any existing user's own code from their Profile; an unknown
code is a clean 400 and no account. Coupons are separate: `TITILOVESJAKE`
(free for life) is the one real code, ensured at boot in any database, and
`seed:sazon-dev` also prints dev-only SAMPLE codes for every use case
(durations, limits, windows, codes that should fail — `scripts/sampleCoupons.js`;
guessable samples never reach production). Diana creates the rest in the coach
panel (Coupons section, or MCP); clients redeem at registration, paywall, or Settings.

`seed:menu` is the production menu seed (not mock): Diana's 56 book recipes
(55 published, Protein Pilones draft pending her serving call, 55 photos —
the watermarked Tostones photo withheld), a canonical ingredient catalog
with conversions, retail packages and cooked-to-purchase yields, idempotent
by book+page ID and insert-only by default so her edits survive. Full
architecture, package coverage and printed-vs-computed variance:
[docs/menu.md](docs/menu.md). Database: [docs/database.md](docs/database.md).

Coach promotion: `COACH_EMAILS=a@x.com,b@x.com` in the root `.env` (applied on
register/login), or `node scripts/promoteCoach.js someone@example.com`.

Registration (`POST /api/v1/auth/register`) has **no diet preference** — it is
gone from the models, validation, AI logger prompts, fiber formula (one rule:
14g/1,000 kcal, floor 20g), profile and coach insights, and a legacy DB value
is never returned. `phoneNumber` is **required** (next to email in the form; 10-digit US or
`+`international, stored E.164 — missing/blank/invalid = 400 and no account,
and it cannot be blanked later; legacy accounts without one are not locked
out, Settings prompts them to add it). Optional instead: `referralCode` (the
code they were given; case/spaces/hyphens forgiven, unknown code = 400 and no
account) and `instagramHandle` (`@name`, `name` or an instagram.com URL,
stored as the bare lowercase handle). Every user gets their own stable 8-character
referral code (unique index, legacy/demo accounts backfilled on
login/refresh/authenticated request). Referrals are **attribution only** — no
rewards or Stripe rules (coupons are a separate coach tool, below) — and `referredBy` never appears in a client
response; Diana sees code/attribution/Instagram/phone in the coach MCP client
tools. Clients edit their own detail with `PUT /api/v1/auth/contact`
(`instagramHandle` blank clears; `phoneNumber` editable, never blank) or
`PUT /api/v1/auth/social-links`; no route reads another client.
Marketing texts are ONE optional unchecked checkbox (carrier A2P review
rejects bundled SMS consent), never a condition of registration/purchase,
stored as a real record
(number, exact text/version, timestamp, source, IP/UA); a phone change
resets text consent. **Capture only**: before sending any marketing text,
an SMS provider with A2P 10DLC registration and STOP/HELP handling is
required. Email/Instagram marketing is Privacy-Policy disclosed
with a Settings email opt-out; CAN-SPAM requirements (unsubscribe, postal
address, honest headers) apply when marketing email actually sends.

## Tests

```bash
SAZON_TEST_MONGODB_URI=mongodb://127.0.0.1:27099/sazon-test npm test
# engine + API + MCP + real-menu + registration tests (drops throwaway DBs — never real data)
npm run build   # repo root; Vite production build
```

## Subscriptions, trial and coupons (Stripe, mobile web)

$21/month (Sparkd Sazón App) or $99/month (Sparkd Society). **New App-tier subscribers get a 7-day free trial** (Society charges on signup)
(`trial_period_days=7`, `payment_method_collection=always` — card required
up front, auto-renews unless cancelled; once per user: `trialUsed` or any
prior subscription means no trial). Hosted Stripe Checkout (no card data
here), Billing Portal for manage/cancel, **signed webhooks as the entitlement
source of truth** (`backend/src/services/stripeBilling.js`): idempotent by
event ID with failed events reclaimable, unknown-user events return 503 so
Stripe retries, out-of-order events ignored per subscription, access only
while active/trialing (cancel-at-period-end keeps access to period end;
**past_due = no access**), `customer.deleted` cancels rows and detaches the
customer without resetting the trial, and `POST /api/v1/billing/resync`
re-reads your own subscriptions after a missed webhook. **Registration includes payment** (like Nutra
Vida's account -> subscribe): step 1 account (referral/coupon/phone/
marketing), step 2 plan ($21 Sparkd Sazón App or $99 Sparkd Society, App tier 7 days free, card required,
auto-renews) -> Stripe Checkout -> Set up my day. A coupon (incl. lifetime)
skips Stripe; coach bypasses. Abandoned/canceled Checkout leaves the account
locked to the finish-payment screen on login (resume, coupon, or sign out);
registering the same email again directs to login. The success page has the
server verify the Checkout Session with Stripe before polling, so a slow
webhook never bounces anyone. No live Stripe resources were created.
Backend `PAYWALL_ENABLED` is the ONLY switch — the frontend reads it from
public `GET /billing/config`, there is no Vite flag to forget. false = open
dev/demo (registration skips payment); **production/Vercel must set
`PAYWALL_ENABLED=true`**; coach always bypasses, server returns 402 without
access. Entitlement
(`services/entitlement.js`) gates `/sazon`, `/meals`, `/foods`, `/ai` and
legacy `/recipes`; profile/settings/billing stay open.
`users.subscription` is deprecated and unread — Subscription +
CouponRedemption rows are the truth (docs/database.md).

**Coupons are our database, never Stripe promo codes.** The only real seeded
code is `TITILOVESJAKE` (lifetime, unlimited redemptions, 1 per person;
inserted once at boot — deactivating or capping it in the coach panel sticks).
SAMPLE codes exist only in the dev seed. Diana creates the rest in the coach
panel Coupons section (or MCP `list_coupons` / `create_coupon` / …): code,
free days/months/years or lifetime, caps,
window, new-users-only. `/api/v1/billing/coupons` is coach CRUD,
`/coupons/redeem` the client side (also accepted at registration). A coupon
grants free access with no card, stacks from the current free-until, is
blocked while Stripe is active/trialing (free time would be silently
wasted), deactivation never revokes a grant, and after coupon expiry the
7-day trial is still available if they never subscribed. Lifetime is a real
grant type (no fake date): a lifetime user cannot redeem more coupons and
Stripe checkout is blocked, so they are never charged by mistake.

Stripe dashboard setup (test mode first — same steps, test keys/prices):

1. Products in Stripe: "Sparkd Sazón App" $21/month and "Sparkd Society" $99/month. Their price IDs are committed as code defaults in services/stripeBilling.js (panel/env override).
   The trial is set per Checkout session in code — do not add a trial to
   the prices themselves.
2. Webhook endpoint `https://<api-host>/api/v1/billing/webhook`, events:
   `checkout.session.completed`, `customer.subscription.created`,
   `customer.subscription.updated`, `customer.subscription.deleted`,
   `customer.subscription.trial_will_end`, `invoice.paid`,
   `invoice.payment_failed`, `customer.deleted`.
3. Enable the Billing Portal (cancel + payment method update).
4. Trial reminder emails: Stripe Dashboard → Settings → Billing →
   Subscriptions → enable the trial-ending email (Stripe sends it; our
   `trial_will_end` webhook only syncs state and logs — we send no trial
   email ourselves).
5. Env: backend `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`,
   `STRIPE_WEBHOOK_SECRET`, `PUBLIC_WEB_URL`; frontend
   `VITE_STRIPE_PUBLISHABLE_KEY` (documented; hosted Checkout redirect does
   not require it). Keys are env only — never the DB or any UI. **Price IDs
   can be pasted in the coach panel Billing section instead**
   (`/api/v1/billing/stripe-settings`, coach-only): each ID is verified
   against Stripe before saving (must exist, be active and recurring, and
   bill every 1 month / 1 year respectively; an amount/currency other than
   the intended USD amount saves with a warning, and with no secret key configured yet a
   well-formed ID saves unverified). A saved ID overrides env and applies
   immediately, no restart; clearing it returns to the optional
   `STRIPE_PRICE_MONTHLY` / `STRIPE_PRICE_YEARLY` env fallback. Changing a
   price never strands existing subscribers — webhook plan mapping falls
   back to the subscription price's interval. The settings endpoint reports
   keys as configured/not booleans only, never values.
6. Test without live money: Stripe test cards (4242…; 4000 0000 0000 0341
   for a renewal failure), `stripe listen --forward-to
   localhost:8000/api/v1/billing/webhook` (use the CLI's `whsec_…` as
   `STRIPE_WEBHOOK_SECRET` locally), `stripe trigger
   customer.subscription.trial_will_end`, and **test clocks** (Dashboard →
   Billing → Test clocks, or the API) to run a test customer through trial
   end → charge → past_due → cancel in minutes.

## Mobile web

Mobile-first responsive web, installable PWA manifest + real-logo icons
(no offline data claims), iPhone viewport/safe areas, desktop coach panel.
Web auth (JWT); barcode via browser BarcodeDetector with zxing fallback and
search/quick-add if camera is denied. On Vercel the API is same-origin
(`/api/v1` rewrites to the backend service — docs/vercel.md); only split
hosting sets `VITE_API_URL` to the public HTTPS API including `/api/v1`
(camera requires HTTPS).

## Coach privacy

Diana has read-only coach insights into client app activity; onboarding and
the privacy policy disclose this. This product has no weight, activity or
health tracking; the only exception is optional macro-calculator body stats
on a profile, stored only when a client saves calculated targets, and coach
insights never read them. Client data is never used for advertising.

## Diana's Claude MCP

Menu updates and read-only client insights for Diana's Claude live in the MCP
area (`backend/src/mcp/`, 29 tools including coupons, remote Streamable HTTP at `POST /mcp`
with a revocable coach token; not connected until deployed on public HTTPS).
Full setup, tokens and example prompts: [docs/mcp-diana.md](docs/mcp-diana.md).
Real menu architecture and Diana review flags: [docs/menu.md](docs/menu.md).

## Environment variables

One root `.env` (see `.env.example`); frontend reads no `VITE_` vars normally
(optional `VITE_API_URL` override only). Server names: `MONGODB_URI`, JWT secrets, `CORS_ORIGIN`,
`COACH_EMAILS`, `PAYWALL_ENABLED`, the Stripe variables above,
`PUBLIC_API_BASE_URL` (origin only), `PUBLIC_WEB_URL`, plus optional AI/USDA/
Resend/Sentry/Mixpanel keys. New Spark'd Sazon values only, never Nutra Vida's.

## Needed before real use

- Hosting: Vercel Services config is prepared (docs/vercel.md, not yet
  deployed/confirmed), a new MongoDB
  database, fresh secrets, food DB seeded/imported (the Daily Food Dataset
  CSV is not in the repo: `DAILY_FOOD_CSV=... node src/seeds/seedDailyFoodDataset.js`).
- Stripe dashboard setup above (test, then live), high-resolution
  logo master, legal pages reviewed, Diana's review of the menu flags in
  docs/menu.md (Pilones serving, Tostones photo, >15% printed-macro gaps,
  photo usage rights).

## Known gaps

- Browser camera/barcode and Stripe Checkout untested against live services
  (no keys/camera here); webhook logic is test-signed locally.
- Origin-aware back is partial (actions return to Today). The old personal-
  recipe backend API is kept with the Nutra Vida base (account deletion still
  covers it) but has no client UI.

## Provenance

Clean snapshot port of the Nutra Vida app (`hellojakesmith/GetSparkd-Eating`,
`main` at `10a08e87a72007e002143898cde1c2496ad1cb3a`), created 2026-12-10.
History was deliberately not copied; the original repo is untouched. The
port was disconnected from production before the first commit: no production
MongoDB URI/credentials, no production API URL, Nutra Vida payment/coupon material neutralized (Stripe and coupons here are new Sazon code, env-only keys), Sentry/Mixpanel env-gated, no deploy linkage. Nutra
Vida-only misc (ads, marketing, mockups, stale guides/scripts, dead UI and
dependencies) was cleaned out 2026-12-10. Display name
**Spark'd Sazon**.
