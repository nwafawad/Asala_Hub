import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, db, type CachedModule, type TransactionLogItem } from '@/lib/db';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import { dictionary } from '@/lib/dictionary';
import { enqueue } from '@/lib/offline';
import { assertAuthoringCourse, authoringCatalog } from '@/lib/authoringCourses';
import { CourseBuilder } from '@/components/educator/CourseBuilder';
import { AssignmentStudio } from '@/components/educator/AssignmentStudio';
import { confirmCourses } from './studentCatalogFixture';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/InfoTooltip', () => ({ InfoTooltip: () => null }));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary.en, language: 'en' }) }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: toast }) }));

const curriculum = dictionary.en.educator.curriculum;
const owned = (id: string) => ({ id, educator_name: 'Me', cohorts: [] });
const past = '2020-01-01T00:00:00.000Z';
let root: ReactTestRenderer | undefined;
const text = () => JSON.stringify(root!.toJSON());
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
// liveQuery delivers changes asynchronously; poll instead of relying on timing.
async function until(check: () => void) {
  for (let i = 0; i < 100; i++) {
    try { check(); return; } catch { await settle(); }
  }
  check();
}

async function course(id: string) {
  await db.cachedCourses.put({ id, title: 'Course ' + id, code: id, educatorName: 'Faculty',
    moduleCount: 1, isCachedOffline: true, sizeMb: 1, updatedAt: past });
}

async function lesson(id: string, courseId: string, extra: Partial<CachedModule> = {}) {
  await db.cachedModules.put({ id, courseId, title: 'Lesson ' + id, type: 'assignment', sequenceOrder: 1,
    sizeMb: 1, isCachedOffline: true, content: 'Instructions', points: 10, assignmentSchema: {
      instructions: 'Instructions', maxFileSizeMb: 10, rubricCriteria: [{ criterion: 'A' }],
    }, ...extra } as CachedModule);
}

async function log(entityId: string, status: TransactionLogItem['status'], extra: Partial<TransactionLogItem> = {}) {
  await db.transactionLogs.add({ offlineId: crypto.randomUUID(), ownerId: db.ownerId!, action: 'UPDATE_COURSE',
    entityType: 'course', entityId, payload: {}, timestamp: past, status, ...extra });
}

async function seedCatalog() {
  // A pre-upgrade device caches every teacher's course.
  for (const id of ['other', 'owned', 'draft', 'accepted', 'busy']) await course(id);
  await lesson('other-lesson', 'other');
  await lesson('busy-lesson', 'busy');
  await log('draft', 'pending');
  await log('accepted', 'synced', { serverSeqNum: 1 });
  await log('busy', 'synced', { serverSeqNum: 2 });
  await log('busy-lesson', 'pending', { action: 'UPDATE_ASSIGNMENT', entityType: 'assignment' });
  // Neither another account's log nor this author's edit to a foreign course proves ownership.
  await log('other', 'pending', { ownerId: 'someone-else' });
  await log('other-lesson', 'pending', { action: 'UPDATE_ASSIGNMENT', entityType: 'assignment' });
}

const ids = async (preferred: string | null = null) =>
  (await authoringCatalog(db, preferred)).courses.map(c => c.id).sort();

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal('navigator', { onLine: true });
  toast.mockReset();
  activateAccount(crypto.randomUUID());
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  await seedCatalog();
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  zeroKey();
  activateAccount(null);
  vi.unstubAllGlobals();
});

it('hides the pre-upgrade catalog until verified and requires ownership when enforced', async () => {
  const before = await authoringCatalog(db, 'other');
  expect(before.confirmed).toBe(false);
  expect(before.preferredMissing).toBe(true);
  expect(before.courses.map(c => c.id).sort()).toEqual(['accepted', 'busy', 'draft']);

  await confirmCourses('enforce', [owned('owned')]);
  // The accepted course predates this snapshot and is not listed, so it is no longer owned.
  // A course with unsent lessons stays open so the author can review them.
  expect(await ids()).toEqual(['busy', 'draft', 'owned']);

  await confirmCourses('prepare', []);
  expect(await ids()).toEqual(['accepted', 'busy', 'draft', 'other', 'owned']);
});

