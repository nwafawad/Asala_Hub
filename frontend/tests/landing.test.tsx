import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dictionary } from '@/lib/dictionary';
import { GuestEntry } from '@/components/landing/GuestEntry';
import { scenes, type Scene } from '@/components/landing/scenes';
import { allowAutoplay } from '@/components/landing/useMotion';
import { HomeContent } from '@/components/HomeContent';
import { HomeEntry } from '@/components/HomeEntry';
import { renderToString } from 'react-dom/server';

const { auth, router, shellReady, loginChunk } = vi.hoisted(() => {
  let arrive!: () => void;
  const loaded = new Promise<void>(resolve => { arrive = resolve; });
  return { auth: vi.fn(), router: { replace: vi.fn() }, shellReady: vi.fn(), loginChunk: { loaded, arrive } };
});
// The renderer needs WebGL. Record what the page asks of it instead.
type Art = { name: string; image: object; seconds?: number; end: () => void; playing: boolean; destroyed: boolean };
const { arts, renderer } = vi.hoisted(() => ({ arts: [] as Art[], renderer: { supported: true } }));
vi.mock('@/components/landing/livingArt', () => ({
  animateArt: (_: unknown, image: object, name: string, options: { seconds?: number; onEnd: () => void }) => {
    if (!renderer.supported) return null;
    const art: Art = { name, image, seconds: options.seconds, end: options.onEnd, playing: false, destroyed: false };
    arts.push(art);
    return {
      play: () => { art.playing = true; },
      pause: () => { art.playing = false; },
      destroy: () => { art.playing = false; art.destroyed = true; },
    };
  },
}));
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
const stored = new Map<string, string>();
const visible = (isIntersecting: boolean, intersectionRatio = isIntersecting ? 1 : 0, target?: object) =>
  observers.forEach(fn => fn(isIntersecting, intersectionRatio, target));
const mount = async (jsx = <GuestEntry><form /></GuestEntry>) => {
  const page = { querySelectorAll: () => entrances.filter(node => !entered(node)) };
  await act(async () => { tree = create(jsx, { createNodeMock: element => element.type === 'div' ? page : {} }); });
};
const settle = () => act(async () => { await vi.dynamicImportSettled(); });
const load = async (variant = 'desktop') => {
  await act(async () => {
    tree.root.findByType('picture').findByType('img').props.onLoad({ currentTarget: { currentSrc: '/landing/' + variant + '.avif' } });
  });
  await settle();
};
const loadIllustration = async (name: string) => {
  const image = { name };
  await act(async () => {
    tree.root.findAllByType('img').find(img => img.props.src === '/landing/' + name + '.webp')!.props.onLoad({ currentTarget: image });
  });
  await settle();
};
const scenery = (name: string) => arts.filter(art => art.name === name);
const button = (text: string) => tree.root.findAllByType('button').find(b => b.children.includes(text));
const click = async (text: string) => { await act(async () => { button(text)!.props.onClick(); }); await settle(); };
const walkthrough = () => tree.root.findByProps({ id: 'how' });
const progress = () => walkthrough().findAllByType('span').find(span => span.props.onAnimationEnd);
const finishStep = async () => act(async () => progress()!.props.onAnimationEnd());

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  arts.length = 0;
  renderer.supported = true;
  observers = [];
  entrances.forEach(node => { node.setAttribute.mockClear(); node.removeAttribute.mockClear(); });
  stored.clear();
  connection = Object.assign(new EventTarget(), { saveData: false });
  media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: { hash: '' }, innerHeight: 800, scrollTo: vi.fn(), matchMedia: () => media, setTimeout, clearTimeout,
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
  expect(arts).toEqual([]);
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
  expect(arts).toEqual([]);
});

