import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  ArrowRight,
  CalendarDays,
  Camera,
  Check,
  ChevronDown,
  Dumbbell,
  HeartHandshake,
  Mic,
  ScanBarcode,
  ShoppingBasket,
  Sparkles,
  Users,
  UtensilsCrossed,
} from 'lucide-react';
import { BrandLockup, BrandMark } from '../components/sazon';
import { spring } from '../lib/motion';

/**
 * Public marketing landing page — what a logged-out visitor sees at `/`
 * (and at /welcome). Diana's pitch in one line: her recipes solve WHAT to
 * eat, Sazón solves HOW MUCH, portioning every meal to the client's own
 * macro numbers. Checkout is the two live Stripe payment links; in-app
 * registration links the account by the email paid with.
 */

const APP_CHECKOUT_URL = 'https://buy.stripe.com/4gM14neba0w50UP6Na4Nj1O';
const SOCIETY_CHECKOUT_URL = 'https://buy.stripe.com/6oUeVd1oo4Mlbztdby4Nj1N';

/** Real dishes from Diana's menu, with their real names (seed data). */
const DISHES: Array<{ src: string; name: string }> = [
  { src: '/menu-photos/pgs-22-bbq-chicken-sliders-with-cabbage-slaw.webp', name: 'BBQ Chicken Sliders with Cabbage Slaw' },
  { src: '/menu-photos/pgs-35-shrimp-tacos-with-avocado-crema.webp', name: 'Shrimp Tacos with Avocado Crema' },
  { src: '/menu-photos/pgs-11-biscoff-protein-french-toast.webp', name: 'Biscoff Protein French Toast' },
  { src: '/menu-photos/pgs-20-honey-garlic-salmon-bite-bowl-with-cucumber.webp', name: 'Honey Garlic Salmon Bite Bowl' },
  { src: '/menu-photos/pgs-24-beef-crunchwrap.webp', name: 'Beef Crunchwrap' },
  { src: '/menu-photos/pgs-32-steak-kabobs.webp', name: 'Steak Kabobs' },
];

const fadeUp = {
  hidden: { opacity: 0, y: 16 },
  visible: { opacity: 1, y: 0, transition: spring.gentle },
};

function GoldRule() {
  return <div aria-hidden="true" className="h-px w-16 bg-[var(--sazon-gold)]" />;
}

const APP_FEATURES = [
  "Diana's full recipe menu — breakfasts, lunches, dinners & snacks",
  'Every portion matched to your calories, protein, carbs & fat',
  'Off-menu logger: voice, photo, barcode & search',
  'Planner for 1, 3 or 7 days with a grocery list that builds itself',
  'Plan My Day — one tap and your day is picked & portioned',
];

const SOCIETY_FEATURES = [
  'Everything in the Sazón App',
  "Diana's workout program",
  'The Sparkd community',
  'Coaching with Diana',
];

const FAQS: Array<{ q: string; a: React.ReactNode }> = [
  {
    q: 'What happens after I pay?',
    a: (
      <>
        Stripe emails your receipt right away. Then{' '}
        <Link to="/register" className="font-bold text-[var(--sazon-burgundy)] underline underline-offset-2">
          create your account
        </Link>{' '}
        with the same email you paid with — your plan is attached to that email. Setup takes a couple of
        minutes: your targets and how many meals you eat, and your first day is portioned.
      </>
    ),
  },
  {
    q: 'Is my card charged during the free trial?',
    a: 'No. On the App plan, your first 7 days are free. The card you enter at checkout is charged $21 on day 8, and only if you have not cancelled before then.',
  },
  {
    q: 'Can I cancel anytime?',
    a: 'Yes. Manage or cancel your subscription anytime in Settings through the secure Stripe billing portal — no phone calls, no hoops.',
  },
  {
    q: "I don't know my macros. Can I still use it?",
    a: 'Yes. If your coach assigned your targets, enter those — that is the main path. If not, the built-in calculator works them out for you when you set up your day.',
  },
  {
    q: 'What if I eat something that is not on the menu?',
    a: "That is what the logger is for. Log it by voice — Diana talks you through it — a photo, a barcode scan or a quick search, and Sazón rebalances the rest of your day around it automatically.",
  },
];

