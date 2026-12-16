import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, AsalaHubDatabase, db } from '@/lib/db';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import {
  readCourseRoster, readOwnedCourses, refreshCourseRoster, refreshOwnedCourses, rosterDenial,
} from '@/lib/roster';
import { seal } from '@/lib/offline';
import { useCourseRoster } from '@/hooks/useCourseRoster';
import { dictionary, type Language } from '@/lib/dictionary';
import { CohortRoster } from '@/components/educator/CohortRoster';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get } }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: db.ownerId, role: 'educator' }, isOfflineSession: !navigator.onLine }),
}));
vi.mock('@/context/SyncContext', () => ({ useSync: () => ({ isOnline: navigator.onLine }) }));
let language: Language = 'en';
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ language, t: dictionary[language] }) }));

const course = 'course-1';
const cohorts = [{ id: 'a', name: 'Group A' }, { id: 'b', name: 'Group B' }];
const student = (i: number) => ({
  student_id: 'student-' + i, full_name: i === 1 ? 'أَمل' : 'Student ' + i, email: 'learner' + i + '@example.org',
  cohort_ids: i === 1 ? ['a', 'b'] : ['a'],
});
const roster = (total = 2, offset = 0) => ({
  course_id: course, total, revision: 'original', cohorts,
  students: Array.from({ length: Math.min(total - offset, 100) }, (_, i) => student(offset + i)),
});
const owned = () => ({ id: course, title: 'Networks', educator_id: db.ownerId });

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal('navigator', { onLine: true });
  activateAccount(crypto.randomUUID());
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  get.mockReset().mockImplementation(async path => ({ data: path === '/courses/' ? [owned()] : roster() }));
});