it('rechecks ownership inside the queue and writes nothing for a foreign course', async () => {
  await confirmCourses('enforce', [owned('owned')]);
  const item = (courseId: string): TransactionLogItem => ({ offlineId: crypto.randomUUID(),
    action: 'CREATE_MODULE', entityType: 'module', entityId: 'new-' + courseId,
    payload: { courseId }, timestamp: new Date().toISOString(), status: 'pending' });
  const save = (courseId: string) => enqueue(db, item(courseId),
    () => lesson('new-' + courseId, courseId), () => assertAuthoringCourse(db, courseId));
  const logs = await db.transactionLogs.count();

  await expect(save('other')).rejects.toThrow('Course unavailable');
  await expect(save('accepted')).rejects.toThrow('Course unavailable');
  expect(await db.cachedModules.get('new-other')).toBeUndefined();
  expect(await db.transactionLogs.count()).toBe(logs);

  await save('owned');
  await save('draft');
  expect(await db.transactionLogs.where('entityId').anyOf(['new-owned', 'new-draft']).count()).toBe(2);
});

it('reacts to new grants and keeps an open editor when the course is withdrawn', async () => {
  await act(async () => { root = create(<CourseBuilder />); });
  await until(() => expect(text()).toContain(curriculum.confirmOwnership));
  expect(text()).not.toContain('Course owned');
  expect(text()).not.toContain('Course other');

  await confirmCourses('enforce', [owned('owned')]);
  await until(() => expect(text()).toContain('Course owned'));
  expect(text()).not.toContain(curriculum.confirmOwnership);
  expect(text()).not.toContain('Course other');

  await act(async () => {
    root!.root.findAllByType('button').find(b => 'aria-pressed' in b.props &&
      b.findAll(node => node.children.includes('Course owned')).length > 0)!.props.onClick();
  });
  await lesson('owned-lesson', 'owned', { title: 'Original' });
  await until(() => expect(root!.root.findAllByProps({ title: 'Edit Assignment' }).length).toBeGreaterThan(0));
  await act(async () => { root!.root.findByProps({ title: 'Edit Assignment' }).props.onClick(); });
  await act(async () => {
    root!.root.findByProps({ value: 'Original' }).props.onChange({ target: { value: 'Edited offline' } });
  });

  await confirmCourses('enforce', []);
  await until(() => expect(text()).toContain(curriculum.courseUnavailable));
  expect(root!.root.findAllByType(AssignmentStudio)).toHaveLength(1);

  const saveButton = () => root!.root.findAllByType('button').find(button =>
    button.findAllByType('span').some(label => label.children.includes('Save Assignment')))!;
  const logs = await db.transactionLogs.count();
  await act(async () => { await saveButton().props.onClick(); });
  expect(toast.mock.calls.some(call => call[0] === curriculum.courseUnavailableTitle)).toBe(true);
  expect(await db.transactionLogs.count()).toBe(logs);
  expect((await db.cachedModules.get('owned-lesson'))?.title).toBe('Original');
  expect(root!.root.findByProps({ value: 'Edited offline' })).toBeDefined();

  await confirmCourses('enforce', [owned('owned')]);
  await until(() => expect(text()).not.toContain(curriculum.courseUnavailable));
  await act(async () => { await saveButton().props.onClick(); });
  await until(() => expect(root!.root.findAllByType(AssignmentStudio)).toHaveLength(0));
  expect((await db.cachedModules.get('owned-lesson'))?.title).toBe('Edited offline');
  expect(await db.transactionLogs.where('entityId').equals('owned-lesson').count()).toBe(1);
});
