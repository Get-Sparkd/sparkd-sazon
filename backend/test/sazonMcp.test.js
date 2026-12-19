/**
 * Coach MCP integration: a real @modelcontextprotocol/sdk client talking to
 * the stateless Streamable HTTP endpoint (plus a stdio smoke), against a
 * real local Mongo. Skipped unless SAZON_TEST_MONGODB_URI (or
 * SAZON_MCP_TEST_MONGODB_URI) is set, e.g.
 *   SAZON_TEST_MONGODB_URI=mongodb://127.0.0.1:27099/sazon-test npm test
 * Uses its OWN database (name + "-mcp") because the API test drops its DB
 * and node --test runs files in parallel. The DB is dropped at the start.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function testUri() {
  if (process.env.SAZON_MCP_TEST_MONGODB_URI) return process.env.SAZON_MCP_TEST_MONGODB_URI;
  const base = process.env.SAZON_TEST_MONGODB_URI;
  if (!base) return null;
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, '') || '/sazon-test'}-mcp`;
  return url.toString();
}
const URI = testUri();
const RANGE = { startDate: '2026-12-01', endDate: '2026-12-07' };

let server; let base; let mongoose; let client; let coachToken;
let coach; let ana; let bea; let bowlId; let secondId;

async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  return { isError: Boolean(res.isError), data: JSON.parse(res.content[0].text) };
}
async function ok(name, args) {
  const r = await call(name, args);
  assert.equal(r.isError, false, `${name}: ${JSON.stringify(r.data)}`);
  return r.data;
}

const bowl = {
  name: 'Bowl de Pollo', description: 'Test bowl', category: 'lunch',
  prepTimeMinutes: 10, cookTimeMinutes: 15, instructions: ['Cook', 'Plate'],
  ingredients: [
    { foodId: 't-chicken', amount: 150, tag: 'protein' },
    { foodId: 't-rice', amount: 150, tag: 'carb' },
    { foodId: 't-avo', amount: 50, tag: 'fat' },
    { foodId: 't-salsa', amount: 50, tag: 'fixed' },
  ],
};

before(async () => {
  if (!URI) return;
  mongoose = require('mongoose');
  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();

  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/mcp', require('../src/mcp/http'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/mcp`;

  const GetSparkdFood = require('../src/models/GetSparkdFood');
  await GetSparkdFood.create([
    { gsId: 't-chicken', name: 'Chicken Breast', calories: 136, protein: 28, carbs: 0, fat: 2.7, servingSize: 100, servingUnit: 'g', servingNote: 'cooked' },
    { gsId: 't-rice', name: 'Jasmine Rice', calories: 136, protein: 2.7, carbs: 30.7, fat: 0.3, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-avo', name: 'Avocado', calories: 160, protein: 2, carbs: 8, fat: 13.5, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-salsa', name: 'Salsa', calories: 36, protein: 1.5, carbs: 7, fat: 0.2, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-egg', name: 'Egg', calories: 143, protein: 13, carbs: 1, fat: 10, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-old', name: 'Retired Food', calories: 100, protein: 10, carbs: 10, fat: 1, servingSize: 100, servingUnit: 'g', isActive: false },
  ]);

  const User = require('../src/models/User');
  const mk = (email, extra) => User.create({
    tenantId: `tenant-${email}`, email, password: 'test-pass-1', ...extra,
  });
  coach = await mk('coach@test.example', { firstName: 'Diana', role: 'coach' });
  ana = await mk('ana@test.example', {
    firstName: 'Ana', role: 'client', lastDailyActiveDate: '2026-12-02',
    subscription: { status: 'active' },
  });
  bea = await mk('bea@test.example', { firstName: 'Bea', role: 'client' });
  await mk('client@sazon.local', { firstName: 'Demo', role: 'client', isDemoAccount: true });

  const UserProfile = require('../src/models/UserProfile');
  await UserProfile.create({
    userId: ana._id, tenantId: ana.tenantId, dailyCalories: 1800,
    macros: { protein: 150, carbs: 170, fat: 58 },
    mealPreferences: { breakfast: 1, lunch: 1, dinner: 1, snacks: 1 },
  });

  await require('../src/models/Subscription').create({
    userId: ana._id, tenantId: ana.tenantId, provider: 'stripe', plan: 'monthly',
    status: 'active', stripeCustomerId: 'cus_shouldnotleak',
    stripeSubscriptionId: 'sub_shouldnotleak', stripePriceId: 'price_shouldnotleak',
  });

  const { createCoachToken } = require('../src/mcp/auth');
  coachToken = (await createCoachToken(coach._id, { name: 'test' })).token;

  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
  client = new Client({ name: 'sazon-mcp-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base), {
    requestInit: { headers: { Authorization: `Bearer ${coachToken}` } },
  }));
});

after(async () => {
  if (client) await client.close().catch(() => {});
  if (server) await new Promise((r) => server.close(r));
  if (mongoose) await mongoose.connection.close();
});

const maybe = URI ? test : test.skip;

maybe('auth: missing, bad, client-role and revoked tokens are rejected', async () => {
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  };
  assert.equal((await fetch(base, init)).status, 401);
  assert.equal((await fetch(base, {
    ...init, headers: { ...init.headers, Authorization: 'Bearer sazon_mcp_nope' },
  })).status, 401);
  assert.equal((await fetch(base, {
    ...init, headers: { ...init.headers, Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.client.jwt' },
  })).status, 401);

  const { createCoachToken, hashToken } = require('../src/mcp/auth');
  await assert.rejects(() => createCoachToken(ana._id, {}), /coach/);

  // Even a token record forged straight into the DB for a client fails:
  // role is re-checked on every request.
  const CoachApiToken = require('../src/mcp/CoachApiToken');
  await CoachApiToken.create({
    coachId: ana._id, name: 'forged', tokenHash: hashToken('sazon_mcp_forgedclient'), prefix: 'sazon_mcp_forged',
  });
  assert.equal((await fetch(base, {
    ...init, headers: { ...init.headers, Authorization: 'Bearer sazon_mcp_forgedclient' },
  })).status, 401);

  const extra = await createCoachToken(coach._id, { name: 'to revoke' });
  await CoachApiToken.updateOne({ _id: extra.record._id }, { $set: { revokedAt: new Date() } });
  assert.equal((await fetch(base, {
    ...init, headers: { ...init.headers, Authorization: `Bearer ${extra.token}` },
  })).status, 401);

  // Only the hash is at rest.
  const stored = await CoachApiToken.findOne({ name: 'test' }).select('+tokenHash').lean();
  assert.equal(stored.tokenHash, hashToken(coachToken));
  assert.ok(!JSON.stringify(stored).includes(coachToken));
});

maybe('protocol: tools, resources, prompts, instructions', async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    'add_recipe', 'add_recipe_from_screenshot', 'archive_food', 'clients_needing_attention', 'create_coupon',
    'create_food', 'create_ingredient', 'create_recipe_draft', 'create_recipe_photo_upload_link',
    'create_recipe_photo_upload_url',
    'deactivate_coupon', 'delete_draft_recipe', 'duplicate_recipe', 'get_client_days',
    'get_client_progress', 'get_client_summary', 'get_food', 'get_menu',
    'get_menu_analytics', 'get_recipe', 'get_recipe_photo_status', 'get_user_overview', 'grant_bundle_access',
    'import_recipes', 'list_bundle_members', 'list_clients', 'list_coupon_redemptions', 'list_coupons',
    'list_recipes', 'lookup_branded_food',
    'preview_recipe_scaling', 'publish_recipe', 'remove_recipe_photo', 'reorder_menu',
    'replace_recipe', 'revoke_bundle_access', 'search_foods', 'search_ingredients', 'unpublish_recipe',
    'update_coupon', 'update_food', 'update_menu', 'update_recipe',
    'upload_recipe_photo_base64', 'upload_recipe_photo_from_url', 'upsert_ingredient_catalog', 'validate_ingredient_completeness',
    'validate_recipe',
  ]);
  // Only a draft can be deleted; no published/book/client delete tool exists.
  assert.deepEqual(names.filter((n) => n.includes('delete')), ['delete_draft_recipe']);
  const { resources } = await client.listResources();
  assert.deepEqual(resources.map((r) => r.uri).sort(), ['sazon://coach/guide', 'sazon://coach/schema']);
  const guide = await client.readResource({ uri: 'sazon://coach/guide' });
  assert.match(guide.contents[0].text, /Lunch \/ Dinners/);
  const { prompts } = await client.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name).sort(),
    ['import_recipe_batch', 'update_the_menu', 'weekly_client_check']);
  assert.match(client.getInstructions() || '', /automatically at the top/);
});

maybe('foods, validation errors, no hand-typed macros', async () => {
  const found = await ok('search_foods', { query: 'chicken' });
  assert.equal(found.foods[0].foodId, 't-chicken');
  assert.equal((await ok('get_food', { foodId: 't-chicken' })).servingUnit, 'g');

  const bad = await call('validate_recipe', {
    recipe: { ...bowl, ingredients: [{ foodId: 'invented', amount: 100, tag: 'protein' }] },
  });
  assert.equal(bad.isError, true);
  assert.equal(bad.data.error.code, 'invalid_input');
  assert.equal(bad.data.error.field, 'ingredients[0].foodId');

  const inactive = await call('validate_recipe', {
    recipe: { ...bowl, ingredients: [{ foodId: 't-old', amount: 100, tag: 'protein' }] },
  });
  assert.match(inactive.data.error.message, /inactive/);

  // Strict schema: totals/status/photo cannot even be sent.
  let rejected = false;
  try {
    const r = await call('create_recipe_draft', { recipe: { ...bowl, macros: { calories: 1 }, status: 'published' } });
    rejected = r.isError;
  } catch (_) { rejected = true; }
  assert.equal(rejected, true);

  const v = await ok('validate_recipe', { recipe: bowl });
  assert.equal(v.baseMacros.protein, 47.8); // computed from foods
  assert.ok(v.scalingPreview.fit);
});

maybe('explicit draft menu: create, publish, reorder, client order + badge', async () => {
  const created = await ok('create_recipe_draft', { recipe: bowl, externalId: 'test:bowl' });
  assert.equal(created.created, true);
  assert.equal(created.recipe.status, 'draft');
  assert.equal(created.recipe.macros.protein, 47.8);
  bowlId = created.recipe.id;

  const again = await ok('create_recipe_draft', { recipe: { ...bowl, name: 'Changed' }, externalId: 'test:bowl' });
  assert.equal(again.created, false);
  assert.equal(again.recipe.name, 'Bowl de Pollo'); // idempotent, never overwrites

  let menu = await ok('get_menu', { tab: 'lunch_dinners' });
  assert.equal(menu.tabs.lunch_dinners.onMenu.length, 0);
  assert.equal(menu.tabs.lunch_dinners.draftsOffMenu.length, 1);

  const second = await ok('create_recipe_draft', {
    // Dual-eligible: the client menu follows the resolved (lunch) slot, so
    // a dinner-only dish would rightly not be offered for lunch.
    recipe: { ...bowl, name: 'AAA Egg Bowl', category: 'dinner', eligibleCategories: ['lunch', 'dinner'],
      ingredients: [{ foodId: 't-egg', amount: 200, tag: 'protein' }, { foodId: 't-rice', amount: 100, tag: 'carb' }, { foodId: 't-avo', amount: 50, tag: 'fat' }] },
  });
  secondId = second.recipe.id;
  await ok('publish_recipe', { recipeId: bowlId });
  await ok('publish_recipe', { recipeId: secondId });

  // Alphabetical would put AAA first; Diana's order puts the bowl first.
  menu = await ok('reorder_menu', { tab: 'lunch_dinners', recipeIds: [bowlId, secondId] });
  assert.deepEqual(menu.tabs.lunch_dinners.onMenu.map((r) => r.id), [bowlId, secondId]);
  assert.deepEqual(menu.tabs.lunch_dinners.onMenu.map((r) => r.position), [1, 2]);

  const sazon = require('../src/services/sazon/sazonService');
  const clientMenu = await sazon.getMenu(ana._id, ana.tenantId,
    { tab: 'lunch_dinners', date: '2026-12-05' });
  assert.deepEqual(clientMenu.recipes.map((r) => r.id), [bowlId, secondId]);
  assert.equal(clientMenu.recipes.filter((r) => r.isBestFit).length, 1);

  const preview = await ok('preview_recipe_scaling', { recipeId: bowlId });
  assert.ok(preview.scaled.macros.calories > 0);
  const updated = await ok('update_recipe', { recipeId: bowlId, patch: { description: 'Updated' } });
  assert.equal(updated.recipe.status, 'published'); // edit never changes status
  assert.match(updated.note, /live/);
});

maybe('bulk import partial failure + idempotent rerun; menu preview then apply', async () => {
  const batch = [
    { externalId: 'test:snack', recipe: { name: 'Egg Snack', category: 'snack',
      ingredients: [{ foodId: 't-egg', amount: 100, tag: 'protein' }] } },
    { externalId: 'test:broken', recipe: { name: 'Broken', category: 'snack',
      ingredients: [{ foodId: 'nope', amount: 100, tag: 'protein' }] } },
  ];
  const dry = await ok('import_recipes', { recipes: batch, dryRun: true });
  assert.deepEqual([dry.summary.wouldPublish, dry.summary.errors], [1, 1]);
  assert.equal((await ok('list_recipes', { query: 'Egg Snack' })).total, 0);

  const first = await ok('import_recipes', { recipes: batch });
  assert.deepEqual([first.summary.createdPublished, first.summary.errors], [1, 1]);
  const snackId = first.results[0].recipeId;
  assert.equal(first.results[0].recipeStatus, 'published'); // complete import = menu

  const rerun = await ok('import_recipes', { recipes: batch });
  assert.deepEqual([rerun.summary.createdPublished, rerun.summary.existing, rerun.summary.errors], [0, 1, 1]);
  await ok('unpublish_recipe', { recipeId: snackId }); // bulk preview below needs a draft
  assert.equal((await ok('list_recipes', { query: 'Egg Snack' })).total, 1);

  const preview = await ok('update_menu', { publishRecipeIds: [snackId] }); // dryRun default
  assert.equal(preview.applied, false);
  assert.equal((await ok('get_recipe', { recipeId: snackId })).status, 'draft');
  const applied = await ok('update_menu', { publishRecipeIds: [snackId], dryRun: false });
  assert.equal(applied.applied, true);
  assert.equal(applied.menu.snacks.onMenu.length, 1);
});

maybe('unpublish preserves recipe and planned-day snapshots', async () => {
  const SazonDayPlan = require('../src/models/SazonDayPlan');
  const Meal = require('../src/models/Meal');
  const SazonPlanner = require('../src/models/SazonPlanner');
  const User = require('../src/models/User');
  const demo = await User.findOne({ email: 'client@sazon.local' }).lean();
  const snap = (slotId, recipeId, name, calories) => ({
    slotId, recipeId, name,
    macros: { calories, protein: 40, carbs: 40, fat: 15 }, ingredients: [], instructions: [],
  });
  await SazonDayPlan.create([
    { userId: ana._id, tenantId: ana.tenantId, date: '2026-12-01',
      selections: [snap('lunch-1', bowlId, 'Bowl de Pollo', 600)] },
    { userId: ana._id, tenantId: ana.tenantId, date: '2026-12-02',
      selections: [
        snap('breakfast-1', secondId, 'AAA Egg Bowl', 450),
        snap('lunch-1', bowlId, 'Bowl de Pollo', 450),
        snap('dinner-1', secondId, 'AAA Egg Bowl', 450),
        snap('snack-1', secondId, 'AAA Egg Bowl', 450),
      ] },
    // Demo data that must never appear in coach insights.
    { userId: demo._id, tenantId: demo.tenantId, date: '2026-12-01',
      selections: [snap('lunch-1', bowlId, 'Bowl de Pollo', 9999)] },
  ]);
  await Meal.create({
    userId: ana._id, tenantId: ana.tenantId, type: 'snack', quantity: 100,
    sazonDate: '2026-12-01', sazonSlotId: null,
    foodItem: { name: 'Off-menu bar', servingSize: 100, servingUnit: 'g', calories: 200, protein: 20, carbs: 20, fat: 5 },
  });
  await SazonPlanner.create({
    userId: ana._id, tenantId: ana.tenantId, days: 7,
    selections: [{ recipeId: bowlId, times: 3 }], checked: ['t-chicken', 't-rice'],
  });

  const off = await ok('unpublish_recipe', { recipeId: bowlId });
  assert.equal(off.recipe.status, 'draft');
  const plan = await SazonDayPlan.findOne({ userId: ana._id, date: '2026-12-01' }).lean();
  assert.equal(plan.selections[0].macros.calories, 600); // snapshot untouched
  assert.equal((await ok('get_recipe', { recipeId: bowlId })).name, 'Bowl de Pollo');
  await ok('publish_recipe', { recipeId: bowlId });
});

maybe('insights reconcile, demo excluded, bounds, pagination, no secrets', async () => {
  const overview = await ok('get_user_overview', RANGE);
  assert.equal(overview.clients.total, 2); // Ana + Bea, demo and coach excluded
  assert.equal(overview.clients.activeInRange, 1);
  assert.equal(overview.clients.setupComplete, 1);
  assert.equal(overview.days.recipePicks, 5);
  assert.equal(overview.days.offMenuLogs, 1);
  assert.equal(overview.planner.clientsWithPlannerPicks, 1);
  assert.equal(overview.planner.checkedGroceryItems, 2);
  assert.equal(overview.planner.totalPortions, 3);
  // Dec 1: 600 recipe + 200 logged = 800/1800; Dec 2: 1800/1800.
  assert.equal(overview.adherence.avgPercentOfTarget.calories, 72.2);
  assert.equal(overview.adherence.clientDaysWithin10PercentOfCalorieTarget, 1);

  const page = await ok('list_clients', { ...RANGE, page: 1, pageSize: 1 });
  assert.equal(page.pagination.total, 2);
  assert.equal(page.clients.length, 1);
  const searched = await ok('list_clients', { ...RANGE, query: 'ana@' });
  assert.equal(searched.clients[0].subscription.status, 'active');
  assert.equal(searched.clients[0].subscription.plan, 'monthly');

  const summary = await ok('get_client_summary', { clientId: String(ana._id), ...RANGE });
  assert.equal(summary.stats.activeDays, 2);
  assert.equal(summary.stats.plannedDays, 2);
  assert.equal(summary.stats.completedDays, 1);
  assert.equal(summary.planner.planner.horizonDays, 7);
  assert.equal(summary.planner.planner.selections[0].name, 'Bowl de Pollo');

  const days = await ok('get_client_days', { clientId: String(ana._id), ...RANGE });
  assert.equal(days.days[0].actual.calories, 800);
  assert.equal(days.days[0].offMenuLogs[0].name, 'Off-menu bar');
  assert.equal(days.days[1].completed, true);

  const progress = await ok('get_client_progress', { clientId: String(ana._id), ...RANGE });
  assert.equal(progress.weeklyBuckets[0].activeDays, 2);
  assert.match(progress.note, /calculator body stats .* never read here/);
  assert.equal(summary.setup.targetsSource, 'coach');
  assert.deepEqual(progress.planner.byHorizonDays, { 1: 0, 3: 0, 7: 1 });

  const analytics = await ok('get_menu_analytics', RANGE);
  assert.equal(analytics.totalPicks, 5); // demo pick excluded
  assert.equal(analytics.mostPicked[0].picks, 3);
  assert.equal(analytics.offMenuLogsBySlot.unassigned, 1);
  assert.match(analytics.unavailable.menuViewsAndClicks, /Not tracked/);
  assert.match(analytics.unavailable.poorFitAtPickTime, /Not recorded/);

  const attention = await ok('clients_needing_attention', { ...RANGE, inactiveDays: 3 });
  const beaFlags = attention.clients.find((c) => c.client.email === 'bea@test.example');
  assert.deepEqual(beaFlags.flags.map((f) => f.flag).sort(), ['inactive', 'no_setup']);

  const tooBig = await call('get_user_overview', { startDate: '2026-01-01', endDate: '2026-12-31' });
  assert.equal(tooBig.isError, true);
  assert.match(tooBig.data.error.message, /maximum is 92/);
  const demoClient = await call('get_client_summary', {
    clientId: String((await require('../src/models/User').findOne({ email: 'client@sazon.local' }).lean())._id),
  });
  assert.equal(demoClient.isError, true); // demo is not addressable either

  const blob = JSON.stringify([overview, page, summary, days, progress, analytics, attention]);
  for (const secret of ['password', 'tokenHash', 'refreshTokens', 'stripe', 'appleOriginal',
    'receipt', 'sazon_mcp_', 'test-pass', 'shouldnotleak', 'cus_', 'price_']) {
    assert.ok(!blob.toLowerCase().includes(secret.toLowerCase()), `leaked ${secret}`);
  }

  const { McpAuditLog } = require('../src/mcp/audit');
  // Audit writes are fire-and-forget; give the last ones a beat.
  await new Promise((r) => setTimeout(r, 200));
  const logs = await McpAuditLog.find({}).lean();
  assert.ok(logs.length >= 15);
  assert.ok(logs.some((l) => l.tool === 'get_client_summary' && l.kind === 'read'));
  assert.ok(logs.some((l) => l.tool === 'publish_recipe' && l.kind === 'write'));
  assert.ok(!JSON.stringify(logs).includes('ana@test.example')); // no payloads
});

maybe('stdio smoke: same server, local transport', async () => {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const stdio = new Client({ name: 'sazon-mcp-stdio-test', version: '1.0.0' });
  await stdio.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(__dirname, '..', 'src', 'mcp', 'stdio.js')],
    env: { ...process.env, MONGODB_URI: URI, SAZON_MCP_TOKEN: coachToken },
    stderr: 'pipe',
  }));
  try {
    assert.equal((await stdio.listTools()).tools.length, 48);
    const res = await stdio.callTool({ name: 'get_menu', arguments: { tab: 'snacks' } });
    assert.equal(JSON.parse(res.content[0].text).tabs.snacks.onMenu.length, 1);
  } finally {
    await stdio.close().catch(() => {});
  }
});
