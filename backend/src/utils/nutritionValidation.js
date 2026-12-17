/**
 * Calorie-vs-macro consistency check for food records.
 *
 * A food's stated calories should roughly equal the calories its macros
 * imply: protein 4 kcal/g + carbs 4 kcal/g + fat 9 kcal/g. Fiber is
 * counted at ~2 kcal/g instead of 4 (standard Atwater convention), so
 * when fiber is known it is split out of total carbs before the math.
 *
 * Tolerance: a record is flagged when the gap exceeds BOTH 25 kcal and
 * 20% of the stated calories. Label rounding alone (calories to the
 * nearest 10, macros to the nearest gram) can move a small serving by
 * roughly 15-20 kcal, and keto-style labels that state net-carb calories
 * sit just under this band, so the check stays quiet for honest rounding
 * but catches records whose macro fields are simply wrong (e.g. the
 * Nestlé morsels record: 70 stated cal vs 13 kcal of macros per serving).
 *
 * This is a warning, never a block: a real branded label wins over 4/4/9
 * math (existing keto-label precedent). The GetSparkdFood data model
 * carries no alcohol-grams field, so alcohol (7 kcal/g) is not part of
 * the math; catalog ingredient rows that are alcoholic drinks will flag
 * here and should be read with that limitation in mind.
 */

const MIN_GAP_KCAL = 25;
const MIN_GAP_RATIO = 0.2;

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * @param {{calories?: number, protein?: number, carbs?: number, fat?: number, fiber?: number}} food
 * @returns {{ statedCalories: number, derivedCalories: number, gap: number, flagged: boolean }}
 */
function checkNutritionConsistency(food = {}) {
  const statedCalories = num(food.calories);
  const protein = num(food.protein);
  const carbs = num(food.carbs);
  const fat = num(food.fat);
  const fiber = Math.min(num(food.fiber), carbs);

  const derivedCalories =
    protein * 4 + (carbs - fiber) * 4 + fiber * 2 + fat * 9;
  const gap = Math.abs(statedCalories - derivedCalories);
  const flagged =
    statedCalories > 0 &&
    gap > MIN_GAP_KCAL &&
    gap > statedCalories * MIN_GAP_RATIO;

  return {
    statedCalories,
    derivedCalories: Math.round(derivedCalories),
    gap: Math.round(gap),
    flagged,
  };
}

/**
 * Human-readable warning for a flagged record, or null when consistent.
 * @param {object} food
 * @returns {string|null}
 */
function nutritionWarning(food = {}) {
  const check = checkNutritionConsistency(food);
  if (!check.flagged) return null;
  return (
    `Calories (${check.statedCalories}) do not match the macros ` +
    `(${check.derivedCalories} kcal from protein/carbs/fat) — a ${check.gap} kcal gap. ` +
    'Check the values against the package label; the label wins.'
  );
}

module.exports = {
  checkNutritionConsistency,
  nutritionWarning,
  NUTRITION_TOLERANCE: { minGapKcal: MIN_GAP_KCAL, minGapRatio: MIN_GAP_RATIO },
};
