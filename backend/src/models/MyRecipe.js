const mongoose = require('mongoose');
const { foodLineItemSchema, nutritionSchema } = require('./schemas/foodSnapshot');

/**
 * A client's OWN recipe, saved from the food logger (Jake 2026-12-10).
 * The coach has no rows here any more (Jake 2026-12-13): her profile
 * recipes are global CoachRecipes, and old coach rows are promoted once.
 *
 * Deliberately NOT the legacy Nutra Vida `Recipe` model (unused by the app,
 * servings/instructions/photos, client-trusted totals) and never a
 * CoachRecipe: a MyRecipe is private to the one client who saved it, is
 * invisible on Diana's menu and to every other client, and is only ever
 * read back through the owner-scoped queries in services/myRecipeService.
 *
 * Items are full food SNAPSHOTS (name, serving, macros) plus the amount the
 * client actually logged, so a later edit to the food database — or a food
 * that only ever existed as an AI estimate / quick add — can never change
 * what she saved. `totals` is always recomputed server-side from those
 * snapshots; the client's arithmetic is never stored.
 */
const myRecipeSchema = new mongoose.Schema(
  {
    tenantId: { type: String, required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    // The meal she saved it as — a label and the default slot type, not a
    // lock: logging it into a different slot is her call.
    mealType: { type: String, enum: ['breakfast', 'lunch', 'dinner', 'snack'], required: true },
    items: { type: [foodLineItemSchema], required: true },
    // Required on every NEW save (enforced in the service, not here, so
    // recipes saved before the rule still load). GridFS, served only to
    // the owner through /my-recipes/:id/photo.
    photoFileId: { type: mongoose.Schema.Types.ObjectId, default: null },
    photoContentType: { type: String, default: null },
    totals: nutritionSchema,
    // Fast paths: the recipes she actually reaches for come first.
    timesLogged: { type: Number, default: 0 },
    lastLoggedAt: { type: Date, default: null },
    // Only ever set on a COACH-owned row the one-time promotion could not
    // publish honestly (no stored category, unusable items): it stays here,
    // flagged with the reason, instead of being guessed onto the menu.
    promotionSkippedReason: { type: String, default: null },
  },
  { timestamps: true }
);

myRecipeSchema.index({ tenantId: 1, userId: 1, lastLoggedAt: -1, updatedAt: -1 });
// Account deletion queries by user alone, no tenant.
myRecipeSchema.index({ userId: 1 });

module.exports = mongoose.model('MyRecipe', myRecipeSchema);
