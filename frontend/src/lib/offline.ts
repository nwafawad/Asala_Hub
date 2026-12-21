import { db, type AsalaHubDatabase, type CachedSubmission, type TransactionLogItem, type AttachmentFile } from './db';
import { base64ToUint8Array, uint8ToBase64, encryptText, decryptText, getInMemoryKey } from './crypto';
import { holdIfUnchanged, holdUnreadable } from './passwordRecovery';
import { generateUUID } from './uuid';
import { notifyStorageUpdated } from './events';
import { CURRENT_SCHEMA_VERSION, type SubmissionFileDTO } from '@/types/api';

export const QUEUE_CHANGED = 'asala:queue-changed';
export function assertActive(store: AsalaHubDatabase) {
  if (!store.ownerId || store !== db || store.abort.signal.aborted || !store.acceptsKey(getInMemoryKey())) throw new Error('Inactive account');
}

export async function seal(value: unknown): Promise<string> {
  const key = getInMemoryKey();
  if (!key) throw new Error('Locked');
  const plain = JSON.stringify(value, (_, v) =>
    v instanceof ArrayBuffer ? { __asalaBytes: uint8ToBase64(new Uint8Array(v)) } : v);
  const encrypted = await encryptText(plain, key);
  // The legacy helper falls back to its input. Never persist that fallback.
  if (key !== getInMemoryKey() || !encrypted.startsWith('enc:')) throw new Error('Encryption unavailable');
  return encrypted;
}

export async function unseal<T>(value: unknown): Promise<T> {
  if (typeof value !== 'string' || !value.startsWith('enc:') || !getInMemoryKey()) throw new Error('Locked');
  return JSON.parse(await decryptText(value), (_, v) =>
    typeof v?.__asalaBytes === 'string' ? base64ToUint8Array(v.__asalaBytes).buffer : v);
}

// Keep only lookup and delivery fields outside the encrypted snapshot.
export async function protectSubmission(sub: CachedSubmission): Promise<CachedSubmission> {
  return {
    id: sub.id, assignmentId: sub.assignmentId, assessmentGeneration: sub.assessmentGeneration, studentName: '', assignmentTitle: '',
    submittedAt: sub.submittedAt, syncStatus: sub.syncStatus, pendingId: sub.pendingId,
    version: sub.version, serverSeqNum: sub.serverSeqNum, content: await seal(sub),
    // Recovery must classify a synced snapshot before its key is available.
    hasLocalEdit: !!sub.deviceConflictDrafts?.length ||
      (sub.syncStatus === 'synced' && !!(sub.encryptedConflict || sub.derivedFrom)),
  };
}

export async function openSubmission(row: CachedSubmission): Promise<CachedSubmission> {
  const snapshot = await unseal<CachedSubmission>(row.content);
  // A receipt can confirm a newer merged answer without returning its text.
  // Until hydration replaces the sealed pending copy, keep its reviewed base
  // on further edits. The outer row still carries the acknowledged revision.
  const base = snapshot.version ?? 0;
  const awaitingMerge = row.syncStatus === 'synced' && snapshot.syncStatus === 'pending' &&
    (row.version ?? 0) > base + 1;
  // The next edit builds on that transaction's text. Naming it lets the server
  // apply only the correction, instead of adding it beside the earlier lines.
  return { ...snapshot, syncStatus: row.syncStatus, pendingId: row.pendingId,
    version: awaitingMerge ? base : row.version, serverSeqNum: row.serverSeqNum,
    derivedFrom: awaitingMerge ? snapshot.pendingId : row.syncStatus === 'draft' ? snapshot.derivedFrom : undefined,
    encryptedConflict: row.encryptedConflict ?? snapshot.encryptedConflict };
}

export async function openSubmissionForEditing(store: AsalaHubDatabase, row: CachedSubmission) {
  const sub = await openSubmission(row);
  if (sub.syncStatus !== 'failed' || sub.version !== 1 || !sub.pendingId ||
      sub.serverSeqNum || sub.encryptedConflict) return sub;

  // A v8 first attempt can fail before or after upgrade. Only choose a base
  // for a new edit here. Retrying the old log must send its original payload.
  let legacyAttempt = false;
  let confirmed = false;
  await store.transactionLogs.where('entityId').equals(sub.id).each(log => {
    if (log.ownerId !== store.ownerId || log.action !== 'CREATE_SUBMISSION') return;
    if (log.status === 'synced' && log.serverSeqNum) confirmed = true;
    if (log.offlineId === sub.pendingId && log.status === 'failed' && (log.schemaVersion ?? 2) < 3) {
      legacyAttempt = true;
    }
  });
  return legacyAttempt && !confirmed ? { ...sub, version: 0 } : sub;
}

export function hasConfirmedGrade(sub: CachedSubmission): boolean {
  return sub.syncStatus === 'synced' && sub.score != null;
}

export function canPrintReceipt(sub: CachedSubmission): boolean {
  return sub.syncStatus === 'synced' && Number.isSafeInteger(sub.serverSeqNum) && (sub.serverSeqNum ?? 0) > 0;
}

export async function readSubmissions(store = db) {
  assertActive(store);
  const rows = await store.cachedSubmissions.toArray();
  const records = await Promise.allSettled(rows.map(openSubmission));
  assertActive(store);
  for (const [index, result] of records.entries()) {
    if (result.status === 'rejected') await holdIfUnchanged(store, { kind: 'submission', row: rows[index] });
  }
  assertActive(store);
  return records.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
}

