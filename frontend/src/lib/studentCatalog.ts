import { liveQuery } from 'dexie';
import { ASALA_STORAGE_UPDATED_EVENT } from './events';
import { db, type AsalaHubDatabase, type CachedCourse, type CachedModule } from './db';
import { assertCourseAccessCurrent, readCourseAccess, type CourseAccess } from './courseAccess';
import { assertActive } from './offline';

export type StudentCourse = CachedCourse & { cohorts: { id: string; name: string }[] };

export function permitsCourse(access: CourseAccess | undefined, id: string): access is CourseAccess {
  return !!access && (access.mode !== 'enforce' || access.courses.some(course => course.id === id));
}

// A v10 cache predates access checks. Only an explicit open-catalog snapshot
// allows every cached course. Never store the decrypted cohort names on a course.
export async function readStudentCatalog(store = db) {
  assertActive(store);
  const access = await readCourseAccess(store);
  const courses: StudentCourse[] = [];
  const modules: CachedModule[] = [];
  if (!access || access.actor_id !== store.ownerId) return { courses, modules, access: undefined };
  const grants = new Map(access.courses.map(course => [course.id, course]));
  const cached = access.mode === 'enforce'
    ? await store.cachedCourses.bulkGet([...grants.keys()]) : await store.cachedCourses.toArray();
  for (const course of cached) {
    if (!course) continue;
    const grant = grants.get(course.id);
    courses.push({ ...course, educatorName: grant?.educator_name ?? course.educatorName, cohorts: grant?.cohorts ?? [] });
  }
  if (courses.length) {
    const lessons = await store.cachedModules.where('courseId').anyOf(courses.map(c => c.id)).toArray();
    for (const lesson of lessons) modules.push(lesson);
  }
  assertActive(store);
  return { courses, modules, access };
}

// Called before encrypting a submission or quiz attempt. The returned check
// runs in the same transaction as the queue insert, after any slow file work.
export async function lessonWriteGuard(store: AsalaHubDatabase, lesson: CachedModule) {
  assertActive(store);
  const access = await readCourseAccess(store);
  if (!permitsCourse(access, lesson.courseId)) throw new Error('Course unavailable');
  return async () => {
    assertActive(store);
    await assertCourseAccessCurrent(store, access);
    const current = await store.cachedModules.get(lesson.id);
    if (!current || current.courseId !== lesson.courseId || current.type !== lesson.type ||
        (current.assessmentGeneration ?? 0) !== (lesson.assessmentGeneration ?? 0)) {
      throw new Error('Lesson changed');
    }
  };
}

// Watch the encrypted manifest itself so revocations in another tab also
// arrive on devices where localStorage is unavailable.
export function observeStudentStorage(store: AsalaHubDatabase, refresh: () => void) {
  const subscription = liveQuery(() => store.privateCache.get('course-access')).subscribe({
    next: refresh, error: refresh,
  });
  window.addEventListener(ASALA_STORAGE_UPDATED_EVENT, refresh);
  return () => {
    subscription.unsubscribe();
    window.removeEventListener(ASALA_STORAGE_UPDATED_EVENT, refresh);
  };
}
