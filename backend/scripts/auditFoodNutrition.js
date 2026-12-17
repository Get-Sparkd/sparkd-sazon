/**
 * Audit the built-in food data with the calorie-vs-macro consistency
 * check (src/utils/nutritionValidation). Read-only: prints every record
 * whose stated calories disagree with its macros beyond the rounding
 * tolerance. Run: node scripts/auditFoodNutrition.js
 *
 * Note: the food model carries no alcohol-grams field, so alcoholic
 * catalog rows flag here — alcohol contributes 7 kcal/g that the 4/4/9
 * math cannot see. Those are expected flags, not data errors.
 */
const { GETSPARKD_FOODS } = require('../src/data/getsparkdFoods');
const { CATALOG } = require('../src/data/menu/catalog');
const { checkNutritionConsistency } = require('../src/utils/nutritionValidation');

function auditSet(label, rows, pick) {
  const flagged = [];
  for (const row of rows) {
    const food = pick(row);
    const check = checkNutritionConsistency(food);
    if (check.flagged) flagged.push({ name: food.name, ...check });
  }
  console.log(`\n${label}: ${rows.length} records, ${flagged.length} flagged`);
  for (const f of flagged) {
    console.log(`  ⚠️  ${f.name}: stated ${f.statedCalories} kcal vs ${f.derivedCalories} kcal from macros (gap ${f.gap})`);
  }
  return flagged.length;
}

const seedFlagged = auditSet('GETSPARKD_FOODS (seed)', GETSPARKD_FOODS, (f) => f);
const catalogFlagged = auditSet('Menu catalog ingredients', CATALOG, (c) => ({
  name: c.name,
  calories: c.calories,
  protein: c.protein,
  carbs: c.carbs,
  fat: c.fat,
  fiber: c.fiber,
}));

console.log(`\nTotal flagged: ${seedFlagged + catalogFlagged}`);
