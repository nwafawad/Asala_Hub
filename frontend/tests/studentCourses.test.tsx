import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, db } from '@/lib/db';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import { dictionary, type Language } from '@/lib/dictionary';
import { queueSubmission, readSubmissions, seal } from '@/lib/offline';
import { lessonWriteGuard, readStudentCatalog } from '@/lib/studentCatalog';
import { syncPage } from '@/lib/sync';
import type { SyncTransactionInDTO } from '@/types/api';
import { AssignmentWorkspace } from '@/components/student/AssignmentWorkspace';
import { AssignmentListView } from '@/components/student/AssignmentListView';
import { CourseBrowser } from '@/components/student/CourseBrowser';
import { CourseDetail } from '@/components/student/CourseDetail';
import { ModuleViewerModal } from '@/components/student/ModuleViewerModal';
import { ProgressTracker } from '@/components/student/ProgressTracker';
import { confirmCourses, seedAssignment } from './studentCatalogFixture';

let language: Language = 'en';
const post = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api: { post } }));
vi.mock('@/lib/compress', () => ({ compressGzipStream: async () => null }));
const user = { id: '', fullName: 'Learner' };
const sync = { isOnline: true, accessError: false, refreshingAccess: false, refreshAccess: vi.fn(),
  pendingCount: 0, pendingSubmissionsCount: 0, pendingLogs: [] };
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user }) }));
vi.mock('@/context/SyncContext', () => ({ useSync: () => sync }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));
vi.mock('@/context/StorageContext', () => ({ useStorage: () => ({
  usedMb: 1, quotaMb: 100, daysSinceLastSync: 1, refreshStorageEstimate: vi.fn(),
}) }));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary[language], language }) }));
vi.mock('@/components/ui/InfoTooltip', () => ({ InfoTooltip: () => null }));
vi.mock('@/lib/sanitize', () => ({ sanitizeHtml: (text: string) => text }));

const grant = { id: 'math', educator_name: 'Dr Sami',
  cohorts: [{id: 'one', name: 'Cohort One'}, {id: 'two', name: 'دفعة ثانية'}] };
let root: ReactTestRenderer | undefined;
const text = () => JSON.stringify(root!.toJSON());
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
async function mount(node: React.ReactElement) {
  await act(async () => { root = create(node); });
  await settle();
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal('navigator', { onLine: true });
  language = 'en';
  sync.refreshAccess.mockReset();
  sync.isOnline = true;
  sync.accessError = false;
  user.id = crypto.randomUUID();
  activateAccount(user.id);
  setInMemoryKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  await seedAssignment('essay', 'math', 'Current essay');
  await seedAssignment('old', 'legacy', 'Old essay');
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  zeroKey();
  activateAccount(null);
  vi.unstubAllGlobals();
});

it.each(['en', 'ar'] as const)('shows upgraded caches, refreshes and searches cohort labels in %s', async locale => {
  language = locale;
  const t = dictionary[locale].studentAccess;
  await mount(<CourseBrowser />);
  expect(text()).not.toContain(t.unconfirmed);
  expect(text()).toContain('Course legacy');
  expect(text()).toContain('Course math');
  expect(root!.root.findAllByType('time')).toHaveLength(0);
  sync.refreshAccess.mockImplementation(() => confirmCourses('enforce', [grant]));
  await act(async () => {
    await root!.root.findAllByType('button').find(button => button.children.includes(t.refresh))!.props.onClick();
  });
  await settle();
  expect(root!.root.findAllByType('article')).toHaveLength(1);
  expect(text()).toContain('Dr Sami');
  expect(text()).toContain('Cohort One');
  expect(text()).toContain('دفعة ثانية');
  expect(text()).not.toContain('Course legacy');
  expect(root!.root.findByType('time').props.dateTime).toBeTruthy();
  const search = (value: string) => act(async () => {
    root!.root.findByType('input').props.onChange({ target: { value } });
  });
  await search('دفعة');
  expect(text()).toContain('Course math');
  await search('No match');
  expect(text()).toContain(t.noResults);
  expect(text()).not.toContain(t.empty);
  await search('');
  await act(async () => { await confirmCourses('enforce'); });
  await settle();
  expect(text()).toContain(t.emptyHelp);
});

it('keeps the last confirmed catalog offline and closes an open lesson on withdrawal', async () => {
  sync.isOnline = false;
  await confirmCourses('enforce', [grant]);
  await mount(<CourseBrowser />);
  expect(text()).toContain(dictionary.en.studentAccess.offline);
  await act(async () => { root!.root.findByType('article').findAllByType('button')[0].props.onClick(); });
  await act(async () => {
    const details = root!.root.findByType(CourseDetail);
    details.props.onSelectModule(details.props.modules[0]);
  });
  expect(root!.root.findByType(ModuleViewerModal).props.module.id).toBe('essay');
  await act(async () => { await confirmCourses('enforce'); });
  await settle();
  expect(root!.root.findAllByType(ModuleViewerModal)).toHaveLength(0);
  expect(text()).not.toContain('Current essay');
  expect(text()).toContain(dictionary.en.studentAccess.removed);
});

