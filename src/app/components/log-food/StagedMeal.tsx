import { useEffect, useState } from 'react';
import { Minus, Pencil, Plus, X } from 'lucide-react';
import { CARD, MacroLine, fmtQty, r0 } from '../sazon';
import { Input } from '../ui/input';
import { itemMacros, type StagedItem } from '../../services/myRecipeService';
import type { Macros } from '../../services/sazonService';

/**
 * The meal being built — one simple list, whatever path each food came from
 * (recent, described, searched, scanned, quick-added). Amounts move in half
 * servings or by the common portions, and the macros of an AI estimate can
 * be corrected in place before anything is logged. Nothing here has been
 * saved yet: the sticky button under the screen is the one save.
 */

const PORTIONS = [
  { label: '½', value: 0.5 }, { label: '1', value: 1 },
  { label: '1½', value: 1.5 }, { label: '2', value: 2 },
];

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A number she can actually clear and retype; commits only real numbers. */
export function AmountInput({ value, onCommit, className, label }: {
  value: number; onCommit: (n: number) => void; className?: string; label?: string;
}) {
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setText(String(Math.round(value * 100) / 100)); }, [value, focused]);
  return (
    <Input type="number" inputMode="decimal" min={0} step="any" value={text} aria-label={label}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== '' && Number.isFinite(n)) onCommit(n);
      }}
      className={className} />
  );
}

function ItemRow({ item, onChange, onRemove }: {
  item: StagedItem;
  onChange: (item: StagedItem) => void;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const macros = itemMacros(item);
  const { servingSize, servingUnit } = item.foodItem;
  const step = servingSize / 2;
  const setQuantity = (quantity: number) => {
    if (Number.isFinite(quantity) && quantity > 0) onChange({ ...item, quantity: round2(quantity) });
  };
  // Editing macros edits THIS amount: the snapshot is re-based to it, so
  // what she reads is exactly what will be logged.
  const setMacro = (key: keyof Macros, value: string) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return;
    onChange({
      quantity: item.quantity,
      foodItem: {
        ...item.foodItem, servingSize: item.quantity,
        calories: macros.calories, protein: macros.protein,
        carbs: macros.carbs, fat: macros.fat, [key]: n,
      },
    });
  };

  return (
    <li className="py-3 first:pt-1 last:pb-0">
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <p className="text-[15px] font-extrabold leading-snug text-[var(--sazon-espresso)]">{item.foodItem.name}</p>
          {item.foodItem.id?.startsWith('ai-') && (
            <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-burgundy)] mt-0.5">
              AI estimate — check the amount
            </p>
          )}
          {item.foodItem.brand && <p className="text-[12px] text-[var(--sazon-muted)]">{item.foodItem.brand}</p>}
          <p className="mt-0.5"><MacroLine macros={macros} /></p>
        </div>
        <button onClick={() => setEditing((e) => !e)} aria-label={`Edit ${item.foodItem.name}`}
          className="w-9 h-9 rounded-full grid place-items-center text-[var(--sazon-muted)] flex-shrink-0">
          <Pencil className="w-4 h-4" />
        </button>
        <button onClick={onRemove} aria-label={`Remove ${item.foodItem.name}`}
          className="w-9 h-9 rounded-full grid place-items-center text-[var(--sazon-muted)] flex-shrink-0">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-2">
        <div className="flex gap-1" aria-label="Portion">
          {PORTIONS.map(({ label, value }) => {
            const active = Math.abs(item.quantity - servingSize * value) < 0.01;
            return (
              <button key={label} onClick={() => setQuantity(servingSize * value)}
                aria-label={`${label} serving${value === 1 ? '' : 's'}`}
                className={`min-w-8 h-9 px-1.5 rounded-full text-[13px] font-extrabold border ${active
                  ? 'bg-[var(--sazon-espresso)] text-white border-[var(--sazon-espresso)]'
                  : 'bg-white text-[var(--sazon-muted)] border-[var(--sazon-border)]'}`}>
                {label}
              </button>
            );
          })}
        </div>
        <div className="ml-auto flex items-center gap-1">
          <button onClick={() => setQuantity(Math.max(step, item.quantity - step))}
            aria-label="Less" className="w-8 h-9 rounded-full border border-[var(--sazon-border)] bg-white grid place-items-center">
            <Minus className="w-4 h-4" />
          </button>
          <span className="flex items-baseline gap-1 px-1">
            <AmountInput value={item.quantity} onCommit={setQuantity}
              label={`Amount of ${item.foodItem.name}`}
              className="w-[58px] h-9 px-1.5 text-center text-[15px] font-extrabold tabular-nums bg-[var(--sazon-surface)] border-[var(--sazon-border-soft)] rounded-[12px]" />
            <span className="text-[12px] font-bold text-[var(--sazon-muted)]">{servingUnit}</span>
          </span>
          <button onClick={() => setQuantity(item.quantity + step)}
            aria-label="More" className="w-8 h-9 rounded-full border border-[var(--sazon-border)] bg-white grid place-items-center">
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>

      {editing && (
        <div className="mt-3 rounded-[16px] bg-[var(--sazon-surface)] p-3">
          <p className="text-[11px] font-black uppercase tracking-widest text-[var(--sazon-muted)]">
            Macros for {fmtQty(item.quantity, servingUnit)}
          </p>
          <div className="grid grid-cols-4 gap-2 mt-2">
            {([['calories', 'Cal'], ['protein', 'Protein'], ['carbs', 'Carbs'], ['fat', 'Fat']] as Array<[keyof Macros, string]>)
              .map(([key, label]) => (
                <label key={key} className="min-w-0">
                  <AmountInput value={r0(macros[key])} onCommit={(n) => setMacro(key, String(n))}
                    className="h-10 px-2 text-center font-extrabold tabular-nums bg-white border-[var(--sazon-border-soft)] rounded-[12px]" />
                  <span className="block text-center text-[10px] font-bold uppercase tracking-wider text-[var(--sazon-faint)] mt-1">{label}</span>
                </label>
              ))}
          </div>
          <p className="text-[12px] text-[var(--sazon-muted)] mt-2">
            Estimates are yours to correct — this is exactly what gets logged.
          </p>
        </div>
      )}
    </li>
  );
}

export function StagedMeal({ label, items, onChange }: {
  label: string;
  items: StagedItem[];
  onChange: (items: StagedItem[]) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section id="staged-meal" className={`${CARD} p-4`} aria-label={`Your ${label.toLowerCase()}`}>
      <div className="flex items-center gap-2">
        <h2 className="flex-1 sazon-display text-[21px] text-[var(--sazon-espresso)]">
          Your {label.toLowerCase()}
        </h2>
        <span className="rounded-full bg-[#F5F4F1] px-2.5 py-1 text-[11px] font-bold text-[var(--sazon-muted)]">
          {items.length} food{items.length === 1 ? '' : 's'}
        </span>
      </div>
      <ul className="mt-1 divide-y divide-[var(--sazon-border-soft)]">
        {items.map((item, i) => (
          <ItemRow key={`${item.foodItem.foodId || item.foodItem.id || item.foodItem.name}-${i}`} item={item}
            onChange={(next) => onChange(items.map((x, j) => (j === i ? next : x)))}
            onRemove={() => onChange(items.filter((_, j) => j !== i))} />
        ))}
      </ul>
    </section>
  );
}
