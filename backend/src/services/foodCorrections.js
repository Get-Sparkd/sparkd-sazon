/**
 * One-off data corrections for food records known to be wrong in the
 * live database. Each correction is value-gated: it only writes when the
 * stored record still matches the known-bad values, so a record someone
 * already fixed by hand is never overwritten. Corrections touch the
 * GetSparkdFood record only — meals already logged keep the snapshot
 * they were logged with.
 */

const GetSparkdFood = require('../models/GetSparkdFood');

// ─── Nestlé Toll House semi-sweet morsels ────────────────────────────────
// The barcode-cached record for UPC 028000215804 carried the right
// calories and serving weight but wrong macro fields: per 14 g serving
// it read 70 cal / 0P / 1C / 1F. The package label for the same 14 g
// serving reads 70 cal, fat 4 g, carbs 9 g, sugars 8 g, sodium 0, with
// protein "<1 g" and fiber "<1 g" — stored as 0.5 g each, consistent
// with USDA semi-sweet chocolate chips (~0.5 g per 14 g).
const MORSELS_UPCS = ['028000215804', '0028000215804'];
const MORSELS_BAD = { calories: 70, protein: 0, carbs: 1, fat: 1, servingSize: 14 };
const MORSELS_LABEL = {
  name: 'Semi-Sweet Morsels',
  brand: 'Nestlé Toll House',
  calories: 70,
  protein: 0.5,
  carbs: 9,
  fat: 4,
  fiber: 0.5,
  sugar: 8,
  sodium: 0,
  servingSize: 14,
  servingUnit: 'g',
  barcode: '028000215804',
  barcodeIdentifiers: MORSELS_UPCS,
};

const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;

/** True when the record still holds the known-bad morsels values. */
function isKnownBadMorsels(doc) {
  if (!doc) return false;
  return (
    near(doc.calories, MORSELS_BAD.calories) &&
    near(doc.protein, MORSELS_BAD.protein) &&
    near(doc.carbs, MORSELS_BAD.carbs) &&
    near(doc.fat, MORSELS_BAD.fat) &&
    near(doc.servingSize, MORSELS_BAD.servingSize)
  );
}

/** True when the record already holds the package-label values. */
function isLabelMorsels(doc) {
  if (!doc) return false;
  return (
    near(doc.calories, MORSELS_LABEL.calories) &&
    near(doc.protein, MORSELS_LABEL.protein) &&
    near(doc.carbs, MORSELS_LABEL.carbs) &&
    near(doc.fat, MORSELS_LABEL.fat) &&
    near(doc.servingSize, MORSELS_LABEL.servingSize)
  );
}

/**
 * Correct the live morsels record(s) to the package label. A record is
 * eligible when it is identified by the package UPC (barcode fields or
 * the barcode-cache gsId) or when it is a morsels-named record still
 * holding the known-bad values. Records already at label values are a
 * no-op; records with any other values are left untouched.
 *
 * @param {object} [model] GetSparkdFood model (injectable for tests)
 * @returns {Promise<{checked: number, corrected: number, alreadyCorrect: number, skipped: number}>}
 */
async function correctMorselsRecord(model = GetSparkdFood) {
  const candidates = await model.find({
    $or: [
      { barcode: { $in: MORSELS_UPCS } },
      { barcodeIdentifiers: { $in: MORSELS_UPCS } },
      { gsId: { $in: MORSELS_UPCS.map((upc) => `gs-barcode-${upc}`) } },
      { name: /morsel/i },
      { gsId: 'gs-semi-sweet-chocolate-morsels' },
    ],
  });

  let corrected = 0;
  let alreadyCorrect = 0;
  let skipped = 0;

  for (const doc of candidates) {
    if (isLabelMorsels(doc)) {
      alreadyCorrect += 1;
      continue;
    }
    if (!isKnownBadMorsels(doc)) {
      skipped += 1;
      continue;
    }
    // Re-check the gate inside the update filter so a concurrent hand
    // fix between the read and the write is never overwritten.
    const res = await model.updateOne(
      {
        _id: doc._id,
        calories: MORSELS_BAD.calories,
        protein: MORSELS_BAD.protein,
        carbs: MORSELS_BAD.carbs,
        fat: MORSELS_BAD.fat,
        servingSize: MORSELS_BAD.servingSize,
      },
      { $set: MORSELS_LABEL }
    );
    if (res && (res.modifiedCount === 1 || res.nModified === 1)) corrected += 1;
    else skipped += 1;
  }

  return { checked: candidates.length, corrected, alreadyCorrect, skipped };
}

/** Boot entry point: run every food correction, failure-isolated. */
async function runFoodCorrections() {
  const out = await correctMorselsRecord();
  if (out.corrected) {
    console.log(`🍫 Morsels food correction: ${out.corrected} record(s) set to the package label values.`);
  }
  return out;
}

module.exports = {
  correctMorselsRecord,
  runFoodCorrections,
  isKnownBadMorsels,
  isLabelMorsels,
  MORSELS_UPCS,
  MORSELS_BAD,
  MORSELS_LABEL,
};
