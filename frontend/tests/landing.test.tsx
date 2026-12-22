import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { readFileSync, statSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dictionary } from '@/lib/dictionary';
import { GuestEntry } from '@/components/landing/GuestEntry';
import { allowAutoplay } from '@/components/landing/useMotion';
import { HomeContent } from '@/components/HomeContent';
import { HomeEntry } from '@/components/HomeEntry';
import { renderToString } from 'react-dom/server';

const { auth, router, shellReady, loginChunk } = vi.hoisted(() => {
  let arrive!: () => void;
  const loaded = new Promise<void>(resolve => { arrive = resolve; });
  return { auth: vi.fn(), router: { replace: vi.fn() }, shellReady: vi.fn(), loginChunk: { loaded, arrive } };
});
vi.mock('@/lib/appShell', () => ({ confirmShellReady: shellReady }));
vi.mock('@/components/auth/LoginForm', async () => {
  await loginChunk.loaded;
  return { LoginForm: () => <form /> };
});
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary.en, language: 'en' }) }));
vi.mock('@/context/SyncContext', () => ({ useSync: () => ({ isOnline: true }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: auth }));
vi.mock('@/context/OverlayContext', () => ({ useOverlay: () => ({ showToast: vi.fn() }) }));
vi.mock('@/components/shell/AppShell', () => ({ AppShell: () => <div>Account</div> }));
vi.mock('@/components/ui/Skeletons', () => ({
  AppShellSkeleton: () => <div>Restoring</div>, SkeletonCard: () => <div>Loading</div>,
}));
vi.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams('tab=courses') }));
vi.mock('next/image', () => ({ default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => React.createElement('img', props) }));

let tree: ReactTestRenderer;
let media: EventTarget & { matches: boolean };
let observers: Array<(visible: boolean, ratio: number, target?: object) => void>;
// Two items start below the fold of the 800px window, the last one is already on screen.
const entrance = (top: number) => ({ setAttribute: vi.fn(), removeAttribute: vi.fn(), getBoundingClientRect: () => ({ top }) });
const entrances = [entrance(900), entrance(1600), entrance(120)];
const entered = (node: typeof entrances[number]) =>
  node.setAttribute.mock.calls.filter(([name]) => name === 'data-entered').length;
let connection: EventTarget & { saveData: boolean };
let requests: string[];
let fail: boolean;
const stored = new Map<string, string>();
const visible = (isIntersecting: boolean, intersectionRatio = isIntersecting ? 1 : 0, target?: object) =>
  observers.forEach(fn => fn(isIntersecting, intersectionRatio, target));
const mount = async (jsx = <GuestEntry><form /></GuestEntry>) => {
  const page = { querySelectorAll: () => entrances.filter(node => !entered(node)) };
  await act(async () => { tree = create(jsx, { createNodeMock: element => element.type === 'div' ? page : {} }); });
};
const load = async (variant = 'desktop') => {
  await act(async () => {
    tree.root.findByType('picture').findByType('img').props.onLoad({ currentTarget: { currentSrc: '/landing/' + variant + '.avif' } });
  });
};
const button = (text: string) => tree.root.findAllByType('button').find(b => b.children.includes(text));
const click = async (text: string) => act(async () => { button(text)!.props.onClick(); });
const walkthrough = () => tree.root.findByProps({ id: 'how' });
const progress = () => walkthrough().findAllByType('span').find(span => span.props.onAnimationEnd);
const finishStep = async () => act(async () => progress()!.props.onAnimationEnd());

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  requests = [];
  fail = false;
  observers = [];
  entrances.forEach(node => { node.setAttribute.mockClear(); node.removeAttribute.mockClear(); });
  stored.clear();
  connection = Object.assign(new EventTarget(), { saveData: false });
  media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: { hash: '' }, innerHeight: 800, scrollTo: vi.fn(), matchMedia: () => media, setTimeout, clearTimeout,
    Image: class {
      set src(url: string) { requests.push(url); }
      decode() { return fail ? Promise.reject(new Error('offline')) : Promise.resolve(); }
    },
    IntersectionObserver: class {
      targets = new Set<object>();
      constructor(fn: (entries: { isIntersecting: boolean; intersectionRatio: number; target: object }[]) => void) {
        observers.push((isIntersecting, intersectionRatio, only) => {
          const targets = Array.from(this.targets).filter(target => !only || only === target);
          if (targets.length) fn(targets.map(target => ({ isIntersecting, intersectionRatio, target })));
        });
      }
      observe(target: object) { this.targets.add(target); }
      unobserve(target: object) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
    },
  }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    visibilityState: 'visible', getElementById: () => null, documentElement: { removeAttribute: vi.fn() },
  }));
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

