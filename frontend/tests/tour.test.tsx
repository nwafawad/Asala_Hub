import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HomeContent } from '@/components/HomeContent';
import { AdminContent } from '@/components/admin/AdminContent';
import { PlatformOverview } from '@/components/admin/PlatformOverview';
import { HelpView, type HelpRole } from '@/components/help/HelpView';
import { Header } from '@/components/shell/Header';
import { dictionary, type Language } from '@/lib/dictionary';
import { tourLabels, tourSteps } from '@/lib/tourContent';

const roles: HelpRole[] = ['student', 'educator', 'admin'];
const tabs = new URLSearchParams();
const saved = new Map<string, string>();
const router = { replace: vi.fn() };
const replaceState = vi.fn();
const get = vi.hoisted(() => vi.fn());
const account = { role: 'student' as HelpRole, id: 'one', fullName: 'Demo' };
const auth = { user: account, isAuthenticated: true, isRestoring: false, isReAuthModalOpen: false };
const sync = { isOnline: true, hasLockedWork: false, stale: false, pendingCount: 0 };
const storage = { isNearFull: false, isQueueFull: false };
let language: Language;
let view: ReactTestRenderer;

vi.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => tabs }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('next-themes', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('@/lib/api', () => ({ api: { get } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/context/StorageContext', () => ({ useStorage: () => storage }));
vi.mock('@/context/SyncContext', () => ({ useSync: () => sync }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ activeModal: null }) }));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({
  language, direction: language === 'ar' ? 'rtl' : 'ltr', t: dictionary[language],
  toggleLanguage: () => { language = language === 'en' ? 'ar' : 'en'; },
}) }));
vi.mock('@/components/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('@/components/ui/Toast', () => ({ ToastContainer: () => null }));
vi.mock('@/components/shell/SyncIndicator', () => ({ SyncIndicator: () => null }));
vi.mock('@/components/auth/ReAuthModal', () => ({ ReAuthModal: () => null }));
vi.mock('@/components/student/CourseBrowser', () => ({ CourseBrowser: () => null }));
vi.mock('@/components/admin/AdminDashboardView', () => ({ AdminDashboardView: () => null }));
vi.mock('@/components/admin/UserManagementView', () => ({ UserManagementView: () => null }));
vi.mock('@/components/auth/LoginForm', () => ({ LoginForm: () => null }));

beforeEach(context => {
  vi.clearAllMocks();
  language = 'en';
  account.id = context.task.id;
  account.role = 'student';
  auth.isReAuthModalOpen = auth.isRestoring = sync.stale = sync.hasLockedWork = false;
  storage.isNearFull = storage.isQueueFull = false;
  saved.clear();
  tabs.set('tab', 'help');
  get.mockResolvedValue({ data: { mode: 'off' } });
  replaceState.mockImplementation((_: unknown, __: string, url: string) => {
    tabs.set('tab', new URL(url, 'https://example.org').searchParams.get('tab')!);
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { history: { replaceState } }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { getElementById: () => null }));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
});

afterEach(async () => {
  await act(async () => view?.unmount());
  vi.unstubAllGlobals();
});

const page = () => account.role === 'admin' ? <AdminContent /> : <HomeContent />;
const dialogs = () => view.root.findAllByType('dialog');
const help = () => view.root.findByType(HelpView);
const title = () => view.root.findByProps({ id: 'tour-title' }).children.join('');
async function mount() {
  await act(async () => { view = create(page()); });
}
async function refresh() {
  await act(async () => view.update(page()));
}
async function click(label: string) {
  const button = dialogs()[0].findAllByType('button').find(item => item.children.includes(label));
  expect(button).toBeDefined();
  await act(async () => button!.props.onClick());
}

it.each(roles)('has a label and instructions in both languages for every %s step', role => {
  const steps = tourSteps(role, true);
  expect(steps.length).toBeGreaterThanOrEqual(6);
  expect(steps.length).toBeLessThanOrEqual(8);
  expect(steps.at(-1)?.target).toBe('help');
  for (const step of steps) {
    for (const lang of ['en', 'ar'] as const) {
      expect(tourLabels(dictionary[lang])[step.target]).toBeTruthy();
      expect(step[lang]).toMatch(lang === 'ar' ? /[ء-ي]/ : /[a-z]/i);
      expect(step[lang]).not.toContain('undefined');
    }
  }
});

it.each(roles)('restores Help for %s, exposes both entry points and passes navigation', async role => {
  account.role = role;
  saved.set(`asala_${role}_tab`, 'help');
  saved.set(`asala:tour:v1:${account.id}`, '1');
  tabs.delete('tab');
  await mount();
  expect(dialogs()).toHaveLength(0);
  expect(help().props.role).toBe(role);
  const nav = view.root.findByType('nav').findByProps({ 'data-tour': 'help' });
  expect(nav.props['aria-current']).toBe('page');
  const header = view.root.findByType(Header).findByProps({ 'aria-label': dictionary.en.help.title });
  await act(async () => header.props.onClick());
  expect(replaceState).toHaveBeenCalledWith(null, '', role === 'admin' ? '/admin?tab=help' : '/?tab=help');
  expect(router.replace).not.toHaveBeenCalled();
  const destination = role === 'admin' ? 'userManagement' : role === 'student' ? 'courses' : 'curriculum';
  await act(async () => help().props.onNavigate(destination));
  expect(saved.get(`asala_${role}_tab`)).toBe(destination);
});

it.each(['off', 'unavailable', 'prepare', 'enforce'])('opens the admin overview from the menu, saved tab and URL in %s', async mode => {
  account.role = 'admin';
  saved.set(`asala:tour:v1:${account.id}`, '1');
  if (mode === 'unavailable') get.mockRejectedValue(new Error('offline'));
  else get.mockResolvedValue({ data: { mode } });
  const menu = () => view.root.findByType('nav').findByProps({ 'data-tour': 'about' });
  const expectOverview = () => {
    expect(menu().props['aria-current']).toBe('page');
    expect(view.root.findByType(PlatformOverview).props.cohortsEnabled)
      .toBe(mode === 'prepare' || mode === 'enforce');
  };

  await mount();
  expect(menu().findByType('span').children).toContain(dictionary.en.about.title);
  await act(async () => menu().props.onClick());
  expect(replaceState).toHaveBeenCalledWith(null, '', '/admin?tab=about');
  expect(router.replace).not.toHaveBeenCalled();
  expect(saved.get('asala_admin_tab')).toBe('about');
  expectOverview();

  await act(async () => view.unmount());
  tabs.delete('tab');
  await mount();
  expectOverview();

  await act(async () => view.unmount());
  saved.set('asala_admin_tab', 'help');
  tabs.set('tab', 'about');
  await mount();
  expectOverview();
});

it('opens once, survives sign-out after Skip, replays from Help and separates accounts', async () => {
  await mount();
  expect(title()).toBe(dictionary.en.nav.dashboard);
  await click(dictionary.en.tour.skip);
  expect(dialogs()).toHaveLength(0);
  expect(saved.get(`asala:tour:v1:${account.id}`)).toBe('1');
  await act(async () => view.unmount());
  // AuthContext drops the asala_ preferences on sign-out.
  for (const key of saved.keys()) if (key.startsWith('asala_')) saved.delete(key);
  await mount();
  expect(dialogs()).toHaveLength(0);
  const replay = help().findByProps({ onClick: help().props.onStartTour });
  expect(replay.findByType('span').children).toContain(dictionary.en.tour.start);
  await act(async () => replay.props.onClick());
  expect(title()).toBe(dictionary.en.nav.dashboard);
  for (const step of tourSteps('student').slice(1)) {
    await click(dictionary.en.tour.next);
    expect(title()).toBe(tourLabels(dictionary.en)[step.target]);
  }
  await click(dictionary.en.tour.finish);
  expect(dialogs()).toHaveLength(0);
  expect(router.replace).not.toHaveBeenCalled();
  expect(replaceState).not.toHaveBeenCalled();
  account.id += '-second';
  await refresh();
  expect(dialogs()).toHaveLength(1);
});

it('remembers Escape in this session when localStorage throws and still permits replay', async () => {
  const denied = () => { throw new Error('storage disabled'); };
  vi.stubGlobal('localStorage', { getItem: denied, setItem: denied });
  await mount();
  await act(async () => dialogs()[0].props.onKeyDown({
    key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn(),
  }));
  await act(async () => view.unmount());
  await mount();
  expect(dialogs()).toHaveLength(0);
  await act(async () => help().props.onStartTour());
  expect(dialogs()).toHaveLength(1);
});

it('waits for restoration, unlock, recovery and storage warnings and resumes the same step', async () => {
  auth.isRestoring = true;
  await mount();
  expect(dialogs()).toHaveLength(0);
  auth.isRestoring = false;
  auth.isReAuthModalOpen = true;
  await refresh();
  expect(dialogs()).toHaveLength(0);
  auth.isReAuthModalOpen = false;
  sync.hasLockedWork = true;
  await refresh();
  expect(dialogs()).toHaveLength(0);
  sync.hasLockedWork = false;
  storage.isNearFull = true;
  await refresh();
  expect(view.root.findByProps({ role: 'alertdialog' })).toBeTruthy();
  expect(dialogs()).toHaveLength(0);
  storage.isNearFull = false;
  await refresh();
  await click(dictionary.en.tour.next);
  auth.isReAuthModalOpen = true;
  await refresh();
  expect(dialogs()).toHaveLength(0);
  auth.isReAuthModalOpen = false;
  await refresh();
  expect(title()).toBe(dictionary.en.nav.courses);
  await click(dictionary.en.actions.switchLanguage);
  await refresh();
  expect(dialogs()[0].props.dir).toBe('rtl');
  expect(title()).toBe(dictionary.ar.nav.courses);
  await click(dictionary.ar.tour.back);
  expect(title()).toBe(dictionary.ar.nav.dashboard);
});

it.each(['off', 'prepare', 'enforce'])('keeps admin Help and the cohort step in sync in %s mode', async mode => {
  account.role = 'admin';
  get.mockResolvedValue({ data: { mode } });
  await mount();
  expect(help().props.cohortsEnabled).toBe(mode !== 'off');
  const titles = [title()];
  while (titles.at(-1) !== dictionary.en.help.title && titles.length < 8) {
    await click(dictionary.en.tour.next);
    titles.push(title());
  }
  expect(titles.includes(dictionary.en.placement.tab)).toBe(mode !== 'off');
  expect(titles.at(-1)).toBe(dictionary.en.help.title);
  await click(dictionary.en.tour.finish);
  expect(saved.get(`asala:tour:v1:${account.id}`)).toBe('1');
});

it('yields to a portal before opening and if it appears mid-tour', async () => {
  let prompt = true;
  let check!: () => void;
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: () => void) { check = callback; }
    observe() {}
    disconnect() {}
  });
  document.querySelector = vi.fn(() => prompt ? {} : null) as typeof document.querySelector;
  await mount();
  expect(dialogs()).toHaveLength(0);
  prompt = false;
  await act(async () => check());
  await click(dictionary.en.tour.next);
  prompt = true;
  await act(async () => check());
  expect(dialogs()).toHaveLength(0);
  expect(saved.size).toBe(0);
  prompt = false;
  await act(async () => check());
  expect(title()).toBe(dictionary.en.nav.courses);
});

