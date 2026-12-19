/**
 * Spark'd Sazon coach MCP server (official @modelcontextprotocol/sdk).
 *
 * Diana's Claude uses this to (1) run the menus — see them, add/update
 * recipes, put dishes on or take them off, reorder — and (2) read what her
 * clients are doing. Menu writes go through the app's own service layer;
 * client tools are read-only. One server instance is built per authenticated
 * coach (per HTTP request in stateless mode, once for stdio), so a tool can
 * never act for anyone but the token's coach.
 */
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { z } = require('zod');
const recipes = require('./recipes');
const foods = require('./foods');
const photos = require('./photos');
const insights = require('./insights');
const foodLookup = require('./foodLookup');
const ingredientsSvc = require('../services/sazon/ingredients');
const coupons = require('../services/couponService');
const bundleSvc = require('../services/bundleService');
const { toToolError, errorPayload, ToolError } = require('./errors');
const { audit } = require('./audit');

const GUIDE = `# Spark'd Sazon coach guide

Diana is the coach. Clients enter their own daily macro targets and how many
breakfasts / lunches / dinners / snacks they eat, then pick recipes from
three tabs: **Breakfasts**, **Lunch / Dinners** (lunch + dinner recipes
together), **Snacks**. The app scales the chosen recipe to that meal's share
of the client's day and redistributes the rest across the meals left. Food
logged off-menu deducts from the same day.

**You can do the whole menu job here.** Foods, ingredients, recipes, photos,
publishing, replacing a live dish, coupons and client insights are all MCP
tools. Never send Diana to the coach control panel for routine menu work,
and never tell her something cannot be added: if a tool refuses, its error
names the next tool or the one fact to ask her for. The only panel-only
things are the Stripe App-only/program price IDs, the Everfit bundle
price/product IDs and secrets — those stay with
Diana/Jake in the panel; say so plainly if asked, everything else is yours.

## Menus
- A recipe is ON the menu when published; drafts are invisible to clients.
- Everything Diana creates goes on the menu automatically, at the top of its
  category (newest first), unless she explicitly asks for a draft or an
  ingredient label is still incomplete. An incomplete dish names the missing
  fields and publishes itself when update_food completes the label. Never
  ask for a publish yes on a normal creation.
- get_menu shows each tab in exact client order, drafts separated.
- Removing a dish = unpublish_recipe / update_menu (kept as a draft, planned
  days keep their snapshot). Swapping a new dish in for a live one =
  replace_recipe. A draft Diana truly wants gone = delete_draft_recipe
  (published and starting-menu book recipes are refused, with the reason).
- reorder_menu sets client order for a tab. The best-fit badge clients see
  is computed per client from scaling fit, independent of menu order.
- Bulk changes: update_menu previews by default (dryRun=true) — show Diana
  the preview, then apply with dryRun=false only when she agrees. Same for
  replace_recipe: preview first, apply only on her yes.

## Foods and ingredients
- Search first, always: search_foods / search_ingredients. Never invent a
  foodId, and never reuse a close-but-different food (raw vs cooked, another
  brand) without Diana's OK — the macros differ.
- Not in the database? lookup_branded_food FIRST (barcode or brand+name: app,
  then Open Food Facts / USDA). A complete match needs only Diana's quick yes,
  then create it inline in add_recipe or with create_ingredient. Only ask her
  for label values (calories, protein, TOTAL carbs, fat per serving) or a
  label photo when lookup truly finds nothing — and if she only knows the
  calories, allowIncomplete=true with the serving keeps the draft moving:
  missing macros are flagged, never estimated, and publishing is blocked
  until update_food completes the label. Never back-solve macros from
  calories or totals, never send her to the panel.
- update_food corrects a label in place (seeded foods too; a serving-size
  change that would rescale recipes asks for confirmation first).
  archive_food retires a coach-added food nothing uses.
- Packages: only a pack Diana actually knows ("8 buns a pack" is enough —
  packages [{unitsPerPackage: 8}]). No known package = exact-amount
  groceries, flagged and publishable — never invent a pack. Alcohol
  ingredients are always fixed.

## Recipes
- Categories: breakfast, lunch, dinner, snack. A Lunch & Dinner dish sets
  eligibleCategories ["lunch","dinner"] and can fill either slot, scaled to it.
- Ingredients are real foods, an amount in that food's servingUnit, and a
  tag: protein / carb / fat (the ingredient the scaler may move to hit that
  macro) or fixed (produce/toppings as written; seasonings and liquids only scale sublinearly with the portion, alcohol never). Tag the main protein,
  main carb and main fat so scaling can hit all three macros.
- Macros are always computed by the server from the food database. Never
  send totals; the schemas reject them.
- Scalable ingredients move 0.25x-3x Diana's base amount.
- Fastest path: add_recipe takes ingredients by foodId OR by name and puts a
  complete recipe on the menu in one call (publish=false only when Diana
  explicitly wants a draft), returning anything unresolved (with candidates
  and the next tool per ingredient) and similar existing dishes. Batch work:
  import_recipes (complete dishes publish, idempotent by externalId,
  draft=true only on purpose). create_recipe_draft and duplicate_recipe are
  the explicit draft tools.

## Photos
Pick the path by where the image is:
0. Diana is on her phone (the usual case): create_recipe_photo_upload_link
   and send her the link in one short line — tap, pick photo, done, iPhone
   HEIC fine, no login. get_recipe_photo_status checks afterwards.
1. A file where you can run shell commands (Claude Code, Cowork, a script):
   create_recipe_photo_upload_url, then run the exact curl it returns.
2. A direct public https link to the image file: upload_recipe_photo_from_url.
3. Bytes a client can attach for you, small images only:
   upload_recipe_photo_base64. Never try to type out a photo as base64.
JPEG/PNG/WebP; errors give the resize/convert command (phone HEIC needs
converting). A coach upload overrides a book photo; remove_recipe_photo
takes an upload off (a book photo then shows again — replace, do not try to
switch it off).

## Full workflow — photo + meal screenshot (one call)
Diana sends a recipe photo and a tracker screenshot: read the lines exactly
as shown ({name, brand, amount, unit, calories}) plus the printed totals and
call add_recipe_from_screenshot ONCE. It matches app foods, looks up branded
labels, creates what is missing, flags variance/incomplete labels instead of
stopping, and returns a photo upload link and one question. Send the link,
mention any flag in one line, ask that one question. Never ask for a label
when lookup or the screenshot can carry it. Photo only (bag + plate on a
scale): read brand/product/flavor, package size, front-of-pack claims and
the scale yourself; same one call with source="photo", packaged single
item = snack. Do not interrogate Diana about anything readable in the
photo; a complete dish is already on the menu at the top, so one question max and never a publish yes.

## Full workflow — "add this recipe" (photo, branded food, similar live dish)
1. add_recipe with ingredients by name. Unmatched ingredient? search_foods
   with other wording; genuinely missing -> lookup_branded_food, then
   add_recipe again with the label inline. Only ask Diana if lookup finds
   nothing (allowIncomplete keeps it moving). Ambiguous (raw/cooked, brands)? Ask her which, use that foodId.
2. Photo: on her phone, create_recipe_photo_upload_link and send the link;
   a file you can reach, create_recipe_photo_upload_url + curl.
3. The complete dish is already on the menu at the top of its category. A
   similar live dish flagged, and Diana wants only one? unpublish_recipe the
   old one, or replace_recipe (dryRun preview first) if position matters.

## Clients (read-only)
- Summaries first (get_user_overview, list_clients), then one client
  (get_client_summary / get_client_days / get_client_progress).
- Targets are not snapshotted per day: adherence is against CURRENT targets.
- No event log exists: menu views, clicks, swaps and fit-at-pick are not
  tracked, and tools say so instead of estimating. There is also no revenue
  or subscription-money report here (status/plan per client only) and no
  referral leaderboard (attribution shows per client) — do not estimate them.
- Planner/grocery usage is current state only (one planner per client,
  no history). Insights read meals and setup only; optional macro-calculator body stats may be stored on a profile but are never read here.
- clients_needing_attention is plain record checks with evidence, not a
  health judgement. Present it that way.
- Client data is Diana's business data: do not repeat it anywhere else.

## Everfit bundle membership
- Diana's Everfit members get Sazon free while their Everfit subscription
  is active; Stripe (or a Zapier signal) flips it automatically by email.
  list_bundle_members shows who has it, who is pending registration, and
  where each record came from.
- grant_bundle_access / revoke_bundle_access are the manual overrides for
  exceptions (a member who paid outside Stripe, a refund). Confirm with
  Diana before revoking. The Everfit bundle price/product IDs themselves
  are panel-only, like the Sazon Stripe price IDs.

## Example flow — "add three dinners"
1. get_menu (lunch_dinners) to see what is already on.
2. add_recipe per dish (or import_recipes dryRun=true for a batch); resolve
   unmatched ingredients with search_foods / create_ingredient, asking Diana
   only for a label or a choice you cannot make for her.
3. Upload each photo yourself (signed URL + curl by default).
4. They are on the menu already, newest first; tell her where they landed.`;


