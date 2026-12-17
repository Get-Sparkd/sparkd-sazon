import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChefHat, Loader2, PenLine, Plus, Sparkles } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { mealService } from '../services/mealService';
import { captureAnchor, restoreAnchor } from '../lib/keepInPlace';
import { useAuth } from '../context/AuthContext';
import sparkdMark from '../../assets/sparkd-mark.png';
import sparkdSazonLogo from '../../assets/sparkd-sazon-logo.png';
import {
  localDateString,
  sazonPhotoUrl,
  sazonService,
  type DaySlot,
  type GuidanceTone,
  type Macros,
  type MenuTab,
  type SlotSelection,
  type SlotType,
  type SazonToday,
  type UnassignedMeal,
} from '../services/sazonService';

/** Shared Spark'd Sazon pieces — white, sleek, gold. */

/** Jake's real SPARK'D swoosh mark (derived from the supplied logo file, never redrawn). */
export function BrandMark({ className = 'h-9 w-auto' }: { className?: string }) {
  return <img src={sparkdMark} alt="Spark'd Sazon" className={`${className} object-contain flex-shrink-0`} />;
}

/** Full lockup: original black mark + SPARK'D wordmark, SAZON in gold serif capitals. */
export function BrandLockup({ className = 'w-32 h-auto' }: { className?: string }) {
  return <img src={sparkdSazonLogo} alt="Spark'd Sazon" className={`${className} object-contain`} />;
}

/**
 * Diana — her real cookbook photo (public/diana-coach.webp, holding a
 * plate), cropped toward her face. If it ever fails to load, a quiet
 * burgundy monogram, never a broken image or a stand-in face.
 */
export function CoachAvatar({ className = 'w-10 h-10 text-[18px]' }: { className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span aria-label="Diana" role="img"
        className={`${className} sazon-display rounded-full grid place-items-center flex-shrink-0 border border-[var(--sazon-border)] bg-[#F3E6E9] text-[var(--sazon-burgundy)]`}>
        D
      </span>
    );
  }
  return (
    <img src="/diana-coach.webp" alt="Diana" decoding="async" onError={() => setFailed(true)}
      className={`${className} rounded-full object-cover object-[50%_12%] flex-shrink-0 border border-[var(--sazon-border)] bg-[#F3E6E9]`} />
  );
}

export const SLOT_PLURALS: Record<SlotType, string> = {
  breakfast: 'Breakfasts', lunch: 'Lunches', dinner: 'Dinners', snack: 'Snacks',
};

/** Server fit labels, in words a client would use. */
export function fitLabel(label: string): string {
  return ({ best: 'Fits well', good: 'Fairly close', fair: 'A stretch for this meal', poor: 'Well off this budget' } as Record<string, string>)[label] ?? label;
}

export const SLOT_LABELS: Record<SlotType, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snack: 'Snack',
};

export const MENU_TABS: Array<{ key: MenuTab; label: string }> = [
  { key: 'breakfasts', label: 'Breakfasts' },
  { key: 'lunch_dinners', label: 'Lunch / Dinners' },
  { key: 'snacks', label: 'Snacks' },
];

export function tabForSlotType(type: SlotType): MenuTab {
  if (type === 'breakfast') return 'breakfasts';
  if (type === 'snack') return 'snacks';
  return 'lunch_dinners';
}

/** Which slot types a recipe category can fill (lunch and dinner share a menu). */
export function slotTypesForCategory(category: SlotType): SlotType[] {
  if (category === 'lunch' || category === 'dinner') return ['lunch', 'dinner'];
  return [category];
}

export const r0 = (n: number) => Math.round(n ?? 0);
/** One decimal (two under 1, so 0.25 tsp stays 0.25), never a trailing .0. */
export const fmtAmount = (n: number) => {
  const step = Math.abs(n ?? 0) < 1 ? 100 : 10;
  return String(Math.round((n ?? 0) * step) / step);
};

