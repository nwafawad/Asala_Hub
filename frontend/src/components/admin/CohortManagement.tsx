'use client';

import React, { useEffect, useState } from 'react';
import { ArrowRight, Plus, UsersRound } from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import { api } from '@/lib/api';
import { generateUUID } from '@/lib/uuid';
import { Modal } from '@/components/ui/Modal';
import { PlacementPicker, type Course } from './PlacementPicker';

type Life = 'active' | 'archived' | 'draft';
type Status = 'active' | 'suspended' | 'completed' | 'withdrawn';
type Group = { id: string; code: string; name: string; term: string; program: string; revision: number; status: Life };
type Student = { id: string; full_name: string; email: string };
type Member = Student & { status: Status; account_status: string };
type Impact = { gained: number; lost: number; retained: number };
type Review = Impact & {
  unplaced: number; students: (Impact & {id: string; name: string; unplaced: boolean})[];
  review_token: string;
};
type Action = {
  status?: Life; member_ids?: string[]; member_status?: Status;
  enable_courses?: string[]; disable_courses?: string[]; transfer_to?: string;
};
type Confirmation = {
  impact: Review; operation_id: string; change: Action & {cohort_id: string; revision: number}; label: string; items?: Course[];
};
const groupLabel = (g?: Group) => g ? [g.code, g.name, g.term].filter(Boolean).join(' · ') : '';
const input = 'min-w-0 w-full min-h-11 rounded-xl bg-background border border-border px-3 py-2 text-base sm:text-sm';
const button = 'rounded-xl min-h-11 px-4 py-2 text-sm font-semibold border border-border hover:bg-muted disabled:opacity-50';
const primary = 'rounded-xl min-h-11 px-4 py-2 text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50';
const surface = 'rounded-2xl border border-border bg-card p-4 sm:p-6 space-y-4 min-w-0';

async function readPages<T>(path: string, signal: AbortSignal) {
  const rows: T[] = [];
  while (!signal.aborted) {
    const { data } = await api.get<T[]>(path, { params: { skip: rows.length, limit: 100 }, signal });
    rows.push(...data);
    if (data.length < 100) break;
  }
  return rows;
}

export function CohortManagement({ imported = [], onImportedClear }: {
  imported?: Student[]; onImportedClear?: () => void;
}) {
  const { t } = useI18n();
  const p = t.placement;
  const [groups, setGroups] = useState<Group[]>([]);
  const [chosen, setChosen] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [editor, setEditor] = useState<Group | 'new'>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState('');
  const group = groups.find(g => g.id === chosen);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setLoading(true);
    setError('');
    Promise.all([readPages<Group>('/admin/cohorts', signal), api.get('/admin/cohort-mode', { signal })])
      .then(([rows, response]) => {
        if (signal.aborted) return;
        setGroups(rows);
        setMode(response.data.mode);
        setChosen(current => rows.some(g => g.id === current) ? current : rows[0]?.id ?? '');
      }).catch(() => { if (!signal.aborted) setError(t.ui.loadFailed); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refresh, t.ui.loadFailed]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || busy) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try {
      const { data } = editor === 'new' ? await api.post<Group>('/admin/cohorts', values)
        : await api.patch<Group>('/admin/cohorts/' + editor.id, { ...values, revision: editor.revision });
      setChosen(data.id);
      setEditor(undefined);
      setRefresh(n => n + 1);
    } catch { setError(p.detailError); }
    finally { setBusy(false); }
  }
  const fields = ['name', 'code', 'term', 'program'] as const;
  return <div className="mx-auto max-w-5xl space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="font-heading text-2xl font-bold">{p.tab}</h2>
        <p className="text-sm text-muted-foreground">{mode === 'prepare' ? p.prepare : p.subtitle}</p></div>
      <button className={primary + ' flex items-center gap-2'} onClick={() => setEditor('new')}>
        <Plus aria-hidden size={17}/>{p.create}
      </button>
    </div>
    {imported.length > 0 && <div className={surface}>
      <p>{p.imported} · {imported.length}</p>
      <button className={button} onClick={onImportedClear}>{p.dismiss}</button>
    </div>}
    {loading ? <p role="status">{p.loading}</p> : error && !editor ?
      <div role="alert">{error} <button className={button} onClick={() => setRefresh(n => n + 1)}>{t.ui.retry}</button></div>
      : !group ? <p className={surface}>{p.empty}</p> :
      <>
        <div className={surface}>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex-1 min-w-0 basis-56 text-sm font-medium space-y-1">{p.selectGroup}
              <select value={chosen} className={input} onChange={e => setChosen(e.target.value)}>
                {groups.map(g => <option value={g.id} key={g.id}>{g.code} · {g.name} · {g.term} · {p[g.status]}</option>)}
              </select>
            </label>
            <button className={button} onClick={() => setEditor(group)}>{p.edit}</button>
          </div>
          <p className="text-sm wrap-anywhere">{[group.program, group.term, p[group.status]].filter(Boolean).join(' · ')}</p>
        </div>
        <Placement key={group.id + ':' + group.revision} group={group} groups={groups} imported={imported}
          reload={() => setRefresh(n => n + 1)} clear={onImportedClear} />
      </>}
    <Modal isOpen={!!editor} title={editor === 'new' ? p.create : p.edit} onClose={() => {
      if (!busy) { setError(''); setEditor(undefined); }
    }}>
      {editor && <form className="space-y-3" onSubmit={save}>
        {fields.map(key => <label key={key} className="block text-sm">{p[key]}
          <input className={input} name={key} required={key !== 'program'}
            defaultValue={editor === 'new' ? '' : editor[key]}
            maxLength={{ code: 40, name: 150, term: 80, program: 120 }[key]} />
        </label>)}
        {error && <p role="alert">{error}</p>}
        <button disabled={busy} className={primary}>{p.save}</button>
      </form>}
    </Modal>
  </div>;
}

