import { readCourseAccess, type CourseAccess } from './courseAccess';
import type { AsalaHubDatabase, CachedCourse, CachedModule, TransactionLogItem } from './db';
import { assertActive } from './offline';

const unsent = (log: TransactionLogItem) => log.status === 'pending' || log.status === 'failed';
const curriculumActions = new Set<TransactionLogItem['action']>(
  ['CREATE_MODULE', 'UPDATE_MODULE', 'CREATE_ASSIGNMENT', 'UPDATE_ASSIGNMENT']);

function openCatalog(access?: CourseAccess) {
  return access?.mode === 'off' || access?.mode === 'prepare';
}

function owned(access: CourseAccess | undefined, id: string) {
  return !!access?.courses.some(c => c.id === id && !c.cohorts.length);
}

// Courses this account created on this device that the latest snapshot cannot
// yet confirm. Only this account's UPDATE_COURSE rows count as authorship.
async function localCourses(store: AsalaHubDatabase, access?: CourseAccess) {
  const created = new Map<string, TransactionLogItem[]>();
  await store.transactionLogs.where('action').equals('UPDATE_COURSE').each(log => {
    if (log.ownerId !== store.ownerId || log.entityType !== 'course' || log.status === 'superseded') return;
    created.set(log.entityId, [...created.get(log.entityId) ?? [], log]);
  });
  if (!created.size) return new Set<string>();
  // Lessons waiting to upload keep their course open even after the course
  // itself synced, so the author can still review and retry them.
  // Read keys only: lessons can include media.
  const lessonIds = new Map<string, string>();
  for (const courseId of created.keys()) {
    const keys = await store.cachedModules.where('courseId').equals(courseId).primaryKeys();
    keys.forEach(key => lessonIds.set(String(key), courseId));
  }
  const busy = new Set<string>();
  if (lessonIds.size) {
    await store.transactionLogs.where('entityId').anyOf([...lessonIds.keys()]).each(log => {
      if (log.ownerId === store.ownerId && curriculumActions.has(log.action) && unsent(log)) {
        busy.add(lessonIds.get(log.entityId)!);
      }
    });
  }
  const ids = new Set<string>();
  for (const [id, logs] of created) {
    // Before any verified snapshot, the account's own accepted creations are
    // still safe: they are not part of the shared pre-upgrade catalog.
    if (!access || busy.has(id) || logs.some(log => unsent(log) ||
        Date.parse(log.timestamp) > Date.parse(access.verifiedAt))) ids.add(id);
  }
  return ids;
}

export interface AuthoringCatalog {
  courses: CachedCourse[];
  modules: CachedModule[];
  selectedId: string | null;
  /** The preferred course was requested but is not authorable now. */
  preferredMissing: boolean;
  confirmed: boolean;
}

export async function authoringCatalog(store: AsalaHubDatabase, preferred: string | null): Promise<AuthoringCatalog> {
  assertActive(store);
  return store.transaction('r', store.privateCache, store.cachedCourses, store.cachedModules, store.transactionLogs, async () => {
    const access = await readCourseAccess(store);
    let courses: CachedCourse[];
    if (openCatalog(access)) {
      courses = await store.cachedCourses.toArray();
    } else {
      // A pre-upgrade catalog also contains other teachers' material. Only
      // current owned IDs and this account's own creations are safe to open.
      const ids = await localCourses(store, access);
      access?.courses.forEach(c => { if (!c.cohorts.length) ids.add(c.id); });
      courses = (await store.cachedCourses.bulkGet([...ids].sort())).filter((row): row is CachedCourse => !!row);
    }
    const match = courses.find(c => c.id === preferred);
    const selected = match ?? courses[0];
    const modules = selected
      ? await store.cachedModules.where('courseId').equals(selected.id).sortBy('sequenceOrder') : [];
    assertActive(store);
    return {
      courses, modules, selectedId: selected?.id ?? null,
      preferredMissing: !!preferred && !match, confirmed: !!access,
    };
  });
}

// Recheck inside enqueue's transaction. An editor opened while the catalog
// was public may still be saving when a new ownership snapshot arrives.
export async function assertAuthoringCourse(store: AsalaHubDatabase, id: string) {
  const access = await readCourseAccess(store);
  if (!await store.cachedCourses.get(id)) throw new Error('Course unavailable');
  if (openCatalog(access) || owned(access, id)) return;
  if (!(await localCourses(store, access)).has(id)) throw new Error('Course unavailable');
}
