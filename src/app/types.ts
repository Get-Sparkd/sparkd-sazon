// Shared domain types (moved out of the old mockData module).

export interface FoodItem {
  id: string;
  gsId?: string;
  /** Backend snapshot id (search foods); AI / quick-add items may have none. */
  foodId?: string;
  name: string;
  brand?: string;
  source?: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber?: number;
  sugar?: number;
  sodium?: number;
  servingSize: number;
  servingUnit: string;
  emoji?: string;
  /** Set by the barcode endpoint when the values contradict themselves
   *  (calories vs macros) — the user corrects from the package label. */
  nutritionWarning?: string;
}

export interface Meal {
  id: string;
  type: 'breakfast' | 'lunch' | 'dinner' | 'snack';
  foodItem: FoodItem;
  quantity: number;
  timestamp: Date;
  photoUrls?: string[];
  /** Spark'd Sazon: when set, this logged meal fills that day's slot. */
  sazonDate?: string;
  sazonSlotId?: string;
}

export interface UserProfile {
  height: number; // cm
  weight: number; // kg
  targetWeight?: number; // kg — optional ongoing goal
  gender: 'male' | 'female' | 'other';
  age: number;
  mealPreferences?: {
    breakfast: number;
    lunch: number;
    dinner: number;
    snacks: number;
  };
  activityLevel: 'sedentary' | 'light' | 'moderate' | 'active' | 'very-active';
  goal: 'lose' | 'maintain' | 'build';
  dailyCalories: number;
  targetsSource?: 'coach' | 'calculated';
  macros: {
    protein: number;
    carbs: number;
    fat: number;
    fiber?: number;
  };
  stepGoal?: number | null;
  activeCalorieGoal?: number | null;
  exerciseGoalMinutes?: number | null;
  sleepGoalMinutes?: number | null;
}
