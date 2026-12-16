import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CachedCourse, CachedModule } from '@/lib/db';
import { dictionary, fillText, formatDueDate, moduleTypeLabel, type Language } from '@/lib/dictionary';
import { CourseDetail } from '@/components/student/CourseDetail';
import { ModuleViewerModal } from '@/components/student/ModuleViewerModal';

let language: Language = 'ar';
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary[language], language }) }));
vi.mock('@/context/SyncContext', () => ({ useSync: () => ({ isOnline: true }) }));
vi.mock('@/components/ui/InfoTooltip', () => ({ InfoTooltip: () => null }));
vi.mock('@/lib/sanitize', () => ({ sanitizeHtml: (text: string) => text }));

const course: CachedCourse = { id: 'c1', title: 'Biology', titleAr: 'الأحياء', code: 'BIO1',
  educatorName: 'Dr Sami', moduleCount: 3, isCachedOffline: true, sizeMb: 4, updatedAt: '' };
const lesson = (id: string, sequenceOrder: number, extra: Partial<CachedModule> = {}): CachedModule => ({
  id, courseId: 'c1', title: `Lesson ${id}`, titleAr: `درس ${id}`, type: 'reading', sequenceOrder,
  isCachedOffline: true, sizeMb: 1, content: 'Body', ...extra,
});
const modules = [
  lesson('a', 1, { isCompleted: true }),
  lesson('b', 2),
  lesson('c', 3, { type: 'assignment', points: 10, dueDate: '2026-12-20' }),
];
const english = [
  'Sequence', 'Tap any row', 'Module #', 'Graded Assignment', 'MB Cached', 'Completed',
  'Personal Study Notes', 'Next', 'Prev', 'Close module viewer', 'Fullscreen', 'pts', 'Due:',
];

let root: ReactTestRenderer | undefined;
const accessibleText = () => root!.root.findAll(node => typeof node.type === 'string')
  .flatMap(node => [node.props['aria-label'], node.props.title, node.props.placeholder])
  .filter((value): value is string => typeof value === 'string' && !!value);
const visible = () => JSON.stringify(root!.toJSON());
const noop = () => {};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  language = 'ar';
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

it('renders the Arabic course detail without English labels', async () => {
  await act(async () => {
    root = create(<CourseDetail course={course} modules={modules} onBack={noop} onSelectModule={noop}
      onToggleModuleCache={noop} onToggleCourseCache={noop} />);
  });
  const ar = dictionary.ar.coursesPage.lesson;
  const output = visible();
  for (const phrase of english) expect(output).not.toContain(phrase);
  expect(output).toContain(fillText(ar.sequence, { count: 3 }));
  expect(output).toContain(ar.selectHint);
  expect(output).toContain(fillText(ar.moduleNumber, { n: 1 }));
  expect(output).toContain(ar.gradedAssignment);
  expect(output).toContain(fillText(ar.cachedSize, { size: 4 }));
  expect(output).toContain(fillText(ar.completedCount, { done: 1, total: 3, pct: 33 }));
});

it('localizes the Arabic text lesson, its actions and accessible names', async () => {
  await act(async () => {
    root = create(<ModuleViewerModal module={modules[1]} modulesList={modules} isOpen onClose={noop}
      onSelectModule={noop} />);
  });
  const ar = dictionary.ar.coursesPage.lesson;
  const output = visible();
  const names = accessibleText().join('|');
  for (const phrase of english) {
    expect(output).not.toContain(phrase);
    expect(names).not.toContain(phrase);
  }
  expect(output).toContain(ar.notesLabel);
  expect(output).toContain(ar.next);
  expect(output).toContain(ar.previous);
  expect(names).toContain(ar.closeViewer);
  expect(names).toContain(fillText(ar.nextTitle, { title: 'درس c' }));
  expect(names).toContain(ar.notesPlaceholder);
});

const typeEnglish = [
  'YouTube', 'Transcript', 'min video', 'Assignment Overview', 'Points', 'Due Date', 'Allowed File Types',
  'Open Assignment', 'PDF Document', 'Downloadable', 'Interactive Quiz', 'Questions', 'Passing', 'Q1.',
  'Submit Quiz', 'pts',
];
const renderArabic = async (mod: CachedModule) => {
  await act(async () => {
    root = create(<ModuleViewerModal module={mod} isOpen onClose={noop} onOpenAssignment={noop} />);
  });
  const output = visible();
  const names = accessibleText().join('|');
  for (const phrase of typeEnglish) {
    expect(output).not.toContain(phrase);
    expect(names).not.toContain(phrase);
  }
  return output;
};

it('localizes the Arabic video lesson without a link', async () => {
  const ar = dictionary.ar.coursesPage.lesson;
  const output = await renderArabic(lesson('v', 1, { type: 'video', durationMinutes: 12, content: undefined }));
  expect(output).toContain(dictionary.ar.coursesPage.moduleTypes.video);
  expect(output).toContain(ar.youtubeVideo);
  expect(output).toContain(ar.transcriptTab);
  expect(output).toContain(ar.noVideo);
  expect(output).toContain(fillText(ar.videoMinutes, { n: 12 }));
});

