'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/context/I18nContext';
import { useCourseRoster, useOwnedCourses } from '@/hooks/useCourseRoster';
import { useStorageUpdateListener } from '@/hooks/useStorageUpdateListener';
import { assessmentStats } from '@/lib/assessmentStats';
import { db, type CachedModule, type CachedSubmission } from '@/lib/db';
import { readSubmissions } from '@/lib/offline';
import { catalogIncomplete, rehydrateStorage } from '@/lib/rehydrate';
import { CourseRosterFilters } from './CourseRosterFilters';

export function useAssessmentReports() {
  const owned = useOwnedCourses();
  const register = useCourseRoster(owned.courseId);
  const [selection, select] = useState('');
  const store = db;
  const [cache, setRecords] = useState<{ store: typeof db; modules: CachedModule[]; submissions: CachedSubmission[] }>();
  const records = cache?.store === store ? cache : undefined;
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(n => n + 1), []);
  useStorageUpdateListener(reload);

  // Whether this view has confirmed a complete download of submissions. The
  // saved copy still shows history and totals, but cannot prove absence.
  const [work, setWork] = useState<{ store: typeof db; state: 'checking' | 'complete' | 'incomplete' | 'saved' }>();
  const fetchRun = useRef(0);
  const fetchWork = useCallback(async (force: boolean) => {
    const id = ++fetchRun.current;
    if (!navigator.onLine || register.offline) {
      setWork({ store, state: 'saved' });
      return;
    }
    setWork({ store, state: 'checking' });
    await rehydrateStorage(force).catch(() => undefined);
    if (id !== fetchRun.current || store !== db) return;
    setWork({ store, state: catalogIncomplete(store) ? 'incomplete' : 'complete' });
    reload();
  }, [store, register.offline, reload]);

  useEffect(() => {
    // Also runs again on reconnect. Storage events reflect committed writes;
    // avoid fetching the catalog again after local grading or a grade poll.
    void fetchWork(false);
    return () => { fetchRun.current++; };
  }, [fetchWork]);

  useEffect(() => {
    let active = true;
    async function load() {
      const [submissions, modules] = await Promise.all([
        readSubmissions(store),
        store.cachedModules.where('type').anyOf(['assignment', 'quiz']).toArray(),
      ]);
      if (active && store === db) {
        setRecords({ store, submissions, modules });
        setFailed(false);
      }
    }
    void load().catch(() => { if (active && store === db) setFailed(true); });
    return () => { active = false; };
  }, [revision, store]);

  const current = !!register.roster && !register.disabled && register.roster.course_id === owned.courseId;
  const reports = useMemo(() => current && records
    ? assessmentStats(owned.courseId, register.students, records.modules, records.submissions)
    : [], [current, owned.courseId, records, register.students]);
  const selected = reports.find(report => report.item.id === selection);
  const visible = selected ? [selected] : reports;
  const workState = work?.store === store ? work.state : 'checking';
  // Claim missing work only from a freshly confirmed register and a complete
  // submission download. Otherwise a stale copy could name a student wrongly.
  const verified = workState === 'complete' && current && !register.loading && !register.error && !register.offline;
  const missingCertainty = (report: Report): MissingCertainty =>
    !verified ? 'unverified' : report.unattributed ? 'unattributed' : 'known';
  return { owned, register, current, reports, selected, select, visible, reload, failed, workState,
    missingCertainty, refreshWork: () => fetchWork(true),
    loading: !records && !failed, submissions: records?.submissions ?? [] };
}

type Report = ReturnType<typeof assessmentStats>[number];
type MissingCertainty = 'known' | 'unverified' | 'unattributed';

export function AssessmentFilters({ data }: { data: ReturnType<typeof useAssessmentReports> }) {
  const { t, language } = useI18n();
  return (
    <CourseRosterFilters owned={data.owned} register={data.register}
      warning={data.workState === 'incomplete' ? t.educator.analytics.incomplete : undefined}
      refreshWork={data.refreshWork}>
      {data.current && <label className="grid min-w-0 flex-1 gap-1.5 font-semibold">
        {t.educator.gradeBook.assignment}
        <select value={data.selected?.item.id ?? ''} disabled={!data.reports.length}
          onChange={event => data.select(event.target.value)}
          className="min-h-11 w-full min-w-0 rounded-xl border border-border bg-background px-3 text-sm font-normal">
          <option value="">{t.educator.analytics.all}</option>
          {data.reports.map(({ item }) => <option key={item.id} value={item.id}>
            {language === 'ar' && item.titleAr || item.title}
          </option>)}
        </select>
      </label>}
    </CourseRosterFilters>
  );
}

export function AssignmentSummary({ report, certainty }: { report: Report; certainty: MissingCertainty }) {
  const { t, language } = useI18n();
  const labels = t.educator.analytics;
  const [open, setOpen] = useState(false);
  const known = certainty === 'known';
  const metrics = [
    [labels.eligible, report.eligible],
    [labels.confirmed, report.submitted],
    [labels.missing, known ? report.missing : labels.unknown],
    [labels.graded, report.graded],
    [labels.average, report.average == null ? labels.noGrades : report.average + '%'],
  ];
  return (
    <article className="min-w-0 rounded-2xl border border-border bg-card p-4 wrap-anywhere">
      <h3 className="font-heading text-base font-bold">
        {language === 'ar' && report.item.titleAr || report.item.title}
      </h3>
      <dl className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
        {metrics.map(([label, value]) => (
          <div key={label} className="flex flex-col justify-between gap-1 rounded-xl bg-muted/40 p-3 last:max-lg:col-span-2">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-heading text-lg font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {!known && <p className="mt-2 text-xs text-muted-foreground">
        {certainty === 'unattributed' ? labels.missingUnattributed : labels.missingUnverified}
      </p>}
      {known && report.missing > 0 && <details className="mt-2 text-xs" onToggle={event => setOpen(event.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer py-3 font-semibold text-primary">{labels.showMissing}</summary>
        {open && <ul className="max-h-64 divide-y divide-border overflow-y-auto">
          {report.missingStudents().map(student => <li key={student.student_id} className="py-2">
            <bdi>{student.full_name}</bdi> <bdi className="text-muted-foreground">{student.email}</bdi>
          </li>)}
        </ul>}
      </details>}
    </article>
  );
}
