import { pages, rememberSubmissions, submissionPages } from './hydrationReads';
import { db, type CachedSubmission, type AsalaHubDatabase } from './db';
import { QUEUE_CHANGED, assertActive, openSubmission, protectSubmission } from './offline';
import { mapCourseReadToCached, mapModuleReadToCached, mapSubmissionReadToCached } from './mappers';
import type { CourseReadDTO, ModuleReadDTO, SubmissionReadDTO } from '@/types/api';
import { notifyStorageUpdated } from './events';

const requests = new WeakMap<AsalaHubDatabase, Promise<void>>();
const lastRefresh = new WeakMap<AsalaHubDatabase, number>();

// A grade can advance the revision without replacing the submitted work.
function receiptFor(old: CachedSubmission | undefined, fresh: CachedSubmission) {
  if (!old?.serverSeqNum || old.syncStatus !== 'synced' || fresh.syncStatus !== 'synced') return;
  // A same-revision read can include a server-side merge of this exact write.
  if (old.assignmentId !== fresh.assignmentId) return;
  if (old.version !== undefined && old.version === fresh.version) return old.serverSeqNum;
  const toUTC = (stamp: string) => Date.parse(/(Z|[+-]\d\d:\d\d)$/i.test(stamp) ? stamp : stamp + 'Z');
  if (old.content !== fresh.content ||
      toUTC(old.submittedAt) !== toUTC(fresh.submittedAt)) return;
  const before = old.attachments ?? [];
  const after = fresh.attachments ?? [];
  if (before.length !== after.length) return;
  for (const [i, file] of before.entries()) {
    const other = after[i];
    if (file.name !== other.name || file.type !== other.type || file.size !== other.size ||
        !file.arrayBuffer || !other.arrayBuffer || file.arrayBuffer.byteLength !== other.arrayBuffer.byteLength) return;
    const a = new Uint8Array(file.arrayBuffer), b = new Uint8Array(other.arrayBuffer);
    for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) return;
  }
  return old.serverSeqNum;
}

async function pull(store: AsalaHubDatabase, gradesOnly: boolean) {
  const startId = (await store.transactionLogs.orderBy('id').last())?.id ?? 0;
  const dirty = new Set<string>();
  const staleGrades = new Set<string>();
  const conflicts = new Set<string>();
  const replaceable = (existing: CachedSubmission, incoming: Pick<CachedSubmission, 'version' | 'syncStatus'>) => {
    if ((existing.version ?? 1) > (incoming.version ?? 1)) return false;
    if (existing.syncStatus === 'synced') return true;
    if (existing.syncStatus !== 'failed') return false;
    if (!existing.pendingId || staleGrades.has(existing.pendingId)) return true;
    // An admin resolution increments the version. Preserve the rejected
    // encrypted payload for recovery and never overwrite a draft in progress.
    return conflicts.has(existing.pendingId) && incoming.syncStatus === 'synced' &&
      (incoming.version ?? 1) > (existing.version ?? 1);
  };
  const collect = async () => {
    await store.transactionLogs.where('status').anyOf(['pending', 'failed']).or('id').above(startId)
      .each(log => {
        if (log.action === 'GRADE_ASSIGNMENT' && log.status === 'failed' && log.errorMessage === 'stale_grade') {
          staleGrades.add(log.offlineId);
        } else if (log.status === 'failed' && ['version_conflict', 'graded'].includes(log.errorMessage ?? '')) {
          conflicts.add(log.offlineId);
        } else {
          dirty.add(log.entityId);
        }
      });
  };
  await collect();
  const courses = gradesOnly ? [] : await pages<CourseReadDTO>(store, '/courses/', 100).catch(() => []);
  const modules: ModuleReadDTO[] = [];
  for (let i = 0; i < courses.length; i += 5) {
    const group = await Promise.all(courses.slice(i, i + 5).map(course =>
      pages<ModuleReadDTO>(store, '/courses/' + course.id + '/modules/full', 100).catch(() => [])));
    modules.push(...group.flat());
  }
  const submissions = await submissionPages(store, gradesOnly, dirty, replaceable).catch(() => []);
  if (gradesOnly && !submissions.length) return;
  assertActive(store);
  // Do asynchronous cryptography outside IndexedDB's transaction lifetime.
  const rows: { row: CachedSubmission; dto: SubmissionReadDTO }[] = [];
  for (const dto of submissions) {
    const row = await store.cachedSubmissions.get(dto.id);
    const fresh = mapSubmissionReadToCached(dto);
    if (row && !replaceable(row, fresh)) continue;
    const old = row && await openSubmission(row);
    const encrypted = await protectSubmission({ ...fresh, draftHistory: old?.draftHistory,
      deviceConflictDrafts: old?.deviceConflictDrafts,
      serverSeqNum: receiptFor(old, fresh) });
    rows.push({ row: encrypted, dto });
  }
  assertActive(store);
  let queueChanged = false;
  const applied: SubmissionReadDTO[] = [];
  await store.transaction('rw', [store.cachedCourses, store.cachedModules, store.cachedSubmissions,
    store.transactionLogs], async () => {
    await collect();
    for (const dto of courses) {
      if (dirty.has(dto.id)) continue;
      const old = await store.cachedCourses.get(dto.id);
      const fresh = mapCourseReadToCached(dto);
      await store.cachedCourses.put({ ...fresh, code: old?.code ?? fresh.code,
        moduleCount: modules.filter(m => m.course_id === dto.id).length || old?.moduleCount || 0,
        isCachedOffline: old?.isCachedOffline ?? true, sizeMb: old?.sizeMb ?? fresh.sizeMb });
    }
    for (const dto of modules) {
      if (dirty.has(dto.id)) continue;
      const old = await store.cachedModules.get(dto.id);
      const fresh = mapModuleReadToCached(dto);
      await store.cachedModules.put({ ...fresh, isCachedOffline: old?.isCachedOffline ?? true,
        isCompleted: old?.isCompleted, userNotes: old?.userNotes, audioArrayBuffer: old?.audioArrayBuffer,
        attachmentFile: old?.attachmentFile, videoOfflineText: fresh.videoOfflineText ?? old?.videoOfflineText });
    }
    for (const { row, dto } of rows) {
      const old = await store.cachedSubmissions.get(row.id);
      if (dirty.has(row.id) || (old && !replaceable(old, row))) continue;
      if (old?.pendingId && conflicts.has(old.pendingId)) {
        await store.transactionLogs.where('offlineId').equals(old.pendingId)
          .filter(log => log.status === 'failed').modify({ status: 'superseded' });
        queueChanged = true;
      }
      await store.cachedSubmissions.put(row);
      applied.push(dto);
    }
  });
  rememberSubmissions(store, applied);
  if (store === db && queueChanged) window.dispatchEvent(new Event(QUEUE_CHANGED));
  if (store === db && (applied.length || modules.length || courses.length)) notifyStorageUpdated();
}

export async function rehydrateStorage(force = false, gradesOnly = false) {
  const store = db;
  if (!store.ownerId || typeof window === 'undefined' || !navigator.onLine) return;
  const running = requests.get(store);
  if (running) return running;
  if (!force && !gradesOnly && Date.now() - (lastRefresh.get(store) ?? 0) < 10000) return;
  const task = pull(store, gradesOnly).catch(() => {
    // Keep the current offline copy on transport, session or decryption failure.
  }).finally(() => {
    if (!gradesOnly) lastRefresh.set(store, Date.now());
    requests.delete(store);
  });
  requests.set(store, task);
  return task;
}