// Units that inflect; abbreviations (g, ml, tsp, tbsp, oz) and "each" don't.
const UNIT_FORMS: Record<string, [string, string]> = {
  slice: ['slice', 'slices'], slices: ['slice', 'slices'],
  teaspoon: ['teaspoon', 'teaspoons'], teaspoons: ['teaspoon', 'teaspoons'],
  tablespoon: ['tablespoon', 'tablespoons'], tablespoons: ['tablespoon', 'tablespoons'],
  cup: ['cup', 'cups'], cups: ['cup', 'cups'],
  pinch: ['pinch', 'pinches'], pinches: ['pinch', 'pinches'],
  clove: ['clove', 'cloves'], cloves: ['clove', 'cloves'],
  leaf: ['leaf', 'leaves'], leaves: ['leaf', 'leaves'],
  splash: ['splash', 'splashes'], splashes: ['splash', 'splashes'],
  dash: ['dash', 'dashes'], dashes: ['dash', 'dashes'],
  serving: ['serving', 'servings'], servings: ['serving', 'servings'],
  piece: ['piece', 'pieces'], pieces: ['piece', 'pieces'],
  packet: ['packet', 'packets'], packets: ['packet', 'packets'],
  bottle: ['bottle', 'bottles'], bottles: ['bottle', 'bottles'],
  wedge: ['wedge', 'wedges'], wedges: ['wedge', 'wedges'],
  scoop: ['scoop', 'scoops'], scoops: ['scoop', 'scoops'],
  can: ['can', 'cans'], cans: ['can', 'cans'],
  handful: ['handful', 'handfuls'], handfuls: ['handful', 'handfuls'],
  bunch: ['bunch', 'bunches'], bunches: ['bunch', 'bunches'],
  squirt: ['squirt', 'squirts'], squirts: ['squirt', 'squirts'],
  gram: ['gram', 'grams'], grams: ['gram', 'grams'],
};

/** Plural follows the amount AS DISPLAYED ("1 slice", "1.5 slices"). */
export function fmtUnit(amount: number, unit: string): string {
  const words = (unit ?? '').trim().split(/\s+/);
  const forms = UNIT_FORMS[words[words.length - 1]?.toLowerCase()];
  if (!forms) return unit;
  words[words.length - 1] = fmtAmount(amount) === '1' ? forms[0] : forms[1];
  return words.join(' ');
}
export const fmtQty = (amount: number, unit: string) => `${fmtAmount(amount)} ${fmtUnit(amount, unit)}`;

// ── Honest macro deltas ──────────────────────────────────────────────────────
// Deltas are always derived from the ROUNDED numbers on screen, so a line
// never disagrees with the tiles above it by a gram.
export const MACRO_KEYS: Array<keyof Macros> = ['calories', 'protein', 'carbs', 'fat'];
/** A whole day counts as materially off past these (the server guidance's
 *  own complete-day thresholds). */
export const DAY_OFF: Macros = { calories: 75, protein: 8, carbs: 8, fat: 8 };
/** One meal against its budget. */
export const MEAL_OFF: Macros = { calories: 50, protein: 5, carbs: 5, fat: 3 };

export const displayedDelta = (macros: Macros, reference: Macros, key: keyof Macros) =>
  r0(macros[key]) - r0(reference[key]);

export function materiallyOff(macros: Macros, reference: Macros, thresholds: Macros = DAY_OFF) {
  return MACRO_KEYS
    .map((key) => ({ key, diff: displayedDelta(macros, reference, key) }))
    .filter(({ key, diff }) => Math.abs(diff) > thresholds[key]);
}

/** "120 cal over" / "12g protein under" — never a negative remaining. */
export function deltaText(key: keyof Macros, diff: number): string {
  const amount = key === 'calories' ? `${Math.abs(diff)} cal` : `${Math.abs(diff)}g ${key}`;
  return `${amount} ${diff > 0 ? 'over' : 'under'}`;
}
export const offText = (macros: Macros, reference: Macros, thresholds: Macros = DAY_OFF) =>
  materiallyOff(macros, reference, thresholds).map(({ key, diff }) => deltaText(key, diff)).join(', ');

/** Every nonzero displayed delta, for averages shown next to targets. */
export function allDeltasText(macros: Macros, reference: Macros): string {
  const parts = MACRO_KEYS
    .map((key) => ({ key, diff: displayedDelta(macros, reference, key) }))
    .filter(({ diff }) => diff !== 0)
    .map(({ key, diff }) => deltaText(key, diff));
  return parts.length ? parts.join(' · ') : 'matches your targets as shown';
}

/** The server's complete-day headline claims more than its own 75 kcal / 8g
 *  tolerance allows; say what is actually known. */
export const honestHeadline = (headline: string) =>
  headline === 'Right on your targets.' ? 'Close to your targets.' : headline;

export const isAlcohol = (r: { alcohol?: boolean; tags?: string[] }) =>
  !!r.alcohol || (r.tags ?? []).some((t) => t.toLowerCase() === 'alcohol');

/**
 * Fixed / partly adjustable recipes, said plainly. Uses the server's
 * `scaling` when it sends one; alcohol is the one safe fallback (every
 * ingredient is fixed so a pour never grows). Scaled needs no warning.
 */
export function ScalingNote({ recipe, className = '' }: {
  recipe: { scaling?: string | null; alcohol?: boolean; tags?: string[] };
  className?: string;
}) {
  const alcohol = isAlcohol(recipe);
  const text = recipe.scaling === 'fixed' || (!recipe.scaling && alcohol)
    ? alcohol
      ? 'Fixed pour — the amounts stay as Diana wrote them, whatever the budget.'
      : 'Fixed serving — the amounts stay as Diana wrote them, whatever the budget.'
    : recipe.scaling === 'partial'
      ? 'Only partly adjustable — it has no ingredient to scale for every macro, so check how it lands against the budget.'
      : null;
  if (!text) return null;
  return <p className={`text-[12.5px] text-[var(--sazon-muted)] leading-snug ${className}`}>{text}</p>;
}

