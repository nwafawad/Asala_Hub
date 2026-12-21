import type { CourseReadDTO } from '@/types/api';
import { api } from './api';
import { holdIfUnchanged } from './passwordRecovery';
import { readCourseAccess } from './courseAccess';
import { waitForCrypto, type AsalaHubDatabase } from './db';
import { assertActive, seal, unseal } from './offline';

export type RosterStudent = {
  student_id: string;
  full_name: string;
  email: string;
  cohort_ids: string[];
};

export type CourseRoster = {
  course_id: string;
  revision: string;
  total: number;
  cohorts: { id: string; name: string; code?: string; term?: string }[];
  students: RosterStudent[];
  verifiedAt: string;
};

export type OwnedCourse = Pick<CourseReadDTO, 'id' | 'title'>;
type RosterPage = Omit<CourseRoster, 'verifiedAt'>;
const ownedKey = 'educator-courses';
const rosterKey = (course: string) => 'course-roster:' + course;
const pageSize = 100;

async function cached<T>(store: AsalaHubDatabase, id: string) {
  assertActive(store);
  const row = await store.privateCache.get(id);
  assertActive(store);
  if (!row) return;
  const saved = await unseal<{ actor: string; data: T }>(row.sealed).catch(async () => {
    await holdIfUnchanged(store, { kind: 'cache', row });
    return undefined;
  });
  assertActive(store);
  if (!saved) return;
  if (saved.actor !== store.ownerId) throw new Error('Unexpected register owner');
  return saved.data;
}

export class RegisterChangedError extends Error {
  constructor() { super('Register changed during refresh'); }
}

// Raised locally when a newer owned-course list drops the course mid-refresh.
export class RosterUnavailableError extends Error {
  constructor(readonly reason: 'disabled' | 'denied') { super('Register unavailable'); }
}

// Only the explicit server code means the register is switched off. Any other
// 404 (for example a deleted course) is treated as a denial, like 403.
export function rosterDenial(error: unknown): 'disabled' | 'denied' | undefined {
  if (error instanceof RosterUnavailableError) return error.reason;
  const response = (error as { response?: { status?: number; data?: { code?: unknown } | null } } | null)?.response;
  if (response?.status === 404 && response.data?.code === 'ROSTER_DISABLED') return 'disabled';
  if (response?.status === 403 || response?.status === 404) return 'denied';
}

type ReplaceOptions<T> = {
  valid: (data: T) => boolean;
  // Both run inside the commit transaction, after the compare-and-swap check.
  allow?: () => Promise<boolean>;
  afterWrite?: (data: T) => Promise<void>;
};

// Seal the entire verified snapshot before committing. A concurrent refresh
// in another tab must not be overwritten by an older, slower response.
async function replace<T>(store: AsalaHubDatabase, id: string, load: () => Promise<T>, options: ReplaceOptions<T>) {
  assertActive(store);
  const verifier = store.verifier;
  const previous = await store.privateCache.get(id);
  assertActive(store);
  const commit = (entry?: { data: T; sealed: string }) =>
    store.transaction('rw', store.privateCache, async (): Promise<'written' | 'changed' | 'refused'> => {
      const current = await store.privateCache.get(id);
      assertActive(store);
      if (verifier !== store.verifier || current?.sealed !== previous?.sealed) return 'changed';
      if (entry && options.allow && !await options.allow()) {
        assertActive(store);
        await store.privateCache.delete(id);
        return 'refused';
      }
      assertActive(store);
      if (entry) await store.privateCache.put({ id, sealed: entry.sealed });
      else await store.privateCache.delete(id);
      if (entry && options.afterWrite) await options.afterWrite(entry.data);
      assertActive(store);
      return 'written';
    });
  const data = await load().catch(async error => {
    // A denied course or disabled register replaces the previous permission.
    // A delayed denial must not erase a newer confirmation in a different tab,
    // but this caller still reports the denial rather than any cached copy.
    assertActive(store);
    if (rosterDenial(error)) await commit();
    throw error;
  });
  assertActive(store);
  const sealed = await seal({ actor: store.ownerId, data });
  assertActive(store);
  const result = await commit({ data, sealed });
  assertActive(store);
  if (result === 'refused') throw new RosterUnavailableError('denied');
  if (result === 'changed') {
    // Another tab committed first. Show its verified snapshot, not ours or a
    // stale copy. If it cleared the entry, report the conflict instead.
    const winner = await cached<T>(store, id).catch(() => undefined);
    assertActive(store);
    if (winner !== undefined && options.valid(winner)) return winner;
    throw new RegisterChangedError();
  }
  return data;
}

const rosterPrefix = 'course-roster:';

// Runs inside the owned-list commit. Drop registers for courses that are no
// longer owned, or every register once a verified access snapshot is off.
async function purgeRosters(store: AsalaHubDatabase, owned: OwnedCourse[]) {
  const access = await readCourseAccess(store).catch(() => undefined);
  assertActive(store);
  const keep = new Set(access?.mode === 'off' ? [] : owned.map(course => rosterKey(course.id)));
  const keys = await store.privateCache.where('id').startsWith(rosterPrefix).primaryKeys();
  assertActive(store);
  await store.privateCache.bulkDelete(keys.filter(key => !keep.has(key)));
}

