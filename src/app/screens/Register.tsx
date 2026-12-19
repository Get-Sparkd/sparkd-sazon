import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { motion } from 'motion/react';
import logo from '../../assets/sparkd-sazon-logo.png';
import { useAuth } from '../context/AuthContext';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { spring, tap, staggerContainer as staggerContainerFactory } from '../lib/motion';
import { getPaywallEnabled, usePaywallEnabled } from '../lib/paywall';
import { ApiError } from '../services/api';
import {
  normalizeInstagramHandle, normalizeReferralCode, phoneNumberError,
  MARKETING_TEXTS_CONSENT,
} from '../lib/contact';

const staggerContainer = staggerContainerFactory(0.08);

const fadeUp = {
  hidden: { opacity: 0, y: 12 },
  visible: {
    opacity: 1,
    y: 0,
    transition: spring.snappy,
  },
};

interface FormData {
  email: string;
  password: string;
  confirmPassword: string;
  firstName: string;
  lastName: string;
  referralCode: string;
  couponCode: string;
  instagramHandle: string;
  phoneNumber: string;
  marketingTextsConsent: boolean;
}

interface AccountStepProps {
  formData: FormData;
  onChange: (patch: Partial<FormData>) => void;
  onNext: () => void;
  paymentStep?: boolean;
}

