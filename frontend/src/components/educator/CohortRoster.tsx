'use client';

import React, { useMemo, useState } from 'react';
import { Search, Users } from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import { useCourseRoster, useOwnedCourses } from '@/hooks/useCourseRoster';
import { cohortLabels, CourseRosterFilters } from './CourseRosterFilters';

const visibleStep = 50;
const normalize = (value: string) => value.normalize('NFKC').toLowerCase()
  .replace(/[\u0640\u064B-\u065F\u0670]/g, '').trim();

export const CohortRoster: React.FC = () => {
  const { t, language } = useI18n();
  const labels = t.register;
  const owned = useOwnedCourses();
  const register = useCourseRoster(owned.courseId);
  const { roster, students } = register;
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(visibleStep);
  const matches = useMemo(() => {
    const term = normalize(query);
    return term ? students.filter(student =>
      normalize(student.full_name).includes(term) || normalize(student.email).includes(term)) : students;
  }, [query, students]);
  const cohorts = useMemo(() => cohortLabels(roster?.cohorts ?? []), [roster]);

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-7xl flex-col gap-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1.5">
          <h2 className="flex items-center gap-2 font-heading text-xl font-bold">
            <Users className="size-5 shrink-0 text-primary" aria-hidden />
            {labels.title}
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">{labels.description}</p>
        </div>
        {roster && (
          <div className="flex items-center gap-3 rounded-xl bg-primary/10 px-4 py-2 text-primary">
            <span className="text-xs font-medium">{labels.total}</span>
            <strong className="text-xl tabular-nums">{roster.total.toLocaleString(language)}</strong>
          </div>
        )}
      </header>

      <CourseRosterFilters owned={owned} register={register}>
        <label className="grid min-w-0 flex-1 gap-1.5 font-semibold sm:col-span-2">
          {labels.search}
          <span className="relative">
            <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input type="search" value={query} disabled={!roster} autoComplete="off"
              onChange={event => { setQuery(event.target.value); setVisible(visibleStep); }}
              className="min-h-11 w-full min-w-0 rounded-xl border border-border bg-background ps-9 pe-3 text-sm font-normal" />
          </span>
        </label>
      </CourseRosterFilters>

      {!roster && register.offline && !register.loading && !owned.loading && (
        <p role="status" className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {labels.unavailable}
        </p>
      )}

      {roster && (
        <section aria-label={labels.title} className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card">
          <p role="status" className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-semibold">
            {labels.matches}
            <span className="tabular-nums text-primary">{matches.length.toLocaleString(language)}</span>
          </p>
          {!matches.length ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">
              {roster.total ? labels.noMatches : labels.empty}
            </p>
          ) : (
            <table className="w-full table-fixed text-start text-sm max-md:block">
              <thead className="bg-muted/50 text-xs text-muted-foreground max-md:sr-only">
                <tr>
                  <th scope="col" className="px-4 py-3 text-start">{labels.student}</th>
                  <th scope="col" className="px-4 py-3 text-start">{labels.email}</th>
                  <th scope="col" className="px-4 py-3 text-start">{labels.cohorts}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border max-md:block">
                {matches.slice(0, visible).map(student => (
                  <tr key={student.student_id} className="wrap-anywhere max-md:grid max-md:gap-1.5 max-md:p-4">
                    <th scope="row" className="text-start font-semibold md:px-4 md:py-3">
                      <bdi>{student.full_name}</bdi>
                    </th>
                    <td className="text-start text-muted-foreground md:px-4 md:py-3">
                      <bdi dir="ltr">{student.email}</bdi>
                    </td>
                    <td className="md:px-4 md:py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {student.cohort_ids.map(id => (
                          <span className="max-w-full rounded-lg bg-muted px-2 py-1 text-xs font-medium" key={id}>
                            <bdi>{cohorts.get(id)}</bdi>
                          </span>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {matches.length > visible && (
            <button type="button" className="min-h-11 w-full border-t border-border text-sm font-semibold text-primary hover:bg-muted"
              onClick={() => setVisible(count => count + visibleStep)}>
              {labels.showMore}
            </button>
          )}
        </section>
      )}
    </div>
  );
};
