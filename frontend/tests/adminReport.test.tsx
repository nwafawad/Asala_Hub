import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CoursePreview, StudentPlacementReport } from '@/components/admin/PlacementReport';
import { dictionary } from '@/lib/dictionary';
import type { AdminDashboardStats, AdminUserDetail } from '@/types/admin';

let language: 'en' | 'ar' = 'en';
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary[language] }) }));

const stats: AdminDashboardStats = {
  cohort_mode: 'enforce', placed_students: 43, unplaced_students: 2, suspended_students: 1,
  total_students: 46, total_educators: 4, active_accounts: 50, suspended_accounts: 2,
  unresolved_conflicts: 0, pending_sync_items: 0, recent_audit_events: [],
};

const student: AdminUserDetail = {
  cohort_mode: 'enforce', id: 'student', full_name: 'S', email: 's@example.org', role: 'student',
  preferred_language: 'ar', created_at: '', updated_at: '', status: 'active', must_change_password: false,
  active_session_count: 1, pending_sync_count: 0, course_count: 7, submission_count: 0,
  courses: Array.from({ length: 5 }, (_, i) => ({ id: String(i), title: 'Math ' + i, cohorts: i ? [] :
    [{ id: 'A', name: 'Year one' }, { id: 'B', name: 'Elective' }] })), recent_submissions: [],
};

it.each(['en', 'ar'] as const)('reports active placement separately from total users and preserves all sources in %s', locale => {
  language = locale;
  const copy = dictionary[locale].placementReport;
  const panel = renderToStaticMarkup(<StudentPlacementReport stats={stats} />);
  expect(panel).toContain(copy.placed);
  expect(panel).toContain(copy.awaiting);
  expect(panel).toContain(copy.blocked);
  expect(panel).toContain('>43</dd>');
  expect(panel).toContain('>2</dd>');
  expect(panel).toContain('>1</dd>');
  expect(panel).not.toContain('>46</dd>');
  const detail = renderToStaticMarkup(<CoursePreview detail={student} />);
  expect(detail).toContain(copy.preview.replace('{shown}', '5').replace('{total}', '7'));
  expect(detail.match(/Math 0/g)).toHaveLength(1);
  expect(detail).toContain('Year one');
  expect(detail).toContain('Elective');
  expect(detail).toContain(copy.enrolled);
});

it('labels preparation counts as planned and hides placement metrics in open mode', () => {
  language = 'en';
  const panel = renderToStaticMarkup(<StudentPlacementReport stats={{...stats, cohort_mode: 'off'}} />);
  expect(panel).toBe('');
  const preview = renderToStaticMarkup(<CoursePreview detail={{...student, cohort_mode: 'prepare'}} />);
  expect(preview).toContain(dictionary.en.placementReport.planned);
  expect(preview).toContain(dictionary.en.placement.prepare);
});
