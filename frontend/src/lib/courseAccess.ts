import { holdIfUnchanged, holdUnreadable } from './passwordRecovery';
import Dexie from 'dexie';
import { api } from './api';
import { waitForCrypto, type AsalaHubDatabase, type CachedModule } from './db';
import { notifyStorageUpdated } from './events';
import { assertActive, seal, unseal } from './offline';

export interface CourseAccess {
  actor_id: string;
  mode: 'off' | 'prepare' | 'enforce';
  complete: true;
  revision: string;
  courses: { id: string; educator_name: string; cohorts: { id: string; name: string }[] }[];
  verifiedAt: string;
}

type Manifest = Omit<CourseAccess, 'verifiedAt'>;
type ModuleState = Pick<CachedModule, 'userNotes' | 'isCompleted'>;
const manifestKey = 'course-access';
const moduleKey = (id: string) => 'module-state:' + id;

function distinctIds(rows: { id: string }[]) {
  return Array.isArray(rows) && rows.every(row => typeof row?.id === 'string' && !!row.id) &&
    new Set(rows.map(row => row.id)).size === rows.length;
}

// Course pages can be incomplete. Only a full, valid manifest may revoke access.
async function verify(data: Manifest, owner: string, role?: string) {
  // Shared readers (such as hydration) can see either role, never a mix.
  const student = role ? role === 'student' : !!data?.courses?.[0]?.cohorts?.length;
  if (data?.actor_id !== owner || data.complete !== true ||
      !['off', 'prepare', 'enforce'].includes(data.mode) || !distinctIds(data.courses) ||
      (data.mode !== 'enforce' && data.courses.length) ||
      data.courses.some(course => typeof course.educator_name !== 'string' ||
        !distinctIds(course.cohorts) || course.cohorts.some(source => typeof source.name !== 'string') ||
        student !== (course.cohorts.length > 0))) {
    throw new Error('Incomplete course access');
  }
  // Match the compact UTF-8 JSON used by backend/app/routers/access.py.
  const canonical = JSON.stringify([data.actor_id, data.mode, data.courses]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const revision = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
  if (revision !== data.revision) throw new Error('Course access revision mismatch');
}

async function openSnapshot(sealed: string, owner: string, role?: string) {
  const snapshot = await unseal<CourseAccess>(sealed);
  await verify(snapshot, owner, role);
  if (typeof snapshot.verifiedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.verifiedAt))) {
    throw new Error('Invalid course access time');
  }
  return snapshot;
}

export async function readCourseAccess(store: AsalaHubDatabase, role?: string): Promise<CourseAccess | undefined> {
  assertActive(store);
  const row = await store.privateCache.get(manifestKey);
  assertActive(store);
  if (row === undefined) return;
  const read = () => openSnapshot(row.sealed, store.ownerId!, role);
  const snapshot = Dexie.currentTransaction ? await waitForCrypto(read) : await read();
  assertActive(store);
  return snapshot;
}

// Include privateCache in the write transaction so a withdrawal cannot race
// the interval between the permission check and a delayed download or edit.
export async function assertCourseAccessCurrent(store: AsalaHubDatabase, previous?: CourseAccess) {
  const current = await readCourseAccess(store);
  if (previous?.revision !== current?.revision || previous?.actor_id !== current?.actor_id) {
    throw new Error('Course access changed');
  }
}

export async function readModuleState(store: AsalaHubDatabase, ids: string[]) {
  assertActive(store);
  const rows = await store.privateCache.bulkGet(ids.map(moduleKey));
  assertActive(store);
  const saved = new Map<string, ModuleState>();
  await Promise.all(rows.map(async (row, index) => {
    if (!row) return;
    try { saved.set(ids[index], await unseal<ModuleState>(row.sealed)); }
    catch { await holdIfUnchanged(store, { kind: 'cache', row }); }
  }));
  assertActive(store);
  return saved;
}

