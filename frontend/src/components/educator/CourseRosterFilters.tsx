'use client';

import React from 'react';
import { RefreshCw } from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import type { useCourseRoster, useOwnedCourses } from '@/hooks/useCourseRoster';

// Older cached rosters have no code or term. Keep duplicate names distinct
// even on an offline device that has not downloaded the new fields yet.
export function cohortLabels(groups: { id: string; name: string; code?: string; term?: string }[]) {
  const duplicates = duplicateLabels(groups.map(group => group.name));
  return new Map(groups.map(group => [group.id, duplicates.has(group.name)
    ? [group.name, group.code || group.id.slice(0, 8), group.term].filter(Boolean).join(' · ')
    : group.name]));
}

function duplicateLabels(values: string[]) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return duplicates;
}

type Props = {
  owned: ReturnType<typeof useOwnedCourses>;
  register: ReturnType<typeof useCourseRoster>;
  children?: React.ReactNode;
  refreshWork?: () => Promise<void>;
  warning?: string;
};

export function CourseRosterFilters({ owned, register, children, refreshWork, warning }: Props) {
  const { t, language } = useI18n();
  const labels = t.educator.courseFilters;
  const roster = register.roster?.course_id === owned.courseId ? register.roster : undefined;
  const courseDuplicates = duplicateLabels(owned.courses.map(course => course.title));
  const cohorts = cohortLabels(roster?.cohorts ?? []);
  const [refreshing, setRefreshing] = React.useState(false);
  const busy = refreshing || owned.loading || register.loading;
  const failed = owned.error || register.error;
  const offline = owned.offline || register.offline;
  const status = busy ? labels.loading : register.disabled || owned.disabled ? labels.disabled :
    failed ? labels.failed : offline ? labels.offline : !owned.courses.length ? labels.empty : '';
  const field = 'w-full min-w-0 min-h-11 rounded-xl bg-background border border-border px-3 text-sm font-normal';

  return (
    <section className="rounded-2xl border border-border bg-card p-4 text-xs">
      <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:flex lg:items-end">
        <label className="grid min-w-0 flex-1 gap-1.5 font-semibold">
          {t.educator.gradeBook.filterCourse}
          <select className={field} value={owned.courseId} disabled={!owned.courses.length}
            onChange={event => owned.setCourseId(event.target.value)}>
            {!owned.courses.length && <option value="">{t.educator.curriculum.noCourse}</option>}
            {owned.courses.map(course => <option key={course.id} value={course.id}>
              {courseDuplicates.has(course.title) ? course.title + ' · ' + course.id.slice(0, 8) : course.title}
            </option>)}
          </select>
        </label>
        <label className="grid min-w-0 flex-1 gap-1.5 font-semibold">
          {t.educator.gradeBook.filterCohort}
          <select className={field} value={register.cohortId} disabled={!roster?.cohorts.length}
            onChange={event => register.setCohortId(event.target.value)}>
            <option value="">{labels.all}</option>
            {roster?.cohorts.map(group => <option key={group.id} value={group.id}>{cohorts.get(group.id)}</option>)}
          </select>
        </label>
        {children}
        <button type="button" disabled={busy} onClick={() => {
          setRefreshing(true);
          void Promise.all([owned.refresh(), owned.courseId && register.refresh(), refreshWork?.()])
            .finally(() => setRefreshing(false));
        }} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary/10 px-3 font-semibold text-primary disabled:opacity-60">
          <RefreshCw aria-hidden className="size-4 shrink-0" />
          {labels.refresh}
        </button>
      </div>
      <div role="status" className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground empty:hidden [&:not(:empty)]:mt-3">
        {status && <span>{status}</span>}
        {roster && <span>{labels.verified} <time dateTime={roster.verifiedAt}>
          {new Date(roster.verifiedAt).toLocaleString(language)}
        </time></span>}
      </div>
      {warning && <p role="alert" className="mt-3 text-amber-800 dark:text-amber-200">{warning}</p>}
    </section>
  );
}
