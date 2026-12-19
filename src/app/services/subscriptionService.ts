import { apiClient } from './api';

export interface SubscriptionStatus {
  hasSubscription: boolean; status: string; isActive: boolean;
  source: 'stripe' | 'bundle' | 'coupon' | null;
  provider: 'stripe' | null; plan: 'monthly' | 'program' | null;
  amount: number | null; currency: string | null;
  currentPeriodEnd: string | null; willCancelAtPeriodEnd: boolean;
  trialEnd: string | null; trialUsed: boolean; trialEligible: boolean; trialDays: number;
  coupon: { code: string; freeUntil: string | null; lifetime: boolean } | null;
  bundle: { status: string; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; source: string | null } | null;
  hasStripeCustomer: boolean;
}
/** Coach-only Everfit bundle settings. IDs in full (not secrets); the
 *  Zapier shared secret is env-only and reported as a boolean. */
export interface BundleIdSetting {
  effectiveId: string | null; appId: string | null; envId: string | null;
  source: 'app' | 'env' | null;
}
export interface BundleSettings {
  price: BundleIdSetting; product: BundleIdSetting;
  integrationsSecretConfigured: boolean; stripeUsable: boolean;
}
export interface BundleMember {
  email: string; linked: boolean; userId: string | null; name: string | null;
  status: string; access: boolean;
  stripeCustomerId: string | null; stripeSubscriptionId: string | null;
  bundleEmail: string | null; currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean; source: string | null;
  lastEventAt: string | null; lastSyncedAt: string | null; updatedAt: string;
}
export interface BundleSyncSummary {
  checked: number; turnedOn: number; turnedOff: number; unchanged: number; liveSubscriptions: number;
}
export interface BillingConfig {
  configured: boolean; testMode: boolean; publishableKey: string | null; trialDays: number; paywallEnabled: boolean;
  anyAvailable: boolean;
  plans: Array<{ id: 'monthly' | 'program'; label: string; name: string; tagline: string;
    period: string; intended: string;
    price: string | null; amount: number | null; available: boolean;
    reason: 'key_missing' | 'id_missing' | 'inactive' | 'unavailable' | null;
    paymentLink: string | null; trialDays: number;
    differsFromIntended: boolean }> ;
}
export interface Coupon {
  id: string; code: string; description: string;
  duration: { amount: number | null; unit: 'days' | 'months' | 'years' | 'lifetime' };
  maxRedemptions: number | null; perUserLimit: number;
  validFrom: string | null; validUntil: string | null;
  active: boolean; newUsersOnly: boolean; redemptionCount: number;
}
/** Coach-only Stripe price-ID settings. Price IDs only — secret keys never
 *  leave the server env, so the stripe block is configured-or-not booleans. */
export interface StripePriceSetting {
  effectivePriceId: string | null; appPriceId: string | null; envPriceId: string | null;
  defaultPriceId: string | null;
  source: 'app' | 'env' | 'default' | null;
  expectedAmount: number; expectedCurrency: string; interval: 'month' | 'year';
}
export interface PaymentLinkSetting {
  url: string; appUrl: string | null; envUrl: string | null; defaultUrl: string;
  source: 'app' | 'env' | 'default';
}
export interface StripeSettings {
  prices: { monthly: StripePriceSetting; program: StripePriceSetting };
  paymentLinks: { monthly: PaymentLinkSetting; program: PaymentLinkSetting };
  pricePlanMap: Array<{ id: string; plan: 'monthly' | 'program' }>;
  stripe: {
    secretKeyConfigured: boolean; webhookSecretConfigured: boolean;
    publishableKeyConfigured: boolean; paywallEnabled: boolean; testMode: boolean;
  };
}
/** One price checked against Stripe. A differing amount comes back as a
 *  warning, not an error; bad format / not found / inactive / not recurring /
 *  wrong interval are 400s whose server message is shown as-is. */
