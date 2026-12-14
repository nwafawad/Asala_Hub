import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { readFileSync, statSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dictionary } from '@/lib/dictionary';
import { GuestEntry } from '@/components/landing/GuestEntry';
import { allowAnimation } from '@/components/landing/useMotion';
import { HomeContent } from '@/components/HomeContent';

const { auth, router } = vi.hoisted(() => ({
  auth: vi.fn(), router: { replace: vi.fn() },
}));
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary.en, language: 'en' }) }));
vi.mock('@/context/SyncContext', () => ({ useSync: () => ({ isOnline: true }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: auth }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));
vi.mock('@/components/shell/AppShell', () => ({ AppShell: () => <div>Account</div> }));
vi.mock('@/components/ui/Skeletons', () => ({ AppShellSkeleton: () => <div>Restoring</div> }));
vi.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams('tab=courses') }));
vi.mock('next/image', () => ({ default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => React.createElement('img', props) }));

let tree: ReactTestRenderer;
let media: EventTarget & { matches: boolean };
let observers: Array<(entries: { isIntersecting: boolean }[]) => void>;
let connection: EventTarget & { saveData: boolean };
let requests: string[];
let fail: boolean;
const stored = new Map<string, string>();
const visible = (isIntersecting: boolean) => observers.forEach(fn => fn([{ isIntersecting }]));
const mount = async (jsx = <GuestEntry><form /></GuestEntry>) => {
  await act(async () => { tree = create(jsx, { createNodeMock: () => ({}) }); });
};
const load = async (variant = 'desktop') => {
  await act(async () => {
    tree.root.findByType('picture').findByType('img').props.onLoad({ currentTarget: { currentSrc: '/landing/' + variant + '.avif' } });
  });
};
const button = (text: string) => tree.root.findAllByType('button').find(b => b.children.includes(text));
const click = async (text: string) => act(async () => { button(text)!.props.onClick(); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  requests = [];
  fail = false;
  observers = [];
  stored.clear();
  connection = Object.assign(new EventTarget(), { saveData: false });
  media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: { hash: '' }, scrollTo: vi.fn(), matchMedia: () => media, setTimeout, clearTimeout,
    Image: class {
      set src(url: string) { requests.push(url); }
      decode() { return fail ? Promise.reject(new Error('offline')) : Promise.resolve(); }
    },
    IntersectionObserver: class {
      constructor(fn: typeof observers[number]) { observers.push(fn); }
      observe() {}
      disconnect() {}
    },
  }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', getElementById: () => null }));
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key), setItem: (key: string, value: string) => stored.set(key, value) });
  vi.stubGlobal('navigator', { onLine: true, connection });
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('skips landing assets during restoration, signed-in sessions and admin redirects', async () => {
  auth.mockReturnValue({ isRestoring: true });
  await mount(<HomeContent />);
  expect(tree.root.findAllByType(GuestEntry)).toHaveLength(0);
  for (const role of ['student', 'educator', 'admin']) {
    auth.mockReturnValue({ user: { id: 'u', email: 'u@example.org', role }, isAuthenticated: true });
    await act(async () => tree.update(<HomeContent />));
    expect(tree.root.findAllByType(GuestEntry)).toHaveLength(0);
    expect(tree.root.findAllByType('picture')).toHaveLength(0);
  }
  expect(router.replace).toHaveBeenCalledWith('/admin');
  expect(requests).toEqual([]);
});

it('opens the existing login directly even when offline and responds to history navigation', async () => {
  window.location.hash = '#sign-in';
  Object.assign(navigator, { onLine: false });
  await mount();
  expect(tree.root.findAllByType('form')).toHaveLength(1);
  expect(tree.root.findAllByType('img')).toHaveLength(0);
  window.location.hash = '#home';
  await act(async () => { window.dispatchEvent(new Event('hashchange')); });
  expect(tree.root.findAllByType('picture')).toHaveLength(1);
  await act(async () => visible(true));
  await load();
  expect(requests).toEqual([]);
});

