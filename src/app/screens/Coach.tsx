import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Camera, Check, ChefHat, Loader2, Plus, Search, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext';
import { useApp } from '../context/AppContext';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { CoachCoupons } from '../components/CoachCoupons';
import { CoachStripeSettings } from '../components/CoachStripeSettings';
import { CoachBundle } from '../components/CoachBundle';
import {
  BrandLockup, CARD, EmptyCard, ErrorState, LoadingState, MacroLine, MacroNumbers, RecipePhoto,
  SLOT_LABELS, SLOT_PLURALS, fitLabel, fmtAmount, r0,
} from '../components/sazon';
import {
  sazonService,
  type CoachFood, type CoachPreview, type CoachRecipe, type CoachRecipeBody,
  type IngredientTag, type Macros, type RecipeCategory,
} from '../services/sazonService';
import { keepInPlace } from '../lib/keepInPlace';
import { menuTabLabel } from '../components/log-food/MyRecipes';

/**
 * Diana's control panel. Coach-only here and on the server; wide and
 * web-friendly, since recipes are easier to write on a real keyboard.
 */

const CATEGORIES: RecipeCategory[] = ['breakfast', 'lunch', 'dinner', 'snack'];
const TAGS: Array<{ key: IngredientTag; label: string; help: string }> = [
  { key: 'protein', label: 'Protein', help: 'The app adjusts this to hit protein' },
  { key: 'carb', label: 'Carb', help: 'The app adjusts this to hit carbs' },
  { key: 'fat', label: 'Fat', help: 'The app adjusts this to hit fat' },
  { key: 'fixed', label: 'Fixed', help: 'Always exactly this amount (spices, veg, sauces)' },
];
/** The sample client the scaling preview is shown for. */
const SAMPLE = {
  targets: { calories: 1800, protein: 150, carbs: 170, fat: 58 } as Macros,
  mealCounts: { breakfast: 1, lunch: 1, dinner: 1, snack: 1 },
};

