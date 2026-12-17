import { apiClient } from './api';
import { shrinkPhoto } from './photoUpload';
import { API_BASE_URL } from './apiBase';

/**
 * Spark'd Sazon API — typed to the v1 contract.
 * Base is apiClient's /api/v1; every response is { success, data }.
 * All scaling / redistribution math is the server's: the client renders
 * budgets and scaled portions exactly as returned.
 */

export interface Macros {
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
}

export type SlotType = 'breakfast' | 'lunch' | 'dinner' | 'snack';
export type RecipeCategory = SlotType;
export type MenuTab = 'breakfasts' | 'lunch_dinners' | 'snacks';
export type IngredientTag = 'protein' | 'carb' | 'fat' | 'fixed';
/** How far the server could adjust a recipe ('fixed' = amounts stay put,
 *  e.g. an alcohol pour). Absent on older responses. */
export type ScalingKind = 'scaled' | 'fixed' | 'partial';
/** 'slot' = portioned to a real meal's reserved budget; 'typical' = a
 *  representative meal budget (browsing, planner), not a specific day. */
export type BudgetKind = 'slot' | 'typical';

export type SlotWeights = Record<SlotType, number>;
export type MealCounts = Record<SlotType, number>;

export interface SazonConfig {
  weights: SlotWeights;
  paywallEnabled: boolean;
}

export type TargetsSource = 'coach' | 'calculated';

export interface SazonSetup {
  configured: boolean;
  targets: Macros | null;
  targetsSource: TargetsSource | null;
  mealCounts: MealCounts;
  weights: SlotWeights;
}

/** Optional calculator (server does the math; metric only on the wire). */
export interface CalculatorInputs {
  heightCm: number;
  weightKg: number;
  age: number;
  gender: 'male' | 'female' | 'other';
  activityLevel: 'sedentary' | 'light' | 'moderate' | 'active' | 'very-active';
  goal: 'lose' | 'maintain' | 'build';
}

export interface CalculatedMacros {
  targets: Macros;
  fiber: number;
  inputs: CalculatorInputs;
  explanation: string;
  sources: Array<{ label: string; ref: string; url: string }>;
}

export interface ScaledIngredient {
  foodId: string;
  name: string;
  amount: number;
  unit: string;
  baseAmount: number;
  tag: IngredientTag;
  macros: Macros;
  servingNote?: string | null;
  /** Day snapshots only: the snapshot's own saved nutrition can reprice
   * this amount, so the portion editor may offer steppers for it. Absent
   * (menu browsing) or false = shown as written, never editable. */
  adjustable?: boolean;
}

export interface ScaledRecipe {
  id: string;
  name: string;
  description: string;
  category: RecipeCategory;
  photoUrl: string | null;
  prepTimeMinutes: number;
  cookTimeMinutes: number;
  instructions: string[];
  budget: Macros | null;
  macros: Macros;
  fit: { score: number; label: string; deltas: Macros } | null;
  isBestFit: boolean;
  /** Gentle pre-add heads-up from the server; informational only, never blocks adding. */
  caution?: string | null;
  ingredients: ScaledIngredient[];
  eligibleCategories?: SlotType[]; tags?: string[]; alcohol?: boolean;
  servingDefinition?: string | null; unquantifiedIngredients?: string[];
  scaling?: ScalingKind | null; budgetKind?: BudgetKind;
  /** Broken recipe (deleted food): no portion follows, only the message. */
  unavailable?: boolean; message?: string;
  /** New to the menu: leads its tab, newest first. */
  menuTopAt?: string | null;
}

/** One off-menu food the client logged, as the server grouped it. */
export interface LoggedMealItem {
  mealId: string;
  name: string;
  macros: Macros;
  myRecipeId?: string | null;
  myRecipeName?: string | null;
  photoUrl?: string | null;
}

/** A logged food that belongs to no slot (still deducted from the day). */
export interface UnassignedMeal extends LoggedMealItem {
  type: SlotType;
}

