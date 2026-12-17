const { searchFoods, getFoodById } = require('../services/fdcService');
const { searchGetSparkdFoods, GETSPARKD_FOODS } = require('../data/getsparkdFoods');
const GetSparkdFood    = require('../models/GetSparkdFood');
const DailyFoodDataset = require('../models/DailyFoodDataset');
const { lookupBarcode, getBarcodeCandidates } = require('../services/barcodeService');
const { nutritionWarning } = require('../utils/nutritionValidation');
const mixpanel = require('../config/mixpanel');

// ─── Shared normaliser ────────────────────────────────────────────────────────

/**
 * Map a lean Mongoose doc from either GetSparkdFood or DailyFoodDataset
 * to the FoodItem shape the frontend expects.
 */
function normaliseDoc(doc) {
  const isDS = !!doc.dsId;
  return {
    id:          isDS ? doc.dsId : doc.gsId,
    fdcId:       null,
    name:        doc.name,
    brand:       doc.brand  || (isDS ? 'Daily Foods Dataset' : 'Spark\'d Sazon'),
    calories:    doc.calories,
    protein:     doc.protein,
    carbs:       doc.carbs,
    fat:         doc.fat,
    fiber:       doc.fiber  ?? 0,
    sugar:       doc.sugar  ?? 0,
    sodium:      doc.sodium ?? 0,
    servingSize: doc.servingSize,
    servingUnit: doc.servingUnit,
    servingNote: doc.servingNote || '',
    source:      isDS ? 'daily_dataset' : 'getsparkd',
    dataType:    isDS ? 'Daily Dataset' : 'Spark\'d Sazon',
  };
}

function normaliseDocs(docs) {
  return docs.map(normaliseDoc);
}

// ─── MongoDB search helpers ───────────────────────────────────────────────────

/**
 * Search a food collection using full-text + regex fallback.
 * Works for both GetSparkdFood and DailyFoodDataset since they share
 * the same schema shape (name, aliases, isActive).
 */
async function searchCollection(Model, query, limit) {
  // 1. Text search (fast, relevance-ranked)
  const textResults = await Model.find(
    { $text: { $search: query }, isActive: true, nutritionIncomplete: { $ne: true } },
    { score: { $meta: 'textScore' } }
  )
    .sort({ score: { $meta: 'textScore' } })
    .limit(limit)
    .lean();

  if (textResults.length >= 3) return textResults;

  // 2. Regex supplement for partial / prefix matches
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex   = new RegExp(escaped, 'i');

  const regexResults = await Model.find({
    $or: [{ name: regex }, { aliases: regex }],
    isActive: true, nutritionIncomplete: { $ne: true },
  })
    .limit(limit)
    .lean();

  // Merge — text results first, then regex-only additions
  const seen = new Set(textResults.map((f) => String(f._id)));
  const combined = [
    ...textResults,
    ...regexResults.filter((f) => !seen.has(String(f._id))),
  ];

  return combined.slice(0, limit);
}

// ─── Controllers ─────────────────────────────────────────────────────────────

/**
 * GET /api/v1/foods/search?q=chicken&pageSize=25&page=1
 *
 * Search priority:
 *  1. GetSparkd MongoDB collection  — co-founder-verified, always first
 *  2. Daily Foods Dataset           — 651-item reference DB, searched next
 *  3. USDA FoodData Central         — fills any remaining slots
 */