it('traps Tab, returns focus and mirrors the spotlight before centring for a closed drawer', async () => {
  class Control { focus = vi.fn(); isConnected = true; }
  const previous = new Control();
  const first = new Control();
  const last = new Control();
  const modal = { showModal: vi.fn(), close: vi.fn(), contains: () => true };
  const viewport = { clientWidth: 1024, clientHeight: 768, style: { overflow: '' } };
  const panel = { offsetWidth: 384, offsetHeight: 300 };
  const anchor = {
    closest: () => null,
    getBoundingClientRect: () => {
      const start = viewport.clientWidth < 768 ? -232 : 24;
      const left = language === 'en' ? start : viewport.clientWidth - start - 208;
      return { left, right: left + 208, width: 208, height: 44, top: 100, bottom: 144 };
    },
  };
  Object.assign(document, { activeElement: previous, documentElement: viewport, querySelector: () => anchor });
  vi.stubGlobal('HTMLElement', Control);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible' }));
  await act(async () => {
    view = create(page(), {
      createNodeMock: element => {
        if (element.type === 'dialog') return modal;
        if (element.type === 'button') return last;
        if (element.type === 'div') return panel;
        return null;
      },
    });
  });
  expect(modal.showModal).toHaveBeenCalledOnce();
  const offsets = () => dialogs()[0].findAllByType('div')
    .map(node => node.props.style?.insetInlineStart).filter(value => value != null);
  expect(offsets()).toEqual([21, 252]);
  await click(dictionary.en.actions.switchLanguage);
  await refresh();
  expect(offsets()).toEqual([21, 252]);
  viewport.clientWidth = 320;
  await act(async () => { window.dispatchEvent(new Event('resize')); });
  expect(offsets()).toEqual([]);
  const tab = { key: 'Tab', currentTarget: { querySelectorAll: () => [first, last] },
    preventDefault: vi.fn(), stopPropagation: vi.fn() };
  dialogs()[0].props.onKeyDown({ ...tab, target: last });
  expect(first.focus).toHaveBeenCalledOnce();
  last.focus.mockClear();
  dialogs()[0].props.onKeyDown({ ...tab, target: first, shiftKey: true });
  expect(last.focus).toHaveBeenCalledOnce();
  await click(dictionary.ar.tour.skip);
  expect(modal.close).toHaveBeenCalledOnce();
  expect(previous.focus).toHaveBeenCalledOnce();
  expect(viewport.style.overflow).toBe('');
});
