import { holdStray, holdUnreadable } from './passwordRecovery';
import { waitForCrypto, type AsalaHubDatabase, type TransactionLogItem, db } from './db';
import { api } from './api';
import { assertCourseAccessCurrent } from './courseAccess';
import { verifyEnrollmentRetry, type EnrollmentReview, type RecoveryBlock } from './enrollmentRecovery';
import { assertActive, seal, unseal, QUEUE_CHANGED } from './offline';
import { notifyStorageUpdated } from './events';
import { forgetSubmission } from './hydrationReads';
import { compressGzipStream } from './compress';
import { type SyncTransactionResultDTO, type SubmissionFileDTO } from '@/types/api';
import { classifyFailure, serverIsBehind, statusFailure, type SyncFailure } from './syncErrors';

type Entry = TransactionLogItem & { id: number };
type Payload = Record<string, unknown>;
type Outcome = SyncTransactionResultDTO | undefined;

export async function nextDue(store: AsalaHubDatabase) {
  if (!await store.currentVerifier()) return;
  return (await store.transactionLogs.where('[status+nextRetryAt]')
    .between(['pending', ''], ['pending', '\uffff']).first())?.nextRetryAt;
}

export async function retryItem(store: AsalaHubDatabase, item: TransactionLogItem,
  review?: EnrollmentReview): Promise<RecoveryBlock | undefined> {
  assertActive(store);
  if (!item.id || item.ownerId !== store.ownerId) return 'enrollment_changed';
  if (review && (review.log.offlineId !== item.offlineId || review.log.ownerId !== store.ownerId))
    return 'enrollment_changed';
  const proof = review && await verifyEnrollmentRetry(store, review);
  if (typeof proof === 'string') return proof;
  assertActive(store);
  const blocked = await store.transaction('rw', [store.transactionLogs, store.cachedSubmissions,
    store.cachedModules, store.privateCache], async () => {
    const current = await store.transactionLogs.get(item.id!);
    if (!current || current.ownerId !== store.ownerId || current.offlineId !== item.offlineId ||
        current.status === 'synced' || current.status === 'superseded') return 'enrollment_changed';
    if (await holdUnreadable(store, { kind: 'log', row: current })) return 'enrollment_changed';
    const sub = await store.cachedSubmissions.get(current.entityId);
    // Inspect the persisted error, even when a stale queue view still says pending.
    if (current.errorMessage === 'enrollment_required') {
      if (!review || !proof) return 'enrollment_required';
      await assertCourseAccessCurrent(store, proof);
      const module = await store.cachedModules.get(review.moduleId);
      if (!module || module.courseId !== review.courseId ||
          (module.assessmentGeneration ?? 0) !== review.generation) return 'stale_assessment';
      if (current.status !== 'failed' || current.payload.sealed !== review.log.payload.sealed)
        return 'enrollment_changed';
      if (current.entityType.toLowerCase() === 'submission' &&
          (sub?.pendingId !== current.offlineId || sub.syncStatus !== 'failed' ||
           sub.assignmentId !== module.id || (sub.assessmentGeneration ?? 0) !== review.generation))
        return 'enrollment_changed';
      if (current.action === 'COMPLETE_MODULE' && module.isCompleted !== review.completed) return 'enrollment_changed';
    } else if (review) return 'enrollment_changed';
    await store.transactionLogs.update(item.id!, { status: 'pending', errorMessage: undefined,
      retryCount: 0, nextRetryAt: new Date().toISOString() });
    if (sub?.pendingId === current.offlineId) await store.cachedSubmissions.update(sub.id, { syncStatus: 'pending' });
  });
  if (blocked) return blocked;
  if (store === db) window.dispatchEvent(new Event(QUEUE_CHANGED));
}

function validReceipt(item: Entry, result: Outcome, payload: Payload) {
  if (result?.status !== 'accepted' || !Number.isSafeInteger(result.server_sequence) ||
      (result.server_sequence ?? 0) < 1) return false;
  if (item.entityType.toLowerCase() === 'submission' && (item.schemaVersion ?? 2) >= 3 &&
      (!Number.isSafeInteger(result.submission_version) || (result.submission_version ?? 0) < 1)) return false;
  const files = payload.attachments as SubmissionFileDTO[] | undefined;
  if (!files?.length) return true;
  return files.length === result.attachment_refs?.length &&
    files.every((file, i) => file.sha256 === result.attachment_refs?.[i]);
}

