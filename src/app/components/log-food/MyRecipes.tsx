import { useEffect, useRef, useState } from 'react';
import { Bookmark, Camera, Check, ChevronRight, ImagePlus, Loader2, Plus, Search, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { CARD, MacroLine, MacroNumbers, RecipePhoto, SLOT_LABELS, fmtQty, r0 } from '../sazon';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { AmountInput } from './StagedMeal';
import {
  myRecipeService, sumMacros,
  type MyRecipe, type StagedItem,
} from '../../services/myRecipeService';
import type { SlotType } from '../../services/sazonService';
import { shrinkPhotoDataUrl } from '../../services/photoUpload';
import { searchFoods } from '../../services/foodService';
import type { FoodItem } from '../../types';
import { keepInPlace } from '../../lib/keepInPlace';
import { useAuth } from '../../context/AuthContext';

/**
 * Her own recipes, on the Menu's My Recipes tab (Jake, 2026-12-11 — not the logger). One tap on Log puts the saved
 * amounts into the meal she is logging; opening one shows the foods, the
 * servings multiplier (saved amounts x that, labelled — never quietly
 * re-portioned to the budget), and rename / amount edits / delete.
 */

export const SERVINGS = [
  { label: '½', value: 0.5 }, { label: '1', value: 1 },
  { label: '1½', value: 1.5 }, { label: '2', value: 2 },
];

const MEAL_TYPES: SlotType[] = ['breakfast', 'lunch', 'dinner', 'snack'];

/** The client tab a category lands in, in words (lunch/dinner stay distinct
 *  slots inside their shared tab). */
export const menuTabLabel = (type: SlotType) =>
  type === 'breakfast' ? 'Breakfasts' : type === 'snack' ? 'Snacks' : 'Lunch / Dinners';

/** After a save: a client hears hers is hers; the coach hears exactly where
 *  the global dish landed, with a way to view it. */
export function announceSavedRecipe(
  recipe: MyRecipe, navigate: (to: string) => void, clientText?: string,
) {
  if (recipe.global && recipe.status === 'published') {
    toast.success(
      `“${recipe.name}” is on everyone's menu, at the top of ${menuTabLabel(recipe.mealType)} (${SLOT_LABELS[recipe.mealType]}).`,
      { action: { label: 'View it', onClick: () => navigate(`/coach/recipes/${encodeURIComponent(recipe.id)}`) } },
    );
    return;
  }
  toast.success(clientText ?? `Saved as “${recipe.name}” — one tap next time.`);
}

export function MealTypeChips({ value, onChange }: { value: SlotType; onChange: (t: SlotType) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Meal">
      {MEAL_TYPES.map((type) => (
        <button key={type} onClick={() => onChange(type)}
          className={`rounded-full px-3 py-2 text-[13px] font-extrabold border ${value === type
            ? 'sazon-leopard-cta border-transparent'
            : 'bg-white text-[var(--sazon-muted)] border-[var(--sazon-border)]'}`}>
          {SLOT_LABELS[type]}
        </button>
      ))}
    </div>
  );
}


/** Search real foods to build or extend a recipe — same search as the Log. */
export function FoodSearch({ onAdd }: { onAdd: (food: FoodItem) => void }) {
  const [query, setQuery] = useState('');
  // Adding keeps the search and its results right where they were, with
  // what went in marked — she is usually adding the next food too.
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [foods, setFoods] = useState<FoodItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (!q) { setFoods([]); setError(null); return; }
    const t = setTimeout(async () => {
      setBusy(true); setError(null);
      try { setFoods((await searchFoods(q)).foods.slice(0, 8)); }
      catch (e) { setFoods([]); setError(e instanceof Error ? e.message : 'Search did not work just now.'); }
      finally { setBusy(false); }
    }, 250);
    return () => clearTimeout(t);
  }, [query]);
  return (
    <div>
      <div className="relative">
        {busy
          ? <Loader2 className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--sazon-burgundy)] animate-spin" />
          : <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--sazon-faint)]" />}
        <Input value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Egg, bagel, Greek yogurt…" aria-label="Search foods for your recipe"
          className="pl-12 h-12 rounded-[16px] bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)] text-[15px]" />
      </div>
      {error && <p className="text-sm font-semibold text-[var(--sazon-burgundy)] mt-2">{error}</p>}
      {foods.length > 0 && (
        <ul className="mt-1 divide-y divide-[var(--sazon-border-soft)]">
          {foods.map((food) => (
            <li key={food.id || food.name}>
              <button onClick={(e) => keepInPlace(e.currentTarget, () => {
                  onAdd(food);
                  setAdded((prev) => new Set(prev).add(food.id || food.name));
                })}
                className="w-full py-2.5 flex items-center gap-2 text-left">
                <span className="flex-1 min-w-0">
                  <span className="block text-[14px] font-bold text-[var(--sazon-espresso)] leading-snug">{food.name}</span>
                  <span className="block text-[12px] text-[var(--sazon-muted)]">
                    {food.brand ? `${food.brand} · ` : ''}{food.servingSize} {food.servingUnit} · {r0(food.calories)} cal · {r0(food.protein)}g protein
                  </span>
                </span>
                {added.has(food.id || food.name)
                  ? <span className="inline-flex items-center gap-1 text-[12px] font-extrabold text-[#435437] flex-shrink-0"><Check className="w-4 h-4" /> Added</span>
                  : <span className="w-9 h-9 rounded-full bg-[#F3E6E9] grid place-items-center flex-shrink-0">
                      <Plus className="w-4 h-4 text-[var(--sazon-burgundy)]" />
                    </span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Name it, keep it. Used after logging and from foods already logged. */
export function SaveRecipeDialog({ open, items, mealType, onClose, onSave }: {
  open: boolean;
  items: StagedItem[];
  mealType: SlotType;
  onClose: () => void;
  onSave: (name: string, mealType: SlotType, photoBase64: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [type, setType] = useState<SlotType>(mealType);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const { user } = useAuth();
  const coach = user?.role === 'coach';
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setType(mealType); setError(null); setPhoto(null);
    setName(items.length === 1 ? items[0].foodItem.name
      : items.length === 2 ? `${items[0].foodItem.name} + ${items[1].foodItem.name}`.slice(0, 80)
      : `My ${SLOT_LABELS[mealType].toLowerCase()}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Resize on the phone (also turns iPhone HEIC into JPEG and drops EXIF).
  const pickPhoto = async (files: FileList | null) => {
    const file = files?.[0];
    if (cameraRef.current) cameraRef.current.value = '';
    if (galleryRef.current) galleryRef.current.value = '';
    if (!file) return;
    try {
      // Shared helper (photoUpload.ts): 1200px, byte-budgeted, HEIC/EXIF handled.
      setPhoto(await shrinkPhotoDataUrl(file, { maxDimension: 1200, maxBytes: 700_000 })); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'That photo could not be read — try another one.'); }
  };

  const save = async () => {
    if (!name.trim() || !photo || busy) return;
    setBusy(true); setError(null);
    try { await onSave(name.trim(), type, photo); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save that recipe. Try again.'); }
    finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="bg-white border-[var(--sazon-border)] max-w-sm">
        <DialogHeader>
          <p className="sazon-eyebrow text-[var(--sazon-gold-deep)]">My recipes</p>
          <DialogTitle className="sazon-display text-[24px] text-[var(--sazon-espresso)]">{coach ? 'Add this recipe' : 'Save as my recipe'}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {coach ? (
            <p className="text-sm text-[var(--sazon-muted)] leading-relaxed">
              This will be added to <span className="font-extrabold text-[var(--sazon-espresso)]">everyone's menu</span>,
              at the top of <span className="font-extrabold text-[var(--sazon-espresso)]">{menuTabLabel(type)}</span> as
              a {SLOT_LABELS[type].toLowerCase()} recipe, portioned for each client.
              Pick the category below before saving.
            </p>
          ) : (
            <p className="text-sm text-[var(--sazon-muted)] leading-relaxed">
              Only on your profile — never on Diana's menu, never seen by anyone
              else. Next time it's one tap, at these exact amounts.
            </p>
          )}
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80}
            placeholder="Name your recipe" aria-label="Recipe name"
            className="h-12 rounded-[16px] bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)] text-[16px] font-bold" />
          <MealTypeChips value={type} onChange={setType} />
          <div>
            {/* The whole card is the tap target (Jake, 2026-12-11): the
                gallery input has no capture, so iOS offers take or choose.
                The links below stay for anyone who prefers them. */}
            <button type="button" onClick={() => galleryRef.current?.click()}
              aria-label={photo ? 'Change recipe photo' : 'Add a photo'}
              className="block w-full text-center rounded-[18px] focus-visible:outline-2 focus-visible:outline-[var(--sazon-burgundy)]">
              {photo
                ? <img src={photo} alt="Your recipe" className="w-full h-44 object-cover rounded-[18px]" />
                : <span className="block rounded-[18px] bg-[var(--sazon-surface)] border border-[var(--sazon-border-soft)] p-5">
                    <Camera className="w-6 h-6 mx-auto text-[var(--sazon-burgundy)]" />
                    <span className="block text-sm font-extrabold text-[var(--sazon-espresso)] mt-2">Add a photo</span>
                    <span className="block text-[12.5px] text-[var(--sazon-muted)]">Required — so you recognise it at a glance.</span>
                  </span>}
            </button>
            <div className="flex gap-4 mt-3">
              <button onClick={() => cameraRef.current?.click()} className="inline-flex items-center gap-1.5 text-sm font-bold text-[var(--sazon-burgundy)]">
                <Camera className="w-4 h-4" /> {photo ? 'Retake' : 'Take a photo'}
              </button>
              <button onClick={() => galleryRef.current?.click()} className="inline-flex items-center gap-1.5 text-sm font-bold text-[var(--sazon-muted)]">
                <ImagePlus className="w-4 h-4" /> Choose one
              </button>
            </div>
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void pickPhoto(e.target.files)} />
            <input ref={galleryRef} type="file" accept="image/*" className="hidden" onChange={(e) => void pickPhoto(e.target.files)} />
          </div>
          <ul className="divide-y divide-[var(--sazon-border-soft)]">
            {items.map((item, i) => (
              <li key={i} className="py-2 flex items-baseline gap-2 text-sm">
                <span className="flex-1 min-w-0 font-semibold text-[var(--sazon-cocoa)]">{item.foodItem.name}</span>
                <span className="shrink-0 font-semibold tabular-nums text-[var(--sazon-muted)]">
                  {fmtQty(item.quantity, item.foodItem.servingUnit)}
                </span>
              </li>
            ))}
          </ul>
          <MacroNumbers macros={sumMacros(items)} size="sm" />
          {error && <p className="text-sm font-semibold text-[var(--sazon-burgundy)]">{error}</p>}
          <Button variant="exotic" className="w-full" disabled={!name.trim() || !photo || busy} onClick={() => void save()}>
            {busy ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : <><Bookmark className="w-4 h-4" /> {coach ? `Add to everyone's menu` : 'Save my recipe'}</>}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function RecipeDetail({ recipe, slotLabel, busy, onClose, onLog, onChanged }: {
  recipe: MyRecipe;
  slotLabel: string;
  busy: boolean;
  onClose: () => void;
  onLog: (recipe: MyRecipe, multiplier: number) => void;
  onChanged: () => void;
}) {
  const [multiplier, setMultiplier] = useState(1);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(recipe.name);
  const [items, setItems] = useState<StagedItem[]>(recipe.items);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<SlotType>(recipe.mealType);
  const [photo, setPhoto] = useState<string | null>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const totals = sumMacros(items.map((i) => ({ ...i, quantity: i.quantity * multiplier })));
  const pickPhoto = async (files: FileList | null) => {
    const file = files?.[0];
    if (galleryRef.current) galleryRef.current.value = '';
    if (!file) return;
    try { setPhoto(await shrinkPhotoDataUrl(file, { maxDimension: 1200, maxBytes: 700_000 })); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : 'That photo could not be read — try another one.'); }
  };

  const { user } = useAuth();
  const coach = user?.role === 'coach' && recipe.global;
  const saveEdits = async () => {
    setSaving(true); setError(null);
    try {
      await myRecipeService.update(recipe.id, { name: name.trim(), mealType: type, items, ...(photo ? { photoBase64: photo } : {}) });
      toast.success(coach ? `Updated on everyone's menu (${menuTabLabel(type)}).` : 'Your recipe is updated.');
      onChanged(); onClose();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save those changes.'); }
    finally { setSaving(false); }
  };
  const remove = async () => {
    setSaving(true); setError(null);
    try { await myRecipeService.remove(recipe.id); onChanged(); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not delete that recipe.'); setSaving(false); }
  };

  return (
    <div className="space-y-4">
      {editing ? (
        <>
          <button type="button" onClick={() => galleryRef.current?.click()} aria-label="Change recipe photo"
            className="block w-full rounded-[18px] focus-visible:outline-2 focus-visible:outline-[var(--sazon-burgundy)]">
            {photo
              ? <img src={photo} alt="Your recipe" className="w-full h-44 object-cover rounded-[18px]" />
              : <RecipePhoto photoUrl={recipe.photoUrl} name={recipe.name} className="w-full h-44 rounded-[18px]" />}
            <span className="mt-2 inline-flex items-center gap-1.5 text-sm font-bold text-[var(--sazon-burgundy)]">
              <Camera className="w-4 h-4" /> Change photo
            </span>
          </button>
          <input ref={galleryRef} type="file" accept="image/*" className="hidden" onChange={(e) => void pickPhoto(e.target.files)} />
        </>
      ) : (
        <RecipePhoto photoUrl={recipe.photoUrl} name={recipe.name} className="w-full h-44 rounded-[18px]" />
      )}
      {editing ? (
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} aria-label="Recipe name"
          className="h-12 rounded-[16px] bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)] text-[16px] font-bold" />
      ) : (
        <p className="text-sm text-[var(--sazon-muted)]">
          {SLOT_LABELS[recipe.mealType]} · {recipe.items.length} food{recipe.items.length === 1 ? '' : 's'}
          {recipe.timesLogged > 0 ? ` · logged ${recipe.timesLogged} time${recipe.timesLogged === 1 ? '' : 's'}` : ''}
        </p>
      )}

      <ul className="divide-y divide-[var(--sazon-border-soft)]">
        {items.map((item, i) => (
          <li key={i} className="py-2.5 flex items-center gap-2">
            <div className="flex-1 min-w-0">
              <p className="text-[14px] font-bold text-[var(--sazon-espresso)] leading-snug">{item.foodItem.name}</p>
              <p><MacroLine macros={sumMacros([{ ...item, quantity: item.quantity * (editing ? 1 : multiplier) }])} /></p>
            </div>
            {editing ? (
              <>
                <AmountInput value={item.quantity} label={`Amount of ${item.foodItem.name}`}
                  onCommit={(n) => { if (n > 0) setItems(items.map((x, j) => (j === i ? { ...x, quantity: n } : x))); }}
                  className="w-[72px] h-9 px-2 text-center font-extrabold tabular-nums bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)] rounded-[12px]" />
                <span className="text-[12px] font-bold text-[var(--sazon-muted)]">{item.foodItem.servingUnit}</span>
                <button aria-label={`Remove ${item.foodItem.name}`} disabled={items.length === 1}
                  onClick={() => setItems(items.filter((_, j) => j !== i))}
                  className="w-9 h-9 grid place-items-center text-[var(--sazon-muted)] disabled:opacity-30">
                  <X className="w-4 h-4" />
                </button>
              </>
            ) : (
              <span className="shrink-0 text-sm font-bold tabular-nums text-[var(--sazon-muted)]">
                {fmtQty(item.quantity * multiplier, item.foodItem.servingUnit)}
              </span>
            )}
          </li>
        ))}
      </ul>

      {editing ? (
        <>
          <MealTypeChips value={type} onChange={setType} />
          {coach && <p className="text-[12.5px] text-[var(--sazon-muted)]">This is the menu recipe itself — changes go to everyone's menu{type !== recipe.mealType ? `, at the top of ${menuTabLabel(type)}` : ''}. Meals already planned or logged keep what they chose.</p>}
          {recipe.promotionSkippedReason && <p className="text-[12.5px] font-semibold text-[var(--sazon-burgundy)]">{recipe.promotionSkippedReason}</p>}
          <FoodSearch onAdd={(food) => setItems([...items, { foodItem: food, quantity: food.servingSize }])} />
          <MacroNumbers macros={sumMacros(items)} size="sm" />
          {error && <p className="text-sm font-semibold text-[var(--sazon-burgundy)]">{error}</p>}
          <Button className="w-full" disabled={saving || !name.trim()} onClick={() => void saveEdits()}>
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
          {confirmDelete ? (
            <div className="rounded-[16px] bg-[#F7F0EC] p-3.5 text-sm">
              <p className="font-semibold text-[var(--sazon-espresso)]">Delete “{recipe.name}”?</p>
              <p className="text-[var(--sazon-muted)] mt-0.5">{coach ? "It comes off everyone's menu. Meals already planned or logged stay as they were." : 'Meals you already logged from it stay in your day.'}</p>
              <div className="flex gap-3 mt-3">
                <button onClick={() => void remove()} disabled={saving}
                  className="text-sm font-extrabold text-[var(--sazon-burgundy)]">Yes, delete</button>
                <button onClick={() => setConfirmDelete(false)} className="text-sm font-bold text-[var(--sazon-muted)]">Keep it</button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 text-sm font-bold text-[var(--sazon-muted)]">
              <Trash2 className="w-4 h-4" /> Delete this recipe
            </button>
          )}
        </>
      ) : (
        <>
          <div>
            <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-muted)] mb-2">Servings</p>
            <div className="flex gap-1.5">
              {SERVINGS.map(({ label, value }) => (
                <button key={label} onClick={() => setMultiplier(value)}
                  className={`flex-1 h-11 rounded-full text-[15px] font-extrabold border ${multiplier === value
                    ? 'bg-[var(--sazon-espresso)] text-white border-[var(--sazon-espresso)]'
                    : 'bg-white text-[var(--sazon-muted)] border-[var(--sazon-border)]'}`}>
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[12px] text-[var(--sazon-muted)] mt-2">
              {multiplier === 1 ? 'Your saved amounts, exactly as saved.'
                : `Your saved amounts × ${multiplier} — nothing else changes.`}
            </p>
          </div>
          <MacroNumbers macros={totals} />
          <Button variant="exotic" className="w-full" size="lg" disabled={busy}
            onClick={() => onLog(recipe, multiplier)}>
            {busy ? <><Loader2 className="w-4 h-4 animate-spin" /> Logging…</> : `Add to ${slotLabel.toLowerCase()}`}
          </Button>
          <button onClick={() => setEditing(true)} className="text-sm font-bold text-[var(--sazon-burgundy)]">
            Edit recipe
          </button>
        </>
      )}
    </div>
  );
}

export function MyRecipesSection({ recipes, slotLabel, loggingId, addedIds, onLog, onChanged }: {
  recipes: MyRecipe[];
  slotLabel: string;
  loggingId: string | null;
  addedIds?: Set<string>;
  onLog: (recipe: MyRecipe, multiplier: number) => void;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const [open, setOpen] = useState<MyRecipe | null>(null);
  const [showAll, setShowAll] = useState(false);
  if (recipes.length === 0) return null;
  const shown = showAll ? recipes : recipes.slice(0, 4);

  return (
    <section className={`${CARD} p-4`} aria-label="My recipes">
      <div className="flex items-baseline gap-2">
        <h2 className="flex-1 sazon-display text-[21px] text-[var(--sazon-espresso)]">My recipes</h2>
        <span className="text-[12px] font-bold text-[var(--sazon-faint)]">{user?.role === 'coach' ? 'on the menu' : 'yours only'}</span>
      </div>
      <ul className="mt-1 divide-y divide-[var(--sazon-border-soft)]">
        {shown.map((recipe) => (
          <li key={recipe.id} className="py-3 first:pt-2 last:pb-0 flex items-center gap-2">
            <RecipePhoto photoUrl={recipe.photoUrl} name={recipe.name} className="w-16 h-16 rounded-[14px] flex-shrink-0" />
            <button onClick={() => setOpen(recipe)} className="flex-1 min-w-0 text-left">
              <span className="flex items-center gap-1">
                <span className="text-[15px] font-extrabold text-[var(--sazon-espresso)] leading-snug">{recipe.name}</span>
                <ChevronRight className="w-4 h-4 text-[var(--sazon-faint)] flex-shrink-0" />
              </span>
              <span className="block mt-0.5"><MacroLine macros={recipe.totals} /></span>
              <span className="block text-[12px] text-[var(--sazon-faint)]">
                {recipe.items.map((i) => i.foodItem.name).join(' · ')}
              </span>
            </button>
            <button onClick={() => onLog(recipe, 1)} disabled={loggingId !== null}
              aria-label={`Log ${recipe.name} to ${slotLabel}`}
              className="sazon-leopard-cta shrink-0 h-10 px-4 rounded-full text-sm font-extrabold disabled:opacity-50">
              {loggingId === recipe.id ? <Loader2 className="w-4 h-4 animate-spin" />
                : addedIds?.has(recipe.id) ? <span className="inline-flex items-center gap-1"><Check className="w-4 h-4" /> Added</span>
                : 'Log'}
            </button>
          </li>
        ))}
      </ul>
      {recipes.length > 4 && (
        <button onClick={() => setShowAll((s) => !s)} className="mt-3 text-sm font-bold text-[var(--sazon-burgundy)]">
          {showAll ? 'Show fewer' : `All my recipes (${recipes.length})`}
        </button>
      )}

      <Dialog open={!!open} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <DialogContent className="bg-white border-[var(--sazon-border)] max-w-sm">
          {open && (
            <>
              <DialogHeader>
                <p className="sazon-eyebrow text-[var(--sazon-gold-deep)]">My recipes</p>
                <DialogTitle className="sazon-display text-[24px] text-[var(--sazon-espresso)]">{open.name}</DialogTitle>
              </DialogHeader>
              <RecipeDetail key={open.id} recipe={open} slotLabel={slotLabel}
                busy={loggingId === open.id}
                onClose={() => setOpen(null)}
                onLog={(r, m) => { setOpen(null); onLog(r, m); }}
                onChanged={onChanged} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