export interface SlotSelection {
  kind: 'recipe' | 'logged' | string;
  recipeId?: string;
  name: string;
  photoUrl: string | null;
  macros: Macros;
  ingredients?: ScaledIngredient[];
  instructions?: string[];
  mealIds?: string[];
  /** Logged slots only: every off-menu food in the slot, not just the first. */
  items?: LoggedMealItem[];
  /** Logged from her own recipe: its id/name (photoUrl is its photo). */
  myRecipeId?: string | null;
  myRecipeName?: string | null;
  /** 'plan' when Plan My Day auto-selected it (Shuffle may replace it);
   *  'manual' (or absent, e.g. logged) when the client chose it — planning
   *  and shuffling never touch those. */
  source?: 'plan' | 'manual';
  /** Planned vs eaten (Jake, 2026-12-17): a picked recipe is 'planned'
   * until the client marks it eaten; logged food is 'eaten' by definition.
   * Eaten and hand-portioned (portionsManual) meals are frozen — the rest
   * of the day re-solves around them, they never re-scale. */
  state?: 'planned' | 'eaten';
  portionsManual?: boolean;
  eatenAt?: string | null;
  scaling?: ScalingKind | null; alcohol?: boolean; tags?: string[];
  unquantifiedIngredients?: string[];
  description?: string; prepTimeMinutes?: number; cookTimeMinutes?: number;
  servingDefinition?: string | null; budget?: Macros | null;
}

/**
 * One recipe the server portioned for an EMPTY slot after the day has
 * actuals (Jake, 2026-12-11: off-menu lunch -> dinner proportions AND meal
 * suggestions adjust automatically). Optional on the wire: a blank day
 * sends none, and an older server that does not send the field at all
 * renders exactly the clean empty slot it always did.
 */
export interface SlotSuggestion {
  recipeId: string;
  name: string;
  photoUrl: string | null;
  /** Portioned to this slot's rebalanced budget — not Diana's base serving. */
  macros: Macros;
  fit?: { score?: number; label?: string; deltas?: Macros } | string | null;
  /** Server honesty line when the portion cannot really carry the budget. */
  caution?: string | null;
  why?: string | null;
  budget?: Macros | null;
  budgetKind?: BudgetKind;
  scaling?: ScalingKind | null;
}

export interface DaySlot {
  id: string;
  type: SlotType;
  index: number;
  label: string;
  weight: number;
  status: 'empty' | 'recipe' | 'logged';
  /** 'planned' | 'eaten' once the slot is filled; null while empty. */
  state?: 'planned' | 'eaten' | null;
  budget: Macros | null;
  selection: SlotSelection | null;
  /** Empty slots only, and only once the day has actuals. Never on a blank day. */
  suggestions?: SlotSuggestion[];
}

export type GuidanceState =
  | 'on_track' | 'protein_gap' | 'carbs_tight' | 'fat_tight' | 'calories_tight'
  | 'under' | 'over' | 'inconsistent' | 'complete';
export type GuidanceTone = 'calm' | 'watch' | 'over' | 'complete';
export type GuidanceFocus = 'protein' | 'carbs' | 'fat' | 'calories' | null;

/** One server-ranked recipe, already scaled for one specific slot. */
export interface SuggestedRecipe {
  recipeId: string;
  name: string;
  photoUrl: string | null;
  slotId: string;
  slotLabel: string;
  slotType: SlotType;
  macros: Macros;
  budget: Macros;
  fit: { score: number; label: string; deltas: Macros };
  why: string;
}

/**
 * Warnings only. Null on a blank day and while the day is on track; non-null
 * for at-risk states (protein gap, something tight, under, over, inconsistent)
 * and for the complete-day summary. Recipe suggestions do not ride along
 * here: they live on the empty slot itself (DaySlot.suggestions), and only
 * once the day has actuals — a blank day stays clean.
 * All wording and ranking is the server's; the client only renders it.
 */