afterEach(() => {
  activateAccount(null);
  zeroKey();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('lists only owned server courses and stores a complete multi-page roster encrypted per account', async () => {
  expect(await refreshOwnedCourses(db)).toEqual([{ id: course, title: 'Networks' }]);
  expect(get.mock.calls[0][1].params.educator_id).toBe(db.ownerId);
  get.mockResolvedValueOnce({ data: roster(101) }).mockResolvedValueOnce({ data: roster(101, 100) });
  const result = await refreshCourseRoster(db, course);
  expect(result.students).toHaveLength(101);
  expect(result.students[1].cohort_ids).toEqual(['a', 'b']);
  expect(get.mock.calls[2][1]).toMatchObject({
    params: { skip: 100, limit: 100 }, headers: { 'X-Asala-Actor': db.ownerId }, signal: db.abort.signal,
  });
  expect(await readCourseRoster(db, course)).toEqual(result);
  const raw = JSON.stringify(await db.privateCache.toArray());
  expect(raw).not.toMatch(/Networks|example.org|Group B|أَمل/);
  expect(await db.cohortEnrollments.count()).toBe(0);
  expect(await db.transactionLogs.count()).toBe(0);
  activateAccount(crypto.randomUUID());
  expect(await readOwnedCourses(db)).toBeUndefined();
  expect(await readCourseRoster(db, course)).toBeUndefined();
});

it('keeps the previous snapshot on short, mixed, duplicate and interrupted pages', async () => {
  const previous = await refreshCourseRoster(db, course);
  for (const invalid of [
    { ...roster(101, 100), students: [] },
    { ...roster(101, 100), students: [student(0)] },
    { ...roster(101, 100), revision: 'other' },
    { ...roster(101, 100), course_id: 'different' },
    { ...roster(101, 100), cohorts: [] },
  ]) {
    get.mockResolvedValueOnce({ data: roster(101) }).mockResolvedValueOnce({ data: invalid });
    await expect(refreshCourseRoster(db, course)).rejects.toThrow();
    expect(await readCourseRoster(db, course)).toEqual(previous);
  }
  get.mockResolvedValueOnce({ data: roster(101) }).mockRejectedValueOnce(new Error('Disconnected'));
  await expect(refreshCourseRoster(db, course)).rejects.toThrow('Disconnected');
  expect(await readCourseRoster(db, course)).toEqual(previous);
  get.mockResolvedValueOnce({ data: roster(0) });
  expect((await refreshCourseRoster(db, course)).students).toEqual([]);
  expect((await readCourseRoster(db, course))?.total).toBe(0);
});

it('rejects foreign courses, clears an unavailable roster and ignores a result after logout', async () => {
  get.mockResolvedValueOnce({ data: [{ ...owned(), educator_id: 'someone-else' }] });
  await expect(refreshOwnedCourses(db)).rejects.toThrow();
  expect(await readOwnedCourses(db)).toBeUndefined();
  for (const status of [403, 404]) {
    await refreshCourseRoster(db, course);
    get.mockRejectedValueOnce({ response: { status } });
    await expect(refreshCourseRoster(db, course)).rejects.toMatchObject({ response: { status } });
    expect(await readCourseRoster(db, course)).toBeUndefined();
  }
  get.mockImplementationOnce(async () => {
    activateAccount(crypto.randomUUID());
    return { data: roster() };
  });
  await expect(refreshCourseRoster(db, course)).rejects.toThrow('Inactive account');
  expect(await db.privateCache.count()).toBe(0);
});

it.each(['en', 'ar'] as const)('filters live and offline records without changing placement (%s)', async lang => {
  language = lang;
  const labels = dictionary[lang];
  let root!: ReactTestRenderer;
  const render = async () => {
    await act(async () => { root = create(<CohortRoster />); });
    // Selecting the first owned course starts a second read.
    for (let i = 0; i < 20 && !root.root.findAllByType('tbody').length; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    }
  };
  const output = () => JSON.stringify(root.toJSON());
  const search = (value: string) => act(async () => root.root.findByType('input').props.onChange({ target: { value } }));
  await render();
  try {
    expect(output()).toContain(labels.register.title);
    expect(root.root.findByType('tbody').findAllByType('tr')).toHaveLength(2);
    await search('أمل');
    expect(output()).toContain('learner1@example.org');
    expect(output()).not.toContain('learner0@example.org');
    await search('LEARNER0');
    expect(output()).toContain('learner0@example.org');
    await search('');
    const selector = () => root.root.findAllByType('select')[1];
    await act(async () => selector().props.onChange({ target: { value: 'b' } }));
    expect(output()).not.toContain('learner0@example.org');
    await act(async () => {
      root.root.findByType('button').props.onClick();
      await new Promise(resolve => setTimeout(resolve, 40));
    });
    expect(selector().props.value).toBe('b');
    expect(output()).not.toContain('learner0@example.org');
    expect(output()).toContain('learner1@example.org');
    expect(await db.transactionLogs.count()).toBe(0);
    await act(async () => root.unmount());
    get.mockClear();
    vi.stubGlobal('navigator', { onLine: false });
    await render();
    expect(output()).toContain('learner0@example.org');
    expect(output()).toContain(labels.educator.courseFilters.offline);
    expect(root.root.findByType('time').props.dateTime).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it('keeps a newer snapshot when a delayed denied request finishes last', async () => {
  await refreshCourseRoster(db, course);
  let deny!: () => void;
  get.mockImplementationOnce(() => new Promise((_, reject) => {
    deny = () => reject({ response: { status: 403 } });
  }));
  const old = refreshCourseRoster(db, course);
  await vi.waitFor(() => expect(deny).toBeDefined());
  get.mockResolvedValueOnce({ data: { ...roster(), revision: 'newer' } });
  await refreshCourseRoster(db, course);
  deny();
  // The caller still sees the denial, but the newer cache is not erased.
  await expect(old).rejects.toMatchObject({ response: { status: 403 } });
  expect((await readCourseRoster(db, course))?.revision).toBe('newer');
});

const rosterKeys = async () => (await db.privateCache.toCollection().primaryKeys())
  .filter(key => String(key).startsWith('course-roster:')).sort();

const sealedAccess = async (mode: 'off' | 'prepare') => db.privateCache.put({
  id: 'course-access',
  sealed: await seal({ actor_id: db.ownerId, mode, complete: true, revision: 'r', courses: [], verifiedAt: '' }),
});

it('purges dropped course registers, and all of them once access is verified off', async () => {
  const other = 'course-2';
  get.mockImplementation(async path => ({
    data: path === '/courses/' ? [owned(), { ...owned(), id: other }]
      : { ...roster(), course_id: path.includes(other) ? other : course },
  }));
  await refreshOwnedCourses(db);
  await refreshCourseRoster(db, course);
  await refreshCourseRoster(db, other);
  expect(await rosterKeys()).toEqual(['course-roster:' + course, 'course-roster:' + other]);
  // A failed list refresh purges nothing.
  get.mockRejectedValueOnce(new Error('Disconnected'));
  await expect(refreshOwnedCourses(db)).rejects.toThrow('Disconnected');
  expect(await rosterKeys()).toHaveLength(2);
  get.mockResolvedValueOnce({ data: [owned()] });
  await refreshOwnedCourses(db);
  expect(await rosterKeys()).toEqual(['course-roster:' + course]);
  await sealedAccess('prepare');
  get.mockResolvedValueOnce({ data: [owned()] });
  await refreshOwnedCourses(db);
  expect(await rosterKeys()).toEqual(['course-roster:' + course]);
  await sealedAccess('off');
  get.mockResolvedValueOnce({ data: [owned()] });
  await refreshOwnedCourses(db);
  expect(await rosterKeys()).toEqual([]);
});

it('does not purge from a list that lost the race or belongs to a previous account', async () => {
  await refreshCourseRoster(db, course);
  let finish!: () => void;
  get.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ data: [] }); }));
  const stale = refreshOwnedCourses(db);
  await vi.waitFor(() => expect(finish).toBeDefined());
  await refreshOwnedCourses(db);
  finish();
  // The winning tab's list is returned and its register survives.
  expect(await stale).toEqual([{ id: course, title: 'Networks' }]);
  expect(await rosterKeys()).toEqual(['course-roster:' + course]);

  const previous = db;
  get.mockImplementationOnce(async () => {
    activateAccount(crypto.randomUUID());
    return { data: [] };
  });
  await expect(refreshOwnedCourses(previous)).rejects.toThrow('Inactive account');
  const reopened = new AsalaHubDatabase(previous.ownerId);
  try {
    expect(await reopened.privateCache.get('course-roster:' + course)).toBeDefined();
  } finally {
    reopened.close();
  }
});

