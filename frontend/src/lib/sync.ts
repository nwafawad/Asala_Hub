import { type AsalaHubDatabase, type TransactionLogItem, db } from './db';
import { api } from './api';
import { assertActive, seal, unseal, QUEUE_CHANGED } from './offline';
import { notifyStorageUpdated } from './events';
import { forgetSubmission } from './hydrationReads';
import { compressGzipStream } from './compress';
import { type SyncTransactionResultDTO, type SubmissionFileDTO } from '@/types/api';

type Entry = TransactionLogItem & { id: number };
type Payload = Record<string, unknown>;
type Outcome = SyncTransactionResultDTO | undefined;

export async function nextDue(store: AsalaHubDatabase) {
  return (await store.transactionLogs.where('[status+nextRetryAt]')
    .between(['pending', ''], ['pending', '\uffff']).first())?.nextRetryAt;
}

export async function retryItem(store: AsalaHubDatabase, item: TransactionLogItem) {
  assertActive(store);
  if (!item.id || item.ownerId !== store.ownerId) return;
  await store.transaction('rw', store.transactionLogs, store.cachedSubmissions, async () => {
    const current = await store.transactionLogs.get(item.id!);
    if (!current || current.offlineId !== item.offlineId || current.status === 'synced' || current.status === 'superseded') return;
    await store.transactionLogs.update(item.id!, { status: 'pending', errorMessage: undefined,
      retryCount: 0, nextRetryAt: new Date().toISOString() });
    const sub = await store.cachedSubmissions.get(item.entityId);
    if (sub?.pendingId === item.offlineId) await store.cachedSubmissions.update(sub.id, { syncStatus: 'pending' });
  });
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

async function record(store: AsalaHubDatabase, item: Entry, payload: Payload, result?: Outcome) {
  const accepted = validReceipt(item, result, payload);
  const rejected = result?.status === 'unsupported_schema_version' ||
    (result?.status === 'rejected' && !result.retryable);
  const errorMessage = result?.status === 'unsupported_schema_version' ? 'upgrade' :
    result?.status === 'accepted' ? 'unconfirmed' : result?.code ?? result?.status ?? 'unconfirmed';
  const retries = (item.retryCount || 0) + 1;
  const status = accepted ? 'synced' : rejected ? 'failed' : 'pending';
  const delay = Math.min(60000, 2000 * 2 ** Math.min(5, retries - 1) + Math.random() * 500);
  const conflict = rejected && typeof result?.server_content === 'string'
    ? await seal(result.server_content) : undefined;
  assertActive(store);
  let matched = false;
  await store.transaction('rw', store.transactionLogs, store.cachedSubmissions, async () => {
    const current = await store.transactionLogs.get(item.id);
    if (current?.offlineId !== item.offlineId || current.status !== 'pending') return;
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

async function sendPage(store: AsalaHubDatabase) {
  assertActive(store);
  // This index covers the whole account, independently of the visible history.
  const rows: Entry[] = [];
  let bytes = 0;
  await store.transactionLogs.where('[status+nextRetryAt]')
    .between(['pending', ''], ['pending', new Date().toISOString()], true, true)
    .until(row => rows.length >= 50 || (rows.length > 0 && bytes + String(row.payload.sealed).length > 2_000_000))
    .each(row => {
      if (row.ownerId !== store.ownerId || !row.id) throw new Error('Unowned mutation');
      rows.push(row as Entry);
      bytes += String(row.payload.sealed).length;
    });
  if (!rows.length) return;
  const signal = store.abort.signal;
  let results: SyncTransactionResultDTO[] = [];
  const decoded = new Map<string, Payload>();
  try {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
    const check = await fetch(base + '/health', { signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
    if (!check.ok) throw new Error('Unavailable');
    for (const item of rows) {
      try {
        decoded.set(item.offlineId, await unseal<Payload>(item.payload.sealed));
      } catch {
        // Keep the encrypted work intact if the key is unavailable.
        results.push({ transaction_id: item.offlineId, status: 'rejected', code: 'locked' });
      }
    }
    const body = { actor_id: store.ownerId, transactions: rows.filter(i => decoded.has(i.offlineId)).map(i => ({
      transaction_id: i.offlineId, action: i.action, entity_id: i.entityId,
      entity_type: i.entityType.toLowerCase(), client_timestamp: i.timestamp,
      // Old account queues predate explicit create-only semantics. Never relabel their payloads as v3.
      schema_version: i.schemaVersion ?? 2, payload: decoded.get(i.offlineId),
    })) };
    if (body.transactions.length) {
      const gzip = await compressGzipStream(JSON.stringify(body));
      assertActive(store);
      const response = await api.post('/sync', gzip ?? body, {
        signal, headers: gzip ? { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' } : {},
      });
      if (Array.isArray(response.data?.results)) results.push(...response.data.results);
    }
  } catch {
    if (signal.aborted) return;
    // HTTP failures and missing acknowledgements share the same durable backoff.
  }
  for (const item of rows) {
    if (signal.aborted) return;
    const matches = results.filter(r => r?.transaction_id === item.offlineId);
    await record(store, item, decoded.get(item.offlineId) ?? {}, matches.length === 1 ? matches[0] : undefined);
  }
  const cutoff = new Date(Date.now() - 7 * 86400000).toISOString();
  await store.transactionLogs.where('status').equals('synced').filter(i => i.timestamp < cutoff).delete();
  if (store === db) notifyStorageUpdated();
}

const runs = new WeakMap<AsalaHubDatabase, Promise<void>>();
export function syncPage(store: AsalaHubDatabase) {
  const running = runs.get(store);
  if (running) return running;
  const promise = sendPage(store).finally(() => runs.delete(store));
  runs.set(store, promise);
  return promise;
}
