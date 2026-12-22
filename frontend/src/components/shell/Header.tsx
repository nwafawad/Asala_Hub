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
import { Sun, Moon, Languages, LogOut, CircleHelp, Menu } from 'lucide-react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';

import { getInitials } from '@/lib/utils';

interface HeaderProps {
  onMenuToggle?: () => void;
  menuOpen?: boolean;
  onHelp?: () => void;
}

export const Header: React.FC<HeaderProps> = ({ onMenuToggle, menuOpen, onHelp }) => {
  const { t, toggleLanguage } = useI18n();
  const { user, isOfflineSession, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const { hasLockedWork, stale } = useSync();
  const [recovering, setRecovering] = React.useState(false);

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
      <header className="min-h-16 py-1 border-b border-border bg-card/80 backdrop-blur-md px-2 sm:px-4 lg:px-6 flex items-center justify-end sticky top-0 z-30 transition-colors gap-1 sm:gap-2">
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

        <div className="flex min-w-0 items-center gap-1 sm:gap-2 lg:gap-3">
          {isOfflineSession && (
            <div className="hidden sm:block min-w-0 wrap-anywhere">
              <StatusPill label={t.auth.signedInOffline} variant="warning" />
            </div>
          )}

          <div data-tour="sync" className="flex min-w-11 shrink-0 max-sm:shrink wrap-anywhere">
            <SyncIndicator />
          </div>

          {onHelp && (
            <button type="button" onClick={onHelp} aria-label={t.help.title} title={t.help.title}
              className="hidden size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted min-[375px]:inline-flex">
              <CircleHelp aria-hidden className="size-5" />
            </button>
          )}

          <button
            data-tour="language"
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
                  aria-label={t.placementReport.actions}
                  className="inline-flex size-11 shrink-0 items-center justify-center gap-2 sm:w-auto sm:px-2 rounded-lg border border-border bg-background hover:bg-muted transition-colors cursor-pointer focus:ring-2 focus:ring-primary/20"
                >
                  <div className="w-7 h-7 rounded-full bg-primary/20 text-primary flex items-center justify-center text-xs font-bold">
                    {getInitials(user.fullName)}
                  </div>
                  <span className={`max-w-24 truncate text-xs font-semibold text-foreground hidden lg:max-w-32 xl:max-w-52 ${isOfflineSession ? 'lg:inline' : 'sm:inline'}`}>
                    {user.fullName}
                  </span>
                </button>
              </DropdownMenu.Trigger>

              <DropdownMenu.Portal>
                <DropdownMenu.Content align="end" collisionPadding={12} className="z-50 min-w-[200px] max-w-[calc(100vw-1.5rem)] wrap-anywhere bg-card border border-border p-2 rounded-xl shadow-lg animate-in fade-in-0 zoom-in-95">
                  <div className="px-3 py-2 border-b border-border mb-1">
                    <p className="text-xs font-bold text-foreground">{user.fullName}</p>
                    <p className="text-[10px] text-muted-foreground">{user.email} ({t.placementReport[user.role]})</p>
                  </div>
                  {onHelp && (
                    <DropdownMenu.Item onSelect={onHelp}
                      className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm font-medium focus:bg-muted min-[375px]:hidden">
                      <CircleHelp aria-hidden className="size-4" />
                      {t.help.title}
                    </DropdownMenu.Item>
                  )}
                  <DropdownMenu.Item
                    onClick={logout}
                    className="flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-destructive hover:bg-muted focus:bg-muted cursor-pointer"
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