it('animates the poster itself, pausing off-screen, in hidden tabs and on request', async () => {
  await mount();
  await load('mobile');
  expect(arts).toEqual([]);
  await act(async () => visible(true));
  await settle();
  expect(arts.map(art => art.name)).toEqual(['mobile']);
  const [art] = arts;
  expect(art.seconds).toBeUndefined();
  expect(art.playing).toBe(true);
  await act(async () => visible(false));
  expect(art.playing).toBe(false);
  await act(async () => visible(true));
  expect(art.playing).toBe(true);
  for (const visibilityState of ['hidden', 'visible']) {
    await act(async () => {
      Object.assign(document, { visibilityState });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(art.playing).toBe(visibilityState === 'visible');
  }
  await click('Pause motion');
  expect(art.playing).toBe(false);
  expect(stored.get('asala_pause_scenery')).toBe('1');
  await click('Resume motion');
  expect(art.playing).toBe(true);
  expect(arts).toHaveLength(1);
});

it('keeps reduced motion and Save-Data static, with manual walkthrough controls', async () => {
  media.matches = true;
  await mount();
  await act(async () => visible(true));
  await load();
  await loadIllustration('writing');
  await loadIllustration('mission');
  connection.saveData = true;
  media.matches = false;
  await act(async () => { media.dispatchEvent(new Event('change')); });
  await click('Work offline');
  expect(JSON.stringify(tree.toJSON())).toContain('When the signal drops');
  expect(button('Play walkthrough')).toBeUndefined();
  await act(async () => visible(true));
  expect(entrances[0].setAttribute).not.toHaveBeenCalled();
  expect(tree.root.findAllByType('canvas')).toHaveLength(0);
  expect(arts).toEqual([]);
  connection.saveData = false;
  await act(async () => { connection.dispatchEvent(new Event('change')); });
  await settle();
  expect(scenery('desktop')).toHaveLength(1);
});

it('moves the lesson scene with the walkthrough and the mission scene for under five seconds', async () => {
  await mount();
  await act(async () => visible(true));
  await loadIllustration('writing');
  await loadIllustration('mission');
  const [lesson] = scenery('writing');
  expect(lesson.playing).toBe(true);
  expect(lesson.seconds).toBeUndefined();
  await click('Pause walkthrough');
  expect(lesson.playing).toBe(false);
  await click('Play walkthrough');
  expect(lesson.playing).toBe(true);
  await finishStep();
  await finishStep();
  expect(lesson.playing).toBe(false);

  const [mission] = scenery('mission');
  expect(mission.seconds).toBeLessThan(5);
  const canvases = tree.root.findAllByType('canvas').length;
  await act(async () => mission.end());
  expect(tree.root.findAllByType('canvas')).toHaveLength(canvases - 1);
  expect(mission.destroyed).toBe(true);
  await act(async () => visible(false));
  await act(async () => visible(true));
  await settle();
  expect(scenery('mission')).toHaveLength(1);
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
  expect(arts).toEqual([]);
});

it('keeps the poster and hides the motion controls when the scenery cannot run', async () => {
  renderer.supported = false;
  await mount();
  await act(async () => visible(true));
  await load();
  expect(button('Pause motion')).toBeUndefined();
  expect(tree.root.findAllByType('canvas')).toHaveLength(0);
  expect(tree.root.findAllByType('picture')).toHaveLength(1);
  await act(async () => tree.root.findByType('picture').findByType('img').props.onError());
  expect(tree.root.findAllByProps({ href: '#sign-in' }).length).toBeGreaterThan(0);
});

it('falls back to the poster when the device turns out to be too slow', async () => {
  await mount();
  await act(async () => visible(true));
  await load();
  expect(button('Pause motion')).toBeDefined();
  await act(async () => arts[0].end());
  expect(button('Pause motion')).toBeUndefined();
  expect(button('Play motion')).toBeUndefined();
  expect(tree.root.findAllByType('canvas')).toHaveLength(0);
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

it('leaves the scenery to the visitor on a low-end device', async () => {
  Object.assign(navigator, { hardwareConcurrency: 2 });
  await mount();
  await act(async () => visible(true));
  await load();
  expect(arts).toEqual([]);
  expect(walkthrough().props['data-playing']).toBe(true);
  await click('Play motion');
  expect(scenery('desktop')).toHaveLength(1);
  expect(button('Pause motion')).toBeDefined();
  await act(async () => {
    connection.saveData = true;
    connection.dispatchEvent(new Event('change'));
  });
  expect(button('Pause motion')).toBeUndefined();
  expect(button('Play motion')).toBeUndefined();
  expect(progress()).toBeUndefined();
});

it('switches scenes when the picture source changes at the breakpoint', async () => {
  await mount();
  await act(async () => visible(true));
  await load();
  await act(async () => tree.root.findByType('picture').findByType('img').props.onLoadCapture({
    currentTarget: { currentSrc: '/landing/mobile.webp' },
  }));
  await settle();
  expect(arts.map(art => [art.name, art.playing, art.destroyed])).toEqual([['desktop', false, true], ['mobile', true, false]]);
  expect(button('Pause motion')).toBeDefined();
});

it('honors a saved pause preference until explicitly resumed', async () => {
  stored.set('asala_pause_scenery', '1');
  await mount();
  await act(async () => visible(true));
  await load();
  expect(arts).toEqual([]);
  await click('Resume motion');
  expect(scenery('desktop')).toHaveLength(1);
  expect(button('Pause motion')).toBeDefined();
});

it('starts the scenery by itself only on capable devices, whatever the connection', () => {
  expect(allowAutoplay({ connection: Object.assign(connection, { effectiveType: '2g', downlink: 0.1 }) })).toBe(true);
  expect(allowAutoplay({ hardwareConcurrency: 2 })).toBe(false);
  expect(allowAutoplay({ deviceMemory: 1 })).toBe(false);
});

it('announces the chosen audience and marks only its tab', async () => {
  await mount();
  await click('Educators');
  const tabs = tree.root.findAllByType('button').filter(b => b.props['aria-pressed'] !== undefined);
  expect(tabs.map(tab => tab.props['aria-pressed'])).toEqual([false, true, false]);
  expect(tabs.map(tab => tab.findAllByType('span').length)).toEqual([0, 1, 0]);
});

it('keeps each hero picture within budget and gives every scene an existing picture', () => {
  for (const [variant, budget] of [['desktop', 300000], ['mobile', 150000]] as const)
    for (const ext of ['avif', 'webp']) expect(statSync('public/landing/' + variant + '.' + ext).size).toBeLessThanOrEqual(budget);
  for (const [name, { width, height, parts, still }] of Object.entries<Scene>(scenes)) {
    expect(existsSync('public/landing/' + name + '.webp')).toBe(true);
    // The shader has room for two still areas. Others would be ignored silently.
    expect(still.length).toBeLessThanOrEqual(2);
    for (const { area: [x, y] } of parts) expect(x >= 0 && x <= width && y >= 0 && y <= height).toBe(true);
  }
  expect(readFileSync('public/sw.js', 'utf8')).not.toContain('/landing/');
});

it('gives both hero layouts a small boat sheet that starts out like the painting', () => {
  for (const name of ['desktop', 'mobile'] as const) {
    const { fleet, width, height }: Scene = scenes[name];
    expect(statSync('public' + fleet!.sheet).size).toBeLessThanOrEqual(40000);
    const [from, to] = fleet!.route;
    for (const size of fleet!.start) expect(size > from && size < to).toBe(true);
    // Boats enter and leave where something in front hides them, never at a visible edge.
    const [left, top, w, h] = fleet!.front;
    expect(left >= 0 && top >= 0 && left + w <= width && top + h <= height).toBe(true);
    for (const size of fleet!.route) {
      const x = fleet!.near[0] + (1 - size) * fleet!.away[0];
      expect(x > left && x < left + w).toBe(true);
    }
    for (const { area: [, , aw, ah], at: [u, v] } of fleet!.covers) expect(u + aw <= 512 && v + ah <= 512 - h / 2).toBe(true);
  }
});