export function prettyDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'long', month: 'long', day: 'numeric',
  });
}

const MACRO_META: Array<{ key: keyof Macros; label: string; unit: string; color: string }> = [
  { key: 'calories', label: 'Calories', unit: '', color: 'var(--sazon-espresso)' },
  { key: 'protein', label: 'Protein', unit: 'g', color: 'var(--sazon-espresso)' },
  { key: 'carbs', label: 'Carbs', unit: 'g', color: 'var(--sazon-espresso)' },
  { key: 'fat', label: 'Fat', unit: 'g', color: 'var(--sazon-espresso)' },
];

/** Big, readable macro numbers. Negative remaining is stated plainly, never in red. */
export function MacroNumbers({ macros, size = 'md' }: { macros: Macros; size?: 'sm' | 'md' | 'lg' }) {
  const num = size === 'lg' ? 'text-[30px]' : size === 'sm' ? 'text-[16px]' : 'text-[21px]';
  return (
    <div className="grid grid-cols-4 gap-2">
      {MACRO_META.map(({ key, label, unit, color }) => (
        <div key={key} className="min-w-0">
          <p className={`${num} font-black leading-none tracking-tight`} style={{ color }}>
            {r0(macros[key])}
            {unit && <span className="text-[11px] font-bold text-[var(--sazon-faint)]"> {unit}</span>}
          </p>
          <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--sazon-faint)] mt-1">{label}</p>
        </div>
      ))}
    </div>
  );
}

export function MacroLine({ macros }: { macros: Macros }) {
  return (
    <span className="text-[12.5px] font-semibold text-[var(--sazon-muted)]">
      {r0(macros.calories)} cal · <span className="text-[var(--sazon-espresso)]">{r0(macros.protein)}g protein</span> ·{' '}
      <span className="text-[var(--sazon-espresso)]">{r0(macros.carbs)}g carbs</span> ·{' '}
      <span className="text-[var(--sazon-espresso)]">{r0(macros.fat)}g fat</span>
    </span>
  );
}

export function RecipePhoto({
  photoUrl, name, className = 'h-40 w-full',
}: { photoUrl: string | null; name: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const src = sazonPhotoUrl(photoUrl);
  useEffect(() => { setFailed(false); }, [src]);
  // Warm bone-and-gold ground, never a blank white box: it is the skeleton
  // while the photo loads and the intentional placeholder when a recipe
  // has no photo (Tostones Rellenos, watermark withheld).
  const ground = {
    background: 'linear-gradient(135deg, var(--sazon-surface) 0%, #EFE7D8 55%, var(--sazon-surface) 100%)',
  };
  if (!src || failed) {
    return (
      <div className={`${className} flex flex-col items-center justify-center gap-1.5 overflow-hidden`} style={ground} aria-label={name}>
        <img src={sparkdMark} alt="" className="h-12 w-auto opacity-[0.22]" />
        <span className="text-[9px] font-extrabold uppercase tracking-[0.22em] text-[var(--sazon-muted)]">Spark'd Sazon</span>
      </div>
    );
  }
  return (
    <div className={`${className} relative overflow-hidden`} style={ground}>
      {/* Skeleton sits BEHIND the photo. Never gate the photo on onLoad /
          opacity: iOS Safari + lazy + cached images can miss that event
          and leave a loaded image invisible. */}
      <div className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
        <img src={sparkdMark} alt="" className="h-12 w-auto opacity-[0.18]" />
      </div>
      <img
        src={src}
        alt={name}
        loading="eager"
        decoding="async"
        onError={() => setFailed(true)}
        className="absolute inset-0 h-full w-full object-cover"
      />
    </div>
  );
}
export function BestFitBadge() {
  return (
    <span className="sazon-leopard-cta inline-flex items-center gap-1 rounded-full text-[11px] font-bold px-2.5 py-1">
      <Sparkles className="w-3 h-3" /> Best fit
    </span>
  );
}

export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="bg-white rounded-[24px] border border-[var(--sazon-border)] p-10 text-center">
      <Loader2 className="w-7 h-7 mx-auto text-[var(--sazon-burgundy)] animate-spin" />
      <p className="text-sm text-[var(--sazon-muted)] mt-3">{label}</p>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="bg-white rounded-[24px] border border-[var(--sazon-border)] p-8 text-center space-y-4">
      <p className="text-[15px] font-semibold text-[var(--sazon-espresso)]">Something didn't load</p>
      <p className="text-sm text-[var(--sazon-muted)]">{message}</p>
      {onRetry && <Button onClick={onRetry} variant="outline">Try again</Button>}
    </div>
  );
}