it.each(['off', 'prepare'] as const)('shows the open catalog after confirmation in %s', async mode => {
  await confirmCourses(mode);
  sync.accessError = true;
  await mount(<CourseBrowser />);
  expect(root!.root.findAllByType('article')).toHaveLength(2);
  expect(text()).toContain(dictionary.en.studentAccess.failed);
});

it('queues an offline answer, quiz and completion before the first check and delivers them on reconnect', async () => {
  vi.stubGlobal('navigator', { onLine: false });
  sync.isOnline = false;
  await db.cachedModules.put({ id: 'quiz', courseId: 'math', title: 'Quiz', type: 'quiz', sequenceOrder: 2,
    sizeMb: 0, isCachedOffline: true, quizSchema: { passingScorePercentage: 60, allowRetries: true,
      questions: [{ id: 'q', type: 'multiple_choice', prompt: '2 + 2?', points: 5,
        options: [{ id: 'four', text: 'Four', isCorrect: true }] }] } });
  const { courses, modules, access } = await readStudentCatalog();
  expect(access).toBeUndefined();
  expect(courses.map(c => c.id)).toEqual(['legacy', 'math']);
  const quiz = modules.find(m => m.id === 'quiz')!;
  await mount(<AssignmentWorkspace assignmentId="essay" />);
  expect(text()).toContain('Private lesson instructions');
  await act(async () => root!.root.findByType('textarea').props.onChange({ target: { value: 'Offline answer' } }));
  await act(async () => {
    await root!.root.findAllByType('button').find(b => b.props.onClick?.name === 'handleSubmit')!.props.onClick();
  });
  expect((await readSubmissions())[0]).toMatchObject({ content: 'Offline answer', syncStatus: 'pending' });
  await act(async () => root!.update(<ModuleViewerModal module={quiz} isOpen onClose={vi.fn()} />));
  const click = (label: string) => act(async () => {
    const button = root!.root.findAllByType('button').find(b =>
      b.children.includes(label) || b.findAllByType('span').some(s => s.children.includes(label)));
    await button!.props.onClick();
  });
  const labels = dictionary.en.coursesPage.lesson;
  await click('Four');
  await click(labels.submitQuiz);
  await click(labels.markCompleted);
  await act(async () => root!.root.findByType('textarea').props.onChange({ target: { value: 'Notes' } }));
  expect(await db.cachedModules.get('quiz')).toMatchObject({ isCompleted: true, userNotes: 'Notes' });
  const pending = await db.transactionLogs.toArray();
  expect(pending.map(log => log.status)).toEqual(['pending', 'pending', 'pending']);
  expect(JSON.stringify(pending)).not.toContain('Offline answer');

  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
  post.mockImplementationOnce(async (_, body: { transactions: SyncTransactionInDTO[] }) => ({
    data: { results: body.transactions.map((tx, i) => ({
      transaction_id: tx.transaction_id, status: 'accepted', server_sequence: i + 1, submission_version: 1,
    })) },
  }));
  await syncPage(db);
  expect(post.mock.calls[0][1].transactions).toMatchObject([
    { entity_type: 'submission', payload: { assignment_id: 'essay', content: 'Offline answer' } },
    { entity_type: 'quiz_attempt', payload: { answers: { q: 'four' }, scorePercentage: 100 } },
    { entity_type: 'module_progress', payload: { isCompleted: true } },
  ]);
  expect((await db.transactionLogs.toArray()).map(log => log.status)).toEqual(['synced', 'synced', 'synced']);
  expect((await readSubmissions())[0]).toMatchObject({ syncStatus: 'synced', serverSeqNum: 1 });
  await confirmCourses('enforce', [grant]);
  expect((await readStudentCatalog()).courses.map(c => c.id)).toEqual(['math']);
  await expect(lessonWriteGuard(db, modules.find(m => m.id === 'old')!)).rejects.toThrow();
});

it('allows cache controls and assignment filtering with no snapshot', async () => {
  await mount(<CourseBrowser />);
  await act(async () => {
    await root!.root.findByProps({ 'aria-label': dictionary.en.coursesPage.evictCache + ' Course math' }).props.onClick();
  });
  expect((await db.cachedModules.get('essay'))?.isCachedOffline).toBe(false);
  await act(async () => root!.update(<AssignmentListView onSelectAssignment={vi.fn()} />));
  await settle();
  expect(text()).toContain('Current essay');
  await act(async () => root!.root.findByType('input').props.onChange({ target: { value: 'No match' } }));
  expect(text()).toContain(dictionary.en.studentAccess.noAssignmentMatch);
});