async function removeWithdrawnCourses(store: AsalaHubDatabase, snapshot: CourseAccess) {
  const allowed = new Set(snapshot.courses.map(course => course.id));
  const courses = await store.cachedCourses.toCollection().primaryKeys();
  await store.cachedCourses.bulkDelete(courses.filter(id => !allowed.has(id)));

  // Look up orphan modules too. Limit each read because lessons can include media.
  const parents = await store.cachedModules.orderBy('courseId').uniqueKeys();
  const withdrawn = parents.filter(id => !allowed.has(String(id)));
  if (!withdrawn.length) return;
  for (;;) {
    const rows = await store.cachedModules.where('courseId').anyOf(withdrawn).limit(16).toArray();
    if (!rows.length) break;
    assertActive(store);
    const personal = rows.filter(row => row.userNotes !== undefined || row.isCompleted !== undefined);
    if (personal.length) {
      const saved = await waitForCrypto(() => Promise.all(personal.map(async row => ({
        id: moduleKey(row.id), sealed: await seal({ userNotes: row.userNotes, isCompleted: row.isCompleted }),
      }))));
      for (const entry of saved) {
        const previous = await store.privateCache.get(entry.id);
        if (previous) await holdUnreadable(store, { kind: 'cache', row: previous });
      }
      await store.privateCache.bulkPut(saved);
    }
    await store.cachedModules.bulkDelete(rows.map(row => row.id));
  }
}

async function refresh(store: AsalaHubDatabase, role: string) {
  assertActive(store);
  if (role !== 'student' && role !== 'educator') throw new Error('Unsupported course access role');
  const verifier = store.verifier;
  const before = await store.privateCache.get(manifestKey);
  assertActive(store);
  const { data } = await api.get<Manifest>('/auth/me/course-access', {
    signal: store.abort.signal, headers: { 'X-Asala-Actor': store.ownerId },
  });
  assertActive(store);
  await verify(data, store.ownerId!, role);
  const snapshot = { ...data, verifiedAt: new Date().toISOString() };
  // Only a verified server response can replace an unreadable local copy.
  const changed = !before || await openSnapshot(before.sealed, store.ownerId!, role)
    .then(previous => previous.revision !== snapshot.revision, () => true);
  assertActive(store);
  const sealed = await seal(snapshot);
  assertActive(store);
  await store.transaction('rw', [store.privateCache, store.cachedCourses, store.cachedModules], async () => {
    const current = await store.privateCache.get(manifestKey);
    // Browsers without Web Locks still reject a response if another tab wrote
    // a newer manifest while this one was in flight, even for the same revision.
    if (verifier !== store.verifier || current?.sealed !== before?.sealed) throw new Error('Course access changed');
    if (snapshot.mode === 'enforce' && role === 'student') {
      await removeWithdrawnCourses(store, snapshot);
    }
    await store.privateCache.put({ id: manifestKey, sealed });
    assertActive(store);
  });
  assertActive(store);
  if (changed) {
    notifyStorageUpdated();
    try { localStorage.setItem('asala:course-access-updated', snapshot.verifiedAt); }
    catch { /* IndexedDB observers still receive the update if localStorage is disabled. */ }
  }
  return { snapshot, changed };
}

const requests = new WeakMap<AsalaHubDatabase, Promise<unknown>>();

export async function refreshCourseAccess(store: AsalaHubDatabase, role: string) {
  const previous = requests.get(store);
  const request = Promise.resolve(previous).catch(() => undefined).then(async () => {
    assertActive(store);
    if (typeof navigator === 'undefined' || !navigator.locks) return refresh(store, role);
    return await navigator.locks.request('asala:course-access:' + store.name,
      { signal: store.abort.signal }, () => refresh(store, role));
  });
  requests.set(store, request);
  try { return await request; }
  finally { if (requests.get(store) === request) requests.delete(store); }
}

// A final keystroke can arrive between the withdrawal commit and React closing
// the lesson. Preserve it without recreating the removed teaching material.
export async function saveLessonNotes(store: AsalaHubDatabase, moduleId: string, userNotes: string) {
  assertActive(store);
  return store.transaction('rw', store.cachedModules, store.privateCache, async () => {
    assertActive(store);
    if (await store.cachedModules.update(moduleId, { userNotes })) return true;
    const id = moduleKey(moduleId);
    const previous = await store.privateCache.get(id);
    const state = previous && !await holdUnreadable(store, { kind: 'cache', row: previous }) ? await waitForCrypto(() => unseal<ModuleState>(previous.sealed)) : {};
    assertActive(store);
    const sealed = await waitForCrypto(() => seal({ ...state, userNotes }));
    assertActive(store);
    await store.privateCache.put({ id, sealed });
    return true;
  });
}
