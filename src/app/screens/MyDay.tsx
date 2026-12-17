import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Check, PenLine, RefreshCw, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  AlsoLoggedToday, CARD, ErrorState, LoadingState, MacroLine, ProfileAvatar, RecipePhoto,
  RemoveLoggedDialog, SelectionName, SlotStatePill, honestHeadline, materiallyOff, offText, prettyDate, r0,
  rememberDayBefore, tabForSlotType,
} from '../components/sazon';
import { localDateString, sazonService, type DaySlot, type Macros, type SazonToday } from '../services/sazonService';

/** My Day: the whole day in one place — breakdown plus every meal. */
export function MyDay() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const date = params.get('date') || localDateString();
  const [today, setToday] = useState<SazonToday | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [removingLogged, setRemovingLogged] = useState<DaySlot | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setToday(await sazonService.getToday(date)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load your day'); }
    finally { setLoading(false); }
  }, [date]);
  useEffect(() => { void load(); }, [load]);

  const menuHref = (s: DaySlot) => `/menu?tab=${tabForSlotType(s.type)}&slotId=${encodeURIComponent(s.id)}&date=${date}`;
  const logHref = (s: DaySlot) => `/log?slotId=${encodeURIComponent(s.id)}&date=${date}&mealType=${s.type}&label=${encodeURIComponent(s.label)}&from=my-day`;
  const loggedHref = (s: DaySlot) => `${logHref(s)}&view=logged`;
  const clear = async (s: DaySlot) => {
    setBusy(s.id);
    try { rememberDayBefore(today, s.id); setToday(await sazonService.clearSlot(s.id, date)); }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Could not remove that meal'); }
    finally { setBusy(null); }
  };
  const markEaten = async (s: DaySlot) => {
    setBusy(s.id);
    try { setToday(await sazonService.markSlotEaten(s.id, date)); }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Could not mark that meal as eaten'); }
    finally { setBusy(null); }
  };
  const completed = today?.slots.filter((s) => s.status !== 'empty').length ?? 0;
  const allChosen = !!today && today.slots.length > 0 && completed === today.slots.length;
  // Chosen is not the same as on target: judge the server's totals against
  // its targets (guidance, when sent, says it in the server's own words).
  const off = today ? materiallyOff(today.consumed, today.targets) : [];

  return (
    <div className="min-h-screen bg-[var(--sazon-cream)] px-5 pt-6 pb-32">
      <div className="max-w-sm md:max-w-[640px] mx-auto space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="sazon-eyebrow text-[var(--sazon-gold-deep)]">{prettyDate(date)}</p>
            <h1 className="sazon-display text-[38px] leading-[1.05] text-[var(--sazon-espresso)] mt-1">My Day<span className="text-[var(--sazon-burgundy)]">.</span></h1>
            <p className="text-sm text-[var(--sazon-muted)] mt-1">Every meal, in one place.</p>
          </div>
          <ProfileAvatar />
        </div>

        {loading ? <LoadingState label="Setting your table…" />
          : error ? <ErrorState message={error} onRetry={() => void load()} />
          : !today ? null : (
          <>
            <section className={`${CARD} p-5`}>
              <h2 className="sazon-display text-[26px] text-[var(--sazon-espresso)]">Daily breakdown</h2>
              <p className="text-[13px] text-[var(--sazon-muted)] mt-0.5">Planned totals include meals you've logged.</p>
              <table className="mt-3 w-full text-left text-sm tabular-nums">
                <thead><tr className="border-b border-[var(--sazon-border-soft)] text-[var(--sazon-muted)]">
                  <th scope="col"><span className="sr-only">Macro</span></th>
                  {['Target', 'Planned', 'Remaining'].map((n) => <th key={n} scope="col" className="py-2 pl-1 text-right font-semibold">{n}</th>)}
                </tr></thead>
                <tbody>
                  {([['Calories', 'calories', ''], ['Protein', 'protein', 'g'], ['Carbs', 'carbs', 'g'], ['Fat', 'fat', 'g']] as Array<[string, keyof Macros, string]>).map(([label, key, unit]) => (
                    <tr key={key} className="border-b border-[var(--sazon-border-soft)] last:border-0">
                      <th scope="row" className="py-2.5 font-bold text-[var(--sazon-espresso)]">{label}</th>
                      <td className="py-2.5 text-right text-[var(--sazon-muted)]">{r0(today.targets[key]).toLocaleString()}{unit}</td>
                      <td className="py-2.5 text-right text-[var(--sazon-muted)]">{r0(today.consumed[key]).toLocaleString()}{unit}</td>
                      <td className="py-2.5 text-right font-extrabold text-[var(--sazon-espresso)]">
                        {(() => { const left = r0(today.targets[key]) - r0(today.consumed[key]);
                          return left < 0 ? `${Math.abs(left).toLocaleString()}${unit} over` : `${left.toLocaleString()}${unit}`; })()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className={`mt-4 rounded-[16px] px-3.5 py-3 text-sm flex items-start gap-2 ${allChosen && off.length ? 'bg-[#FAF3E3] text-[#6A5643]' : 'bg-[#EDF1E9] text-[#435437]'}`}>
                {allChosen && !off.length ? <Check className="w-4 h-4 mt-0.5 flex-shrink-0" /> : <Sparkles className="w-4 h-4 mt-0.5 flex-shrink-0" />}
                <span>
                  {allChosen && today.guidance
                    ? `${honestHeadline(today.guidance.headline)} ${today.guidance.detail}`.trim()
                    : !allChosen
                      ? `${completed} of ${today.slots.length} meals chosen.`
                      : off.length
                        ? `Every meal is chosen, and the day lands ${offText(today.consumed, today.targets)}. Swap a meal below if you'd like it closer.`
                        : 'Every meal is chosen, and the day lands close to your targets.'}
                  {!allChosen && today.guidance && (
                    <span className="block mt-1 text-[13px] opacity-90">
                      {honestHeadline(today.guidance.headline)}
                      {today.guidance.detail ? ` ${today.guidance.detail}` : ''}
                    </span>
                  )}
                </span>
              </div>
            </section>

            <section>
              <h2 className="sazon-display text-[26px] text-[var(--sazon-espresso)] mb-3 px-1">Your meals</h2>
              <div className="space-y-3">
                {today.slots.map((slot) => (
                  <section key={slot.id} className={`${CARD} p-4 space-y-2.5`}>
                    <div className="flex items-center gap-3.5 cursor-pointer" role="button" tabIndex={0}
                      onClick={() => navigate(slot.status === 'logged' ? loggedHref(slot)
                        : slot.selection?.recipeId
                          ? `/menu/${encodeURIComponent(slot.selection.recipeId)}?slotId=${encodeURIComponent(slot.id)}&date=${date}`
                          : slot.selection ? logHref(slot) : menuHref(slot))}
                      onKeyDown={(e) => { if (e.key === 'Enter') (e.currentTarget as HTMLDivElement).click(); }}>
                      <div className="w-[58px] h-[58px] rounded-[18px] overflow-hidden flex-shrink-0 border border-[var(--sazon-border-soft)]">
                        <RecipePhoto photoUrl={slot.selection?.photoUrl ?? null} name={slot.label} className="w-full h-full" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="flex-1 text-[17px] font-extrabold text-[var(--sazon-espresso)]">{slot.label}</h3>
                          {slot.selection ? <SlotStatePill slot={slot} /> : (
                            <span className="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold bg-[#F5F4F1] text-[var(--sazon-muted)]">Reserved</span>
                          )}
                        </div>
                        {slot.selection && <SelectionName selection={slot.selection} />}
                        <p>{slot.selection ? <MacroLine macros={slot.selection.macros} /> : slot.budget ? <MacroLine macros={slot.budget} /> : null}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      {slot.selection ? (
                        <>
                          {!(slot.status === 'recipe' && slot.state === 'eaten') && (
                            <button onClick={() => navigate(menuHref(slot))} className="inline-flex items-center gap-1.5 text-sm font-bold text-[var(--sazon-espresso)]"><RefreshCw className="w-4 h-4" /> Swap</button>
                          )}
                          {slot.status === 'recipe' && slot.state === 'planned' && (
                            <button disabled={busy === slot.id} onClick={() => void markEaten(slot)} className="inline-flex items-center gap-1.5 text-sm font-bold text-[var(--sazon-burgundy)]"><Check className="w-4 h-4" /> Mark as eaten</button>
                          )}
                          <button disabled={busy === slot.id} onClick={() => (slot.status === 'logged' ? setRemovingLogged(slot) : void clear(slot))} className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--sazon-muted)]"><X className="w-4 h-4" /> Remove</button>
                          {slot.status !== 'logged' && slot.selection.recipeId && (
                            <Link to={`/menu/${encodeURIComponent(slot.selection.recipeId)}?slotId=${encodeURIComponent(slot.id)}&date=${date}`} className="ml-auto text-sm font-bold text-[var(--sazon-burgundy)]">Your portion</Link>
                          )}
                          {slot.status === 'logged' && (
                            <button onClick={() => navigate(loggedHref(slot))} className="ml-auto inline-flex items-center gap-1.5 text-sm font-bold text-[var(--sazon-burgundy)]"><PenLine className="w-3.5 h-3.5" /> Edit in Log</button>
                          )}
                        </>
                      ) : (
                        <>
                          <button onClick={() => navigate(menuHref(slot))} className="inline-flex items-center gap-1.5 text-sm font-extrabold text-[var(--sazon-burgundy)]">Choose meal <ArrowRight className="w-4 h-4" /></button>
                          <button onClick={() => navigate(logHref(slot))} className="inline-flex items-center gap-1.5 text-[13px] font-bold text-[var(--sazon-muted)]"><PenLine className="w-3.5 h-3.5" /> Log something else</button>
                        </>
                      )}
                    </div>
                  </section>
                ))}
              </div>
            </section>

            <AlsoLoggedToday meals={today.unassignedMeals ?? []} date={date} from="my-day" />
          </>
        )}
        {removingLogged && (
          <RemoveLoggedDialog slot={removingLogged} date={date}
            onClose={() => setRemovingLogged(null)} onDone={setToday} />
        )}
      </div>
    </div>
  );
}
