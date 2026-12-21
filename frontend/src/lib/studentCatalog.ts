import { liveQuery } from 'dexie';
import { ASALA_STORAGE_UPDATED_EVENT } from './events';
import { db, type AsalaHubDatabase, type CachedCourse, type CachedModule } from './db';
import { assertCourseAccessCurrent, readCourseAccess, type CourseAccess } from './courseAccess';
import { assertActive } from './offline';

export type StudentCourse = CachedCourse & { cohorts: { id: string; name: string }[] };

export function permitsCourse(access: CourseAccess | undefined, id: string) {
  return access === undefined || access.mode !== 'enforce' || access.courses.some(course => course.id === id);
}

// An upgraded account can use its own cache until its first successful check.
// An unreadable snapshot throws instead of taking this fallback.
export async function readStudentCatalog(store = db) {
  assertActive(store);
  const access = await readCourseAccess(store, 'student');
  const courses: StudentCourse[] = [];
  const modules: CachedModule[] = [];
  const grants = new Map(access?.courses.map(course => [course.id, course]));
  const cached = access?.mode === 'enforce'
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

// A first snapshot can confirm an edit already in progress. Keep the strict
// revision check for edits that started with a verified snapshot.
export async function assertStudentCourseCurrent(store: AsalaHubDatabase, access: CourseAccess | undefined, id: string) {
  if (access) return assertCourseAccessCurrent(store, access);
  if (!permitsCourse(await readCourseAccess(store, 'student'), id)) throw new Error('Course unavailable');
}

// Called before encrypting a submission or quiz attempt. The returned check
// runs in the same transaction as the queue insert, after any slow file work.
export async function lessonWriteGuard(store: AsalaHubDatabase, lesson: CachedModule) {
  assertActive(store);
  const access = await readCourseAccess(store, 'student');
  if (!permitsCourse(access, lesson.courseId)) throw new Error('Course unavailable');
  return async () => {
    assertActive(store);
    await assertStudentCourseCurrent(store, access, lesson.courseId);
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
