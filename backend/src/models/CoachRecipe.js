const mongoose = require('mongoose');
const { foodSnapshotSchema } = require('./schemas/foodSnapshot');

/**
 * A recipe Diana (the coach) publishes for every client.
 *
 * Global, like GetSparkdFood — deliberately NOT tenant-scoped: each user has
 * their own tenantId in this codebase, so a tenant filter here would hide
 * the coach's menu from her clients. Writes are coach-only (requireCoach);
 * clients only ever see status 'published'.
 *
 * Ingredients normally reference GetSparkdFood.gsId plus a base amount in
 * that food's servingUnit, and macros are computed server-side from the
 * food record. A recipe the coach saved from her own logger / My Recipes
 * can also carry the exact food snapshot she saved (a USDA, daily-dataset,
 * AI-estimate or quick-add food has no GetSparkdFood row): that snapshot is
 * the ingredient's nutrition source, never a hand-typed recipe total, and
 * no food is invented to hold it. Jake (2026-12-13): everything the coach
 * creates lives in this one global record — there is no private coach copy.
 */
const coachRecipeSchema = new mongoose.Schema(
  {
    coachId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },
    category: { type: String, enum: ['breakfast', 'lunch', 'dinner', 'snack'], required: true, index: true },
    status: { type: String, enum: ['draft', 'published'], default: 'draft', index: true },
    prepTimeMinutes: { type: Number, default: 0, min: 0 },
    cookTimeMinutes: { type: Number, default: 0, min: 0 },
    instructions: [{ type: String }],
    ingredients: [
      {
        _id: false,
        foodId: { type: String, required: true, trim: true }, // GetSparkdFood.gsId
        amount: { type: Number, required: true, min: 0 },     // in the food's servingUnit
        tag: { type: String, enum: ['protein', 'carb', 'fat', 'fixed'], default: 'fixed' },
        // Menu-import provenance (absent for panel-created recipes): the line
        // as written, its normalization into the food unit for ONE serving,
        // the whole-recipe amount, and the store form when it differs.
        originalText: { type: String, default: null },
        writtenQuantity: { type: Number, default: null },
        writtenUnit: { type: String, default: null },
        normalizedAmount: { type: Number, default: null },
        normalizedUnit: { type: String, default: null },
        wholeRecipeAmount: { type: Number, default: null },
        prepNote: { type: String, default: '' },
        optional: { type: Boolean, default: false },
        substitution: { type: String, default: null },
        conversion: { type: String, default: null },
        scaleBounds: { type: mongoose.Schema.Types.Mixed, default: null },
        purchaseFoodId: { type: String, default: null },
        // Coach logger / My Recipes snapshot (see header). Absent for
        // panel, MCP and book recipes, which use the food record alone.
        snapshot: { type: foodSnapshotSchema, default: null },
      },
    ],
    // Lunch & Dinner book dishes: category stays the primary slot, this is
    // every slot the dish can fill (scaled to that slot). Empty = [category].
    eligibleCategories: { type: [String], default: [] },
    tags: { type: [String], default: [] },
    alcohol: { type: Boolean, default: false },
    servingsMade: { type: Number, default: null },
    servingDefinition: { type: String, default: null },
    // Printed book macros, preserved for review only — scaling always uses
    // macros computed from ingredients. variancePercent = computed vs printed kcal.
    statedMacros: { type: mongoose.Schema.Types.Mixed, default: null },
    variancePercent: { type: Number, default: null },
    source: { type: mongoose.Schema.Types.Mixed, default: null }, // {book, page, section, notes}
    sourceIngredients: { type: [mongoose.Schema.Types.Mixed], default: [] },
    unquantifiedIngredients: { type: [String], default: [] },
    reviewFlags: { type: [String], default: [] },
    // Stable caller-supplied ID for idempotent MCP imports (src/mcp).
    // Null for recipes created in the coach panel; unique per coach below.
    externalId: { type: String, default: null, trim: true },
    // Diana's menu position within the recipe's client tab (MCP reorder_menu
    // writes 10, 20, 30…; lunch and dinner share one tab, so one field is
    // enough). Null = never ordered: after ordered recipes, alphabetical.
    sortOrder: { type: Number, default: null },
    // When this dish most recently joined the menu as a NEW dish (Jake,
    // 2026-12-13: "all of her new things should go at the top"). Recipes
    // carrying it lead their tab, newest first; null = the existing seeded
    // / explicitly reordered menu, whose sortOrder is preserved below them.
    // An explicit reorder_menu clears it for that tab (her order wins), and
    // unpublishing clears it so a later publish is new again.
    menuTopAt: { type: Date, default: null },
    // Created through the coach's own profile paths (Menu > My Recipes,
    // Save as my recipe from the logger) — the same global record, flagged
    // only so those screens can list and edit it in place.
    coachPersonal: { type: Boolean, default: false },
    // Idempotent promotion of a pre-2026-12-13 private coach MyRecipe.
    promotedFromMyRecipeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    // Auto-publish was requested at creation but an ingredient label is
    // still incomplete: publish (at the top) the moment it completes.
    // False for an explicit draft, which stays a draft until she says so.
    publishWhenComplete: { type: Boolean, default: false },
    timesLogged: { type: Number, default: 0 },
    lastLoggedAt: { type: Date, default: null },
    // Photo in GridFS, served via GET /sazon/recipes/:id/photo
    photoFileId: { type: mongoose.Schema.Types.ObjectId, default: null },
    photoContentType: { type: String, default: null },
    // True = Diana uploaded this GridFS photo (it overrides the static book
    // photo). False = seeded book photo, served statically from the CDN.
    // Null = pre-flag row; seedMenu.classifyRecipePhotos backfills it from
    // GridFS metadata at backend init.
    photoIsCoachUpload: { type: Boolean, default: null },
  },
  { timestamps: true }
);

coachRecipeSchema.index({ status: 1, category: 1, name: 1 });
// Menu tabs match published recipes by eligible slot (multikey).
coachRecipeSchema.index({ status: 1, eligibleCategories: 1 });
coachRecipeSchema.index(
  { coachId: 1, externalId: 1 },
  { unique: true, partialFilterExpression: { externalId: { $type: 'string' } } }
);

coachRecipeSchema.index(
  { promotedFromMyRecipeId: 1 },
  { unique: true, partialFilterExpression: { promotedFromMyRecipeId: { $type: 'objectId' } } }
);

module.exports = mongoose.model('CoachRecipe', coachRecipeSchema);
