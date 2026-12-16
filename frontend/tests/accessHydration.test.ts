import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, db } from '@/lib/db';
import { refreshCourseAccess, saveLessonNotes } from '@/lib/courseAccess';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import { catalogIncomplete, rehydrateStorage } from '@/lib/rehydrate';
import { readStudentCatalog } from '@/lib/studentCatalog';
import { enqueue } from '@/lib/offline';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get } }));

const course = { id: crypto.randomUUID(), title: 'Programming' };
const lesson = { id: crypto.randomUUID(), course_id: course.id, content_type: 'reading', title: 'Reading',
  content: 'Lecture', order_index: 1 };
let enrolled = true;
async function snapshot() {
  const courses = enrolled ? [{ id: course.id, educator_name: 'المعلم',
    cohorts: [{ id: 'year-1', name: 'الفوج الأول' }] }] : [];
  const actor_id = db.ownerId;
  const mode = 'enforce';
  const revision = Buffer.from(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify([actor_id, mode, courses])))).toString('hex');
  return { actor_id, mode, courses, complete: true, revision };
}

beforeEach(async () => {
  enrolled = true;
  activateAccount(crypto.randomUUID());
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', new EventTarget());
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  get.mockReset().mockImplementation(async (path: string) => {
    if (path === '/auth/me/course-access') return { data: await snapshot() };
    if (path === '/courses/') return { data: [course] };
    if (path.endsWith('/modules/full')) return { data: [lesson] };
    return { data: [] };
  });
  await refreshCourseAccess(db, 'student');
});

afterEach(() => {
  zeroKey();
  activateAccount(null);
  vi.unstubAllGlobals();
});

it('discards a lesson download delayed through withdrawal and reopens preserved notes on restoration', async () => {
  await rehydrateStorage(true);
  const current = await readStudentCatalog();
  expect(current.courses[0].cohorts[0].name).toBe('الفوج الأول');
  await db.cachedModules.update(lesson.id, { userNotes: 'Personal', isCompleted: true });
  await enqueue(db, { entityType: 'module_progress', entityId: lesson.id, offlineId: crypto.randomUUID(),
    action: 'COMPLETE_MODULE', payload: { isCompleted: true }, timestamp: new Date().toISOString(), status: 'failed',
    errorMessage: 'enrollment_required' });
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  get.mockResolvedValueOnce({ data: [course] }).mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { data: [lesson] };
  });
  const delayed = rehydrateStorage(true);
  await started.promise;
  enrolled = false;
  await refreshCourseAccess(db, 'student');
  release.resolve();
  await delayed;
  expect((await readStudentCatalog()).courses).toHaveLength(0);
  expect(await db.cachedModules.count()).toBe(0);
  expect(await db.cachedCourses.count()).toBe(0);
  await saveLessonNotes(db, lesson.id, 'Personal edit');
  expect(await db.cachedModules.count()).toBe(0);
  expect(JSON.stringify(await db.privateCache.toArray())).not.toContain('Personal');
  enrolled = true;
  await refreshCourseAccess(db, 'student');
  await rehydrateStorage(true);
  expect(await db.cachedModules.get(lesson.id)).toMatchObject({ userNotes: 'Personal edit', isCompleted: true });
  expect((await db.transactionLogs.toArray())[0].errorMessage).toBe('enrollment_required');
});

it('retains prior content on incomplete pulls and marks the catalog for another refresh', async () => {
  await rehydrateStorage(true);
  expect(catalogIncomplete(db)).toBe(false);
  get.mockRejectedValueOnce(new Error('Unavailable'));
  await rehydrateStorage(true);
  expect(catalogIncomplete(db)).toBe(true);
  expect((await readStudentCatalog()).modules[0].content).toBe('Lecture');
  await rehydrateStorage(true);
  expect(catalogIncomplete(db)).toBe(false);
});

it('flags missing submission data even when the course and all its lessons arrived', async () => {
  get.mockResolvedValueOnce({ data: [course] }).mockResolvedValueOnce({ data: [lesson] })
    .mockRejectedValueOnce(new Error('Interrupted submission page'));
  await rehydrateStorage(true);
  expect((await readStudentCatalog()).courses).toHaveLength(1);
  expect(catalogIncomplete(db)).toBe(true);
  await rehydrateStorage(true);
  expect(catalogIncomplete(db)).toBe(false);
});