export function EmptyCard({ title, body }: { title: string; body?: string }) {
  return (
    <div className="bg-white rounded-[24px] border border-[var(--sazon-border)] shadow-[0_10px_24px_rgba(17,17,16,0.05)] p-8 text-center">
      <ChefHat className="w-8 h-8 mx-auto text-[var(--sazon-espresso)]" />
      <p className="text-[15px] font-bold text-[var(--sazon-espresso)] mt-3">{title}</p>
      {body && <p className="text-sm text-[var(--sazon-muted)] mt-1 leading-relaxed">{body}</p>}
    </div>
  );
}

/** Calm confirmation after the day rebalances. */
export function AdjustedBanner({ onDismiss }: { onDismiss?: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-[20px] bg-[var(--sazon-taupe-soft)] border border-[var(--sazon-border)] px-4 py-3">
      <Sparkles className="w-5 h-5 text-[var(--sazon-burgundy)] flex-shrink-0" />
      <p className="flex-1 text-sm font-semibold text-[var(--sazon-burgundy-deep)]">
        Your day is updated.
      </p>
      {onDismiss && (
        <button onClick={onDismiss} className="text-xs font-bold text-[var(--sazon-burgundy)] px-2 py-1" aria-label="Dismiss">
          Got it
        </button>
      )}
    </div>
  );
}

export const CARD = 'bg-white rounded-[24px] border border-[var(--sazon-border)] shadow-[0_10px_24px_rgba(26,26,26,0.05)]';

/**
 * Guidance tones, shared by Today and the menu. Watch warms to taupe/gold
 * and over stays a calm blush — never red, never a warning colour.
 */
export const GUIDANCE_TONE: Record<GuidanceTone, string> = {
  calm: 'bg-white',
  watch: 'bg-[#FAF3E3]',
  over: 'bg-[#F7F0EC]',
  complete: 'bg-[#EEF1E9]',
};

/** Figma-style portion tiles: black grams, quiet sand, calories blush-tinted. */
export function MacroTiles({ macros, targets }: { macros: Macros; targets?: Macros | null }) {
  return (
    <div className="grid grid-cols-4 gap-2">
      {MACRO_META.map(({ key, label, unit }, i) => (
        <div key={key} className="min-w-0 rounded-[18px] px-2.5 py-3" style={{ background: i === 0 ? '#F3E6E9' : '#F5F4F1' }}>
          <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--sazon-muted)]">{label}</p>
          <p className="mt-1 text-[22px] leading-none font-extrabold tracking-tight tabular-nums text-[var(--sazon-espresso)]">
            {r0(macros[key]).toLocaleString()}{unit && <span className="text-[12px] font-bold">g</span>}
          </p>
          {targets && <p className="mt-1.5 text-[11px] text-[var(--sazon-muted)]">of {r0(targets[key])}{unit}</p>}
        </div>
      ))}
    </div>
  );
}

/**
 * Planned vs eaten, one pill everywhere a filled slot shows (Today, My
 * Day, meal detail). Logged food keeps its own words — it was eaten, and
 * it was off-menu. A picked recipe is Planned until it is marked Eaten;
 * hand-set portions say so, because they are frozen too.
 */
export function SlotStatePill({ slot }: { slot: DaySlot }) {
  if (!slot.selection) return null;
  if (slot.status === 'logged') {
    return <span className="rounded-full bg-[#EDF1E9] px-2.5 py-1 text-[11px] font-bold text-[#435437] flex-shrink-0">Logged · Off menu</span>;
  }
  if (slot.state === 'eaten' || slot.selection.state === 'eaten') {
    return <span className="rounded-full bg-[#EDF1E9] px-2.5 py-1 text-[11px] font-bold text-[#435437] flex-shrink-0">Eaten</span>;
  }
  return (
    <span className="rounded-full bg-[#F5EDDB] px-2.5 py-1 text-[11px] font-extrabold text-[var(--sazon-gold-deep)] flex-shrink-0">
      {slot.selection.portionsManual ? 'Planned · Your portions' : 'Planned'}
    </span>
  );
}

/**
 * What fills a slot, in words. A recipe (or a single logged food) is its
 * name; several off-menu foods logged into one slot list every food with
 * its calories — never a "+2 more" the client has to go hunting for. The
 * slot's total MacroLine stays the caller's, right underneath.
 */
