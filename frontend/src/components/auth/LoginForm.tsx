'use client';

import { BrandMark } from '@/components/BrandMark';
import React, { useState } from 'react';
import { RecoverWork } from './RecoverWork';
import { setFirstPassword, useAuth, type LoginRecovery } from '@/context/AuthContext';
import { useI18n } from '@/context/I18nContext';
import { useTheme } from 'next-themes';
import { Lock, Mail, AlertCircle, CheckSquare, Square, LogIn, Languages, Sun, Moon } from 'lucide-react';

interface LoginFormProps {
  onSuccess: (role: 'student' | 'educator' | 'admin') => void;
}

export const LoginForm: React.FC<LoginFormProps> = React.memo(({ onSuccess }) => {
  const { login } = useAuth();
  const { t, toggleLanguage } = useI18n();
  const { theme, setTheme } = useTheme();

  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [recovery, setRecovery] = useState<LoginRecovery>();
  React.useEffect(() => {
    if (!recovery) return;
    window.addEventListener('pagehide', recovery.cancel);
    return () => {
      window.removeEventListener('pagehide', recovery.cancel);
      recovery.cancel();
    };
  }, [recovery]);
  const [firstLogin, setFirstLogin] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [rememberMe, setRememberMe] = useState<boolean>(false);
  React.useEffect(() => {
    const remembered = localStorage.getItem('asala_email');
    if (remembered) {
      setEmail(remembered);
      setRememberMe(true);
    }
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const [hasAcceptedConsent, setHasAcceptedConsent] = useState<boolean>(true);

  const resetForm = () => {
    setFirstLogin(false);
    setPassword('');
    setNewPassword('');
    setConfirmation('');
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasAcceptedConsent || isSubmitting) return;

    setError(null);
    setIsSubmitting(true);

    try {
      if (firstLogin) {
        if (confirmation !== newPassword) return setError(t.auth.passwordMismatch);
        const saved = await setFirstPassword(email, password, newPassword);
        if (saved === 'offline') return setError(t.auth.passwordOffline);
        if (saved === 'invalid') return setError(t.auth.passwordRules);
        resetForm();
        if (saved === 'suspended') return setError(t.auth.suspended);
        if (saved !== 'ok') return setError(t.auth.passwordUnconfirmed);
      }

      const result = await login(email, firstLogin ? newPassword : password, rememberMe);
      if (result.success) {
        onSuccess(result.role);
      } else if (result.error === 'PASSWORD_CHANGE_REQUIRED') {
        setFirstLogin(true);
      } else if (result.recovery) {
        resetForm();
        setRecovery(result.recovery);
      } else if (result.error === 'ACCOUNT_SUSPENDED') {
        setError(t.auth.suspended);
      } else if (firstLogin) {
        setError(t.auth.passwordSaved);
      } else if (result.error === 'OFFLINE_LOCKED') {
        setError(t.syncStatus.locked);
      } else {
        setError(t.auth.invalidCredentials);
      }
    } catch {
      setError(t.auth.invalidCredentials);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center px-4 pt-20 pb-6 sm:px-6 antialiased relative">
      {/* Top Header Actions: Language Switcher & Theme Toggle */}
      <div className="absolute top-4 end-4 sm:end-6 flex items-center gap-2">
        <button
          onClick={toggleLanguage}
          className="inline-flex h-11 items-center justify-center gap-1.5 px-3 rounded-lg border border-border bg-card text-xs font-medium text-foreground hover:bg-muted transition-colors cursor-pointer shadow-xs"
          title={t.actions.switchLanguage}
        >
          <Languages className="size-4 text-primary" />
          <span>{t.actions.switchLanguage}</span>
        </button>

        <button
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          className="inline-flex size-11 items-center justify-center rounded-lg border border-border bg-card text-foreground hover:bg-muted transition-colors cursor-pointer shadow-xs"
          title={t.actions.toggleTheme}
        >
          {theme === 'dark' ? (
            <Sun className="w-4 h-4 text-amber-400" />
          ) : (
            <Moon className="w-4 h-4 text-slate-700" />
          )}
        </button>
      </div>

      <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-xl p-5 sm:p-8 flex flex-col gap-6 animate-in fade-in-0 zoom-in-95 duration-200">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center gap-2">
          <BrandMark className="h-16" />
          <h1 className="text-2xl font-bold font-heading text-foreground mt-2">
            {recovery ? t.auth.recoverWork : firstLogin ? t.auth.firstTitle : t.auth.loginTitle}
          </h1>
          {!recovery && <p className="text-xs text-muted-foreground">{firstLogin ? t.auth.firstHint : t.auth.loginSubtitle}</p>}
        </div>

        {/* Inline Non-Blocking Credential Error Alert */}
        {error && (
          <div role="alert" className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-medium flex items-center gap-2.5 animate-in slide-in-from-top-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Form Inputs */}
        {recovery ? <RecoverWork recovery={recovery} onSuccess={onSuccess} onClose={failed => {
          setRecovery(undefined);
          if (failed) setError(t.auth.recoveryError);
        }} /> : <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="login-email" className="text-xs font-semibold text-foreground">
              {t.auth.emailLabel}
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
              <input
                id="login-email"
                type="email"
                autoComplete="username"
                required
                dir="ltr"
                readOnly={firstLogin || isSubmitting}
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full h-10 pl-9 rtl:pl-3 rtl:pr-9 pr-3 text-left rounded-xl border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all font-sans"
              />
            </div>
          </div>

          {firstLogin ? (
            <>
              <p id="password-rules" className="text-xs text-muted-foreground">{t.auth.passwordRules}</p>
              {(['new-password', 'confirm-password'] as const).map(id => (
                <div key={id} className="flex flex-col gap-1.5">
                  <label htmlFor={id} className="text-xs font-semibold text-foreground">
                    {id === 'new-password' ? t.auth.newPassword : t.auth.confirmPassword}
                  </label>
                  <input
                    id={id}
                    type="password"
                    autoComplete="new-password"
                    aria-describedby="password-rules"
                    required
                    readOnly={isSubmitting}
                    dir="ltr"
                    value={id === 'new-password' ? newPassword : confirmation}
                    onChange={e => (id === 'new-password' ? setNewPassword : setConfirmation)(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 font-mono"
                  />
                </div>
              ))}
            </>
          ) : (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="login-password" className="text-xs font-semibold text-foreground">
                {t.auth.passwordLabel}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                <input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  dir="ltr"
                  readOnly={isSubmitting}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full h-10 pl-9 rtl:pl-3 rtl:pr-9 pr-3 text-left rounded-xl border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all font-mono"
                />
              </div>
            </div>
          )}

          {/* Consent Checkbox */}
          <div className="flex flex-col gap-2 pt-1 border-t border-border/60">
            <button
              type="button"
              role="checkbox"
              aria-checked={hasAcceptedConsent}
              onClick={() => setHasAcceptedConsent(!hasAcceptedConsent)}
              className="flex items-start gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer text-start"
            >
              {hasAcceptedConsent ? (
                <CheckSquare className="w-4 h-4 text-primary shrink-0 mt-0.5" />
              ) : (
                <Square className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" />
              )}
              <span>{t.auth.policy}</span>
            </button>
          </div>

          {/* Remember Me Checkbox */}
          <button
            type="button"
            role="checkbox"
            aria-checked={rememberMe}
            onClick={() => setRememberMe(!rememberMe)}
            className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer text-start self-start"
          >
            {rememberMe ? (
              <CheckSquare className="w-4 h-4 text-primary shrink-0" />
            ) : (
              <Square className="w-4 h-4 text-muted-foreground shrink-0" />
            )}
            <span>{t.auth.rememberMe}</span>
          </button>

          {/* Submit Action */}
          <button
            type="submit"
            disabled={isSubmitting || !hasAcceptedConsent}
            className="w-full min-h-11 mt-2 rounded-xl bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90 transition-opacity disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer shadow-sm"
          >
            <LogIn className="w-4 h-4 rtl:rotate-180" />
            <span>{isSubmitting ? t.auth.signingIn : firstLogin ? t.auth.savePassword : t.auth.signInButton}</span>
          </button>
          {firstLogin && (
            <button type="button" onClick={resetForm} disabled={isSubmitting}
              className="min-h-11 text-xs font-semibold text-primary hover:underline disabled:opacity-50">
              {t.auth.backToLogin}
            </button>
          )}
        </form>}
      </div>
    </div>
  );
});

LoginForm.displayName = 'LoginForm';
