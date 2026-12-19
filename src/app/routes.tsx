import { createBrowserRouter, Navigate } from 'react-router-dom';
import { Layout } from './Layout';
import { Today } from './screens/Today';
import { MyDay } from './screens/MyDay';
import { Menu, RecipeDetail } from './screens/Menu';
import { CoachOnly, CoachRecipeEditor, CoachRecipes } from './screens/Coach';
import { LogFood } from './screens/LogFood';
import { Planner } from './screens/Planner';
import { Profile } from './screens/Profile';
import { Settings } from './screens/Settings';
import { Login } from './screens/Login';
import { Register } from './screens/Register';
import { ForgotPassword } from './screens/ForgotPassword';
import { ResetPassword } from './screens/ResetPassword';
import { Onboarding } from './screens/Onboarding';
import { PrivacyPolicy } from './screens/PrivacyPolicy';
import { EULA } from './screens/EULA';
import { CookiePolicy } from './screens/CookiePolicy';
import { TermsAndConditions } from './screens/TermsAndConditions';
import { BillingSuccess, Resubscribe } from './screens/Resubscribe';
import { Landing } from './screens/Landing';
import { ProtectedRoute } from './components/ProtectedRoute';
import { SubscriptionGuard } from './components/SubscriptionGuard';
import { useAuth } from './context/AuthContext';

function Guarded({ children }: { children: React.ReactNode }) {
  return (
    <ProtectedRoute>
      <SubscriptionGuard>{children}</SubscriptionGuard>
    </ProtectedRoute>
  );
}

/**
 * The root is the front door twice over: a logged-out visitor gets the
 * public marketing landing page; a signed-in member gets the app exactly
 * as before (same guards, same layout). While auth is still resolving,
 * the guarded branch renders its own loading state, so nobody sees the
 * landing page flash before their session restores.
 */
function RootGate() {
  const { isAuthenticated, isLoading } = useAuth();
  if (!isLoading && !isAuthenticated) return <Landing />;
  return (
    <Guarded>
      <Layout />
    </Guarded>
  );
}

/** The coach panel is wide and web-friendly, so it sits outside the phone column. */
function CoachPage({ children }: { children: React.ReactNode }) {
  return (
    <Guarded>
      <CoachOnly>{children}</CoachOnly>
    </Guarded>
  );
}

export const router = createBrowserRouter([
  { path: '/welcome', Component: Landing },
  { path: '/login', Component: Login },
  { path: '/register', Component: Register },
  { path: '/forgot-password', Component: ForgotPassword },
  { path: '/reset-password', Component: ResetPassword },
  { path: '/privacy', Component: PrivacyPolicy },
  { path: '/eula', Component: EULA },
  { path: '/cookies', Component: CookiePolicy },
  { path: '/terms', Component: TermsAndConditions },
  {
    // Targets + meal counts. Also the edit screen (?edit=1), so it must be
    // reachable before setup is configured.
    path: '/onboarding',
    element: (
      <Guarded>
        <Onboarding />
      </Guarded>
    ),
  },
  {
    // Registration step 2 (plan + Stripe Checkout). Authenticated, never
    // subscription-guarded — payment is what this screen collects.
    path: '/register/payment',
    element: (
      <ProtectedRoute>
        <Resubscribe registration />
      </ProtectedRoute>
    ),
  },
  {
    path: '/resubscribe',
    element: (
      <ProtectedRoute>
        <Resubscribe />
      </ProtectedRoute>
    ),
  },
  { path: '/billing/success', element: <ProtectedRoute><BillingSuccess /></ProtectedRoute> },
  { path: '/coach', element: <CoachPage><CoachRecipes /></CoachPage> },
  { path: '/coach/recipes/new', element: <CoachPage><CoachRecipeEditor /></CoachPage> },
  { path: '/coach/recipes/:id', element: <CoachPage><CoachRecipeEditor /></CoachPage> },
  {
    path: '/',
    element: <RootGate />,
    children: [
      { index: true, Component: Today },
      { path: 'today', Component: Today },
      { path: 'menu', Component: Menu },
      { path: 'menu/:recipeId', Component: RecipeDetail },
      { path: 'log', Component: LogFood },
      { path: 'my-day', Component: MyDay },
      { path: 'planner', Component: Planner },
      { path: 'profile', Component: Profile },
      { path: 'settings', Component: Settings },
      { path: '*', element: <Navigate to="/today" replace /> },
    ],
  },
]);
