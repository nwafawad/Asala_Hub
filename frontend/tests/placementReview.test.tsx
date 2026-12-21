import React, { act } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CohortManagement } from '@/components/admin/CohortManagement';
import { PlacementPicker } from '@/components/admin/PlacementPicker';
import { Modal } from '@/components/ui/Modal';
import { dictionary } from '@/lib/dictionary';

const { lang, get, post } = vi.hoisted(() => ({ lang: { value: 'en' as 'en' | 'ar' }, get: vi.fn(), post: vi.fn() }));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary[lang.value] }) }));
vi.mock('@/lib/api', () => ({ api: { get, post } }));
vi.mock('@/lib/uuid', () => ({ generateUUID: () => 'op-1' }));
vi.mock('@/components/ui/Modal', () => ({
  Modal: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div data-modal>{children}</div> : null,
}));

// Two cohorts deliberately share a name; only code and term tell them apart.
const groups = [
  { id: 'c1', code: 'Y1-A', name: 'Year 1', term: '2026', program: '', revision: 3, status: 'active' },
  { id: 'c2', code: 'Y1-B', name: 'Year 1', term: '2027', program: '', revision: 1, status: 'active' },
];
const course = (id: string, title: string, educator_name: string) => ({ id, title, educator_name });
const firstPage = [course('math0001-aaaa', 'Mathematics', 'Amal'),
  ...Array.from({ length: 99 }, (_, i) => course('fill' + i, 'Filler ' + i, 'Amal'))];
const impact = { gained: 0, lost: 0, retained: 4, unplaced: 0, students: [], review_token: 'tok' };

let view: ReactTestRenderer;
const textOf = (node: ReactTestInstance): string =>
  node.children.map(c => typeof c === 'object' ? textOf(c) : String(c)).join('');
const modal = () => textOf(view.root.findByProps({ 'data-modal': true }));
const button = (text: string) => view.root.findAll(n => n.type === 'button' && n.children.includes(text))[0];
const pickerBoxes = () => view.root.findByType(PlacementPicker).findAll(n => n.type === 'input' && n.props.type === 'checkbox');
const press = (text: string) => act(async () => { await button(text).props.onClick(); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  post.mockResolvedValue({ data: impact });
  get.mockImplementation(async (url: string, config?: { params?: { skip?: number; search?: string } }) => {
    const { skip = 0, search } = config?.params ?? {};
    const routes: Record<string, unknown> = {
      '/admin/cohorts': groups,
      '/admin/cohort-mode': { mode: 'prepare' },
      '/admin/cohorts/c1/members': [{ id: 's1', full_name: 'Learner', email: 'l@example.org', status: 'active', account_status: 'active' }],
      '/admin/cohorts/c1/courses': [course('phys0004-dddd', 'Physics', 'Huda')],
      '/admin/cohort-courses': search ? [course('bio00003-cccc', 'Biology', 'Nadia')]
        : skip ? [course('chem0002-bbbb', 'Mathematics', 'Sara')] : firstPage,
    };
    return { data: routes[url] };
  });
});