// Refuse a register if a newer owned-course list committed during the fetch
// and no longer contains the course.
async function stillOwned(store: AsalaHubDatabase, courseId: string, before?: { sealed: string }) {
  const row = await store.privateCache.get(ownedKey);
  assertActive(store);
  if (row?.sealed === before?.sealed) return true;
  if (!row) return false;
  const saved = await waitForCrypto(() => unseal<{ actor: string; data: OwnedCourse[] }>(row.sealed)).catch(() => undefined);
  assertActive(store);
  return !!saved && saved.actor === store.ownerId && Array.isArray(saved.data) && saved.data.some(course => course.id === courseId);
}

async function page<T>(store: AsalaHubDatabase, path: string, skip: number, filter = {}) {
  assertActive(store);
  const { data } = await api.get<T>(path, {
    headers: { 'X-Asala-Actor': store.ownerId }, signal: store.abort.signal,
    params: { skip, limit: pageSize, ...filter },
  });
  assertActive(store);
  return data;
}

export async function readOwnedCourses(store: AsalaHubDatabase) {
  const access = await readCourseAccess(store);
  const saved = await cached<OwnedCourse[]>(store, ownedKey);
  if (access?.mode !== 'enforce') return saved;
  // The enforced educator manifest contains only owned, published courses.
  // Its IDs can also recover titles on a first offline visit to this screen.
  const remaining = new Set(access.courses.map(course => course.id));
  const owned = saved?.filter(course => remaining.delete(course.id)) ?? [];
  if (remaining.size) {
    const rows = await store.cachedCourses.bulkGet([...remaining]);
    assertActive(store);
    for (const course of rows) if (course) owned.push({ id: course.id, title: course.title });
  }
  return owned;
}

export function refreshOwnedCourses(store: AsalaHubDatabase) {
  return replace(store, ownedKey, async () => {
    const owned = new Map<string, OwnedCourse>();
    for (;;) {
      const rows = await page<CourseReadDTO[]>(store, '/courses/', owned.size, { educator_id: store.ownerId });
      if (!Array.isArray(rows) || rows.length > pageSize) throw new Error('Invalid course page');
      for (const row of rows) {
        if (!row?.id || typeof row.title !== 'string' || row.educator_id !== store.ownerId || owned.has(row.id))
          throw new Error('Unexpected course in educator list');
        owned.set(row.id, { id: row.id, title: row.title });
      }
      if (rows.length < pageSize) return [...owned.values()];
    }
  }, { valid: Array.isArray, afterWrite: owned => purgeRosters(store, owned) });
}

export async function readCourseRoster(store: AsalaHubDatabase, courseId: string) {
  const access = await readCourseAccess(store);
  if (access?.mode === 'off' || (access?.mode === 'enforce' && !access.courses.some(c => c.id === courseId))) return;
  const saved = await cached<CourseRoster>(store, rosterKey(courseId));
  return saved?.course_id === courseId ? saved : undefined;
}

export async function refreshCourseRoster(store: AsalaHubDatabase, courseId: string) {
  assertActive(store);
  const ownedBefore = await store.privateCache.get(ownedKey);
  return replace(store, rosterKey(courseId), async (): Promise<CourseRoster> => {
    const path = '/courses/' + encodeURIComponent(courseId) + '/roster';
    const students: RosterStudent[] = [];
    const seen = new Set<string>();
    let first: RosterPage | undefined;
    do {
      const data = await page<RosterPage>(store, path, students.length);
      first ??= data;
      if (data?.course_id !== courseId || typeof data.revision !== 'string' || !data.revision ||
          !Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.cohorts) ||
          !Array.isArray(data.students) || data.students.length !== Math.min(pageSize, data.total - students.length) ||
          data.revision !== first.revision || data.total !== first.total ||
          JSON.stringify(data.cohorts) !== JSON.stringify(first.cohorts)) throw new Error('Incomplete register');
      const groups = new Set(data.cohorts.map(group => group.id));
      if (groups.size !== data.cohorts.length || data.cohorts.some(group => !group.id || typeof group.name !== 'string' ||
          (group.code !== undefined && typeof group.code !== 'string') ||
          (group.term !== undefined && typeof group.term !== 'string')))
        throw new Error('Invalid cohort list');
      for (const row of data.students) {
        if (!row?.student_id || seen.has(row.student_id) || typeof row.full_name !== 'string' ||
            typeof row.email !== 'string' || !Array.isArray(row.cohort_ids) || !row.cohort_ids.length ||
            new Set(row.cohort_ids).size !== row.cohort_ids.length || row.cohort_ids.some(id => !groups.has(id)))
          throw new Error('Invalid register row');
        seen.add(row.student_id);
        students.push(row);
      }
    } while (students.length < first.total);
    return { ...first, students, verifiedAt: new Date().toISOString() };
  }, {
    valid: roster => roster?.course_id === courseId && Array.isArray(roster.students),
    allow: () => stillOwned(store, courseId, ownedBefore),
  });
}
