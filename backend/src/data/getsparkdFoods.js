/**
 * GetSparkd Proprietary Food Database
 * ─────────────────────────────────────
 * These values are verified by the GetSparkd team.
 * This database is ALWAYS searched before any external source (USDA, etc.).
 *
 * Macros are per the stated serving size.
 * All calorie values are exactly as provided by the co-founder.
 * Protein, carbs, and fat are set to be mathematically consistent with those calories
 * using standard macro profiles for each food.
 */

const GETSPARKD_FOODS = [
  // ─── PROTEINS ────────────────────────────────────────────────
  {
    id: 'gs-chicken-breast',
    name: 'Chicken Breast',
    brand: 'Spark\'d Sazon',
    calories: 136, protein: 28, carbs: 0, fat: 2.7,
    fiber: 0, sugar: 0, sodium: 74,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-chicken-thigh',
    name: 'Chicken Thigh',
    brand: 'Spark\'d Sazon',
    calories: 138, protein: 19, carbs: 0, fat: 7,
    fiber: 0, sugar: 0, sodium: 95,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-ground-turkey-99',
    name: 'Ground Turkey Breast (99% lean)',
    brand: 'Spark\'d Sazon',
    calories: 139, protein: 30, carbs: 0, fat: 2,
    fiber: 0, sugar: 0, sodium: 80,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-lean-ground-beef',
    name: 'Lean Ground Beef (93/7)',
    brand: 'Spark\'d Sazon',
    calories: 176, protein: 26, carbs: 0, fat: 8,
    fiber: 0, sugar: 0, sodium: 83,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-lean-ground-pork',
    name: 'Lean Ground Pork',
    brand: 'Spark\'d Sazon',
    calories: 205, protein: 22, carbs: 0, fat: 13,
    fiber: 0, sugar: 0, sodium: 70,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-steak',
    name: 'Steak',
    brand: 'Spark\'d Sazon',
    calories: 163, protein: 26, carbs: 0, fat: 6.5,
    fiber: 0, sugar: 0, sodium: 55,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-top-sirloin',
    name: 'Top Sirloin',
    brand: 'Spark\'d Sazon',
    calories: 163, protein: 26, carbs: 0, fat: 6.5,
    fiber: 0, sugar: 0, sodium: 55,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-turkey-breast-deli',
    name: 'Turkey Breast (Deli Slices)',
    brand: 'Spark\'d Sazon',
    calories: 106, protein: 21, carbs: 2, fat: 1.5,
    fiber: 0, sugar: 1, sodium: 480,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  // ─── FISH & SEAFOOD ──────────────────────────────────────────
  {
    id: 'gs-wild-salmon',
    name: 'Wild Salmon',
    brand: 'Spark\'d Sazon',
    calories: 175, protein: 25, carbs: 0, fat: 8.3,
    fiber: 0, sugar: 0, sodium: 59,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-tilapia',
    name: 'Tilapia',
    brand: 'Spark\'d Sazon',
    calories: 129, protein: 26, carbs: 0, fat: 2.7,
    fiber: 0, sugar: 0, sodium: 56,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-cod',
    name: 'Cod',
    brand: 'Spark\'d Sazon',
    calories: 113, protein: 25, carbs: 0, fat: 1.4,
    fiber: 0, sugar: 0, sodium: 78,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-shrimp',
    name: 'Shrimp',
    brand: 'Spark\'d Sazon',
    calories: 52, protein: 11, carbs: 0.5, fat: 0.6,
    fiber: 0, sugar: 0, sodium: 148,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-white-tuna-canned',
    name: 'White Tuna (Canned in Water)',
    brand: 'Spark\'d Sazon',
    calories: 130, protein: 29, carbs: 0, fat: 1.5,
    fiber: 0, sugar: 0, sodium: 310,
    servingSize: 113, servingUnit: 'g',
    source: 'getsparkd',
  },
  // ─── EGGS & DAIRY ─────────────────────────────────────────────
  {
    id: 'gs-egg-whole',
    name: 'Egg',
    brand: 'Spark\'d Sazon',
    calories: 72, protein: 6.3, carbs: 0.6, fat: 5,
    fiber: 0, sugar: 0.6, sodium: 71,
    servingSize: 1, servingUnit: 'whole',
    source: 'getsparkd',
  },
  {
    id: 'gs-egg-whites',
    name: 'Egg Whites',
    brand: 'Spark\'d Sazon',
    calories: 52, protein: 12, carbs: 0.7, fat: 0.2,
    fiber: 0, sugar: 0.7, sodium: 166,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'raw',
    source: 'getsparkd',
  },
  // ─── GRAINS & CARBS ───────────────────────────────────────────
  {
    id: 'gs-oats-40g-dry',
    name: 'Oats',
    brand: 'Spark\'d Sazon',
    calories: 113, protein: 4, carbs: 19.3, fat: 2.2,
    fiber: 3, sugar: 0.4, sodium: 1,
    servingSize: 40, servingUnit: 'g',
    servingNote: 'measured dry',
    source: 'getsparkd',
  },
  {
    id: 'gs-white-rice',
    name: 'White Rice',
    brand: 'Spark\'d Sazon',
    calories: 136, protein: 2.7, carbs: 30.7, fat: 0.3,
    fiber: 0.4, sugar: 0, sodium: 1,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-jasmine-rice',
    name: 'Jasmine Rice',
    brand: 'Spark\'d Sazon',
    calories: 136, protein: 2.7, carbs: 30.7, fat: 0.3,
    fiber: 0.4, sugar: 0, sodium: 1,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-brown-rice',
    name: 'Brown Rice',
    brand: 'Spark\'d Sazon',
    calories: 111, protein: 2.6, carbs: 23, fat: 0.9,
    fiber: 1.8, sugar: 0, sodium: 1,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-couscous',
    name: 'Couscous',
    brand: 'Spark\'d Sazon',
    calories: 110, protein: 3.8, carbs: 23.2, fat: 0.2,
    fiber: 1.4, sugar: 0, sodium: 5,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-chickpea-pasta',
    name: 'Chickpea Pasta',
    brand: 'Spark\'d Sazon',
    calories: 179, protein: 11.5, carbs: 27.5, fat: 2.5,
    fiber: 5, sugar: 2, sodium: 10,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-barilla-protein-pasta',
    name: 'Protein Plus Barilla Pasta',
    brand: 'Spark\'d Sazon',
    calories: 123, protein: 8, carbs: 19.5, fat: 1.5,
    fiber: 2, sugar: 1, sodium: 10,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-lentils',
    name: 'Lentils',
    brand: 'Spark\'d Sazon',
    calories: 116, protein: 9, carbs: 19, fat: 0.4,
    fiber: 7.9, sugar: 1.8, sodium: 2,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-black-beans',
    name: 'Black Beans',
    brand: 'Spark\'d Sazon',
    calories: 85, protein: 5.5, carbs: 15, fat: 0.3,
    fiber: 5.5, sugar: 0.3, sodium: 1,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  // ─── VEGETABLES ───────────────────────────────────────────────
  {
    id: 'gs-sweet-potato',
    name: 'Sweet Potato',
    brand: 'Spark\'d Sazon',
    calories: 129, protein: 1.6, carbs: 30, fat: 0.2,
    fiber: 3.3, sugar: 6.5, sodium: 36,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-yam',
    name: 'Yam',
    brand: 'Spark\'d Sazon',
    calories: 129, protein: 1.7, carbs: 30, fat: 0.2,
    fiber: 4.1, sugar: 0.5, sodium: 9,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-potato',
    name: 'Potato',
    brand: 'Spark\'d Sazon',
    calories: 89, protein: 2, carbs: 20, fat: 0.1,
    fiber: 1.5, sugar: 0.9, sodium: 6,
    servingSize: 100, servingUnit: 'g',
    servingNote: 'cooked weight',
    source: 'getsparkd',
  },
  {
    id: 'gs-carrots',
    name: 'Carrots',
    brand: 'Spark\'d Sazon',
    calories: 42, protein: 0.9, carbs: 9.2, fat: 0.2,
    fiber: 2.8, sugar: 4.7, sodium: 69,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-cauliflower',
    name: 'Cauliflower',
    brand: 'Spark\'d Sazon',
    calories: 25, protein: 1.9, carbs: 3.8, fat: 0.2,
    fiber: 2, sugar: 1.9, sodium: 30,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-green-beans',
    name: 'Green Beans',
    brand: 'Spark\'d Sazon',
    calories: 32, protein: 1.8, carbs: 5.8, fat: 0.2,
    fiber: 2.7, sugar: 3.3, sodium: 6,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-brussel-sprouts',
    name: 'Brussel Sprouts',
    brand: 'Spark\'d Sazon',
    aliases: ['brussels sprouts', 'brussels'],
    calories: 45, protein: 3.4, carbs: 7, fat: 0.3,
    fiber: 3.8, sugar: 1.7, sodium: 25,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-tomato',
    name: 'Tomato',
    brand: 'Spark\'d Sazon',
    calories: 18, protein: 0.9, carbs: 3.2, fat: 0.1,
    fiber: 1.2, sugar: 2.6, sodium: 5,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  // ─── FRUITS ───────────────────────────────────────────────────
  {
    id: 'gs-banana',
    name: 'Banana',
    brand: 'Spark\'d Sazon',
    calories: 89, protein: 1.1, carbs: 20.6, fat: 0.3,
    fiber: 2.6, sugar: 12.2, sodium: 1,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-red-apples',
    name: 'Red Apples',
    brand: 'Spark\'d Sazon',
    aliases: ['apple', 'apples'],
    calories: 53, protein: 0.3, carbs: 12.5, fat: 0.2,
    fiber: 2.4, sugar: 9.8, sodium: 1,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-blueberries',
    name: 'Blueberries',
    brand: 'Spark\'d Sazon',
    calories: 57, protein: 0.7, carbs: 13, fat: 0.3,
    fiber: 2.4, sugar: 9.6, sodium: 1,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-watermelon',
    name: 'Watermelon',
    brand: 'Spark\'d Sazon',
    calories: 30, protein: 0.6, carbs: 6.8, fat: 0.1,
    fiber: 0.4, sugar: 6.2, sodium: 1,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-cantaloupe',
    name: 'Cantaloupe',
    brand: 'Spark\'d Sazon',
    calories: 35, protein: 0.8, carbs: 7.6, fat: 0.1,
    fiber: 0.9, sugar: 7.9, sodium: 16,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-kiwi',
    name: 'Kiwi',
    brand: 'Spark\'d Sazon',
    aliases: ['kiwis', 'kiwifruit'],
    calories: 65, protein: 1.1, carbs: 14, fat: 0.5,
    fiber: 3, sugar: 8.9, sodium: 3,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-grapes',
    name: 'Grapes',
    brand: 'Spark\'d Sazon',
    calories: 65, protein: 0.6, carbs: 15.2, fat: 0.2,
    fiber: 0.9, sugar: 13.6, sodium: 2,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-pear',
    name: 'Pear',
    brand: 'Spark\'d Sazon',
    calories: 57, protein: 0.4, carbs: 13.6, fat: 0.1,
    fiber: 3.1, sugar: 9.8, sodium: 1,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  // ─── NUTS, SEEDS & FATS ───────────────────────────────────────
  {
    id: 'gs-avocado',
    name: 'Avocado',
    brand: 'Spark\'d Sazon',
    calories: 160, protein: 2, carbs: 8, fat: 13.5,
    fiber: 6.7, sugar: 0.7, sodium: 7,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-cashews',
    name: 'Cashews',
    brand: 'Spark\'d Sazon',
    calories: 170, protein: 4.5, carbs: 9.2, fat: 12.8,
    fiber: 0.9, sugar: 1.7, sodium: 3,
    servingSize: 30, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-peanut-butter',
    name: 'Peanut Butter',
    brand: 'Spark\'d Sazon',
    calories: 180, protein: 7, carbs: 6, fat: 14.2,
    fiber: 1.5, sugar: 2.5, sodium: 140,
    servingSize: 32, servingUnit: 'g',
    source: 'getsparkd',
  },
  // ─── CHICKEN PIZZA (co-founder custom items) ──────────────────
  {
    id: 'gs-chicken-pizza',
    name: 'Chicken Pizza',
    brand: 'Spark\'d Sazon',
    calories: 177, protein: 10, carbs: 18.8, fat: 6.3,
    fiber: 1, sugar: 2, sodium: 350,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  {
    id: 'gs-chicken-pizza-1',
    name: 'Chicken Pizza 1',
    brand: 'Spark\'d Sazon',
    calories: 167, protein: 9, carbs: 18.8, fat: 6.2,
    fiber: 1, sugar: 2, sodium: 320,
    servingSize: 100, servingUnit: 'g',
    source: 'getsparkd',
  },
  // ─── PANTRY / BAKING ──────────────────────────────────────────
  {
    // Values are the Nestlé Toll House package label (label wins):
    // 1 Tbsp (14 g) = 70 cal, fat 4 g, carbs 9 g, sugars 8 g, sodium 0.
    // Label states protein "<1 g" and fiber "<1 g"; 0.5 g each is used,
    // consistent with USDA semi-sweet chocolate chips (~0.5 g per 14 g).
    id: 'gs-semi-sweet-chocolate-morsels',
    name: 'Semi-Sweet Morsels',
    brand: 'Nestlé Toll House',
    calories: 70, protein: 0.5, carbs: 9, fat: 4,
    fiber: 0.5, sugar: 8, sodium: 0,
    servingSize: 14, servingUnit: 'g',
    servingNote: '1 Tbsp',
    barcode: '028000215804',
    barcodeIdentifiers: ['028000215804', '0028000215804'],
    source: 'getsparkd',
  },
];

// ─── Normalise helper ─────────────────────────────────────────────────────────
function normaliseText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Search the GetSparkd proprietary food database.
 * Scores each entry by how many query tokens match its name or aliases.
 * Exact-name matches are ranked highest.
 *
 * @param {string} query
 * @returns {Array} Matching food items, best match first, in the FoodItem shape
 */
function searchGetSparkdFoods(query) {
  if (!query || query.trim().length === 0) return [];

  const normQuery = normaliseText(query);
  const tokens = normQuery.split(' ').filter((t) => t.length >= 2);
  if (tokens.length === 0) return [];

  const scored = GETSPARKD_FOODS.map((food) => {
    const normName    = normaliseText(food.name);
    const normAliases = (food.aliases || []).map(normaliseText);
    const allNames    = [normName, ...normAliases];

    // Exact full match → highest score
    if (allNames.some((n) => n === normQuery)) return { food, score: 1000 };
    // Name starts with query → very high
    if (allNames.some((n) => n.startsWith(normQuery))) return { food, score: 900 };
    // Query starts with the name (e.g. query = "chicken breast grilled")
    if (allNames.some((n) => normQuery.startsWith(n))) return { food, score: 800 };

    // Token-based scoring
    const tokenScore = tokens.reduce((acc, token) => {
      if (allNames.some((n) => n === token)) return acc + 20;        // exact token match
      if (allNames.some((n) => n.startsWith(token))) return acc + 10; // prefix
      if (allNames.some((n) => n.includes(token))) return acc + 5;    // substring
      return acc;
    }, 0);

    return { food, score: tokenScore };
  });

  return scored
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ food }) => food);
}

/**
 * Build a compact reference table string for injection into AI prompts.
 * Returns a text block listing every food with its per-serving macros.
 */
function buildGetSparkdReference() {
  const lines = GETSPARKD_FOODS.map((f) => {
    const note = f.servingNote ? ` (${f.servingNote})` : '';
    return `• ${f.name}: ${f.calories} cal | P:${f.protein}g C:${f.carbs}g F:${f.fat}g — per ${f.servingSize}${f.servingUnit}${note}`;
  });
  return lines.join('\n');
}

module.exports = { GETSPARKD_FOODS, searchGetSparkdFoods, buildGetSparkdReference };
