import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GradeBook } from '@/components/educator/GradeBook';
import { PerformanceDashboard } from '@/components/educator/PerformanceDashboard';
import { SubmissionGrader } from '@/components/educator/SubmissionGrader';
import { assessmentStats } from '@/lib/assessmentStats';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import { activateAccount, db, type CachedModule } from '@/lib/db';
import { dictionary, type Language } from '@/lib/dictionary';
import { mapSubmissionReadToCached } from '@/lib/mappers';
import { protectSubmission, readSubmissions } from '@/lib/offline';
import { catalogIncomplete, rehydrateStorage } from '@/lib/rehydrate';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get } }));
vi.mock('@/lib/rehydrate', () => ({ rehydrateStorage: vi.fn(async () => {}), catalogIncomplete: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: db.ownerId, role: 'educator' } }) }));
vi.mock('@/context/SyncContext', () => ({ useSync: () => ({ isOnline: true }) }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary[language], language }) }));

let language: Language;
let view: ReactTestRenderer | undefined;
const students = ['a', 'b', 'c'].map((student_id, i) => ({
  student_id, full_name: 'Same name', email: student_id + '@example.org',
  cohort_ids: i === 0 ? ['first', 'second'] : i === 1 ? ['first'] : ['second'],
}));
const assignment: CachedModule = {
  id: 'essay', courseId: 'course', type: 'assignment', title: 'Essay', isCachedOffline: true,
  sequenceOrder: 1, sizeMb: 0, assessmentGeneration: 1,
};
const quiz: CachedModule = {
  ...assignment, type: 'quiz', id: 'quiz', sequenceOrder: 2, title: 'Quiz', titleAr: 'اختبار',
  quizSchema: { isGradedAssignment: true, questions: [], passingScorePercentage: 70, allowRetries: false },
};
const timestamp = '2026-12-14T11:11:11';
function answer(student: string, grade?: number) {
  return mapSubmissionReadToCached({
    id: 'answer-' + student, assignment_id: assignment.id, assignment_title: assignment.title,
    student_id: student, student_name: 'Same name', assessment_generation: 1, version: 2,
    submitted_at: timestamp, created_at: timestamp, updated_at: timestamp, content: 'answer',
    grade, sync_status: 'synced', is_deleted: false,
  });
}

beforeEach(async () => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { onLine: true });
  language = 'en';
  vi.clearAllMocks();
  vi.mocked(catalogIncomplete).mockReturnValue(false);
  activateAccount(crypto.randomUUID());
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  await db.cachedModules.bulkPut([assignment, quiz]);
  await db.cachedSubmissions.bulkPut(await Promise.all([
    answer('a', 0), answer('b'), { ...answer('left', 99), studentName: 'Former student' },
  ].map(protectSubmission)));
  get.mockImplementation(async path => {
    if (path === '/courses/') return { data: ['course', 'denied'].map(id => ({ id, educator_id: db.ownerId, title: id })) };
    if (path === '/courses/denied/roster') throw { response: { status: 403 } };
    return { data: { course_id: 'course', revision: 'revision', total: students.length,
      cohorts: [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }], students } };
  });
});

afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  zeroKey();
  activateAccount(null);
  vi.unstubAllGlobals();
});

it('counts eligible identities and distinct confirmed answers for every current assessment, even an empty quiz', () => {
  const [essay, test] = assessmentStats('course', [...students, students[0]], [
    assignment, quiz, { ...assignment, courseId: 'other', id: 'other' },
    { ...quiz, id: 'practice', quizSchema: undefined },
  ], [
    answer('a', 0), { ...answer('a', 90), version: 1 }, answer('left', 95),
    { ...answer('b', 80), pendingId: 'grade', syncStatus: 'pending' },
    { ...answer('c', 100), assessmentGeneration: 0 }, { ...answer('legacy', 100), studentId: undefined },
  ]);
  expect(essay).toMatchObject({ eligible: 3, submitted: 2, graded: 1, average: 0, missing: 1 });
  expect(essay.missingStudents()).toEqual([students[2]]);
  expect(test).toMatchObject({ eligible: 3, submitted: 0, graded: 0, average: undefined, missing: 3 });
  // The identity-less legacy answer is reported so the screen can withhold the missing claim.
  expect(essay.unattributed).toBe(1);
  expect(test.unattributed).toBe(0);
  const [updated] = assessmentStats('course', students, [assignment], [answer('a', 0), answer('b', 80)]);
  expect(updated.average).toBe(40);
});

