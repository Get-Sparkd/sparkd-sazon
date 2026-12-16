import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, ArrowRight, Bookmark, Camera, Check, ImagePlus, Loader2, Plus,
  ScanLine, Search, Sparkles,
} from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { toast } from 'sonner';
import {
  CARD, EmptyCard, ErrorState, LoadingState, MacroNumbers,
  ProfileAvatar, RecipePhoto, SelectionName, SLOT_LABELS, fmtQty, prettyDate, r0, rememberDayBefore, tabForSlotType,
} from '../components/sazon';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { StagedMeal } from '../components/log-food/StagedMeal';
import { SaveRecipeDialog, announceSavedRecipe } from '../components/log-food/MyRecipes';
import { LoggedMeals } from '../components/log-food/LoggedMeals';
import { BarcodeScanner } from '../components/log-food/BarcodeScanner';
import { VoiceDescribe } from '../components/log-food/VoiceDescribe';
import { useApp } from '../context/AppContext';
import type { FoodItem, Meal } from '../types';
import {
  localDateString, sazonService,
  type DaySlot, type Macros, type SazonToday, type SlotType,
} from '../services/sazonService';
import {
  myRecipeService, sumMacros,
  type LoggedMealResult, type RecentFood, type StagedItem,
} from '../services/myRecipeService';
import { mealService } from '../services/mealService';
import { searchFoods } from '../services/foodService';
import { aiService, type ChatMessage, type ParsedMealItem } from '../services/aiService';
import { captureAnchor, keepInPlace, restoreAnchor } from '../lib/keepInPlace';
import { confirmationText, isLogConfirmation, loggedText, type DianaTurn } from '../lib/conversation';
import { unlockDianaAudio } from '../lib/speech';

/**
 * The Log — she went off menu, she is on her phone, and she wants it in
 * seconds and to see what it did to her day.
 *
 * One Sazon journey, not a tracker bolted on: the same slots, budgets and
 * cards as Today and My Day. The meal is already right when she arrives
 * (the slot she came from, or the open meal for this time of day), there is
 * ONE selector, and the logging features come first — describe it, search, scan,
 * quick add, all without scrolling; recent foods follow. Her recipes
 * live on the Menu's My Recipes tab, not here (Jake, 2026-12-11).
 * Everything lands in one list with a sticky total and one button; logging
 * is a single call and the day reflows once. Logging NEVER leaves this
 * screen (Jake, 2026-12-11: "I just logged a banana it kicked me to a
 * different screen, I couldn't just quickly add something else") — same
 * slot, remaining updated in place, a toast with View Today, and the
 * search cleared and ready for the next food. The adjustment reveal,
 * rest-of-day suggestions and Plan My Day all live on Today, one tap away.
 */

interface Choice {
  key: string;
  slot: DaySlot | null;
  type: SlotType;
  label: string;
}

/** The meal this time of day usually is. */
function typeForNow(): SlotType {
  const h = new Date().getHours();
  if (h < 11) return 'breakfast';
  if (h < 15) return 'lunch';
  if (h < 17) return 'snack';
  return 'dinner';
}

/**
 * Where logging starts: the slot she came from, else a slot of the meal
 * type she came with, else the open meal for this time of day, else the
 * first open meal. Never a stale URL slot of another type (PR #16).
 */
function defaultChoice(choices: Choice[], slotId: string | null, mealType: string | null, date: string): Choice {
  const bySlot = choices.find((c) => c.slot?.id === slotId);
  if (bySlot) return bySlot;
  const wanted = (['breakfast', 'lunch', 'dinner', 'snack'] as SlotType[]).find((t) => t === mealType);
  const open = (c: Choice) => !c.slot || c.slot.status === 'empty';
  if (wanted) {
    const ofType = choices.filter((c) => c.type === wanted);
    if (ofType.length) return ofType.find(open) ?? ofType[0];
  }
  if (date === localDateString()) {
    const now = choices.filter((c) => c.type === typeForNow() && c.slot?.status === 'empty');
    if (now.length) return now[0];
  }
  return choices.find((c) => c.slot?.status === 'empty') ?? choices[0];
}

/** Slots first; a meal type her day has no slot for is still loggable, as extra. */
function choicesFor(day: SazonToday): Choice[] {
  const choices: Choice[] = day.slots.map((slot) => ({
    key: slot.id, slot, type: slot.type, label: slot.label,
  }));
  for (const type of Object.keys(SLOT_LABELS) as SlotType[]) {
    if (!day.slots.some((s) => s.type === type)) {
      choices.push({ key: `extra-${type}`, slot: null, type, label: `${SLOT_LABELS[type]} · extra` });
    }
  }
  return choices;
}

/** "10g protein left" / "6g fat over" — never a negative remaining. */
const leftText = (remaining: Macros) => (['protein', 'carbs', 'fat'] as const)
  .map((k) => `${Math.abs(r0(remaining[k]))}g ${k}${r0(remaining[k]) < 0 ? ' over' : ''}`).join(' · ');

const slotLabelFor = (c: Choice) => c.label.replace(' · extra', '');

const foodKey = (f: FoodItem) => f.foodId || f.gsId || f.id || f.name.toLowerCase();