async function record(store: AsalaHubDatabase, item: Entry, payload: Payload, result?: Outcome,
  failure?: SyncFailure) {
  const accepted = validReceipt(item, result, payload);
  const unsupported = result?.status === 'unsupported_schema_version';
  // A refusal of the newest schema means the server is behind the app, not
  // that this work is obsolete. Keep it queued until the server catches up.
  const outdated = unsupported && serverIsBehind(item);
  const rejected = (unsupported && !outdated) ||
    (result?.status === 'rejected' && (!result.retryable || result.code === 'enrollment_required'));
  const errorMessage = outdated ? 'server_outdated' : unsupported ? 'upgrade' :
    result?.status === 'accepted' ? 'unconfirmed' : result ? result.code ?? result.status : failure ?? 'unconfirmed';
  const retries = (item.retryCount || 0) + 1;
  const status = accepted ? 'synced' : rejected ? 'failed' : 'pending';
  const delay = outdated ? 5 * 60000 + Math.random() * 30000
    : Math.min(60000, 2000 * 2 ** Math.min(5, retries - 1) + Math.random() * 500);
  const conflict = rejected && typeof result?.server_content === 'string'
    ? await seal(result.server_content) : undefined;
  assertActive(store);
  let matched = false;
  await store.transaction('rw', store.transactionLogs, store.cachedSubmissions, async () => {
    const current = await store.transactionLogs.get(item.id);
    if (current?.offlineId !== item.offlineId || current.payload.sealed !== item.payload.sealed || current.status !== 'pending') return;
    await store.transactionLogs.update(item.id, {
      status, serverSeqNum: accepted ? result!.server_sequence! : undefined,
      errorMessage: accepted ? undefined : errorMessage,
      nextRetryAt: status === 'pending' ? new Date(Date.now() + delay).toISOString() : undefined,
      retryCount: accepted ? 0 : retries,
    });
    if (accepted && item.action.startsWith('CREATE_') && ['module', 'assignment'].includes(item.entityType.toLowerCase())) {
      // A corrected replacement create retires the refused one, which stays visible until then.
      await store.transactionLogs.where('entityId').equals(item.entityId)
        .filter(log => log.status === 'failed' && log.errorMessage === 'invalid' &&
          (log.action === 'CREATE_MODULE' || log.action === 'CREATE_ASSIGNMENT') && (log.id ?? 0) < item.id)
        .modify({ status: 'superseded' });
    }
    if (item.entityType.toLowerCase() !== 'submission') return;
    const sub = await store.cachedSubmissions.get(item.entityId);
    if (sub?.pendingId !== item.offlineId) return;
    matched = true;
    if (accepted) {
      // Retain rejected attempts for recovery, without replaying obsolete work.
      await store.transactionLogs.where('entityId').equals(sub.id)
        .filter(log => log.status === 'failed' && log.action === item.action && (log.id ?? 0) < item.id)
        .modify({ status: 'superseded' });
    }
    await store.cachedSubmissions.update(sub.id, {
      syncStatus: status, encryptedConflict: conflict,
      serverSeqNum: accepted ? result!.server_sequence! : sub.serverSeqNum,
      pendingId: accepted ? undefined : item.offlineId,
      version: accepted || conflict ? result?.submission_version ?? sub.version : sub.version,
    });
  });
  if (matched && accepted) forgetSubmission(store, item.entityId);
  if (matched && conflict && store === db) {
    window.dispatchEvent(new CustomEvent('asala:version-conflict', {
      detail: { entityId: item.entityId, code: result?.code },
    }));
  }
}

/**
 * Requeue changes that an out-of-date server refused as 'upgrade' before this
 * version of the app kept them pending. Skip any change that newer work for
 * the same item already follows, so obsolete edits are never replayed.
 */
async function reviveServerRefusals(store: AsalaHubDatabase) {
  await store.transaction('rw', [store.transactionLogs, store.cachedSubmissions, store.privateCache], async () => {
    const failed = await store.transactionLogs.where('status').equals('failed').primaryKeys();
    for (const id of failed) {
      const log = (await store.transactionLogs.get(id))!;
      if (log.errorMessage !== 'upgrade' || !serverIsBehind(log)) continue;
      if (await holdUnreadable(store, { kind: 'log', row: log })) continue;
      const newer = await store.transactionLogs.where('entityId').equals(log.entityId)
        .filter(other => (other.id ?? 0) > (log.id ?? 0) && other.status !== 'superseded').count();
      if (newer) continue;
      await store.transactionLogs.update(log.id!, { status: 'pending', errorMessage: 'server_outdated',
        retryCount: 0, nextRetryAt: new Date().toISOString() });
      const sub = await store.cachedSubmissions.get(log.entityId);
      if (sub?.pendingId === log.offlineId) await store.cachedSubmissions.update(sub.id, { syncStatus: 'pending' });
    }
  });
}