export function SelectionName({ selection }: { selection: SlotSelection }) {
  const items = selection.items ?? [];
  // Logged from her own recipe: the recipe leads, its foods stay listed.
  const own = selection.myRecipeName ? (
    <p className="text-[15px] font-extrabold text-[var(--sazon-espresso)] leading-snug mt-0.5">
      {selection.myRecipeName}
      <span className="ml-2 text-[10px] font-black uppercase tracking-widest text-[var(--sazon-burgundy)]">My recipe</span>
    </p>
  ) : null;
  if (items.length <= 1) {
    return (<>{own}
      <p className="text-[14px] font-semibold text-[var(--sazon-cocoa)] leading-snug mt-0.5">
        {items[0]?.name ?? selection.name}
      </p>
    </>);
  }
  return (<>{own}
    <ul className="mt-0.5 space-y-0.5">
      {items.map((item) => (
        <li key={item.mealId} className="flex items-baseline gap-2 text-[14px] leading-snug">
          <span className="flex-1 min-w-0 font-semibold text-[var(--sazon-cocoa)]">{item.name}</span>
          <span className="shrink-0 text-[12.5px] font-semibold tabular-nums text-[var(--sazon-muted)]">
            {r0(item.macros.calories)} cal
          </span>
        </li>
      ))}
    </ul>
  </>);
}

/**
 * Food logged outside every slot. Its macros already come off the day, so
 * it is always shown by name here (Today and My Day) — a deduction the
 * client cannot see reads as the app losing their food. Editing lives in
 * the Log, where the foods themselves are.
 */
