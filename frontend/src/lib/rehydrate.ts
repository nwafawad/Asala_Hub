import { assertCourseAccessCurrent, readCourseAccess, readModuleState } from './courseAccess';
import { pages, rememberSubmissions, submissionPages } from './hydrationReads';
import { db, type CachedSubmission, type AsalaHubDatabase, type TransactionLogItem } from './db';
import { QUEUE_CHANGED, assertActive, openSubmission, protectSubmission } from './offline';
import { mapCourseReadToCached, mapModuleReadToCached, mapSubmissionReadToCached } from './mappers';
import type { CourseReadDTO, ModuleReadDTO, SubmissionReadDTO } from '@/types/api';
import { notifyStorageUpdated } from './events';

const requests = new WeakMap<AsalaHubDatabase, Promise<void>>();
const unfinished = new WeakSet<AsalaHubDatabase>();
export function catalogIncomplete(store: AsalaHubDatabase) {
  return unfinished.has(store);
}

const lastRefresh = new WeakMap<AsalaHubDatabase, number>();

// Whether every line of the earlier text is still in the later text.
function represented(earlier: string, later: string) {
  const kept = new Set(later.split(/\r?\n/));
  return earlier.split(/\r?\n/).every(line => !line || kept.has(line));
}

// A receipt describes one accepted answer. A grade can advance the revision without replacing it.
function receiptFor(old: CachedSubmission | undefined, fresh: CachedSubmission, acknowledged?: number,
  answerSequence?: number | null) {
  if (!old?.serverSeqNum || old.syncStatus !== 'synced' || fresh.syncStatus !== 'synced') return;
  // A same-revision read can include a server-side merge of this exact write.
  if (old.assignmentId !== fresh.assignmentId ||
      (old.assessmentGeneration ?? 0) !== (fresh.assessmentGeneration ?? 0)) return;
  // The server names the transaction behind the current answer. A reviewer's
  // replacement, a merge or another device's edit never carries this receipt.
  if (typeof answerSequence === 'number') return answerSequence === old.serverSeqNum ? old.serverSeqNum : undefined;
  // Older servers name no sequence. Infer the answer from revisions and text.
  if (acknowledged !== undefined && acknowledged === fresh.version) return old.serverSeqNum;
  // On legacy responses a rapid grade may follow an unseen merge. Check
  // the submitted lines, time and files before retaining a receipt.
  const gradedMerge = acknowledged !== undefined && acknowledged !== old.version &&
    fresh.version === acknowledged + 1 && fresh.score != null && represented(old.content, fresh.content);
  const toUTC = (stamp: string) => Date.parse(/(Z|[+-]\d\d:\d\d)$/i.test(stamp) ? stamp : stamp + 'Z');
  if ((!gradedMerge && old.content !== fresh.content) ||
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
  const verifier = store.verifier;
  const startId = (await store.transactionLogs.orderBy('id').last())?.id ?? 0;
  const dirty = new Set<string>();
  const failures = new Map<string, Pick<TransactionLogItem, 'action' | 'errorMessage'> & { id: number }>();
  const replaceable = (existing: CachedSubmission, incoming: Pick<CachedSubmission, 'version' | 'syncStatus'>) => {
    if ((existing.version ?? 1) > (incoming.version ?? 1)) return false;
    if (existing.syncStatus === 'synced') return true;
    if (existing.syncStatus !== 'failed') return false;
    if (!existing.pendingId) return true;
    const failed = failures.get(existing.pendingId);
    if (!failed) return false;
    const grade = failed.action === 'GRADE_ASSIGNMENT';
    if (grade && failed.errorMessage === 'stale_grade') return true;
    // Wait for a newer resolved version before retiring conflicting answers
    // or grades rejected while an administrator was reviewing that conflict.
    return (grade || ['version_conflict', 'graded'].includes(failed.errorMessage ?? '')) &&
      incoming.syncStatus === 'synced' && (incoming.version ?? 1) > (existing.version ?? 1);
  };
  const collect = async () => {
    await store.transactionLogs.where('status').anyOf(['pending', 'failed']).or('id').above(startId)
      .each(log => {
        // Only the failure linked to the current snapshot governs replacement.
        // Older rejected attempts must not block a later resolution forever.
        if (log.status === 'failed' && log.entityType.toLowerCase() === 'submission' &&
            log.ownerId === store.ownerId && log.id && log.id <= startId) {
          failures.set(log.offlineId, { id: log.id, action: log.action, errorMessage: log.errorMessage });
        } else if (log.action !== 'COMPLETE_MODULE' && !['module_progress', 'quiz_attempt'].includes(log.entityType)) {
          // Activity logs never author teaching content. They must not prevent
          // a restored grant from downloading the lesson again.
          dirty.add(log.entityId);
        }
      });
  };
  await collect();
  const access = gradesOnly ? undefined : await readCourseAccess(store);
  const allowed = access?.mode === 'enforce' ? new Set(access.courses.map(course => course.id)) : undefined;
  let incomplete = false;
  const failedPage = () => { incomplete = true; return []; };
  const catalog = gradesOnly ? [] : await pages<CourseReadDTO>(store, '/courses/', 100).catch(failedPage);
  const courses = allowed ? catalog.filter(course => allowed.has(course.id)) : catalog;
  if (allowed && new Set(courses.map(c => c.id)).size !== allowed.size) incomplete = true;
  const modules: ModuleReadDTO[] = [];
  for (let i = 0; i < courses.length; i += 5) {
    const group = await Promise.all(courses.slice(i, i + 5).map(course =>
      pages<ModuleReadDTO>(store, '/courses/' + course.id + '/modules/full', 100).catch(failedPage)));
    modules.push(...group.flat().filter(m => !allowed || allowed.has(m.course_id)));
  }
  // A complete roster with only a partial submission list cannot establish
  // missing work. Mark the full pull for retry even if its courses arrived.
  const submissions = await submissionPages(store, gradesOnly, dirty, replaceable).catch(failedPage);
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
      serverSeqNum: receiptFor(old, fresh, row?.version, dto.answer_sequence) });
    rows.push({ row: encrypted, dto });
  }
  assertActive(store);
  const saved = modules.length ? await readModuleState(store, modules.map(m => m.id)) : undefined;
  assertActive(store);
  let queueChanged = false;
  const applied: SubmissionReadDTO[] = [];
  await store.transaction('rw', [store.cachedCourses, store.cachedModules, store.cachedSubmissions,
    store.transactionLogs, store.privateCache], async () => {
    if (store.verifier !== verifier) throw new Error('Account changed');
    if (!gradesOnly) await assertCourseAccessCurrent(store, access);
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
      const state = old ?? saved?.get(dto.id);
      await store.cachedModules.put({ ...fresh, isCachedOffline: old?.isCachedOffline ?? true,
        isCompleted: state?.isCompleted, userNotes: state?.userNotes, audioArrayBuffer: old?.audioArrayBuffer,
        attachmentFile: old?.attachmentFile, videoOfflineText: fresh.videoOfflineText ?? old?.videoOfflineText });
    }
    for (const { row, dto } of rows) {
      const old = await store.cachedSubmissions.get(row.id);
      if (dirty.has(row.id) || (old && !replaceable(old, row))) continue;
      const failure = old?.pendingId && failures.get(old.pendingId);
      if (failure) {
        await store.transactionLogs.where('entityId').equals(row.id)
          .filter(log => log.status === 'failed' && log.ownerId === store.ownerId &&
            log.action === failure.action && (log.id ?? 0) <= failure.id)
          .modify({ status: 'superseded' });
        queueChanged = true;
      }
      await store.cachedSubmissions.put(row);
      applied.push(dto);
    }
  });
  if (!gradesOnly && !incomplete) unfinished.delete(store);
  rememberSubmissions(store, applied);
  if (store === db && queueChanged) window.dispatchEvent(new Event(QUEUE_CHANGED));
  if (store === db && (incomplete || applied.length || modules.length || courses.length)) notifyStorageUpdated();
}

export async function rehydrateStorage(force = false, gradesOnly = false) {
  const store = db;
  if (!store.ownerId || typeof window === 'undefined' || !navigator.onLine) return;
  const running = requests.get(store);
  if (running) {
    if (!force || gradesOnly) return running;
    // A grant change must be followed by a full pull even when a previous
    // grade poll or a now-obsolete catalog request was already in flight.
    await running;
    if (store !== db || !navigator.onLine) return;
    const next = requests.get(store);
    if (next) return next;
  }
  if (!force && !gradesOnly && Date.now() - (lastRefresh.get(store) ?? 0) < 10000) return;
  if (!gradesOnly) unfinished.add(store);
  const task = pull(store, gradesOnly).catch(() => {
    // Keep the current offline copy on transport, session or decryption failure.
  }).finally(() => {
    if (!gradesOnly) lastRefresh.set(store, Date.now());
    requests.delete(store);
  });
  requests.set(store, task);
  return task;
}
