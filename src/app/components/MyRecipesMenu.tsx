import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bookmark, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { CARD, EmptyCard, ErrorState, LoadingState, r0 } from './sazon';
import { Button } from './ui/button';
import { FoodSearch, MyRecipesSection, SaveRecipeDialog, announceSavedRecipe } from './log-food/MyRecipes';
import { useAuth } from '../context/AuthContext';
import { StagedMeal } from './log-food/StagedMeal';
import {
  myRecipeService, sumMacros,
  type MyRecipe, type RecentFood, type StagedItem,
} from '../services/myRecipeService';
import type { DaySlot, SlotType } from '../services/sazonService';
import { captureAnchor, keepInPlace, restoreAnchor } from '../lib/keepInPlace';

/**
 * My Recipes, on the Menu (Jake, 2026-12-11 — not the food logger).
 * Private to this client: the server only ever returns her own. She can
 * build one here from search or recent foods (photo required), add a
 * saved one to a meal at its saved amounts, and edit or delete her own.
 * Diana's tabs stay Diana's; this tab is clearly hers.
 */
export function MyRecipesMenu({ date, slots, preferredSlotId }: {
  date: string;
  slots: DaySlot[];
  preferredSlotId: string | null;
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const coach = user?.role === 'coach';
  const [recipes, setRecipes] = useState<MyRecipe[]>([]);
  const [recents, setRecents] = useState<RecentFood[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [slotId, setSlotId] = useState<string | null>(preferredSlotId);
  const [building, setBuilding] = useState(false);
  const [staged, setStaged] = useState<StagedItem[]>([]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [loggingId, setLoggingId] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  // The day as the last add left it — the prop is from page load.
  const [liveSlots, setLiveSlots] = useState<DaySlot[] | null>(null);
  const daySlots = liveSlots ?? slots;

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [r, recent] = await Promise.all([
        myRecipeService.list(),
        myRecipeService.recentFoods().catch(() => [] as RecentFood[]),
      ]);
      setRecipes(r); setRecents(recent);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your recipes');
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (preferredSlotId) setSlotId(preferredSlotId); }, [preferredSlotId]);

  // The meal a recipe goes to: the one she came choosing for, else the
  // first open meal, else the first meal. She can change it below.
  const slot = daySlots.find((s) => s.id === slotId)
    ?? daySlots.find((s) => s.status === 'empty') ?? daySlots[0] ?? null;

  const addItem = (item: StagedItem) => setStaged((prev) => {
    const key = item.foodItem.foodId || item.foodItem.id || item.foodItem.name.toLowerCase();
    const at = prev.findIndex((x) => (x.foodItem.foodId || x.foodItem.id || x.foodItem.name.toLowerCase()) === key);
    return at >= 0
      ? prev.map((x, i) => (i === at ? { ...x, quantity: x.quantity + item.quantity } : x))
      : [...prev, item];
  });

  const use = async (recipe: MyRecipe, multiplier: number) => {
    if (loggingId) return;
    const anchor = captureAnchor(document.querySelector('section[aria-label="My recipes"]'));
    setLoggingId(recipe.id);
    try {
      const result = await myRecipeService.logRecipe(recipe.id, { date, slotId: slot?.id ?? null, multiplier });
      // Stay on the Menu at the same scroll and keep adding; the next
      // open meal is selected for her. Today only when she taps it.
      setAddedIds((prev) => new Set(prev).add(recipe.id));
      const open = result.day?.slots.find((s) => s.status === 'empty');
      if (result.day) setLiveSlots(result.day.slots);
      if (open) setSlotId(open.id);
      toast.success(
        `${recipe.name} is in your ${slot ? slot.label.toLowerCase() : 'day'} — your open meals adjusted around it.${open ? ` Now adding to ${open.label.toLowerCase()}.` : ''}`,
        { action: { label: 'View Today', onClick: () => navigate(`/today?date=${date}`) } },
      );
      setLoggingId(null);
      restoreAnchor(anchor);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not add that recipe. Nothing was saved — try again.');
      setLoggingId(null);
    }
  };

  if (loading) return <LoadingState label="Getting your recipes…" />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;

  return (
    <div className="space-y-4">
      <section className="rounded-[24px] bg-[var(--sazon-taupe-soft)] border border-[var(--sazon-border)] p-5">
        {coach ? (
          <>
            <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-burgundy)]">Your menu</p>
            <h2 className="sazon-display text-[24px] text-[var(--sazon-espresso)] leading-tight mt-1">Recipes you add here go to everyone.</h2>
            <p className="text-sm text-[var(--sazon-muted)] leading-relaxed mt-1">
              A new recipe lands at the top of its category on everyone's menu,
              portioned for each client. Editing one here edits the menu itself.
            </p>
          </>
        ) : (
          <>
            <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-burgundy)]">Yours only</p>
            <h2 className="sazon-display text-[24px] text-[var(--sazon-espresso)] leading-tight mt-1">Your recipes, your amounts.</h2>
            <p className="text-sm text-[var(--sazon-muted)] leading-relaxed mt-1">
              Only on your profile — never on Diana's menu. Adding one counts it exactly as saved,
              and your open meals adjust around it.
            </p>
          </>
        )}
        {daySlots.length > 0 && (
          <div className="mt-3">
            <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-muted)] mb-2">Add to</p>
            <div className="flex flex-wrap gap-1.5" aria-label="Add to meal">
              {daySlots.map((s) => (
                <button key={s.id} onClick={() => setSlotId(s.id)} aria-pressed={slot?.id === s.id}
                  className={`rounded-full px-3.5 py-2 text-[13px] font-extrabold border ${slot?.id === s.id
                    ? 'sazon-leopard-cta border-transparent'
                    : 'bg-white text-[var(--sazon-muted)] border-[var(--sazon-border)]'}`}>
                  {s.label}{s.status !== 'empty' ? ' · filled' : ''}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {!building ? (
        <Button variant="exotic" className="w-full" size="lg" onClick={() => setBuilding(true)}>
          <Plus className="w-4 h-4" /> Add a recipe
        </Button>
      ) : (
        <section className={`${CARD} p-4 space-y-3`} aria-label="Add a recipe">
          <div>
            <h2 className="sazon-display text-[21px] text-[var(--sazon-espresso)]">Build your recipe</h2>
            <p className="text-[13px] text-[var(--sazon-muted)] mt-0.5">Search the foods, set the amounts you actually use, then add a photo.</p>
          </div>
          <FoodSearch onAdd={(food) => addItem({ foodItem: food, quantity: food.servingSize })} />
          {recents.length > 0 && (
            <div>
              <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-muted)] mb-1.5">Recent foods</p>
              <div className="flex flex-wrap gap-1.5">
                {recents.slice(0, 6).map((r, i) => (
                  <button key={`${r.foodItem.name}-${i}`} onClick={(e) => keepInPlace(e.currentTarget, () => addItem(r))}
                    className="rounded-full bg-white border border-[var(--sazon-border)] px-3 py-1.5 text-[12.5px] font-bold text-[var(--sazon-espresso)]">
                    + {r.foodItem.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <StagedMeal label="recipe" items={staged} onChange={setStaged} />
          {staged.length > 0 && (
            <p className="text-[12.5px] text-[var(--sazon-muted)]">
              <span className="font-extrabold text-[var(--sazon-espresso)] tabular-nums">{r0(sumMacros(staged).calories)} cal</span>
              {' '}· {r0(sumMacros(staged).protein)}g protein · {r0(sumMacros(staged).carbs)}g carbs · {r0(sumMacros(staged).fat)}g fat
            </p>
          )}
          <div className="flex gap-3">
            <Button variant="exotic" className="flex-1" disabled={staged.length === 0} onClick={() => setSaveOpen(true)}>
              <Bookmark className="w-4 h-4" /> Name it and add a photo
            </Button>
            <button onClick={() => { setBuilding(false); setStaged([]); }}
              className="text-sm font-bold text-[var(--sazon-muted)] px-2">Cancel</button>
          </div>
        </section>
      )}

      {recipes.length === 0 && !building ? (
        <EmptyCard title="No recipes of your own yet"
          body="Add one above, or save a meal after you log it — next time it is one tap, at these exact amounts." />
      ) : (
        <MyRecipesSection recipes={recipes} slotLabel={slot?.label ?? 'your day'} loggingId={loggingId} addedIds={addedIds}
          onLog={(r, m) => void use(r, m)} onChanged={() => void load()} />
      )}

      {saveOpen && (
        <SaveRecipeDialog open items={staged} mealType={(slot?.type ?? 'breakfast') as SlotType}
          onClose={() => setSaveOpen(false)}
          onSave={async (name, mealType, photo) => {
            const saved = await myRecipeService.create(name, mealType, staged, photo);
            announceSavedRecipe(saved, navigate, `Saved as “${name}” — yours only, one tap next time.`);
            setSaveOpen(false); setBuilding(false); setStaged([]);
            void load();
          }} />
      )}
    </div>
  );
}
