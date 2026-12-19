# Spark'd Sazon MCP for Diana's Claude

Diana talks to Claude; Claude uses these tools to **run the menus** and
**see what her clients are doing**. It is a real MCP server (official
`@modelcontextprotocol/sdk`), not a config stub:

- **Remote:** stateless Streamable HTTP at `POST /mcp` in the existing
  backend (`backend/src/mcp/http.js`), so it uses the same database and the
  same recipe service/engine as the app and coach panel.
- **Local:** a stdio entry (`backend/src/mcp/stdio.js`) for Jake's Claude
  Code / Claude Desktop testing only — see the warning below.
- **Auth:** a revocable coach API token, `Authorization: Bearer <token>`,
  verified on every request. No OAuth server is needed for this: Claude's
  custom connectors support an API key / fixed request header (verified
  against Anthropic's docs, 2026-12-10 — links at the bottom).

**Diana is not connected yet.** The backend still has to be deployed on a
public HTTPS host, her coach account and token created, and the connector
added in her Claude. Exact remaining steps are at the bottom.

**Routine menu work never needs the control panel.** From Claude, Diana can
add a recipe by ingredient name, add a branded food that is not in the
database yet (with its store package), upload or replace the recipe photo,
preview and make a dish-for-dish swap, duplicate a dish to rework it, delete
an unwanted draft, publish, reorder, check her clients and make coupons.
What stays out of the MCP on purpose: Stripe price IDs and secrets (API keys,
environment variables, tokens), and changing a client's account, targets,
plans, logs or subscription.

## What Claude can do

Menus and recipes (the app's own validation, server-computed macros and
scaling, through `services/sazon/sazonService`):

| Tool | What it does |
| --- | --- |
| `get_menu` | All three client tabs (Breakfasts, Lunch / Dinners, Snacks) or one, in exact client order, drafts separated |
| `list_recipes`, `get_recipe` | Compact rows / full recipe with computed macros |
| `add_recipe` | **The normal way to add a dish:** one recipe, ingredients by name or foodId. Only a clear name match resolves automatically; ambiguous, unmatched and unit-mismatched ingredients are reported with candidates and the next step, and by default **nothing is written** until they are resolved. Similar existing dishes are surfaced, so a new version of a live dish can become a replace instead of a duplicate. A complete dish publishes at the top of its category automatically (`publish=false` = explicit draft); grocery completeness included |
| `validate_recipe` | Full check + scaling preview, writes nothing |
| `create_recipe_draft` | One explicit draft from known foodIds, idempotent with an `externalId` |
| `update_recipe` | Edit fields/ingredients; status untouched |
| `preview_recipe_scaling` | Portions and fit for sample targets/meal counts |
| `publish_recipe` / `unpublish_recipe` | Put a dish on / take it off the menu |
| `replace_recipe` | Swap a new dish in for a live one. **Preview by default** (`dryRun=true`): both dishes, menu position, client impact and every problem, writing nothing. Applying publishes the new dish, takes the old one off as a kept draft, and by default puts the new dish in the old dish's menu position on the same tab, when it has one |
| `duplicate_recipe` | Draft copy of any recipe — the safe way to rework a live dish. Status, menu position, `externalId`/book provenance and photo are not copied, so the copy needs its own photo |
| `delete_draft_recipe` | Delete a non-book **draft** for good. A published dish is refused (unpublish or replace it first), and a starting-menu book recipe cannot be deleted in any status — the menu seed would re-create it, so unpublishing is its permanent way off the menu |
| `reorder_menu` | Client order for one tab (client menu respects it; best-fit badge still computed per client) |
| `update_menu` | Bulk on/off change, **preview by default** (`dryRun=true`); nothing applies if any recipe has a problem |
| `import_recipes` | Batch import (complete dishes publish newest-first; `draft=true` on purpose), idempotent by `externalId`, per-item success/error, optional dry run |

A partial `add_recipe` is possible only when explicitly asked for
(`allowPartial=true`): it drafts what resolved, names what was left out, and
never publishes the partial recipe. Amounts are never silently converted
between units, and raw-vs-cooked or brand variants are never guessed at —
their macros differ, so Claude asks Diana which one she means.

Foods and ingredients — including a branded item Diana actually buys that is
not in the database yet:

| Tool | What it does |
| --- | --- |
| `search_foods`, `get_food` | Real food-database records |
| `lookup_branded_food` | App first, then Open Food Facts / USDA branded labels by barcode or brand+name. Writes nothing; a complete match needs only Diana's quick yes |
| `add_recipe_from_screenshot` | **Photo + meal screenshot in one call:** lines as shown plus printed totals; app match, branded lookup, missing foods/packs created, variance/incomplete flagged; a complete dish publishes at the top, incomplete/missing-line dishes draft honestly, photo link back. Photo only works too (bag + plate on a scale): Claude reads product/package/scale, `source="photo"`; no exact label = incomplete draft, a close flavor is never substituted |
| `create_food` | Add a custom/branded food from Diana's label. The same barcode or name + brand returns the existing food with any label differences instead of making a duplicate or quietly overwriting it; re-adding a coach food she archived brings it back |
| `update_food` | Correct a food in place, seeded foods included, and report every recipe that uses it. A nutrition correction is live for future picks; days already planned keep their snapshot. Changing the serving size/unit of a food recipes use needs explicit confirmation, because it rescales those recipes |
| `create_ingredient` | **One call for a new ingredient:** an existing foodId or a new label, plus its shopping catalog — aisle, raw/cooked, default macro role, conversions, the real retail package and purchase form. Says plainly whether groceries can shop it in packages or only show exact amounts |
| `archive_food` | Archive (never delete) a coach-added food nobody uses. Blocked while a recipe or purchase form references it; seeded and client-scanned barcode foods cannot be archived |
| `search_ingredients` | Canonical catalog: aisle, raw/cooked, default role, conversions, retail packages, purchase form, grams-only flag |
| `validate_ingredient_completeness` | What is missing before publishing shops well (no catalog / no package = grams-only) |
| `upsert_ingredient_catalog` | Coach-only create/update of catalog metadata for an existing food; never invent a package |

Recipe photos — Claude finishes the upload itself, in this order:

| Tool | What it does |
| --- | --- |
| `create_recipe_photo_upload_link` | **Phone path.** One-time, one-hour link to a simple page: Diana taps it, picks the photo, done. No login; iPhone HEIC is re-encoded in the browser, big photos shrink, EXIF does not ride along. `get_recipe_photo_status` checks |
| `create_recipe_photo_upload_url` | **File path.** A one-time signed upload URL (15 minutes, this one recipe only) plus the exact `curl` command, for macOS/Linux and PowerShell, so a Claude client that can see the file and run a command sends the raw file directly — no image bytes through the chat. A refused file does not burn the URL; a successful upload does |
| `upload_recipe_photo_from_url` | The photo already lives at a direct public HTTPS image URL. The server fetches it with SSRF protection: HTTPS/443 only, public addresses only, redirects re-validated, size and time capped. A web page, share link or login-walled link is refused, not scraped |
| `upload_recipe_photo_base64` | Small images only (3 MiB decoded), for a client that can attach the bytes programmatically. Claude should never try to type out a photo as base64 |
| `remove_recipe_photo` | Remove Diana's uploaded photo. On a book recipe the built-in book photo shows again — that photo cannot be switched off, only replaced by uploading another one |

An uploaded photo overrides any static book photo, using the same storage as
the coach panel. Replacing a dish or duplicating one does **not** carry the
photo over: it is a different dish, and a shared photo file would break when
either dish's photo changes.

Clients, **read-only** (demo/dev accounts always excluded):

| Tool | What it does |
| --- | --- |
| `get_user_overview` | Total/new/active/inactive, setup completion, days planned/completed, menu vs off-menu, adherence, consistency, planner usage |
| `list_clients` | Searchable (name/email/referral code/Instagram/phone), paginated; own referral code, who referred them, required phone, Instagram if shared, setup, subscription status/plan, recent adherence |
| `get_client_summary` | One client: referral code/attribution, required phone, Instagram if shared, targets, subscription, planner, adherence |
| `get_client_days` | Day-by-day slots, recipe snapshots, off-menu logs, actual vs target |
| `get_client_progress` | Adherence in 7-day buckets + planner usage |
| `get_menu_analytics` | Real picks by tab/category, most/least, unique/repeat clients, off-menu by slot |
| `clients_needing_attention` | Transparent flags with evidence: no setup, inactive N days, repeated incomplete days, repeated large calorie variance |

Coupons (our database, never Stripe promo codes; free access with no card,
never burns the 7-day trial):

| Tool | What it does |
| --- | --- |
| `list_coupons` | Codes, free duration, limits, window, active, redemption count |
| `create_coupon` | New code worth N days/months/years or a lifetime free; confirm with Diana first |
| `update_coupon` / `deactivate_coupon` | Edit limits/window, or stop new redemptions (grants are never revoked) |
| `list_coupon_redemptions` | Who redeemed what, free-until or lifetime |

Everfit bundle membership (free Sazon while the client's Everfit
subscription is active; normally automatic via Stripe/Zapier signals —
these tools are the roster view and the manual overrides):

| Tool | What it does |
| --- | --- |
| `list_bundle_members` | Who has bundle access: status, access on/off, period end, source, linked vs pending registration |
| `grant_bundle_access` | Manually give bundle access by email (links at registration if they have no account yet) |
| `revoke_bundle_access` | Manually end bundle access by email; the normal paywall returns ($21 Sparkd Sazón App / $99 Sparkd Society), account and data stay |

48 tools total. Plus server instructions, resources (`sazon://coach/guide`,
`sazon://coach/schema`) and prompts (`update_the_menu`,
`import_recipe_batch`, `weekly_client_check`).

### Rules the server enforces (not just the prompt)

- **Everything Diana creates goes on the menu automatically** (Jake,
  2026-12-13), at the top of its category, newest first — MCP, coach panel,
  Menu > My Recipes and Save as my recipe from her logger are all the one
  global `CoachRecipe`. Drafts are only explicit (`create_recipe_draft`,
  `duplicate_recipe`, `publish=false`, `import_recipes draft=true`, the
  panel's draft button), partial, or held back by an incomplete label with
  the missing fields named; a held-back dish publishes itself when
  `update_food` completes the label. Clients' own My Recipes stay private.
  The coach is recognised by role only (`COACH_EMAILS`, case-insensitive,
  applied at register/login/boot/any authenticated request); no email is
  in code. An explicit `reorder_menu` overrides new-at-top for that tab.
- `replace_recipe` and `update_menu` **preview by default** and write
  nothing until called again with `dryRun=false`; applying re-validates from
  scratch, and if there is a problem the menu does not half-change. A replace
  keeps the old dish as a draft, never carries its photo over, leaves
  day-plan snapshots exactly as clients chose them, and does not repoint
  grocery planners at a different dish — planner selections of the old dish
  show as no longer on the menu, and their count is in the preview. A
  cross-tab replace cannot carry a menu position; that is a problem to fix,
  not a silent move, unless `keepMenuPosition=false` is explicit.
- The only permanent delete is a non-book draft (`delete_draft_recipe`).
  Taking a live dish off the menu unpublishes or replaces it; days clients
  already planned keep their own snapshot either way, and no client record
  is rewritten.
- Ingredients must resolve to active database foods with a
  protein/carb/fat/fixed tag. **Recipe macros are computed server-side** —
  hand-typed recipe totals are not accepted, and a photo is added with a
  photo tool, not as a recipe field.
- Photo format is decided by the file's actual bytes, never its filename or
  a declared type. URL fetching is not arbitrary: direct public HTTPS images
  only, with the SSRF checks above. A signed upload URL is bound to one coach
  and one recipe, expires in 15 minutes, accepts one successful upload, and
  the coach is re-checked when it is used — treat the URL like a password
  until then, and never post it anywhere.
- Stripe price IDs and secrets are not MCP tools. Changing a price ID stays
  in the coach panel's Billing section, and keys/environment variables stay
  with Jake.
- Client tools cannot change targets, plans, logs, subscriptions or
  accounts. Ranges are capped at 92 days; lists are paginated.
- Referral codes are attribution only (who brought whom, entered optionally
  at signup; no rewards — coupons are the separate coach tool above). Phone is required at signup
  (legacy accounts may still lack one); Instagram appears only when the
  client chose to share it. Marketing text opt-in and email opt-out status
  is shown too — only opted-in clients may get marketing texts. Both appear only in these
  coach tools — no client endpoint exposes another client, and a client's
  own auth response never names their referrer.
- Client data never exposed by these tools: passwords/hashes, auth or push tokens, Stripe customer /
  subscription / price IDs, receipts, device IDs, location. Subscription is
  status + plan (Sparkd Sazón App / Sparkd Society) + period end only.
- Every tool call is audit-logged (coach, token id, tool, read/write,
  success, target record id, duration — **no arguments or client payloads**),
  kept 365 days.

### Label macros: lookup first, ask last

Claude checks the app, then `lookup_branded_food` (Open Food Facts, plus
USDA branded when `USDA_FDC_API_KEY` is set), and a meal screenshot goes
through `add_recipe_from_screenshot` in one call. Only when a label is
truly not found does Diana get asked — and if she only knows the calories,
`allowIncomplete=true` with the serving drafts the recipe honestly:
missing macros flagged (never estimated or back-solved from totals),
printed totals stored, publishing blocked until `update_food` completes
the label. To complete a branded food Diana gives Claude either:

- the label values — calories, protein, **total carbohydrate (not net
  carbs)** and fat per serving, and what one serving is (for example 1 bun,
  or 100 g); fiber, sugar, sodium and barcode are welcome but optional; or
- a clear photo of the nutrition label for Claude to read.

Claude must not estimate macros from a similar food, work them backwards
from calories, or send Diana to the control panel (the panel has no food
creation anyway). If anything is missing, the tool error names everything
still needed in one go, so Claude asks once — and an unreadable value on a
label photo is a question for Diana, not a guess.

Real labels are kept as given. A high-fiber low-carb label often disagrees
with the usual 4/4/9 math because of fiber, sugar alcohols and rounding, so
that is a warning, not a rejection — the label wins. Only impossible or
obvious-typo values (macros weighing more than the serving, calories wildly
far from the macros) are refused, with the numbers named so Diana can check
the label. Same honesty for packages: if Diana does not know the pack size,
the ingredient still works in recipes and groceries show exact amounts; a
package is never invented to make the list look tidier.

### Photo tips

- **JPEG, PNG or WebP, up to 4 MiB** for the signed-URL and from-URL paths
  (3 MiB decoded for base64), at most 10,000 px a side / 50 megapixels.
- **On the phone upload page HEIC is fine** (Safari decodes it and the page
  re-encodes to JPEG). HEIC/AVIF sent by curl/URL/base64 are refused, as are
  GIF and SVG. Convert to
  JPEG first — the error message carries the exact command, for example on
  macOS `sips -s format jpeg photo.heic --out photo.jpg`.
- About **1,600 px on the long side** is plenty for a recipe card. Nothing
  resizes, crops or re-encodes server-side, so a huge original is heavy on a
  phone (the tool warns over about 1.5 MB) and anything under about 600 px
  will look soft.
- **EXIF is not stripped.** The bytes are stored exactly as sent, so if a
  phone photo carries location or other EXIF metadata, it stays in the
  stored file. The recipe-photo route sits behind app login, but the clean
  habit is still to export or share the photo with location removed before
  uploading it.
- A wrong-format or too-big file does not burn a signed upload URL: fix the
  file and run the same `curl` again within its 15 minutes.

### Confirmations Diana should expect

- **New dishes:** no publish confirmation — a complete dish is already on
  the menu at the top. Claude reports where it landed, anything unmatched,
  warnings, similar live dishes and whether a photo is on it.
- **Replace:** Claude always shows the `replace_recipe` preview first (new
  dish, old dish, menu position, planner/day-plan impact, problems and
  warnings) and applies it only on her yes. The old dish stays as a draft.
- Bulk menu changes (`update_menu`) preview the same way. A coupon has no
  dry run, so Claude shows Diana the exact code, duration and limits and
  creates it only on her yes. A serving-size change to a food recipes use
  is blocked until she has seen the affected recipes, and Claude should ask
  before permanently deleting a draft.

### Honest limits that remain (tools say these too)

- **Claude still cannot pull attachment bytes out of a phone chat.** That is
  what the tap-to-upload link is for: one tap from Diana, pick the photo,
  done. Curl/URL/base64 remain for files a client can actually reach.
- No server-side image editing: no resize, crop, HEIC conversion or EXIF
  stripping (see Photo tips). A book photo cannot be removed, only
  overridden, and a book recipe cannot be deleted, only unpublished or
  replaced.
- Ambiguous ingredients, unknown labels and unknown pack sizes need Diana's
  answer, by design. The tools report the candidates or the missing values
  instead of guessing.
- Day plans snapshot their setup, but MCP adherence is computed against the
  client's **current** targets and meal counts (the tools say so);
  `targetsSource` (coach|calculated) is shown with the setup.
- There is no event log: menu views, clicks, swaps/clears and scaling fit at
  pick time are **not tracked**. A "pick" is a recipe snapshot still on a day
  plan in the range.
- Planner/grocery is current state only (one planner per client: 1/3/7-day
  horizon, selections with portion counts, checked items). No history.
- No weight/activity/health tracking (Planner replaced Progress); optional
  macro-calculator body stats may sit on a profile, and the MCP never reads
  them.

## Tokens (Jake)

Run where `MONGODB_URI` points at the right database:

```bash
cd backend
npm run mcp:token -- create --email <diana's coach email> --name "Diana Claude"
npm run mcp:token -- list   --email <diana's coach email>
npm run mcp:token -- revoke --id <token id from list>
npm run mcp:token -- revoke --email <diana's coach email> --all
```

The plaintext token prints **once**; only its SHA-256 hash is stored. Give it
to Diana over a private channel, never commit it or paste it into a chat log
you don't control. A token only works while its user is an active coach —
demoting/deactivating her account or revoking the token stops it on the next
request. Client app logins (JWTs) are never accepted here, and this token is
not accepted by the app API. `--expires-days 365` is available if wanted.

Optional env hardening (see `.env.example`): `MCP_ALLOWED_HOSTS`
(DNS-rebinding protection), `MCP_RATE_LIMIT_PER_MINUTE` (default 300/IP),
`MCP_EXCLUDED_CLIENT_EMAILS` (extra dev accounts to hide from insights).

## Connect Diana's Claude (once deployed)

Production URL will be:

```
https://<backend-host>/mcp
```

It must be public HTTPS on port 443 — Claude's custom connectors call from
Anthropic's cloud, not from Diana's laptop, so a private/localhost server
cannot be a claude.ai connector.

### claude.ai / Claude Desktop (the normal route for Diana)

1. In Claude: **Customize → Connectors → Add → Add custom connector**.
   (Team/Enterprise: an Owner adds it under Organization settings →
   Connectors first. Free plans get one custom connector; Pro/Max and up
   are fine.)
2. Name: `Spark'd Sazon`. MCP server URL: `https://<backend-host>/mcp`.
3. Authentication: choose **API key** if the dialog offers it, paste Diana's
   token, and under **Send as** pick **Authorization: Bearer** (Claude adds
   the `Bearer ` prefix, so enter the token alone).
   If the dialog has no API key option: choose **No sign-in** and add a
   **Request header** (sometimes under Advanced): name `Authorization`,
   value `Bearer <token>` — here the word `Bearer` and one space ARE part
   of the value. "No sign-in" only skips OAuth; the header still
   authenticates every request, and the server rejects anyone without it.
4. Save, then in a chat open **+ → Connectors**, turn Spark'd Sazon on, and
   ask: "Show me the current menus." That first `get_menu` is the smoke test.

Auth settings can't be edited after saving — to rotate a token, remove the
connector and add it again with the new token.

### Claude Code

```bash
export SAZON_MCP_TOKEN='<diana or jake coach token>'
claude mcp add --transport http sparkd-sazon https://<backend-host>/mcp \
  --header 'Authorization: Bearer ${SAZON_MCP_TOKEN}'
claude mcp list
```

## Local development (Jake)

```bash
cd backend
# .env with a local MONGODB_URI; seed demo data and a coach if needed
npm run seed:sazon-dev
npm run mcp:token -- create --email <coach email> --name "local"
npm start                      # MCP at http://localhost:8000/mcp
```

Claude Code can use that local HTTP URL the same way as above. The stdio
entry is the other local option:

```bash
MONGODB_URI=<local uri> SAZON_MCP_TOKEN=<token> npm run mcp:stdio
```

**Stdio is for Jake's testing only.** It needs database credentials on the
machine, and those never go to a coach's laptop. Diana always uses the
remote HTTPS endpoint with her coach token.

Tests (real SDK client over HTTP + stdio, local Mongo, own throwaway DB):

```bash
SAZON_TEST_MONGODB_URI=mongodb://127.0.0.1:27099/sazon-test npm test
```

## Fewer permission prompts (one-time, Diana)

Every tool carries MCP annotations (read-only / destructive / idempotent /
open-world, human titles) and the essential guide is inline in the server
instructions, so Claude never needs a separate guide read to start. The
client still owns the prompts — the server cannot bypass them. One time in
Claude: **Customize → Connectors → Spark'd Sazon → Tool permissions**, set
**Read-only tools** to **Always allow**. Routine writes can also be set to
Always allow if she wants; keep `delete_draft_recipe`, `archive_food` and
`remove_recipe_photo` on Needs approval. Anything left on Needs approval
still prompts per call, and a paused thread needs her Allow tap.

## Example prompts for Diana

Diana does not need tool names. These are things she can literally say,
filling in the brackets:

Add a recipe, photo included:

- "Add this as a Lunch / Dinners draft: Korean BBQ chicken sliders —
  [ingredients with amounts, and the instructions]. The photo is [this file /
  this direct image link]. Match the ingredients by name, tell me about
  anything unmatched, ambiguous or similar to a dish I already have instead
  of guessing, upload the photo yourself, then show me the draft and its
  macros. Don't publish until I say go."
- "Show me the current breakfast menu, and what's still in drafts."
- "Add these three dinners: … Show me the dry-run macros and warnings first,
  import them as drafts, and don't publish until I say go."
- "Reorder breakfasts so the egg dishes come first, then show me the tab the
  way clients see it."
- "Check my drafts — which ones are missing instructions or a photo, and how
  does each scale for a 1,800-calorie client?"

A new branded ingredient (calories alone will get a question back — see
Label macros above):

- "The buns I use aren't in there. Add the H-E-B low-carb bun — here's a
  photo of the nutrition label. One serving is 1 bun, they come [how many]
  to a pack, and they're in the bread aisle. Use total carbs, not net carbs.
  If anything on the label is unreadable, ask me instead of estimating it,
  then use that bun in the sliders."
- "That label changed: [food] is now [calories, protein, total carbs and fat
  per serving]. Correct it and tell me which of my recipes use it."
- "I don't use [food] anymore and nothing is made with it — archive it."

Replace or rework a dish:

- "Yes, the Korean BBQ chicken sliders replace the BBQ Chicken Sliders that
  are live now. Preview the swap first — same menu position, what happens
  to clients who planned or grocery-listed the old one, and any problems —
  and only make the change when I say yes. Keep the old one as a draft."
- "Make me a draft copy of [live dish] so I can rework it without touching
  the one clients see. I'll give you a new photo for the copy."
- "Delete that abandoned [name] draft for good. Confirm with me first, and
  tell me if it turns out to be live or a book recipe instead."

Clients — the weekly check:

- "Weekly check: how did my clients do this week? Who was active, adherence,
  menu vs off-menu, who has gone quiet or never finished setup (with the
  evidence), and which dishes got picked most and least."
- "How is Ana doing over the last month — days completed, adherence trend,
  and is she using the planner?"
- "Who's on the app tier vs Sparkd Society, and whose subscription is past due?"

Coupons:

- "Make a coupon: code [CODE], one month free, first 20 people only, one per
  person. Show me the exact details and confirm with me before you create
  it."
- "Which coupons are active, who has redeemed them, and when does their free
  time run out?"

## Privacy note before launch

These tools disclose client names, emails, referral attribution, any
phone number and any Instagram handle the client shared, targets, meal plans, logs,
planner and subscription status to Diana **through Claude/Anthropic**. The
app's privacy/onboarding copy should say plainly that her coach can see this
data, including through the AI tools she uses to run the program, before
real clients are on it. There is no health/HealthKit data in this product,
so no health-data consent flag is involved.

## Remaining steps (not done here)

1. Deploy the backend on a public HTTPS host (port 443) with the production
   database; set `MCP_ALLOWED_HOSTS` to that host.
2. Create Diana's real coach account (role `coach`), then her MCP token.
3. Add the custom connector in her Claude (plan check: one connector on
   Free, Owner-added on Team/Enterprise) and run the `get_menu` smoke test.
4. Privacy/onboarding copy covering coach + AI-tool disclosure (above).
5. Optional later, only if needed: OAuth instead of a fixed token (worth it
   if there are ever several coaches), an event log for views/swaps/fit, and
   planner history. None of those exist today and the tools don't fake them.

## Sources checked (2026-12-10)

- Anthropic, add a connector that isn't in the directory (custom connectors,
  API key / request headers, plans):
  https://claude.com/docs/connectors/custom/add-unlisted
- Anthropic support, custom connectors using remote MCP (public HTTPS 443,
  called from Anthropic's cloud):
  https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
- Claude Code MCP docs (`claude mcp add --transport http`, headers):
  https://code.claude.com/docs/en/mcp?usecase=brainstorming
