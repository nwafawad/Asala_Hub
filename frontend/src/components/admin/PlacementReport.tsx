import React from 'react';
import { BookOpen } from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import type { AdminDashboardStats, AdminUserDetail, AdminUserRead } from '@/types/admin';

export function CourseCountLabel({ role, mode }: {
  role: AdminUserRead['role']; mode?: AdminUserRead['cohort_mode'];
}) {
  const { t: { placementReport: copy } } = useI18n();
  if (role === 'educator') return <>{copy.taught}</>;
  if (role === 'student' && mode === 'prepare') return <>{copy.planned}</>;
  if (role === 'student' && mode === 'enforce') return <>{copy.enrolled}</>;
  return <>{copy.catalog}</>;
}

export function StudentPlacementReport({ stats, onManage }: {
  stats: AdminDashboardStats; onManage?: () => void;
}) {
  const { t } = useI18n();
  const copy = t.placementReport;
  if (!stats.cohort_mode || stats.cohort_mode === 'off') return null;
  const counts = [
    [copy.placed, stats.placed_students],
    [copy.awaiting, stats.unplaced_students],
    [copy.blocked, stats.suspended_students],
  ] as const;
  return <section className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-base font-semibold">{copy.placement}</h3>
      {onManage && <button type="button" onClick={onManage}
        className="min-h-11 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground">{copy.manage}</button>}
    </div>
    {stats.cohort_mode === 'prepare' && <p className="text-sm text-muted-foreground">{t.placement.prepare}</p>}
    <dl className="grid gap-3 sm:grid-cols-3">
      {counts.map(([title, count]) => <div key={title} className="rounded-xl bg-muted/40 p-3">
        <dt className="text-sm text-muted-foreground">{title}</dt>
        <dd className="mt-1 text-2xl font-semibold tabular-nums">{count ?? '—'}</dd>
      </div>)}
    </dl>
    <p className="text-sm text-muted-foreground">{copy.policy}</p>
  </section>;
}

export function CoursePreview({ detail }: { detail: AdminUserDetail }) {
  const { t } = useI18n();
  const copy = t.placementReport;
  return <section className="min-w-0 space-y-2 text-sm">
    <h3 className="flex flex-wrap items-center gap-2 font-semibold">
      <BookOpen className="size-4 text-primary" aria-hidden />
      <CourseCountLabel role={detail.role} mode={detail.cohort_mode} /> ({detail.course_count})
    </h3>
    {detail.role === 'student' && detail.cohort_mode === 'prepare' && <p>{t.placement.prepare}</p>}
    {detail.course_count > detail.courses.length && <p className="text-muted-foreground">
      {copy.preview.replace('{shown}', String(detail.courses.length)).replace('{total}', String(detail.course_count))}
    </p>}
    {!detail.courses.length && <p className="text-muted-foreground">{copy.noCourses}</p>}
    <ul className="space-y-2">
      {detail.courses.map(course => <li key={course.id} className="space-y-1 rounded-xl border border-border bg-background p-3 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <strong dir="auto">{course.title}</strong>
          <bdi className="font-mono text-xs text-muted-foreground">{course.id.slice(0, 8)}</bdi>
        </div>
        {!!course.cohorts?.length && <ul aria-label={copy.sources} className="flex flex-wrap gap-1">
          {course.cohorts.map(source => <li key={source.id} className="rounded-md bg-primary/10 px-2 py-1 text-xs">
            <bdi>{source.name}</bdi> · <bdi>{source.id.slice(0, 8)}</bdi>
          </li>)}
        </ul>}
      </li>)}
    </ul>
  </section>;
}
