import { db } from '@/lib/db';
import type { CourseAccess } from '@/lib/courseAccess';
import { seal } from '@/lib/offline';

export async function confirmCourses(mode: CourseAccess['mode'] = 'off', courses: CourseAccess['courses'] = []) {
  const actor_id = db.ownerId!;
  const bytes = new TextEncoder().encode(JSON.stringify([actor_id, mode, courses]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const revision = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
  const snapshot: CourseAccess = { actor_id, mode, complete: true, revision, courses, verifiedAt: new Date().toISOString() };
  await db.privateCache.put({ id: 'course-access', sealed: await seal(snapshot) });
  return snapshot;
}

export async function seedAssignment(id: string, courseId = 'course', title = 'Essay') {
  await db.cachedCourses.put({ id: courseId, title: 'Course ' + courseId, code: courseId, educatorName: 'Faculty',
    moduleCount: 1, isCachedOffline: true, sizeMb: 1, updatedAt: new Date().toISOString() });
  await db.cachedModules.put({ id, title, courseId, type: 'assignment', sequenceOrder: 1, sizeMb: 1,
    isCachedOffline: true, content: 'Private lesson instructions' });
}