it('uses the winning register from a concurrent refresh', async () => {
  await refreshCourseRoster(db, course);
  let finish!: () => void;
  get.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ data: { ...roster(), revision: 'older' } });
  }));
  const slow = refreshCourseRoster(db, course);
  await vi.waitFor(() => expect(finish).toBeDefined());
  get.mockResolvedValueOnce({ data: { ...roster(), revision: 'newer' } });
  await refreshCourseRoster(db, course);
  finish();
  expect((await slow).revision).toBe('newer');
  expect((await readCourseRoster(db, course))?.revision).toBe('newer');
});

it('refuses a register for a course dropped by a list committed during the fetch', async () => {
  await refreshOwnedCourses(db);
  let finish!: () => void;
  get.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ data: roster() }); }));
  const slow = refreshCourseRoster(db, course);
  await vi.waitFor(() => expect(finish).toBeDefined());
  get.mockResolvedValueOnce({ data: [] });
  await refreshOwnedCourses(db);
  finish();
  const error = await slow.catch(e => e);
  expect(rosterDenial(error)).toBe('denied');
  expect(await rosterKeys()).toEqual([]);
});

it('only treats the explicit code as disabled', () => {
  expect(rosterDenial({ response: { status: 404, data: { code: 'ROSTER_DISABLED' } } })).toBe('disabled');
  expect(rosterDenial({ response: { status: 404, data: { detail: 'Course not found' } } })).toBe('denied');
  expect(rosterDenial({ response: { status: 404, data: null } })).toBe('denied');
  expect(rosterDenial({ response: { status: 403, data: { code: 'ROSTER_DISABLED' } } })).toBe('denied');
  expect(rosterDenial({ response: { status: 500 } })).toBeUndefined();
  expect(rosterDenial(new Error('Disconnected'))).toBeUndefined();
});

type Probe = ReturnType<typeof useCourseRoster>;
async function renderProbe() {
  const seen: { current?: Probe } = {};
  function View() { seen.current = useCourseRoster(course); return null; }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<View />); });
  const settle = async () => {
    for (let i = 0; i < 20 && seen.current?.loading; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    }
  };
  await settle();
  return { seen, root, settle };
}

it.each([
  [{ status: 404, data: { code: 'ROSTER_DISABLED' } }, { disabled: true, error: false }],
  [{ status: 404, data: { detail: 'Course not found' } }, { disabled: false, error: true }],
  [{ status: 403, data: {} }, { disabled: false, error: true }],
])('hides the cached register on denial %#', async (response, expected) => {
  await refreshCourseRoster(db, course);
  get.mockRejectedValueOnce({ response });
  const { seen, root } = await renderProbe();
  try {
    expect(seen.current).toMatchObject({ ...expected, roster: undefined, loading: false });
    expect(await readCourseRoster(db, course)).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
  }
});

it('shows the register committed by another tab instead of a stale copy', async () => {
  await refreshCourseRoster(db, course);
  let finish!: (ok: boolean) => void;
  get.mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = ok => ok ? resolve({ data: { ...roster(), revision: 'older' } }) : reject(new Error('Disconnected'));
  }));
  const { seen, root, settle } = await renderProbe();
  try {
    await vi.waitFor(() => expect(finish).toBeDefined());
    get.mockResolvedValueOnce({ data: { ...roster(), revision: 'newer' } });
    await refreshCourseRoster(db, course);
    await act(async () => finish(true));
    await settle();
    expect(seen.current).toMatchObject({ error: false, disabled: false, roster: { revision: 'newer' } });

    // A failed refresh also shows whatever another tab committed meanwhile.
    finish = undefined!;
    get.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = ok => ok ? resolve({ data: roster() }) : reject(new Error('Disconnected'));
    }));
    await act(async () => { void seen.current!.refresh(); });
    await vi.waitFor(() => expect(finish).toBeDefined());
    get.mockResolvedValueOnce({ data: { ...roster(), revision: 'newest' } });
    await refreshCourseRoster(db, course);
    await act(async () => finish(false));
    await settle();
    expect(seen.current).toMatchObject({ error: true, roster: { revision: 'newest' } });
  } finally {
    await act(async () => root.unmount());
  }
});
