'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { useI18n } from '@/context/I18nContext';
import { useStorageUpdateListener } from '@/hooks/useStorageUpdateListener';
import { pending, reviewCopies } from '@/lib/passwordRecovery';
import { base64ToUint8Array } from '@/lib/crypto';
import { db, type AttachmentFile, type CachedSubmission } from '@/lib/db';
import { assertActive, canPrintReceipt, hasConfirmedGrade, openSubmission, unseal } from '@/lib/offline';
import type { SubmissionFileDTO } from '@/types/api';

const filters = ['all', 'draft', 'pending', 'synced', 'failed'] as const;

export async function readWorkHistory(store = db) {
  assertActive(store);
  const [rows, queue, recovered] = await store.transaction('r', store.cachedSubmissions, store.transactionLogs,
    store.privateCache, () =>
    Promise.all([
      store.cachedSubmissions.toArray(),
      store.transactionLogs.where('status').anyOf('failed', 'pending')
        .filter(log => log.ownerId === store.ownerId && log.entityType.toLowerCase() === 'submission').toArray(),
      reviewCopies(store),
    ]));
  const records: CachedSubmission[] = [];
  const notes: string[] = [];
  let incomplete = false;
  for (const row of rows) {
    try {
      records.push(await openSubmission(row));
    } catch {
      incomplete = true;
    }
  }
  const reviewIds = new Set<string>();
  for (const work of recovered) {
    if (!pending(work)) continue;
    if (work.kind === 'cache' && work.row.id.startsWith('module-state:')) {
      try {
        const state = await unseal<{ userNotes?: string }>(work.row.sealed);
        if (state.userNotes) notes.push(state.userNotes);
      } catch { incomplete = true; }
    } else if (work.kind === 'submission') {
      try {
        const snapshot = await openSubmission(work.row);
        records.push({ ...snapshot, id: 'recovered-' + work.id, syncStatus: 'draft' });
      } catch { incomplete = true; }
    } else if (work.kind === 'log' && work.row.ownerId === store.ownerId && work.row.action === 'CREATE_SUBMISSION') {
      queue.push(work.row);
      reviewIds.add(work.row.offlineId);
    }
  }
  // A newer draft can replace the current editor snapshot while an earlier
  // attempt is still pending or blocked. Keep that exact upload accessible.
  const represented = new Set(records.map(r => r.pendingId));
  for (const log of queue) {
    if (represented.has(log.offlineId)) continue;
    try {
      const data = await unseal<{assignment_id: string; content: string; attachments?: SubmissionFileDTO[]}>(log.payload.sealed);
      if (typeof data.content !== 'string') continue;
      const title = records.find(r => r.id === log.entityId)?.assignmentTitle;
      records.push({
        id: log.offlineId, assignmentId: data.assignment_id, assignmentTitle: title ?? '',
        studentName: '', content: data.content, submittedAt: log.timestamp,
        pendingId: log.offlineId, syncStatus: reviewIds.has(log.offlineId) ? 'draft' : log.status === 'pending' ? 'pending' : 'failed',
        attachments: data.attachments?.map(f => ({ name: f.name, size: f.size, type: f.type,
          arrayBuffer: base64ToUint8Array(f.data).buffer })),
      });
    } catch {
      incomplete = true;
    }
  }
  assertActive(store);
  records.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  return { records, notes, incomplete };
}

