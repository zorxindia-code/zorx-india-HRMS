import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { LogIn, ShieldCheck, Eye, EyeOff } from 'lucide-react';
import { Button } from '../../components/Button.jsx';
import { Input } from '../../components/Input.jsx';
import { ZorxLogo } from '../../components/ZorxLogo.jsx';
import { SeasonHeaderDecor, SeasonalLogoHat } from '../../features/seasonal/ChristmasDecorations.jsx';
import { SeasonalGreeting } from '../../features/seasonal/SeasonalGreeting.jsx';
import { useAuth } from '../../hooks/useAuth.js';
import { useMediaQuery, MOBILE_QUERY } from '../../context/MobileShellContext.jsx';
import { getErrorMessage } from '../../services/apiClient.js';
import { BACK_OFFICE_ROLES, APP_VERSION } from '../../utils/constants.js';

export function Login() {
  const { login, user, loading } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [form, setForm] = useState({ email: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Signing in is taking long: usually the server waking up after a quiet period.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!submitting) {
      setSlow(false);
      return undefined;
    }
    const t = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(t);
  }, [submitting]);
  // Phones get the dark green app theme (the `.zm-mobile` layer); 768px+ is unchanged.
  const mobile = useMediaQuery(MOBILE_QUERY);

  const expired = searchParams.get('expired') === '1';

  // Validation requirement: password length >= 8
  const isPasswordValid = form.password.length >= 8;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!isPasswordValid) return; // Form submission safety check

    setError('');
    setSubmitting(true);
    try {
      const user = await login(form.email.trim(), form.password);
      const isBackOffice = BACK_OFFICE_ROLES.includes(user.role);
      navigate(isBackOffice ? '/admin' : '/', { replace: true });
    } catch (err) {
      setError(getErrorMessage(err, 'Invalid email or password.'));
    } finally {
      setSubmitting(false);
    }
  };

  // Already signed in (e.g. another tab just logged in): go to this role's home.
  if (!loading && user) {
    return <Navigate to={BACK_OFFICE_ROLES.includes(user.role) ? '/admin' : '/'} replace />;
  }

  return (
    <div className={mobile ? 'zm-mobile zm-viewport-min-h flex font-sans pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]' : 'min-h-screen flex bg-zx-sea font-sans'}>
      {/* Left Branding Panel (Dark Deep Green Background) */}
      <div className="hidden lg:flex lg:w-1/2 bg-gradient-to-br from-black via-black to-brand-950 text-white flex-col justify-between p-12 lg:p-16 relative overflow-hidden shadow-2xl">
        <div className="absolute -right-24 -top-24 w-96 h-96 rounded-full bg-white/5 blur-xl pointer-events-none" />
        <div className="absolute -left-16 -bottom-24 w-80 h-80 rounded-full bg-white/5 blur-xl pointer-events-none" />
        <div className="absolute inset-0 isolate pointer-events-none"><SeasonHeaderDecor tone="dark" /></div>

        {/* White logo on the black brand panel */}
        <div className="relative">
          <div className="relative w-fit">
            <ZorxLogo variant="white" size="login" />
            <SeasonalLogoHat />
          </div>
          <div className="mt-2 text-brand-200 text-sm font-semibold tracking-wider uppercase border-t border-white/10 pt-3 block w-fit">
            Office Management System
          </div>
        </div>

        <div className="relative max-w-lg space-y-4">
          <SeasonalGreeting tone="dark" compact className="max-w-sm" />
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/10 text-brand-200 text-xs font-bold uppercase tracking-wider backdrop-blur-xs">
            <ShieldCheck size={16} /> Enterprise Grade Access
          </div>
          <h2 className="text-3xl xl:text-4xl font-extrabold leading-tight text-white tracking-tight">
            Attendance, leave & tasks — streamlined in one powerful workspace.
          </h2>
          <p className="text-brand-100 text-base xl:text-lg leading-relaxed pt-2">
            Location-verified check-in & check-out, real-time analytics, and automated HR management crafted for ZORX INDIA.
          </p>
        </div>

        <div className="relative pt-6 border-t border-white/10 flex items-center justify-between text-sm text-brand-300">
          <span>© {new Date().getFullYear()} ZORX INDIA. All rights reserved.</span>
          <span className="font-medium text-brand-200">{APP_VERSION}</span>
        </div>
      </div>

      {/* Right Login Form (Light Background) */}
      <div className={`flex-1 flex items-center justify-center ${mobile ? 'px-4 py-8' : 'p-6 sm:p-12'}`}>
        <div
          className={
            mobile
              ? 'w-full max-w-md bg-zm-card px-5 py-8 rounded-3xl border border-zm-border shadow-xl shadow-black/30'
              : 'w-full max-w-md bg-white p-8 sm:p-10 rounded-3xl border border-slate-200/90 shadow-card-lg'
          }
        >
          <div className="flex flex-col items-center mb-8 text-center">
            {/* Official Green Logo on Light Background */}
            <ZorxLogo variant={mobile ? 'white' : 'black'} size="login" className="mb-4" />
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-2">Welcome Back</h1>
            <p className="text-base text-slate-600 mt-1.5">Sign in to access your ZORX INDIA workspace.</p>
            {/* Desktop shows it on the brand panel instead. */}
            <SeasonalGreeting tone="dark" compact className="mt-4 w-full text-left lg:hidden" />
          </div>

          {expired && (
            <div className="mb-6 text-base font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-4">
              Your session has expired. Please log in again.
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            <Input
              label="Email Address"
              type="email"
              autoComplete="email"
              placeholder="you@company.com"
              value={form.email}
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
              required
            />
            <Input
              label="Password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="••••••••"
              value={form.password}
              onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
              hint={form.password.length > 0 && form.password.length < 8 ? 'Password must be at least 8 characters.' : undefined}
              error={error}
              required
              rightElement={
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="text-slate-400 hover:text-slate-600 focus:outline-none focus:text-brand-600 p-1 rounded-md transition-colors"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
                </button>
              }
            />
            <div className="flex justify-end -mt-2">
              <Link to="/forgot-password" className="text-sm font-semibold text-brand-700 hover:text-brand-800 hover:underline">
                Forgot password?
              </Link>
            </div>
            <Button
              type="submit"
              disabled={!isPasswordValid || submitting}
              className="w-full text-base sm:text-lg py-3.5 min-h-[50px] font-bold shadow-md"
              size="lg"
              icon={LogIn}
              loading={submitting}
            >
              Sign In
            </Button>
            {slow && (
              <p role="status" aria-live="polite" className="text-center text-sm text-slate-500">
                Connecting to the server… After a quiet period this can take up to a minute.
              </p>
            )}
          </form>

          <p className="text-center text-sm text-slate-500 mt-6">
            Don&apos;t have an account?{' '}
            <Link to="/signup" className="font-semibold text-brand-700 hover:text-brand-800 hover:underline">
              Sign Up
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
