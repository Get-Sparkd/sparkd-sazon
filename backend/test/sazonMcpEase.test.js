/**
 * MCP ease (2026-12-10 phone screenshot): annotations Claude can auto-allow,
 * branded label lookup, incomplete draft foods, tap-to-upload photo link,
 * by-name edits, and Diana's exact meal screenshot in one call (mocked
 * lookup — the live lookup result is reported separately, never faked here).
 * Unit tests always run; DB tests need SAZON_TEST_MONGODB_URI, own database.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

function testUri() {
  const base = process.env.SAZON_TEST_MONGODB_URI;
  if (!base) return null;
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/$/, '') || '/sazon-test'}-mcp-ease`;
  return url.toString();
}
const URI = testUri();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'sazon-mcp-ease-test-secret';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
);

// ── Unit: annotations + inline instructions ──────────────────────────────────

test('annotations: every tool titled and hinted, reads auto-allowable', async () => {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
  const { createMcpServer } = require('../src/mcp/server');
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer({ coachId: '000000000000000000000001' });
  const client = new Client({ name: 'ease-test', version: '1.0.0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 48);
    for (const t of tools) {
      assert.ok(t.title || t.annotations?.title, `${t.name} has a human title`);
      for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
        assert.equal(typeof t.annotations?.[hint], 'boolean', `${t.name}.${hint}`);
      }
    }
    const by = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
    for (const read of ['get_menu', 'search_foods', 'get_recipe', 'list_clients',
      'lookup_branded_food', 'get_recipe_photo_status', 'list_coupons', 'list_bundle_members']) {
      assert.equal(by[read].readOnlyHint, true, read);
      assert.equal(by[read].destructiveHint, false, read);
    }
    assert.equal(by.lookup_branded_food.openWorldHint, true);
    assert.equal(by.add_recipe_from_screenshot.openWorldHint, true);
    assert.equal(by.upload_recipe_photo_from_url.openWorldHint, true);
    assert.equal(by.delete_draft_recipe.destructiveHint, true);
    assert.equal(by.archive_food.destructiveHint, true);
    assert.equal(by.remove_recipe_photo.destructiveHint, true);
    assert.equal(by.publish_recipe.idempotentHint, true);
    assert.equal(by.update_recipe.idempotentHint, true);
    assert.equal(by.add_recipe.readOnlyHint, false);
    const instructions = client.getInstructions() || '';
    assert.match(instructions, /do not read the coach guide resource first/);
    assert.match(instructions, /add_recipe_from_screenshot/);
    assert.match(instructions, /lookup_branded_food/);
    assert.match(instructions, /create_recipe_photo_upload_link/);
    assert.match(instructions, /Never estimate macros/);
  } finally {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  }
});

// ── Unit: label lookup with mocked fetch ─────────────────────────────────────

test('lookup: OFF name + USDA, barcode, cache, source down', async () => {
  const { _internals } = require('../src/mcp/foodLookup');
  _internals.cache.clear();
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const u = String(url);
    if (u.includes('/api/v2/product/')) {
      return { ok: true, json: async () => ({ status: 1, product: {
        code: '123456789012', product_name: 'Low Carb Buns', brands: 'H-E-B',
        serving_size: '1 bun (46 g)', serving_quantity: 46, quantity: '368 g',
        nutriments: { 'energy-kcal_serving': 60, proteins_serving: 5, carbohydrates_serving: 19, fat_serving: 2, fiber_serving: 9 },
      } }) };
    }
    if (u.includes('openfoodfacts')) {
      return { ok: true, json: async () => ({ products: [{
        code: '999', product_name: 'Light Mayonnaise', brands: "Hellmann's",
        nutriments: { 'energy-kcal_100g': 235, proteins_100g: 0.5, carbohydrates_100g: 6, fat_100g: 23, sodium_100g: 0.669 },
      }, { code: '000', product_name: 'Zero Row', nutriments: { 'energy-kcal_100g': 0, proteins_100g: 0, carbohydrates_100g: 0, fat_100g: 0 } }] }) };
    }
    return { ok: true, json: async () => ({ foods: [{
      fdcId: 42, description: 'KOREAN BBQ SAUCE', brandName: 'G Hughes', gtinUpc: '888',
      servingSize: 16, servingSizeUnit: 'g', householdServingFullText: '1 Tbsp',
      labelNutrients: { calories: { value: 10 }, protein: { value: 0 }, carbohydrates: { value: 2 }, fat: { value: 0 } },
    }] }) };
  };
  const byName = await _internals.lookupExternal({ query: 'mock mayo sauce', limit: 5 }, { fetchImpl, key: 'test' });
  assert.equal(byName.candidates.length, 2); // all-zero OFF row dropped
  const mayo = byName.candidates.find((c) => c.source === 'open_food_facts');
  assert.deepEqual([mayo.suggestedFood.calories, mayo.suggestedFood.fat, mayo.suggestedFood.sodium], [235, 23, 669]);
  const sauce = byName.candidates.find((c) => c.source === 'usda_fdc');
  assert.equal(sauce.suggestedFood.servingSize, 16);
  assert.equal(sauce.complete, true);
  const before = calls;
  const cached = await _internals.lookupExternal({ query: 'mock mayo sauce', limit: 5 }, { fetchImpl, key: 'test' });
  assert.equal(cached.cached, true);
  assert.equal(calls, before);

  const barcode = await _internals.lookupExternal({ barcode: '123456789012' }, { fetchImpl, key: null });
  assert.equal(barcode.candidates[0].suggestedFood.calories, 60);
  assert.equal(barcode.candidates[0].packageQuantity, '368 g');
  assert.match(barcode.sources.usda_fdc.skipped, /no USDA key/);

  const down = await _internals.lookupExternal({ query: 'mock outage' },
    { fetchImpl: async () => ({ ok: false, status: 503 }), key: null });
  assert.equal(down.candidates.length, 0);
  assert.equal(down.sources.open_food_facts.ok, false);
});

// ── DB integration ───────────────────────────────────────────────────────────

let server; let base; let mongoose; let client; let coach;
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
  app.use(express.json({ limit: '10mb' }));
  app.use('/mcp', require('../src/mcp/http'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  process.env.PORT = String(server.address().port);
  delete process.env.PUBLIC_WEB_URL;
  base = `http://127.0.0.1:${server.address().port}/mcp`;

  await require('../src/models/GetSparkdFood').create([
    { gsId: 'e-chicken', name: 'Chicken Breast, Cooked', calories: 136, protein: 28, carbs: 0, fat: 2.7, servingSize: 100, servingUnit: 'g' },
    { gsId: 'e-chicken-raw', name: 'Chicken Breast, Raw', calories: 120, protein: 22.5, carbs: 0, fat: 2.6, servingSize: 100, servingUnit: 'g' },
    { gsId: 'e-cabbage', name: 'Cabbage', calories: 25, protein: 1.3, carbs: 5.8, fat: 0.1, servingSize: 100, servingUnit: 'g' },
    // Wrong generic: 130-cal buns must not swallow Diana's 60-cal ones.
    { gsId: 'e-bun', name: 'Burger Buns', calories: 130, protein: 4, carbs: 24, fat: 1.5, servingSize: 1, servingUnit: 'bun' },
    { gsId: 'e-egg', name: 'Egg', calories: 70, protein: 6, carbs: 0.5, fat: 5, servingSize: 1, servingUnit: 'egg' },
  ]);
  coach = await require('../src/models/User').create({
    tenantId: 'tenant-coach', email: 'coach@ease.example', password: 'test-pass-1',
    firstName: 'Diana', role: 'coach',
  });
  const { createCoachToken } = require('../src/mcp/auth');
  const token = (await createCoachToken(coach._id, { name: 'test' })).token;
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
  client = new Client({ name: 'sazon-mcp-ease-test', version: '1.0.0' });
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

// Diana's exact screenshot (MEAL 2, 419 cal, C48 F11 P58), mocked lookup.
const mockLookup = async ({ query }) => {
  const candidate = (name, brand, suggestedFood, extra = {}) => ({
    source: 'open_food_facts', sourceUrl: 'https://example.invalid/p', name, brand,
    barcode: extra.barcode || null, complete: true, labelBasis: 'mocked label',
    ...(extra.packageQuantity ? { packageQuantity: extra.packageQuantity } : {}),
    suggestedFood: { name, brand, ...suggestedFood },
  });
  if (/Burger Buns/.test(query)) return { sources: {}, candidates: [candidate(
    'Low-Carb Lifestyle Burger Buns', 'Higher Harvest by H-E-B',
    { calories: 60, protein: 5, carbs: 19, fat: 2, fiber: 9, servingSize: 46, servingUnit: 'g', servingNote: 'label serving: 1 bun (46 g)' },
    { packageQuantity: '368 g' })] };
  if (/Korean/.test(query)) return { sources: {}, candidates: [candidate(
    'Korean Style BBQ Sauce', 'G Hughes',
    { calories: 10, protein: 0, carbs: 2, fat: 0, servingSize: 16, servingUnit: 'g' })] };
  if (/Mayonnaise/.test(query)) return { sources: {}, candidates: [candidate(
    'Light Mayonnaise', "Hellmann's",
    { calories: 235, protein: 0.5, carbs: 6, fat: 23, servingSize: 100, servingUnit: 'g' })] };
  return { sources: {}, candidates: [] };
};

maybe('screenshot: Diana\'s exact meal in one call, link + one question', async () => {
  const recipes = require('../src/mcp/recipes');
  const out = await recipes.addRecipeFromScreenshot(coach._id, {
    name: 'Korean BBQ Chicken Sliders', category: 'dinner',
    printedTotals: { calories: 419, protein: 58, carbs: 48, fat: 11 },
    ingredients: [
      { name: 'Chicken Breast', brand: 'DIYBODY', amount: 155, unit: 'g', calories: 211, note: 'cooked' },
      { name: 'Low-Carb Lifestyle Burger Buns', brand: 'Higher Harvest by H-E-B', amount: 2, unit: 'bun', calories: 120 },
      { name: 'Zero Sugar Korean BBQ Sauce', brand: 'G Hughes', amount: 35, unit: 'g', calories: 22 },
      { name: 'Light Mayonnaise', brand: "Hellmann's", amount: 20, unit: 'g', calories: 47 },
      { name: 'Cabbage', amount: 80, unit: 'g', calories: 20 },
    ],
  }, { lookupExternal: mockLookup });
  assert.equal(out.created, true, JSON.stringify(out).slice(0, 800));
  assert.equal(out.recipe.status, 'published'); // complete screenshot = menu at the top
  const src = Object.fromEntries(out.ingredients.map((i) => [i.name, i]));
  assert.equal(src['Chicken Breast'].source, 'app');
  assert.equal(src['Chicken Breast'].foodId, 'e-chicken'); // cooked, not raw
  assert.equal(src.Cabbage.source, 'app');
  assert.equal(src['Low-Carb Lifestyle Burger Buns'].source, 'open_food_facts');
  assert.notEqual(src['Low-Carb Lifestyle Burger Buns'].foodId, 'e-bun'); // not the 130-cal generic
  assert.deepEqual(src['Low-Carb Lifestyle Burger Buns'].package, [{ unitsPerPackage: 8 }]);
  assert.equal(src['Low-Carb Lifestyle Burger Buns'].tag, 'fixed');
  assert.equal(src['Chicken Breast'].tag, 'protein');
  assert.ok(Math.abs(out.reconciliation.differences.calories) < 5, JSON.stringify(out.reconciliation));
  assert.equal(out.reconciliation.printedTotals.calories, 419);
  assert.match(out.photoUploadLink, /\/mcp\/photo-upload\//);
  assert.match(out.oneQuestion, /No publish question needed/);
  const stored = await require('../src/models/CoachRecipe').findById(out.recipe.id).lean();
  assert.equal(stored.statedMacros.protein, 58);
  assert.equal(stored.statedMacros.source, 'meal screenshot');
});

maybe('screenshot: lookup empty = incomplete draft, totals stored, no invented macros', async () => {
  const recipes = require('../src/mcp/recipes');
  const out = await recipes.addRecipeFromScreenshot(coach._id, {
    name: 'Mystery Bun Melt', category: 'lunch',
    printedTotals: { calories: 200, protein: 20, carbs: 20, fat: 5 },
    ingredients: [
      { name: 'Chicken Breast', amount: 100, unit: 'g', calories: 136 },
      { name: 'Unlisted Keto Bun', brand: 'Nope', amount: 1, unit: 'bun', calories: 60 },
    ],
  }, { lookupExternal: async () => ({ sources: {}, candidates: [] }) });
  assert.equal(out.created, true);
  const bun = out.ingredients.find((i) => i.name === 'Unlisted Keto Bun');
  assert.equal(bun.nutritionIncomplete, true);
  assert.deepEqual(bun.missing, ['protein', 'carbs', 'fat']);
  assert.equal(out.reconciliation.computedIncomplete, true);
  const food = await ok('get_food', { foodId: bun.foodId });
  assert.equal(food.protein, null); // never a placeholder 0 as fact
  const refused = await call('publish_recipe', { name: 'Mystery Bun Melt' });
  assert.equal(refused.isError, true);
  assert.match(refused.data.error.message, /incomplete label \(missing protein, carbs, fat\)/);
});

maybe('by name: edit, publish, unpublish, ambiguity, delete draft', async () => {
  const edited = await ok('update_recipe', {
    name: 'Korean BBQ Chicken Sliders',
    patch: {
      servingDefinition: '2 sliders', prepTimeMinutes: 10, cookTimeMinutes: 12,
      instructions: ['Grill', 'Sauce', 'Assemble'],
      ingredientPackages: [{ name: 'Low-Carb Lifestyle Burger Buns', packages: [{ unitsPerPackage: 8 }] }],
    },
  });
  assert.equal(edited.recipe.servingDefinition, '2 sliders');
  assert.equal(edited.recipe.cookTimeMinutes, 12);
  assert.ok(edited.packagesUpdated.length);

  assert.equal((await ok('publish_recipe', { name: 'Korean sliders' })).recipe.status, 'published');
  assert.equal((await ok('unpublish_recipe', { name: 'Korean BBQ Chicken Sliders' })).recipe.status, 'draft');

  await ok('add_recipe', { recipe: { name: 'Egg Bowl', category: 'breakfast',
    ingredients: [{ name: 'Egg', amount: 2, tag: 'protein' }] } });
  await ok('add_recipe', { publish: false, recipe: { name: 'Egg Plate', category: 'breakfast',
    ingredients: [{ name: 'Egg', amount: 3, tag: 'protein' }] } }); // explicit draft
  const ambiguous = await call('get_recipe', { name: 'Egg' });
  assert.equal(ambiguous.isError, true);
  assert.equal(ambiguous.data.error.code, 'ambiguous');
  assert.ok(ambiguous.data.error.candidates.length >= 2);

  assert.equal((await ok('delete_draft_recipe', { name: 'Egg Plate' })).deleted, true);
});

maybe('inline incomplete food, then label completed and published', async () => {
  const out = await ok('add_recipe', { recipe: {
    name: 'Inline Bar Snack', category: 'snack',
    ingredients: [{ name: 'Mystery Bar', amount: 1, tag: 'fixed',
      food: { name: 'Mystery Bar', calories: 180, servingSize: 1, servingUnit: 'bar', allowIncomplete: true },
      packages: [{ unitsPerPackage: 12 }] }],
  } });
  assert.equal(out.created, true);
  assert.equal(out.recipe.macrosIncomplete, true);
  const foodId = out.resolvedIngredients[0].foodId;
  assert.equal((await call('publish_recipe', { name: 'Inline Bar Snack' })).isError, true);
  const fixed = await ok('update_food', { foodId, patch: { protein: 20, carbs: 15, fat: 6 } });
  assert.equal(fixed.completedLabel, true);
  assert.equal(fixed.autoPublished?.[0]?.name, 'Inline Bar Snack'); // held-back dish publishes itself
  assert.equal((await ok('publish_recipe', { name: 'Inline Bar Snack' })).recipe.status, 'published');
});

maybe('photo link: page, upload, replay refused, status', async () => {
  const link = await ok('create_recipe_photo_upload_link', { name: 'Korean BBQ Chicken Sliders' });
  const page = await fetch(link.uploadLink);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('cache-control'), /no-store/);
  const html = await page.text();
  assert.match(html, /Korean BBQ Chicken Sliders/);
  assert.match(html, /accept="image\/\*"/);
  assert.match(html, /Pick the photo/);

  const post = () => fetch(link.uploadLink, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: PNG,
  });
  const first = await post();
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal((await first.json()).data.uploaded, true);
  assert.equal((await post()).status, 410); // one-time replay
  assert.match(await (await fetch(link.uploadLink)).text(), /already saved/);
  const status = await ok('get_recipe_photo_status', { name: 'Korean BBQ Chicken Sliders' });
  assert.equal(status.hasPhoto, true);
  assert.equal(status.photoIsCoachUpload, true);
  assert.equal((await fetch(`${base}/photo-upload/not-a-token`)).status, 401);
});

// Diana's photo-only example (2026-12-10): H-E-B Chicharrones Pork Rinds
// Chile Lime, <1g total carb/serving, gluten free, 5 oz/142 g bag, plate on
// a scale reading 35 g. Live lookup (reported separately) found no exact
// product — wrong flavors/brands must not be substituted.
const porkRinds = {
  name: 'Chile Lime Pork Rinds', category: 'snack', source: 'photo', tags: ['gluten free'],
  ingredients: [{
    name: 'Chicharrones Pork Rinds Chile Lime', brand: 'H-E-B', amount: 35, unit: 'g',
    packageQuantity: '5 oz (142 g)',
    labelClaims: '<1g total carbohydrate per serving; gluten free',
  }],
};
const lookalike = (name, brand) => ({
  source: 'open_food_facts', sourceUrl: 'https://example.invalid/p', name, brand,
  barcode: null, complete: true, labelBasis: 'mocked label',
  suggestedFood: { name, brand, calories: 500, protein: 40, carbs: 2, fat: 35, servingSize: 100, servingUnit: 'g' },
});

maybe('photo only: wrong flavor/brand refused, incomplete 35g snack draft + link', async () => {
  const recipes = require('../src/mcp/recipes');
  const out = await recipes.addRecipeFromScreenshot(coach._id, porkRinds, {
    lookupExternal: async () => ({ sources: {}, candidates: [
      lookalike('Chicharrones Pork Rinds Habanero', 'H-E-B'),
      lookalike('Chile Lime Pita Chips', 'H-E-B'),
      lookalike('Pork Rinds Chile Lime', 'Rib Rack'),
    ] }),
  });
  assert.equal(out.created, true, JSON.stringify(out).slice(0, 700));
  assert.equal(out.recipe.category, 'snack');
  assert.equal(out.recipe.servingDefinition, '35 g');
  assert.equal(out.ingredients[0].source, 'photo_only_incomplete');
  assert.deepEqual(out.ingredients[0].missing, ['calories', 'protein', 'carbs', 'fat']);
  assert.deepEqual(out.ingredients[0].package, [{ netGrams: 142 }]);
  assert.match(out.photoUploadLink, /\/mcp\/photo-upload\//);
  assert.match(out.oneQuestion, /ONE question only.*35 g.*snack.*cannot publish/);
  const food = await ok('get_food', { foodId: out.ingredients[0].foodId });
  assert.equal(food.calories, null);
  assert.match(food.servingNote, /<1g total carbohydrate per serving; gluten free/);
  assert.equal((await call('publish_recipe', { name: 'Chile Lime Pork Rinds' })).isError, true);
});

maybe('photo only: exact label found completes the food, 142g bag, one question', async () => {
  const recipes = require('../src/mcp/recipes');
  const out = await recipes.addRecipeFromScreenshot(coach._id,
    { ...porkRinds, name: 'Chile Lime Pork Rinds (label found)' }, {
      lookupExternal: async () => ({ sources: {}, candidates: [{
        source: 'open_food_facts', sourceUrl: 'https://example.invalid/p',
        name: 'Chicharrones Pork Rinds Chile Lime', brand: 'H-E-B', barcode: null,
        complete: true, labelBasis: 'mocked label', packageQuantity: '5 oz',
        suggestedFood: { name: 'Chicharrones Pork Rinds Chile Lime', brand: 'H-E-B',
          calories: 80, protein: 7, carbs: 0, fat: 5, servingSize: 14, servingUnit: 'g' },
      }] }),
    });
  assert.equal(out.created, true, JSON.stringify(out).slice(0, 700));
  assert.equal(out.ingredients[0].source, 'open_food_facts');
  assert.deepEqual(out.ingredients[0].package, [{ netGrams: 142 }]); // photo text wins
  assert.equal(out.ingredients[0].computedCalories, 200); // 35 g of the mocked label
  assert.equal(out.recipe.macrosIncomplete, undefined);
  assert.equal(out.recipe.status, 'published');
  assert.match(out.oneQuestion, /No publish question needed.*top of Snacks/);
  assert.match(out.photoUploadLink, /\/mcp\/photo-upload\//);
});
