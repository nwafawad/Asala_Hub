import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlacementPicker } from '@/components/admin/PlacementPicker';
import { api } from '@/lib/api';
import { dictionary } from '@/lib/dictionary';

vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary.en }) }));
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

const labels = dictionary.en.placement.picker;
let view: ReactTestRenderer;
const onChange = vi.fn();
const props = { cohortId: 'year1', selected: ['manual'], existing: ['linked'], onChange };
const student = (id: string) => ({ id, full_name: 'Student', email: id + '@example.org' });
const button = (text: string) => view.root.findAllByType('button').find(b => b.children.includes(text))!;
const boxes = () => view.root.findAllByProps({ type: 'checkbox' });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(api.get).mockResolvedValue({ data: [] });
});

afterEach(async () => {
  await act(async () => view?.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps selection across pages and restricts the search to active students', async () => {
  const get = vi.mocked(api.get).mockResolvedValueOnce({
    data: [student('linked'), ...Array.from({ length: 99 }, (_, i) => student(String(i)))],
  }).mockResolvedValueOnce({ data: [student('next-page')] });
  await act(async () => { view = create(<PlacementPicker {...props} kind="students" />); });
  expect(boxes()[0].props).toMatchObject({ checked: true, disabled: true });
  await act(async () => { button(labels.next).props.onClick(); });
  expect(get).toHaveBeenLastCalledWith('/admin/users', expect.objectContaining({
    params: expect.objectContaining({ skip: 100, limit: 100, status: 'active', role: 'student' }),
  }));
  boxes()[0].props.onChange({ target: { checked: true } });
  expect(onChange).toHaveBeenCalledWith(['manual', 'next-page']);
  vi.useFakeTimers();
  await act(async () => { view.root.findByProps({ type: 'search' }).props.onChange({ target: { value: ' Sara ' } }); });
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(get.mock.calls.at(-1)?.[1]?.params).toMatchObject({ skip: 0, search: 'Sara' });
});

it('shows failed reads, retries, and distinguishes courses sharing a title by owner and ID', async () => {
  vi.mocked(api.get).mockRejectedValueOnce(new Error()).mockResolvedValueOnce({
    data: [{ id: 'course-A', title: 'Math', educator_name: 'Amal' },
      { id: 'course-B', title: 'Math', educator_name: 'Sara' }],
  });
  await act(async () => { view = create(<PlacementPicker {...props} kind="courses" />); });
  expect(view.root.findByProps({ role: 'alert' })).toBeDefined();
  await act(async () => { button(dictionary.en.ui.retry).props.onClick(); });
  expect(api.get).toHaveBeenCalledWith('/admin/cohort-courses', expect.anything());
  expect(view.root.findAllByProps({ type: 'file' })).toHaveLength(0);
  expect(JSON.stringify(view.toJSON())).toContain('Sara');
  boxes()[1].props.onChange({ target: { checked: true } });
  expect(onChange).toHaveBeenCalledWith(['manual', 'course-B']);
});

it('previews row errors without assigning students until explicit selection and clears previews on cohort change', async () => {
  const post = vi.mocked(api.post).mockResolvedValue({
    data: { matched: [student('new'), student('manual')], errors: [{ row: 2, reason: 'duplicate' }] },
  });
  await act(async () => { view = create(<PlacementPicker {...props} kind="students" />); });
  const file = new File(['email\nnew@example.org'], 'roster.csv');
  await act(async () => { view.root.findByProps({ type: 'file' }).props.onChange({ target: { files: [file] } }); });
  await act(async () => { await button(labels.preview).props.onClick(); });
  expect(post.mock.calls[0][0]).toBe('/admin/cohorts/year1/members/preview-import');
  expect((post.mock.calls[0][1] as FormData).get('file')).toBe(file);
  expect(JSON.stringify(view.toJSON())).toContain(labels.reasons.duplicate);
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => { button(labels.add).props.onClick(); });
  expect(onChange).toHaveBeenCalledWith(['manual', 'new']);
  await act(async () => { await button(labels.preview).props.onClick(); });
  await act(async () => { view.update(<PlacementPicker {...props} cohortId="other" kind="students" />); });
  expect(button(labels.add)).toBeUndefined();
  expect(button(labels.preview).props.disabled).toBe(true);
  expect(onChange).toHaveBeenCalledTimes(1);
});
