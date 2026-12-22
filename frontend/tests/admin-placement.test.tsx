import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminContent } from '@/components/admin/AdminContent';
import { PlaceStudentsButton, type PlaceStudents } from '@/components/admin/PlaceStudentsButton';
import { dictionary } from '@/lib/dictionary';

const { get, location, replace, selected } = vi.hoisted(() => ({
  get: vi.fn(), location: new URLSearchParams(), replace: vi.fn(), selected: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => location,
}));
vi.mock('next/dynamic', () => ({ default: () => (props: { imported?: unknown[] }) => {
  selected(props.imported);
  return null;
} }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({
  isAuthenticated: true, user: { role: 'admin', id: 'admin' },
}) }));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary.en, direction: 'ltr' }) }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));
vi.mock('@/context/SyncContext', () => ({ useSync: () => ({ hasLockedWork: false, stale: false }) }));
vi.mock('@/components/admin/AdminDashboardView', () => ({ AdminDashboardView: () => null }));
vi.mock('@/components/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('@/components/shell/Header', () => ({ Header: () => null }));
vi.mock('@/components/auth/LoginForm', () => ({ LoginForm: () => null }));
vi.mock('@/components/ui/Toast', () => ({ ToastContainer: () => null }));
vi.mock('@/lib/api', () => ({ api: { get } }));
vi.mock('@/components/admin/UserManagementView', () => ({
  UserManagementView: ({ onPlaceStudents }: { onPlaceStudents?: PlaceStudents }) => {
    const created = [
      { id: 'a', role: 'educator' as const, full_name: 'Teacher', email: 'a@example.org' },
      { id: 'b', role: 'student' as const, full_name: 'Student', email: 'b@example.org', temporary_password: 'test-only' },
    ];
    return <PlaceStudentsButton created={created} onPlaceStudents={onPlaceStudents} onClose={vi.fn()} />;
  },
}));

let view: ReactTestRenderer;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('localStorage', { getItem: (key: string) => key.startsWith('asala:tour:') ? '1' : null, setItem: vi.fn() });
  replace.mockImplementation((url: string) => location.set('tab', new URL(url, 'https://example.org').searchParams.get('tab')!));
});
afterEach(async () => {
  await act(async () => view?.unmount());
  vi.unstubAllGlobals();
});

it.each(['off', 'unavailable'])('keeps the cohort tab closed for %s, even with a direct link', async mode => {
  location.set('tab', 'cohorts');
  if (mode === 'off') get.mockResolvedValueOnce({ data: { mode } });
  else get.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { view = create(<AdminContent />); });
  expect(get).toHaveBeenCalledWith('/admin/cohort-mode', expect.anything());
  expect(selected).not.toHaveBeenCalled();
  expect(view.root.findByType('nav').findAllByType('button').map(button => button.props['data-tour']))
    .toEqual(['adminDashboard', 'userManagement', 'about', 'help']);
});

it.each(['prepare', 'enforce'])('passes only student identity fields and forgets them on exit in %s', async mode => {
  location.set('tab', 'userManagement');
  get.mockResolvedValueOnce({ data: { mode } });
  await act(async () => { view = create(<AdminContent />); });
  await act(async () => view.root.findByType(PlaceStudentsButton).findByType('button').props.onClick());
  expect(selected).toHaveBeenLastCalledWith([{ id: 'b', full_name: 'Student', email: 'b@example.org' }]);
  expect(localStorage.setItem).toHaveBeenCalledWith('asala_admin_tab', 'cohorts');
  const tabs = () => view.root.findByType('nav').findAllByType('button');
  await act(async () => tabs()[0].props.onClick());
  await act(async () => tabs()[2].props.onClick());
  expect(selected).toHaveBeenLastCalledWith(undefined);
});