async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
}

async function render(component: React.ReactElement, expected: string) {
  await act(async () => { view = create(component); });
  const root = view!.root;
  for (let i = 0; i < 30 && !JSON.stringify(view!.toJSON()).includes(expected); i++) {
    await settle();
  }
  expect(JSON.stringify(view!.toJSON())).toContain(expected);
  return root;
}

it('filters by stable identity, seals a queued grade and preserves withdrawn work in grading history', async () => {
  const root = await render(<GradeBook />, students[1].email);
  const labels = dictionary.en.educator.gradeBook;
  const rows = () => root.findByType('tbody').findAllByType('tr');
  expect(rows()).toHaveLength(2);
  await act(async () => root.findAllByType('select')[1].props.onChange({ target: { value: 'second' } }));
  expect(rows()).toHaveLength(1);
  expect(JSON.stringify(view!.toJSON())).not.toContain(students[1].email);
  await act(async () => rows()[0].findByType('button').props.onClick());
  await act(async () => root.findByType(SubmissionGrader).props.onSaveGrade('answer-a', 22, 'Review', 'graded'));
  await settle();
  const raw = await db.cachedSubmissions.get('answer-a');
  expect(raw).not.toHaveProperty('studentId');
  expect(raw?.content).toMatch(/^enc:/);
  const saved = (await readSubmissions()).find(row => row.id === 'answer-a');
  expect(saved).toMatchObject({ studentId: 'a', score: 22, syncStatus: 'pending' });
  const [stats] = assessmentStats('course', students, [assignment], [saved!]);
  expect(stats).toMatchObject({ submitted: 1, graded: 0, average: undefined });
  await act(async () => root.findAllByType('button').find(node => node.children[0] === labels.history)!.props.onClick());
  expect(rows()).toHaveLength(3);
  expect(JSON.stringify(view!.toJSON())).toContain('Former student');
});

it('shows Arabic assignment metrics and refreshes the roster and work together', async () => {
  language = 'ar';
  const root = await render(<PerformanceDashboard />, dictionary.ar.educator.analytics.average);
  expect(root.findAllByType('article')).toHaveLength(2);
  await act(async () => root.findAllByType('select')[2].props.onChange({ target: { value: 'quiz' } }));
  expect(root.findByType('h3').children).toEqual(['اختبار']);
  expect(root.findAllByType('dd').map(node => node.children[0])).toEqual(['3', '0', '3', '0', dictionary.ar.educator.analytics.noGrades]);
  vi.mocked(catalogIncomplete).mockReturnValue(true);
  await act(async () => root.findByType('button').props.onClick());
  await settle();
  expect(JSON.stringify(view!.toJSON())).toContain(dictionary.ar.educator.analytics.incomplete);
  expect(rehydrateStorage).toHaveBeenCalledWith(true);
});

it('distinguishes matching titles and matching cohort names in the gradebook', async () => {
  get.mockResolvedValueOnce({ data: ['winter', 'spring'].map(id => ({ id, educator_id: db.ownerId, title: 'Math' })) })
    .mockResolvedValueOnce({ data: { course_id: 'winter', revision: '1', students, total: 3,
      cohorts: [{ id: 'first', name: 'Year 1', code: 'A', term: '2025' },
        { id: 'second', name: 'Year 1', code: 'B', term: '2026' }] } });
  const root = await render(<GradeBook />, 'Year 1 · B · 2026');
  expect(root.findAllByType('option').map(node => node.children.join(''))).toEqual(
    expect.arrayContaining(['Math · winter', 'Math · spring', 'Year 1 · A · 2025', 'Year 1 · B · 2026']));
});