export function AlsoLoggedToday({ meals, date, from = 'today' }: { meals: UnassignedMeal[]; date: string; from?: string }) {
  if (meals.length === 0) return null;
  return (
    <section className={`${CARD} p-4`} aria-label="Also logged">
      <div className="flex items-center gap-3">
        <h2 className="flex-1 text-[17px] font-extrabold tracking-tight text-[var(--sazon-espresso)]">
          {date === localDateString() ? 'Also logged today' : 'Also logged'}
        </h2>
        <Link to={`/log?date=${date}&from=${from}`}
          className="inline-flex shrink-0 items-center gap-1.5 text-[13px] font-bold text-[var(--sazon-burgundy)]">
          <PenLine className="w-3.5 h-3.5" /> Edit in Log
        </Link>
      </div>
      <p className="text-[13px] text-[var(--sazon-muted)] mt-0.5">
        Off menu and outside your meals — already counted in your day.
      </p>
      <ul className="mt-2 divide-y divide-[var(--sazon-border-soft)]">
        {meals.map((meal) => (
          <li key={meal.mealId} className="py-2.5 first:pt-1.5 last:pb-0">
            <div className="flex items-center gap-2">
              <p className="flex-1 min-w-0 text-[14px] font-semibold text-[var(--sazon-cocoa)] leading-snug">{meal.name}</p>
              <span className="shrink-0 rounded-full bg-[#F5F4F1] px-2.5 py-1 text-[11px] font-bold text-[var(--sazon-muted)]">
                {SLOT_LABELS[meal.type] ?? meal.type}
              </span>
            </div>
            <p className="mt-0.5"><MacroLine macros={meal.macros} /></p>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Adjustment reveal ────────────────────────────────────────────────────────
// The server engine does all the math; the client only remembers the day it
// saw before an action (choose / swap / log / remove) and diffs budgets on
// arrival, so "543 → 471 kcal" is real engine output on both sides.
const ADJ_KEY = 'sazon-day-before';
export interface IngredientChange {
  name: string; unit: string; before: number; after: number;
}
export interface AdjustmentRow {
  slotId: string; label: string; type: SlotType; before: number | null;
  /** The whole prior budget/portion, so macro moves show, not just kcal. */
  beforeMacros?: Macros | null;
  /** Selected recipe only: the ingredient amounts that actually moved. */
  ingredientChanges?: IngredientChange[];
  macros: Macros; status: string; recipeId?: string | null; name?: string | null;
}

interface PriorSlot {
  id: string; status?: string; name?: string | null; macros?: Macros | null;
  kcal?: number | null;
  ingredients?: Array<{ foodId?: string; name: string; amount: number; unit: string }> | null;
}

const priorOf = (s: DaySlot): PriorSlot => ({
  id: s.id, status: s.status, name: s.selection?.name ?? null,
  macros: s.budget ?? s.selection?.macros ?? null,
  ingredients: s.status === 'recipe'
    ? (s.selection?.ingredients ?? []).map((i) => ({
      foodId: i.foodId, name: i.name, amount: i.amount, unit: i.unit,
    }))
    : null,
});

export function rememberDayBefore(today: SazonToday | null, changedSlotId?: string | null) {
  if (!today) return;
  try {
    sessionStorage.setItem(ADJ_KEY, JSON.stringify({
      date: today.date, changedSlotId: changedSlotId ?? null,
      slots: today.slots.map(priorOf),
    }));
  } catch { /* private mode: banner just shows without numbers */ }
}

/** Amounts that moved on the SAME selected recipe — a swap is not a resize. */
function ingredientChanges(was: PriorSlot | undefined, slot: DaySlot): IngredientChange[] {
  if (slot.status !== 'recipe' || !was?.ingredients?.length) return [];
  if ((was.name ?? null) !== (slot.selection?.name ?? null)) return [];
  const prior = new Map(was.ingredients.map((i) => [`${i.foodId || i.name}|${i.unit}`, i]));
  return (slot.selection?.ingredients ?? []).flatMap((i) => {
    const before = prior.get(`${i.foodId || i.name}|${i.unit}`);
    // Judged as displayed, so a 150.04 -> 150.0 "change" never prints.
    return before && fmtAmount(before.amount) !== fmtAmount(i.amount)
      ? [{ name: i.name, unit: i.unit, before: before.amount, after: i.amount }]
      : [];
  });
}

/**
 * Only meals that ACTUALLY changed, judged on the numbers as displayed —
 * listing an untouched dinner under "we've adjusted" is a lie by layout.
 * Shared by the sessionStorage reveal (Today) and the log confirmation,
 * which already holds both days in memory.
 */
function adjustmentRowsFrom(priorSlots: PriorSlot[], today: SazonToday, changedSlotId?: string | null): AdjustmentRow[] {
  const prior = new Map(priorSlots.map((s) => [s.id, s]));
  return today.slots
    .filter((s) => s.id !== changedSlotId && s.status !== 'logged' && (s.budget || s.selection))
    .flatMap((s) => {
      const was = prior.get(s.id);
      const macros = (s.budget ?? s.selection!.macros) as Macros;
      const wasMacros = was?.macros
        ?? (was?.kcal != null ? { calories: was.kcal, protein: macros.protein, carbs: macros.carbs, fat: macros.fat } : null);
      if (!wasMacros) return [];
      const changes = ingredientChanges(was, s);
      const changed = MACRO_KEYS.some((k) => r0(wasMacros[k]) !== r0(macros[k]))
        || changes.length > 0
        || (was?.status !== undefined && was.status !== s.status)
        || (was?.name ?? null) !== (s.selection?.name ?? null);
      return changed ? [{
        slotId: s.id, label: s.label, type: s.type, before: wasMacros.calories,
        beforeMacros: wasMacros, ingredientChanges: changes,
        macros, status: s.status,
        recipeId: s.selection?.recipeId ?? null, name: s.selection?.name ?? null,
      }] : [];
    });
}

/** The same diff when both days are already in hand (log confirmation). */
export function adjustmentRowsFor(before: SazonToday | null, after: SazonToday, changedSlotId?: string | null): AdjustmentRow[] {
  return before ? adjustmentRowsFrom(before.slots.map(priorOf), after, changedSlotId) : [];
}

export function takeAdjustment(today: SazonToday): AdjustmentRow[] {
  let before: { date: string; changedSlotId?: string | null; slots: PriorSlot[] } | null = null;
  try {
    before = JSON.parse(sessionStorage.getItem(ADJ_KEY) || 'null');
    sessionStorage.removeItem(ADJ_KEY);
  } catch { before = null; }
  if (!before || before.date !== today.date) return [];
  return adjustmentRowsFrom(before.slots, today, before.changedSlotId);
}

export function AdjustedReveal({ rows, date, onDismiss }: {
  rows: AdjustmentRow[]; date: string; onDismiss: () => void;
}) {
  // Empty slots show their new budget; a selected meal shows the portion
  // itself moving — kcal, every macro that changed, and the ingredient
  // amounts, so "dinner adjusted" is something she can see, not trust.
  return (
    <section className={`${CARD} overflow-hidden`} aria-label="Updated meal budgets">
      <div className="flex items-start gap-3 bg-[#EEF1E9] px-5 py-4">
        <Sparkles className="w-5 h-5 mt-1 text-[var(--sazon-burgundy)] flex-shrink-0" />
        <div className="flex-1">
          <h2 className="sazon-display text-[22px] leading-tight text-[var(--sazon-espresso)]">
            {rows.length ? 'Your day has adjusted.' : 'Your day is updated.'}
          </h2>
          <p className="text-[13px] text-[var(--sazon-muted)] mt-0.5">
            {rows.length
              ? 'Only the meals that changed are listed, with their new budgets or portions.'
              : 'Your meals and budgets below are current.'}
          </p>
        </div>
        <button onClick={onDismiss} className="text-xs font-bold text-[var(--sazon-muted)] px-2 py-1" aria-label="Dismiss">Got it</button>
      </div>
      {rows.length > 0 && (
        <ul className="divide-y divide-[var(--sazon-border-soft)] px-5">
          {rows.map((r) => {
            const preview = r.status === 'recipe' && r.recipeId
              ? { id: r.recipeId, name: r.name || 'Your recipe' }
              : undefined;
            const macroMoves = r.beforeMacros
              ? (['protein', 'carbs', 'fat'] as const)
                .filter((k) => r0(r.beforeMacros![k]) !== r0(r.macros[k]))
                .map((k) => `${k} ${r0(r.beforeMacros![k])}g → ${r0(r.macros[k])}g`)
              : [];
            const changes = r.ingredientChanges ?? [];
            return (
              <li key={r.slotId} className="py-3">
                <div className="flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="text-[15px] font-extrabold text-[var(--sazon-espresso)]">
                      {r.label}
                      {r.before != null && r0(r.before) !== r0(r.macros.calories) && (
                        <span className="ml-2 text-[13px] font-semibold text-[var(--sazon-muted)] tabular-nums">{r0(r.before)} → {r0(r.macros.calories)} kcal</span>
                      )}
                    </p>
                    <p className="text-[13px]"><MacroLine macros={r.macros} /> <span className="text-[var(--sazon-faint)]">{r.status === 'recipe' ? 'portion' : 'budget'}</span></p>
                    {macroMoves.length > 0 && (
                      <p className="text-[12.5px] font-semibold text-[var(--sazon-muted)] tabular-nums mt-0.5">{macroMoves.join(' · ')}</p>
                    )}
                  </div>
                  {preview && (
                    <Link to={`/menu/${encodeURIComponent(preview.id)}?slotId=${encodeURIComponent(r.slotId)}&date=${date}`}
                      className="text-[13px] font-bold text-[var(--sazon-burgundy)] text-right max-w-[40%] leading-snug">
                      {preview.name}
                    </Link>
                  )}
                </div>
                {changes.length > 0 && (
                  <ul className="mt-2 rounded-[14px] bg-[var(--sazon-surface)] px-3 py-2 space-y-1" aria-label={`${r.label} amounts changed`}>
                    {changes.slice(0, 8).map((c) => (
                      <li key={`${c.name}-${c.unit}`} className="flex items-baseline gap-2 text-[12.5px]">
                        <span className="flex-1 min-w-0 font-semibold text-[var(--sazon-cocoa)]">{c.name}</span>
                        <span className="shrink-0 font-bold tabular-nums text-[var(--sazon-muted)]">
                          {fmtQty(c.before, c.unit)} → <span className="text-[var(--sazon-espresso)]">{fmtQty(c.after, c.unit)}</span>
                        </span>
                      </li>
                    ))}
                    {changes.length > 8 && (
                      <li className="text-[12px] text-[var(--sazon-muted)]">and {changes.length - 8} more amounts on your portion.</li>
                    )}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * Post-actuals suggestions for one empty slot (Jake, 2026-12-11: "if we
 * went out for lunch and went off the menu we need the dinner to
 * automatically adjust proportions and meal suggestions"). The server
 * decides WHEN these exist — only once the day has actuals, never on a
 * blank day — and portions every card to the slot's rebalanced budget.
 * No suggestions on the wire renders nothing, so the clean empty slot is
 * still the blank-day (and older-server) state. One tap adds through the
 * ordinary select endpoint, which re-solves the whole day server-side;
 * the returned day replaces state, so the other slots' budgets and
 * suggestions are already the new ones.
 */
export function SlotSuggestions({ day, slot, date, onApplied }: {
  day: SazonToday;
  slot: DaySlot;
  date: string;
  /** The full rebalanced day after the add, plus the day it replaced. */
  onApplied: (next: SazonToday, before: SazonToday, slotId: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const suggestions = (slot.suggestions ?? []).slice(0, 3);
  if (slot.status !== 'empty' || suggestions.length === 0) return null;

  const add = async (recipeId: string, el?: Element | null) => {
    if (busy) return;
    // The slot fills and the adjustment note appears above; the card she
    // tapped stays where it was so the next meal is right there.
    const anchor = captureAnchor(el?.closest('section'));
    setBusy(recipeId); setError(null);
    try {
      onApplied(await sazonService.chooseRecipe(slot.id, date, recipeId), day, slot.id);
      restoreAnchor(anchor);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add that meal. Your day is unchanged.');
    } finally { setBusy(null); }
  };

  return (
    <div className="pt-1" aria-label={`Suggested for ${slot.label}`}>
      <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-burgundy)]">
        {(slot.budget?.calories ?? 0) > 0 ? "Fits what's left" : 'If you still eat'}
      </p>
      <p className="text-[12.5px] text-[var(--sazon-muted)] mt-0.5">
        {(slot.budget?.calories ?? 0) > 0
          ? `Portioned for ${slot.label.toLowerCase()} after what you already ate.`
          : `Nothing is left in the target for ${slot.label.toLowerCase()} — these are the lightest portions, and adding one puts the day further over.`}
      </p>
      <ul className="mt-2 space-y-2">
        {suggestions.map((s) => {
          const fit = typeof s.fit === 'string' ? s.fit : s.fit?.label;
          return (
            <li key={s.recipeId} className="rounded-[18px] border border-[var(--sazon-border-soft)] bg-white p-2.5 flex items-center gap-3">
              <div className="w-[52px] h-[52px] rounded-[14px] overflow-hidden flex-shrink-0 border border-[var(--sazon-border-soft)]">
                <RecipePhoto photoUrl={s.photoUrl} name={s.name} className="w-full h-full" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[14px] font-extrabold leading-snug text-[var(--sazon-espresso)]">{s.name}</p>
                <p className="mt-0.5"><MacroLine macros={s.macros} /></p>
                {(s.why || fit) && (
                  <p className="text-[12px] font-semibold text-[var(--sazon-muted)] mt-0.5">
                    {[s.why, fit ? fitLabel(fit) : null].filter(Boolean).join(' · ')}
                  </p>
                )}
                {s.caution && (
                  <p className="text-[12px] text-[var(--sazon-burgundy-deep)] leading-snug mt-1">{s.caution}</p>
                )}
              </div>
              <Button size="sm" className="h-10 px-3.5 font-extrabold flex-shrink-0"
                disabled={busy !== null} aria-busy={busy === s.recipeId}
                aria-label={`Add ${s.name} for ${slot.label}`}
                onClick={(e) => void add(s.recipeId, e.currentTarget)}>
                {busy === s.recipeId
                  ? <Loader2 className="w-4 h-4 animate-spin" />
                  : <><Plus className="w-4 h-4" /> Add</>}
              </Button>
            </li>
          );
        })}
      </ul>
      {error && <p className="text-[13px] font-semibold text-[var(--sazon-burgundy)] mt-2">{error}</p>}
    </div>
  );
}
/** Header avatar → Profile/settings (not a bottom tab). */
export function ProfileAvatar() {
  const { user } = useAuth();
  const initial = (user?.firstName || user?.email || '?').trim().charAt(0).toUpperCase();
  return (
    <Link to="/profile" aria-label="Profile and settings"
      className="w-10 h-10 shrink-0 rounded-full bg-[var(--sazon-espresso)] text-white grid place-items-center text-[15px] font-extrabold">
      {initial}
    </Link>
  );
}

/**
 * "Remove" on a logged slot used to only unassign the food — it kept
 * deducting from the day under Also logged, which read as the app ignoring
 * her. Say so, and offer the real delete (the logger's own endpoint, which
 * reflows the day) next to it.
 */
export function RemoveLoggedDialog({ slot, date, onClose, onDone }: {
  slot: DaySlot;
  date: string;
  onClose: () => void;
  onDone: (today: SazonToday) => void;
}) {
  const [busy, setBusy] = useState<'move' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = slot.selection?.items ?? [];
  const mealIds = items.length ? items.map((i) => i.mealId) : slot.selection?.mealIds ?? [];
  const names = items.length ? items.map((i) => i.name).join(', ') : slot.selection?.name ?? 'This food';

  const run = async (action: 'move' | 'delete') => {
    setBusy(action); setError(null);
    try {
      if (action === 'move') {
        onDone(await sazonService.clearSlot(slot.id, date));
      } else {
        for (const id of mealIds) await mealService.deleteMeal(id);
        onDone(await sazonService.getToday(date));
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Please try again.');
      // A part-finished delete still changed the day; show the real one.
      await sazonService.getToday(date).then(onDone).catch(() => {});
      setBusy(null);
    }
  };

  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-[360px] sm:max-w-[360px] rounded-[24px] sm:rounded-[24px]">
        <DialogHeader>
          <DialogTitle className="text-[17px] font-bold">Remove from {slot.label.toLowerCase()}?</DialogTitle>
          <DialogDescription className="text-[14px] text-[var(--sazon-muted)] leading-relaxed">
            {names} — you logged this, so moving it out of the meal does not
            take it off your day. It stays counted under “Also logged” unless
            you delete it.
          </DialogDescription>
        </DialogHeader>
        {error && <p className="text-sm font-semibold text-[var(--sazon-burgundy)]">{error}</p>}
        <div className="space-y-2">
          <Button className="w-full h-12" disabled={!!busy} onClick={() => void run('move')}>
            {busy === 'move' ? 'Moving…' : `Move out of ${slot.label.toLowerCase()} — still counts`}
          </Button>
          {mealIds.length > 0 && (
            <Button variant="outline" className="w-full h-12" disabled={!!busy} onClick={() => void run('delete')}>
              {busy === 'delete' ? 'Deleting…' : mealIds.length > 1 ? 'Delete these logged foods' : 'Delete this logged food'}
            </Button>
          )}
          <button onClick={onClose} disabled={!!busy}
            className="w-full text-center text-sm font-bold text-[var(--sazon-muted)] py-1.5">
            Keep it
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
