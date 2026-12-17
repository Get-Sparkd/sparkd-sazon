/**
 * Calorie-vs-macro validation + the Nestlé Toll House morsels fix.
 *
 * Pure tests always run. The barcode-controller test needs a throwaway
 * Mongo and is skipped unless SAZON_TEST_MONGODB_URI is set, e.g.
 *   SAZON_TEST_MONGODB_URI=mongodb://127.0.0.1:27099/sazon-test-nutrition npm test
 * (own DB name — suites drop theirs and node --test runs files in parallel).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const {
  checkNutritionConsistency,
  nutritionWarning,
} = require('../src/utils/nutritionValidation');
const { GETSPARKD_FOODS } = require('../src/data/getsparkdFoods');
const {
  correctMorselsRecord,
  isKnownBadMorsels,
  isLabelMorsels,
  MORSELS_LABEL,
} = require('../src/services/foodCorrections');
const { _internals } = require('../src/mcp/foods');

// Package label, 1 Tbsp (14 g): 70 cal, fat 4 g, carbs 9 g, sugars 8 g,
// protein "<1 g" and fiber "<1 g" stored as 0.5 g each.
const LABEL_PER_SERVING = {
  calories: 70, protein: 0.5, carbs: 9, fat: 4, fiber: 0.5, sugar: 8, sodium: 0,
};
// What the app showed for the same 14 g serving before the fix.
const BAD_PER_SERVING = { calories: 70, protein: 0, carbs: 1, fat: 1, fiber: 0 };

test('corrected morsels (package label) passes the calorie/macro check', () => {
  const check = checkNutritionConsistency(LABEL_PER_SERVING);
  assert.equal(check.flagged, false);
  assert.equal(nutritionWarning(LABEL_PER_SERVING), null);
});

test('seed data carries the morsels record with the label values and UPC', () => {
  const morsels = GETSPARKD_FOODS.find((f) => f.id === 'gs-semi-sweet-chocolate-morsels');
  assert.ok(morsels, 'morsels record exists in GETSPARKD_FOODS');
  assert.equal(morsels.brand, 'Nestlé Toll House');
  assert.equal(morsels.barcode, '028000215804');
  assert.ok(morsels.barcodeIdentifiers.includes('028000215804'));
  assert.equal(morsels.calories, LABEL_PER_SERVING.calories);
  assert.equal(morsels.protein, LABEL_PER_SERVING.protein);
  assert.equal(morsels.carbs, LABEL_PER_SERVING.carbs);
  assert.equal(morsels.fat, LABEL_PER_SERVING.fat);
  assert.equal(morsels.servingSize, 14);
});

test('the whole seed food set passes the check (audit baseline)', () => {
  const flagged = GETSPARKD_FOODS.filter((f) => checkNutritionConsistency(f).flagged);
  assert.deepEqual(flagged.map((f) => f.name), []);
});

test('known-bad morsels values flag: 70 cal / 0P / 1C / 1F per 14 g', () => {
  const check = checkNutritionConsistency(BAD_PER_SERVING);
  assert.equal(check.flagged, true);
  assert.equal(check.derivedCalories, 13);
  assert.match(nutritionWarning(BAD_PER_SERVING), /do not match the macros/);
});

test('synthetic scan-shaped bad record flags: 50 cal / 0P / 1C / 0F', () => {
  const scan = { calories: 50, protein: 0, carbs: 1, fat: 0 };
  assert.equal(checkNutritionConsistency(scan).flagged, true);
  assert.ok(nutritionWarning(scan));
});

test('normal label rounding does not flag', () => {
  // 100 stated vs 96 derived — ordinary rounding.
  assert.equal(checkNutritionConsistency({
    calories: 100, protein: 10, carbs: 10, fat: 2, fiber: 1,
  }).flagged, false);
  // Keto-style high-fiber label: fiber-adjusted math stays close.
  assert.equal(checkNutritionConsistency({
    calories: 160, protein: 12, carbs: 4, fat: 12, fiber: 3,
  }).flagged, false);
});

test('after the fix, a 10 g portion reads ~50 cal / 6C / 3F', () => {
  const scale = 10 / 14;
  const at10g = {
    calories: Math.round(LABEL_PER_SERVING.calories * scale),
    protein: LABEL_PER_SERVING.protein * scale,
    carbs: Math.round(LABEL_PER_SERVING.carbs * scale),
    fat: Math.round(LABEL_PER_SERVING.fat * scale),
  };
  assert.equal(at10g.calories, 50);
  assert.equal(at10g.carbs, 6);
  assert.equal(at10g.fat, 3);
  assert.equal(checkNutritionConsistency({
    calories: at10g.calories, protein: at10g.protein,
    carbs: LABEL_PER_SERVING.carbs * scale, fat: LABEL_PER_SERVING.fat * scale,
    fiber: LABEL_PER_SERVING.fiber * scale,
  }).flagged, false);
});

// ─── Production correction: value-gated + idempotent (fake model) ────────

function fakeModel(docs) {
  const store = docs.map((d, i) => ({ _id: `doc-${i}`, ...d }));
  return {
    store,
    async find() { return store; },
    async updateOne(filter, update) {
      const doc = store.find((d) => d._id === filter._id);
      if (!doc) return { modifiedCount: 0 };
      for (const key of ['calories', 'protein', 'carbs', 'fat', 'servingSize']) {
        if (filter[key] !== undefined && Number(doc[key]) !== Number(filter[key])) {
          return { modifiedCount: 0 };
        }
      }
      Object.assign(doc, update.$set);
      return { modifiedCount: 1 };
    },
  };
}

const badBarcodeDoc = () => ({
  gsId: 'gs-barcode-028000215804',
  name: 'Semi-Sweet Morsels',
  brand: 'Nestlé Toll House',
  barcode: '028000215804',
  barcodeIdentifiers: ['028000215804'],
  ...BAD_PER_SERVING,
  servingSize: 14, servingUnit: 'g',
  source: 'barcode',
});

test('correction gates: known-bad vs label vs hand-fixed', () => {
  assert.equal(isKnownBadMorsels(badBarcodeDoc()), true);
  assert.equal(isLabelMorsels({ ...LABEL_PER_SERVING, servingSize: 14 }), true);
  assert.equal(isKnownBadMorsels({ ...LABEL_PER_SERVING, servingSize: 14 }), false);
  // Hand-fixed to different values: neither gate matches.
  const handFixed = { calories: 70, protein: 1, carbs: 8, fat: 4, servingSize: 14 };
  assert.equal(isKnownBadMorsels(handFixed), false);
  assert.equal(isLabelMorsels(handFixed), false);
});

test('correction rewrites the bad barcode record to the label values', async () => {
  const model = fakeModel([badBarcodeDoc()]);
  const out = await correctMorselsRecord(model);
  assert.equal(out.corrected, 1);
  const doc = model.store[0];
  assert.equal(doc.calories, MORSELS_LABEL.calories);
  assert.equal(doc.protein, MORSELS_LABEL.protein);
  assert.equal(doc.carbs, MORSELS_LABEL.carbs);
  assert.equal(doc.fat, MORSELS_LABEL.fat);
  assert.equal(doc.sugar, MORSELS_LABEL.sugar);
});

test('correction is idempotent and never overwrites a hand fix', async () => {
  const handFixed = {
    gsId: 'gs-barcode-028000215804', name: 'Semi-Sweet Morsels',
    barcode: '028000215804',
    calories: 70, protein: 1, carbs: 8, fat: 4, servingSize: 14, servingUnit: 'g',
  };
  const model = fakeModel([badBarcodeDoc(), handFixed]);
  const first = await correctMorselsRecord(model);
  assert.equal(first.corrected, 1);
  assert.equal(first.skipped, 1);
  assert.equal(model.store[1].carbs, 8, 'hand-fixed record untouched');

  const second = await correctMorselsRecord(model);
  assert.equal(second.corrected, 0);
  assert.equal(second.alreadyCorrect, 1);
  assert.equal(second.skipped, 1);
});

// ─── MCP food writes surface the warning ─────────────────────────────────

test('MCP labelWarnings names the gap for the bad morsels values', () => {
  const warnings = _internals.labelWarnings({
    ...BAD_PER_SERVING, sugar: 1, servingSize: 14, servingUnit: 'g',
  });
  assert.ok(warnings.some((w) => /do not match the macros/.test(w)), warnings.join(' | '));
});

test('MCP labelWarnings is quiet for the corrected label values', () => {
  const warnings = _internals.labelWarnings({
    ...LABEL_PER_SERVING, servingSize: 14, servingUnit: 'g',
  });
  assert.ok(!warnings.some((w) => /do not match the macros/.test(w)), warnings.join(' | '));
});

// ─── Barcode scan regression (DB-gated) ──────────────────────────────────
// A scan that hits the cached bad record must surface the warning at
// scan time; after the boot correction runs, the same scan serves the
// label values with no warning.

const URI = process.env.SAZON_TEST_MONGODB_URI;
const dbOpts = { skip: URI ? false : 'SAZON_TEST_MONGODB_URI not set' };

test('barcode scan of the bad cached morsels record warns; corrected record does not', dbOpts, async () => {
  const mongoose = require('mongoose');
  const GetSparkdFood = require('../src/models/GetSparkdFood');
  const { getFoodByBarcodeController } = require('../src/controllers/foodController');

  const callBarcode = async (upc) => {
    let payload;
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { payload = body; return this; },
    };
    await getFoodByBarcodeController({ params: { upc }, user: {} }, res);
    return payload;
  };

  await GetSparkdFood.create({ ...badBarcodeDoc(), isActive: true });

  const bad = await callBarcode('028000215804');
  assert.equal(bad.success, true);
  assert.ok(bad.data.nutritionWarning, 'scan surfaces the warning');
  assert.match(bad.data.nutritionWarning, /do not match the macros/);

  const out = await correctMorselsRecord();
  assert.equal(out.corrected, 1);

  const fixed = await callBarcode('028000215804');
  assert.equal(fixed.success, true);
  assert.equal(fixed.data.nutritionWarning, undefined);
  assert.equal(fixed.data.calories, 70);
  assert.equal(fixed.data.carbs, 9);
  assert.equal(fixed.data.fat, 4);
});

before(async () => {
  if (!URI) return;
  const mongoose = require('mongoose');
  if (mongoose.connection.readyState !== 1) await mongoose.connect(URI);
  await mongoose.connection.dropDatabase();
});

after(async () => {
  if (!URI) return;
  const mongoose = require('mongoose');
  await mongoose.connection.close();
});