function saveFile(file: AttachmentFile) {
  const bytes = file.arrayBuffer ?? (file.dataUrl && base64ToUint8Array(file.dataUrl.split(',')[1]).buffer);
  if (!bytes) return;
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function MyWork({ onReview }: { onReview: () => void }) {
  const { t, language } = useI18n();
  const copy = t.myWork;
  const [filter, setFilter] = useState<typeof filters[number]>('all');
  const [history, setHistory] = useState<Awaited<ReturnType<typeof readWorkHistory>>>();
  const epoch = useRef(0);
  const load = useCallback(async () => {
    const store = db;
    const ticket = ++epoch.current;
    const result = await readWorkHistory(store).catch(() => ({ records: [], notes: [], incomplete: true }));
    if (store === db && ticket === epoch.current) setHistory(result);
  }, []);
  useEffect(() => {
    void load();
    return () => { epoch.current++; };
  }, [load]);
  useStorageUpdateListener(load);
  const visible = history?.records.filter(item => filter === 'all' || item.syncStatus === filter);
  return <section className="mx-auto grid max-w-4xl min-w-0 gap-4">
    <h1 className="text-2xl font-semibold">{copy.title}</h1>
    <p className="text-sm text-muted-foreground">{copy.intro}</p>
    <label className="flex min-w-0 flex-wrap items-center gap-3 text-sm">
      {copy.view}
      <select value={filter} onChange={event => setFilter(event.target.value as typeof filter)}
        className="min-h-11 max-w-full rounded-xl border border-border bg-card px-3">
        {filters.map(key => <option key={key} value={key}>{copy[key]}</option>)}
      </select>
    </label>
    {!!history?.notes.length && <details className="rounded-2xl border border-border bg-card p-4 text-sm">
      <summary className="cursor-pointer">{copy.recoveredNotes}</summary>
      {history.notes.map((note, i) => <p key={i} dir="auto" className="whitespace-pre-wrap py-2">{note}</p>)}
    </details>}
    {history?.incomplete && <p role="alert">{copy.unavailable}</p>}
    {!history ? <p role="status">{copy.loading}</p> : visible?.length === 0 && !history.incomplete &&
      <p role="status">{history.records.length ? copy.missing : copy.empty}</p>}
    {visible?.map(item => <details key={item.id} className="min-w-0 rounded-2xl border border-border bg-card p-4 text-sm [overflow-wrap:anywhere]">
      <summary className="cursor-pointer">
        <strong>{item.assignmentTitle || copy.queuedCopy}</strong>
        <span className="ms-2 text-muted-foreground">{copy[item.syncStatus]}</span>
        <time className="mt-1 block text-xs text-muted-foreground" dateTime={item.submittedAt}>
          {new Date(item.submittedAt).toLocaleDateString(language)}
        </time>
      </summary>
      <div className="mt-4 grid min-w-0 gap-3 border-t border-border pt-3">
        {item.syncStatus === 'failed' && <div>
          <p>{copy.review}</p>
          <button type="button" className="min-h-11 font-medium text-primary underline" onClick={onReview}>{t.nav.syncQueue}</button>
        </div>}
        {item.content && <p dir="auto" className="whitespace-pre-wrap">{item.content}</p>}
        {item.attachments?.map((file, index) => <button type="button" key={index} onClick={() => saveFile(file)}
          className="flex min-h-11 items-center gap-2 text-start text-primary underline">
          <Download size={16} aria-hidden="true" className="shrink-0" />{copy.file} · {file.name}
        </button>)}
        {canPrintReceipt(item) && <p>{copy.receipt} <bdi>{item.serverSeqNum}</bdi></p>}
        {hasConfirmedGrade(item) && <p>{copy.grade} <bdi>{item.score}%</bdi></p>}
        {item.syncStatus === 'synced' && item.feedback && <div>
          <strong>{copy.feedback}</strong><p dir="auto" className="whitespace-pre-wrap">{item.feedback}</p>
        </div>}
        {!!(item.draftHistory?.length || item.deviceConflictDrafts?.length) && <details>
          <summary className="cursor-pointer">{copy.history}</summary>
          {[...item.draftHistory ?? [], ...item.deviceConflictDrafts ?? []].map((draft, i) =>
            <p key={i} dir="auto" className="whitespace-pre-wrap border-t border-border py-2">{draft.content}</p>)}
        </details>}
      </div>
    </details>)}
  </section>;
}