it('renders the landing page for a guest without waiting for session restoration', async () => {
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  auth.mockReturnValue({ user: null, isRestoring: true });
  await mount(<HomeEntry />);
  expect(tree.root.findAllByType(GuestEntry)).toHaveLength(1);
  expect(tree.root.findAllByType('h1')).toHaveLength(1);
});

it('keeps the landing page away from a signed-in tab, except in the server markup', async () => {
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => key === 'asala_tab_key' ? 'key' : null });
  auth.mockReturnValue({ user: null, isRestoring: true });
  // The server cannot see the tab key. page.tsx hides this markup until React takes over.
  expect(renderToString(<HomeEntry />)).toContain('<h1>');
  await mount(<HomeEntry />);
  expect(tree.root.findAllByType(GuestEntry)).toHaveLength(0);
  expect(tree.root.findAllByType('picture')).toHaveLength(0);
  // A key that opens nothing ends on the landing page.
  auth.mockReturnValue({ user: null, isRestoring: false });
  await act(async () => tree.update(<HomeEntry />));
  expect(tree.root.findAllByType(GuestEntry)).toHaveLength(1);
});

it('confirms the offline shell only once the app and sign-in chunks have loaded', async () => {
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  Object.assign(document, { readyState: 'complete' });
  auth.mockReturnValue({ user: null, isRestoring: false });
  await mount(<HomeEntry />);
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(shellReady).not.toHaveBeenCalled();
  loginChunk.arrive();
  await vi.waitFor(() => expect(shellReady).toHaveBeenCalledTimes(1));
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
  await act(async () => visible(true));
  expect(entrances[0].setAttribute).not.toHaveBeenCalled();
  expect(requests).toEqual([]);
  connection.saveData = false;
  await act(async () => { connection.dispatchEvent(new Event('change')); });
  expect(requests).toEqual(['/landing/desktop-motion.webp']);
});

it('animates each landing item on its first entry and leaves already viewed items alone', async () => {
  await mount();
  const [first, second] = entrances;
  await act(async () => visible(false));
  expect(entered(first)).toBe(0);
  await act(async () => visible(true, .1, first));
  expect(first.setAttribute).toHaveBeenCalledWith('data-entered', '');
  expect(first.removeAttribute).toHaveBeenCalledWith('data-waiting');
  expect(entered(second)).toBe(0);
  await act(async () => visible(false));
  await act(async () => visible(true));
  expect(entered(first)).toBe(1);
  expect(entered(second)).toBe(1);
});

it('holds only items below the fold and never dims items already on screen', async () => {
  await mount();
  const [first, second, onScreen] = entrances;
  expect(first.setAttribute).toHaveBeenCalledWith('data-waiting', '');
  expect(second.setAttribute).toHaveBeenCalledWith('data-waiting', '');
  expect(onScreen.setAttribute).not.toHaveBeenCalled();
  await act(async () => visible(true, 1, first));
  media.matches = true;
  await act(async () => { media.dispatchEvent(new Event('change')); });
  expect(second.removeAttribute).toHaveBeenCalledWith('data-waiting');
  expect(entered(second)).toBe(0);
  await act(async () => visible(true));
  expect(entered(second)).toBe(0);
  expect(onScreen.setAttribute).not.toHaveBeenCalled();
});

