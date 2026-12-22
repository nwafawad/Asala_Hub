'use client';

import { BrandMark } from '@/components/BrandMark';
import React from 'react';
import { useI18n } from '@/context/I18nContext';
import { useAuth } from '@/context/AuthContext';
import {
  CircleHelp,
  LayoutDashboard,
  BookOpen,
  FileCheck,
  Activity,
  Archive,
  RefreshCw,
  Settings,
  Users,
  BookPlus,
  Award,
  X,
} from 'lucide-react';
import { cn, getInitials, isEducatorUser } from '@/lib/utils';

import { useSync } from '@/context/SyncContext';

interface SidebarProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  isOpen?: boolean;
  onClose?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({ activeTab, setActiveTab, isOpen = false, onClose }) => {
  const { t, direction } = useI18n();
  const { user } = useAuth();
  const { pendingCount } = useSync();
  const isRtl = direction === 'rtl';

  const navItems = React.useMemo(() => {
    const help = { id: 'help', label: t.help.title, icon: CircleHelp };
    if (user?.role === 'admin') {
      return [
        { id: 'adminConsole', label: 'Admin Console', icon: Settings },
        { id: 'settings', label: t.nav.settings, icon: Settings },
        help,
      ];
    }

    const isEducator = isEducatorUser(user);
    if (isEducator) {
      return [
        {
          id: 'curriculum',
          label: t.educator?.nav?.curriculumBuilder || 'Curriculum Builder',
          icon: BookPlus,
        },
        {
          id: 'gradeBook',
          label: t.educator?.nav?.gradeBook || 'Grade Book & Grader',
          icon: Award,
        },
        {
          id: 'roster',
          label: t.educator?.nav?.cohortRoster || 'Student Register',
          icon: Users,
        },
        {
          id: 'analytics',
          label: t.educator?.nav?.performanceAnalytics || 'Performance Analytics',
          icon: Activity,
        },
        { id: 'syncQueue', label: t.nav.syncQueue, icon: RefreshCw },
        { id: 'settings', label: t.nav.settings, icon: Settings },
        help,
      ];
    }

    return [
      { id: 'dashboard', label: t.nav.dashboard, icon: LayoutDashboard },
      { id: 'courses', label: t.nav.courses, icon: BookOpen },
      { id: 'assignments', label: t.nav.assignments, icon: FileCheck },
      { id: 'myWork', label: t.myWork.title, icon: Archive },
      { id: 'progress', label: t.nav.progress, icon: Activity },
      { id: 'syncQueue', label: t.nav.syncQueue, icon: RefreshCw },
      { id: 'settings', label: t.nav.settings, icon: Settings },
      help,
    ];
  }, [t, user?.role]);

  const handleTabClick = (tabId: string) => {
    setActiveTab(tabId);
    if (onClose) onClose();
  };

  return (
    <aside
      className={cn(
        'fixed inset-y-0 start-0 z-50 w-64 border-e border-border bg-card flex flex-col justify-between shrink-0 transition-transform duration-300 ease-in-out motion-reduce:transition-none overflow-y-auto shadow-2xl md:shadow-none md:static md:sticky md:top-0 md:h-screen md:translate-x-0 md:z-40',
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
              <p className="text-[11px] text-muted-foreground">{t.appSubtitle}</p>
            </div>
          </div>
          {onClose && (
            <button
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
                onClick={() => handleTabClick(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={cn(
                  'flex min-h-11 md:min-h-0 items-center gap-3 px-3 py-2.5 rounded-xl text-xs transition-all cursor-pointer whitespace-nowrap overflow-hidden',
                  item.id === 'help' && 'text-sm motion-reduce:transition-none dark:text-foreground',
                  isActive
                    ? 'bg-primary/10 text-primary font-semibold'
                    : 'text-muted-foreground font-medium hover:bg-muted hover:text-foreground'
                )}
              >
                <Icon className={cn('w-4 h-4 shrink-0', isActive ? 'text-primary' : 'text-muted-foreground')} />
                <span className="truncate whitespace-nowrap">{item.label}</span>
                {item.id === 'syncQueue' && pendingCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-600 dark:text-amber-400 font-mono ms-auto shrink-0">
                    {pendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="p-4 border-t border-border bg-muted/30">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-primary/20 text-primary flex items-center justify-center text-xs font-bold uppercase">
            {getInitials(user?.fullName)}
          </div>
          <div className="flex flex-col min-w-0">
            <span className="text-xs font-semibold text-foreground truncate">
              {user?.fullName || 'Asala User'}
            </span>
            <span className="text-[10px] text-muted-foreground truncate">
              {user?.email ? `${user.email} (${user?.role || 'student'})` : user?.role || 'student'}
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
});

Sidebar.displayName = 'Sidebar';
