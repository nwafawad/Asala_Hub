import React, { useEffect, useState, useCallback } from 'react';
import { useAdminApi } from '@/hooks/useAdminApi';
import { useStorageUpdateListener } from '@/hooks/useStorageUpdateListener';
import { AdminDashboardStats } from '@/types/admin';
import { StudentPlacementReport } from './PlacementReport';
import { StatCard } from '@/components/ui/StatCard';
import { SkeletonCard } from '@/components/ui/Skeletons';
import { startViewTransition } from '@/lib/view-transition';
import { useI18n } from '@/context/I18nContext';
import { LoadErrorBanner } from '@/components/ui/LoadErrorBanner';
import {
  Users,
  UserCheck,
  UserX,
  GraduationCap,
  Activity,
  ScrollText,
  Clock,
  RefreshCw,
} from 'lucide-react';

interface AdminDashboardViewProps {
  onNavigateTab?: (tab: string) => void;
}

export const AdminDashboardView: React.FC<AdminDashboardViewProps> = React.memo(({ onNavigateTab }) => {
  const { getDashboardStats } = useAdminApi();
  const [stats, setStats] = useState<AdminDashboardStats | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<boolean>(false);
  const { t, language } = useI18n();
  const copy = t.placementReport;

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setLoadError(false);
    try {
      const statsRes = await getDashboardStats();
      setStats(statsRes);
    } catch {
      // Never show zeros as if they were real figures (F-03).
      setStats(null);
      setLoadError(true);
    } finally {
      setIsLoading(false);
    }
  }, [getDashboardStats]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useStorageUpdateListener(loadData);

  const handleRefresh = () => {
    startViewTransition(() => {
      loadData();
    });
  };

  return (
    <div className="flex flex-col gap-8 max-w-7xl mx-auto animate-in fade-in duration-200">
      {/* Header Banner */}
      <div
        style={{ viewTransitionName: 'admin-header-banner' }}
        className="p-6 rounded-2xl bg-card border border-border shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4"
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-2xl font-bold font-heading text-foreground">
            {copy.heading}
          </h2>
          <p className="text-xs text-muted-foreground">
            {copy.subheading}
          </p>
        </div>

        <button
          onClick={handleRefresh}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card border border-border text-xs font-semibold hover:bg-muted text-foreground transition-colors cursor-pointer shrink-0 self-start md:self-center shadow-xs"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-primary ${isLoading ? 'animate-spin' : ''}`} />
          <span>{copy.refresh}</span>
        </button>
      </div>

      {loadError && !isLoading && (
        <LoadErrorBanner message={t.admin.statsFailed} onRetry={handleRefresh} />
      )}

      {/* Live Counter Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
        {isLoading ? (
          <>
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </>
        ) : (
          <>
            <StatCard title={copy.accounts} value={stats?.total_students ?? '—'} subtitle={copy.allStudents} icon={GraduationCap} />
            <StatCard title={copy.educators} value={stats?.total_educators ?? '—'} icon={Users} />
            <StatCard title={copy.active} value={stats?.active_accounts ?? '—'} subtitle={copy.allRoles} icon={UserCheck} />
            <StatCard title={copy.suspended} value={stats?.suspended_accounts ?? '—'} subtitle={copy.allRoles} icon={UserX} />
          </>
        )}
      </div>

      {!isLoading && stats && <StudentPlacementReport stats={stats}
        onManage={onNavigateTab && (() => onNavigateTab('cohorts'))} />}

      {/* Audit Activity Feed */}
      <div
        style={{ viewTransitionName: 'admin-audit-log' }}
        className="p-6 rounded-2xl border border-border bg-card shadow-xs flex flex-col gap-4"
      >
        <div className="flex items-center justify-between border-b border-border pb-3">
          <h3 className="text-base font-semibold font-heading text-foreground flex items-center gap-2">
            <ScrollText className="w-4 h-4 text-primary" />
            {copy.audit}
          </h3>
        </div>

        <div className="flex flex-col gap-2.5">
          {!stats ? (
            <div className="p-6 rounded-xl border border-dashed border-border text-center text-xs text-muted-foreground">
              {isLoading ? '…' : t.ui.loadFailed}
            </div>
          ) : stats.recent_audit_events.length === 0 ? (
            <div className="p-6 rounded-xl border border-dashed border-border text-center text-xs text-muted-foreground italic">
              {copy.none}
            </div>
          ) : (
            stats.recent_audit_events.map(event => (
              <div
                key={event.id}
                className="p-3 rounded-xl border border-border bg-background flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-primary/10 text-primary shrink-0">
                    <Activity className="w-3.5 h-3.5" />
                  </div>
                  <div className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
                    <span className="font-bold text-foreground uppercase tracking-wider text-[11px]">
                      {event.action_type.replace('_', ' ')}
                    </span>
                    <span className="text-muted-foreground text-[11px]">
                      {copy.actor} <strong className="text-foreground">{event.actor_name}</strong>
                      {event.target_user_name && (
                        <>
                          {' '}→ {copy.target} <strong className="text-foreground">{event.target_user_name}</strong>
                        </>
                      )}
                    </span>
                  </div>
                </div>

                <span className="text-[10px] text-muted-foreground font-mono flex items-center gap-1 shrink-0">
                  <Clock className="w-3 h-3 text-amber-500" />
                  {new Date(event.created_at).toLocaleString(language)}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
});

AdminDashboardView.displayName = 'AdminDashboardView';
