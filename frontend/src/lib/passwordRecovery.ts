import Dexie, { type IntervalTree, type ObservabilitySet } from 'dexie';
import { notifyStorageUpdated } from './events';
import { deriveKeyFromPassword, getInMemoryKey, openCiphertext, sealChecked } from './crypto';
import { AsalaHubDatabase, waitForCrypto, type CachedSubmission, type IndexedDBUser, type TransactionLogItem } from './db';

type SavedWork =
  | { kind: 'submission'; row: CachedSubmission }
  | { kind: 'log'; row: TransactionLogItem }
  | { kind: 'cache'; row: { id: string; sealed: string } };

type RecoveryRow = SavedWork & {
  id: string;
  order: number;
  generation: number;
  state: 'locked' | 'review';
  reviewOnly?: boolean;
};

export class PreviousPasswordRequired extends Error {}
export class IncorrectPassword extends Error {}

export async function matchesVerifier(profile: IndexedDBUser, key: CryptoKey) {
  const verifier = profile.offlineVerifier;
  return !!verifier?.startsWith('enc:') &&
    await openCiphertext(verifier, key).catch(() => null) === profile.id;
}

export async function accountProfile(id: string) {
  const store = new AsalaHubDatabase(id);
  try { return await store.users.get(id); }
  finally { store.close(); }
}

export function pending(work: SavedWork) {
  if (work.kind === 'log' && ['failed', 'pending'].includes(work.row.status))
    return work.row.entityType.toLowerCase() === 'submission' ? 'submission' : 'other';
  if (work.kind === 'submission' && (work.row.syncStatus !== 'synced' || work.row.pendingId ||
      work.row.hasLocalEdit || work.row.encryptedConflict || work.row.derivedFrom || work.row.deviceConflictDrafts?.length)) return 'submission';
  if (work.kind === 'cache' && work.row.id.startsWith('module-state:')) return 'other';
}

// Keep enough metadata in the key to count large held answers without
// opening attachments. A pending snapshot and its log represent one upload.
const prefix = 'recovery:';
const manifestKey = 'course-access';
const isManifest = (work: SavedWork) => work.kind === 'cache' && work.row.id === manifestKey;
const reviewPrefix = prefix + 'review:';
const archive = (store: AsalaHubDatabase) => store.table<RecoveryRow, string>('privateCache');

function archiveId(state: RecoveryRow['state'], work: SavedWork, order: number) {
  const transaction = work.kind === 'log' ? work.row.offlineId :
    work.kind === 'submission' ? work.row.pendingId : undefined;
  return prefix + state + ':' + (pending(work) ?? 'cache') + ':' + (transaction ?? '') + ':' + order;
}

export function reviewCopies(store: AsalaHubDatabase) {
  return archive(store).where('id').startsWith(reviewPrefix).toArray();
}

async function archiveKeys(store: AsalaHubDatabase) {
  return store.privateCache.where('id').startsWith(prefix).primaryKeys();
}

function highestOrder(ids: string[]) {
  return ids.reduce((max, id) => Math.max(max, Number(id.split(':').pop()) || 0), 0);
}

export async function lockedCounts(store: AsalaHubDatabase) {
  const submissions = new Set<string>();
  const other = new Set<string>();
  const review = new Set<string>();
  for (let id of await archiveKeys(store)) {
    if (id.startsWith(prefix + 'foreign:')) continue;
    // Older keys lacked the transaction ID and grouped review copies with caches.
    if (id.split(':').length < 5) {
      const work = await archive(store).get(id);
      if (!work || (work.kind === 'log' && work.row.ownerId !== store.ownerId)) continue;
      id = archiveId(work.state, work, work.order);
    }
    const [, state, kind, transaction] = id.split(':');
    if (kind !== 'submission' && kind !== 'other') continue;
    const items = state === 'review' ? review : kind === 'submission' ? submissions : other;
    items.add(transaction || id);
  }
  const pending = submissions.size + other.size;
  return { locked: pending, submissions: submissions.size, pending, review: review.size };
}

function validateBytes(_name: string, value: unknown) {
  if (value && typeof value === 'object' && '__asalaBytes' in value && typeof value.__asalaBytes === 'string')
    atob(value.__asalaBytes);
  return value;
}

