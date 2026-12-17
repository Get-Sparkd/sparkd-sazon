/**
 * Diana taking the order (Jake, 2026-12-16: "smart too and quick like a
 * waitress taking an order"). Pure turn helpers so the conversation
 * rules are testable without a phone: what counts as "yes, log it",
 * and the spoken read-back. Macros in the read-back are summed here
 * from the structured items, never trusted to the model's arithmetic.
 */

export type DianaTurnKind = 'question' | 'confirm' | 'logged';

export interface DianaTurn {
  id: number;
  kind: DianaTurnKind;
  text: string;
}

export interface ConversationItem {
  name: string;
  quantity: number;
  unit: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
}

/**
 * Only a clean yes logs. "Yes, but no cheese" is a correction, not a
 * confirmation — anything with extra content goes back to Diana.
 */
export function isLogConfirmation(text: string): boolean {
  const said = String(text || '')
    .toLowerCase()
    .replace(/[.!?,;:'"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(um|uh|okay|ok) /, '')
    .replace(/ please$/, '');
  return [
    'yes', 'yeah', 'yep', 'yup', 'correct', 'perfect', 'exactly',
    'sounds right', 'sounds good', 'that s right', 'thats right',
    'that is right', 'log it', 'log that', 'do it', 'confirm',
    'yes log it', 'yeah log it', 'yes sounds right', 'yes that s right',
    'go ahead', 'go for it', 'all good', 'looks right', 'looks good',
  ].includes(said);
}

const r0 = (n: number) => Math.round(Number(n) || 0);

function itemList(items: ConversationItem[]): string {
  return items
    .map((i) => `${Number.isInteger(i.quantity) ? i.quantity : Math.round(i.quantity * 10) / 10} ${i.unit} ${i.name}`.trim())
    .join(', ');
}

/** The waitress read-back: her short summary, the numbers, one question. */
export function confirmationText(summary: string, items: ConversationItem[]): string {
  const totals = items.reduce((a, i) => ({
    calories: a.calories + (Number(i.calories) || 0),
    protein: a.protein + (Number(i.protein) || 0),
    carbs: a.carbs + (Number(i.carbs) || 0),
    fat: a.fat + (Number(i.fat) || 0),
  }), { calories: 0, protein: 0, carbs: 0, fat: 0 });
  const readback = String(summary || '').trim().replace(/\s+/g, ' ')
    || `Got it: ${itemList(items)}.`;
  const ended = /[.!?]$/.test(readback) ? readback : `${readback}.`;
  return `${ended} That's about ${r0(totals.calories)} calories, with ${r0(totals.protein)} grams of protein, ${r0(totals.carbs)} carbs, and ${r0(totals.fat)} fat. Does that sound right?`;
}

export function loggedText(slotLabel: string, calories: number): string {
  return `Perfect, I logged your ${String(slotLabel || 'meal').toLowerCase()}. That's ${r0(calories)} calories, and you're all set.`;
}