export interface StripePriceVerification {
  status: 'verified' | 'unverified'; priceId: string | null; active: boolean | null;
  amount: number | null; currency: string | null; interval: string | null;
  intervalCount: number | null; formattedAmount: string | null; warning: string | null;
}
export type StripeVerification = {
  monthly: StripePriceVerification | null; program: StripePriceVerification | null;
};
/** Absent = unchanged; a string sets the app value; null/'' clears it. */
export interface StripePriceIdsBody {
  monthlyPriceId?: string | null; programPriceId?: string | null;
  paymentLinkMonthly?: string | null; paymentLinkProgram?: string | null;
  pricePlanMap?: Record<string, 'monthly' | 'program' | null>;
}
export interface CouponRedemption {
  id: string; couponId: string; code: string;
  user: { id: string; email: string; name: string | null } | null;
  redeemedAt: string; freeFrom: string; freeUntil: string | null; lifetime: boolean; source: string;
}
async function data<T>(p: Promise<{ success: boolean; data?: T; message?: string }>): Promise<T> {
  const r = await p;
  if (!r.success || !r.data) throw new Error(r.message || 'Billing request failed');
  return r.data;
}
/** PUT returns the settings plus a verification block; accept the settings
 *  either spread at the top level or nested under `settings`. */
function settingsWithVerification(
  r: StripeSettings & { verification: StripeVerification } | { settings: StripeSettings; verification: StripeVerification },
): StripeSettings & { verification: StripeVerification } {
  return 'settings' in r ? { ...r.settings, verification: r.verification } : r;
}
export const subscriptionService = {
  getStatus: () => data(apiClient.get<SubscriptionStatus>('/billing/status')),
  getConfig: () => data(apiClient.get<BillingConfig>('/billing/config')),
  checkout: (plan: 'monthly' | 'program', flow?: 'registration') =>
    data(apiClient.post<{ url: string }>('/billing/checkout', { plan, flow })),
  verifySession: (sessionId: string) => data(apiClient.post<SubscriptionStatus>('/billing/verify-session', { sessionId })),
  portal: () => data(apiClient.post<{ url: string }>('/billing/portal')),
  resync: () => data(apiClient.post<SubscriptionStatus>('/billing/resync')),
  /** Our in-app coupon (not a Stripe promo code): free time, no card. */
  redeemCoupon: (code: string, source: 'paywall' | 'settings') =>
    data(apiClient.post<{ code: string; freeUntil: string | null; lifetime: boolean }>('/billing/coupons/redeem', { code, source })),
  // Coach panel
  getStripeSettings: () => data(apiClient.get<StripeSettings>('/billing/stripe-settings')),
  updateStripeSettings: async (body: StripePriceIdsBody) => settingsWithVerification(await data(
    apiClient.put<StripeSettings & { verification: StripeVerification } | { settings: StripeSettings; verification: StripeVerification }>('/billing/stripe-settings', body))),
  /** Check IDs against Stripe without saving; omit an ID to check the effective one. */
  testStripeSettings: async (body: StripePriceIdsBody = {}) =>
    (await data(apiClient.post<{ verification: StripeVerification }>('/billing/stripe-settings/test', body))).verification,
  listCoupons: async () => (await data(apiClient.get<{ coupons: Coupon[] }>('/billing/coupons'))).coupons,
  createCoupon: (body: Record<string, unknown>) => data(apiClient.post<Coupon>('/billing/coupons', body)),
  updateCoupon: (id: string, body: Record<string, unknown>) => data(apiClient.put<Coupon>(`/billing/coupons/${id}`, body)),
  deactivateCoupon: (id: string) => data(apiClient.post<Coupon>(`/billing/coupons/${id}/deactivate`)),
  couponRedemptions: async (id: string) =>
    (await data(apiClient.get<{ redemptions: CouponRedemption[] }>(`/billing/coupons/${id}/redemptions`))).redemptions,
  // Coach panel — Everfit bundle membership
  getBundleSettings: () => data(apiClient.get<BundleSettings>('/billing/bundle/settings')),
  updateBundleSettings: (body: { bundlePriceId?: string | null; bundleProductId?: string | null }) =>
    data(apiClient.put<BundleSettings>('/billing/bundle/settings', body)),
  bundleMembers: async () => (await data(apiClient.get<{ members: BundleMember[] }>('/billing/bundle/members'))).members,
  grantBundle: (email: string) => data(apiClient.post('/billing/bundle/members/grant', { email })),
  revokeBundle: (email: string) => data(apiClient.post('/billing/bundle/members/revoke', { email })),
  linkBundle: (pendingEmail: string, userEmail: string) =>
    data(apiClient.post('/billing/bundle/members/link', { pendingEmail, userEmail })),
  syncBundle: () => data(apiClient.post<BundleSyncSummary>('/billing/bundle/sync', {})),
};
export const fmtBillingDate = (iso: string | null | undefined) => iso
  ? new Date(iso).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) : null;
export const couponGrantLabel = (g: { freeUntil: string | null; lifetime?: boolean }) =>
  g.lifetime ? 'free for life' : `free until ${fmtBillingDate(g.freeUntil)}`;
