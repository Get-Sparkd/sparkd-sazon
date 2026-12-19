import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { subscriptionService, fmtBillingDate, couponGrantLabel, type SubscriptionStatus } from '../services/subscriptionService';

/** Settings billing: real status from /billing/status (Stripe trial/plan or
 *  coupon free time), coupon redemption, and the Stripe Billing Portal. */
export function BillingSection() {
  const [s, setS] = useState<SubscriptionStatus | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    subscriptionService.getStatus().then(setS).catch(() => setS(null));
  }, []);
  useEffect(load, [load]);

  const redeem = async () => {
    if (!code.trim()) return;
    setBusy(true);
    try {
      const g = await subscriptionService.redeemCoupon(code.trim(), 'settings');
      toast.success(`Coupon applied — ${couponGrantLabel(g)}.`);
      setCode(''); load();
    } catch (err) { toast.error(err instanceof Error ? err.message : 'That coupon could not be redeemed.'); }
    finally { setBusy(false); }
  };

  const plan = s?.plan === 'program' ? 'Sparkd Society' : s?.plan === 'monthly' ? 'Sparkd Sazón App' : null;
  return (
    <div className="p-5 space-y-3">
      {!s ? <p className="text-sm text-gray-500">Loading your billing status…</p>
      : s.source === 'bundle' ? (
        <p className="text-sm text-gray-700 leading-relaxed">
          <strong>Included with your Everfit membership</strong>
          {s.bundle?.currentPeriodEnd
            ? (s.bundle.cancelAtPeriodEnd
              ? <> — your membership ends {fmtBillingDate(s.bundle.currentPeriodEnd)}, and Sazon access ends with it.</>
              : <> — active through {fmtBillingDate(s.bundle.currentPeriodEnd)}, and it renews with your membership.</>)
            : '.'}
          {' '}No card on file with Sazon, nothing will be charged here.
        </p>
      ) : s.source === 'coupon' ? (
        <p className="text-sm text-gray-700 leading-relaxed">
          {s.coupon?.lifetime
            ? <><strong>Free for life</strong> with coupon {s.coupon.code}. No card on file, nothing will ever be charged.</>
            : <><strong>Free with coupon {s.coupon?.code}</strong> until {fmtBillingDate(s.coupon?.freeUntil)}.
              No card on file, nothing will be charged.
              {s.trialEligible ? ' After that, your 7-day free trial is still available.' : ''}</>}
        </p>
      ) : s.status === 'trialing' ? (
        <p className="text-sm text-gray-700 leading-relaxed">
          <strong>{plan || 'Subscription'} — free trial</strong> until {fmtBillingDate(s.trialEnd || s.currentPeriodEnd)}.
          {s.willCancelAtPeriodEnd ? ' Canceled: you will not be charged.' : ' Then it renews automatically unless you cancel.'}
        </p>
      ) : s.isActive ? (
        <p className="text-sm text-gray-700 leading-relaxed">
          <strong>{plan || 'Subscription'} — active</strong>
          {s.amount != null ? ` · ${new Intl.NumberFormat('en-US', { style: 'currency', currency: (s.currency || 'usd').toUpperCase() }).format(s.amount / 100)}/month` : ''}
          {s.currentPeriodEnd ? (s.willCancelAtPeriodEnd
            ? `, access until ${fmtBillingDate(s.currentPeriodEnd)} (canceled, no renewal).`
            : `, renews ${fmtBillingDate(s.currentPeriodEnd)}.`) : '.'}
        </p>
      ) : (
        <p className="text-sm text-gray-700 leading-relaxed">
          No active subscription{s.status !== 'none' ? ` (last status: ${s.status.replace(/_/g, ' ')})` : ''}.
          {s.trialEligible ? ' Your first 7 days are free.' : ''}{' '}
          <Link to="/resubscribe" className="font-semibold text-[var(--sazon-burgundy)] underline">See plans</Link>
        </p>
      )}
      {s?.source !== 'stripe' && !s?.coupon?.lifetime && (
        <div className="flex gap-2">
          <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="Coupon code" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
            className="bg-white border-[var(--sazon-border)] h-11 rounded-[16px] tracking-[0.08em]" />
          <Button onClick={() => void redeem()} disabled={busy || !code.trim()}
            className="h-11 rounded-[16px] font-semibold shrink-0">Redeem</Button>
        </div>
      )}
      {s?.hasStripeCustomer && (
        <>
          <p className="text-xs text-gray-500 leading-relaxed">
            Manage or cancel in the Stripe Billing Portal. Canceling stops future renewals —
            you keep access until the end of your current period.
          </p>
          <Button onClick={async () => {
              try { window.location.assign((await subscriptionService.portal()).url); }
              catch (err) { toast.error(err instanceof Error ? err.message : 'Billing is unavailable'); }
            }}
            className="w-full bg-[var(--sazon-burgundy)] hover:bg-[var(--sazon-burgundy-deep)] text-white font-semibold rounded-[16px] h-11">
            Manage Subscription
          </Button>
        </>
      )}
    </div>
  );
}
