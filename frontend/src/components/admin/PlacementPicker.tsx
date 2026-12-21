'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/context/I18nContext';
import { api } from '@/lib/api';
import { LoadErrorBanner } from '@/components/ui/LoadErrorBanner';

type Props = {
  cohortId: string;
  selected: string[];
  onChange: (ids: string[]) => void;
  kind: 'students' | 'courses';
  existing: string[];
  withdrawn?: ReadonlySet<string>;
  // Reports each checked course so a review can name it after paging or searching away.
  onPick?: (course: Course) => void;
};
type Student = { id: string; full_name: string; email: string };
export type Course = { id: string; title: string; educator_name: string };
type MatchReport = {
  matched: Student[];
  errors: { row: number; reason: 'missing' | 'ambiguous' | 'duplicate' | 'suspended' | 'role' | 'existing' }[];
};
const pageSize = 100;
const button = 'min-h-11 rounded-xl border border-border px-3 text-xs font-semibold enabled:hover:bg-muted disabled:opacity-50';

// A file preview and in-flight requests belong to exactly one cohort and directory.
export function PlacementPicker(props: Props) {
  return <Directory key={props.cohortId + props.kind} {...props} />;
}

function Directory({ cohortId, selected, existing, withdrawn, onChange, onPick, kind }: Props) {
  const { t } = useI18n();
  const labels = t.placement.picker;
  const students = kind === 'students';
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<(Course | Student)[]>([]);
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const linked = new Set(existing);
  const chosen = new Set(selected);

  useEffect(() => {
    const request = new AbortController();
    setState('loading');
    async function load() {
      try {
        const { data } = await api.get<(Course | Student)[]>(students ? '/admin/users' : '/admin/cohort-courses', {
          signal: request.signal,
          params: {
            ...(students ? { role: 'student', status: 'active' } : {}),
            skip: offset, limit: pageSize, search: search.trim() || undefined,
          },
        });
        if (request.signal.aborted) return;
        setRows(data);
        setState('loaded');
      } catch {
        if (!request.signal.aborted) setState('failed');
      }
    }
    const timer = search ? setTimeout(load, 250) : undefined;
    if (!search) void load();
    return () => { clearTimeout(timer); request.abort(); };
  }, [search, offset, students, attempt]);

  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <label className="flex flex-col gap-1 text-xs font-medium">
        {students ? labels.studentSearch : labels.courseSearch}
        <input type="search" maxLength={200} value={search} onChange={event => {
          setSearch(event.target.value);
          setOffset(0);
        }} className="w-full min-h-11 rounded-xl border border-border bg-background px-3 text-base sm:text-sm" />
      </label>
      {state === 'loading' && <p role="status">{labels.loading}</p>}
      {state === 'failed' && <LoadErrorBanner message={labels.failed} onRetry={() => setAttempt(n => n + 1)} />}
      {state === 'loaded' && (rows.length ? (
        <div className="max-h-72 overflow-y-auto divide-y divide-border rounded-xl border border-border">
          {rows.map(row => {
            const disabled = linked.has(row.id);
            return (
              <label key={row.id} className="flex min-h-11 items-center gap-3 p-3 hover:bg-muted/40">
                <input type="checkbox" disabled={disabled} checked={disabled || chosen.has(row.id)}
                  className="size-4 shrink-0 accent-primary"
                  onChange={event => {
                    if (event.target.checked && 'title' in row) onPick?.(row);
                    onChange(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id));
                  }} />
                <span className="min-w-0 wrap-anywhere">
                  <bdi className="block font-medium">{'title' in row ? row.title : row.full_name}</bdi>
                  <span className="block text-xs text-muted-foreground">
                    {'title' in row ? <><bdi>{row.educator_name}</bdi> · <bdi>{row.id.slice(0, 8)}</bdi></> : <bdi>{row.email}</bdi>}
                  </span>
                  {disabled && <span className="text-xs font-semibold text-primary">{labels.linked}</span>}
                  {withdrawn?.has(row.id) && <span className="text-xs font-semibold">{labels.previouslyWithdrawn}</span>}
                </span>
              </label>
            );
          })}
        </div>
      ) : <p role="status">{labels.empty}</p>)}
      <div className="flex flex-wrap items-center gap-2">
        <span className="me-auto text-xs font-medium" aria-live="polite">{labels.selected} · {chosen.size}</span>
        {state === 'loaded' && (offset > 0 || rows.length === pageSize) && <>
          <button type="button" className={button} disabled={!offset} onClick={() => setOffset(offset - pageSize)}>
            {labels.previous}
          </button>
          <span className="text-xs tabular-nums">{offset / pageSize + 1}</span>
          <button type="button" className={button} disabled={rows.length < pageSize} onClick={() => setOffset(offset + pageSize)}>
            {labels.next}
          </button>
        </>}
      </div>
      {students && <CsvMatch cohortId={cohortId} existing={existing} withdrawn={withdrawn} selected={selected} onChange={onChange} />}
    </div>
  );
}

function CsvMatch({ cohortId, existing, withdrawn, selected, onChange }: Omit<Props, 'kind'>) {
  const { t } = useI18n();
  const labels = t.placement.picker;
  const [file, setFile] = useState<File>();
  const [report, setReport] = useState<MatchReport>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function preview() {
    if (!file || loading) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(false);
    const data = new FormData();
    data.append('file', file);
    try {
      const response = await api.post<MatchReport>(`/admin/cohorts/${cohortId}/members/preview-import`, data, {
        signal: controller.signal, timeout: 120_000, headers: { 'Content-Type': 'multipart/form-data' },
      });
      if (!controller.signal.aborted) setReport(response.data);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const excluded = new Set([...selected, ...existing]);
  const additions = report?.matched.filter(row => !excluded.has(row.id)) ?? [];
  return (
    <div className="flex min-w-0 flex-col items-start gap-2 border-t border-border pt-3 text-xs">
      <label className="flex w-full min-w-0 flex-col gap-2 font-medium">
        {labels.csv}
        <input className="w-full min-w-0 file:me-3 file:min-h-11 file:rounded-xl file:bg-muted file:px-3"
          type="file" accept=".csv,text/csv" disabled={loading}
          onChange={event => { setFile(event.target.files?.[0]); setError(false); setReport(undefined); }} />
      </label>
      {error && <p role="alert" className="text-destructive">{labels.invalid}</p>}
      {!report && <button type="button" className={button} disabled={!file || loading} onClick={preview}>
        {loading ? labels.loading : labels.preview}
      </button>}
      {report && <>
        <p role="status" className="font-semibold">{labels.matched} · {report.matched.length}</p>
        <ul className="max-h-52 w-full overflow-y-auto wrap-anywhere">
          {report.errors.map(({ row, reason }) => <li key={row} className="py-1 font-medium text-destructive">
            {labels.row} {row} · {labels.reasons[reason]}
          </li>)}
          {report.matched.map(student => <li key={student.id} className="py-1">
            <bdi>{student.full_name}</bdi> · <bdi>{student.email}</bdi>
            {withdrawn?.has(student.id) && <> · {labels.previouslyWithdrawn}</>}
          </li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={!additions.length} onClick={() => {
            onChange([...new Set([...selected, ...additions.map(row => row.id)])]);
            setReport(undefined);
          }}>{labels.add} ({additions.length})</button>
          <button type="button" className={button} onClick={() => setReport(undefined)}>{t.ui.close}</button>
        </div>
      </>}
    </div>
  );
}