export function CoachOnly({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading) return <div className="min-h-screen bg-[var(--sazon-cream)] p-6"><LoadingState /></div>;
  if (user?.role !== 'coach') {
    return (
      <div className="min-h-screen bg-[var(--sazon-cream)] px-5 py-16">
        <div className="max-w-md mx-auto">
          <EmptyCard
            title="This corner is Diana's"
            body="The recipe panel is for the coach account. Your menu, portioned for you, is waiting on your day."
          />
          <Link to="/today" className="block text-center mt-5 font-bold text-[var(--sazon-burgundy)] underline underline-offset-4">
            Back to my day
          </Link>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}

function StatusBadge({ status }: { status: CoachRecipe['status'] }) {
  return (
    <span className={`rounded-full text-[11px] font-black uppercase tracking-wide px-2.5 py-1 ${
      status === 'published' ? 'bg-[var(--sazon-taupe-soft)] text-[var(--sazon-burgundy)]' : 'bg-[var(--sazon-blush)] text-[var(--sazon-gold-deep)]'
    }`}>
      {status === 'published' ? 'On the menu' : 'Draft'}
    </span>
  );
}

export function CoachRecipes() {
  const navigate = useNavigate();
  const { sazonSetup } = useApp();
  const [recipes, setRecipes] = useState<CoachRecipe[]>([]);
  const [filter, setFilter] = useState<RecipeCategory | 'all'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setRecipes(await sazonService.coachListRecipes()); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not load your recipes'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const shown = CATEGORIES
    .filter((c) => filter === 'all' || filter === c)
    .map((c) => ({ category: c, items: recipes.filter((r) => filter === 'all' ? r.category === c : (r.eligibleCategories ?? [r.category]).includes(c)) }))
    .filter((g) => g.items.length > 0 || filter !== 'all');

  return (
    <div className="min-h-screen bg-[var(--sazon-cream)] px-5 md:px-10 py-10">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex-1 min-w-[220px]">
            <div className="flex items-end gap-3"><BrandLockup className="w-[132px] h-auto" /><p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-muted)] pb-1">Coach</p></div>
            <h1 className="sazon-display text-[32px] text-[var(--sazon-espresso)]">Your recipes</h1>
            <p className="text-sm text-[var(--sazon-muted)]">
              Write each recipe once, at the portion you'd serve. Clients see it adjusted to their own targets.
            </p>
          </div>
          {/* Unconfigured coach goes to setup first — /today would bounce back here. */}
          <Link to={sazonSetup?.configured ? '/today' : '/onboarding'} className="text-sm font-bold text-[var(--sazon-burgundy)] underline underline-offset-4 pb-3">
            See the client app
          </Link>
          <Button onClick={() => navigate('/coach/recipes/new')}>
            <Plus className="w-5 h-5" /> New recipe
          </Button>
        </div>

        <div className="flex flex-wrap gap-2">
          {(['all', ...CATEGORIES] as const).map((c) => (
            <button key={c} onClick={() => setFilter(c)}
              className={`h-11 px-5 rounded-full text-sm font-black border ${
                filter === c ? 'bg-[var(--sazon-burgundy)] text-white border-[var(--sazon-burgundy)]' : 'bg-white text-[var(--sazon-muted)] border-[var(--sazon-border)]'
              }`}>
              {c === 'all' ? 'Everything' : SLOT_PLURALS[c]}
            </button>
          ))}
        </div>

        <CoachCoupons />

        <CoachStripeSettings />

        <CoachBundle />

        {loading ? <LoadingState label="Loading your recipes…" />
        : error ? <ErrorState message={error} onRetry={() => void load()} />
        : recipes.length === 0 ? (
          <EmptyCard title="No recipes yet" body="Add your first one — breakfast is a good place to start. A complete recipe goes straight on everyone's menu." />
        ) : shown.map(({ category, items }) => (
          <section key={category} className="space-y-3">
            <h2 className="text-[13px] font-black uppercase tracking-widest text-[var(--sazon-faint)]">
              {filter === 'all' && category === 'lunch' ? 'Lunches / Dinners' : SLOT_PLURALS[category]} · {items.length}
            </h2>
            {items.length === 0 ? (
              <EmptyCard title={`No ${SLOT_PLURALS[category].toLowerCase()} yet`} />
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {items.map((r) => (
                  <Link key={r.id} to={`/coach/recipes/${encodeURIComponent(r.id)}`}
                    className={`${CARD} overflow-hidden block hover:shadow-[0_16px_34px_rgba(26,26,26,0.10)] transition-shadow`}>
                    <RecipePhoto photoUrl={r.photoUrl} name={r.name} className="h-28 w-full" />
                    <div className="p-5 space-y-2">
                      <div className="flex items-start gap-2">
                        <h3 className="flex-1 text-[16px] font-black text-[var(--sazon-espresso)] leading-snug">{r.name}</h3>
                        <StatusBadge status={r.status} />
                      </div>
                      <p className="text-xs font-bold uppercase tracking-wider text-[var(--sazon-faint)]">As written</p>
                      <MacroLine macros={r.macros} />
                      <p className="text-xs text-[var(--sazon-faint)]">{r.ingredients.length} ingredients{r.alcohol ? ' · alcohol' : ''}{r.reviewFlags?.length ? ` · ${r.reviewFlags.length} review notes` : ''}</p>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

interface DraftIngredient {
  foodId: string;
  name: string;
  unit: string;
  amount: string;
  tag: IngredientTag;
  /** Macros per 1 unit of amount, so base macros stay live as amounts change. */
  perUnit: Macros;
  servingNote?: string | null;
}

const scaleMacros = (m: Macros, f: number): Macros => ({
  calories: m.calories * f, protein: m.protein * f, carbs: m.carbs * f, fat: m.fat * f,
});

export function CoachRecipeEditor() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const photoInput = useRef<HTMLInputElement>(null);

  const [loading, setLoading] = useState(!isNew);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<CoachRecipe['status']>('draft');
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<RecipeCategory>('breakfast');
  const [prep, setPrep] = useState('');
  const [cook, setCook] = useState('');
  const [instructions, setInstructions] = useState('');
  const [ingredients, setIngredients] = useState<DraftIngredient[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CoachFood[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [preview, setPreview] = useState<CoachPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    if (isNew) return;
    (async () => {
      try {
        const r = await sazonService.coachGetRecipe(id!);
        setName(r.name); setDescription(r.description ?? ''); setCategory(r.category);
        setStatus(r.status); setPhotoUrl(r.photoUrl);
        setPrep(r.prepTimeMinutes ? String(r.prepTimeMinutes) : '');
        setCook(r.cookTimeMinutes ? String(r.cookTimeMinutes) : '');
        setInstructions((r.instructions ?? []).join('\n'));
        setIngredients(r.ingredients.map((ing) => ({
          foodId: ing.foodId, name: ing.name, unit: ing.unit,
          amount: String(ing.amount), tag: ing.tag,
          perUnit: ing.amount > 0 ? scaleMacros(ing.macros, 1 / ing.amount) : ing.macros,
        })));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load that recipe');
      } finally { setLoading(false); }
    })();
  }, [id, isNew]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setResults([]); setSearchError(null); return; }
    const t = setTimeout(async () => {
      setSearching(true); setSearchError(null);
      try { setResults(await sazonService.coachSearchFoods(q)); }
      catch (err) { setSearchError(err instanceof Error ? err.message : 'Food search failed'); setResults([]); }
      finally { setSearching(false); }
    }, 350);
    return () => clearTimeout(t);
  }, [query]);

  const body = useCallback((): CoachRecipeBody => ({
    name: name.trim(),
    description: description.trim(),
    category,
    prepTimeMinutes: Number(prep) || 0,
    cookTimeMinutes: Number(cook) || 0,
    instructions: instructions.split('\n').map((s) => s.trim()).filter(Boolean),
    ingredients: ingredients
      .filter((i) => Number(i.amount) > 0)
      .map((i) => ({ foodId: i.foodId, amount: Number(i.amount), tag: i.tag })),
  }), [name, description, category, prep, cook, instructions, ingredients]);

  const baseMacros = useMemo<Macros>(() => ingredients.reduce((acc, i) => {
    const m = scaleMacros(i.perUnit, Number(i.amount) || 0);
    return { calories: acc.calories + m.calories, protein: acc.protein + m.protein,
             carbs: acc.carbs + m.carbs, fat: acc.fat + m.fat };
  }, { calories: 0, protein: 0, carbs: 0, fat: 0 }), [ingredients]);

  const canPreview = ingredients.some((i) => Number(i.amount) > 0);
  useEffect(() => {
    if (!canPreview) { setPreview(null); setPreviewError(null); return; }
    const t = setTimeout(async () => {
      setPreviewLoading(true);
      try {
        setPreview(await sazonService.coachPreview({
          recipe: { ...body(), name: body().name || 'Untitled recipe' },
          targets: SAMPLE.targets, mealCounts: SAMPLE.mealCounts, slotType: category,
        }));
        setPreviewError(null);
      } catch (err) {
        setPreview(null);
        setPreviewError(err instanceof Error ? err.message : 'Preview unavailable');
      } finally { setPreviewLoading(false); }
    }, 700);
    return () => clearTimeout(t);
  }, [body, category, canPreview]);

  const addFood = (food: CoachFood) => {
    const serving = food.servingSize > 0 ? food.servingSize : 1;
    setIngredients((prev) => [...prev, {
      foodId: food.foodId,
      name: food.brand ? `${food.name} (${food.brand})` : food.name,
      unit: food.servingUnit,
      amount: String(serving),
      tag: food.catalog?.defaultRole ?? 'fixed',
      perUnit: scaleMacros(
        { calories: food.calories, protein: food.protein, carbs: food.carbs, fat: food.fat }, 1 / serving),
      servingNote: food.servingNote,
    }]);
    // Search and results stay: a recipe is built one ingredient after
    // another, and clearing them threw her back to typing every time.
  };

  const save = async (then?: 'publish' | 'unpublish' | 'draft') => {
    if (!name.trim()) { toast.error('Give the recipe a name first.'); return; }
    if (!canPreview) { toast.error('Add at least one ingredient with an amount.'); return; }
    setSaving(then ?? 'save');
    try {
      let saved = isNew
        // Default: straight on everyone's menu at the top. A draft is
        // only ever the explicit button below.
        ? await sazonService.coachCreateRecipe({ ...body(), ...(then === 'draft' ? { status: 'draft' as const } : {}) })
        : await sazonService.coachUpdateRecipe(id!, body());
      const blocked = saved.publishBlockedReason;
      if (photoFile) {
        saved = await sazonService.coachUploadPhoto(saved.id, photoFile);
        setPhotoFile(null); setPhotoUrl(saved.photoUrl);
      }
      if (then === 'publish' || then === 'unpublish') saved = await sazonService.coachSetPublished(saved.id, then === 'publish');
      setStatus(saved.status);
      if (blocked && saved.status !== 'published') toast.success(blocked);
      else if (saved.status === 'published' && (isNew || then === 'publish')) {
        toast.success(`“${saved.name}” is on everyone's menu, at the top of ${menuTabLabel(saved.category)}.`,
          { action: { label: 'View menu', onClick: () => navigate(`/menu?tab=${saved.menuTab ?? 'breakfasts'}`) } });
      } else {
        toast.success(then === 'unpublish' ? 'Taken off the menu — saved as a draft.'
          : then === 'draft' || saved.status === 'draft' ? 'Draft saved — clients cannot see it.'
          : 'Recipe saved.');
      }
      if (isNew) navigate(`/coach/recipes/${encodeURIComponent(saved.id)}`, { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save the recipe');
    } finally { setSaving(null); }
  };

  const remove = async () => {
    if (!id) return;
    setSaving('delete');
    try {
      await sazonService.coachDeleteRecipe(id);
      toast.success('Recipe deleted.');
      navigate('/coach');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete the recipe');
      setSaving(null);
    }
  };

  if (loading) return <div className="min-h-screen bg-[var(--sazon-cream)] p-6"><div className="max-w-6xl mx-auto"><LoadingState label="Loading the recipe…" /></div></div>;
  if (error) return <div className="min-h-screen bg-[var(--sazon-cream)] p-6"><div className="max-w-2xl mx-auto"><ErrorState message={error} onRetry={() => navigate('/coach')} /></div></div>;

  return (
    <div className="min-h-screen bg-[var(--sazon-cream)] px-5 md:px-10 py-10">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={() => navigate('/coach')} aria-label="Back to recipes"
            className="w-10 h-10 rounded-full bg-white border border-[var(--sazon-border)] flex items-center justify-center">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <h1 className="flex-1 sazon-display text-[32px] text-[var(--sazon-espresso)]">
            {isNew ? 'New recipe' : name || 'Recipe'}
          </h1>
          {!isNew && <StatusBadge status={status} />}
        </div>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] items-start">
          <div className="space-y-6 min-w-0">
            <section className={`${CARD} p-6 space-y-4`}>
              <div>
                <label className="text-sm font-bold text-[var(--sazon-espresso)]">Name</label>
                <Input value={name} onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Pollo guisado with rice"
                  className="mt-1.5 h-14 text-[17px] font-bold rounded-[18px] bg-[var(--sazon-cream)] border-[var(--sazon-border)]" />
              </div>
              <div>
                <label className="text-sm font-bold text-[var(--sazon-espresso)]">Short description</label>
                <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2}
                  placeholder="What makes it good, in a sentence."
                  className="mt-1.5 rounded-[18px] bg-[var(--sazon-cream)] border-[var(--sazon-border)]" />
              </div>
              <div>
                <label className="text-sm font-bold text-[var(--sazon-espresso)]">Where it goes on the menu</label>
                <div className="flex flex-wrap gap-2 mt-2">
                  {CATEGORIES.map((c) => (
                    <button key={c} onClick={() => setCategory(c)}
                      className={`h-11 px-5 rounded-full text-sm font-black border ${
                        category === c ? 'bg-[var(--sazon-burgundy)] text-white border-[var(--sazon-burgundy)]' : 'bg-white text-[var(--sazon-muted)] border-[var(--sazon-border)]'
                      }`}>
                      {SLOT_LABELS[c]}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-[var(--sazon-faint)] mt-2">Lunches and dinners share one menu tab for clients.</p>
              </div>
              <div className="grid grid-cols-2 gap-4 max-w-sm">
                {([['Prep time (minutes)', prep, setPrep], ['Cook time (minutes)', cook, setCook]] as const).map(([label, v, set]) => (
                  <div key={label}>
                    <label className="text-sm font-bold text-[var(--sazon-espresso)]">{label}</label>
                    <Input type="number" inputMode="numeric" min={0} value={v}
                      onChange={(e) => set(e.target.value)} placeholder="0"
                      className="mt-1.5 h-12 rounded-[16px] bg-[var(--sazon-cream)] border-[var(--sazon-border)]" />
                  </div>
                ))}
              </div>
              <div>
                <label className="text-sm font-bold text-[var(--sazon-espresso)]">Photo</label>
                <div className="flex items-center gap-4 mt-2">
                  <div className="w-32 h-24 rounded-[18px] overflow-hidden border border-[var(--sazon-border)] flex-shrink-0">
                    {photoFile
                      ? <img src={URL.createObjectURL(photoFile)} alt="" className="w-full h-full object-cover" />
                      : <RecipePhoto photoUrl={photoUrl} name={name || 'Recipe'} className="w-full h-full" />}
                  </div>
                  <div className="space-y-1">
                    <Button variant="outline" onClick={() => photoInput.current?.click()}>
                      <Camera className="w-4 h-4" /> {photoUrl || photoFile ? 'Change photo' : 'Add a photo'}
                    </Button>
                    {photoFile && <p className="text-xs text-[var(--sazon-faint)]">Uploads when you save.</p>}
                  </div>
                  <input ref={photoInput} type="file" accept="image/*" className="hidden"
                    onChange={(e) => setPhotoFile(e.target.files?.[0] ?? null)} />
                </div>
              </div>
            </section>

            <section className={`${CARD} p-6 space-y-4`}>
              <div>
                <h2 className="text-[17px] font-black text-[var(--sazon-espresso)]">Ingredients</h2>
                <p className="text-sm text-[var(--sazon-muted)] mt-1 leading-relaxed">
                  Search for each food, put the amount you'd serve, then tell the app what that
                  ingredient is <em>for</em>. That's how it re-portions the recipe for each client:
                  the protein food grows or shrinks to hit their protein, the carb does the same for
                  carbs, and fixed things never change.
                </p>
              </div>

              <div className="relative">
                <Search className="w-5 h-5 absolute left-4 top-1/2 -translate-y-1/2 text-[var(--sazon-faint)]" />
                <Input value={query} onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search foods — chicken breast, jasmine rice, avocado…"
                  className="h-14 pl-12 rounded-[18px] bg-[var(--sazon-cream)] border-[var(--sazon-border)] text-[15px]" />
                {searching && <Loader2 className="w-5 h-5 absolute right-4 top-1/2 -translate-y-1/2 animate-spin text-[var(--sazon-burgundy)]" />}
              </div>
              {searchError && <p className="text-sm text-[var(--sazon-gold-deep)]">{searchError}</p>}
              {query.trim().length >= 2 && !searching && results.length === 0 && !searchError && (
                <p className="text-sm text-[var(--sazon-muted)]">No foods matched “{query.trim()}”. Try fewer words.</p>
              )}
              {results.length > 0 && (
                <div className="border border-[var(--sazon-border)] rounded-[18px] divide-y divide-[var(--sazon-border-soft)] max-h-72 overflow-auto">
                  {results.map((f) => (
                    <button key={f.foodId} onClick={(e) => keepInPlace(e.currentTarget, () => addFood(f))}
                      className="w-full text-left px-4 py-3 hover:bg-[var(--sazon-cream)] flex items-center gap-3">
                      <span className="flex-1 min-w-0">
                        <span className="block text-[15px] font-bold text-[var(--sazon-espresso)] truncate">
                          {f.name}{f.brand ? <span className="text-[var(--sazon-faint)] font-semibold"> · {f.brand}</span> : null}
                        </span>
                        <span className="block text-xs text-[var(--sazon-faint)]">
                          {fmtAmount(f.servingSize)} {f.servingUnit}{f.servingNote ? ` · ${f.servingNote}` : ''} — {r0(f.calories)} cal, {r0(f.protein)}g P, {r0(f.carbs)}g C, {r0(f.fat)}g F
                          {f.catalog && <span className="block">{f.catalog.hasCatalog
                            ? `${f.catalog.aisle} · ${f.catalog.purchase ? 'shops as its purchase form' : f.catalog.packages[0]?.label ?? 'grams-only groceries'}${f.catalog.pantryStaple ? ' · pantry staple' : ''}`
                            : 'No catalog yet — grams-only groceries'}</span>}
                        </span>
                      </span>
                      {ingredients.some((i) => i.foodId === f.foodId)
                        ? <span className="inline-flex items-center gap-1 text-[12px] font-extrabold text-[#435437] flex-shrink-0"><Check className="w-4 h-4" /> Added</span>
                        : <Plus className="w-5 h-5 text-[var(--sazon-burgundy)] flex-shrink-0" />}
                    </button>
                  ))}
                </div>
              )}

              {ingredients.length === 0 ? (
                <p className="text-sm text-[var(--sazon-faint)] border border-[var(--sazon-border)] rounded-[18px] p-5 text-center">
                  No ingredients yet — search above to add the first one.
                </p>
              ) : ingredients.map((ing, i) => (
                <div key={`${ing.foodId}-${i}`} className="border border-[var(--sazon-border)] rounded-[20px] p-4 space-y-3">
                  <div className="flex items-center gap-3 flex-wrap">
                    <div className="flex-1 min-w-[160px]">
                      <p className="text-[15px] font-bold text-[var(--sazon-espresso)]">{ing.name}</p>
                      {ing.servingNote && <p className="text-xs text-[var(--sazon-faint)]">{ing.servingNote}</p>}
                      <MacroLine macros={scaleMacros(ing.perUnit, Number(ing.amount) || 0)} />
                    </div>
                    <div className="flex items-center gap-2">
                      <Input type="number" inputMode="decimal" min={0} value={ing.amount}
                        onChange={(e) => setIngredients((p) => p.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))}
                        className="w-24 h-12 text-center font-black rounded-[14px] bg-[var(--sazon-cream)] border-[var(--sazon-border)]"
                        aria-label={`Amount of ${ing.name}`} />
                      <span className="text-sm font-bold text-[var(--sazon-muted)] w-10">{ing.unit}</span>
                      <button onClick={() => setIngredients((p) => p.filter((_, j) => j !== i))}
                        aria-label={`Remove ${ing.name}`}
                        className="w-10 h-10 rounded-full bg-[var(--sazon-cream)] flex items-center justify-center text-[var(--sazon-faint)]">
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {TAGS.map((t) => (
                      <button key={t.key} title={t.help}
                        onClick={() => setIngredients((p) => p.map((x, j) => j === i ? { ...x, tag: t.key } : x))}
                        className={`h-9 px-4 rounded-full text-[13px] font-black border ${
                          ing.tag === t.key ? 'bg-[var(--sazon-espresso)] text-white border-[var(--sazon-espresso)]' : 'bg-white text-[var(--sazon-muted)] border-[var(--sazon-border)]'
                        }`}>
                        {t.label}
                      </button>
                    ))}
                    <span className="text-xs text-[var(--sazon-faint)] self-center ml-1">
                      {TAGS.find((t) => t.key === ing.tag)?.help}
                    </span>
                  </div>
                </div>
              ))}
            </section>

            <section className={`${CARD} p-6`}>
              <label className="text-[17px] font-black text-[var(--sazon-espresso)]">How to make it</label>
              <p className="text-sm text-[var(--sazon-muted)] mt-1">One step per line — clients see them numbered.</p>
              <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={7}
                placeholder={'Season the chicken and let it sit 10 minutes.\nBrown it in a heavy pot…'}
                className="mt-3 rounded-[18px] bg-[var(--sazon-cream)] border-[var(--sazon-border)] leading-relaxed" />
            </section>
          </div>

          <aside className="space-y-4 lg:sticky lg:top-6">
            <section className={`${CARD} p-6`}>
              <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-faint)]">As written</p>
              <div className="mt-2.5"><MacroNumbers macros={baseMacros} size="sm" /></div>
            </section>

            <section className="rounded-[24px] bg-[var(--sazon-taupe-soft)] border border-[var(--sazon-border)] p-6 space-y-3">
              <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-burgundy)] flex items-center gap-2">
                <ChefHat className="w-4 h-4" /> What a client sees
              </p>
              <p className="text-xs text-[var(--sazon-muted)] leading-relaxed">
                Sample client: {SAMPLE.targets.calories} cal, {SAMPLE.targets.protein}g protein,{' '}
                {SAMPLE.targets.carbs}g carbs, {SAMPLE.targets.fat}g fat — breakfast, lunch, dinner
                and 1 snack. This is their {SLOT_LABELS[category].toLowerCase()} portion.
              </p>
              {previewLoading && !preview ? (
                <p className="text-sm text-[var(--sazon-muted)] flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> Portioning…
                </p>
              ) : previewError ? (
                <p className="text-sm text-[var(--sazon-gold-deep)]">{previewError}</p>
              ) : !preview ? (
                <p className="text-sm text-[var(--sazon-muted)]">Add ingredients and the portion will appear here.</p>
              ) : (
                <>
                  <div>
                    <p className="text-xs font-bold text-[var(--sazon-muted)]">Reserved for this meal</p>
                    <MacroLine macros={preview.budget} />
                  </div>
                  <MacroNumbers macros={preview.scaled.macros} />
                  {preview.scaled.fit && (
                    <p className="text-xs font-semibold text-[var(--sazon-muted)]">{fitLabel(preview.scaled.fit.label)}</p>
                  )}
                  <div className="divide-y divide-[var(--sazon-border)]">
                    {preview.scaled.ingredients.map((ing, i) => (
                      <div key={`${ing.foodId}-${i}`} className="py-2 flex items-baseline gap-2 text-sm">
                        <span className="flex-1 font-semibold text-[var(--sazon-burgundy-deep)]">{ing.name}</span>
                        <span className="font-black text-[var(--sazon-espresso)] whitespace-nowrap">
                          {fmtAmount(ing.amount)} {ing.unit}
                        </span>
                        {ing.amount !== ing.baseAmount && (
                          <span className="text-[11px] text-[var(--sazon-faint)] whitespace-nowrap">was {fmtAmount(ing.baseAmount)}</span>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>

            <div className="space-y-2">
              {status !== 'published' && (
                <p className="text-[13px] text-[var(--sazon-muted)] leading-relaxed">
                  Saving adds this to <span className="font-extrabold text-[var(--sazon-espresso)]">everyone's menu</span>,
                  at the top of <span className="font-extrabold text-[var(--sazon-espresso)]">{menuTabLabel(category)}</span> as
                  a {SLOT_LABELS[category].toLowerCase()} recipe — unless you choose a draft.
                </p>
              )}
              {status === 'published' ? (
                <>
                  <Button className="w-full" size="lg" disabled={!!saving} onClick={() => void save()}>
                    {saving === 'save' ? 'Saving…' : 'Save changes'}
                  </Button>
                  <Button variant="outline" className="w-full" disabled={!!saving} onClick={() => void save('unpublish')}>
                    {saving === 'unpublish' ? 'Working…' : 'Take off the menu'}
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="exotic" className="w-full" size="lg" disabled={!!saving}
                    onClick={() => void save(isNew ? undefined : 'publish')}>
                    {saving ? 'Working…' : "Add to everyone's menu"}
                  </Button>
                  <Button variant="outline" className="w-full" disabled={!!saving}
                    onClick={() => void save(isNew ? 'draft' : undefined)}>
                    {isNew ? 'Save as draft instead' : 'Save draft'}
                  </Button>
                </>
              )}
              {!isNew && (
                <button onClick={() => setConfirmDelete(true)} disabled={!!saving}
                  className="w-full flex items-center justify-center gap-2 text-sm font-bold text-[var(--sazon-gold-deep)] py-3">
                  <Trash2 className="w-4 h-4" /> Delete recipe
                </button>
              )}
            </div>
          </aside>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onCancel={() => setConfirmDelete(false)}
        title="Delete this recipe?"
        description={`“${name || 'This recipe'}” will come off the menu and be deleted for good. Days clients already planned keep what they chose.`}
        confirmLabel="Delete"
        onConfirm={() => { setConfirmDelete(false); void remove(); }}
      />
    </div>
  );
}