export function Landing() {
  return (
    <div className="min-h-screen bg-white text-[var(--sazon-espresso)]">
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <header className="sticky top-0 z-40 border-b border-[var(--sazon-border)] bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-3">
          <BrandLockup className="w-28 h-auto" />
          <nav className="flex items-center gap-2 sm:gap-3" aria-label="Landing">
            <Link
              to="/login"
              className="px-2 py-2 text-[15px] font-bold text-[var(--sazon-espresso)]"
            >
              Log in
            </Link>
            <a
              href="#pricing"
              className="sazon-leopard-cta inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-[15px] font-extrabold"
            >
              See plans <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </a>
          </nav>
        </div>
      </header>

      {/* ── Hero ───────────────────────────────────────────────────────── */}
      <section className="mx-auto max-w-6xl px-5 pt-12 pb-10 sm:pt-16 lg:pt-20">
        <div className="grid items-center gap-10 lg:grid-cols-2 lg:gap-14">
          <motion.div initial="hidden" animate="visible" variants={fadeUp}>
            <p className="sazon-eyebrow text-[var(--sazon-gold-deep)]">Spark'd Sazón</p>
            <h1 className="sazon-display mt-4 text-[42px] leading-[1.05] sm:text-[54px] lg:text-[58px]">
              Diana decides what's for dinner. Sazón decides how much.
            </h1>
            <p className="mt-5 max-w-xl text-[18px] leading-relaxed text-[var(--sazon-muted)]">
              Her cookbooks solve <em className="font-semibold text-[var(--sazon-espresso)] not-italic">what to eat</em>.
              Sazón solves <em className="font-semibold text-[var(--sazon-espresso)] not-italic">how much</em> — every one
              of Diana's meals portioned to your own calories, protein, carbs and fat, with the rest of
              your day rebalanced around real life.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
              <a
                href="#pricing"
                className="sazon-leopard-cta inline-flex items-center justify-center gap-2 rounded-full px-8 py-4 text-[17px] font-extrabold"
              >
                See plans &amp; pricing <ArrowRight className="h-5 w-5" aria-hidden="true" />
              </a>
              <Link
                to="/login"
                className="inline-flex items-center justify-center rounded-full border border-[var(--sazon-border)] bg-white px-8 py-4 text-[17px] font-extrabold text-[var(--sazon-espresso)]"
              >
                Already a member? Log in
              </Link>
            </div>
            <p className="mt-5 text-[13.5px] font-semibold text-[var(--sazon-muted)]">
              7-day free trial on the App plan · Cancel anytime · Secure checkout by Stripe
            </p>
          </motion.div>

          <motion.figure
            initial="hidden"
            animate="visible"
            variants={fadeUp}
            className="relative mx-auto w-full max-w-[440px]"
          >
            <div className="overflow-hidden rounded-[28px] border border-[var(--sazon-border)] shadow-[0_24px_48px_rgba(26,26,26,0.12)]">
              <img
                src="/diana-coach.webp"
                alt="Diana, holding a plate of her cooking"
                className="aspect-[4/5] w-full object-cover object-[50%_15%]"
                loading="eager"
                decoding="async"
              />
            </div>
            <figcaption className="absolute bottom-4 left-4 rounded-full bg-white/95 py-2 pr-5 pl-3 shadow-[0_10px_24px_rgba(26,26,26,0.14)] backdrop-blur">
              <span className="flex items-center gap-2.5">
                <span className="sazon-display grid h-8 w-8 place-items-center rounded-full bg-[#F3E6E9] text-[16px] text-[var(--sazon-burgundy)]">
                  D
                </span>
                <span className="leading-tight">
                  <span className="block text-[14px] font-extrabold">Diana</span>
                  <span className="block text-[12px] font-semibold text-[var(--sazon-muted)]">Your coach, her recipes</span>
                </span>
              </span>
            </figcaption>
          </motion.figure>
        </div>
      </section>

      {/* ── Real dishes ────────────────────────────────────────────────── */}
      <section aria-label="From Diana's menu" className="border-y border-[var(--sazon-border-soft)] bg-[var(--sazon-taupe-soft)]">
        <div className="mx-auto max-w-6xl px-5 py-10">
          <div className="flex items-end justify-between gap-4">
            <div>
              <p className="sazon-eyebrow text-[var(--sazon-gold-deep)]">From Diana's menu</p>
              <h2 className="sazon-display mt-2 text-[28px] leading-tight sm:text-[32px]">
                Real food, from her cookbooks
              </h2>
            </div>
            <p className="hidden max-w-[260px] text-right text-[13.5px] leading-snug text-[var(--sazon-muted)] sm:block">
              56 of Diana's recipes — each one portioned to your numbers, not a fixed serving.
            </p>
          </div>
          <ul className="mt-7 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {DISHES.map((dish) => (
              <li key={dish.src} className="overflow-hidden rounded-[20px] border border-[var(--sazon-border-soft)] bg-white">
                <img src={dish.src} alt={dish.name} loading="eager" decoding="async" className="aspect-square w-full object-cover" />
                <p className="px-3 py-2.5 text-[12.5px] leading-snug font-bold">{dish.name}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ── How it works ───────────────────────────────────────────────── */}
      <section className="mx-auto max-w-6xl px-5 py-14 sm:py-18" aria-label="How it works">
        <div className="max-w-2xl">
          <GoldRule />
          <h2 className="sazon-display mt-4 text-[32px] leading-tight sm:text-[38px]">How Sazón works</h2>
          <p className="mt-3 text-[17px] leading-relaxed text-[var(--sazon-muted)]">
            No weighing every bite against a generic plan. Diana wrote the meals; the app fits them to you.
          </p>
        </div>
        <ol className="mt-10 grid gap-4 md:grid-cols-3">
          {[
            {
              n: '1',
              icon: UtensilsCrossed,
              title: 'Pick your meals',
              body: "Choose from Diana's menu — breakfasts, lunches, dinners and snacks. Pick a day at a time, or let Plan My Day pick for you.",
            },
            {
              n: '2',
              icon: Sparkles,
              title: 'Sazón does the math',
              body: 'Every recipe is portioned to your calories, protein, carbs and fat — real ingredient amounts, not a one-size serving. Change a meal and the rest of your day rebalances.',
            },
            {
              n: '3',
              icon: Mic,
              title: 'Ate off-menu? Log it',
              body: "Tell Diana what you ate — she talks back in her own voice — or snap a photo, scan a barcode or search. Your remaining meals adjust around it automatically.",
            },
          ].map((step) => (
            <li key={step.n} className="rounded-[24px] border border-[var(--sazon-border)] bg-white p-6 shadow-[0_10px_24px_rgba(26,26,26,0.05)]">
              <div className="flex items-center justify-between">
                <span className="grid h-11 w-11 place-items-center rounded-full bg-[var(--sazon-taupe-soft)] text-[var(--sazon-burgundy)]">
                  <step.icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <span className="sazon-display text-[30px] text-[var(--sazon-gold)]" aria-hidden="true">{step.n}</span>
              </div>
              <h3 className="mt-4 text-[19px] font-extrabold">{step.title}</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-[var(--sazon-muted)]">{step.body}</p>
            </li>
          ))}
        </ol>
        <ul className="mt-8 flex flex-wrap gap-2.5" aria-label="Also inside the app">
          {[
            { icon: Camera, label: 'Photo logging' },
            { icon: ScanBarcode, label: 'Barcode scanning' },
            { icon: CalendarDays, label: '1, 3 & 7-day Planner' },
            { icon: ShoppingBasket, label: 'Grocery list that builds itself' },
          ].map((f) => (
            <li key={f.label} className="inline-flex items-center gap-2 rounded-full border border-[var(--sazon-border)] bg-white px-4 py-2 text-[13.5px] font-bold">
              <f.icon className="h-4 w-4 text-[var(--sazon-burgundy)]" aria-hidden="true" /> {f.label}
            </li>
          ))}
        </ul>
      </section>

      {/* ── Pricing ────────────────────────────────────────────────────── */}
      <section id="pricing" className="scroll-mt-20 border-t border-[var(--sazon-border-soft)] bg-[var(--sazon-surface)]" aria-label="Pricing">
        <div className="mx-auto max-w-6xl px-5 py-14 sm:py-18">
          <div className="mx-auto max-w-2xl text-center">
            <p className="sazon-eyebrow text-[var(--sazon-gold-deep)]">Pricing</p>
            <h2 className="sazon-display mt-3 text-[34px] leading-tight sm:text-[42px]">Pick your plan</h2>
            <p className="mt-3 text-[17px] leading-relaxed text-[var(--sazon-muted)]">
              Start with the app on its own, or go all in with Diana's full program. Either way, your
              first day is portioned in minutes.
            </p>
          </div>

          <div className="mx-auto mt-10 grid max-w-4xl items-stretch gap-5 md:grid-cols-2">
            {/* App only */}
            <article className="flex flex-col rounded-[28px] border border-[var(--sazon-border)] bg-white p-7 shadow-[0_10px_24px_rgba(26,26,26,0.05)]">
              <h3 className="sazon-display text-[24px]">Sparkd Sazón App</h3>
              <p className="mt-1 text-[14px] font-bold tracking-wide text-[var(--sazon-muted)] uppercase">App only</p>
              <p className="mt-5">
                <span className="text-[44px] leading-none font-black tracking-tight">$21</span>
                <span className="ml-1.5 text-[16px] font-semibold text-[var(--sazon-muted)]">/month</span>
              </p>
              <p className="mt-2 inline-flex w-fit items-center gap-1.5 rounded-full bg-[#F5EDDB] px-3 py-1 text-[12.5px] font-extrabold text-[var(--sazon-gold-deep)]">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> 7-day free trial
              </p>
              <ul className="mt-6 flex-1 space-y-3">
                {APP_FEATURES.map((feature) => (
                  <li key={feature} className="flex gap-2.5 text-[15px] leading-snug">
                    <Check className="mt-0.5 h-5 w-5 shrink-0 text-[var(--sazon-burgundy)]" aria-hidden="true" />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
              <a
                href={APP_CHECKOUT_URL}
                className="mt-8 inline-flex items-center justify-center gap-2 rounded-full bg-[var(--sazon-burgundy)] px-8 py-4 text-[17px] font-extrabold text-[var(--sazon-cream-text)] transition hover:bg-[var(--sazon-burgundy-deep)]"
              >
                Start your free trial <ArrowRight className="h-5 w-5" aria-hidden="true" />
              </a>
              <p className="mt-3 text-center text-[12.5px] leading-snug text-[var(--sazon-muted)]">
                Free for 7 days, then $21/month. Card required — charged on day 8 unless you cancel.
              </p>
            </article>

            {/* Society — featured */}
            <article className="relative flex flex-col rounded-[28px] border-2 border-[var(--sazon-gold)] bg-white p-7 shadow-[0_20px_44px_rgba(26,26,26,0.12)]">
              <span className="sazon-leopard-cta absolute -top-3.5 left-7 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-extrabold tracking-wide uppercase">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> The full program
              </span>
              <h3 className="sazon-display mt-2 text-[24px]">Sparkd Society</h3>
              <p className="mt-1 text-[14px] font-bold tracking-wide text-[var(--sazon-muted)] uppercase">
                App + workouts, community, coaching
              </p>
              <p className="mt-5">
                <span className="text-[44px] leading-none font-black tracking-tight">$99</span>
                <span className="ml-1.5 text-[16px] font-semibold text-[var(--sazon-muted)]">/month</span>
              </p>
              <ul className="mt-6 flex-1 space-y-3">
                {SOCIETY_FEATURES.map((feature, i) => (
                  <li key={feature} className="flex gap-2.5 text-[15px] leading-snug">
                    {i === 0
                      ? <Check className="mt-0.5 h-5 w-5 shrink-0 text-[var(--sazon-burgundy)]" aria-hidden="true" />
                      : i === 1
                        ? <Dumbbell className="mt-0.5 h-5 w-5 shrink-0 text-[var(--sazon-burgundy)]" aria-hidden="true" />
                        : i === 2
                          ? <Users className="mt-0.5 h-5 w-5 shrink-0 text-[var(--sazon-burgundy)]" aria-hidden="true" />
                          : <HeartHandshake className="mt-0.5 h-5 w-5 shrink-0 text-[var(--sazon-burgundy)]" aria-hidden="true" />}
                    <span className={i === 0 ? '' : 'font-semibold'}>{feature}</span>
                  </li>
                ))}
              </ul>
              <a
                href={SOCIETY_CHECKOUT_URL}
                className="sazon-leopard-cta mt-8 inline-flex items-center justify-center gap-2 rounded-full px-8 py-4 text-[17px] font-extrabold"
              >
                Join Sparkd Society <ArrowRight className="h-5 w-5" aria-hidden="true" />
              </a>
              <p className="mt-3 text-center text-[12.5px] leading-snug text-[var(--sazon-muted)]">
                $99/month, billed through Stripe. Cancel anytime.
              </p>
            </article>
          </div>

          <p className="mt-8 text-center text-[15px] font-semibold text-[var(--sazon-muted)]">
            Already a member?{' '}
            <Link to="/login" className="font-extrabold text-[var(--sazon-burgundy)] underline underline-offset-2">
              Log in
            </Link>
          </p>
        </div>
      </section>

      {/* ── FAQ ────────────────────────────────────────────────────────── */}
      <section className="mx-auto max-w-3xl px-5 py-14 sm:py-18" aria-label="Questions">
        <GoldRule />
        <h2 className="sazon-display mt-4 text-[30px] leading-tight sm:text-[36px]">Questions, answered</h2>
        <div className="mt-8 divide-y divide-[var(--sazon-border-soft)] border-y border-[var(--sazon-border-soft)]">
          {FAQS.map((faq) => (
            <details key={faq.q} className="group py-1">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-[17px] font-extrabold [&::-webkit-details-marker]:hidden">
                {faq.q}
                <ChevronDown className="h-5 w-5 shrink-0 text-[var(--sazon-gold-deep)] transition-transform group-open:rotate-180" aria-hidden="true" />
              </summary>
              <p className="pr-8 pb-5 text-[15.5px] leading-relaxed text-[var(--sazon-muted)]">{faq.a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* ── Final CTA ──────────────────────────────────────────────────── */}
      <section className="bg-[var(--sazon-burgundy-deep)]" aria-label="Get started">
        <div className="mx-auto max-w-6xl px-5 py-14 text-center sm:py-16">
          <BrandMark className="mx-auto h-10 w-auto brightness-0 invert" />
          <h2 className="sazon-display mx-auto mt-5 max-w-2xl text-[32px] leading-tight text-[var(--sazon-cream-text)] sm:text-[40px]">
            Your first day, portioned, is minutes away.
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-[16.5px] leading-relaxed text-[#E8D9C8]">
            Pick a plan, set your numbers, and eat Diana's food in the amounts your body actually needs.
          </p>
          <a
            href="#pricing"
            className="sazon-leopard-cta mt-8 inline-flex items-center justify-center gap-2 rounded-full px-9 py-4 text-[17px] font-extrabold"
          >
            See plans &amp; pricing <ArrowRight className="h-5 w-5" aria-hidden="true" />
          </a>
        </div>
      </section>

      {/* ── Footer ─────────────────────────────────────────────────────── */}
      <footer className="border-t border-[var(--sazon-border-soft)] bg-white">
        <div className="mx-auto flex max-w-6xl flex-col items-center gap-5 px-5 py-10 sm:flex-row sm:justify-between">
          <BrandLockup className="w-28 h-auto" />
          <nav className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-[14px] font-bold text-[var(--sazon-muted)]" aria-label="Footer">
            <Link to="/login" className="hover:text-[var(--sazon-espresso)]">Log in</Link>
            <Link to="/register" className="hover:text-[var(--sazon-espresso)]">Create account</Link>
            <Link to="/privacy" className="hover:text-[var(--sazon-espresso)]">Privacy</Link>
            <Link to="/terms" className="hover:text-[var(--sazon-espresso)]">Terms</Link>
            <Link to="/eula" className="hover:text-[var(--sazon-espresso)]">EULA</Link>
            <Link to="/cookies" className="hover:text-[var(--sazon-espresso)]">Cookies</Link>
          </nav>
        </div>
        <p className="border-t border-[var(--sazon-border-soft)] px-5 py-4 text-center text-[12.5px] text-[var(--sazon-faint)]">
          © Spark'd Sazón · Diana's recipes, portioned to your numbers.
        </p>
      </footer>
    </div>
  );
}
