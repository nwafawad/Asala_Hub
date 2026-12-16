import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { CourseBuilder } from '@/components/educator/CourseBuilder';
import { AssignmentStudio } from '@/components/educator/AssignmentStudio';
import { dictionary } from '@/lib/dictionary';
import { enqueue } from '@/lib/offline';
import { assertAuthoringCourse } from '@/lib/authoringCourses';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/InfoTooltip', () => ({ InfoTooltip: () => null }));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary.en, language: 'en' }) }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: toast }) }));
vi.mock('@/lib/rehydrate', () => ({ rehydrateStorage: vi.fn() }));
vi.mock('@/lib/offline', () => ({ enqueue: vi.fn() }));
vi.mock('@/lib/db', () => ({ isAssignmentModule: () => true, db: {} }));
// Real stores and ownership rules are covered in course-builder-ownership.test.tsx.
vi.mock('@/lib/authoringCourses', () => ({
  assertAuthoringCourse: vi.fn(async () => undefined),
  authoringCatalog: vi.fn(async () => ({
    courses: [{ id: 'course', title: 'Class', moduleCount: 1 }],
    modules: [{
      id: 'item', courseId: 'course', title: 'Original', type: 'assignment', sequenceOrder: 0, points: 0,
      durationMinutes: 75, content: 'Instructions', userNotes: 'Local', assignmentSchema: {
        instructions: 'Instructions', maxFileSizeMb: 10, rubricCriteria: [{ criterion: 'A' }],
      },
    }],
    selectedId: 'course', preferredMissing: false, confirmed: true,
  })),
}));

it('keeps a failed assignment edit open and queues the same fields on retry', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(enqueue).mockRejectedValueOnce(new Error('Local write failed')).mockResolvedValueOnce(undefined);
  let view!: ReactTestRenderer;
  try {
    await act(async () => { view = create(<CourseBuilder />); });
    // The catalog arrives through an asynchronous liveQuery.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    await act(async () => { view.root.findByProps({ title: 'Edit Assignment' }).props.onClick(); });
    await act(async () => {
      view.root.findByProps({ value: 'Original' }).props.onChange({ target: { value: 'Edited' } });
    });
    const save = () => view.root.findAllByType('button').find(button =>
      button.findAllByType('span').some(label => label.children.includes('Save Assignment')))!;
    await act(async () => { await save().props.onClick(); });
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][1]).toBe('error');
    expect(view.root.findByProps({ value: 'Edited' })).toBeDefined();
    await act(async () => { await save().props.onClick(); });
    expect(view.root.findAllByType(AssignmentStudio)).toHaveLength(0);
    expect(toast.mock.calls[1][1]).toBe('success');
    expect(enqueue).toHaveBeenCalledTimes(2);
    const item = vi.mocked(enqueue).mock.calls[1][1];
    expect(item).toMatchObject({ action: 'UPDATE_ASSIGNMENT', entityId: 'item', payload: {
      title: 'Edited', points: 0, sequenceOrder: 0, durationMinutes: 75, dueDate: null,
      assignmentSchema: { rubricCriteria: [{ criterion: 'A' }] },
    } });
    expect(item.payload).not.toHaveProperty('userNotes');
    // Ownership is rechecked inside the queue transaction, not only on render.
    const checkAccess = vi.mocked(enqueue).mock.calls[1][3];
    expect(checkAccess).toBeTypeOf('function');
    await checkAccess!();
    expect(assertAuthoringCourse).toHaveBeenCalledWith(expect.anything(), 'course');
  } finally {
    await act(async () => view?.unmount());
    vi.unstubAllGlobals();
  }
});