export interface SazonGuidance {
  state: GuidanceState;
  tone: GuidanceTone;
  focus: GuidanceFocus;
  headline: string;
  detail: string;
  notes: string[];
  suggestions: SuggestedRecipe[];
}

export interface SazonToday {
  date: string;
  targets: Macros;
  consumed: Macros;
  remaining: Macros;
  guidance: SazonGuidance | null;
  /** Always [] from the server now — kept in the wire type only. Post-actuals
   *  suggestions arrive per empty slot (DaySlot.suggestions), never here. */
  quickAdds: SuggestedRecipe[];
  /** Macros logged outside any slot (plain Macros; mealIds if the server sends them). */
  unassigned: (Macros & { mealIds?: string[] }) | { macros: Macros; mealIds?: string[] } | null;
  /** The foods behind `unassigned`, so nothing logged is ever invisible.
   *  Slotless meals are mapped to a slot of their meal type server-side;
   *  only what truly fits no slot lands here. */
  unassignedMeals: UnassignedMeal[];
  slots: DaySlot[];
}

/** One meal Plan My Day auto-selected, already portioned by the server. */
export interface SazonDayPlanItem {
  slotId: string;
  slotLabel: string;
  slotType: SlotType;
  recipeId: string;
  name: string;
  photoUrl: string | null;
  macros: Macros;
  budget: Macros;
  fit: { score: number; label: string; deltas: Macros } | null;
  why: string;
}

/**
 * Plan My Day, already applied — there is no preview. `day` is the full
 * day after the server auto-selected the meals, so the client just swaps
 * it into state. `note` carries the server's plain wording when the
 * deterministic fallback built the day instead of the AI planner.
 */
export interface SazonAppliedPlan {
  day: SazonToday;
  source: 'ai' | 'fallback';
  note: string | null;
  plannedSlotIds: string[];
  items: SazonDayPlanItem[];
}

export interface SazonMenu {
  tab: MenuTab;
  slotId: string | null;
  budget: Macros | null;
  budgetKind?: BudgetKind;
  recipes: ScaledRecipe[];
  /** Recipes the server could not portion (e.g. a deleted food), so the
   *  menu can say some are missing instead of silently shrinking. */
  unavailable?: Array<{ id?: string; recipeId?: string; name?: string; message?: string }> | number;
}

export interface PlannerRecipe {
  id: string; name: string; description: string; category: SlotType;
  photoUrl: string | null; budget: Macros; macros: Macros;
  fit: { score: number; label: string; deltas: Macros };
  ingredients: ScaledIngredient[]; ingredientNames: string[];
  eligibleCategories?: SlotType[]; plannerKind?: SlotType; tags?: string[]; alcohol?: boolean;
  scaling?: ScalingKind | null; budgetKind?: BudgetKind;
}
/** Grocery Planner horizons: exactly 1, 3 or 7 days. */
export type PlannerDays = 1 | 3 | 7;
export interface SazonPlanner {
  days: PlannerDays; targets: Macros; mealCounts: MealCounts;
  catalog: PlannerRecipe[];
  selections: Array<{ recipeId: string; times: number; recipe: PlannerRecipe }>;
  unavailable: Array<{ recipeId: string; times: number; message: string }>;
  recentIds: string[];
  groceries: Array<{ key: string; foodId: string; name: string; unit: string; amount: number;
    display: string; exact: string; count: { n: number; label: string } | null; group: string; servingNote: string; household: string | null; checked: boolean;
    need?: { amount: number; unit: string; display: string };
    buy?: { packages: number; packageLabel: string; leftover: number; packageUnit: string; display: string; basis: string } | null;
    checkPantry?: boolean; gramsOnly?: boolean; purchaseNote?: string | null;
    contributors: Array<{ recipeId: string; name: string; photoUrl: string | null; category: SlotType;
      times: number; unit: string; amountPerPortion: number; amount: number; display: string }> }>;
  coverage: Array<{ kind: SlotType; occasions: number; planned: number; unplanned: number; over: number }>;
  averageDailyMacros: Macros; budgetKind?: BudgetKind;
  summary: { days: number; portions: number; ingredients: number; checked: number; occasions: number };
}
export interface CoachFood {
  foodId: string;
  name: string;
  brand?: string | null;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  servingSize: number;
  servingUnit: string;
  servingNote?: string | null;
  catalog?: { hasCatalog: boolean; aisle: string | null; defaultRole: IngredientTag | null;
    packages: Array<{ label: string }>; purchase: { foodId: string; cookedYield: number } | null;
    pantryStaple: boolean; gramsOnly: boolean };
}

