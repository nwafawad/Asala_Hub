'use client';

import React from 'react';
import { useI18n } from '@/context/I18nContext';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from 'next-themes';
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
      <header className="h-16 border-b border-border bg-card/80 backdrop-blur-md px-4 sm:px-6 flex items-center justify-between sticky top-0 z-30 transition-colors gap-2">
        <div className="flex items-center gap-2 sm:gap-3 flex-1 max-w-xs sm:max-w-md">
          {onMenuToggle && (
            <button
              onClick={onMenuToggle}
              className="p-2 rounded-lg border border-border bg-background text-foreground hover:bg-muted md:hidden cursor-pointer shrink-0"
              aria-label={menuOpen ? t.ui.closeMenu : t.ui.openMenu}
              aria-expanded={menuOpen ?? false}
            >
              <Menu className="w-4 h-4" />
            </button>
          )}
          {/* The global search box was removed: it had no search behind it (F-15). */}
        </div>

        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          {isOfflineSession && (
            <div className="hidden sm:block">
              <StatusPill label={t.auth.signedInOffline} variant="warning" />
            </div>
          )}

          <SyncIndicator />

          <button
            onClick={handleToggleLanguage}
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border border-border bg-background text-xs font-medium text-foreground hover:bg-muted transition-colors cursor-pointer focus:ring-2 focus:ring-primary/20"
            aria-label="Switch interface language"
            title="Switch Language"
          >
            <Languages className="w-3.5 h-3.5 text-primary" />
            <span className="hidden sm:inline">{t.actions.switchLanguage}</span>
          </button>

          <button
            onClick={handleToggleTheme}
            className="p-2 rounded-lg border border-border bg-background text-foreground hover:bg-muted transition-colors cursor-pointer focus:ring-2 focus:ring-primary/20"
            aria-label="Toggle light and dark color theme"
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
                  className="flex items-center gap-2 p-1.5 rounded-lg border border-border bg-background hover:bg-muted transition-colors cursor-pointer focus:ring-2 focus:ring-primary/20"
                >
                  <div className="w-7 h-7 rounded-full bg-primary/20 text-primary flex items-center justify-center text-xs font-bold">
                    {getInitials(user.fullName)}
                  </div>
                  <span className="text-xs font-semibold text-foreground hidden sm:inline">
                    {user.fullName}
                  </span>
                </button>
              </DropdownMenu.Trigger>

              <DropdownMenu.Portal>
                <DropdownMenu.Content align="end" className="z-50 min-w-[200px] bg-card border border-border p-2 rounded-xl shadow-lg animate-in fade-in-0 zoom-in-95">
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

      <ReAuthModal />
    </>
  );
};