function AccountStep({ formData, onChange, onNext, paymentStep }: AccountStepProps) {
  const { t } = useTranslation();
  const [showPassword, setShowPassword] = useState(false);
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; phoneNumber?: string; password?: string; confirmPassword?: string }>({});

  const handleNext = (e: React.FormEvent) => {
    e.preventDefault();
    setErrors({});

    const newErrors: { email?: string; phoneNumber?: string; password?: string; confirmPassword?: string } = {};
    if (!formData.email) newErrors.email = 'Email is required';
    const phoneError = phoneNumberError(formData.phoneNumber);
    if (phoneError) newErrors.phoneNumber = phoneError;
    if (!formData.password) newErrors.password = 'Password is required';
    else if (formData.password.length < 6) newErrors.password = 'Must be at least 6 characters';
    if (formData.password && formData.password !== formData.confirmPassword) {
      newErrors.confirmPassword = 'Passwords don\'t match';
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      if (newErrors.email) toast.error(t('register.fillFields'));
      else if (newErrors.phoneNumber) toast.error(newErrors.phoneNumber);
      else if (newErrors.password) toast.error(t('register.passwordLength'));
      else if (newErrors.confirmPassword) toast.error(t('register.passwordMatch'));
      return;
    }
    if (!ageConfirmed) {
      toast.error('You must be 18 or older to create an account.');
      return;
    }
    if (!termsAccepted) {
      toast.error('You must accept the Terms & Conditions to continue.');
      return;
    }
    onNext();
  };

  return (
    <motion.form
      onSubmit={handleNext}
      variants={staggerContainer}
      initial="hidden"
      animate="visible"
      className="space-y-5"
    >
      <motion.div variants={fadeUp} className="grid grid-cols-2 gap-4">
        <div>
          <Label htmlFor="firstName" className="text-gray-700 mb-2 block text-sm">
            {t('register.firstName')}
          </Label>
          <Input
            id="firstName"
            type="text"
            value={formData.firstName}
            onChange={(e) => onChange({ firstName: e.target.value })}
            className="bg-white border-[var(--sazon-border)] text-gray-900 h-12 rounded-[16px] focus:border-[var(--sazon-burgundy)] focus:ring-2 focus:ring-[var(--sazon-burgundy)]/20 transition-all"
            placeholder="John"
          />
        </div>
        <div>
          <Label htmlFor="lastName" className="text-gray-700 mb-2 block text-sm">
            {t('register.lastName')}
          </Label>
          <Input
            id="lastName"
            type="text"
            value={formData.lastName}
            onChange={(e) => onChange({ lastName: e.target.value })}
            className="bg-white border-[var(--sazon-border)] text-gray-900 h-12 rounded-[16px] focus:border-[var(--sazon-burgundy)] focus:ring-2 focus:ring-[var(--sazon-burgundy)]/20 transition-all"
            placeholder="Doe"
          />
        </div>
      </motion.div>

      <motion.div variants={fadeUp}>
        <Label htmlFor="email" className="text-gray-700 mb-2 block text-sm">
          {t('register.email')} *
        </Label>
        <Input
          id="email"
          type="email"
          value={formData.email}
          onChange={(e) => {
            onChange({ email: e.target.value });
            setErrors((prev) => ({ ...prev, email: undefined }));
          }}
          aria-invalid={!!errors.email}
          className={`bg-white border-[var(--sazon-border)] text-gray-900 h-12 rounded-[16px] focus:border-[var(--sazon-burgundy)] focus:ring-2 focus:ring-[var(--sazon-burgundy)]/20 transition-all${errors.email ? ' border-red-400 ring-red-400/20' : ''}`}
          placeholder="you@example.com"
          required
        />
        {errors.email && <p className="text-[12px] text-red-500 mt-1 px-1">{errors.email}</p>}
      </motion.div>

      <motion.div variants={fadeUp}>
        <Label htmlFor="phoneNumber" className="text-gray-700 mb-2 block text-sm">
          Phone number *
        </Label>
        <Input
          id="phoneNumber"
          type="tel"
          value={formData.phoneNumber}
          onChange={(e) => {
            onChange({ phoneNumber: e.target.value });
            setErrors((prev) => ({ ...prev, phoneNumber: undefined }));
          }}
          autoComplete="tel"
          inputMode="tel"
          aria-invalid={!!errors.phoneNumber}
          className={`bg-white border-[var(--sazon-border)] text-gray-900 h-12 rounded-[16px] focus:border-[var(--sazon-burgundy)] focus:ring-2 focus:ring-[var(--sazon-burgundy)]/20 transition-all${errors.phoneNumber ? ' border-red-400 ring-red-400/20' : ''}`}
          placeholder="(555) 555-5555"
          required
        />
        {errors.phoneNumber && <p className="text-[12px] text-red-500 mt-1 px-1">{errors.phoneNumber}</p>}
      </motion.div>

      <motion.div variants={fadeUp} className="space-y-3 px-1">
        <p className="text-xs text-gray-500 leading-relaxed">
          Diana may contact you by email, phone, or Instagram about your account,
          subscription, and coaching. See our{' '}
          <a href="/privacy" target="_blank" className="text-[var(--sazon-burgundy)] underline font-medium">Privacy Policy</a>.
          Marketing is optional:
        </p>
        <label className="flex items-start gap-3 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={formData.marketingTextsConsent}
            onChange={(e) => onChange({ marketingTextsConsent: e.target.checked })}
            className="mt-0.5 h-4 w-4 flex-shrink-0 accent-[var(--sazon-burgundy)]"
          />
          <span className="text-xs text-gray-600 leading-relaxed">
            {MARKETING_TEXTS_CONSENT}{' '}
            <a href="/privacy" target="_blank" className="text-[var(--sazon-burgundy)] underline">Privacy</a>{' · '}
            <a href="/terms" target="_blank" className="text-[var(--sazon-burgundy)] underline">Terms</a>
          </span>
        </label>
      </motion.div>

      <motion.div variants={fadeUp}>
        <Label htmlFor="password" className="text-gray-700 mb-2 block text-sm">
          {t('register.password')} *
        </Label>
        <div className="relative">
          <Input
            id="password"
            type={showPassword ? 'text' : 'password'}
            value={formData.password}
            onChange={(e) => {
              onChange({ password: e.target.value });
              setErrors((prev) => ({ ...prev, password: undefined }));
            }}
            aria-invalid={!!errors.password}
            className={`bg-white border-[var(--sazon-border)] text-gray-900 h-12 rounded-[16px] pr-12 focus:border-[var(--sazon-burgundy)] focus:ring-2 focus:ring-[var(--sazon-burgundy)]/20 transition-all${errors.password ? ' border-red-400 ring-red-400/20' : ''}`}
            placeholder="••••••••"
            required
          />
          <motion.button
            type="button"
            whileTap={tap.icon}
            transition={spring.snappy}
            onClick={() => setShowPassword(!showPassword)}
            className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700"
          >
            {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
          </motion.button>
        </div>
        <p className="text-xs text-gray-500 mt-1">{t('register.passwordHint')}</p>
        {errors.password && <p className="text-[12px] text-red-500 mt-1 px-1">{errors.password}</p>}
      </motion.div>

      <motion.div variants={fadeUp}>
        <Label htmlFor="confirmPassword" className="text-gray-700 mb-2 block text-sm">
          {t('register.confirmPassword')} *
        </Label>
        <Input
          id="confirmPassword"
          type={showPassword ? 'text' : 'password'}
          value={formData.confirmPassword}
          onChange={(e) => {
            onChange({ confirmPassword: e.target.value });
            setErrors((prev) => ({ ...prev, confirmPassword: undefined }));
          }}
          aria-invalid={!!errors.confirmPassword}
          className={`bg-white border-[var(--sazon-border)] text-gray-900 h-12 rounded-[16px] focus:border-[var(--sazon-burgundy)] focus:ring-2 focus:ring-[var(--sazon-burgundy)]/20 transition-all${errors.confirmPassword ? ' border-red-400 ring-red-400/20' : ''}`}
          placeholder="••••••••"
          required
        />
        {errors.confirmPassword && <p className="text-[12px] text-red-500 mt-1 px-1">{errors.confirmPassword}</p>}
      </motion.div>

      <motion.div variants={fadeUp}>
        <Label htmlFor="referralCode" className="text-gray-700 mb-2 block text-sm">
          Referral code <span className="text-gray-400 font-normal">(optional)</span>
        </Label>
        <Input
          id="referralCode"
          type="text"
          value={formData.referralCode}
          onChange={(e) => onChange({ referralCode: e.target.value.toUpperCase() })}
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          className="bg-white border-[var(--sazon-border)] text-gray-900 h-12 rounded-[16px] focus:border-[var(--sazon-burgundy)] focus:ring-2 focus:ring-[var(--sazon-burgundy)]/20 transition-all tracking-[0.12em]"
          placeholder="A friend's code"
        />
      </motion.div>

      <motion.div variants={fadeUp}>
        <Label htmlFor="couponCode" className="text-gray-700 mb-2 block text-sm">
          Coupon code <span className="text-gray-400 font-normal">(optional)</span>
        </Label>
        <Input
          id="couponCode"
          type="text"
          value={formData.couponCode}
          onChange={(e) => onChange({ couponCode: e.target.value.toUpperCase() })}
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          className="bg-white border-[var(--sazon-border)] text-gray-900 h-12 rounded-[16px] focus:border-[var(--sazon-burgundy)] focus:ring-2 focus:ring-[var(--sazon-burgundy)]/20 transition-all tracking-[0.12em]"
          placeholder="Diana's coupon, if you have one"
        />
        <p className="text-[12px] text-gray-400 mt-1 px-1">Free time, no card needed. Different from a referral code.</p>
      </motion.div>

      <motion.div variants={fadeUp} className="rounded-[20px] border border-[var(--sazon-border)] bg-white p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">
            Stay in touch <span className="text-gray-400 font-normal">(optional)</span>
          </h2>
          <p className="text-xs text-gray-500 mt-1 leading-relaxed">
            Add your Instagram if you'd like Diana to find you there. Only you and Diana can see this — never other clients.
          </p>
        </div>
        <div>
          <Label htmlFor="instagramHandle" className="text-gray-700 mb-2 block text-sm">
            Instagram
          </Label>
          <div className="relative">
            <span aria-hidden="true" className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 text-[16px]">@</span>
            <Input
              id="instagramHandle"
              type="text"
              value={formData.instagramHandle}
              onChange={(e) => onChange({ instagramHandle: e.target.value.replace(/^@+/, '') })}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="bg-white border-[var(--sazon-border)] text-gray-900 h-12 rounded-[16px] focus:border-[var(--sazon-burgundy)] focus:ring-2 focus:ring-[var(--sazon-burgundy)]/20 transition-all pl-9"
              placeholder="yourhandle"
            />
          </div>
        </div>
      </motion.div>

      <motion.label variants={fadeUp} className="flex items-start gap-3 cursor-pointer select-none mt-2">
        <div className="relative mt-0.5 flex-shrink-0">
          <input
            type="checkbox"
            checked={ageConfirmed}
            onChange={(e) => setAgeConfirmed(e.target.checked)}
            className="sr-only"
          />
          <div
            className={`w-5 h-5 rounded border-2 flex items-center justify-center transition-colors ${
              ageConfirmed ? 'bg-[var(--sazon-burgundy)] border-[var(--sazon-burgundy)]' : 'bg-white border-gray-300'
            }`}
          >
            {ageConfirmed && (
              <svg className="w-3 h-3 text-white" viewBox="0 0 12 12" fill="none">
                <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </div>
        </div>
        <span className="text-sm text-gray-600 leading-snug">
          I confirm that I am <strong className="text-gray-900">18 years of age or older</strong> and
          I agree to the{' '}
          <a href="/privacy" target="_blank" className="text-[var(--sazon-burgundy)] underline font-medium">
            Privacy Policy
          </a>
          {' '}and the{' '}
          <a href="/cookies" target="_blank" className="text-[var(--sazon-burgundy)] underline font-medium">
            Cookie Policy
          </a>
          .
        </span>
      </motion.label>

      <motion.label variants={fadeUp} className="flex items-start gap-3 cursor-pointer select-none">
        <div className="relative mt-0.5 flex-shrink-0">
          <input
            type="checkbox"
            checked={termsAccepted}
            onChange={(e) => setTermsAccepted(e.target.checked)}
            className="sr-only"
          />
          <div
            className={`w-5 h-5 rounded border-2 flex items-center justify-center transition-colors ${
              termsAccepted ? 'bg-[var(--sazon-burgundy)] border-[var(--sazon-burgundy)]' : 'bg-white border-gray-300'
            }`}
          >
            {termsAccepted && (
              <svg className="w-3 h-3 text-white" viewBox="0 0 12 12" fill="none">
                <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </div>
        </div>
        <span className="text-sm text-gray-600 leading-snug">
          I have read and agree to the{' '}
          <a href="/terms" target="_blank" className="text-[var(--sazon-burgundy)] underline font-medium">
            Terms &amp; Conditions
          </a>
          , including the <strong className="text-gray-900">no-refund policy</strong>.
        </span>
      </motion.label>

      <motion.div variants={fadeUp}>
        <motion.div whileHover={{ scale: 1.01 }} whileTap={tap.button} transition={spring.snappy}>
          <Button
            type="submit"
            disabled={!ageConfirmed || !termsAccepted}
            className="w-full h-14 bg-[var(--sazon-burgundy)] hover:bg-[var(--sazon-burgundy-deep)] text-white font-bold text-lg rounded-[20px] mt-6 disabled:opacity-50 disabled:cursor-not-allowed shadow-[0_12px_24px_rgb(var(--sazon-burgundy-rgb)/0.24)]"
          >
            {paymentStep ? t('register.continueToPayment') : 'Create my account'}
          </Button>
        </motion.div>
      </motion.div>
    </motion.form>
  );
}

export function Register() { return <WebRegister />; }

function WebRegister() {
  const navigate = useNavigate();
  const { register } = useAuth();
  const { t } = useTranslation();
  const [formData, setFormData] = useState<FormData>({
    email: '',
    password: '',
    confirmPassword: '',
    firstName: '',
    lastName: '',
    referralCode: '',
    couponCode: '',
    instagramHandle: '',
    phoneNumber: '',
    marketingTextsConsent: false,
  });


  const handleChange = (patch: Partial<FormData>) =>
    setFormData((prev) => ({ ...prev, ...patch }));

  const [registering, setRegistering] = useState(false);
  const [duplicateEmail, setDuplicateEmail] = useState(false);
  // Paywall on + no coupon = registration has a payment step (like Nutra
  // Vida's account -> subscribe). A coupon grants free access and skips
  // Stripe; paywall off (local dev) registers straight into onboarding.
  const PAYWALL_ENABLED = usePaywallEnabled() === true;
  const paymentStep = PAYWALL_ENABLED && !formData.couponCode.trim();
  const handleFreeRegister = async () => {
    if (registering) return;
    setRegistering(true);
    try {
      const user = await register({
        email: formData.email,
        password: formData.password,
        firstName: formData.firstName || undefined,
        lastName: formData.lastName || undefined,
        // Blank optional fields are omitted, never sent as empty junk.
        referralCode: normalizeReferralCode(formData.referralCode) || undefined,
        couponCode: formData.couponCode.trim().toUpperCase() || undefined,
        instagramHandle: normalizeInstagramHandle(formData.instagramHandle) || undefined,
        phoneNumber: formData.phoneNumber.trim(),
        marketingTextsConsent: formData.marketingTextsConsent,
      });
      // Coupon (server-redeemed) and coach skip payment; everyone else with
      // the paywall on continues to plan + Stripe Checkout — registration
      // is not complete, and the guard lets nothing else in, until then.
      // Re-read the backend truth at submit, not just render state.
      if ((await getPaywallEnabled()) && !formData.couponCode.trim() && user.role !== 'coach') {
        navigate('/register/payment'); return;
      }
      toast.success(t('register.success'));
      navigate('/onboarding');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'email_already_registered') setDuplicateEmail(true);
      toast.error(err instanceof Error ? err.message : 'Could not create your account. Please try again.');
    } finally {
      setRegistering(false);
    }
  };


  return (
    <motion.div
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={spring.snappy}
      className="min-h-screen bg-[var(--sazon-cream)] text-gray-900 flex flex-col"
      onFocusCapture={(e: React.FocusEvent) => {
        const target = e.target;
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
          setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'center' }), 300);
        }
      }}
    >
      <div className="flex-1 max-w-sm md:max-w-[640px] mx-auto w-full px-6 py-8 flex flex-col justify-center">
        <motion.div variants={staggerContainer} initial="hidden" animate="visible">
          <motion.div variants={fadeUp} className="mb-8 text-center">
            <div className="flex items-center justify-center gap-2 mb-4">
              <motion.img
                src={logo}
                alt="Spark'd Sazon"
                className="w-48 h-auto"
                whileHover={{ y: -2, scale: 1.01 }}
                transition={spring.snappy}
              />
            </div>
            <h1 className="sr-only">Spark'd Sazon</h1>
            {PAYWALL_ENABLED && <p className="text-[11px] font-extrabold uppercase tracking-[0.18em] text-[var(--sazon-muted)] mb-2">Step 1 of 2</p>}
            <p className="text-gray-500">
              {t('register.subtitle')}
            </p>
            {paymentStep && (
              <p className="text-xs text-gray-500 mt-2">Next: choose App only or the full program with Diana — the exact price is shown before checkout. First 7 days free, card required, auto-renews unless canceled. A coupon below skips payment.</p>
            )}
          </motion.div>

          <AccountStep formData={formData} onChange={handleChange} onNext={() => void handleFreeRegister()} paymentStep={paymentStep} />
          {duplicateEmail && (
            <motion.div variants={fadeUp} className="mt-5 rounded-[20px] border border-[var(--sazon-border)] bg-white p-5 text-center">
              <p className="text-sm text-gray-700">That email already has an account — no need to register again.</p>
              <Link to="/login" className="inline-block mt-2 text-sm font-bold text-[var(--sazon-burgundy)] underline">
                Log in to finish setting up payment
              </Link>
            </motion.div>
          )}

          {(
            <motion.div variants={fadeUp} className="mt-6 text-center">
              <p className="text-gray-600">
                {t('register.alreadyHaveAccount').split('?')[0]}?{' '}
                <Link to="/login" className="text-[var(--sazon-burgundy)] font-semibold hover:underline">
                  {t('login.signIn')}
                </Link>
              </p>
            </motion.div>
          )}
        </motion.div>
      </div>
    </motion.div>
  );
}