export interface CoachRecipeIngredient {
  foodId: string;
  name: string;
  amount: number;
  unit: string;
  tag: IngredientTag;
  macros: Macros;
}

export interface CoachRecipe {
  id: string;
  name: string;
  description: string;
  category: RecipeCategory;
  status: 'draft' | 'published';
  photoUrl: string | null;
  prepTimeMinutes: number;
  cookTimeMinutes: number;
  instructions: string[];
  ingredients: CoachRecipeIngredient[];
  macros: Macros;
  eligibleCategories?: SlotType[]; tags?: string[]; alcohol?: boolean;
  reviewFlags?: string[]; statedMacros?: Macros | null; variancePercent?: number | null;
  servingDefinition?: string | null; unquantifiedIngredients?: string[];
  menuTopAt?: string | null; menuTab?: string | null; coachPersonal?: boolean;
  publishWhenComplete?: boolean; publishBlockedReason?: string;
  incompleteFoods?: Array<{ foodId: string; name: string; missing: string[] }>;
}

export interface CoachRecipeBody {
  name: string;
  description: string;
  category: RecipeCategory;
  prepTimeMinutes: number;
  cookTimeMinutes: number;
  instructions: string[];
  ingredients: Array<{ foodId: string; amount: number; tag: IngredientTag }>;
  status?: 'draft' | 'published';
}

export interface CoachPreview {
  budget: Macros;
  scaled: ScaledRecipe;
}

/** Local YYYY-MM-DD (never toISOString — that shifts the day near midnight). */
export function localDateString(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return localDateString(new Date(y, m - 1, d + days));
}


/**
 * photoUrl arrives null, '/menu-photos/<id>.webp' (static CDN book photo,
 * same origin, no token), or '/sazon/recipes/<id>/photo' relative to the
 * API base (coach upload). <img> can't send the Authorization header, so
 * for the API path only, the token rides as a query param.
 */
export function sazonPhotoUrl(photoUrl: string | null | undefined): string | null {
  if (!photoUrl) return null;
  if (photoUrl.startsWith('/menu-photos/')) return photoUrl;
  if (/^https?:\/\//i.test(photoUrl) || photoUrl.startsWith('data:') || photoUrl.startsWith('blob:')) return photoUrl;
  const token = localStorage.getItem('accessToken');
  const sep = photoUrl.includes('?') ? '&' : '?';
  return `${API_BASE_URL}${photoUrl.startsWith('/') ? '' : '/'}${photoUrl}${token ? `${sep}token=${encodeURIComponent(token)}` : ''}`;
}

function unwrap<T>(res: { success: boolean; data?: T; message?: string }, fallback: string): T {
  if (!res.success || res.data === undefined || res.data === null) {
    throw new Error(res.message || fallback);
  }
  return res.data;
}

function qs(params: Record<string, string | undefined | null>): string {
  const p = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => { if (v) p.set(k, v); });
  const s = p.toString();
  return s ? `?${s}` : '';
}