// Try the destination first. A snapshot may itself contain a sealed conflict
// from an earlier password, even when its outer envelope already opens.
async function translate(work: SavedWork, target: CryptoKey, previous: CryptoKey[] = []) {
  let locked = false;
  let opened = false;

  async function visit(value: unknown, field: string, nested = false): Promise<unknown> {
    if (value && typeof value === 'object') {
      for (const [name, entry] of Object.entries(value)) {
        (value as Record<string, unknown>)[name] = await visit(entry, name, nested);
      }
      return value;
    }
    const payload = work.kind === 'log' && field === 'sealed' && !nested;
    if (typeof value !== 'string' || !value.startsWith('enc:')) {
      if (payload) locked = true;
      return value;
    }
    // Inside the snapshot, content is user text. Only treat an actual
    // envelope as a legacy nested ciphertext.
    if (field !== 'sealed' && field !== 'encryptedConflict' && (field !== 'content' || nested) &&
        !/^enc:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22,}={0,2}$/.test(value)) return value;
    let plain = await openCiphertext(value, target).catch(() => null);
    const current = plain !== null;
    for (const key of previous) {
      if (plain !== null) break;
      plain = await openCiphertext(value, key).catch(() => null);
      if (plain !== null) opened = true;
    }
    if (plain === null) {
      locked = true;
      return value;
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(plain, payload ? validateBytes : undefined);
      if (payload && (!decoded || typeof decoded !== 'object')) locked = true;
    } catch {
      // Older conflicts can be plain text, but a log must decode for delivery.
      if (payload) locked = true;
    }
    if (current && !plain.includes('enc:')) return value;
    if (decoded && (typeof decoded === 'object' || typeof decoded === 'string')) {
      const before = JSON.stringify(decoded);
      const after = JSON.stringify(await visit(decoded, '', true));
      if (after !== before) plain = after;
      else if (current) return value;
    } else if (current) return value;
    return sealChecked(plain, target);
  }

  await visit(work.row, '');
  return { locked, opened };
}

async function saveActive(store: AsalaHubDatabase, work: SavedWork) {
  switch (work.kind) {
    case 'log': return store.transactionLogs.put(work.row);
    case 'submission': return store.cachedSubmissions.put(work.row);
    case 'cache': return store.privateCache.put(work.row);
  }
}

async function hold(store: AsalaHubDatabase, work: SavedWork, order: number, generation: number) {
  const id = work.kind === 'log' && work.row.ownerId !== store.ownerId ?
    prefix + 'foreign:' + order : archiveId('locked', work, order);
  await archive(store).add({ ...work, id, order, generation, state: 'locked' });
  switch (work.kind) {
    case 'log': return store.transactionLogs.delete(work.row.id!);
    case 'submission': return store.cachedSubmissions.delete(work.row.id);
    case 'cache': return store.privateCache.delete(work.row.id);
  }
}

async function rotateActive(store: AsalaHubDatabase, target: CryptoKey, order: number, options: ChangeOptions) {
  const generation = order + 1;
  let opened = false;
  const rotate = async (work: SavedWork) => {
    if (work.kind === 'log' && work.row.ownerId !== store.ownerId)
      return hold(store, work, ++order, generation);
    // Missing access means no check has ever happened. An unreadable
    // manifest must stay in place until it can be rotated or verified online.
    const manifest = isManifest(work);
    if (manifest && !options.previous) return;
    const previous = options.recoverOnly && !manifest ? undefined : options.previous;
    const result = await waitForCrypto(() => translate(work, target, previous));
    if (manifest && result.locked) return;
    opened ||= result.opened;
    if (result.locked) {
      if (options.ask && pending(work)) throw new PreviousPasswordRequired();
      await hold(store, work, ++order, generation);
    } else if (result.opened) await saveActive(store, work);
  };
  for (const id of await store.transactionLogs.toCollection().primaryKeys())
    await rotate({ kind: 'log', row: (await store.transactionLogs.get(id))! });
  for (const id of await store.cachedSubmissions.toCollection().primaryKeys())
    await rotate({ kind: 'submission', row: (await store.cachedSubmissions.get(id))! });
  for (const id of await store.privateCache.toCollection().primaryKeys()) {
    if (!id.startsWith(prefix)) await rotate({ kind: 'cache', row: (await store.privateCache.get(id))! });
  }
  return opened;
}