afterEach(async () => {
  await act(async () => view?.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  lang.value = 'en';
});

it('names every course chosen across pages and search even when net access is unchanged', async () => {
  const p = dictionary.en.placement;
  await act(async () => { view = create(<CohortManagement />); });
  await press(p.assignCourses);
  await act(async () => { pickerBoxes()[0].props.onChange({ target: { checked: true } }); });
  await press(p.picker.next);
  await act(async () => { pickerBoxes()[0].props.onChange({ target: { checked: true } }); });
  vi.useFakeTimers();
  await act(async () => { view.root.findByProps({ type: 'search', maxLength: 200 }).props.onChange({ target: { value: 'bio' } }); });
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  await act(async () => { pickerBoxes()[0].props.onChange({ target: { checked: true } }); });
  vi.useRealTimers();
  await press(p.review);

  const change = { enable_courses: ['math0001-aaaa', 'chem0002-bbbb', 'bio00003-cccc'], cohort_id: 'c1', revision: 3 };
  expect(post).toHaveBeenCalledWith('/admin/cohort-changes/preview', change);
  const text = modal();
  expect(text).toContain('Y1-A · Year 1 · 2026 · ' + p.assignCourses);
  expect(text).not.toContain('Y1-B');
  expect(text).toContain('3 ' + p.courseCount);
  for (const row of ['Mathematics · Amal · math0001', 'Mathematics · Sara · chem0002', 'Biology · Nadia · bio00003']) {
    expect(text).toContain(row);
  }
  expect(view.root.findByProps({ 'data-modal': true }).findAll(n => n.type === 'dd').map(textOf)).toEqual(['0', '0', '4', '0']);
  expect(get).toHaveBeenCalledTimes(7);

  await press(p.confirm);
  expect(post).toHaveBeenLastCalledWith('/admin/cohort-changes/apply',
    { change, operation_id: 'op-1', review_token: 'tok' });
});

it('identifies unlinked courses and the transfer destination by code in Arabic', async () => {
  lang.value = 'ar';
  const p = dictionary.ar.placement;
  await act(async () => { view = create(<CohortManagement />); });
  const boxes = () => view.root.findAll(n => n.type === 'input' && n.props.type === 'checkbox');
  await act(async () => { boxes()[0].props.onChange(); });
  await press(p.unlink);
  expect(post).toHaveBeenCalledWith('/admin/cohort-changes/preview',
    { disable_courses: ['phys0004-dddd'], cohort_id: 'c1', revision: 3 });
  expect(modal()).toContain('Y1-A · Year 1 · 2026 · ' + p.unlink);
  expect(modal()).toContain('1 ' + p.courseCount);
  expect(modal()).toContain('Physics · Huda · phys0004');

  await act(async () => { view.root.find(node => node.type === Modal && node.props.isOpen).props.onClose(); });
  await act(async () => { boxes()[1].props.onChange(); });
  await act(async () => { view.root.findByProps({ 'aria-label': p.newStatus }).props.onChange({ target: { value: 'transfer' } }); });
  await act(async () => { view.root.findByProps({ 'aria-label': p.destination }).props.onChange({ target: { value: 'c2' } }); });
  await press(p.review);
  expect(post).toHaveBeenLastCalledWith('/admin/cohort-changes/preview',
    { member_ids: ['s1'], transfer_to: 'c2', cohort_id: 'c1', revision: 3 });
  expect(modal()).toContain('Y1-A · Year 1 · 2026 · ' + p.transfer + ' · Y1-B · Year 1 · 2027');
  expect(view.root.findAllByProps({ 'aria-label': p.assigned })).toHaveLength(0);
});

it.each(['search', 'CSV'])('reviews and reactivates only withdrawn members via %s', async source => {
  const p = dictionary.en.placement;
  const members = ['withdrawn', 'active', 'suspended', 'completed'].map(status => ({
    id: status, full_name: status, email: status + '@example.org', status, account_status: 'active',
  }));
  const routes: Record<string, unknown> = {
    '/admin/cohorts': groups,
    '/admin/cohort-mode': { mode: 'prepare' },
    '/admin/cohorts/c1/members': members,
    '/admin/cohorts/c1/courses': [],
    '/admin/users': members,
  };
  get.mockImplementation(async (url: string) => ({ data: routes[url] }));
  await act(async () => { view = create(<CohortManagement />); });
  await press(p.addStudents);
  if (source === 'search') {
    expect(pickerBoxes().map(box => box.props.disabled)).toEqual([false, true, true, true]);
    expect(textOf(pickerBoxes()[0].parent!)).toContain(p.picker.previouslyWithdrawn);
    await act(async () => { pickerBoxes()[0].props.onChange({ target: { checked: true } }); });
  } else {
    post.mockResolvedValueOnce({ data: { matched: members, errors: [] } });
    const file = new File(['email\n' + members.map(m => m.email).join('\n')], 'group.csv');
    await act(async () => { view.root.findByProps({ type: 'file' }).props.onChange({ target: { files: [file] } }); });
    await press(p.picker.preview);
    expect(button(p.picker.add).props.disabled).toBe(false);
    expect(textOf(view.root.findByType(PlacementPicker).findByType('ul'))).toContain(p.picker.previouslyWithdrawn);
    await press(p.picker.add);
  }
  await press(p.review);
  const change = { cohort_id: 'c1', revision: 3, member_ids: ['withdrawn'], member_status: 'active' };
  expect(post).toHaveBeenLastCalledWith('/admin/cohort-changes/preview', change);
  await press(p.confirm);
  expect(post).toHaveBeenLastCalledWith('/admin/cohort-changes/apply',
    { change, operation_id: 'op-1', review_token: 'tok' });
});
