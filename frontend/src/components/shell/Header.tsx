'use client';

import React from 'react';
import { useI18n } from '@/context/I18nContext';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from 'next-themes';
import { RecoverWork } from '@/components/auth/RecoverWork';
import { useSync } from '@/context/SyncContext';
import { SyncIndicator } from './SyncIndicator';
import { ReAuthModal } from '@/components/auth/ReAuthModal';
import { StatusPill } from '@/components/ui/StatusPill';
import { startViewTransition } from '@/lib/view-transition';
import { Sun, Moon, Languages, LogOut, User, Menu } from 'lucide-react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';

import { getInitials, isEducatorUser } from '@/lib/utils';

interface HeaderProps {
  onMenuToggle?: () => void;
  menuOpen?: boolean;
}

export const Header: React.FC<HeaderProps> = ({ onMenuToggle, menuOpen }) => {
  const { t, toggleLanguage } = useI18n();
  const { user, isOfflineSession, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const { hasLockedWork, stale } = useSync();
  const [recovering, setRecovering] = React.useState(false);
  const isEducator = isEducatorUser(user);

  const handleToggleTheme = () => {
    startViewTransition(() => {
      setTheme(theme === 'dark' ? 'light' : 'dark');
    });
  };

  const handleToggleLanguage = () => {
    startViewTransition(() => {
      toggleLanguage();
    });
  };

  return (
    <>
      <header className="min-h-16 py-1 border-b border-border bg-card/80 backdrop-blur-md px-4 sm:px-6 flex items-center justify-end sticky top-0 z-30 transition-colors gap-2">
        {onMenuToggle && (
          <button
            onClick={onMenuToggle}
            className="me-auto inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted md:hidden cursor-pointer"
            aria-label={menuOpen ? t.ui.closeMenu : t.ui.openMenu}
            aria-expanded={menuOpen ?? false}
          >
            <Menu className="size-4" />
          </button>
        )}

        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          {isOfflineSession && (
            <div className="hidden sm:block min-w-0">
              <StatusPill label={t.auth.signedInOffline} variant="warning" />
            </div>
          )}

          <SyncIndicator />

          <button
            onClick={handleToggleLanguage}
            className="inline-flex size-11 shrink-0 items-center justify-center gap-1.5 sm:w-auto sm:px-3 rounded-lg border border-border bg-background text-xs font-medium text-foreground hover:bg-muted transition-colors cursor-pointer focus:ring-2 focus:ring-primary/20"
            aria-label={t.actions.switchLanguage}
            title={t.actions.switchLanguage}
          >
            <Languages className="size-4 text-primary" />
            <span className="hidden sm:inline">{t.actions.switchLanguage}</span>
          </button>

          <button
            onClick={handleToggleTheme}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted transition-colors cursor-pointer focus:ring-2 focus:ring-primary/20"
            aria-label={t.actions.toggleTheme}
            title={t.actions.toggleTheme}
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4 text-slate-700" />
            )}
          </button>

          {/* User Profile Menu */}
          {user && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  aria-label="Open user profile menu"
                  className="inline-flex size-11 shrink-0 items-center justify-center gap-2 sm:w-auto sm:px-2 rounded-lg border border-border bg-background hover:bg-muted transition-colors cursor-pointer focus:ring-2 focus:ring-primary/20"
                >
                  <div className="w-7 h-7 rounded-full bg-primary/20 text-primary flex items-center justify-center text-xs font-bold">
                    {getInitials(user.fullName)}
                  </div>
                  <span className={`max-w-32 truncate text-xs font-semibold text-foreground hidden lg:max-w-52 ${isOfflineSession ? 'lg:inline' : 'sm:inline'}`}>
                    {user.fullName}
                  </span>
                </button>
              </DropdownMenu.Trigger>

              <DropdownMenu.Portal>
                <DropdownMenu.Content align="end" collisionPadding={12} className="z-50 min-w-[200px] max-w-[calc(100vw-1.5rem)] wrap-anywhere bg-card border border-border p-2 rounded-xl shadow-lg animate-in fade-in-0 zoom-in-95">
                  <div className="px-3 py-2 border-b border-border mb-1">
                    <p className="text-xs font-bold text-foreground">{user.fullName}</p>
                    <p className="text-[10px] text-muted-foreground">{user.email} ({isEducator ? 'Educator' : 'Student'})</p>
                  </div>
                  <DropdownMenu.Item
                    onClick={logout}
                    className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-rose-500 hover:bg-rose-500/10 cursor-pointer outline-none"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>{t.auth.signOut}</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </div>
      </header>
      {stale ? <aside role="alert" className="border-b border-border bg-card p-3 text-center text-sm">
        {t.auth.staleTab}
        <button className="ms-2 underline" onClick={logout}>{t.auth.signOut}</button>
      </aside> : hasLockedWork && <aside className="border-b border-border bg-card p-3 text-center text-sm">
        {recovering ? <div className="mx-auto max-w-md text-start">
          <RecoverWork onClose={() => setRecovering(false)} />
        </div> : <>
          {t.auth.lockedWork}
          <button type="button" onClick={() => setRecovering(true)}
            className="ms-2 min-h-11 font-semibold text-primary underline">{t.auth.recoverWork}</button>
        </>}
      </aside>}

      <ReAuthModal />
    </>
  );
};