it('localizes the Arabic assignment lesson and keeps the due day', async () => {
  const ar = dictionary.ar.coursesPage.lesson;
  const output = await renderArabic(lesson('s', 1, { type: 'assignment', points: 20, dueDate: '2026-12-20',
    assignmentSchema: { instructions: 'Write', instructionsAr: 'اكتب', allowedFileTypes: ['.pdf'], maxFileSizeMb: 5 } }));
  expect(output).toContain(ar.assignmentOverview);
  expect(output).toContain(fillText(ar.pointsTotal, { n: 20 }));
  expect(output).toContain(ar.dueDate);
  expect(output).toContain(formatDueDate('2026-12-20', 'ar'));
  expect(output).toContain(ar.allowedFileTypes);
  expect(output).toContain(ar.openAssignment);
});

it('localizes the Arabic PDF lesson', async () => {
  const ar = dictionary.ar.coursesPage.lesson;
  const output = await renderArabic(lesson('p', 1, { type: 'pdf', sizeMb: 3, content: undefined }));
  expect(output).toContain(ar.pdfResource);
  expect(output).toContain(fillText(ar.pdfDownloadable, { size: 3 }));
});

it('localizes the Arabic quiz lesson', async () => {
  const ar = dictionary.ar.coursesPage.lesson;
  const output = await renderArabic(lesson('q', 1, { type: 'quiz', content: undefined, quizSchema: {
    passingScorePercentage: 60, allowRetries: true, questions: [{ id: 'q1', type: 'multiple_choice',
      prompt: 'Cells?', promptAr: 'الخلايا؟', points: 5, options: [{ id: 'o1', text: 'Yes', textAr: 'نعم', isCorrect: true }] }],
  } }));
  expect(output).toContain(ar.quizTitle);
  expect(output).toContain(fillText(ar.questionCount, { n: 1 }));
  expect(output).toContain(fillText(ar.passing, { pct: 60 }));
  expect(output).toContain(fillText(ar.question, { n: 1, prompt: 'الخلايا؟' }));
  expect(output).toContain(fillText(ar.points, { n: 5 }));
  expect(output).toContain(ar.submitQuiz);
});

it('switches the fullscreen label without aria-pressed', async () => {
  const ar = dictionary.ar.coursesPage.lesson;
  await act(async () => {
    root = create(<ModuleViewerModal module={modules[1]} isOpen onClose={noop} />);
  });
  const button = () => root!.root.find(node => node.type === 'button' && node.props.title === ar.toggleFullscreen);
  expect(button().props['aria-pressed']).toBeUndefined();
  expect(JSON.stringify(button().children)).toContain(ar.fullscreen);
  await act(async () => button().props.onClick());
  expect(JSON.stringify(button().children)).toContain(ar.exitFullscreen);
  expect(button().props['aria-pressed']).toBeUndefined();
});

it('formats date-only due dates on the same day in every timezone', () => {
  const zone = process.env.TZ;
  try {
    for (const tz of ['America/Los_Angeles', 'Pacific/Kiritimati', 'UTC']) {
      process.env.TZ = tz;
      expect(formatDueDate('2026-12-20', 'en')).toBe('12/20/2026');
    }
    const datetime = '2026-12-20T23:30:00Z';
    expect(formatDueDate(datetime, 'en')).toBe(new Date(datetime).toLocaleDateString('en'));
    expect(formatDueDate(datetime, 'en', true)).toBe(
      new Date(datetime).toLocaleString('en', { dateStyle: 'short', timeStyle: 'short' }));
    expect(formatDueDate('2026-12-20', 'en', true)).toBe('12/20/2026');
    expect(formatDueDate('soon', 'en')).toBe('soon');
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

it('keeps English labels and falls back to a localized generic module type', () => {
  language = 'en';
  expect(moduleTypeLabel(dictionary.en, 'reading')).toBe('Reading Resource');
  expect(moduleTypeLabel(dictionary.ar, 'video')).toBe(dictionary.ar.coursesPage.moduleTypes.video);
  expect(moduleTypeLabel(dictionary.ar, 'unknown')).toBe(dictionary.ar.coursesPage.lesson.genericType);
  expect(moduleTypeLabel(dictionary.en, 'constructor')).toBe('Lesson');
  expect(fillText('{a} {b}', { a: 1 })).toBe('1 {b}');
});

it('has the same lesson keys in both languages', () => {
  expect(Object.keys(dictionary.ar.coursesPage.lesson).sort()).toEqual(Object.keys(dictionary.en.coursesPage.lesson).sort());
  expect(Object.keys(dictionary.ar.coursesPage.moduleTypes).sort()).toEqual(Object.keys(dictionary.en.coursesPage.moduleTypes).sort());
});