export const sazonService = {
  async getConfig(): Promise<SazonConfig> {
    return unwrap(await apiClient.get<SazonConfig>('/sazon/config'), 'Could not load app settings');
  },

  async getSetup(): Promise<SazonSetup> {
    return unwrap(await apiClient.get<SazonSetup>('/sazon/setup'), 'Could not load your setup');
  },

  async saveSetup(
    targets: Macros, mealCounts: MealCounts, date: string = localDateString(),
    extra: { targetsSource?: TargetsSource; calculatorInputs?: CalculatorInputs } = {},
  ): Promise<SazonSetup> {
    return unwrap(
      await apiClient.put<SazonSetup>('/sazon/setup', { targets, mealCounts, date, ...extra }),
      'Could not save your setup',
    );
  },

  /** Preview only — writes nothing. Applying/saving is the client's call. */
  async calculateMacros(inputs: CalculatorInputs): Promise<CalculatedMacros> {
    return unwrap(
      await apiClient.post<CalculatedMacros>('/sazon/setup/calculate-macros', inputs),
      'Could not calculate your macros',
    );
  },

  async getToday(date: string = localDateString()): Promise<SazonToday> {
    return unwrap(await apiClient.get<SazonToday>(`/sazon/today${qs({ date })}`), 'Could not load your day');
  },

  async getMenu(tab: MenuTab, date: string, slotId?: string | null): Promise<SazonMenu> {
    return unwrap(
      await apiClient.get<SazonMenu>(`/sazon/menu${qs({ tab, date, slotId })}`),
      'Could not load the menu',
    );
  },

  async getRecipe(id: string, date: string, slotId?: string | null): Promise<ScaledRecipe> {
    return unwrap(
      await apiClient.get<ScaledRecipe>(`/sazon/recipes/${encodeURIComponent(id)}${qs({ date, slotId })}`),
      'Could not load that recipe',
    );
  },

  async chooseRecipe(slotId: string, date: string, recipeId: string): Promise<SazonToday> {
    return unwrap(
      await apiClient.post<SazonToday>(`/sazon/today/slots/${encodeURIComponent(slotId)}/recipe`, { date, recipeId }),
      'Could not add that meal',
    );
  },

  async clearSlot(slotId: string, date: string): Promise<SazonToday> {
    return unwrap(
      await apiClient.delete<SazonToday>(`/sazon/today/slots/${encodeURIComponent(slotId)}${qs({ date })}`),
      'Could not clear that meal',
    );
  },

  /**
   * Planned vs eaten — every call returns the full updated day, so the
   * screen swaps it into state in place (never a navigation away).
   * setSlotPortions freezes the meal at the client's amounts;
   * useBasePortions restores Diana's written amounts exactly;
   * resetSlotPortions hands a still-planned meal back to auto-portioning;
   * markSlotEaten freezes the meal at the amounts showing.
   */
  async setSlotPortions(
    slotId: string, date: string,
    portions: Array<{ foodId: string; amount: number; index?: number }>,
  ): Promise<SazonToday> {
    return unwrap(
      await apiClient.put<SazonToday>(`/sazon/today/slots/${encodeURIComponent(slotId)}/portions`, { date, portions }),
      'Could not save those portions',
    );
  },

  async useBasePortions(slotId: string, date: string): Promise<SazonToday> {
    return unwrap(
      await apiClient.post<SazonToday>(`/sazon/today/slots/${encodeURIComponent(slotId)}/portions/base`, { date }),
      'Could not restore the base amounts',
    );
  },

  async resetSlotPortions(slotId: string, date: string): Promise<SazonToday> {
    return unwrap(
      await apiClient.post<SazonToday>(`/sazon/today/slots/${encodeURIComponent(slotId)}/portions/auto`, { date }),
      'Could not reset to auto portions',
    );
  },

  async markSlotEaten(slotId: string, date: string): Promise<SazonToday> {
    return unwrap(
      await apiClient.post<SazonToday>(`/sazon/today/slots/${encodeURIComponent(slotId)}/eaten`, { date }),
      'Could not mark that meal as eaten',
    );
  },

  /**
   * Plan My Day — auto-selects AND applies in one call, no preview.
   * shuffle:false fills only the empty slots. shuffle:true replaces only
   * the auto-planned slots (selection.source === 'plan') with a fresh roll
   * (hence the nonce); manual choices and logged meals are never touched
   * either way. Returns the full day after applying. Rate-limited
   * server-side, so a 429 arrives with the server's own message.
   */
  async planDay(date: string, opts: { shuffle: boolean; nonce?: string }): Promise<SazonAppliedPlan> {
    return unwrap(
      await apiClient.post<SazonAppliedPlan>('/sazon/today/plan', {
        date, apply: true, shuffle: opts.shuffle,
        ...(opts.nonce ? { nonce: opts.nonce } : {}),
      }),
      opts.shuffle ? 'Could not shuffle your planned meals' : 'Could not plan your day',
    );
  },

  async getPlanner(): Promise<SazonPlanner> {
    return unwrap(await apiClient.get<SazonPlanner>('/sazon/planner'), 'Could not load your planner');
  },
  async savePlanner(days: PlannerDays, selections: Array<{ recipeId: string; times?: number | null }>): Promise<SazonPlanner> {
    return unwrap(await apiClient.put<SazonPlanner>('/sazon/planner', { days, selections }), 'Could not save your planner');
  },
  async savePlannerChecks(checked: string[]): Promise<SazonPlanner> {
    return unwrap(await apiClient.put<SazonPlanner>('/sazon/planner/checks', { checked }), 'Could not save your list');
  },

  // ── Coach ──────────────────────────────────────────────────────────────────

  async coachSearchFoods(q: string): Promise<CoachFood[]> {
    const data = unwrap(
      await apiClient.get<CoachFood[] | { foods: CoachFood[] }>(`/sazon/coach/foods${qs({ q })}`),
      'Food search failed',
    );
    return Array.isArray(data) ? data : data.foods ?? [];
  },

  async coachListRecipes(): Promise<CoachRecipe[]> {
    const data = unwrap(
      await apiClient.get<CoachRecipe[] | { recipes: CoachRecipe[] }>('/sazon/coach/recipes'),
      'Could not load your recipes',
    );
    return Array.isArray(data) ? data : data.recipes ?? [];
  },

  async coachGetRecipe(id: string): Promise<CoachRecipe> {
    return unwrap(
      await apiClient.get<CoachRecipe>(`/sazon/coach/recipes/${encodeURIComponent(id)}`),
      'Could not load that recipe',
    );
  },

  async coachCreateRecipe(body: CoachRecipeBody): Promise<CoachRecipe> {
    return unwrap(await apiClient.post<CoachRecipe>('/sazon/coach/recipes', body), 'Could not save the recipe');
  },

  async coachUpdateRecipe(id: string, body: CoachRecipeBody): Promise<CoachRecipe> {
    return unwrap(
      await apiClient.put<CoachRecipe>(`/sazon/coach/recipes/${encodeURIComponent(id)}`, body),
      'Could not save the recipe',
    );
  },

  async coachDeleteRecipe(id: string): Promise<void> {
    const res = await apiClient.delete(`/sazon/coach/recipes/${encodeURIComponent(id)}`);
    if (!res.success) throw new Error(res.message || 'Could not delete the recipe');
  },

  async coachSetPublished(id: string, published: boolean): Promise<CoachRecipe> {
    return unwrap(
      await apiClient.post<CoachRecipe>(`/sazon/coach/recipes/${encodeURIComponent(id)}/publish`, { published }),
      'Could not update the recipe',
    );
  },

  async coachUploadPhoto(id: string, file: File): Promise<CoachRecipe> {
    const form = new FormData();
    const photo = await shrinkPhoto(file, { maxDimension: 1600 }); // photoUpload.ts
    form.append('photo', photo, photo.name);
    return unwrap(
      await apiClient.postForm<CoachRecipe>(`/sazon/coach/recipes/${encodeURIComponent(id)}/photo`, form),
      'Photo upload failed',
    );
  },

  async coachPreview(input: {
    recipeId?: string;
    recipe?: CoachRecipeBody;
    targets: Macros;
    mealCounts: MealCounts;
    slotType: SlotType;
  }): Promise<CoachPreview> {
    return unwrap(await apiClient.post<CoachPreview>('/sazon/coach/preview', input), 'Preview unavailable');
  },
};
