import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { AssignmentStudio } from '@/components/educator/AssignmentStudio';
import type { CachedModule } from '@/lib/db';

vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: {}, language: 'en' }) }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));

it('keeps the existing assignment ID and sequence when an educator edits the title', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const initial: CachedModule = {
    id: crypto.randomUUID(), courseId: crypto.randomUUID(), type: 'assignment',
    title: 'Original', sequenceOrder: 0, isCachedOffline: true, sizeMb: 1,
    dueDate: '2027-01-01T12:00', content: 'Read the instructions',
  };
  const save = vi.fn().mockResolvedValue(undefined);
  let view!: ReactTestRenderer;
  try {
    await act(async () => {
      view = create(<AssignmentStudio courseId={initial.courseId} initialModule={initial}
        onSave={save} onClose={vi.fn()} />);
    });
    await act(async () => {
      view.root.findByProps({ value: 'Original' }).props.onChange({ target: { value: 'Edited' } });
    });
    const submit = view.root.findAllByType('button').find(button =>
      button.findAllByType('span').some(label => label.children.includes('Save Assignment')));
    await act(async () => { await submit!.props.onClick(); });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      id: initial.id, sequenceOrder: 0, title: 'Edited', courseId: initial.courseId,
    }));
  } finally {
    await act(async () => view?.unmount());
    vi.unstubAllGlobals();
  }
});

it('preserves a graded quiz and rubric when only its title changes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const initial: CachedModule = {
    id: crypto.randomUUID(), courseId: crypto.randomUUID(), type: 'quiz', points: 0, durationMinutes: 75,
    quizSchema: { isGradedAssignment: true, questions: [], passingScorePercentage: 0, allowRetries: false },
    assignmentSchema: { instructions: 'Read the instructions', maxFileSizeMb: 10, submissionMethod: 'graded_quiz',
      rubricCriteria: [{ criterion: 'A' }] },
    title: 'Original', sequenceOrder: 0, isCachedOffline: true, sizeMb: 1,
    content: 'Read the instructions',
  };
  const save = vi.fn().mockResolvedValue(undefined);
  let view!: ReactTestRenderer;
  try {
    await act(async () => {
      view = create(<AssignmentStudio courseId={initial.courseId} initialModule={initial}
        onSave={save} onClose={vi.fn()} />);
    });
    await act(async () => {
      view.root.findByProps({ value: 'Original' }).props.onChange({ target: { value: 'Edited' } });
    });
    const submit = view.root.findAllByType('button').find(button =>
      button.findAllByType('span').some(label => label.children.includes('Save Assignment')));
    await act(async () => { await submit!.props.onClick(); });
    expect(save).toHaveBeenCalledTimes(1);
    const payload = save.mock.calls[0][0];
    expect(payload).toMatchObject({ points: 0, durationMinutes: 75, quizSchema: { allowRetries: false, passingScorePercentage: 0 },
      assignmentSchema: { rubricCriteria: [{ criterion: 'A' }] } });
    expect(payload.dueDate).toBeUndefined();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      id: initial.id, sequenceOrder: 0, title: 'Edited', courseId: initial.courseId,
    }));
  } finally {
    await act(async () => view?.unmount());
    vi.unstubAllGlobals();
  }
});
