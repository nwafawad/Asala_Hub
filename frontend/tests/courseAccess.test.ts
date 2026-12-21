import Dexie from 'dexie';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { activateAccount, AsalaHubDatabase, db, type CachedModule } from '@/lib/db';
import { encryptText, setInMemoryKey, zeroKey } from '@/lib/crypto';
import { assertCourseAccessCurrent, readCourseAccess, readModuleState, refreshCourseAccess } from '@/lib/courseAccess';
import { ASALA_STORAGE_UPDATED_EVENT } from '@/lib/events';
import { protectSubmission, seal } from '@/lib/offline';
import { lessonWriteGuard, readStudentCatalog } from '@/lib/studentCatalog';
import { seedAssignment } from './studentCatalogFixture';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api: { get } }));
const firstDevice = Dexie.dependencies.indexedDB;
const grant = {
  id: 'course', educator_name: 'المعلم',
  cohorts: [{ id: 'class', name: 'السنة الأولى' }],
};
const lesson: CachedModule = {
  id: 'lesson', courseId: grant.id, title: 'Lesson', type: 'reading', sequenceOrder: 1,
  isCachedOffline: true, sizeMb: 0, content: 'class material', userNotes: 'my notes', isCompleted: true,
};

function manifest(courses = [grant], mode = 'enforce', actor_id = db.ownerId!) {
  const revision = createHash('sha256').update(JSON.stringify([actor_id, mode, courses])).digest('hex');
  return { actor_id, mode, complete: true, revision, courses };
}

beforeEach(async () => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('localStorage', { setItem: vi.fn() });
  get.mockReset();
  activateAccount(crypto.randomUUID());
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
});

