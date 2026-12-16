import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activateAccount, db } from '@/lib/db';
import { setInMemoryKey, zeroKey } from '@/lib/crypto';
import { dictionary, type Language } from '@/lib/dictionary';
import { queueSubmission, readSubmissions } from '@/lib/offline';
import { lessonWriteGuard } from '@/lib/studentCatalog';
import { AssignmentWorkspace } from '@/components/student/AssignmentWorkspace';
import { AssignmentListView } from '@/components/student/AssignmentListView';
import { CourseBrowser } from '@/components/student/CourseBrowser';
import { CourseDetail } from '@/components/student/CourseDetail';
import { ModuleViewerModal } from '@/components/student/ModuleViewerModal';
import { ProgressTracker } from '@/components/student/ProgressTracker';
import { confirmCourses, seedAssignment } from './studentCatalogFixture';

let language: Language = 'en';
const user = { id: '', fullName: 'Learner' };
const sync = { isOnline: true, accessError: false, refreshingAccess: false, refreshAccess: vi.fn(),
  pendingCount: 0, pendingSubmissionsCount: 0, pendingLogs: [] };
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user }) }));
vi.mock('@/context/SyncContext', () => ({ useSync: () => sync }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));
vi.mock('@/context/StorageContext', () => ({ useStorage: () => ({ usedMb: 1, quotaMb: 100, daysSinceLastSync: 1 }) }));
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

it.each(['en', 'ar'] as const)('hides unconfirmed caches, refreshes and searches cohort labels in %s', async locale => {
  language = locale;
  const t = dictionary[locale].studentAccess;
  await mount(<CourseBrowser />);
  expect(text()).toContain(t.unconfirmed);
  expect(text()).not.toContain('Course legacy');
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

it.each(['off', 'prepare'] as const)('shows the open catalog only after confirmation in %s', async mode => {
  await confirmCourses(mode);
  sync.accessError = true;
  await mount(<CourseBrowser />);
  expect(root!.root.findAllByType('article')).toHaveLength(2);
  expect(text()).toContain(dictionary.en.studentAccess.failed);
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