async function recoverHeld(store: AsalaHubDatabase, target: CryptoKey, options: ChangeOptions,
  checked?: Map<string, RecoveryRow>) {
  const ids = await archiveKeys(store);
  const order = highestOrder(ids);
  const held = (await archive(store).bulkGet(ids.filter(id => !id.startsWith(prefix + 'foreign:'))))
    .filter((work): work is RecoveryRow => !!work);
  let reviewAnswer = false;
  const restored: RecoveryRow[] = [];
  let opened = false;
  for (const work of held) {
    if (work.kind === 'log' && work.row.ownerId !== store.ownerId) {
      await archive(store).add({ ...work, id: prefix + 'foreign:' + work.order });
      await archive(store).delete(work.id);
      continue;
    }
    const ready = checked?.get(work.id);
    if (checked && (!ready || work.state !== 'locked' || !sameCiphertext(ready, work))) continue;
    const result = ready ? { opened: false, locked: false } :
      await waitForCrypto(() => translate(work, target, options.previous));
    opened ||= result.opened || (!!options.recoverOnly && !result.locked && work.state === 'locked');
    if (result.locked) {
      if (options.ask && work.state === 'review' && pending(work)) throw new PreviousPasswordRequired();
      if (work.state === 'review') {
        await archive(store).add({ ...work, state: 'locked', reviewOnly: true,
          id: archiveId('locked', work, work.order) });
        await archive(store).delete(work.id);
      } else if (result.opened) await archive(store).put(work);
      continue;
    }

    // Decide collisions before restoring any rows. A log and its matching
    // snapshot in the same generation must not block one another.
    let review = work.state === 'review' || work.reviewOnly;
    if (work.kind === 'log') {
      const log = work.row;
      const active = await store.cachedSubmissions.get(log.entityId);
      review ||= (!!active && active.pendingId !== log.offlineId) ||
        held.some(other => other.kind === 'submission' && other.row.id === log.entityId &&
          other.row.pendingId !== log.offlineId && other.generation > work.generation) ||
        !!await store.transactionLogs.where('entityId').equals(log.entityId)
          .filter(other => other.id! >= log.id!).first() ||
        held.some(other => other.kind === 'log' && other.row.entityId === log.entityId && other.row.id! > log.id!);
    } else if (work.kind === 'submission') {
      review ||= !!await store.cachedSubmissions.get(work.row.id) ||
        held.some(other => other.kind === 'submission' && other.row.id === work.row.id && other.order > work.order);
    } else {
      // Never reinstate an old grant or a previously denied register after a skip.
      const id = work.row.id;
      review ||= id === manifestKey || id === 'educator-courses' || id.startsWith('course-roster:') ||
        !!await store.privateCache.get(id) ||
        held.some(other => other.kind === 'cache' && other.row.id === work.row.id && other.order > work.order);
    }
    if (review) {
      if (work.state !== 'review' && pending(work) === 'submission') reviewAnswer = true;
      const id = archiveId('review', work, work.order);
      await archive(store).put({ ...work, state: 'review', id });
      if (id !== work.id) await archive(store).delete(work.id);
    } else restored.push(work);
  }
  for (const work of restored) {
    await saveActive(store, work);
    await archive(store).delete(work.id);
  }
  return { opened, order, reviewAnswer };
}

interface ChangeOptions {
  expected: string | undefined;
  previous?: CryptoKey[];
  previousEmail?: string;
  onReview?: () => void;
  ask?: boolean;
  unlocked?: boolean;
  recoverOnly?: boolean;
  current: () => boolean;
}

// The account commit is authoritative. The identity database can be repaired
// with the destination password even if the tab closes before session adoption.
export async function changeWorkspace(profile: IndexedDBUser, target: CryptoKey, options: ChangeOptions) {
  const store = new AsalaHubDatabase(profile.id);
  const change = async () => {
    const before = await store.users.get(profile.id);
    store.verifier = before?.offlineVerifier;
    const same = before && await matchesVerifier(before, target);
    if (!same && (options.recoverOnly || store.verifier !== options.expected)) throw new Error('Account changed');
    const unchanged = same && before.role === profile.role && before.email === profile.email;
    if (unchanged && !options.recoverOnly) return before.offlineVerifier!;
    const verifier = unchanged ? before.offlineVerifier! : await sealChecked(profile.id, target);
    const previousEmails = new Set(before?.previousEmails);
    const oldEmail = before?.email ?? options.previousEmail;
    if (oldEmail && oldEmail.toLowerCase() !== profile.email.toLowerCase()) previousEmails.add(oldEmail);
    const review = await store.transaction('rw', [store.users, store.transactionLogs,
      store.cachedSubmissions, store.privateCache], async () => {
      if (!options.current()) throw new Error('Account changed');
      // Older app versions may have written into active stores after a reset.
      // During deferred recovery, include those rows in the collision checks.
      let rotated = false;
      if (options.recoverOnly) rotated = await rotateActive(store, target, highestOrder(await archiveKeys(store)), options);
      const { opened, order, reviewAnswer } = await recoverHeld(store, target, options);
      if (!options.recoverOnly) rotated = await rotateActive(store, target, order, options);
      if (options.previous && !rotated && !opened && !options.unlocked) throw new IncorrectPassword();
      if (!options.current()) throw new Error('Account changed');
      if (!options.recoverOnly) await store.users.put({ ...profile, offlineVerifier: verifier,
        previousEmails: [...previousEmails] });
      return reviewAnswer;
    });
    if (review) options.onReview?.();
    return verifier;
  };
  try {
    const rotate = async () => {
      try { return await change(); }
      catch (error) {
        if (!(error instanceof Error || error instanceof DOMException) || error.name !== 'QuotaExceededError' ||
            !options.previous || options.recoverOnly) throw error;
        // The aborted transaction wrote nothing. Try the smaller skip path.
        options = { ...options, previous: undefined };
        return change();
      }
    };
    return await (navigator.locks ? navigator.locks.request('asala:password:' + store.name, rotate) : rotate());
  } finally {
    store.close();
  }
}