it('closes the workspace and saves unsent text if the first check denies access', async () => {
  await mount(<AssignmentWorkspace assignmentId="essay" />);
  await act(async () => root!.root.findByType('textarea').props.onChange({ target: { value: 'Unsent text' } }));
  await act(async () => { await confirmCourses('enforce'); });
  await settle();
  expect(text()).not.toContain('Private lesson instructions');
  await act(async () => {
    await vi.waitFor(async () => {
      expect((await readSubmissions())[0]).toMatchObject({ syncStatus: 'draft', content: 'Unsent text' });
    });
  });
  expect(await db.transactionLogs.count()).toBe(0);
});

it('shows a read error offline for an invalid snapshot and blocks the workspace', async () => {
  sync.isOnline = false;
  await db.privateCache.put({ id: 'course-access', sealed: await seal({ actor_id: user.id, mode: 'off', courses: [] }) });
  await mount(<><CourseBrowser /><AssignmentWorkspace assignmentId="essay" /></>);
  expect(text()).not.toContain('Course math');
  expect(text()).not.toContain('Private lesson instructions');
  expect(text()).not.toContain(dictionary.en.studentAccess.unconfirmed);
  expect(text()).toContain(dictionary.en.studentAccess.failed);
});

it.each([true, false])('rechecks a first snapshot at queue time (granted: %s)', async granted => {
  const guard = await lessonWriteGuard(db, (await db.cachedModules.get('essay'))!);
  // Keep the cached lesson in place so only the in-transaction grant check can deny the write.
  await confirmCourses('enforce', granted ? [grant] : []);
  const write = queueSubmission(db, {
    id: 'answer', assignmentId: 'essay', assignmentTitle: 'Essay', studentName: 'Learner',
    syncStatus: 'pending', content: 'In progress', submittedAt: new Date().toISOString(),
  }, undefined, guard);
  if (granted) {
    await write;
    expect((await readSubmissions())[0]).toMatchObject({ content: 'In progress', syncStatus: 'pending' });
    expect(await db.transactionLogs.count()).toBe(1);
  } else {
    await expect(write).rejects.toThrow();
    expect(await db.transactionLogs.count()).toBe(0);
    expect(await db.cachedSubmissions.count()).toBe(0);
  }
});

it('uses the same current catalog for assignments and progress and reacts to revocation', async () => {
  await confirmCourses('enforce', [grant]);
  await mount(<><AssignmentListView onSelectAssignment={vi.fn()} /><ProgressTracker /></>);
  expect(text()).toContain('Current essay');
  expect(text()).toContain('Course math');
  expect(text()).not.toContain('Old essay');
  expect(text()).not.toContain('Course legacy');
  await act(async () => { await confirmCourses('enforce'); });
  await settle();
  expect(text()).not.toContain('Current essay');
  expect(text()).not.toContain('Course math');
});

it('hides revoked instructions and flushes edits before the normal draft timer', async () => {
  await confirmCourses('enforce', [grant]);
  await mount(<AssignmentWorkspace assignmentId="essay" />);
  await act(async () => {
    root!.root.findByType('textarea').props.onChange({ target: { value: 'My unsent answer' } });
  });
  await act(async () => { await confirmCourses('enforce'); });
  await settle();
  expect(text()).toContain(dictionary.en.studentAccess.removed);
  expect(text()).not.toContain('Private lesson instructions');
  expect(root!.root.findAllByType('textarea')).toHaveLength(0);
  await act(async () => {
    await vi.waitFor(async () => {
      expect((await readSubmissions())[0]).toMatchObject({ syncStatus: 'draft', content: 'My unsent answer' });
    }, { timeout: 500 });
  });
  expect(await db.transactionLogs.count()).toBe(0);
});

it('rejects delayed submissions when a newer manifest wins the transaction race', async () => {
  await confirmCourses('enforce', [grant]);
  const guard = await lessonWriteGuard(db, (await db.cachedModules.get('essay'))!);
  await confirmCourses('enforce');
  await expect(queueSubmission(db, { id: 'answer', assignmentId: 'essay', assignmentTitle: 'Essay', studentName: 'Learner',
    syncStatus: 'pending', content: 'Private text', submittedAt: new Date().toISOString() }, undefined, guard)).rejects.toThrow();
  expect(await db.transactionLogs.count()).toBe(0);
  expect(await db.cachedSubmissions.count()).toBe(0);
});

it('finishes an unsaved draft when leaving immediately during withdrawal', async () => {
  await confirmCourses('enforce', [grant]);
  await mount(<AssignmentWorkspace assignmentId="essay" />);
  await act(async () => {
    root!.root.findByType('textarea').props.onChange({ target: { value: 'Final edit before leaving' } });
  });
  await act(async () => {
    await confirmCourses('enforce');
    root!.unmount();
    root = undefined;
  });
  await vi.waitFor(async () => {
    expect((await readSubmissions())[0]).toMatchObject({ syncStatus: 'draft', content: 'Final edit before leaving' });
  }, { timeout: 500 });
  expect(await db.transactionLogs.count()).toBe(0);
});
