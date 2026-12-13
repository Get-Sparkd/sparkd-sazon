/**
 * Diana's screenshot scenario, end to end through the real MCP HTTP client:
 * a branded bun that is not in the database, a recipe by ingredient name, a
 * photo Claude uploads itself, and replacing the similar live dish — no
 * control panel anywhere. Real local Mongo, own database ("-mcp-diana"),
 * skipped unless SAZON_TEST_MONGODB_URI (or SAZON_MCP_DIANA_TEST_MONGODB_URI)
 * is set. Dropped at the start.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

function testUri() {
  if (process.env.SAZON_MCP_DIANA_TEST_MONGODB_URI) return process.env.SAZON_MCP_DIANA_TEST_MONGODB_URI;
  const base = process.env.SAZON_TEST_MONGODB_URI;
  if (!base) return null;
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, '') || '/sazon-test'}-mcp-diana`;
  return url.toString();
}
const URI = testUri();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'sazon-mcp-diana-test-secret';
// 1x1 PNG; format/dimensions come from the bytes, as in production.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
);

let server; let base; let mongoose; let client; let coach; let ana; let oldId; let newId; let bunId; let sauceId;

async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  return { isError: Boolean(res.isError), data: JSON.parse(res.content[0].text) };
}
async function ok(name, args) {
  const r = await call(name, args);
  assert.equal(r.isError, false, `${name}: ${JSON.stringify(r.data)}`);
  return r.data;
}

before(async () => {
  if (!URI) return;
  mongoose = require('mongoose');
  await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();

  const express = require('express');
  const app = express();
  app.use(express.json({ limit: '10mb' })); // same as src/server.js
  app.use('/mcp', require('../src/mcp/http'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  process.env.PORT = String(server.address().port); // signed upload URLs point here
  delete process.env.PUBLIC_WEB_URL;
  base = `http://127.0.0.1:${server.address().port}/mcp`;

  await require('../src/models/GetSparkdFood').create([
    { gsId: 't-chicken', name: 'Chicken Breast', calories: 136, protein: 28, carbs: 0, fat: 2.7, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-slaw', name: 'Cabbage Slaw Mix', calories: 25, protein: 1, carbs: 5, fat: 0, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-bbq', name: 'BBQ Sauce', calories: 172, protein: 1, carbs: 40, fat: 0.5, servingSize: 100, servingUnit: 'g' },
    { gsId: 't-old-bun', name: 'Slider Bun', calories: 130, protein: 4, carbs: 24, fat: 1.5, servingSize: 1, servingUnit: 'bun' },
    { gsId: 't-avo', name: 'Avocado', calories: 160, protein: 2, carbs: 8, fat: 13.5, servingSize: 100, servingUnit: 'g' },
  ]);

  const User = require('../src/models/User');
  const mk = (email, extra) => User.create({ tenantId: `tenant-${email}`, email, password: 'test-pass-1', ...extra });
  coach = await mk('coach@test.example', { firstName: 'Diana', role: 'coach' });
  ana = await mk('ana@test.example', { firstName: 'Ana', role: 'client' });
  await require('../src/models/UserProfile').create({
    userId: ana._id, tenantId: ana.tenantId, dailyCalories: 1800,
    macros: { protein: 150, carbs: 170, fat: 58 },
    mealPreferences: { breakfast: 1, lunch: 1, dinner: 1, snacks: 1 },
  });

  const CoachRecipe = require('../src/models/CoachRecipe');
  const old = await CoachRecipe.create({
    coachId: coach._id, name: 'BBQ Chicken Sliders with Cabbage Slaw', category: 'dinner',
    status: 'published', sortOrder: 10, instructions: ['Cook', 'Assemble'],
    ingredients: [
      { foodId: 't-chicken', amount: 150, tag: 'protein' },
      { foodId: 't-old-bun', amount: 2, tag: 'fixed' },
      { foodId: 't-bbq', amount: 30, tag: 'carb' },
      { foodId: 't-slaw', amount: 50, tag: 'fixed' },
      { foodId: 't-avo', amount: 30, tag: 'fat' },
    ],
  });
  oldId = String(old._id);
  await CoachRecipe.create({
    coachId: coach._id, name: 'Other Dinner', category: 'dinner', status: 'published', sortOrder: 20,
    ingredients: [{ foodId: 't-chicken', amount: 150, tag: 'protein' }],
  });
  // A day Ana already planned with the old dish: must survive everything.
  await require('../src/models/SazonDayPlan').create({
    userId: ana._id, tenantId: ana.tenantId, date: '2026-12-09',
    selections: [{
      slotId: 'dinner-1', recipeId: old._id, name: 'BBQ Chicken Sliders with Cabbage Slaw',
      macros: { calories: 612, protein: 52, carbs: 61, fat: 14 }, ingredients: [], instructions: [],
    }],
  });

  const { createCoachToken } = require('../src/mcp/auth');
  const token = (await createCoachToken(coach._id, { name: 'test' })).token;
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
  client = new Client({ name: 'sazon-mcp-diana-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
});

after(async () => {
  if (client) await client.close().catch(() => {});
  if (server) await new Promise((r) => server.close(r));
  if (mongoose) await mongoose.connection.close();
});

const maybe = URI ? test : test.skip;

maybe('auth: unauthenticated and client-role calls are 401, bad photo URL too', async () => {
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  };
  assert.equal((await fetch(base, init)).status, 401);
  const { hashToken } = require('../src/mcp/auth');
  await require('../src/mcp/CoachApiToken').create({
    coachId: ana._id, name: 'forged', tokenHash: hashToken('sazon_mcp_forgeddiana'), prefix: 'sazon_mcp_forged',
  });
  assert.equal((await fetch(base, {
    ...init, headers: { ...init.headers, Authorization: 'Bearer sazon_mcp_forgeddiana' },
  })).status, 401);
  const put = await fetch(`${base}/photo-upload/not-a-token`, {
    method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: PNG,
  });
  assert.equal(put.status, 401);
});

maybe('calories alone: ask Diana for the label, never estimate or send her to the panel', async () => {
  const r = await call('create_food', { name: 'Low-Carb Burger Buns', brand: 'H-E-B', calories: 60 });
  assert.equal(r.isError, true);
  assert.match(r.data.error.message, /Ask Diana for the label/);
  assert.match(r.data.error.message, /TOTAL carbs/);
  assert.match(r.data.error.message, /Do not estimate/);
  assert.deepEqual(r.data.error.missing, ['protein', 'carbs', 'fat', 'servingSize', 'servingUnit']);
});

maybe('create_ingredient: H-E-B bun (60 cal label, pack of 8) + sauce; no duplicate on rerun', async () => {
  const bun = await ok('create_ingredient', {
    food: {
      name: 'Low-Carb Burger Buns', brand: 'H-E-B', calories: 60, protein: 5, carbs: 19, fat: 2,
      fiber: 9, servingSize: 1, servingUnit: 'bun',
    },
    catalog: { aisle: 'Bakery', defaultRole: 'fixed', packages: [{ unitsPerPackage: 8 }] },
  });
  assert.equal(bun.created, true);
  assert.deepEqual(bun.completeness.issues, []); // {unitsPerPackage:8} alone shops
  bunId = bun.foodId;

  const again = await ok('create_ingredient', {
    food: {
      name: 'Low-Carb Burger Buns', brand: 'H-E-B', calories: 60, protein: 5, carbs: 19, fat: 2,
      fiber: 9, servingSize: 1, servingUnit: 'bun',
    },
  });
  assert.equal(again.created, false);
  assert.equal(again.foodId, bunId);

  const sauce = await ok('create_ingredient', {
    food: {
      name: 'Korean BBQ Sauce', brand: 'Bibigo', calories: 50, protein: 1, carbs: 11, fat: 0.5,
      servingSize: 32, servingUnit: 'g',
    },
    catalog: { aisle: 'Pantry', defaultRole: 'carb', packages: [{ netGrams: 500 }] },
  });
  assert.equal(sauce.created, true);
  sauceId = sauce.foodId;
});

maybe('add_recipe by name: Korean sliders publish at top, similar live dish flagged', async () => {
  const out = await ok('add_recipe', {
    recipe: {
      name: 'Korean BBQ Chicken Sliders', category: 'dinner',
      description: 'Low-carb sliders', instructions: ['Grill chicken', 'Sauce', 'Assemble'],
      ingredients: [
        { name: 'Chicken Breast', amount: 150, tag: 'protein' },
        { name: 'Low-Carb Burger Buns', amount: 2, tag: 'fixed' },
        { name: 'Korean BBQ Sauce', amount: 32, tag: 'carb' },
        { name: 'Cabbage Slaw Mix', amount: 50, tag: 'fixed' },
        { name: 'Avocado', amount: 30, tag: 'fat' },
      ],
    },
  });
  assert.equal(out.created, true);
  assert.equal(out.published, true);
  assert.match(out.note, /top of Lunch \/ Dinners/);
  assert.deepEqual(out.unresolvedIngredients, []);
  assert.ok(out.baseMacros.calories > 0 && out.baseMacros.protein > 40);
  assert.ok(out.similarRecipes.some((r) => r.id === oldId && r.onMenu), JSON.stringify(out.similarRecipes));
  newId = out.recipe.id;

  // Unmatched writes nothing and names the next tool.
  const bad = await ok('add_recipe', {
    recipe: {
      name: 'Nope Dish', category: 'dinner',
      ingredients: [{ name: 'Unobtainium Flakes', amount: 10, tag: 'fixed' }],
    },
  });
  assert.equal(bad.created, false);
  assert.match(bad.unresolvedIngredients[0].nextStep, /create_ingredient/);
});

maybe('photo: signed URL PUT, replay and expiry refused, base64 works, SSRF refused', async () => {
  const signed = await ok('create_recipe_photo_upload_url', { recipeId: newId });
  assert.match(signed.curlCommand, /curl -fS -X PUT/);
  const put = (url) => fetch(url, {
    method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: PNG,
  });
  const first = await put(signed.uploadUrl);
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal((await first.json()).data.uploaded, true);
  assert.equal((await put(signed.uploadUrl)).status, 410); // one-time

  const stale = await ok('create_recipe_photo_upload_url', { recipeId: newId });
  await require('../src/models/PhotoUploadToken').updateMany(
    { usedAt: null }, { $set: { expiresAt: new Date(Date.now() - 1000) } }
  );
  assert.equal((await put(stale.uploadUrl)).status, 410);

  const b64 = await ok('upload_recipe_photo_base64', {
    recipeId: newId, base64: PNG.toString('base64'), filename: 'sliders.png',
  });
  assert.equal(b64.uploaded, true);
  assert.equal(b64.photo.contentType, 'image/png');

  const ssrf = await call('upload_recipe_photo_from_url', { recipeId: newId, url: 'https://127.0.0.1/x.jpg' });
  assert.equal(ssrf.isError, true);
  assert.match(ssrf.data.error.message, /private or reserved/);
  const http = await call('upload_recipe_photo_from_url', { recipeId: newId, url: 'http://example.com/x.jpg' });
  assert.equal(http.isError, true);
});

maybe('replace_recipe: preview, then apply — new dish live with photo, snapshot intact', async () => {
  const preview = await ok('replace_recipe', { newRecipeId: newId, oldRecipeId: oldId });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.applied, false);
  assert.equal(preview.canApply, true, JSON.stringify(preview.problems));
  assert.equal(preview.position.carriedSortOrder, 10);
  assert.equal((await ok('get_recipe', { recipeId: oldId })).status, 'published'); // nothing written

  const applied = await ok('replace_recipe', { newRecipeId: newId, oldRecipeId: oldId, dryRun: false });
  assert.equal(applied.applied, true, JSON.stringify(applied.problems));

  const menu = await ok('get_menu', { tab: 'lunch_dinners' });
  const on = menu.tabs.lunch_dinners.onMenu;
  assert.equal(on[0].id, newId); // old dish's position
  assert.equal(on[0].hasPhoto, true);
  assert.ok(!on.some((r) => r.id === oldId));
  assert.ok(menu.tabs.lunch_dinners.draftsOffMenu.some((r) => r.id === oldId));

  // The client menu: photo + macros scaled to Ana's meal budget.
  const sazon = require('../src/services/sazon/sazonService');
  // Menu eligibility follows the resolved slot: a dinner-only dish is
  // offered for dinner, not for the lunch slot that happens to be open.
  const clientMenu = await sazon.getMenu(ana._id, ana.tenantId, { tab: 'lunch_dinners', date: '2026-12-10', slotId: 'dinner-1' });
  const dish = clientMenu.recipes.find((r) => r.id === newId);
  assert.ok(dish, 'new dish on client menu');
  assert.ok(dish.photoUrl);
  const scaled = dish.scaledMacros || dish.macros;
  assert.ok(scaled.calories > 0 && scaled.protein > 0, JSON.stringify(dish).slice(0, 400));

  const plan = await require('../src/models/SazonDayPlan')
    .findOne({ userId: ana._id, date: '2026-12-09' }).lean();
  assert.equal(plan.selections[0].name, 'BBQ Chicken Sliders with Cabbage Slaw');
  assert.equal(plan.selections[0].macros.calories, 612);
});

maybe('lifecycle extras: update_food, duplicate, delete draft, archive, remove photo', async () => {
  const fixed = await ok('update_food', { foodId: sauceId, patch: { sodium: 480 } });
  assert.ok(fixed.affectedRecipes.some((r) => r.recipeId === newId));

  const copy = await ok('duplicate_recipe', { recipeId: newId });
  assert.equal(copy.recipe.status, 'draft');
  assert.equal(copy.photoCopied, false);
  assert.equal((await ok('delete_draft_recipe', { recipeId: copy.recipe.id })).deleted, true);
  const refused = await call('delete_draft_recipe', { recipeId: newId });
  assert.equal(refused.isError, true); // published

  const inUse = await call('archive_food', { foodId: bunId });
  assert.equal(inUse.isError, true);
  const temp = await ok('create_food', {
    name: 'Temp Snack Bar', calories: 100, protein: 10, carbs: 10, fat: 2, servingSize: 1, servingUnit: 'bar',
  });
  assert.equal((await ok('archive_food', { foodId: temp.food.foodId })).archived, true);

  assert.equal((await ok('remove_recipe_photo', { recipeId: newId })).removed, true);
  assert.equal((await ok('remove_recipe_photo', { recipeId: newId })).removed, false); // idempotent
});