export function LogFood() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { recordLoggedMeals } = useApp();
  const date = params.get('date') || localDateString();
  const from = params.get('from');

  const [day, setDay] = useState<SazonToday | null>(null);
  const [meals, setMeals] = useState<Meal[]>([]);
  const [recents, setRecents] = useState<RecentFood[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [choiceKey, setChoiceKey] = useState<string | null>(null);
  const [staged, setStaged] = useState<StagedItem[]>([]);
  const [logging, setLogging] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [saveDialog, setSaveDialog] = useState<{
    items: StagedItem[]; mealType: SlotType; mealIds?: string[];
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [d, m] = await Promise.all([sazonService.getToday(date), mealService.getMealsForDate(date)]);
      setDay(d); setMeals(m);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your day');
    } finally { setLoading(false); }
  }, [date]);
  useEffect(() => { void load(); }, [load]);

  const loadFastPaths = useCallback(async () => {
    const recent = await myRecipeService.recentFoods().catch(() => null);
    if (recent) setRecents(recent);
  }, []);
  useEffect(() => { void loadFastPaths(); }, [loadFastPaths]);

  const choices = useMemo(() => (day ? choicesFor(day) : []), [day]);
  // The slot is decided once the day is known, then it is hers to change.
  useEffect(() => {
    if (!day || choices.length === 0) return;
    setChoiceKey((current) => (current && choices.some((c) => c.key === current)
      ? current
      : defaultChoice(choices, params.get('slotId'), params.get('mealType'), date).key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);
  const choice = choices.find((c) => c.key === choiceKey) ?? choices[0] ?? null;

  const pick = (next: Choice) => {
    // A half-finished AI conversation belongs to the old meal, not this one.
    if (next.key !== choiceKey) { historyRef.current = []; setTurns([]); setTurn(null); }
    setChoiceKey(next.key);
    const p = new URLSearchParams(params);
    p.set('date', date); p.set('mealType', next.type);
    if (next.slot) { p.set('slotId', next.slot.id); p.set('label', next.slot.label); }
    else { p.delete('slotId'); p.delete('label'); }
    setParams(p, { replace: true });
  };

  /** Back where she came from, slot and date intact. */
  const returnHref = useCallback(() => {
    if (from === 'my-day') return `/my-day?date=${date}`;
    if (from === 'menu' && choice) {
      return `/menu?tab=${tabForSlotType(choice.type)}&date=${date}${choice.slot ? `&slotId=${encodeURIComponent(choice.slot.id)}` : ''}`;
    }
    return `/today?date=${date}`;
  }, [from, date, choice]);
  const returnLabel = from === 'my-day' ? 'Back to My Day'
    : from === 'menu' ? "Back to Diana's menu"
    : date === localDateString() ? 'Back to Today' : 'Back to that day';

  const addItems = useCallback((items: StagedItem[]) => {
    setStaged((prev) => {
      const next = [...prev];
      for (const item of items) {
        const at = next.findIndex((x) => foodKey(x.foodItem) === foodKey(item.foodItem)
          && x.foodItem.servingSize === item.foodItem.servingSize);
        if (at >= 0) next[at] = { ...next[at], quantity: next[at].quantity + item.quantity };
        else next.push(item);
      }
      return next;
    });
    setLogError(null);
  }, []);

  /**
   * Logged — and still right here. Every source (search, recents,
   * quick-add, barcode, AI words/photo) stages into the one list and logs
   * through this, so no source can kick her to another screen. The slot
   * stays selected, the server's reflowed day replaces the old one in
   * place (remaining and the slot card update), the search and describe
   * box clear ready for the next food, and whichever section she was
   * looking at is anchored through the layout change (the staged meal
   * disappearing above it must not shove the page). Logging again into
   * the same slot just adds more meals to it. Today — with the adjustment
   * reveal and the rest of the day — is the toast's tap, never forced.
   */
  const finish = (result: LoggedMealResult, items: StagedItem[]) => {
    const visible = ['log-describe', 'log-search', 'log-quick', 'log-recents']
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => !!el)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { el, overlap: Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0) };
      })
      .sort((a, b) => b.overlap - a.overlap)[0];
    const anchor = captureAnchor(visible && visible.overlap > 0 ? visible.el : document.getElementById('log-search'));
    rememberDayBefore(day, result.slotId);
    recordLoggedMeals(result.meals);
    if (result.day) setDay(result.day);
    else void sazonService.getToday(date).then(setDay).catch(() => {});
    setStaged([]);
    setQuery(''); setFoods([]); setSearched(''); setSearchError(null);
    setDescribeText(''); setDescribeNote(null); setDescribeError(null); setTurn(null); setTurns([]);
    historyRef.current = [];
    void mealService.getMealsForDate(date).then(setMeals).catch(() => {});
    void loadFastPaths();
    restoreAnchor(anchor);
    const label = (choice?.label ?? 'Meal').replace(' · extra', '');
    const what = items.length === 1 ? items[0].foodItem.name : `${items.length} foods`;
    const left = result.day ? r0(result.day.remaining.calories) : null;
    toast.success(`${what} logged to ${label.toLowerCase()} — add another right here.`, {
      ...(left !== null
        ? { description: left < 0 ? `${Math.abs(left).toLocaleString()} cal over target` : `${left.toLocaleString()} cal left ${date === localDateString() ? 'today' : 'that day'}` }
        : {}),
      action: { label: 'View Today', onClick: () => navigate(`/today?date=${date}&adjusted=1`) },
    });
  };

  const logStaged = async () => {
    if (!choice || staged.length === 0 || logging) return;
    setLogging(true); setLogError(null);
    try {
      const items = staged;
      const result = await myRecipeService.logItems({
        date, slotId: choice.slot?.id ?? null, mealType: choice.type, items,
      });
      const wasConversation = turn !== null || turns.length > 0;
      finish(result, items);
      if (wasConversation) {
        turnIdRef.current += 1;
        setTurn({
          id: turnIdRef.current, kind: 'logged',
          text: loggedText(slotLabelFor(choice), sumMacros(items).calories),
        });
      }
    } catch (e) {
      setLogError(e instanceof Error ? e.message : 'Could not log that meal. Nothing was saved — try again.');
    } finally { setLogging(false); }
  };


  // ── Describe it (words or a photo) ────────────────────────────────────────
  const [describeText, setDescribeText] = useState('');
  const [describeBusy, setDescribeBusy] = useState(false);
  const [describeNote, setDescribeNote] = useState<string | null>(null);
  const [describeError, setDescribeError] = useState<string | null>(null);
  // The conversation with Diana: every turn written, her current turn
  // big and spoken (VoiceDescribe). History carries the whole order,
  // corrections included, until it is logged or restarted.
  const [turn, setTurn] = useState<DianaTurn | null>(null);
  const [turns, setTurns] = useState<ChatMessage[]>([]);
  const turnIdRef = useRef(0);
  const historyRef = useRef<ChatMessage[]>([]);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);

  const stageAiItems = (items: ParsedMealItem[]) => {
    addItems(items.filter((i) => i.quantity > 0).map((item) => ({
      quantity: item.quantity,
      foodItem: {
        id: `ai-log-${item.name.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}`,
        name: item.name, calories: item.calories, protein: item.protein,
        carbs: item.carbs, fat: item.fat, fiber: item.fiber ?? 0,
        servingSize: item.quantity, servingUnit: item.unit || 'serving',
      },
    })));
    setDescribeNote('AI estimate, not a label: check every amount and macro above, fix or remove anything wrong, and add anything it missed (drinks included) before you log.');
    setTimeout(() => document.getElementById('staged-meal')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  /** The order Diana is taking replaces itself on every revision, so a
   *  correction ("no cheese") never duplicates the meal. Foods staged
   *  by search/photo/quick-add are untouched. */
  const stageConversationItems = (items: ParsedMealItem[]) => {
    setStaged((prev) => [
      ...prev.filter((x) => !x.foodItem.id?.startsWith('ai-conversation-')),
      ...items.filter((i) => i.quantity > 0).map((item, i) => ({
        quantity: item.quantity,
        foodItem: {
          id: `ai-conversation-${i}`,
          name: item.name, calories: item.calories, protein: item.protein,
          carbs: item.carbs, fat: item.fat, fiber: item.fiber ?? 0,
          servingSize: item.quantity, servingUnit: item.unit || 'serving',
        },
      })),
    ]);
    setLogError(null);
  };

  const restartConversation = () => {
    historyRef.current = [];
    setTurns([]); setTurn(null); setDescribeError(null); setDescribeNote(null);
    setStaged((prev) => prev.filter((x) => !x.foodItem.id?.startsWith('ai-conversation-')));
  };

  const describe = async (spoken?: string) => {
    const message = (spoken ?? describeText).trim();
    if (!message || describeBusy || !choice) return;
    // Typed sends unlock Diana's audio inside this tap; voice already
    // unlocked it on Done talking.
    unlockDianaAudio(window as unknown as Record<string, unknown>);
    // A clean yes to the read-back logs — no extra AI round trip. Any
    // other words ("yes, but no cheese") are a correction for Diana.
    if (turn?.kind === 'confirm' && isLogConfirmation(message)) {
      setDescribeText('');
      await logStaged();
      return;
    }
    const previous = historyRef.current;
    setTurns([...previous, { role: 'user', content: message }]); // on screen instantly
    setTurn(null);
    setDescribeBusy(true); setDescribeError(null); setDescribeNote(null);
    try {
      const result = await aiService.logChat(message, previous, choice.type);
      setDescribeText('');
      turnIdRef.current += 1;
      if (result.done && result.items?.length) {
        stageConversationItems(result.items);
        const text = confirmationText(result.reply, result.items);
        historyRef.current = [...previous,
          { role: 'user', content: message }, { role: 'assistant', content: text }];
        setTurns(historyRef.current);
        setDescribeNote('AI estimate, not a label — the amounts above stay editable before you log.');
        setTurn({ id: turnIdRef.current, kind: 'confirm', text });
      } else {
        const text = result.reply || 'Tell me a little more about what you ate.';
        historyRef.current = [...previous,
          { role: 'user', content: message }, { role: 'assistant', content: text }];
        setTurns(historyRef.current);
        setTurn({ id: turnIdRef.current, kind: 'question', text });
      }
    } catch (e) {
      // Her words survive a failed call — spoken or typed, they are back
      // in the box, and the conversation she was in stays up.
      setTurns(previous);
      setDescribeText(message);
      setDescribeError(e instanceof Error
        ? (/search/i.test(e.message) ? e.message : `${e.message} You can search for the foods below instead.`)
        : 'That did not work. Search for the foods below instead.');
    } finally { setDescribeBusy(false); }
  };

  const describePhoto = async (files: FileList | null) => {
    const images = files ? Array.from(files).filter((f) => f.type.startsWith('image/')) : [];
    if (cameraRef.current) cameraRef.current.value = '';
    if (galleryRef.current) galleryRef.current.value = '';
    if (!images.length || !choice) return;
    setDescribeBusy(true); setDescribeError(null); setDescribeNote(null);
    try {
      const result = await aiService.logPhoto(choice.type, images);
      if (result.done && result.items?.length) stageAiItems(result.items);
      else setDescribeNote(result.reply || 'I could not make out that meal — describe it in words instead.');
    } catch (e) {
      setDescribeError(e instanceof Error
        ? (/search/i.test(e.message) ? e.message : `${e.message} Describe it in words, or search below.`)
        : 'That photo did not work. Describe it in words, or search below.');
    } finally { setDescribeBusy(false); }
  };

  // ── Search ────────────────────────────────────────────────────────────────
  const [query, setQuery] = useState('');
  const [foods, setFoods] = useState<FoodItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState('');
  const [searchError, setSearchError] = useState<string | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (!q) { setFoods([]); setSearched(''); setSearchError(null); return; }
    const timer = setTimeout(async () => {
      setSearching(true); setSearchError(null);
      try {
        const result = await searchFoods(q);
        setFoods(result.foods.slice(0, 10)); setSearched(q);
      } catch (e) {
        setFoods([]); setSearched(q);
        setSearchError(e instanceof Error ? e.message : 'Search did not work just now.');
      } finally { setSearching(false); }
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  // ── Scan + quick add ──────────────────────────────────────────────────────
  const [scanning, setScanning] = useState(false);
  const [quickOpen, setQuickOpen] = useState(params.get('quickAdd') === '1');
  const [quick, setQuick] = useState({ name: '', quantity: '1', unit: 'serving', calories: '', protein: '', carbs: '', fat: '' });
  const [quickError, setQuickError] = useState<string | null>(null);
  const addQuick = () => {
    const name = quick.name.trim();
    const quantity = Number(quick.quantity);
    if (!name || !(quantity > 0)) { setQuickError('Give it a name and an amount greater than zero.'); return; }
    const macro = (v: string) => Math.max(0, Number(v) || 0);
    addItems([{
      quantity,
      foodItem: {
        id: `quick-add-${name.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}`,
        name, calories: macro(quick.calories), protein: macro(quick.protein),
        carbs: macro(quick.carbs), fat: macro(quick.fat),
        servingSize: quantity, servingUnit: quick.unit.trim() || 'serving',
      },
    }]);
    setQuick({ name: '', quantity: '1', unit: 'serving', calories: '', protein: '', carbs: '', fat: '' });
    // Stays open, cleared, for the next food — closing it was a scroll
    // jump and a re-open for every item.
    setQuickError(null);
    toast.success(`${name} added — add another, or log the meal below.`);
  };

  if (loading) {
    return <div className="min-h-screen bg-[var(--sazon-cream)] px-5 pt-10"><div className="max-w-sm md:max-w-[640px] mx-auto"><LoadingState label="Setting your table…" /></div></div>;
  }
  if (error || !day || !choice) {
    return <div className="min-h-screen bg-[var(--sazon-cream)] px-5 pt-10"><div className="max-w-sm md:max-w-[640px] mx-auto"><ErrorState message={error || 'Could not load your day'} onRetry={() => void load()} /></div></div>;
  }

  const totals = sumMacros(staged);
  const budget = choice.slot?.status === 'empty' ? choice.slot.budget : null;
  const slotLabel = choice.label.replace(' · extra', '');


  // ── Logged-meal detail (?view=logged) ────────────────────────────────────
  // Tapping a logged meal on Today/My Day lands HERE: its foods, amounts
  // and macros, edit/delete per food, and a way back. Deliberately not
  // the whole logger (no recents/recipes/search to crash or bury it) and
  // never a recipe page. A slot or meal that is gone says so plainly.
  if (params.get('view') === 'logged') {
    const wanted = params.get('slotId');
    const slot = wanted ? day.slots.find((x) => x.id === wanted) ?? null : null;
    const ids = new Set((slot?.selection?.items ?? []).map((i) => i.mealId));
    const mine = slot ? meals.filter((m) => ids.has(m.id) || m.sazonSlotId === slot.id) : meals;
    const label = slot?.label ?? 'Logged food';
    const addMore = () => {
      const p = new URLSearchParams(params); p.delete('view');
      setParams(p);
    };
    return (
      <div className="min-h-screen bg-[var(--sazon-cream)] px-5 pt-4 pb-32">
        <div className="max-w-sm md:max-w-[640px] mx-auto space-y-3">
          <div className="flex items-start gap-3">
            <button onClick={() => navigate(returnHref())} aria-label={returnLabel}
              className="w-10 h-10 rounded-full bg-white border border-[var(--sazon-border)] flex items-center justify-center flex-shrink-0 mt-1">
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="flex-1 min-w-0">
              <p className="sazon-eyebrow text-[var(--sazon-gold-deep)]">{prettyDate(date)} · Logged · Off menu</p>
              <h1 className="sazon-display text-[26px] leading-[1.08] text-[var(--sazon-espresso)] mt-1">
                {label}<span className="text-[var(--sazon-burgundy)]">.</span>
              </h1>
            </div>
            <ProfileAvatar />
          </div>

          {(wanted && !slot) || mine.length === 0 ? (
            <>
              <EmptyCard title="That logged meal isn't here"
                body="It may have been removed, or the day changed. Your day itself is up to date." />
              <Button variant="exotic" className="w-full" size="lg" onClick={() => navigate(returnHref())}>
                {returnLabel} <ArrowRight className="w-4 h-4" />
              </Button>
            </>
          ) : (
            <>
              {slot?.selection?.photoUrl && (
                <RecipePhoto photoUrl={slot.selection.photoUrl}
                  name={slot.selection.myRecipeName ?? label} className="w-full h-48 rounded-[24px]" />
              )}
              <section className="rounded-[20px] bg-[var(--sazon-taupe-soft)] border border-[var(--sazon-border)] px-4 py-3" aria-label="Logged totals">
                <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-burgundy)]">
                  What you logged
                </p>
                <div className="mt-2"><MacroNumbers macros={sumMacros(mine)} size="sm" /></div>
                <p className="text-xs text-[var(--sazon-muted)] mt-1.5">
                  Tap the pencil on a food to correct its amount or macros, move it, or remove it — your day adjusts around the change.
                </p>
              </section>
              <LoggedMeals day={day} meals={meals} date={date} onlySlotId={slot?.id ?? null}
                onSaveGroup={(group) => setSaveDialog({
                  items: group.meals, mealType: group.type, mealIds: group.meals.map((m) => m.id),
                })}
                onChanged={() => { void load(); void loadFastPaths(); }} />
              <button onClick={addMore}
                className="inline-flex items-center gap-1.5 text-sm font-extrabold text-[var(--sazon-burgundy)] px-1 py-1">
                <Plus className="w-4 h-4" /> Add more to {label.toLowerCase()}
              </button>
              <Button variant="exotic" className="w-full" size="lg" onClick={() => navigate(returnHref())}>
                {returnLabel} <ArrowRight className="w-4 h-4" />
              </Button>
            </>
          )}
        </div>
        {saveDialog && (
          <SaveRecipeDialog open items={saveDialog.items} mealType={saveDialog.mealType}
            onClose={() => setSaveDialog(null)}
            onSave={async (name, mealType, photo) => {
              const saved = saveDialog.mealIds
                ? await myRecipeService.createFromMeals(name, mealType, saveDialog.mealIds, photo)
                : await myRecipeService.create(name, mealType, saveDialog.items, photo);
              announceSavedRecipe(saved, navigate);
              setSaveDialog(null);
              void loadFastPaths();
            }} />
        )}
      </div>
    );
  }

  return (
    <div className={`min-h-screen bg-[var(--sazon-cream)] px-5 pt-4 ${staged.length ? 'pb-56' : 'pb-32'}`}>
      <div className="max-w-sm md:max-w-[640px] mx-auto space-y-3">
        <div className="flex items-start gap-3">
          <button onClick={() => navigate(returnHref())} aria-label={returnLabel}
            className="w-10 h-10 rounded-full bg-white border border-[var(--sazon-border)] flex items-center justify-center flex-shrink-0 mt-1">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="flex-1 min-w-0">
            <p className="sazon-eyebrow text-[var(--sazon-gold-deep)]">{prettyDate(date)}</p>
            <h1 className="sazon-display text-[26px] leading-[1.08] text-[var(--sazon-espresso)] mt-1">
              {slotLabel}, your way<span className="text-[var(--sazon-burgundy)]">.</span>
            </h1>
            
          </div>
          <ProfileAvatar />
        </div>

        {/* The one selector: her real slots, same as Today. */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-5 px-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Log to meal">
          {choices.map((c) => (
            <button key={c.key} onClick={() => pick(c)} aria-pressed={c.key === choice.key}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 h-9 flex-shrink-0 text-[13px] font-extrabold border ${c.key === choice.key
                ? 'sazon-leopard-cta border-transparent'
                : 'bg-white text-[var(--sazon-muted)] border-[var(--sazon-border)]'}`}>
              {c.label}
              {c.slot && c.slot.status !== 'empty' && <Check className="w-3.5 h-3.5" />}
            </button>
          ))}
        </div>

        <section className="rounded-[20px] bg-[var(--sazon-taupe-soft)] border border-[var(--sazon-border)] px-4 py-3" aria-label="This meal">
          {choice.slot?.selection ? (
            <>
              <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-burgundy)]">
                {choice.slot.status === 'logged' ? `Already logged for ${slotLabel.toLowerCase()}` : `Planned for ${slotLabel.toLowerCase()}`}
              </p>
              <div className="mt-1.5"><SelectionName selection={choice.slot.selection} /></div>
              <div className="mt-2"><MacroNumbers macros={choice.slot.selection.macros} size="sm" /></div>
              <p className="text-xs text-[var(--sazon-muted)] mt-1.5">
                {choice.slot.status === 'logged'
                  ? 'Adding more counts too — or correct a food below.'
                  : 'Log what you ate instead and your open meals will rebalance around it.'}
              </p>
            </>
          ) : budget ? (
            <>
              <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-burgundy)]">
                Reserved for {slotLabel.toLowerCase()}
              </p>
              <div className="mt-1.5"><MacroNumbers macros={budget} size="sm" /></div>
            </>
          ) : (
            <p className="text-sm font-semibold text-[var(--sazon-espresso)]">
              An extra {slotLabel.toLowerCase()} — it still counts in your day.
            </p>
          )}
          <p className="text-[12.5px] text-[var(--sazon-muted)] mt-2 pt-2 border-t border-[var(--sazon-border-soft)]">
            <span className="font-extrabold text-[var(--sazon-espresso)] tabular-nums">
              {Math.abs(r0(day.remaining.calories)).toLocaleString()} cal
            </span>{' '}
            {r0(day.remaining.calories) < 0
              ? 'over target'
              : date === localDateString() ? 'left today' : 'left that day'} · {leftText(day.remaining)}
          </p>
        </section>

        {logError && (
          <p className="rounded-[18px] bg-[#F7F0EC] px-4 py-3 text-sm font-semibold text-[var(--sazon-burgundy-deep)]">{logError}</p>
        )}

        <StagedMeal label={slotLabel} items={staged} onChange={setStaged} />
        {staged.length > 1 && (
          <button onClick={() => setSaveDialog({ items: staged, mealType: choice.type })}
            className="inline-flex items-center gap-1.5 text-sm font-bold text-[var(--sazon-burgundy)] px-1">
            <Bookmark className="w-4 h-4" /> Save as my recipe
          </button>
        )}

        {/* Describe it — words first, a photo if that is easier. */}
        <section id="log-describe" className={`${CARD} p-4`} aria-label="Describe it">
          <h2 className="sazon-display text-[19px] text-[var(--sazon-espresso)] flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-[var(--sazon-burgundy)]" /> Describe it
          </h2>
          <p className="text-[13px] text-[var(--sazon-muted)] mt-0.5">Say it, type it, or snap your plate and drinks — AI estimates it, you correct it before logging.</p>
          <div className="mt-3">
            <VoiceDescribe slotLabel={slotLabel} turn={turn} turns={turns} busy={describeBusy}
              onSubmit={(text) => void describe(text)}
              onLogIt={() => void logStaged()} onRestart={restartConversation} />
          </div>
          <div className="flex gap-2 mt-3">
            <Input value={describeText} onChange={(e) => setDescribeText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void describe(); }}
              placeholder={turn && turn.kind !== 'logged' ? 'Type your answer…' : `Or type: what did you have for ${slotLabel.toLowerCase()}?`} aria-label="Describe your meal"
              className="flex-1 h-12 rounded-[16px] bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)] text-[15px]" />
            <Button disabled={!describeText.trim() || describeBusy} onClick={() => void describe()} className="h-12 px-5">
              {describeBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : turn && turn.kind !== 'logged' ? 'Send' : 'Add'}
            </Button>
          </div>
          <div className="flex gap-4 mt-2.5">
            <button onClick={() => cameraRef.current?.click()} disabled={describeBusy}
              className="inline-flex items-center gap-1.5 text-sm font-bold text-[var(--sazon-burgundy)] disabled:opacity-50">
              <Camera className="w-4 h-4" /> Snap it
            </button>
            <button onClick={() => galleryRef.current?.click()} disabled={describeBusy}
              className="inline-flex items-center gap-1.5 text-sm font-bold text-[var(--sazon-muted)] disabled:opacity-50">
              <ImagePlus className="w-4 h-4" /> Choose a photo
            </button>
          </div>
          {describeNote && <p className="text-sm text-[var(--sazon-muted)] leading-relaxed mt-3">{describeNote}</p>}
          {describeError && <p className="text-sm font-semibold text-[var(--sazon-burgundy)] leading-relaxed mt-3">{describeError}</p>}
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden"
            onChange={(e) => void describePhoto(e.target.files)} />
          <input ref={galleryRef} type="file" accept="image/*" multiple className="hidden"
            onChange={(e) => void describePhoto(e.target.files)} />
        </section>

        {/* Search */}
        <section id="log-search" className={`${CARD} p-4`} aria-label="Search foods">
          <h2 className="sazon-display text-[19px] text-[var(--sazon-espresso)]">Search a food</h2>
          <div className="relative mt-2.5">
            {searching
              ? <Loader2 className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--sazon-burgundy)] animate-spin" />
              : <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--sazon-faint)]" />}
            <Input value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Chicken, tortilla, Greek yogurt…" aria-label="Search foods"
              className="pl-12 h-12 rounded-[16px] bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)] text-[15px]" />
          </div>
          {searchError && (
            <p className="text-sm font-semibold text-[var(--sazon-burgundy)] mt-3">
              {searchError} Describe it above, or quick-add the macros below.
            </p>
          )}
          {!searching && searched && foods.length === 0 && !searchError && (
            <div className="mt-3 text-sm">
              <p className="text-[var(--sazon-muted)]">Nothing for “{searched}” — that happens with restaurant and homemade food.</p>
              <div className="flex flex-wrap gap-4 mt-2.5">
                <button onClick={() => { setDescribeText(searched); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                  className="font-extrabold text-[var(--sazon-burgundy)]">Describe it instead</button>
                <button onClick={() => { setQuick((q) => ({ ...q, name: searched })); setQuickOpen(true); }}
                  className="font-bold text-[var(--sazon-muted)]">Quick-add the macros</button>
              </div>
            </div>
          )}
          {foods.length > 0 && (
            <ul className="mt-1 divide-y divide-[var(--sazon-border-soft)]">
              {foods.map((food) => (
                <li key={food.id || food.name}>
                  <button onClick={(e) => keepInPlace(e.currentTarget, () => addItems([{ foodItem: food, quantity: food.servingSize }]))}
                    className="w-full py-2.5 flex items-center gap-2 text-left">
                    <span className="flex-1 min-w-0">
                      <span className="block text-[14px] font-bold text-[var(--sazon-espresso)] leading-snug">{food.name}</span>
                      <span className="block text-[12px] text-[var(--sazon-muted)]">
                        {food.brand ? `${food.brand} · ` : ''}{food.servingSize} {food.servingUnit} · {r0(food.calories)} cal · {r0(food.protein)}g protein
                      </span>
                    </span>
                    {staged.some((x) => foodKey(x.foodItem) === foodKey(food))
                      ? <span className="inline-flex items-center gap-1 text-[12px] font-extrabold text-[#435437] flex-shrink-0"><Check className="w-4 h-4" /> Added</span>
                      : <span className="w-9 h-9 rounded-full bg-[#F3E6E9] grid place-items-center flex-shrink-0">
                          <Plus className="w-4 h-4 text-[var(--sazon-burgundy)]" />
                        </span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* The rest, quiet. */}
        <div className="grid grid-cols-2 gap-3">
          <button onClick={() => setScanning(true)}
            className={`${CARD} px-4 py-3 flex items-center gap-2.5 text-left`}>
            <ScanLine className="w-5 h-5 text-[var(--sazon-burgundy)] flex-shrink-0" />
            <span className="text-sm font-extrabold text-[var(--sazon-espresso)]">Scan barcode</span>
          </button>
          <button onClick={() => setQuickOpen((o) => !o)} aria-expanded={quickOpen}
            className={`${CARD} px-4 py-3 flex items-center gap-2.5 text-left`}>
            <Plus className="w-5 h-5 text-[var(--sazon-burgundy)] flex-shrink-0" />
            <span className="text-sm font-extrabold text-[var(--sazon-espresso)]">Quick-add macros</span>
          </button>
        </div>

        {quickOpen && (
          <section id="log-quick" className={`${CARD} p-4 space-y-3`} aria-label="Quick add">
            <div>
              <h2 className="sazon-display text-[21px] text-[var(--sazon-espresso)]">Quick-add macros</h2>
              <p className="text-[13px] text-[var(--sazon-muted)]">From a label or a menu — the macros for the amount you ate.</p>
            </div>
            <Input value={quick.name} onChange={(e) => setQuick({ ...quick, name: e.target.value })}
              placeholder="Food name" aria-label="Food name"
              className="h-12 rounded-[16px] bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)]" />
            <div className="grid grid-cols-2 gap-2">
              <Input type="number" inputMode="decimal" value={quick.quantity}
                onChange={(e) => setQuick({ ...quick, quantity: e.target.value })} placeholder="Amount" aria-label="Amount"
                className="h-11 rounded-[14px] bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)]" />
              <Input value={quick.unit} onChange={(e) => setQuick({ ...quick, unit: e.target.value })}
                placeholder="Unit" aria-label="Unit"
                className="h-11 rounded-[14px] bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)]" />
            </div>
            <div className="grid grid-cols-4 gap-2">
              {([['calories', 'Cal'], ['protein', 'Protein'], ['carbs', 'Carbs'], ['fat', 'Fat']] as const).map(([key, label]) => (
                <label key={key} className="min-w-0">
                  <Input type="number" inputMode="decimal" min={0} value={quick[key]}
                    onChange={(e) => setQuick({ ...quick, [key]: e.target.value })} aria-label={label}
                    className="h-11 px-2 text-center font-extrabold tabular-nums bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)] rounded-[12px]" />
                  <span className="block text-center text-[10px] font-bold uppercase tracking-wider text-[var(--sazon-faint)] mt-1">{label}</span>
                </label>
              ))}
            </div>
            {quickError && <p className="text-sm font-semibold text-[var(--sazon-burgundy)]">{quickError}</p>}
            <Button className="w-full" onClick={(e) => keepInPlace(e.currentTarget, addQuick)}>Add to my {slotLabel.toLowerCase()}</Button>
          </section>
        )}

        {recents.length > 0 && (
          <section id="log-recents" className={`${CARD} p-4`} aria-label="Recent foods">
            <h2 className="sazon-display text-[21px] text-[var(--sazon-espresso)]">Recent foods</h2>
            <ul className="mt-1 divide-y divide-[var(--sazon-border-soft)]">
              {recents.slice(0, 6).map((recent, i) => (
                <li key={`${foodKey(recent.foodItem)}-${i}`}>
                  <button onClick={(e) => keepInPlace(e.currentTarget, () => addItems([recent]))}
                    className="w-full py-2.5 flex items-center gap-2 text-left">
                    <span className="flex-1 min-w-0">
                      <span className="block text-[14px] font-bold text-[var(--sazon-espresso)] leading-snug">{recent.foodItem.name}</span>
                      <span className="block text-[12px] text-[var(--sazon-muted)]">
                        {fmtQty(recent.quantity, recent.foodItem.servingUnit)} · {r0(recent.macros.calories)} cal · {r0(recent.macros.protein)}g protein
                      </span>
                    </span>
                    {staged.some((x) => foodKey(x.foodItem) === foodKey(recent.foodItem))
                      ? <span className="inline-flex items-center gap-1 text-[12px] font-extrabold text-[#435437] flex-shrink-0"><Check className="w-4 h-4" /> Added</span>
                      : <span className="w-9 h-9 rounded-full bg-[#F3E6E9] grid place-items-center flex-shrink-0">
                          <Plus className="w-4 h-4 text-[var(--sazon-burgundy)]" />
                        </span>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <LoggedMeals day={day} meals={meals} date={date}
          onSaveGroup={(group) => setSaveDialog({
            items: group.meals, mealType: group.type, mealIds: group.meals.map((m) => m.id),
          })}
          onChanged={() => { void load(); void loadFastPaths(); }} />

        {meals.length === 0 && staged.length === 0 && (
          <p className="text-sm text-[var(--sazon-muted)] leading-relaxed px-1">
            Foods you log will be waiting here next time, and any meal you eat often
            can become one of your recipes.
          </p>
        )}
      </div>

      {/* The sticky total and the one button. */}
      {staged.length > 0 && (
        <div className="fixed left-0 right-0 z-40 px-4 pointer-events-none"
          style={{ bottom: 'calc(72px + env(safe-area-inset-bottom, 0px))' }}>
          <div className="max-w-sm md:max-w-[640px] mx-auto pointer-events-auto rounded-[24px] bg-white border border-[var(--sazon-border)] shadow-[0_18px_38px_rgba(17,17,16,0.16)] p-3.5">
            <button className="w-full text-left"
              onClick={() => document.getElementById('staged-meal')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
              <span className="flex items-baseline gap-2">
                <span className="text-[26px] font-extrabold tracking-tight tabular-nums text-[var(--sazon-espresso)] leading-none">
                  {r0(totals.calories).toLocaleString()} cal
                </span>
                <span className="text-[12.5px] font-semibold text-[var(--sazon-muted)]">
                  {r0(totals.protein)}g protein · {r0(totals.carbs)}g carbs · {r0(totals.fat)}g fat
                </span>
              </span>
              <span className="block text-[12px] text-[var(--sazon-muted)] mt-1">
                {budget
                  ? r0(totals.calories) <= r0(budget.calories)
                    ? `${r0(budget.calories) - r0(totals.calories)} cal of this meal's budget to spare.`
                    : `${r0(totals.calories) - r0(budget.calories)} cal over this meal's budget — fine, your day adjusts around it.`
                  : 'These amounts as entered — your day adjusts around them.'}
              </span>
            </button>
            <Button variant="exotic" className="w-full mt-2.5" size="lg" disabled={logging}
              onClick={() => void logStaged()}>
              {logging ? <><Loader2 className="w-4 h-4 animate-spin" /> Logging…</> : `Log ${slotLabel.toLowerCase()}`}
            </Button>
          </div>
        </div>
      )}

      <AnimatePresence>
        {scanning && (
          <BarcodeScanner onClose={() => setScanning(false)}
            onFood={(food) => { addItems([{ foodItem: food, quantity: food.servingSize }]); setScanning(false); }} />
        )}
      </AnimatePresence>

      {saveDialog && (
        <SaveRecipeDialog open items={saveDialog.items} mealType={saveDialog.mealType}
          onClose={() => setSaveDialog(null)}
          onSave={async (name, mealType, photo) => {
            const saved = saveDialog.mealIds
              ? await myRecipeService.createFromMeals(name, mealType, saveDialog.mealIds, photo)
              : await myRecipeService.create(name, mealType, saveDialog.items, photo);
            announceSavedRecipe(saved, navigate);
            setSaveDialog(null);
            void loadFastPaths();
          }} />
      )}
    </div>
  );
}
