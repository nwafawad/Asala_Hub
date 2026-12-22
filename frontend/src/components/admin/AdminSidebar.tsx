'use client';

import { BrandMark } from '@/components/BrandMark';
import React from 'react';
import { useI18n } from '@/context/I18nContext';
import { useAuth } from '@/context/AuthContext';
import {
  CircleHelp,
  Info,
  LayoutDashboard,
  GraduationCap,
  Users,
  X,
} from 'lucide-react';
import { cn, getInitials } from '@/lib/utils';

interface AdminSidebarProps {
  activeTab: string;
  cohortsEnabled: boolean;
  setActiveTab: (tab: string) => void;
  /** Mobile drawer state. Ignored from the md breakpoint up, where the sidebar is always visible. */
  isOpen?: boolean;
  onClose?: () => void;
}

export const AdminSidebar: React.FC<AdminSidebarProps> = React.memo(({ activeTab, setActiveTab, isOpen = false, onClose, cohortsEnabled }) => {
  const { t, direction } = useI18n();
  const { user } = useAuth();
  const isRtl = direction === 'rtl';

  const navItems = React.useMemo(
    () => [
      { id: 'adminDashboard', label: t.admin.navDashboard, icon: LayoutDashboard },
      { id: 'userManagement', label: t.admin.navUsers, icon: Users },
      ...(cohortsEnabled ? [{ id: 'cohorts', label: t.placement.tab, icon: GraduationCap }] : []),
      { id: 'about', label: t.about.title, icon: Info },
      { id: 'help', label: t.help.title, icon: CircleHelp },
    ],
    [t, cohortsEnabled]
  );

  return (
    <aside
      id="admin-navigation"
      className={cn(
        'fixed inset-y-0 start-0 z-50 w-64 border-e border-border bg-card flex flex-col justify-between shrink-0 transition-transform duration-300 ease-in-out motion-reduce:transition-none overflow-y-auto shadow-2xl md:shadow-none md:sticky md:top-0 md:h-screen md:translate-x-0 md:z-40',
        isOpen
          ? 'translate-x-0'
          : isRtl
          ? 'invisible translate-x-full md:visible md:translate-x-0'
          : 'invisible -translate-x-full md:visible md:translate-x-0'
      )}
    >
      <div className="p-6">
        <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <BrandMark className="h-9" />
          <div>
            <h1 className="text-lg font-bold font-heading text-foreground leading-tight">
              {t.appName}
            </h1>
            <p className="text-[11px] text-primary font-semibold uppercase tracking-wider">
              {t.admin.consoleTitle}
            </p>
          </div>
        </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-foreground hover:bg-muted md:hidden cursor-pointer"
              aria-label={t.ui.closeMenu}
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        <nav className="mt-8 flex flex-col gap-1.5">
          {navItems.map(item => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                data-tour={item.id}
                onClick={() => setActiveTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                style={isActive ? { viewTransitionName: 'admin-active-tab' } : undefined}
                className={cn(
                  'flex min-h-11 md:min-h-0 items-center gap-3 px-3 py-2.5 rounded-xl text-xs transition-all cursor-pointer whitespace-nowrap overflow-hidden',
                  (item.id === 'help' || item.id === 'about') && 'text-sm motion-reduce:transition-none dark:text-foreground',
                  isActive
                    ? 'bg-primary/15 text-primary font-semibold border border-primary/20'
                    : 'text-muted-foreground font-medium hover:bg-muted hover:text-foreground'
                )}
              >
                <Icon
                  className={cn(
                    'w-4 h-4 shrink-0',
                    isActive ? 'text-primary' : 'text-muted-foreground'
                  )}
                />
                <span className="truncate whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="p-4 border-t border-border bg-muted/30 flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-primary/20 text-primary flex items-center justify-center text-xs font-bold uppercase">
            {getInitials(user?.fullName || 'Admin')}
          </div>
          <div className="flex flex-col min-w-0">
            <span className="text-xs font-semibold text-foreground truncate">
              {user?.fullName || 'Administrator'}
            </span>
            <span className="text-[10px] text-primary font-bold uppercase tracking-wider">
              {t.admin.consoleTitle}
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
});

AdminSidebar.displayName = 'AdminSidebar';
