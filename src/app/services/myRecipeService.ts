import { apiClient } from './api';
import type { FoodItem, Meal } from '../types';
import type { Macros, SazonToday, SlotType } from './sazonService';

/**
 * My Recipes + the logger's fast paths. A saved recipe is the client's own:
 * private snapshots of foods she logged, totals computed by the server, and
 * logged again at exactly the saved amounts times the servings she picks —
 * Diana's recipes are portioned to the slot, hers never are.
 */

export interface RecipeItem {
  foodItem: FoodItem;
  quantity: number;
  macros: Macros & { fiber?: number };
}

export interface MyRecipe {
  id: string;
  name: string;
  mealType: SlotType;
  photoUrl: string | null;
  items: RecipeItem[];
  totals: Macros & { fiber?: number };
  timesLogged: number;
  lastLoggedAt: string | null;
  /** Coach only: this is the global menu record, not a private copy. */
  global?: boolean; status?: 'draft' | 'published'; category?: SlotType;
  menuTab?: string | null; menuTopAt?: string | null;
  unpromoted?: boolean; promotionSkippedReason?: string;
}

export interface RecentFood {
  foodItem: FoodItem;
  quantity: number;
  macros: Macros & { fiber?: number };
  mealType: SlotType;
  lastLoggedAt: string;
  timesLogged: number;
}

/** What one whole-meal log did: the meals, their totals, and the real new day. */
export interface LoggedMealResult {
  meals: Meal[];
  totals: Macros & { fiber?: number };
  date: string;
  slotId: string | null;
  mealType: SlotType;
  day: SazonToday | null;
  multiplier?: number;
  recipe?: MyRecipe;
}

export type StagedItem = { foodItem: FoodItem; quantity: number };

interface BackendMeal {
  _id: string; type: SlotType; foodItem: FoodItem; quantity: number;
  timestamp: string; sazonDate?: string; sazonSlotId?: string;
}

const toMeal = (m: BackendMeal): Meal => ({
  id: m._id, type: m.type, foodItem: m.foodItem, quantity: m.quantity,
  timestamp: new Date(m.timestamp), sazonDate: m.sazonDate, sazonSlotId: m.sazonSlotId,
});

function unwrap<T>(res: { success: boolean; data?: T; message?: string }, fallback: string): T {
  if (!res.success || res.data === undefined || res.data === null) {
    throw new Error(res.message || fallback);
  }
  return res.data;
}

type RawResult = Omit<LoggedMealResult, 'meals'> & { meals: BackendMeal[] };
const toResult = (r: RawResult): LoggedMealResult => ({ ...r, meals: r.meals.map(toMeal) });

export const myRecipeService = {
  async list(): Promise<MyRecipe[]> {
    return unwrap(await apiClient.get<MyRecipe[]>('/my-recipes'), 'Could not load your recipes');
  },
  async recentFoods(): Promise<RecentFood[]> {
    return unwrap(await apiClient.get<RecentFood[]>('/my-recipes/recent-foods'), 'Could not load your recent foods');
  },
  async create(name: string, mealType: SlotType, items: StagedItem[], photoBase64: string): Promise<MyRecipe> {
    return unwrap(await apiClient.post<MyRecipe>('/my-recipes', { name, mealType, items, photoBase64 }),
      'Could not save that recipe');
  },
  /** Save foods already logged — the server snapshots her stored meals. */
  async createFromMeals(name: string, mealType: SlotType, mealIds: string[], photoBase64: string): Promise<MyRecipe> {
    return unwrap(await apiClient.post<MyRecipe>('/my-recipes/from-meals', { name, mealType, mealIds, photoBase64 }),
      'Could not save that recipe');
  },
  async update(id: string, body: { name?: string; mealType?: SlotType; items?: StagedItem[]; photoBase64?: string }): Promise<MyRecipe> {
    return unwrap(await apiClient.put<MyRecipe>(`/my-recipes/${encodeURIComponent(id)}`, body),
      'Could not save those changes');
  },
  async remove(id: string): Promise<void> {
    unwrap(await apiClient.delete(`/my-recipes/${encodeURIComponent(id)}`), 'Could not delete that recipe');
  },
  /** A whole staged meal in one call — reflowed once, real new day back. */
  async logItems(body: { date: string; slotId: string | null; mealType: SlotType; items: StagedItem[] }): Promise<LoggedMealResult> {
    return toResult(unwrap(await apiClient.post<RawResult>('/my-recipes/log-items', body),
      'Could not log that meal'));
  },
  async logRecipe(id: string, body: { date: string; slotId: string | null; multiplier: number }): Promise<LoggedMealResult> {
    return toResult(unwrap(await apiClient.post<RawResult>(
      `/my-recipes/${encodeURIComponent(id)}/log`, body), 'Could not log that recipe'));
  },
};

/** Macros of one item at its amount — the day ledger's own math, for display. */
export function itemMacros(item: StagedItem): Macros {
  const f = item.foodItem.servingSize > 0 ? item.quantity / item.foodItem.servingSize : 0;
  return {
    calories: (item.foodItem.calories || 0) * f,
    protein: (item.foodItem.protein || 0) * f,
    carbs: (item.foodItem.carbs || 0) * f,
    fat: (item.foodItem.fat || 0) * f,
  };
}

export function sumMacros(items: StagedItem[]): Macros {
  return items.reduce((acc, item) => {
    const m = itemMacros(item);
    return {
      calories: acc.calories + m.calories, protein: acc.protein + m.protein,
      carbs: acc.carbs + m.carbs, fat: acc.fat + m.fat,
    };
  }, { calories: 0, protein: 0, carbs: 0, fat: 0 });
}