function Placement({ group, groups, reload, imported, clear }: {
  group: Group; groups: Group[]; reload: () => void; imported: Student[]; clear?: () => void;
}) {
  const { t } = useI18n();
  const p = t.placement;
  const [members, setMembers] = useState<Member[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [ready, setReady] = useState(false);
  const [picker, setPicker] = useState<'students' | 'courses'>();
  const [selected, setSelected] = useState<string[]>([]);
  const [marked, setMarked] = useState<string[]>([]);
  const [remove, setRemove] = useState<string[]>([]);
  const [destination, setDestination] = useState('');
  const [status, setStatus] = useState<Status | 'transfer'>('suspended');
  const [review, setReview] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Record<string, Course>>({});
  const active = members.filter(m => m.status === 'active' && m.account_status === 'active');
  const archived = group.status === 'archived';
  const existing = new Set<string>();
  const withdrawn = new Set<string>();
  for (const member of members) {
    if (member.status === 'withdrawn') withdrawn.add(member.id);
    else existing.add(member.id);
  }
  const newIds = imported.map(s => s.id).filter(id => !existing.has(id));
  const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id];
  const list = members.filter(m => (m.full_name + ' ' + m.email).toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    const controller = new AbortController();
    const base = '/admin/cohorts/' + group.id;
    Promise.all([readPages<Member>(base + '/members', controller.signal),
      readPages<Course>(base + '/courses', controller.signal)])
      .then(([people, subjects]) => {
        if (controller.signal.aborted) return;
        setMembers(people);
        setCourses(subjects);
        setReady(true);
      }).catch(() => { if (!controller.signal.aborted) setError(t.ui.loadFailed); });
    return () => controller.abort();
  }, [group.id, t.ui.loadFailed]);

  async function preview(action: Action, label: string) {
    if (busy) return;
    setError('');
    setBusy(true);
    const known = new Map([...Object.values(picked), ...courses].map(c => [c.id, c]));
    const ids = action.enable_courses ?? action.disable_courses;
    const items = ids?.map(id => known.get(id) ?? { id, title: '', educator_name: '' });
    try {
      const change = { ...action, cohort_id: group.id, revision: group.revision };
      const { data } = await api.post<Review>('/admin/cohort-changes/preview', change);
      setReview({ change, impact: data, label, items, operation_id: generateUUID() });
    } catch { setError(p.previewError); }
    finally { setBusy(false); }
  }
  async function apply() {
    if (!review || busy) return;
    setBusy(true);
    setError('');
    try {
      await api.post('/admin/cohort-changes/apply', { change: review.change,
        operation_id: review.operation_id, review_token: review.impact.review_token });
      if (newIds.length && newIds.every(id => review.change.member_ids?.includes(id))) clear?.();
      reload();
    } catch { setError(p.applyError); }
    finally { setBusy(false); }
  }

  const alerts = error && <div role="alert" className="text-sm text-destructive">{error}
    <button onClick={reload} className={button + ' ms-2'}>{p.reload}</button></div>;
  if (!ready) return alerts || <p role="status">{p.loading}</p>;
  return <>
    <fieldset disabled={busy} className="min-w-0 space-y-5">
      <div className={surface}>
        <div className="flex flex-wrap gap-3 items-center justify-between">
          <span className="inline-flex items-center gap-2 text-sm font-semibold"><UsersRound size={18} aria-hidden/>
            {active.length} {p.activeStudents} · {courses.length} {p.courseCount}</span>
          {group.status === 'active' ?
            <button className={button} onClick={() => preview({ status:'archived' },p.archive)}>{p.archive}</button> :
            <button className={primary} disabled={!archived && (!active.length || !courses.length)}
              onClick={() => archived ? preview({ status:'draft' },p.restoreDraft) : preview({ status:'active' },p.activate)}>{archived ? p.restoreDraft : p.activate}</button>}
        </div>
        <dl aria-label={t.placementReport.memberships} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {(['suspended', 'withdrawn', 'completed'] as const).map(status => (
            <div key={status} className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 p-3 text-sm">
              <dt>{p[status]}</dt>
              <dd className="font-semibold tabular-nums">{members.filter(m => m.status === status).length}</dd>
            </div>
          ))}
          <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 p-3 text-sm">
            <dt>{t.placementReport.paused}</dt>
            <dd className="font-semibold tabular-nums">
              {members.filter(m => m.status === 'active' && m.account_status === 'suspended').length}
            </dd>
          </div>
        </dl>
        {group.status !== 'active' && <p className="text-sm text-muted-foreground">{p.draftHelp}</p>}
        {!archived && <div className="flex gap-2 flex-wrap">
          {(['students','courses'] as const).map(k =>
            <button key={k} className={button} aria-pressed={picker === k}
              onClick={() => { setSelected([]); setPicker(picker === k ? undefined : k); setError(''); }}>
              {k === 'students' ? p.addStudents : p.assignCourses}
            </button>)}
          {newIds.length > 0 && <button className={button}
            onClick={() => preview({ member_ids: newIds },p.placeCreated)}>{p.placeCreated} ({newIds.length})</button>}
        </div>}
        {picker && <div className="space-y-3">
          <PlacementPicker key={picker} kind={picker} cohortId={group.id} selected={selected}
            onChange={setSelected} existing={picker === 'students' ? [...existing] : courses.map(c => c.id)}
            withdrawn={picker === 'students' ? withdrawn : undefined}
            onPick={course => setPicked(known => ({ ...known, [course.id]: course }))}/>
          <button className={primary} disabled={!selected.length} onClick={() => picker === 'students'
            ? preview({ member_ids:selected, member_status:'active' },p.addStudents) : preview({ enable_courses:selected },p.assignCourses)}>
            {p.review} ({selected.length})
          </button>
        </div>}
        {!review && alerts}
      </div>
      <section className={surface}>
        <h3 className="font-semibold">{p.assigned}</h3>
        {!courses.length && <p className="text-sm text-muted-foreground">{p.noCourses}</p>}
        {courses.map(c => <label key={c.id} className="flex min-h-11 gap-3 items-center text-sm wrap-anywhere">
          {!archived && <input type="checkbox" checked={remove.includes(c.id)} onChange={() => setRemove(toggle(remove,c.id))}/>}
          {c.title} · {c.educator_name}
        </label>)}
        {remove.length > 0 && <button className={button} onClick={() => preview({disable_courses:remove},p.unlink)}>
          {p.unlink} ({remove.length})</button>}
      </section>
      <section className={surface}>
        <h3 className="font-semibold">{p.members} · {members.length}</h3>
        <input className={input} type="search" value={query} onChange={e=>setQuery(e.target.value)}
          placeholder={p.findMember} aria-label={p.findMember}/>
        {!list.length && <p className="text-sm text-muted-foreground">{p.none}</p>}
        <div className="max-h-96 overflow-auto divide-y divide-border">
          {list.map(m => <label key={m.id} className="flex items-center gap-3 py-3 text-sm wrap-anywhere">
            {!archived && <input type="checkbox" checked={marked.includes(m.id)} onChange={()=>setMarked(toggle(marked,m.id))}/>}
            <span className="flex-1 min-w-0">{m.full_name}<span dir="ltr" className="block text-xs text-muted-foreground">{m.email}</span></span>
            <span>{p[m.status]}{m.account_status !== 'active' && ' · ' + p.accountSuspended}</span>
          </label>)}
        </div>
        {marked.length > 0 && <div className="space-y-3">
          <select className={input} aria-label={p.newStatus} value={status}
            onChange={e=>setStatus(e.target.value as typeof status)}>
            {(['active','suspended','withdrawn','completed','transfer'] as const).map(key =>
              <option key={key} value={key} disabled={key === 'transfer' && group.status !== 'active'}>{p[key]}</option>)}
          </select>
          {status === 'transfer' && <select className={input} value={destination}
            aria-label={p.destination} onChange={e=>setDestination(e.target.value)}>
            <option value="">{p.destination}</option>
            {groups.filter(g=>g.id !== group.id && g.status === 'active').map(g =>
              <option key={g.id} value={g.id}>{groupLabel(g)}</option>)}
          </select>}
          <button className={button} disabled={status === 'transfer' && !destination}
            onClick={() => status === 'transfer' ? preview({member_ids:marked,transfer_to:destination},
              p.transfer + ' · ' + groupLabel(groups.find(g=>g.id===destination)))
              : preview({member_ids:marked,member_status:status},p[status])}>{p.review} ({marked.length})</button>
        </div>}
      </section>
    </fieldset>
    <Modal isOpen={!!review} title={p.review} onClose={()=>{if(!busy){setReview(undefined);setError('');}}}>
      {review && <div className="space-y-4 text-sm">
        <p className="font-semibold wrap-anywhere"><bdi>{groupLabel(group)}</bdi> · <bdi>{review.label}</bdi></p>
        {review.items && <section aria-label={p.assigned} className="space-y-1">
          <p className="font-semibold">{review.items.length} {p.courseCount}</p>
          <ul className="max-h-48 overflow-auto divide-y divide-border">{review.items.map(c =>
            <li key={c.id} className="py-1 wrap-anywhere"><bdi className="font-medium">{c.title}</bdi>
              {c.educator_name && <> · <bdi>{c.educator_name}</bdi></>} · <bdi dir="ltr">{c.id.slice(0, 8)}</bdi></li>)}</ul>
        </section>}
        <p>{p.impact}</p>
        <dl className="grid grid-cols-2 gap-2">{(['gained','lost','retained','unplaced'] as const).map(k =>
          <div key={k} className="rounded-xl bg-muted p-3"><dt>{p[k]}</dt><dd className="font-bold text-xl">{review.impact[k]}</dd></div>)}</dl>
        <details><summary>{p.people} ({review.impact.students.length})</summary>
          <ul className="max-h-48 overflow-auto">{review.impact.students.map(s=>
            <li key={s.id} className="py-1 wrap-anywhere">{s.name} · {s.id.slice(0,8)} · +{s.gained} / −{s.lost} {s.unplaced && p.unplaced}</li>)}</ul>
        </details>
        {alerts}
        <button className={primary + ' flex gap-2 items-center'} disabled={busy} onClick={apply}>
          {p.confirm}<ArrowRight aria-hidden size={16} className="rtl:rotate-180"/></button>
      </div>}
    </Modal>
  </>;
}