it('keeps a conflicted answer visible without counting it as confirmed', () => {
  const [essay] = assessmentStats('course', [students[0]], [assignment],
    [{ ...answer('a'), syncStatus: 'failed' }]);
  expect(essay.rows).toHaveLength(1);
  expect(essay).toMatchObject({ eligible: 1, submitted: 0, graded: 0, missing: 1 });
});

it('withholds missing-work claims until submissions and the register are fully refreshed', async () => {
  const labels = dictionary.en.educator.analytics;
  const metric = (root: ReactTestRenderer['root'], title: string) => root.findAllByType('article')
    .find(node => node.findByType('h3').children[0] === title)!.findAllByType('dd').map(node => node.children[0]);
  vi.mocked(catalogIncomplete).mockReturnValue(true);
  let root = await render(<PerformanceDashboard />, labels.average);
  await settle();
  // Totals and history remain visible, but nobody is named as missing.
  expect(metric(root, 'Essay')).toEqual(['3', '2', labels.unknown, '1', '0%']);
  expect(JSON.stringify(view!.toJSON())).toContain(labels.missingUnverified);
  expect(JSON.stringify(view!.toJSON())).toContain(labels.incomplete);
  expect(JSON.stringify(view!.toJSON())).not.toContain(labels.showMissing);

  vi.mocked(catalogIncomplete).mockReturnValue(false);
  await act(async () => root.findByType('button').props.onClick());
  for (let i = 0; i < 30 && metric(root, 'Essay')[2] !== '1'; i++) await settle();
  expect(rehydrateStorage).toHaveBeenLastCalledWith(true);
  expect(metric(root, 'Essay')).toEqual(['3', '2', '1', '1', '0%']);
  expect(JSON.stringify(view!.toJSON())).toContain(labels.showMissing);
  expect(JSON.stringify(view!.toJSON())).not.toContain(labels.incomplete);

  // A later roster failure keeps the saved register, which may be stale.
  await act(async () => view?.unmount());
  get.mockImplementation(async path => {
    if (path === '/courses/') return { data: [{ id: 'course', educator_id: db.ownerId, title: 'course' }] };
    throw new Error('timeout');
  });
  root = await render(<PerformanceDashboard />, dictionary.en.educator.courseFilters.failed);
  await settle();
  expect(metric(root, 'Essay')).toEqual(['3', '2', labels.unknown, '1', '0%']);
  expect(JSON.stringify(view!.toJSON())).not.toContain(labels.showMissing);
});

it('does not count an identity-less saved answer as missing work', async () => {
  const labels = dictionary.en.educator.analytics;
  await db.cachedSubmissions.put(await protectSubmission({ ...answer('c'), id: 'legacy', studentId: undefined }));
  const root = await render(<PerformanceDashboard />, labels.average);
  await settle();
  const essay = root.findAllByType('article').find(node => node.findByType('h3').children[0] === 'Essay')!;
  expect(essay.findAllByType('dd')[2].children[0]).toBe(labels.unknown);
  expect(essay.findAllByType('p').map(node => node.children[0])).toContain(labels.missingUnattributed);
});

it('does not replace a filtered roster with the full history when a course is denied', async () => {
  const root = await render(<GradeBook />, students[0].email);
  await act(async () => root.findAllByType('select')[0].props.onChange({ target: { value: 'denied' } }));
  await settle();
  expect(root.findAllByType('tbody')).toHaveLength(0);
  expect(JSON.stringify(view!.toJSON())).not.toContain('Former student');
});

it('keeps the grading queue available on a server with rosters disabled', async () => {
  get.mockResolvedValueOnce({ data: [{ id: 'course', title: 'Course', educator_id: db.ownerId }] })
    .mockRejectedValueOnce({ response: { status: 404, data: { code: 'ROSTER_DISABLED' } } });
  const root = await render(<GradeBook />, 'Former student');
  expect(root.findByType('tbody').findAllByType('tr')).toHaveLength(3);
  expect(JSON.stringify(view!.toJSON())).toContain(dictionary.en.educator.gradeBook.historyHint);
});