const SCHEMA_DOC = {
  categories: ['breakfast', 'lunch', 'dinner', 'snack'],
  clientTabs: { breakfasts: ['breakfast'], lunch_dinners: ['lunch', 'dinner'], snacks: ['snack'] },
  ingredientTags: {
    protein: 'scaler moves this to hit the protein budget',
    carb: 'scaler moves this to hit the carb budget',
    fat: 'scaler moves this to hit the fat budget',
    fixed: 'as written, except seasonings/liquids scale sublinearly with the portion (alcohol never)',
  },
  recipe: {
    name: 'string, required',
    description: 'string, optional',
    category: 'breakfast | lunch | dinner | snack',
    prepTimeMinutes: 'integer 0-1440, optional',
    cookTimeMinutes: 'integer 0-1440, optional',
    instructions: 'string[], optional',
    ingredients: [{ foodId: 'from search_foods', amount: 'positive, in the food servingUnit', tag: 'protein|carb|fat|fixed' }],
    notAccepted: ['macros/totals (server-computed)', 'status (complete creations publish at the top automatically; explicit draft tools exist)', 'photo fields on the recipe (use the photo tools: create_recipe_photo_upload_url, upload_recipe_photo_from_url, upload_recipe_photo_base64)'],
    byName: 'add_recipe also accepts ingredients as {name, amount, unit?, tag} and resolves them; unresolved ones come back with candidates and the next tool',
  },
  food: {
    name: 'string, required', brand: 'string, optional',
    label: 'calories, protein, carbs (TOTAL, not net), fat, servingSize, servingUnit — all from Diana\'s label; missing values error with what to ask her, never estimate',
    optional: ['fiber', 'sugar', 'sodium', 'servingNote', 'category', 'barcode', 'aliases'],
    catalog: 'create_ingredient also takes aisle/state/defaultRole/conversions/packages/purchase; a package can be just {unitsPerPackage: 8}',
  },
  photos: 'JPEG/PNG/WebP. File + shell: create_recipe_photo_upload_url then curl. Public https image: upload_recipe_photo_from_url. Small attached bytes: upload_recipe_photo_base64. remove_recipe_photo removes an upload.',
  lifecycle: 'replace_recipe (dryRun first) swaps a draft in for a live dish; duplicate_recipe copies as a draft; delete_draft_recipe deletes a draft for good (not published/book recipes); archive_food retires an unused coach food. Stripe price IDs/secrets are the only panel-only settings.',
  ranges: `Insight ranges are YYYY-MM-DD, max ${insights.MAX_RANGE_DAYS} days; defaults are stated per tool.`,
};

const category = z.enum(['breakfast', 'lunch', 'dinner', 'snack']);
const tab = z.enum(['breakfasts', 'lunch_dinners', 'snacks']);
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const range = {
  startDate: dateStr.optional().describe('YYYY-MM-DD, inclusive'),
  endDate: dateStr.optional().describe('YYYY-MM-DD, inclusive (default today UTC)'),
};
const externalId = z.string().trim().min(1).max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'letters, numbers, . _ : -')
  .describe('Stable ID from Diana\'s source list, e.g. "diana-2026:salmon-bowl". Makes imports idempotent.');

const ingredient = z.strictObject({
  foodId: z.string().min(1).describe('Real foodId from search_foods'),
  amount: z.number().positive().max(10000).describe('Base amount in the food\'s servingUnit'),
  tag: z.enum(['protein', 'carb', 'fat', 'fixed']),
});
const recipeFields = {
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).optional(),
  category,
  eligibleCategories: z.array(category).min(1).max(4).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  alcohol: z.boolean().optional(),
  prepTimeMinutes: z.number().int().min(0).max(1440).optional(),
  cookTimeMinutes: z.number().int().min(0).max(1440).optional(),
  instructions: z.array(z.string().max(1000)).max(50).optional(),
  servingsMade: z.number().positive().max(1000).nullable().optional(),
  servingDefinition: z.string().max(300).nullable().optional().describe('What one serving is, e.g. "2 sliders"'),
  ingredients: z.array(ingredient).min(1).max(50),
};
const recipeSchema = z.strictObject(recipeFields)
  .describe('No macros, status or photo fields — macros are server-computed, complete creations publish at the top automatically, photos use the photo tools (create_recipe_photo_upload_url etc.).');
const targets = z.strictObject({
  calories: z.number().positive(), protein: z.number().positive(),
  carbs: z.number().positive(), fat: z.number().positive(),
});
const mealCounts = z.strictObject({
  breakfast: z.number().int().min(0).max(4), lunch: z.number().int().min(0).max(4),
  dinner: z.number().int().min(0).max(4), snack: z.number().int().min(0).max(4),
});
const id = (what) => z.string().min(1).describe(what);

