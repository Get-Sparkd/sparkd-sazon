const mongoose = require('mongoose');

/**
 * One client's recipe selections for one calendar date (YYYY-MM-DD string,
 * the client's date — never a server timestamp).
 *
 * Selections are SNAPSHOTS: the scaled ingredients, macros, name and photo
 * reference as chosen. Editing or unpublishing a coach recipe never rewrites
 * a day that already happened. Logged (off-menu) food is not copied here —
 * Meal records stay the source of truth and are matched by sazonDate/slot.
 *
 * setupSnapshot is the targets + meal counts the day was planned under,
 * stored at the plan's first write (and refreshed while the day is still
 * today/future). A past date computes from its snapshot, so changing
 * targets later never rewrites history. Absent on pre-snapshot plans,
 * which keep computing from the current setup.
 */
const macrosSchema = new mongoose.Schema(
  { calories: Number, protein: Number, carbs: Number, fat: Number },
  { _id: false }
);

const sazonDayPlanSchema = new mongoose.Schema(
  {
    tenantId: { type: String, required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true, match: [/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'] },
    setupSnapshot: {
      type: new mongoose.Schema({
        targets: { type: macrosSchema, required: true },
        mealCounts: {
          type: new mongoose.Schema(
            { breakfast: Number, lunch: Number, dinner: Number, snack: Number },
            { _id: false }
          ),
          required: true,
        },
      }, { _id: false }),
      default: null,
    },
    selections: [
      {
        _id: false,
        slotId: { type: String, required: true },
        recipeId: { type: mongoose.Schema.Types.ObjectId, ref: 'CoachRecipe', default: null },
        name: { type: String, required: true },
        photoUrl: { type: String, default: null },
        macros: { type: macrosSchema, required: true },
        // Scaled ingredient snapshot, exactly as served to the client:
        // [{foodId,name,amount,unit,baseAmount,tag,macros,servingNote}]
        ingredients: { type: [mongoose.Schema.Types.Mixed], default: [] },
        instructions: [{ type: String }],
        // The rest of the cookable detail, snapshotted with the portion so
        // Today never needs a second recipe fetch (and a coach edit or
        // unpublish never rewrites a planned day). Absent on old plans.
        description: { type: String, default: '' },
        prepTimeMinutes: { type: Number, default: 0 },
        cookTimeMinutes: { type: Number, default: 0 },
        alcohol: { type: Boolean, default: false },
        scaling: { type: String, enum: ['scaled', 'partial', 'fixed', null], default: null },
        servingDefinition: { type: String, default: null },
        unquantifiedIngredients: { type: [String], default: [] },
        // Nominal share + honest fit as last solved (display only; the
        // ledger always recomputes from macros).
        budget: { type: macrosSchema, default: null },
        fit: { type: mongoose.Schema.Types.Mixed, default: null },
        caution: { type: String, default: null },
        // 'plan' = auto-applied by Plan My Day (Shuffle may replace it);
        // anything else is the client's own pick and is never touched.
        source: { type: String, enum: ['manual', 'plan'], default: 'manual' },
        // Planned vs eaten (Jake, 2026-12-17): 'planned' = picked, not yet
        // eaten — auto-scaled and re-solved as the day changes. 'eaten' =
        // the client marked it eaten at the amounts shown; frozen forever,
        // never re-scaled. Absent on pre-state snapshots = 'planned'.
        state: { type: String, enum: ['planned', 'eaten'], default: 'planned' },
        // Portions were set by hand (steppers / "Use base amounts"): also
        // frozen — the solver leaves them alone and plans around them.
        portionsManual: { type: Boolean, default: false },
        eatenAt: { type: Date, default: null },
      },
    ],
    // Recent auto plans, most recent first: [[{slotId, recipeId}]] — Shuffle
    // rotation memory lives server-side now that there is no preview.
    shuffleHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  { timestamps: true }
);

sazonDayPlanSchema.index({ tenantId: 1, userId: 1, date: 1 }, { unique: true });
// Coach insights / planner recents query by user(s) + date range, no tenant.
sazonDayPlanSchema.index({ userId: 1, date: 1 });

module.exports = mongoose.model('SazonDayPlan', sazonDayPlanSchema);