const searchFoodsController = async (req, res) => {
  try {
    const { q, pageSize = 25, page = 1 } = req.query;
    const limit = Math.min(parseInt(pageSize) || 25, 50);

    if (!q || q.trim().length < 1) {
      return res.status(400).json({
        success: false,
        message: 'Search query "q" is required',
      });
    }

    const query = q.trim();

    // ── Step 1: GetSparkd MongoDB ─────────────────────────────────────────────
    let gsResults = [];
    try {
      const dbCount = await GetSparkdFood.estimatedDocumentCount();
      if (dbCount > 0) {
        const docs = await searchCollection(GetSparkdFood, query, limit);
        gsResults = normaliseDocs(docs);
        // A menu-only database (seed:menu ran, seed:foods did not) has no
        // verified gs-* foods; the in-memory list must still be searchable
        // for the logger instead of vanishing behind menu ingredients.
        const verifiedInDb = await GetSparkdFood.countDocuments({ gsId: /^gs-(?!barcode-)/ });
        if (!verifiedInDb) {
          const have = new Set(gsResults.map((r) => r.id));
          gsResults = [...gsResults,
            ...searchGetSparkdFoods(query).filter((r) => !have.has(r.id))].slice(0, limit);
        }
      } else {
        console.warn('[foodSearch] GetSparkd collection empty — using in-memory fallback');
        gsResults = searchGetSparkdFoods(query);
      }
    } catch (err) {
      console.warn('[foodSearch] GetSparkd DB query failed:', err.message);
      gsResults = searchGetSparkdFoods(query);
    }

    if (gsResults.length >= limit) {
      return res.json({
        success: true,
        data: gsResults.slice(0, limit),
        pagination: { totalHits: gsResults.length, currentPage: 1, totalPages: 1, pageSize: limit },
      });
    }

    // ── Step 2: Daily Foods Dataset ───────────────────────────────────────────
    let dsResults = [];
    const remainingAfterGS = limit - gsResults.length;

    try {
      const dsCount = await DailyFoodDataset.estimatedDocumentCount();
      if (dsCount > 0) {
        const docs = await searchCollection(DailyFoodDataset, query, remainingAfterGS);
        // De-duplicate against GetSparkd results by name
        const gsNameSet = new Set(gsResults.map((f) => f.name.toLowerCase().trim()));
        dsResults = normaliseDocs(docs).filter(
          (f) => !gsNameSet.has(f.name.toLowerCase().trim())
        );
      }
    } catch (err) {
      console.warn('[foodSearch] Daily Dataset DB query failed:', err.message);
    }

    const combinedSoFar = [...gsResults, ...dsResults];

    if (combinedSoFar.length >= limit) {
      return res.json({
        success: true,
        data: combinedSoFar.slice(0, limit),
        pagination: { totalHits: combinedSoFar.length, currentPage: 1, totalPages: 1, pageSize: limit },
      });
    }

    // ── Step 3: USDA FoodData Central ─────────────────────────────────────────
    const remainingAfterDS = limit - combinedSoFar.length;
    let usdaFoods = [];

    try {
      const usdaResult = await searchFoods(query, {
        pageSize: remainingAfterDS * 2,
        pageNumber: parseInt(page) || 1,
      });

      const allNameSet = new Set(combinedSoFar.map((f) => f.name.toLowerCase().trim()));
      usdaFoods = usdaResult.foods
        .filter((f) => !allNameSet.has(f.name.toLowerCase().trim()))
        .slice(0, remainingAfterDS);
    } catch (err) {
      console.warn('[foodSearch] USDA query failed:', err.message);
    }

    const combined = [...combinedSoFar, ...usdaFoods];

    res.json({
      success: true,
      data: combined,
      pagination: {
        totalHits: combined.length,
        currentPage: parseInt(page) || 1,
        totalPages: 1,
        pageSize: limit,
      },
    });
  } catch (error) {
    console.error('Food search error:', error.message);
    res.status(500).json({
      success: false,
      message: 'Failed to search food database',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * GET /api/v1/foods/:fdcId
 *
 * ID routing:
 *   gs-*    → GetSparkd MongoDB collection (falls back to in-memory array)
 *   ds-*    → Daily Foods Dataset MongoDB collection
 *   numeric → USDA FoodData Central
 */
const getFoodByIdController = async (req, res) => {
  try {
    const { fdcId } = req.params;

    if (!fdcId) {
      return res.status(400).json({ success: false, message: 'A valid food ID is required' });
    }

    // ── GetSparkd item ────────────────────────────────────────────────────────
    if (String(fdcId).startsWith('gs-')) {
      let food = null;

      try {
        const doc = await GetSparkdFood.findOne({ gsId: fdcId, isActive: true }).lean();
        if (doc) food = normaliseDoc(doc);
      } catch (err) {
        console.warn('[getFoodById] GetSparkd DB lookup failed:', err.message);
      }

      // In-memory fallback
      if (!food) {
        const match = GETSPARKD_FOODS.find((f) => f.id === fdcId);
        if (match) food = { ...match, dataType: 'Spark\'d Sazon', source: 'getsparkd' };
      }

      if (!food) {
        return res.status(404).json({ success: false, message: `Food "${fdcId}" not found` });
      }

      return res.json({ success: true, data: food });
    }

    // ── Daily Dataset item ────────────────────────────────────────────────────
    if (String(fdcId).startsWith('ds-')) {
      let food = null;

      try {
        const doc = await DailyFoodDataset.findOne({ dsId: fdcId, isActive: true }).lean();
        if (doc) food = normaliseDoc(doc);
      } catch (err) {
        console.warn('[getFoodById] Daily Dataset DB lookup failed:', err.message);
      }

      if (!food) {
        return res.status(404).json({ success: false, message: `Food "${fdcId}" not found` });
      }

      return res.json({ success: true, data: food });
    }

    // ── USDA item ─────────────────────────────────────────────────────────────
    if (isNaN(Number(fdcId))) {
      return res.status(400).json({ success: false, message: 'A valid FDC ID is required' });
    }

    const food = await getFoodById(fdcId);
    res.json({ success: true, data: food });
  } catch (error) {
    console.error('Food lookup error:', error.message);
    const isNotFound = error.message.includes('not found');
    res.status(isNotFound ? 404 : 500).json({
      success: false,
      message: isNotFound ? error.message : 'Failed to fetch food details',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * GET /api/v1/foods/barcode/:upc
 *
 * Look up a food item by UPC/EAN barcode.
 * Priority:
 *   1. GetSparkd DB  — previously-scanned item, returns instantly
 *   2. Open Food Facts → USDA FDC  — external lookup on cache miss
 *
 * After every successful external lookup the result is upserted into the
 * GetSparkd collection so the next scan for the same barcode is instant
 * and the food shows up first in regular name searches.
 */
const getFoodByBarcodeController = async (req, res) => {
  try {
    const { upc } = req.params;

    if (!upc || !/^\d{6,14}$/.test(upc.trim())) {
      return res.status(400).json({ success: false, message: 'A valid UPC/EAN barcode is required (6–14 digits)' });
    }

    const cleanUpc = upc.trim();
    mixpanel.track(req.user, 'food_barcode_scanned', { upc: cleanUpc });
    const barcodeCandidates = getBarcodeCandidates(cleanUpc);
    const gsId     = `gs-barcode-${cleanUpc}`;

    // ── 1. GetSparkd DB cache (previously-scanned items) ─────────────────────
    try {
      const cached = await GetSparkdFood.findOne({
        isActive: true,
        $or: [
          { barcode: { $in: barcodeCandidates } },
          { barcodeIdentifiers: { $in: barcodeCandidates } },
        ],
      }).lean();
      if (cached) {
        const data = normaliseDoc(cached);
        // A cached record can still contradict its own package label
        // (calories vs macros) — surface that at scan time so the user
        // can correct it from the package before logging.
        const warning = nutritionWarning(data);
        if (warning) data.nutritionWarning = warning;
        return res.json({ success: true, data });
      }
    } catch (cacheErr) {
      console.warn('[barcode] DB cache check failed:', cacheErr.message);
    }

    // ── 2. External lookup ────────────────────────────────────────────────────
    const food = await lookupBarcode(cleanUpc);

    // ── 3. Handle name-only results (product found but no nutrition data) ────
    if (food._nameOnly) {
      console.log(`[barcode] Name-only result for ${cleanUpc}: "${food.name}" — prompting user to search by name`);
      return res.json({
        success: true,
        data: food,
        nameOnly: true,
        message: `Found "${food.name}" but nutrition data is not available. Try searching by name to log it.`,
      });
    }

    // ── 4. Persist to GetSparkd DB so future scans are instant ───────────────
    // A scan result whose calories contradict its macros is NOT cached:
    // caching it would serve the same bad values to every later scan.
    // The user sees the warning and can correct the values from the
    // package label before logging; the label wins.
    const scanWarning = nutritionWarning(food);
    if (scanWarning) {
      food.nutritionWarning = scanWarning;
      console.warn(`[barcode] Scan result for ${cleanUpc} failed the calorie/macro check — not caching: ${scanWarning}`);
    }
    if (!scanWarning) try {
      await GetSparkdFood.findOneAndUpdate(
        { gsId },
        {
          $set: {
            gsId,
            name:        food.name,
            brand:       food.brand        || '',
            aliases:     food.brand        ? [food.brand] : [],
            calories:    food.calories,
            protein:     food.protein,
            carbs:       food.carbs,
            fat:         food.fat,
            fiber:       food.fiber        ?? 0,
            sugar:       food.sugar        ?? 0,
            sodium:      food.sodium       ?? 0,
            servingSize: food.servingSize,
            servingUnit: food.servingUnit,
            servingNote: food.servingNote  || '',
            barcode:     food.barcode || cleanUpc,
            source:      'barcode',
            isActive:    true,
          },
          $addToSet: {
            barcodeIdentifiers: { $each: barcodeCandidates },
          },
        },
        { upsert: true, new: true }
      );
      console.log(`[barcode] Saved "${food.name}" (${cleanUpc}) to GetSparkd DB`);
    } catch (saveErr) {
      // Non-fatal — user still receives the result
      console.warn('[barcode] Failed to persist to GetSparkd DB:', saveErr.message);
    }

    res.json({ success: true, data: food });
  } catch (error) {
    const isNotFound = error.message.includes('No product found');
    res.status(isNotFound ? 404 : 500).json({
      success: false,
      message: isNotFound ? 'Product not found — try searching by name' : 'Barcode lookup failed',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

module.exports = { searchFoodsController, getFoodByIdController, getFoodByBarcodeController };