export async function previousKeys(password: string, profile: IndexedDBUser) {
  const keys: CryptoKey[] = [];
  for (const email of new Set([profile.email, ...profile.previousEmails ?? []]))
    keys.push(await deriveKeyFromPassword(password, undefined, email));
  return keys;
}

function ciphertext(work: SavedWork) {
  switch (work.kind) {
    case 'log': return work.row.payload.sealed;
    case 'submission': return work.row.content;
    case 'cache': return work.row.sealed;
  }
}

function sameCiphertext(a: SavedWork, b: SavedWork) {
  if (a.kind !== b.kind || a.row.id !== b.row.id || ciphertext(a) !== ciphertext(b)) return false;
  if (a.kind === 'submission' && b.kind === 'submission') return a.row.encryptedConflict === b.row.encryptedConflict;
  if (a.kind === 'log' && b.kind === 'log')
    return a.row.ownerId === b.row.ownerId && a.row.offlineId === b.row.offlineId && a.row.status === b.row.status;
  return true;
}

async function readable(work: SavedWork, key: CryptoKey) {
  const value = ciphertext(work);
  if (typeof value !== 'string') return false;
  try {
    JSON.parse(await openCiphertext(value, key));
    if (work.kind === 'submission' && work.row.encryptedConflict) await openCiphertext(work.row.encryptedConflict, key);
    return true;
  } catch { return false; }
}

// Overwriting an existing row requires authentication inside the writer's transaction.
export async function holdUnreadable(store: AsalaHubDatabase, work: SavedWork) {
  if (isManifest(work)) return false;
  const key = getInMemoryKey();
  if (!key || !store.acceptsKey(key)) throw new Error('Inactive key');
  const foreign = work.kind === 'log' && work.row.ownerId !== store.ownerId;
  if (!foreign && await waitForCrypto(() => readable(work, key))) return false;
  await holdStray(store, work);
  return true;
}

export async function holdStray(store: AsalaHubDatabase, work: SavedWork) {
  if (isManifest(work)) return;
  const order = highestOrder(await archiveKeys(store)) + 1;
  await hold(store, work, order, order);
}

const tables = { log: 'transactionLogs', submission: 'cachedSubmissions', cache: 'privateCache' } as const;

async function readRow(store: AsalaHubDatabase, kind: SavedWork['kind'], id: string | number) {
  const row = await store.table(tables[kind]).get(id);
  return row && { kind, row } as SavedWork;
}

// The scan and ordinary readers decrypt without a write lock. Only move the
// exact ciphertext they encountered, retaining the latest retry metadata.
export async function holdIfUnchanged(store: AsalaHubDatabase, work: SavedWork, key = getInMemoryKey()) {
  if (isManifest(work)) return;
  if (!key || !store.ownerId || store.abort.signal.aborted || !store.acceptsKey(key)) return;
  await store.transaction('rw', [tables[work.kind], 'privateCache'], async () => {
    const current = await readRow(store, work.kind, work.row.id!);
    if (key === getInMemoryKey() && current && sameCiphertext(current, work)) await holdStray(store, current);
  });
}