/** Sends one page of due changes. Resolves with the reason the attempt failed, if it did. */
async function sendPage(store: AsalaHubDatabase): Promise<SyncFailure | undefined> {
  assertActive(store);
  if (!await store.currentVerifier()) return;
  await reviveServerRefusals(store);
  assertActive(store);
  // Count only readable entries against both page limits. Move any late
  // ciphertext out of the due index in the same transaction that reads it.
  const rows: Entry[] = [];
  const decoded = new Map<string, Payload>();
  await store.transaction('rw', store.transactionLogs, store.privateCache, async () => {
    const ids = await store.transactionLogs.where('[status+nextRetryAt]')
      .between(['pending', ''], ['pending', new Date().toISOString()], true, true).primaryKeys();
    let bytes = 0;
    for (const id of ids) {
      const row = (await store.transactionLogs.get(id))!;
      let payload: Payload | undefined;
      if (row.ownerId === store.ownerId) {
        payload = await waitForCrypto(() => unseal<Payload>(row.payload.sealed).catch(() => undefined));
      }
      assertActive(store);
      if (!payload) {
        await holdStray(store, { kind: 'log', row });
        continue;
      }
      bytes += String(row.payload.sealed).length;
      if (rows.length && bytes > 2_000_000) break;
      decoded.set(row.offlineId, payload);
      rows.push(row as Entry);
      if (rows.length >= 50) break;
    }
  });
  if (!rows.length) return undefined;
  const signal = store.abort.signal;
  let results: SyncTransactionResultDTO[] = [];
  let failure: SyncFailure | undefined;
  try {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
    let check: Response;
    try {
      // The free hosting plan sleeps when idle. This request also wakes it.
      check = await fetch(base + '/health', { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
    } catch (error) {
      failure = classifyFailure(error, true);
      throw error;
    }
    if (!check.ok) {
      failure = statusFailure(check.status);
      throw new Error('Unavailable');
    }
    const body = { actor_id: store.ownerId, transactions: rows.map(i => ({
      transaction_id: i.offlineId, action: i.action, entity_id: i.entityId,
      entity_type: i.entityType.toLowerCase(), client_timestamp: i.timestamp,
      // Old account queues predate explicit create-only semantics. Never relabel their payloads as v3.
      schema_version: i.schemaVersion ?? 2, payload: decoded.get(i.offlineId),
    })) };
    if (body.transactions.length) {
      const gzip = await compressGzipStream(JSON.stringify(body));
      assertActive(store);
      if (!await store.currentVerifier()) return;
      assertActive(store);
      // A page can carry up to 2 MB, which needs longer than the default timeout on slow links.
      const response = await api.post('/sync', gzip ?? body, {
        signal, timeout: 60000,
        headers: gzip ? { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' } : {},
      });
      if (Array.isArray(response.data?.results)) results.push(...response.data.results);
      else failure = 'unconfirmed';
    }
  } catch (error) {
    if (signal.aborted) return undefined;
    // HTTP failures and missing acknowledgements share the same durable backoff.
    failure ??= classifyFailure(error);
  }
  // Report an outdated server for the whole attempt so the drawer can explain the wait.
  const outdated = rows.some(item => serverIsBehind(item) && results.some(r =>
    r?.transaction_id === item.offlineId && r.status === 'unsupported_schema_version'));
  for (const item of rows) {
    if (signal.aborted) return undefined;
    const matches = results.filter(r => r?.transaction_id === item.offlineId);
    await record(store, item, decoded.get(item.offlineId) ?? {}, matches.length === 1 ? matches[0] : undefined, failure);
  }
  const cutoff = new Date(Date.now() - 7 * 86400000).toISOString();
  await store.transactionLogs.where('status').equals('synced').filter(i => i.timestamp < cutoff).delete();
  if (store === db) notifyStorageUpdated();
  return failure ?? (outdated ? 'server_outdated' : undefined);
}

/** A manual "Sync now" sends waiting changes at once instead of waiting out their backoff. */
export async function makeDue(store: AsalaHubDatabase) {
  assertActive(store);
  if (!await store.currentVerifier()) return;
  const now = new Date().toISOString();
  await store.transaction('rw', store.transactionLogs, store.privateCache, async () => {
    const ids = await store.transactionLogs.where('[status+nextRetryAt]')
      .between(['pending', now], ['pending', '\uffff'], false, true).primaryKeys();
    for (const id of ids) {
      const row = (await store.transactionLogs.get(id))!;
      if (!await holdUnreadable(store, { kind: 'log', row })) await store.transactionLogs.update(id, { nextRetryAt: now });
    }
  });
}

const runs = new WeakMap<AsalaHubDatabase, Promise<SyncFailure | undefined>>();
export function syncPage(store: AsalaHubDatabase) {
  const running = runs.get(store);
  if (running) return running;
  const promise = sendPage(store).finally(() => runs.delete(store));
  runs.set(store, promise);
  return promise;
}