// Label numbers are deliberately OPTIONAL in zod: foods.js then returns one
// friendly error naming everything missing and telling Claude to ask Diana
// for the label, instead of a generic schema rejection.
const labelNumber = (what) => z.number().optional().describe(what);
const foodFields = {
  name: z.string().trim().min(1).max(200).describe('Food name as Diana calls it, e.g. "Low-Carb Burger Buns"'),
  brand: z.string().max(120).optional().describe('Brand if branded, e.g. "H-E-B"'),
  aliases: z.array(z.string().max(120)).max(20).optional(),
  calories: labelNumber('Label calories per serving'),
  protein: labelNumber('Label protein grams per serving'),
  carbs: labelNumber('Label TOTAL carbohydrate grams per serving (not net carbs)'),
  fat: labelNumber('Label fat grams per serving'),
  fiber: labelNumber('Label fiber grams per serving, if known'),
  sugar: labelNumber('Label sugar grams per serving, if known'),
  sodium: labelNumber('Label sodium mg per serving, if known'),
  servingSize: labelNumber('One serving, e.g. 1 (bun) or 100 (g)'),
  servingUnit: z.string().max(40).optional().describe('Serving unit: g, ml, or a count like bun/slice/egg'),
  servingNote: z.string().max(300).optional(),
  category: z.string().max(80).optional(),
  barcode: z.string().max(30).optional().describe('UPC/EAN if Diana has it; optional'),
  allowIncomplete: z.boolean().optional().describe('Only after lookup_branded_food found nothing and Diana wants to keep moving: known values + serving, rest flagged missing, publishing blocked'),
};
const foodSchema = z.strictObject(foodFields)
  .describe('Diana\'s label. If calories/protein/carbs/fat/serving are missing the tool tells you exactly what to ask her — never estimate them.');
const foodPatchSchema = z.strictObject({
  ...foodFields, name: foodFields.name.optional(),
}).describe('Only the fields to correct.');

// Shopping catalog, shared by create_ingredient and upsert_ingredient_catalog.
// Package type/label are optional for create_ingredient ("8 to a pack" is
// {unitsPerPackage: 8}); the raw upsert keeps requiring them.
const packageList = (packageIdentity) => z.array(z.strictObject({
    type: packageIdentity, label: packageIdentity, brand: z.string().nullable().optional(), form: z.string().nullable().optional(),
    netGrams: z.number().positive().nullable().optional(), netMl: z.number().positive().nullable().optional(),
    unitsPerPackage: z.number().positive().nullable().optional(), unitLabel: z.string().nullable().optional(),
    serving: z.string().nullable().optional(), isDefault: z.boolean().optional(),
    basis: z.enum(['verified', 'typical-us']).optional(), sourceUrl: z.string().nullable().optional(),
    verifiedDate: z.string().nullable().optional(), confidence: z.enum(['high', 'medium', 'low']).optional(),
  })).max(10).optional()
    .describe('Only a pack Diana actually knows; leave out for exact-amount groceries. Never invent one.');
const catalogFields = (packageIdentity) => ({
  aisle: z.string().max(60).optional(), state: z.string().max(40).optional(),
  defaultRole: z.enum(['protein', 'carb', 'fat', 'fixed']).optional(),
  nutritionSource: z.string().max(200).optional(),
  confidence: z.enum(['high', 'medium', 'low']).optional(),
  note: z.string().max(500).optional(),
  pantryStaple: z.boolean().optional(), groceryExclude: z.boolean().optional(), alcohol: z.boolean().optional(),
  conversions: z.array(z.strictObject({
    unit: z.string(), gramsPerUnit: z.number().positive().nullable().optional(),
    mlPerUnit: z.number().positive().nullable().optional(), edibleNote: z.string().optional(),
    source: z.string().optional(), confidence: z.enum(['high', 'medium', 'low']).optional(),
  })).max(20).optional(),
  packages: packageList(packageIdentity),
  purchase: z.strictObject({ foodId: z.string(), cookedYield: z.number().positive(), note: z.string().optional() }).nullable().optional(),
});

const namedIngredient = z.strictObject({
  foodId: z.string().min(1).optional().describe('Real foodId from search_foods, if you have it'),
  name: z.string().trim().min(1).max(200).optional().describe('Ingredient name as Diana wrote it, if no foodId'),
  amount: z.number().describe('Base amount for one serving, in the food\'s servingUnit'),
  unit: z.string().max(40).optional().describe('Unit the amount is in, if not sure it is the servingUnit — a mismatch is reported, never silently converted'),
  tag: z.enum(['protein', 'carb', 'fat', 'fixed']),
  food: foodSchema.optional().describe('Inline label for a food not in the app yet (from lookup_branded_food or Diana) — created in this same call'),
  packages: packageList(z.string().optional()).describe('Real store pack if known, e.g. [{unitsPerPackage: 8}]'),
});
const addRecipeSchema = z.strictObject({
  ...recipeFields, ingredients: z.array(namedIngredient).min(1).max(50),
}).describe('No macros/status/photo fields. Ingredients by foodId or by name.');

const patchSchema = z.strictObject({
  name: recipeFields.name.optional(),
  description: recipeFields.description,
  category: category.optional(),
  eligibleCategories: recipeFields.eligibleCategories,
  tags: recipeFields.tags,
  alcohol: recipeFields.alcohol,
  prepTimeMinutes: recipeFields.prepTimeMinutes,
  cookTimeMinutes: recipeFields.cookTimeMinutes,
  instructions: recipeFields.instructions,
  servingsMade: recipeFields.servingsMade,
  servingDefinition: recipeFields.servingDefinition,
  ingredients: z.array(namedIngredient).min(1).max(50).optional()
    .describe('Full replacement ingredient list, by foodId, name, or inline food'),
  ingredientPackages: z.array(z.strictObject({
    foodId: z.string().min(1).optional(), name: z.string().max(200).optional(),
    packages: packageList(z.string().optional()),
  })).max(20).optional().describe('Fix store packs without resending the recipe'),
}).describe('Only the fields to change. Status changes use publish/unpublish.');

const screenshotIngredient = z.strictObject({
  name: z.string().trim().min(1).max(200).describe('As the screenshot names it'),
  brand: z.string().max(120).optional(),
  amount: z.number().positive().max(10000),
  unit: z.string().max(40).describe('g, ml, bun, slice… as shown'),
  calories: z.number().min(0).optional().describe('Item calories from the screenshot'),
  note: z.string().max(120).optional().describe('As shown, e.g. "cooked" — decides raw vs cooked'),
  packageQuantity: z.string().max(60).optional().describe('Package size read in the photo, e.g. "5 oz (142 g)"'),
  labelClaims: z.string().max(200).optional().describe('Front-of-pack text as read, e.g. "<1g total carbohydrate per serving; gluten free" — stored, never turned into invented macros'),
  barcode: z.string().max(30).optional(),
  tag: z.enum(['protein', 'carb', 'fat', 'fixed']).optional().describe('Only if obvious; otherwise the server tags the biggest contributors, counts fixed'),
});

