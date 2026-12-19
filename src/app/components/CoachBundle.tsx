import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { CARD } from './sazon';
import {
  subscriptionService, fmtBillingDate,
  type BundleMember, type BundleSettings, type BundleSyncSummary,
} from '../services/subscriptionService';

/**
 * Everfit bundle membership: Diana's Everfit clients get Sazon free while
 * their Everfit subscription is active. Stripe (same account) or a Zapier
 * signal (separate account) flips access automatically by email — this
 * section is the setup (which Stripe price/product is the Everfit one),
 * the roster, the manual overrides for email mismatches and exceptions,
 * and a reconcile against Stripe. IDs here are not secrets; the Zapier
 * shared secret stays in the server env.
 */
const field = 'bg-white border-[var(--sazon-border)] h-11 rounded-[14px] font-mono text-sm';
const label = 'text-[11px] font-black uppercase tracking-widest text-[var(--sazon-muted)] block mb-1';

function IdBadge({ source }: { source: 'app' | 'env' | null }) {
  return (
    <span className={`rounded-full text-[11px] font-black uppercase tracking-wide px-2.5 py-1 ${
      source ? 'bg-[var(--sazon-taupe-soft)] text-[var(--sazon-burgundy)]' : 'bg-amber-100 text-amber-800'}`}>
      {source === 'app' ? 'Set in app' : source === 'env' ? 'From server env' : 'Not set'}
    </span>
  );
}