async function restoreCurrent(store: AsalaHubDatabase, key: CryptoKey, seen: Map<string, string>, onReview: () => void) {
  const ready = new Map<string, RecoveryRow>();
  for (const id of await archiveKeys(store)) {
    if (!id.startsWith(prefix + 'locked:')) continue;
    const work = await archive(store).get(id);
    if (!work || (work.kind === 'log' && work.row.ownerId !== store.ownerId)) continue;
    const sealed = ciphertext(work);
    if (typeof sealed !== 'string' || !sealed.startsWith('enc:') || (await translate(work, key)).locked) continue;
    ready.set(id, work);
    seen.set(work.kind + ':' + work.row.id, stamp(work));
  }
  if (!ready.size) return;
  const current = () => getInMemoryKey() === key && store.acceptsKey(key) && !store.abort.signal.aborted;
  const result = await store.transaction('rw', [store.transactionLogs, store.cachedSubmissions, store.privateCache], async () => {
    if (!current()) return;
    const result = await recoverHeld(store, key, { expected: store.verifier, current }, ready);
    if (!current()) throw new Error('Account changed');
    return result;
  });
  if (result?.reviewAnswer) onReview();
  if (result) notifyStorageUpdated();
}

// Dexie publishes primary-key ranges locally and across tabs, including
// structured clones of the range tree that no longer have its prototype.
function* changes(tree?: IntervalTree | null): Generator<string | number | undefined> {
  if (!tree || !('from' in tree)) return;
  if (tree.from !== tree.to || (typeof tree.from !== 'string' && typeof tree.from !== 'number')) {
    yield undefined; // Bulk writes can invalidate an entire table.
    return;
  }
  yield* changes(tree.l);
  yield tree.from;
  yield* changes(tree.r);
}

const scans = new WeakMap<AsalaHubDatabase, Promise<void>>();

// Only destructive actions must wait for inspection. Status reads never wait on crypto.
export async function finishWorkspaceScan(store: AsalaHubDatabase) {
  let task;
  do {
    task = scans.get(store);
    await task;
  } while (scans.get(store) !== task);
  if (!await store.currentVerifier()) throw new Error('Account changed');
}

// This compact stamp only avoids redundant background checks. Neither a
// restore nor an overwrite trusts it in place of the complete ciphertext.
function stamp(work: SavedWork) {
  const edges = (value: unknown) => typeof value === 'string'
    ? [value.length, value.slice(0, 21), value.slice(-24)] : null;
  // Copy the slices so they cannot retain a multi-megabyte backing string.
  return JSON.stringify([edges(ciphertext(work)), work.kind === 'submission' && edges(work.row.encryptedConflict)]);
}

export function observeWorkspace(store: AsalaHubDatabase, onReview: () => void) {
  const key = getInMemoryKey();
  if (!key || !store.ownerId || !store.acceptsKey(key)) return;
  const seen = new Map<string, string>();
  let closed = false;
  const active = () => !closed && !store.abort.signal.aborted && key === getInMemoryKey() && store.acceptsKey(key);
  const scan = async (parts?: ObservabilitySet) => {
    if (!active() || !await store.currentVerifier()) return;
    if (!parts) await restoreCurrent(store, key, seen, onReview);
    for (const kind of Object.keys(tables) as SavedWork['kind'][]) {
      const table = tables[kind];
      const changed = parts && parts['idb://' + store.name + '/' + table + '/'];
      const keys = parts ? [...changes(changed)] : [undefined];
      const ids = !keys.includes(undefined) ? keys : kind === 'log'
        ? await store.transactionLogs.where('status').anyOf('pending', 'failed').primaryKeys()
        : await store.table<unknown, string>(table).toCollection().primaryKeys();
      for (const id of ids) {
        if (!active()) return;
        if (id === undefined) continue;
        if (kind === 'cache' && (id === manifestKey || String(id).startsWith(prefix))) continue;
        const work = await readRow(store, kind, id);
        if (!work || (kind !== 'cache' && !pending(work))) continue;
        const name = kind + ':' + id;
        const mark = stamp(work);
        const foreign = work.kind === 'log' && work.row.ownerId !== store.ownerId;
        if (!foreign && seen.get(name) === mark) continue;
        if (foreign || !await readable(work, key)) {
          if (active()) await holdIfUnchanged(store, work, key);
        } else seen.set(name, mark);
      }
    }
  };
  const schedule = (parts?: ObservabilitySet) => {
    if (parts && !Object.values(tables).some(table => parts['idb://' + store.name + '/' + table + '/'])) return;
    const next = () => scan(parts);
    const task = Dexie.ignoreTransaction(() => (scans.get(store) ?? Promise.resolve()).then(next, next));
    scans.set(store, task);
    void task.catch(() => { /* Keep rows in place. A delete request must see the error. */ });
  };
  Dexie.on('storagemutated', schedule);
  schedule();
  return () => {
    closed = true;
    Dexie.on.storagemutated.unsubscribe(schedule);
  };
}