function createMcpServer(auth, { transport = 'http' } = {}) {
  const server = new McpServer(
    { name: 'sparkd-sazon-coach', version: '1.0.0' },
    {
      instructions:
        // The essential guide, inline on purpose: Claude must never need a
        // separate resource read (and its permission prompt) to start work.
        'Spark\'d Sazon coach tools for Diana. Everything you need is here — do not read the coach guide resource first.\n'
        + 'Menus: clients enter daily macro targets and meal counts, then pick from Breakfasts, Lunch / Dinners '
        + '(lunch+dinner together), Snacks; the app scales a recipe to that meal\'s share. Published = on the menu, '
        + 'draft = invisible. get_menu shows exact client order. You can do the whole menu job here — foods, '
        + 'recipes, photos, publish/replace/delete drafts, coupons, client insights. Never send Diana to the '
        + 'control panel (only Stripe price IDs/secrets live there).\n'
        + 'Diana sends a recipe photo + meal screenshot: read the screenshot and call add_recipe_from_screenshot '
        + 'ONCE with the lines exactly as shown ({name, brand, amount, unit, calories}) and the printed totals. '
        + 'The server matches app foods, looks up branded labels, creates what is missing, flags any variance or '
        + 'incomplete label instead of stopping, and returns a photo upload link. Send her that link in one short '
        + 'line, then ask its oneQuestion only if there is one (a complete dish is already on the menu at the top). Never ask her for a label '
        + 'when lookup or the screenshot can carry it. Photo only (a bag and a plate on a scale): read the brand, '
        + 'product and flavor, package size (packageQuantity, e.g. "5 oz (142 g)"), front-of-pack claims '
        + '(labelClaims) and the scale reading yourself, then the same ONE call with source="photo" — a packaged '
        + 'single item is a snack, scale amount in grams. Do not interrogate Diana about anything readable in the '
        + 'photo, and do not ask for the back label first: the server looks the product up, drafts it incomplete '
        + 'if no exact label exists (a close flavor/brand is never substituted), and returns the photo link plus '
        + 'one question only if something is missing. A complete dish publishes at the top automatically.\n'
        + 'Other recipes: add_recipe by ingredient name, missing foods inline as the ingredient\'s food. For a '
        + 'branded food not in the app, lookup_branded_food first (barcode or brand+name) and show the match for a '
        + 'quick yes; only ask Diana for label values/photo if truly not found, and if she only knows calories use '
        + 'allowIncomplete=true with the serving so the draft continues (publishing stays blocked, naming what is '
        + 'missing). Never estimate macros or back-solve them from calories or totals. Carbs are TOTAL, not net. '
        + 'Tag the main protein/carb/fat; counts like a bun are fixed. Recipe macros are server-computed — never send totals.\n'
        + 'Edit by name: update_recipe / publish_recipe / unpublish_recipe / delete_draft_recipe / photo tools '
        + 'all take name instead of recipeId; ambiguity comes back as a short list. Partial edits cover serving, '
        + 'category, instructions, times, ingredients and store packs. Complete creations go on the menu '
        + 'automatically at the top of their category (explicit drafts and incomplete labels excepted); '
        + 'replace_recipe and update_menu still preview first (dryRun), old dishes stay drafts, planned days '
        + 'keep snapshots. Packages only when actually known.\n'
        + 'Photos: Diana is usually on her phone — create_recipe_photo_upload_link and send her the link (tap, '
        + 'pick photo, done; iPhone HEIC fine). Curl (create_recipe_photo_upload_url), public https URL and small '
        + 'base64 remain for files you can reach yourself. get_recipe_photo_status checks.\n'
        + 'Clients are read-only, summaries first. Adherence is vs current targets; views/clicks/swaps and revenue '
        + 'are not tracked — never estimate them. clients_needing_attention is record checks with evidence, not a '
        + 'health judgement. Client data is Diana\'s business data; do not repeat it elsewhere. Keep replies short: '
        + 'what you did, the link if any, one question if needed.',
    }
  );

  // Honest per-tool hints so Claude can auto-allow reads and only prompt
  // where it matters. Reads: read-only + idempotent. Writes below are the
  // ones a rerun cannot double-apply; open-world = reaches the internet.
  // Destructive (delete draft, archive food, remove photo) is set per tool.
  const IDEMPOTENT_WRITES = new Set([
    'create_food', 'create_ingredient', 'update_food', 'archive_food',
    'upsert_ingredient_catalog', 'update_recipe', 'publish_recipe',
    'unpublish_recipe', 'reorder_menu', 'update_menu', 'import_recipes',
    'remove_recipe_photo', 'upload_recipe_photo_base64',
    'update_coupon', 'deactivate_coupon', 'grant_bundle_access', 'revoke_bundle_access',
  ]);
  const OPEN_WORLD = new Set(['lookup_branded_food', 'add_recipe_from_screenshot', 'upload_recipe_photo_from_url']);
  const tool = (name, kind, config, fn) => {
    server.registerTool(name, {
      ...config,
      annotations: {
        title: config.title,
        readOnlyHint: kind === 'read',
        destructiveHint: false,
        idempotentHint: kind === 'read' || IDEMPOTENT_WRITES.has(name),
        openWorldHint: OPEN_WORLD.has(name),
        ...(config.annotations || {}),
      },
    }, async (args = {}) => {
      const started = Date.now();
      try {
        const result = await fn(args || {});
        audit({ auth, tool: name, kind, ok: true, durationMs: Date.now() - started, args, transport });
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        const toolErr = err instanceof ToolError ? err : toToolError(err);
        audit({
          auth, tool: name, kind, ok: false, errorCode: toolErr?.code || 'internal',
          durationMs: Date.now() - started, args, transport,
        });
        if (!toolErr) console.error(`[mcp] ${name} failed:`, err?.message);
        const payload = toolErr
          ? errorPayload(toolErr)
          : { error: { code: 'internal', message: 'Something went wrong on the Sazon server. Nothing was changed by this call; try again or tell Jake.' } };
        return { isError: true, content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
      }
    });
  };

  const recipeRef = {
    recipeId: id('Recipe id').optional(),
    name: z.string().max(200).optional().describe('Or the dish name as Diana calls it — a clear match resolves, ambiguity lists options'),
  };

  // ── Menus & recipes ────────────────────────────────────────────────────────
  tool('get_menu', 'read', {
    title: 'Show the menus',
    description: 'The client menus in exact client order: all three tabs (Breakfasts, Lunch / Dinners, Snacks) or one. Published dishes on the menu, drafts separated. Start any menu change here.',
    inputSchema: { tab: tab.optional() },
  }, (a) => recipes.getMenu(a));

  tool('search_foods', 'read', {
    title: 'Search the food database',
    description: 'Real foods in the app by name/brand. Search first; never invent a foodId or reuse a close-but-different food. Branded item missing? lookup_branded_food, then create it inline — do not ask Diana for a label first.',
    inputSchema: { query: z.string().max(200).optional(), limit: z.number().int().min(1).max(50).optional() },
  }, (a) => recipes.searchFoods(a));

  tool('get_food', 'read', {
    title: 'Get one food',
    description: 'One food database record by foodId, with serving unit and macros.',
    inputSchema: { foodId: id('foodId from search_foods') },
  }, (a) => recipes.getFood(a));

  tool('list_recipes', 'read', {
    title: 'List recipes',
    description: 'Recipes filtered by status/category/name, compact rows with server-computed base macros.',
    inputSchema: {
      status: z.enum(['draft', 'published']).optional(), category: category.optional(),
      query: z.string().max(200).optional(), limit: z.number().int().min(1).max(200).optional(),
    },
  }, (a) => recipes.listRecipes(a));

  tool('get_recipe', 'read', {
    title: 'Get one recipe',
    description: 'Full recipe: ingredients with tags, instructions, server-computed macros, menu status.',
    inputSchema: { ...recipeRef },
  }, (a) => recipes.getRecipe(a));

  tool('validate_recipe', 'read', {
    title: 'Validate a recipe',
    description: 'Check an unsaved recipe end to end (real foods, category, tags) and preview how it scales for sample targets. Writes nothing.',
    inputSchema: { recipe: recipeSchema, targets: targets.optional(), mealCounts: mealCounts.optional() },
  }, (a) => recipes.validateRecipe(a));

  tool('create_recipe_draft', 'write', {
    title: 'Create a recipe draft',
    description: 'Create ONE EXPLICIT draft, invisible to clients — only when Diana asks for a draft (add_recipe publishes a complete dish automatically). Optional externalId makes it idempotent.',
    inputSchema: { recipe: recipeSchema, externalId: externalId.optional() },
  }, (a) => recipes.createRecipeDraft(auth.coachId, a));

  tool('update_recipe', 'write', {
    title: 'Update a recipe',
    description: 'Partial edit by id or name: serving, category, instructions, times, ingredients (foodId/name/inline food), store packs. Status untouched; a published edit is live for future picks.',
    inputSchema: { ...recipeRef, patch: patchSchema },
  }, (a) => {
    if (!Object.keys(a.patch || {}).length) {
      throw new ToolError('invalid_input', 'patch is empty — give at least one field to change.', { field: 'patch' });
    }
    return recipes.updateRecipe(auth.coachId, a);
  });

  tool('preview_recipe_scaling', 'read', {
    title: 'Preview scaling',
    description: 'How a recipe (existing or inline) scales to a meal budget for given daily targets and meal counts, with fit. Defaults: 1800 kcal / 150P / 170C / 58F, 1/1/1/1 meals.',
    inputSchema: {
      recipeId: id('Existing recipe id').optional(), recipe: recipeSchema.optional(),
      targets: targets.optional(), mealCounts: mealCounts.optional(), slotType: category.optional(),
    },
  }, (a) => recipes.previewScaling(a));

  tool('publish_recipe', 'write', {
    title: 'Put a dish on the menu',
    description: 'Publish a draft after re-validating its foods, at the top of its category. Normal complete creations are already published.',
    inputSchema: { ...recipeRef },
  }, (a) => recipes.publishRecipe(a));

  tool('unpublish_recipe', 'write', {
    title: 'Take a dish off the menu',
    description: 'Remove one recipe from the client menu. Kept as a draft; planned days keep their snapshot. Swapping in a new dish instead: replace_recipe. A draft gone for good: delete_draft_recipe.',
    inputSchema: { ...recipeRef },
  }, (a) => recipes.unpublishRecipe(a));

  tool('reorder_menu', 'write', {
    title: 'Reorder a menu tab',
    description: 'Set client order for one tab, overriding new-at-top for that tab. Listed published recipes go first in the given order; unlisted ones keep their relative order after. Returns the tab as clients now see it.',
    inputSchema: { tab, recipeIds: z.array(id('Published recipe id in this tab')).min(1).max(200) },
  }, (a) => recipes.reorderMenu(a));

  tool('update_menu', 'write', {
    title: 'Bulk menu update (preview first)',
    description: 'Put several dishes on and/or take several off the menu in one change. dryRun defaults to TRUE: show Diana the preview first, then call with dryRun=false when she agrees. If any recipe has a problem, nothing is applied.',
    inputSchema: {
      publishRecipeIds: z.array(id('Recipe id')).max(100).optional(),
      unpublishRecipeIds: z.array(id('Recipe id')).max(100).optional(),
      dryRun: z.boolean().default(true),
    },
  }, (a) => recipes.updateMenu(a));

  tool('import_recipes', 'write', {
    title: 'Import a batch of recipes',
    description: 'Bulk import, idempotent by externalId, per-item success/error. Complete dishes go straight on the menu, newest first; an incomplete label drafts that dish until completed; draft=true keeps the batch off the menu on purpose. dryRun=true validates and writes nothing.',
    inputSchema: {
      recipes: z.array(z.strictObject({ externalId, recipe: recipeSchema })).min(1).max(50),
      dryRun: z.boolean().default(false),
      draft: z.boolean().default(false).describe('True only when Diana explicitly wants the batch kept as drafts'),
    },
  }, (a) => recipes.importRecipes(auth.coachId, a));


  tool('search_ingredients', 'read', {
    title: 'Search canonical ingredients and packages',
    description: 'Foods with their catalog metadata: aisle, raw/cooked state, default macro role, culinary conversions, retail packages (verified vs typical US), purchase form, and whether groceries would be grams-only.',
    inputSchema: { query: z.string().max(200).optional() },
  }, async (a) => ({ ingredients: await ingredientsSvc.searchIngredients(a.query || '') }));

  tool('validate_ingredient_completeness', 'read', {
    title: 'Check ingredient shopping completeness',
    description: 'For foodIds, what is missing before publishing shops well: no catalog row or no retail package (grams-only). Writes nothing.',
    inputSchema: { foodIds: z.array(id('foodId')).min(1).max(100) },
  }, (a) => ingredientsSvc.validateCompleteness(a.foodIds));

  tool('upsert_ingredient_catalog', 'write', {
    title: 'Create/update ingredient catalog metadata',
    description: 'Coach-only catalog metadata for an EXISTING food: aisle, state, default role, conversions (per ingredient, with confidence), retail packages (label verified packages with sourceUrl; typical US packages must say so), purchase form and cooked yield. Never invent a package — leave packages empty for grams-only.',
    inputSchema: {
      foodId: id('Existing foodId from search_foods'),
      ...catalogFields(z.string()),
    },
  }, (a) => ingredientsSvc.upsertIngredientCatalog(a));


  // ── Foods, ingredients, photos, lifecycle (the whole job, no panel) ─────
  tool('create_food', 'write', {
    title: 'Add a food from Diana\'s label',
    description: 'Add a branded food from a label (lookup_branded_food first). Calories/protein/TOTAL carbs/fat per serving; duplicates return the existing food. Lookup empty and only calories known? allowIncomplete=true with the serving — flagged, never estimated.',
    inputSchema: foodFields,
  }, (a) => foods.createFood(auth.coachId, a));

  tool('update_food', 'write', {
    title: 'Correct a food label',
    description: 'Correct a food in place, foodId preserved (seeded foods too — Diana\'s current label wins). Nutrition corrections are live for future picks and the affected recipes are reported; planned days keep their snapshot. A servingSize/servingUnit change that would rescale recipes is refused until Diana has seen the list and you retry with confirmServingChange=true.',
    inputSchema: {
      foodId: id('foodId from search_foods'), patch: foodPatchSchema,
      confirmServingChange: z.boolean().optional(),
    },
  }, (a) => foods.updateFood(a));

  tool('create_ingredient', 'write', {
    title: 'Add a food + its shopping catalog in one call',
    description: 'One call: existing foodId or a new label, plus shopping catalog and real pack ({unitsPerPackage: 8} is enough). Lookup first; never invent a pack or macros.',
    inputSchema: {
      foodId: id('Existing foodId from search_foods').optional(),
      food: foodSchema.optional(),
      catalog: z.strictObject(catalogFields(z.string().optional())).optional(),
    },
  }, (a) => foods.createIngredient(auth.coachId, a));

  tool('archive_food', 'write', {
    title: 'Archive an unused coach food',
    description: 'Retire a coach-added food nothing uses (not deleted; re-adding the same label brings it back). Refused while a recipe or purchase form uses it, and seeded foods cannot be archived — correct them with update_food or leave them unused.',
    annotations: { destructiveHint: true },
    inputSchema: { foodId: id('foodId from search_foods') },
  }, (a) => foods.archiveFood(a));

  tool('add_recipe', 'write', {
    title: 'Add a recipe by ingredient name or foodId',
    description: 'Add a recipe in one call: ingredients by foodId, name, or inline food label for missing items (pack included). A complete dish goes straight on everyone\'s menu at the top of its category; publish=false only for an explicit draft; an incomplete label drafts it until completed. Unresolved items come back with candidates; similar dishes flagged.',
    inputSchema: {
      recipe: addRecipeSchema, externalId: externalId.optional(),
      publish: z.boolean().optional().describe('Leave out for the automatic menu publish; false only when Diana explicitly wants a draft'), allowPartial: z.boolean().default(false),
    },
  }, (a) => recipes.addRecipe(auth.coachId, a));

  tool('replace_recipe', 'write', {
    title: 'Replace a live dish with a new one',
    description: 'Diana\'s "yes, replace it" in one tool: publish the new dish, take the old one off the menu (kept as a draft, never deleted), by default in the old dish\'s menu position. dryRun defaults to TRUE — show Diana the preview (both dishes, position, client impact, problems) and apply with dryRun=false only when she agrees. Planned days keep the old snapshot; the photo is not carried over, so upload the new dish\'s photo first.',
    inputSchema: {
      newRecipeId: id('Draft (or live) recipe that goes on'),
      oldRecipeId: id('Live recipe that comes off'),
      dryRun: z.boolean().default(true), keepMenuPosition: z.boolean().default(true),
    },
  }, (a) => recipes.replaceRecipe(a));

  tool('duplicate_recipe', 'write', {
    title: 'Duplicate a recipe as a draft',
    description: 'Draft copy of any recipe — the safe way to rework a live dish. Content copied whole; status, menu position, externalId and photo are not (upload a photo for the copy). Edit with update_recipe, then publish_recipe or replace_recipe.',
    inputSchema: {
      recipeId: id('Recipe id').optional(),
      recipeName: z.string().max(200).optional().describe('Or the dish name'),
      name: z.string().trim().min(1).max(120).optional().describe('Name for the copy'),
    },
  }, (a) => recipes.duplicateRecipe(auth.coachId, a));

  tool('delete_draft_recipe', 'write', {
    title: 'Delete a draft recipe for good',
    description: 'Permanently delete a DRAFT Diana wants gone — confirm with her first, this cannot be undone. Published recipes are refused (unpublish or replace_recipe first), and starting-menu book recipes cannot be deleted (the seed would re-create them; unpublish is permanent). Planned-day snapshots are untouched.',
    annotations: { destructiveHint: true },
    inputSchema: { ...recipeRef },
  }, (a) => recipes.deleteDraftRecipe(a));

  tool('create_recipe_photo_upload_url', 'write', {
    title: 'Get a one-time photo upload URL (curl the file)',
    description: 'File you can shell to: one-time 15-minute signed URL plus exact curl. Diana on her phone instead? create_recipe_photo_upload_link.',
    inputSchema: { recipeId: id('Recipe id') },
  }, (a) => photos.createPhotoUploadUrl(auth.coachId, a));

  tool('upload_recipe_photo_from_url', 'write', {
    title: 'Upload a recipe photo from a public https URL',
    description: 'When the photo already lives at a direct public https link to the image file itself (not a page, share link, or private network — those are refused). JPEG/PNG/WebP, size-capped; if it fails, download the photo where you are and use create_recipe_photo_upload_url + curl.',
    inputSchema: { recipeId: id('Recipe id'), url: z.string().max(2048).describe('Direct public https image URL') },
  }, (a) => photos.uploadRecipePhotoFromUrl(auth.coachId, a));

  tool('upload_recipe_photo_base64', 'write', {
    title: 'Upload a small recipe photo as base64',
    description: 'Small images only, for a client that can attach the bytes for you: exactly one of base64 or dataUrl. Never try to type out a photo as base64 — a file goes through create_recipe_photo_upload_url + curl, a public link through upload_recipe_photo_from_url.',
    inputSchema: {
      recipeId: id('Recipe id'),
      base64: z.string().optional(), dataUrl: z.string().optional(),
      filename: z.string().max(255).optional().describe('Label only; format is decided by the bytes'),
    },
  }, (a) => photos.uploadRecipePhotoBase64(auth.coachId, a));

  tool('remove_recipe_photo', 'write', {
    title: 'Remove a recipe\'s uploaded photo',
    description: 'Remove Diana\'s uploaded photo. Idempotent and honest: a starting-menu book photo cannot be switched off, so removing an upload from a book recipe shows the book photo again — upload a replacement to override it.',
    annotations: { destructiveHint: true },
    inputSchema: { ...recipeRef },
  }, async (a) => photos.removeRecipePhoto(auth.coachId,
    { recipeId: String((await recipes.findRecipe(a))._id) }));

  tool('lookup_branded_food', 'read', {
    title: 'Look up a branded food label',
    description: 'App database first, then Open Food Facts and USDA branded labels, by barcode or brand+name. Writes nothing. Show Diana a complete match for a quick yes, then create it inline; only ask for a label if truly not found.',
    inputSchema: {
      query: z.string().max(200).optional().describe('Product name, e.g. "low carb burger buns"'),
      brand: z.string().max(120).optional(),
      barcode: z.string().max(30).optional(),
      limit: z.number().int().min(1).max(10).optional(),
    },
  }, (a) => foodLookup.lookupBrandedFood(a));

  tool('add_recipe_from_screenshot', 'write', {
    title: 'Add a recipe from a meal screenshot',
    description: 'ONE call when Diana sends a tracker screenshot OR just a product/plate photo (read brand, product, flavor, package size, front-of-pack claims and the scale yourself; source="photo", packaged single item = snack): lines exactly as shown plus printed totals. Server matches app foods, looks up branded labels, creates missing foods/packs, keeps item calories, flags variance or incomplete macros instead of stopping, puts a complete dish on the menu at the top (incomplete or missing-line dishes draft honestly) and returns a photo upload link. Never ask for a label first.',
    inputSchema: {
      name: z.string().trim().min(1).max(120).describe('Dish name (from Diana or the photo, e.g. "Korean BBQ Chicken Sliders")'),
      category,
      eligibleCategories: recipeFields.eligibleCategories,
      description: recipeFields.description,
      instructions: recipeFields.instructions,
      prepTimeMinutes: recipeFields.prepTimeMinutes,
      cookTimeMinutes: recipeFields.cookTimeMinutes,
      servingsMade: recipeFields.servingsMade,
      servingDefinition: recipeFields.servingDefinition,
      ingredients: z.array(screenshotIngredient).min(1).max(50),
      printedTotals: z.strictObject({
        calories: z.number().min(0).optional(), protein: z.number().min(0).optional(),
        carbs: z.number().min(0).optional(), fat: z.number().min(0).optional(),
      }).optional().describe('Totals printed on the screenshot, stored and reconciled — never used to invent per-item macros'),
      externalId: externalId.optional(),
      tags: recipeFields.tags,
      source: z.enum(['screenshot', 'photo']).optional().describe('"photo" when Diana sent only a product/plate photo'),
    },
  }, (a) => recipes.addRecipeFromScreenshot(auth.coachId, a));

  tool('create_recipe_photo_upload_link', 'write', {
    title: 'Get a tap-to-upload photo link for Diana',
    description: 'The phone path: a one-time, one-hour link to a simple page — Diana taps it, picks the recipe photo, done. No login, iPhone HEIC fine. Send it in one short line.',
    inputSchema: { ...recipeRef },
  }, async (a) => photos.createPhotoUploadLink(auth.coachId,
    { recipeId: String((await recipes.findRecipe(a))._id) }));

  tool('get_recipe_photo_status', 'read', {
    title: 'Check a recipe photo',
    description: 'Whether the photo is on the recipe, and whether an upload link is still open.',
    inputSchema: { ...recipeRef },
  }, async (a) => photos.recipePhotoStatus(
    { recipeId: String((await recipes.findRecipe(a))._id) }));

  // ── Clients, read-only ─────────────────────────────────────────────────────
  tool('get_user_overview', 'read', {
    title: 'Client overview',
    description: 'All clients in a range (default last 7 days): total/new/active/inactive, setup completion, days planned/completed, menu vs off-menu, adherence vs current targets, consistency, planner usage. Demo accounts excluded.',
    inputSchema: { ...range },
  }, (a) => insights.getUserOverview(a));

  tool('list_clients', 'read', {
    title: 'List clients',
    description: 'Searchable, paginated clients (default last 28 days of recent stats): name, email, own referral code, who referred them, required phone and Instagram handle if shared, setup, subscription status/plan, recent adherence.',
    inputSchema: {
      ...range,
      query: z.string().max(200).optional().describe('Name, email, referral code, Instagram handle or phone contains'),
      setupStatus: z.enum(['complete', 'missing']).optional(),
      includeDeactivated: z.boolean().optional(),
      page: z.number().int().min(1).max(1000).optional(),
      pageSize: z.number().int().min(1).max(100).optional(),
    },
  }, (a) => insights.listClients(a));

  tool('get_client_summary', 'read', {
    title: 'One client, summarized',
    description: 'One client (default last 28 days): referral code/attribution, required phone, Instagram if shared, targets/setup, subscription, planner, active/planned/completed days, menu vs off-menu, adherence vs current targets.',
    inputSchema: { clientId: id('Client id from list_clients'), ...range },
  }, (a) => insights.getClientSummary(a));

  tool('get_client_days', 'read', {
    title: 'One client, day by day',
    description: 'Day-by-day ledger (default last 7 days): slots, recipe snapshots, off-menu logs, actual vs current target and remaining. Only days with activity. Swaps are not tracked.',
    inputSchema: { clientId: id('Client id from list_clients'), ...range },
  }, (a) => insights.getClientDays(a));

  tool('get_client_progress', 'read', {
    title: 'One client: adherence progress',
    description: 'Meal-adherence progress in 7-day buckets plus planner usage (default last 28 days). Insights read meals and setup only; optional macro-calculator body stats may be stored on a profile but are never read here.',
    inputSchema: { clientId: id('Client id from list_clients'), ...range },
  }, (a) => insights.getClientProgress(a));

  tool('get_menu_analytics', 'read', {
    title: 'What clients pick',
    description: 'Real picks still on day plans (default last 28 days): by tab/category, most/least picked, unique and repeat clients, off-menu logs by slot. Views/clicks/swaps/fit-at-pick are not tracked and are labeled unavailable.',
    inputSchema: { ...range },
  }, (a) => insights.getMenuAnalytics(a));

  tool('clients_needing_attention', 'read', {
    title: 'Clients needing attention',
    description: 'Transparent record checks with evidence (default last 28 days): no setup, inactive N days, repeated incomplete days, repeated large calorie variance on completed days. No score, no health judgement.',
    inputSchema: {
      ...range,
      inactiveDays: z.number().int().min(1).max(92).optional(),
      minIncompleteDays: z.number().int().min(1).max(92).optional(),
      variancePercent: z.number().min(1).max(200).optional(),
      minVarianceDays: z.number().int().min(1).max(92).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
  }, (a) => insights.clientsNeedingAttention(a));

  // ── Coupons (ours, in-app free time — never Stripe promotion codes) ─────
  tool('list_coupons', 'read', {
    title: 'List coupons',
    description: 'Diana\'s in-app coupon codes: free duration, limits, window, active, redemption count. Coupons grant free access with no card and never burn the 7-day Stripe trial.',
    inputSchema: {},
  }, async () => ({ coupons: await coupons.listCoupons() }));

  tool('create_coupon', 'write', {
    title: 'Create a coupon',
    description: 'Create an in-app coupon worth N days/months/years, or a lifetime, free (durationAmount omitted for lifetime). Confirm code, duration and limits with Diana first. maxRedemptions omitted = unlimited; perUserLimit defaults to 1; newUsersOnly = no prior subscription or coupon.',
    inputSchema: {
      code: z.string().trim().min(3).max(40),
      description: z.string().max(500).optional(),
      durationAmount: z.number().int().min(1).max(120).optional(),
      durationUnit: z.enum(['days', 'months', 'years', 'lifetime']),
      maxRedemptions: z.number().int().min(1).nullable().optional(),
      perUserLimit: z.number().int().min(1).max(100).optional(),
      validFrom: z.string().optional().describe('ISO date/time'),
      validUntil: z.string().optional().describe('ISO date/time'),
      newUsersOnly: z.boolean().optional(),
      active: z.boolean().optional(),
    },
  }, (a) => coupons.createCoupon(auth.coachId, a));

  tool('update_coupon', 'write', {
    title: 'Update a coupon',
    description: 'Change a coupon\'s description, duration, limits, window or active flag (code itself is identity and cannot change). Existing grants are never altered.',
    inputSchema: {
      couponId: id('Coupon id from list_coupons'),
      description: z.string().max(500).optional(),
      durationAmount: z.number().int().min(1).max(120).optional(),
      durationUnit: z.enum(['days', 'months', 'years', 'lifetime']).optional(),
      maxRedemptions: z.number().int().min(1).nullable().optional(),
      perUserLimit: z.number().int().min(1).max(100).optional(),
      validFrom: z.string().nullable().optional(),
      validUntil: z.string().nullable().optional(),
      newUsersOnly: z.boolean().optional(),
      active: z.boolean().optional(),
    },
  }, ({ couponId, ...a }) => coupons.updateCoupon(couponId, a));

  tool('deactivate_coupon', 'write', {
    title: 'Deactivate a coupon',
    description: 'Stop new redemptions of a coupon. Free time already granted is never revoked.',
    inputSchema: { couponId: id('Coupon id from list_coupons') },
  }, (a) => coupons.deactivateCoupon(a.couponId));

  tool('list_coupon_redemptions', 'read', {
    title: 'Coupon redemptions',
    description: 'Who redeemed coupons (one coupon, or all): client, code, when, free-until (or lifetime), source.',
    inputSchema: { couponId: id('Coupon id from list_coupons').optional() },
  }, async (a) => ({ redemptions: await coupons.listRedemptions(a.couponId) }));

  // ── Everfit bundle membership (free while the Everfit sub is active) ────
  tool('list_bundle_members', 'read', {
    title: 'List Everfit bundle members',
    description: 'Clients whose Sazon access comes from Diana\'s Everfit membership: email, bundle status, whether access is on, period end, source (stripe_webhook / zapier / manual), and whether the Sazon account is linked yet (pending = they pay in Everfit but have not registered in Sazon).',
    inputSchema: {},
  }, async () => ({ members: await bundleSvc.listMembers() }));

  tool('grant_bundle_access', 'write', {
    title: 'Grant bundle access by email',
    description: 'Manually give an Everfit bundle client free Sazon access by email (works before they register — it links when they sign up with that email). Use for fixes and exceptions; normally Stripe/Zapier signals do this automatically. A later Stripe signal can still correct it.',
    inputSchema: { email: z.string().trim().email() },
  }, (a) => bundleSvc.grantBundle(a.email));

  tool('revoke_bundle_access', 'write', {
    title: 'Revoke bundle access by email',
    description: 'Manually end an Everfit bundle client\'s free Sazon access by email, effective now. Their account and data stay; the normal paywall returns ($21/month App only or $99/month full program). Use when a membership ended outside Stripe (refund, comp dispute). Confirm with Diana first.',
    inputSchema: { email: z.string().trim().email() },
  }, (a) => bundleSvc.revokeBundle(a.email));

  // ── Resources & prompts ────────────────────────────────────────────────────
  server.registerResource('coach-guide', 'sazon://coach/guide', {
    title: 'Spark\'d Sazon coach guide',
    description: 'Menus, recipe rules, draft-first workflow, client-data limits.',
    mimeType: 'text/markdown',
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: GUIDE }] }));

  server.registerResource('coach-schema', 'sazon://coach/schema', {
    title: 'Recipe schema and categories',
    description: 'Categories, client tabs, ingredient tags, accepted and rejected fields.',
    mimeType: 'application/json',
  }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(SCHEMA_DOC, null, 2) }],
  }));

  const prompt = (name, config, text) => server.registerPrompt(name, config, async () => ({
    messages: [{ role: 'user', content: { type: 'text', text } }],
  }));

  prompt('update_the_menu', {
    title: 'Update the menu',
    description: 'Routine menu change, preview before applying.',
  }, 'Show me the current Spark\'d Sazon menus with get_menu first. Then make the change I describe: '
    + 'search_foods for every ingredient (never invent a foodId), create or import new dishes as drafts, '
    + 'preview the on/off change with update_menu dryRun=true, show me that preview, and only apply it '
    + 'when I say go. If a food is not in the database, ask me for its label and add it yourself with '
    + 'create_ingredient; upload photos yourself too (create_recipe_photo_upload_url + curl for a file). '
    + 'If a new dish takes a live dish\'s place, preview it with replace_recipe and only apply on my yes. '
    + 'Never send me to the control panel for menu work.');

  prompt('import_recipe_batch', {
    title: 'Import a batch of recipes',
    description: 'Batch import with a dry run; drafts only when asked.',
  }, 'I am going to paste recipes. For each one: pick the category, resolve every ingredient with '
    + 'search_foods (a missing food: ask me for the label, then create_ingredient — never estimate '
    + 'macros), tag the main protein/carb/fat and mark the rest fixed, and give it a stable '
    + 'externalId. Run import_recipes with dryRun=true first and show me server-computed macros, '
    + 'warnings and any ingredient you could not match. After I approve, import for real with draft=true '
    + 'upload any photos I gave you yourself (signed URL + curl by default), and do not publish ' + 'anything until I say so.');

  prompt('weekly_client_check', {
    title: 'Weekly client check',
    description: 'How clients did, who needs a nudge, what they picked.',
  }, 'Give me my weekly Spark\'d Sazon check: get_user_overview for the last 7 days, '
    + 'clients_needing_attention, and get_menu_analytics. Keep it plain: how many clients were active, '
    + 'adherence against current targets, who has gone quiet or never finished setup (with the evidence), '
    + 'and the most/least picked dishes. Do not estimate anything the tools say is not tracked, and do '
    + 'not turn the attention flags into health conclusions.');

  return server;
}

module.exports = { createMcpServer, GUIDE };