it('defers entrances while hidden and disconnects them on sign-in', async () => {
  await mount();
  const [first, second] = entrances;
  for (const visibilityState of ['hidden', 'visible']) {
    await act(async () => {
      Object.assign(document, { visibilityState });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => visible(true, 1, first));
    expect(entered(first)).toBe(visibilityState === 'hidden' ? 0 : 1);
  }
  window.location.hash = '#sign-in';
  await act(async () => { window.dispatchEvent(new Event('hashchange')); });
  await act(async () => visible(true));
  expect(entered(second)).toBe(0);
  expect(tree.root.findAllByType('form')).toHaveLength(1);
});

it('retains readable sections and manual controls without scroll observation', async () => {
  Object.assign(window, { IntersectionObserver: undefined });
  await mount();
  await load();
  await click('Work offline');
  expect(JSON.stringify(tree.toJSON())).toContain('When the signal drops');
  expect(tree.root.findAllByType('article')).toHaveLength(3);
  expect(tree.root.findAllByType('details')).toHaveLength(4);
  expect(entrances[0].setAttribute).not.toHaveBeenCalled();
  expect(requests).toEqual([]);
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

it('starts the walkthrough in view, pauses off-screen and stops on the receipt until replay', async () => {
  await mount();
  await act(async () => visible(true, .1));
  expect(walkthrough().props['data-playing']).toBe(false);
  await act(async () => visible(true, .35));
  expect(walkthrough().props['data-playing']).toBe(true);
  expect(button('Pause walkthrough')).toBeDefined();
  const first = progress();
  expect(first).toBeDefined();
  await act(async () => visible(false));
  expect(walkthrough().props['data-playing']).toBe(false);
  await act(async () => visible(true));
  expect(progress()).toBe(first);
  expect(button('Open online')?.props['aria-current']).toBe('step');
  // Scrolling back into view does not replay the step's entrance. Only a real change does.
  const changed = () => walkthrough().findAll(node => node.props['data-changed'] === true).length;
  expect(changed()).toBe(0);
  await finishStep();
  expect(changed()).toBe(2);
  expect(button('Work offline')?.props['aria-current']).toBe('step');
  expect(JSON.stringify(tree.toJSON())).toContain('Queued offline');
  await click('Pause walkthrough');
  expect(walkthrough().props['data-playing']).toBe(false);
  await click('Resume walkthrough');
  await finishStep();
  expect(button('Sync later')?.props['aria-current']).toBe('step');
  expect(JSON.stringify(tree.toJSON())).toContain('Submitted');
  expect(progress()).toBeUndefined();
  expect(button('Replay walkthrough')).toBeDefined();
  await click('Replay walkthrough');
  expect(button('Open online')?.props['aria-current']).toBe('step');
  expect(walkthrough().props['data-playing']).toBe(true);
});

it('keeps a manually selected step until the visitor requests the demo again', async () => {
  await mount();
  await act(async () => visible(true));
  await click('Work offline');
  await act(async () => visible(false));
  await act(async () => visible(true));
  expect(walkthrough().props['data-playing']).toBe(false);
  expect(button('Work offline')?.props['aria-current']).toBe('step');
  await act(async () => tree.root.findAllByProps({ href: '#how' }).find(a => a.props.onClick)!.props.onClick());
  expect(button('Open online')?.props['aria-current']).toBe('step');
  expect(walkthrough().props['data-playing']).toBe(true);
});

it('allows local walkthrough motion and explicit scenery playback on a slow link', async () => {
  Object.assign(connection, { effectiveType: '3g', downlink: .5 });
  await mount();
  await act(async () => visible(true));
  await load();
  expect(requests).toEqual([]);
  expect(walkthrough().props['data-playing']).toBe(true);
  await click('Play motion');
  expect(requests).toEqual(['/landing/desktop-motion.webp']);
  expect(button('Pause motion')).toBeDefined();
  await act(async () => {
    connection.saveData = true;
    connection.dispatchEvent(new Event('change'));
  });
  expect(button('Pause motion')).toBeUndefined();
  expect(button('Play motion')).toBeUndefined();
  expect(progress()).toBeUndefined();
});

it('uses reported throughput for a borderline 3G estimate and switches artwork on native picture loads', async () => {
  Object.assign(connection, { effectiveType: '3g', downlink: 1.4 });
  await mount();
  await act(async () => visible(true));
  await load();
  const foliage = () => tree.root.findAllByType('span')
    .map(node => node.props.style?.backgroundImage)
    .filter(src => src && !src.includes('-motion.webp'));
  expect(foliage()).toEqual(Array(7).fill('url("/landing/desktop.avif")'));
  await act(async () => tree.root.findByType('picture').findByType('img').props.onLoadCapture({
    currentTarget: { currentSrc: '/landing/mobile.webp' },
  }));
  expect(foliage()).toEqual(Array(7).fill('url("/landing/mobile.webp")'));
  expect(requests).toEqual(['/landing/desktop-motion.webp', '/landing/mobile-motion.webp']);
  expect(button('Pause motion')).toBeDefined();
  await click('Pause motion');
  expect(tree.root.findByProps({ 'data-playing': false, 'aria-hidden': 'true' })).toBeDefined();
  await act(async () => { media.matches = true; media.dispatchEvent(new Event('change')); });
  expect(foliage()).toEqual([]);
});

it('honors a saved pause preference until explicitly resumed', async () => {
  stored.set('asala_pause_scenery', '1');
  await mount();
  await act(async () => visible(true));
  await load();
  expect(requests).toEqual([]);
  await click('Resume motion');
  expect(requests).toEqual(['/landing/desktop-motion.webp']);
  expect(button('Pause motion')).toBeDefined();
});

it('avoids automatic scenery downloads on slow links and low-end devices', () => {
  for (const effectiveType of ['slow-2g', '2g', '3g']) {
    expect(allowAutoplay({ connection: Object.assign(connection, { effectiveType }) })).toBe(false);
  }
  expect(allowAutoplay({ hardwareConcurrency: 2 })).toBe(false);
  expect(allowAutoplay({ deviceMemory: 1 })).toBe(false);
  expect(allowAutoplay({ connection: Object.assign(connection, { effectiveType: '4g', downlink: 0.5 }) })).toBe(false);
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