export async function submissionId(owner: string, assignment: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(owner + '/' + assignment)));
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export async function encodeFiles(files: AttachmentFile[]): Promise<SubmissionFileDTO[]> {
  if (files.length > 20 || files.reduce((n, f) => n + f.size, 0) > 10 * 1024 * 1024) throw new Error('File limit');
  return Promise.all(files.map(async f => {
    const bytes = f.arrayBuffer ? new Uint8Array(f.arrayBuffer) :
      f.dataUrl ? base64ToUint8Array(f.dataUrl.split(',')[1]) : null;
    if (!bytes || bytes.length !== f.size) throw new Error('Missing attachment');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return { name: f.name, size: f.size, type: f.type, data: uint8ToBase64(bytes),
      sha256: Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') };
  }));
}

export async function enqueue(store: AsalaHubDatabase, item: TransactionLogItem,
  save?: () => Promise<unknown>, checkAccess?: () => Promise<void>) {
  assertActive(store);
  const verifier = store.verifier;
  const payload = { sealed: await seal(item.payload) };
  assertActive(store);
  await store.transaction('rw', [store.transactionLogs, store.cachedSubmissions, store.cachedCourses,
    store.cachedModules, store.cohortEnrollments, store.privateCache], async () => {
    if (store.verifier !== verifier) throw new Error('Account changed');
    await checkAccess?.();
    await save?.();
    assertActive(store);
    let action = item.action;
    if (action === 'UPDATE_ASSIGNMENT' || action === 'UPDATE_MODULE') {
      // Check the latest create atomically with saving the draft. Never replace
      // an in-flight create or retry an item the server reports as deleted.
      const previous = await store.transactionLogs.where('entityId').equals(item.entityId).reverse()
        .filter(log => log.ownerId === store.ownerId &&
          (log.action === 'CREATE_MODULE' || log.action === 'CREATE_ASSIGNMENT')).first();
      if (previous?.status === 'failed' && previous.errorMessage === 'invalid') {
        action = action === 'UPDATE_ASSIGNMENT' ? 'CREATE_ASSIGNMENT' : 'CREATE_MODULE';
      }
    }
    // Keep the original answer wire version for unchanged generation-zero writes.
    const schemaVersion = action === 'CREATE_SUBMISSION' && !item.payload.assessment_generation && !item.payload.derived_from
      ? 3 : CURRENT_SCHEMA_VERSION;
    await store.transactionLogs.add({ ...item, action, payload, ownerId: store.ownerId!, schemaVersion,
      nextRetryAt: new Date().toISOString() });
  });
  if (store === db) {
    notifyStorageUpdated();
    window.dispatchEvent(new Event(QUEUE_CHANGED));
    if (!navigator.onLine && navigator.serviceWorker) {
      void navigator.serviceWorker.ready.then(registration => {
        const worker = registration as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } };
        return worker.sync?.register('asala-bg-sync');
      }).catch(() => { /* The online event also wakes the queue. */ });
    }
  }
}

export async function queueSubmission(store: AsalaHubDatabase, sub: CachedSubmission,
  grade?: TransactionLogItem, checkAccess?: () => Promise<void>) {
  assertActive(store);
  const item: TransactionLogItem = grade ?? {
    offlineId: generateUUID(), action: 'CREATE_SUBMISSION', entityType: 'submission',
    entityId: sub.id, timestamp: sub.submittedAt, status: 'pending',
    payload: { assignment_id: sub.assignmentId, content: sub.content, version: sub.version ?? 0,
      attachments: await encodeFiles(sub.attachments ?? []),
      ...(sub.assessmentGeneration ? { assessment_generation: sub.assessmentGeneration } : {}),
      ...(sub.derivedFrom ? { derived_from: sub.derivedFrom } : {}) },
  };
  const verifier = store.verifier;
  const row = await protectSubmission({ ...sub, syncStatus: 'pending', pendingId: item.offlineId });
  await enqueue(store, item, async () => {
    if (store.verifier !== verifier) throw new Error('Account changed');
    let previous = await store.cachedSubmissions.get(row.id);
    if (previous && await holdUnreadable(store, { kind: 'submission', row: previous })) previous = undefined;
    if (previous?.syncStatus === 'pending') throw new Error('Awaiting delivery');
    if (grade && previous?.version !== sub.version) throw new Error('Submission changed');
    return store.cachedSubmissions.put(row);
  }, checkAccess);
}

export async function saveDraft(store: AsalaHubDatabase, sub: CachedSubmission, stillEditing: () => boolean) {
  assertActive(store);
  const verifier = store.verifier;
  const row = await protectSubmission({ ...sub, syncStatus: 'draft', pendingId: undefined });
  assertActive(store);
  await store.transaction('rw', store.cachedSubmissions, store.privateCache, async () => {
    if (store.verifier !== verifier) throw new Error('Account changed');
    if (!stillEditing()) return;
    const previous = await store.cachedSubmissions.get(row.id);
    if (previous) await holdUnreadable(store, { kind: 'submission', row: previous });
    if (stillEditing()) await store.cachedSubmissions.put(row);
  });
}