it('loads one matching atlas after the poster is visible, pausing without re-fetching', async () => {
  await mount();
  expect(requests).toEqual([]);
  await load('mobile');
  expect(requests).toEqual([]);
  await act(async () => visible(true));
  const playing = () => tree.root.findAllByType('div').find(n => n.props['data-playing'] !== undefined)?.props['data-playing'];
  expect(playing()).toBe(true);
  await act(async () => visible(false));
  expect(playing()).toBe(false);
  await act(async () => visible(true));
  await act(async () => {
    Object.assign(document, { visibilityState: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(playing()).toBe(false);
  await act(async () => {
    Object.assign(document, { visibilityState: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(playing()).toBe(true);
  await click('Pause motion');
  expect(playing()).toBe(false);
  expect(stored.get('asala_pause_scenery')).toBe('1');
  await click('Resume motion');
  expect(playing()).toBe(true);
  expect(requests).toEqual(['/landing/mobile-motion.webp']);
});

it('keeps reduced motion and Save-Data static, with manual walkthrough controls', async () => {
  media.matches = true;
  await mount();
  await act(async () => visible(true));
  await load();
  expect(requests).toEqual([]);
  connection.saveData = true;
  media.matches = false;
  await act(async () => { media.dispatchEvent(new Event('change')); });
  await click('Work offline');
  expect(JSON.stringify(tree.toJSON())).toContain('When the signal drops');
  expect(button('Play walkthrough')).toBeUndefined();
  expect(requests).toEqual([]);
  connection.saveData = false;
  await act(async () => { connection.dispatchEvent(new Event('change')); });
  expect(requests).toEqual(['/landing/desktop-motion.webp']);
});

it('hides unusable animation controls on a failed download and keeps the sign-in action', async () => {
  fail = true;
  await mount();
  await act(async () => visible(true));
  await load();
  expect(requests).toHaveLength(1);
  expect(button('Pause motion')).toBeUndefined();
  expect(tree.root.findAllByType('picture')).toHaveLength(1);
  await act(async () => tree.root.findByType('picture').findByType('img').props.onError());
  expect(tree.root.findAllByProps({ href: '#sign-in' }).length).toBeGreaterThan(0);
});

it('stops the walkthrough off-screen and finishes on the receipt step without looping', async () => {
  await mount();
  await act(async () => visible(true));
  await click('Play walkthrough');
  await act(async () => visible(false));
  await act(async () => { vi.advanceTimersByTime(12000); });
  expect(button('Open online')?.props['aria-current']).toBe('step');
  await act(async () => visible(true));
  for (const label of ['Work offline', 'Sync later', 'Sync later']) {
    await act(async () => { vi.advanceTimersByTime(6000); });
    expect(button(label)?.props['aria-current']).toBe('step');
  }
  expect(button('Replay walkthrough')).toBeDefined();
});

it('avoids animation on slow links and low-end devices', () => {
  for (const effectiveType of ['slow-2g', '2g', '3g']) {
    expect(allowAnimation({ connection: Object.assign(connection, { effectiveType }) }, false)).toBe(false);
  }
  expect(allowAnimation({ hardwareConcurrency: 2 }, false)).toBe(false);
  expect(allowAnimation({ deviceMemory: 1 }, false)).toBe(false);
  expect(allowAnimation({ connection: Object.assign(connection, { effectiveType: '4g', downlink: 0.5 }) }, false)).toBe(false);
});

it('keeps each responsive hero within budget, including WebP fallback', () => {
  for (const [variant, budget] of [['desktop', 400000], ['mobile', 250000]] as const) {
    const file = 'public/landing/' + variant;
    const motion = statSync(file + '-motion.webp').size;
    expect(motion).toBeLessThanOrEqual(100000);
    for (const ext of ['avif', 'webp']) expect(statSync(file + '.' + ext).size + motion).toBeLessThanOrEqual(budget);
  }
  const worker = readFileSync('public/sw.js', 'utf8');
  expect(worker).not.toContain('/landing/');
});