export function CoachBundle() {
  const [settings, setSettings] = useState<BundleSettings | null>(null);
  const [priceId, setPriceId] = useState('');
  const [productId, setProductId] = useState('');
  const [members, setMembers] = useState<BundleMember[]>([]);
  const [grantEmail, setGrantEmail] = useState('');
  const [linkEmails, setLinkEmails] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<BundleSyncSummary | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    subscriptionService.getBundleSettings().then((s) => {
      setSettings(s);
      setPriceId(s.price.appId ?? '');
      setProductId(s.product.appId ?? '');
    }).catch((e) => toast.error(e instanceof Error ? e.message : 'Could not load bundle settings'));
    subscriptionService.bundleMembers().then(setMembers)
      .catch((e) => toast.error(e instanceof Error ? e.message : 'Could not load bundle members'));
  }, []);
  useEffect(load, [load]);

  const run = async (key: string, fn: () => Promise<void>, ok?: string) => {
    setBusy(key);
    try { await fn(); if (ok) toast.success(ok); load(); }
    catch (e) { toast.error(e instanceof Error ? e.message : 'That did not work'); }
    finally { setBusy(null); }
  };

  const saveIds = () => run('ids', async () => {
    const s = await subscriptionService.updateBundleSettings({
      bundlePriceId: priceId.trim() || null,
      bundleProductId: productId.trim() || null,
    });
    setSettings(s);
  }, 'Bundle IDs saved.');

  const sync = () => run('sync', async () => {
    setSummary(await subscriptionService.syncBundle());
  });

  return (
    <section className="space-y-3">
      <h2 className="text-[13px] font-black uppercase tracking-widest text-[var(--sazon-faint)]">
        Everfit bundle · {members.filter((m) => m.access).length} with access
      </h2>
      <div className={`${CARD} p-5 space-y-4`}>
        <p className="text-sm text-[var(--sazon-muted)] leading-relaxed">
          Clients on your Everfit membership get Sazon free while that membership is active —
          matched by the email they pay with in Everfit. When the membership lapses or cancels,
          Sazon access turns off and the regular paywall returns ($21/month App only, or $99/month for the full program). Tell bundle clients to
          register with their <strong className="text-[var(--sazon-espresso)]">Everfit email</strong>.
        </p>

        {!settings ? <p className="text-sm text-[var(--sazon-muted)]">Loading bundle settings…</p> : (
          <>
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <label className={label}>Everfit price ID (price_…)</label>
                <div className="flex items-center gap-2">
                  <Input className={field} value={priceId} onChange={(e) => setPriceId(e.target.value)}
                    placeholder={settings.price.envId ?? 'price_…'} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
                  <IdBadge source={settings.price.source} />
                </div>
                <p className="text-xs text-[var(--sazon-faint)] mt-1">
                  {settings.price.effectiveId
                    ? <>In use: <span className="font-mono break-all">{settings.price.effectiveId}</span></>
                    : 'Not set — webhook events cannot be matched to the bundle yet.'}
                </p>
              </div>
              <div>
                <label className={label}>Everfit product ID (prod_…)</label>
                <div className="flex items-center gap-2">
                  <Input className={field} value={productId} onChange={(e) => setProductId(e.target.value)}
                    placeholder={settings.product.envId ?? 'prod_…'} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
                  <IdBadge source={settings.product.source} />
                </div>
                <p className="text-xs text-[var(--sazon-faint)] mt-1">
                  Either ID is enough; the product ID also matches if Everfit ever changes the price.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={busy === 'ids'} onClick={() => void saveIds()}>
                {busy === 'ids' ? 'Saving…' : 'Save bundle IDs'}
              </Button>
              <Button variant="outline" disabled={busy === 'sync'} onClick={() => void sync()}>
                {busy === 'sync' ? 'Syncing…' : 'Sync from Stripe'}
              </Button>
              <span className="text-xs text-[var(--sazon-faint)]">
                Zapier signal secret: {settings.integrationsSecretConfigured ? 'configured on the server' : 'not configured'}
                {' · '}Stripe: {settings.stripeUsable ? 'configured' : 'not configured'}
              </span>
            </div>
            {summary && (
              <p className="text-sm text-[var(--sazon-muted)]">
                Sync checked {summary.checked} memberships against {summary.liveSubscriptions} live Everfit
                subscriptions: {summary.turnedOn} turned on, {summary.turnedOff} turned off, {summary.unchanged} unchanged.
              </p>
            )}
          </>
        )}

        <div className="border-t border-[var(--sazon-border)] pt-4 space-y-2">
          <label className={label}>Grant access by email (manual)</label>
          <div className="flex gap-2">
            <Input className="bg-white border-[var(--sazon-border)] h-11 rounded-[14px]" type="email"
              value={grantEmail} onChange={(e) => setGrantEmail(e.target.value)} placeholder="client@email.com" />
            <Button disabled={busy === 'grant' || !grantEmail.trim()} className="shrink-0"
              onClick={() => void run('grant', async () => {
                await subscriptionService.grantBundle(grantEmail.trim());
                setGrantEmail('');
              }, 'Bundle access granted.')}>
              Grant
            </Button>
          </div>
          <p className="text-xs text-[var(--sazon-faint)]">
            Works before they register — it links automatically when they sign up with that email.
          </p>
        </div>

        {members.length === 0
          ? <p className="text-sm text-[var(--sazon-muted)]">No bundle members yet.</p>
          : members.map((m) => (
            <div key={`${m.email}-${m.linked ? 'linked' : 'pending'}`} className="border-t border-[var(--sazon-border)] pt-3 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <strong>{m.name || m.email}</strong>
                <span className={`rounded-full text-[11px] font-black uppercase tracking-wide px-2.5 py-1 ${
                  m.access ? 'bg-[var(--sazon-taupe-soft)] text-[var(--sazon-burgundy)]' : 'bg-amber-100 text-amber-800'}`}>
                  {m.access ? 'Access on' : 'Access off'}
                </span>
                <span className="text-sm text-[var(--sazon-muted)]">
                  {m.status.replace(/_/g, ' ')}
                  {m.linked ? '' : ' · pending registration'}
                  {m.currentPeriodEnd ? ` · ${m.cancelAtPeriodEnd ? 'ends' : 'through'} ${fmtBillingDate(m.currentPeriodEnd)}` : ''}
                  {m.source ? ` · via ${m.source.replace(/_/g, ' ')}` : ''}
                </span>
                <span className="flex-1" />
                {m.access
                  ? <button className="text-sm font-bold text-[var(--sazon-burgundy)]"
                      onClick={() => void run(`revoke-${m.email}`, async () => { await subscriptionService.revokeBundle(m.email); }, 'Bundle access revoked.')}>
                      Revoke
                    </button>
                  : <button className="text-sm font-bold text-[var(--sazon-burgundy)]"
                      onClick={() => void run(`grant-${m.email}`, async () => { await subscriptionService.grantBundle(m.email); }, 'Bundle access granted.')}>
                      Grant
                    </button>}
              </div>
              {m.bundleEmail && m.bundleEmail !== m.email && (
                <p className="text-xs text-[var(--sazon-faint)]">Everfit bills {m.bundleEmail} — this account uses {m.email}.</p>
              )}
              {!m.linked && (
                <div className="flex gap-2 items-center">
                  <Input className="bg-white border-[var(--sazon-border)] h-9 rounded-[12px] text-sm max-w-xs"
                    placeholder="Their Sazon account email"
                    value={linkEmails[m.email] || ''}
                    onChange={(e) => setLinkEmails((s) => ({ ...s, [m.email]: e.target.value }))} />
                  <button className="text-sm font-bold text-[var(--sazon-burgundy)] shrink-0"
                    disabled={!linkEmails[m.email]?.trim()}
                    onClick={() => void run(`link-${m.email}`, async () => {
                      await subscriptionService.linkBundle(m.email, linkEmails[m.email].trim());
                    }, 'Bundle record linked to that account.')}>
                    Link account
                  </button>
                </div>
              )}
            </div>
          ))}
      </div>
    </section>
  );
}