afterEach(() => {
  Dexie.dependencies.indexedDB = firstDevice;
  zeroKey();
  activateAccount(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('upgrades a populated v10 store and preserves work, files and receipts when an enforced grant ends', async () => {
  const old = new Dexie(db.name);
  old.version(10).stores({
    transactionLogs: '++id, offlineId, ownerId, action, entityType, entityId, timestamp, status, serverSeqNum, [status+id], [status+nextRetryAt]',
    cachedCourses: 'id, title, code, educatorName',
    cachedSubmissions: 'id, assignmentId, studentName, syncStatus, serverSeqNum, [assignmentId+syncStatus]',
    users: 'id, email, role, status',
    userSession: 'id, token, rememberMe, expiresAt',
    cachedModules: 'id, courseId, type, sequenceOrder, isCachedOffline, [courseId+sequenceOrder]',
    cachedCohorts: 'id, name, courseId, educatorId',
    cohortEnrollments: 'id, cohortId, studentId, studentName, status',
  });
  const submission = await protectSubmission({
    id: 'work', studentName: 'Student', assignmentTitle: 'Reading', assignmentId: lesson.id,
    content: 'my submission', submittedAt: '2026-01-01', syncStatus: 'pending',
    attachments: [{ name: 'file', size: 2, type: 'text/plain', arrayBuffer: new Uint8Array([1, 2]).buffer }],
  });
  const log = { id: 1, ownerId: db.ownerId, status: 'pending', payload: { sealed: await seal(submission) } };
  await old.table('cachedSubmissions').add(submission);
  await old.table('transactionLogs').bulkAdd([log, { id: 2, status: 'synced', serverSeqNum: 12 }]);
  await old.table('cachedCourses').bulkAdd([{ id: grant.id }, { id: 'other' }]);
  await old.table('cachedModules').bulkAdd([lesson, ...Array.from({ length: 17 }, (_, i) =>
    ({ ...lesson, id: 'orphan-' + i, courseId: 'missing' }))]);
  old.close();

  expect(await readCourseAccess(db)).toBeUndefined();
  expect(db.verno).toBe(11);
  expect(await db.cachedModules.count()).toBe(18);
  const upgraded = await readStudentCatalog();
  expect(upgraded.courses.map(c => c.id)).toEqual([grant.id, 'other']);
  expect(upgraded.modules).toEqual([lesson]);
  const updated = vi.fn();
  window.addEventListener(ASALA_STORAGE_UPDATED_EVENT, updated);
  get.mockResolvedValue({ data: manifest() });
  const { snapshot, changed } = await refreshCourseAccess(db, 'student');
  expect(changed).toBe(true);
  expect(snapshot).toMatchObject(manifest());
  expect(Date.parse(snapshot.verifiedAt)).toBeGreaterThan(0);
  expect(get).toHaveBeenCalledWith('/auth/me/course-access', {
    signal: db.abort.signal, headers: { 'X-Asala-Actor': db.ownerId },
  });
  expect(await db.cachedCourses.toCollection().primaryKeys()).toEqual([grant.id]);
  expect(await db.cachedModules.toArray()).toEqual([lesson]);
  expect((await refreshCourseAccess(db, 'student')).changed).toBe(false);
  expect(updated).toHaveBeenCalledTimes(1);
  await db.transaction('rw', db.privateCache, () => assertCourseAccessCurrent(db, snapshot));

  get.mockResolvedValue({ data: manifest([]) });
  await refreshCourseAccess(db, 'student');
  expect(await db.cachedCourses.count()).toBe(0);
  expect(await db.cachedModules.count()).toBe(0);
  expect(await db.cachedSubmissions.toArray()).toEqual([submission]);
  expect(await db.transactionLogs.toArray()).toEqual([log, { id: 2, status: 'synced', serverSeqNum: 12 }]);
  const rows = await db.privateCache.toArray();
  expect(rows.every(row => row.sealed.startsWith('enc:'))).toBe(true);
  expect(JSON.stringify(rows)).not.toMatch(/my notes|class material|السنة/);
  await expect(db.transaction('rw', [db.privateCache, db.cachedModules], async () => {
    await assertCourseAccessCurrent(db, snapshot);
    await db.cachedModules.put(lesson);
  })).rejects.toThrow('Course access changed');
  expect(await db.cachedModules.count()).toBe(0);
  get.mockResolvedValue({ data: manifest() });
  await refreshCourseAccess(db, 'student');
  const restored = await readModuleState(db, [lesson.id, 'unseen']);
  expect(restored.get(lesson.id)).toEqual({ userNotes: lesson.userNotes, isCompleted: true });
  expect(restored.size).toBe(1);
});

it('keeps the upgraded cache usable through a failed or incomplete first check', async () => {
  await seedAssignment('essay', grant.id);
  get.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({ data: { ...manifest([]), complete: false } });
  for (let i = 0; i < 2; i++) {
    await expect(refreshCourseAccess(db, 'student')).rejects.toThrow();
    const catalog = await readStudentCatalog();
    expect(catalog.access).toBeUndefined();
    expect(catalog.courses.map(c => c.id)).toEqual([grant.id]);
    expect(catalog.modules.map(m => m.id)).toEqual(['essay']);
  }
  get.mockResolvedValueOnce({ data: manifest([]) });
  await refreshCourseAccess(db, 'student');
  expect(await db.cachedCourses.count()).toBe(0);
  expect(await db.cachedModules.count()).toBe(0);
  await seedAssignment('essay', grant.id);
  get.mockResolvedValueOnce({ data: { ...manifest([], 'off'), complete: false } });
  await expect(refreshCourseAccess(db, 'student')).rejects.toThrow();
  expect((await readStudentCatalog()).courses).toEqual([]);
  expect(await db.cachedModules.count()).toBe(1);
});

const saved = () => ({ ...manifest(), verifiedAt: new Date().toISOString() });

const invalidSnapshots: [string, () => Promise<string>][] = [
  ['corrupt ciphertext', async () => 'enc:broken'],
  ['wrong key', async () => {
    const sealed = await seal(saved());
    setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
    return sealed;
  }],
  ['invalid JSON', () => encryptText('not JSON')],
  ['wrong owner', () => seal({ ...saved(), ...manifest([grant], 'enforce', 'another') })],
  ['unknown mode', () => seal({ ...saved(), ...manifest([], 'unknown') })],
  ['incomplete', () => seal({ ...saved(), complete: false })],
  ['invalid revision', () => seal({ ...saved(), revision: manifest([]).revision })],
  ['invalid time', () => seal({ ...saved(), verifiedAt: 'invalid' })],
  ['duplicate grants', () => seal({ ...saved(), ...manifest([grant, grant]) })],
  ['invalid student grant', () => seal({ ...saved(), ...manifest([{ ...grant, cohorts: [] }]) })],
];

it.each(invalidSnapshots)('keeps saved lessons closed for a snapshot with %s', async (_, createRow) => {
  await seedAssignment('essay', grant.id);
  const essay = (await db.cachedModules.get('essay'))!;
  const sealed = await createRow();
  await db.privateCache.put({ id: 'course-access', sealed });
  await expect(readStudentCatalog()).rejects.toThrow();
  await expect(lessonWriteGuard(db, essay)).rejects.toThrow();
  expect(await db.cachedModules.count()).toBe(1);
  expect((await db.privateCache.get('course-access'))?.sealed).toBe(sealed);
});

it('repairs an unreadable snapshot only after a complete verified response', async () => {
  await seedAssignment('essay', grant.id);
  await db.privateCache.put({ id: 'course-access', sealed: 'enc:broken' });
  get.mockResolvedValueOnce({ data: { ...manifest([]), complete: false } });
  await expect(refreshCourseAccess(db, 'student')).rejects.toThrow();
  await expect(readStudentCatalog()).rejects.toThrow();
  expect(await db.cachedModules.count()).toBe(1);
  get.mockResolvedValueOnce({ data: manifest() });
  expect((await refreshCourseAccess(db, 'student')).changed).toBe(true);
  expect((await readStudentCatalog()).courses.map(c => c.id)).toEqual([grant.id]);
});

it('keeps the last verified copy through failure, partial results, malformed scopes and account mismatches', async () => {
  await db.cachedModules.put(lesson);
  get.mockResolvedValueOnce({ data: manifest() });
  const { snapshot } = await refreshCourseAccess(db, 'student');
  get.mockRejectedValueOnce(new Error('Offline'));
  await expect(refreshCourseAccess(db, 'student')).rejects.toThrow('Offline');
  for (const data of [
    { ...manifest([]), complete: false }, { ...manifest(), courses: [] },
    manifest([], 'enforce', 'another'), manifest([], 'unknown'),
    manifest([grant, grant]), manifest([{ ...grant, cohorts: [] }]),
  ]) {
    get.mockResolvedValueOnce({ data });
    await expect(refreshCourseAccess(db, 'student')).rejects.toThrow();
    expect(await readCourseAccess(db)).toEqual(snapshot);
    expect(await db.cachedModules.toArray()).toEqual([lesson]);
  }
});

it('does not prune educator data, an open catalog or a preparation snapshot', async () => {
  await db.cachedModules.put(lesson);
  for (const mode of ['off', 'prepare', 'enforce']) {
    get.mockResolvedValueOnce({ data: manifest([], mode) });
    await refreshCourseAccess(db, mode === 'enforce' ? 'educator' : 'student');
    expect(await db.cachedModules.toArray()).toEqual([lesson]);
  }
});

it('rolls back a withdrawal if committing the sealed manifest fails', async () => {
  await db.cachedModules.put(lesson);
  get.mockResolvedValueOnce({ data: manifest() }).mockResolvedValueOnce({ data: manifest([]) });
  const { snapshot } = await refreshCourseAccess(db, 'student');
  vi.spyOn(db.privateCache, 'put').mockRejectedValueOnce(new Error('Quota'));
  await expect(refreshCourseAccess(db, 'student')).rejects.toThrow('Quota');
  expect(await readCourseAccess(db)).toEqual(snapshot);
  expect(await db.cachedModules.toArray()).toEqual([lesson]);
  expect(await db.privateCache.count()).toBe(1);
});

it('withdraws independently on each device after reconnecting with the same account', async () => {
  const owner = db.ownerId!;
  const secondDevice = new IDBFactory();
  get.mockResolvedValue({ data: manifest() });
  for (const device of [firstDevice, secondDevice]) {
    Dexie.dependencies.indexedDB = device;
    activateAccount(owner);
    expect(await readCourseAccess(db)).toBeUndefined();
    await db.cachedModules.put(lesson);
    await refreshCourseAccess(db, 'student');
  }
  get.mockResolvedValue({ data: manifest([]) });
  await refreshCourseAccess(db, 'student');
  expect(await db.cachedModules.count()).toBe(0);
  Dexie.dependencies.indexedDB = firstDevice;
  activateAccount(owner);
  expect((await readCourseAccess(db))?.courses).toEqual([grant]);
  expect(await db.cachedModules.toArray()).toEqual([lesson]);
  await refreshCourseAccess(db, 'student');
  expect(await db.cachedModules.count()).toBe(0);
});

it('drops a late response after switching accounts', async () => {
  const owner = db.ownerId!;
  await db.cachedModules.put(lesson);
  get.mockImplementationOnce(async () => {
    const data = manifest([]);
    activateAccount(crypto.randomUUID());
    return { data };
  });
  await expect(refreshCourseAccess(db, 'student')).rejects.toThrow('Inactive account');
  expect(await readCourseAccess(db)).toBeUndefined();
  activateAccount(owner);
  expect(await readCourseAccess(db)).toBeUndefined();
  expect(await db.cachedModules.toArray()).toEqual([lesson]);
});

it('rejects an in-flight grant if a second tab committed a withdrawal without Web Locks', async () => {
  const other = new AsalaHubDatabase(db.ownerId);
  const withdrawn = { ...manifest([]), verifiedAt: new Date().toISOString() };
  get.mockImplementationOnce(async () => {
    await other.privateCache.put({ id: 'course-access', sealed: await seal(withdrawn) });
    other.close();
    return { data: manifest() };
  });
  await expect(refreshCourseAccess(db, 'student')).rejects.toThrow('Course access changed');
  expect(await readCourseAccess(db)).toEqual(withdrawn);
});

it('serializes refreshes for the account and releases the lock after a failed request', async () => {
  const request = vi.fn((_name, _options, run) => run());
  vi.stubGlobal('navigator', { locks: { request } });
  let fail!: (error: Error) => void;
  const delayed = new Promise((_, reject) => { fail = reject; });
  get.mockReturnValueOnce(delayed).mockResolvedValueOnce({ data: manifest() });
  const first = refreshCourseAccess(db, 'student');
  const next = refreshCourseAccess(db, 'student');
  await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  expect(request).toHaveBeenCalledExactlyOnceWith('asala:course-access:' + db.name,
    { signal: db.abort.signal }, expect.any(Function));
  fail(new Error('Connection lost'));
  await expect(first).rejects.toThrow('Connection lost');
  await expect(next).resolves.toMatchObject({ changed: true, snapshot: manifest() });
  expect(request).toHaveBeenCalledTimes(2);
  expect(localStorage.setItem).toHaveBeenCalledWith('asala:course-access-updated', expect.any(String));
});
