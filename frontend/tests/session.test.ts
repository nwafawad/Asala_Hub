import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { api, endAuthSession, setAuthToken } from '@/lib/api';

import { isEducatorUser } from '@/lib/utils';

it('uses the account role even when the address suggests another role', () => {
  expect(isEducatorUser({ role: 'student', email: 'teacher-prof@educator.org' })).toBe(false);
  expect(isEducatorUser({ email: 'teacher@example.org' })).toBe(false);
  expect(isEducatorUser({ role: 'educator' })).toBe(true);
});

const adapter = api.defaults.adapter;
afterEach(() => {
  api.defaults.adapter = adapter;
  setAuthToken(null);
  vi.unstubAllGlobals();
});

it('never serves another account’s work from the service worker during an outage', async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const self = {
    location: { origin: "https://school.example" },
    addEventListener(name: string, handler: (event: unknown) => void) { handlers[name] = handler; },
    clients: { claim: vi.fn() },
  };
  const audio = { keys: async () => [{url:'https://school.example/uploads/modules/test.mp3'},
    {url:'https://school.example/public.mp3'}], delete: vi.fn() };
  const shell = { match: vi.fn() };
  const caches = {
    match: vi.fn(async () => 'private work'), open: vi.fn(async () => audio), delete: vi.fn(),
    keys: async () => ['asala-lms-v1', 'asala-lms-v2', 'asala-lms-v3', 'asala-lms-v4', 'asala-lms-v5', 'asala-lms-v6', 'asala-lms-v7', 'asala-lms-v8', 'asala-lms-v9', 'asala-lms-v10', 'asala-lms-v11', 'asala-audio-v1', 'other'],
  };
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, caches, fetch, URL, setTimeout, clearTimeout });
  let result!: Promise<unknown>;
  const receive = (p: Promise<unknown>) => { result = p; };
  handlers.activate({ waitUntil: receive });
  await result;
  expect(caches.delete.mock.calls).toEqual([['asala-lms-v1'], ['asala-lms-v2'], ['asala-lms-v3'], ['asala-lms-v4'], ['asala-lms-v5'], ['asala-lms-v6'], ['asala-lms-v7'], ['asala-lms-v8'], ['asala-lms-v9'], ['asala-lms-v10']]);
  expect(audio.delete.mock.calls).toEqual([[{url:'https://school.example/uploads/modules/test.mp3'}]]);
  caches.open.mockClear();
  for (const path of ['/auth/me', '/auth/me/course-access', '/courses/test/roster', '/courses/', '/assignments/my-submissions', '/uploads/modules/test.mp3']) {
    const request = new Request('https://school.example' + path);
    handlers.fetch({ request, respondWith: receive });
    await expect(result).rejects.toThrow('offline');
    expect(fetch).toHaveBeenCalledWith(request, { cache: 'no-store' });
  }
  expect(caches.match).not.toHaveBeenCalled();
  expect(caches.open).not.toHaveBeenCalled();
  caches.open.mockResolvedValue(shell as never);
  shell.match.mockResolvedValue('public shell');
  handlers.fetch({ request: { url: 'https://school.example/?tab=myWork', headers: new Headers(),
    method: 'GET', mode: 'navigate' }, respondWith: receive, waitUntil: vi.fn() });
  await expect(result).resolves.toBe('public shell');
  expect(shell.match).toHaveBeenLastCalledWith('/');
});

it('discards a late token rotation when the shared device has changed accounts', async () => {
  vi.stubGlobal('navigator', { onLine: true });
  setAuthToken('student-a', 'refresh-a');
  const attempts: string[] = [];
  api.defaults.adapter = async config => {
    attempts.push(config.url!);
    if (config.url === '/sync') throw { config, response: { status: 401 } };
    if (config.url === '/auth/refresh') setAuthToken('student-b', 'refresh-b');
    return { data: { access_token: 'new-a', refresh_token: 'late-a' }, config, status: 200, statusText: 'OK', headers: {} };
  };
  await expect(api.post('/sync', {})).rejects.toThrow('Session changed');
  expect(api.defaults.headers.common.Authorization).toBe('Bearer student-b');
  expect(attempts).toEqual(['/sync', '/auth/refresh', '/auth/logout']);
});

it('serves the cached shell offline without storing landing art with course assets', async () => {
  const worker = startWorker({ '/': page('offline shell') });
  for (const file of ['desktop.avif','mobile.webp','desktop-motion.webp','writing.webp']) {
    expect(worker.get('/landing/' + file)).toBeUndefined();
  }
  expect(worker.fetch).not.toHaveBeenCalled();
  await expect(body(worker.visit('/'))).resolves.toBe('offline shell');
  expect(worker.keys()).toEqual(['/']);
});

const origin = 'https://school.example';
const page = (text: string, type = 'text/html', status = 200) =>
  new Response(text, { status, headers: { 'content-type': type } });
const release = (name: string) => page(`<script src="/_next/static/chunks/webpack-${name}.js"></script>${name}`);
const body = async (response: Promise<Response> | undefined) => (await response)!.text();
const ready = (name: string, ...assets: string[]) => ({
  type: 'ASALA_SHELL_READY', runtime: `/_next/static/chunks/webpack-${name}.js`, assets,
});

// The worker against an in-memory cache and a switchable network.
function startWorker(stored: Record<string, Response> = {}, previous: Record<string, Response> = {}) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const entries = new Map(Object.entries(stored).map(([path, response]) => [origin + path, response]));
  const href = (key: string | Request) => new URL(typeof key === 'string' ? key : key.url, origin).href;
  const fetch = vi.fn<(input: unknown) => Promise<Response>>().mockRejectedValue(new Error('offline'));
  const cache = {
    match: async (key: string | Request) => entries.get(href(key))?.clone(),
    put: async (key: string | Request, response: Response) => { entries.set(href(key), response); },
    delete: async (key: string | Request) => entries.delete(href(key)),
    add: async (key: string) => {
      const response = await fetch(key);
      if (!response.ok) throw new Error('not stored');
      entries.set(href(key), response);
    },
    keys: async () => [...entries.keys()].map(url => ({ url })),
  };
  const older = {
    match: async (key: { url: string }) => previous[key.url.slice(origin.length)]?.clone(),
    keys: async () => Object.keys(previous).map(path => ({ url: origin + path })),
  };
  const self = {
    location: { origin },
    skipWaiting: vi.fn(),
    addEventListener(name: string, handler: (event: unknown) => void) { handlers[name] = handler; },
  };
  runInNewContext(readFileSync('public/sw.js', 'utf8'), {
    self, fetch, URL, setTimeout, clearTimeout, console: { warn: vi.fn() },
    caches: {
      open: async (name: string) => name === 'asala-lms-v10' ? older : cache,
      keys: async () => ['asala-lms-v10', 'asala-audio-v1'],
      match: cache.match,
    },
  });
  const work: Promise<unknown>[] = [];
  const waitUntil = (p: Promise<unknown>) => { work.push(p); };
  const send = (request: unknown) => {
    let response: Promise<Response> | undefined;
    handlers.fetch({ request, waitUntil, respondWith: (p: Promise<Response>) => { response = p; } });
    return response;
  };
  return {
    fetch,
    settle: () => Promise.all(work),
    install: async () => { handlers.install({ waitUntil }); await Promise.all(work); },
    keys: () => [...entries.keys()].map(key => key.slice(origin.length)).sort(),
    text: async (path: string) => (await cache.match(path))?.text(),
    visit: (path: string) => send({ url: origin + path, method: 'GET', mode: 'navigate', headers: new Headers() }),
    get: (path: string, headers?: Record<string, string>) => send(new Request(origin + path, { headers })),
    post: async (data: unknown) => { handlers.message({ data, waitUntil }); await Promise.all(work); },
  };
}

it('shows a new release to a returning visitor and keeps the old shell until it is complete', async () => {
  const worker = startWorker({ '/': release('old') });
  worker.fetch.mockResolvedValueOnce(release('new'));
  await expect(body(worker.visit('/?tab=myWork'))).resolves.toContain('new');
  await worker.settle();
  expect(worker.keys()).toEqual(['/', '/?asala-pending']);
  await expect(worker.text('/')).resolves.toContain('old');
  await expect(body(worker.visit('/?tab=courses'))).resolves.toContain('old');

  // A report from the old page says nothing about the new one.
  await worker.post(ready('old'));
  await expect(worker.text('/')).resolves.toContain('old');

  worker.fetch.mockImplementation(async path => String(path).endsWith('b.js')
    ? page('', 'text/plain', 404) : page('js', 'text/javascript'));
  await worker.post(ready('new', '/_next/static/a.js', '/_next/static/b.js'));
  await expect(worker.text('/')).resolves.toContain('old');

  worker.fetch.mockClear().mockResolvedValue(page('js', 'text/javascript'));
  await worker.post(ready('new', '/_next/static/a.js', '/_next/static/b.js',
    '/auth/me', '/_next/static/../../auth/me', 'https://other.example/_next/static/c.js'));
  const runtime = '/_next/static/chunks/webpack-new.js';
  expect(worker.fetch.mock.calls).toEqual([['/_next/static/b.js']]);
  await expect(worker.text('/')).resolves.toContain('new');
  expect(worker.keys()).toEqual(['/', '/_next/static/a.js', '/_next/static/b.js', runtime]);
});

it('carries the saved app into an updated worker and drops its chunks after the next release', async () => {
  const worker = startWorker({}, {
    '/': release('old'), '/_next/static/old.js': page('js', 'text/javascript'),
    '/?tab=courses': release('older'), '/icon-32.png': page('icon', 'image/png'),
  });
  await worker.install();
  expect(worker.fetch).not.toHaveBeenCalledWith('/');
  expect(worker.keys()).toEqual(['/', '/_next/static/old.js']);

  worker.fetch.mockResolvedValueOnce(release('new')).mockResolvedValue(page('js', 'text/javascript'));
  await worker.visit('/');
  await worker.settle();
  await worker.post(ready('new', '/_next/static/new.js'));
  expect(worker.keys()).toEqual(['/', '/_next/static/chunks/webpack-new.js', '/_next/static/new.js']);

  // The same release again keeps chunks opened since, such as the grade book.
  worker.fetch.mockResolvedValueOnce(page('js', 'text/javascript')).mockResolvedValueOnce(release('new'));
  await worker.get('/_next/static/gradebook.js');
  await worker.visit('/');
  await worker.settle();
  await worker.post(ready('new', '/_next/static/new.js'));
  expect(worker.keys()).toContain('/_next/static/gradebook.js');
});

it('stores the assets of a first visit against the precached shell', async () => {
  const worker = startWorker({ '/': release('old') });
  worker.fetch.mockResolvedValue(page('js', 'text/javascript'));
  await worker.post(ready('other', '/_next/static/x.js'));
  expect(worker.keys()).toEqual(['/']);
  await worker.post(ready('old', '/_next/static/a.js'));
  expect(worker.keys()).toEqual(['/', '/_next/static/a.js', '/_next/static/chunks/webpack-old.js']);
});

it('keeps the old shell when an older page shares the runtime but not the new scripts', async () => {
  const shell = (chunk: string) => page(`<link href="/_next/static/css/a.css">
    <script src="/_next/static/chunks/webpack-same.js"></script>
    <script src="/_next/static/chunks/${chunk}.js"></script>`);
  const worker = startWorker({ '/': shell('layout-1'), '/?asala-pending': shell('layout-2') });
  worker.fetch.mockImplementation(async path => String(path).includes('layout-2')
    ? page('', 'text/plain', 404) : page('asset', 'text/javascript'));
  await worker.post(ready('same', '/_next/static/chunks/layout-1.js'));
  await expect(worker.text('/')).resolves.toContain('layout-1');
  worker.fetch.mockResolvedValue(page('asset', 'text/javascript'));
  await worker.post(ready('same'));
  await expect(worker.text('/')).resolves.toContain('layout-2');
  expect(worker.keys()).toContain('/_next/static/chunks/layout-2.js');
});

it('falls back to the cached shell after three seconds and still saves the slow release', async () => {
  vi.useFakeTimers();
  try {
    const worker = startWorker({ '/': release('old') });
    let arrive!: (response: Response) => void;
    worker.fetch.mockReturnValueOnce(new Promise(resolve => { arrive = resolve; }));
    let shown: Response | undefined;
    void worker.visit('/')!.then(response => { shown = response; });
    await vi.advanceTimersByTimeAsync(2999);
    expect(shown).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await expect(shown!.text()).resolves.toContain('old');
    arrive(release('new'));
    await worker.settle();
    await expect(worker.text('/?asala-pending')).resolves.toContain('new');

    worker.fetch.mockReturnValueOnce(new Promise(resolve => { arrive = resolve; }));
    const uncached = worker.visit('/help');
    await vi.advanceTimersByTimeAsync(5000);
    arrive(page('help'));
    await expect(body(uncached)).resolves.toBe('help');
    await worker.settle();
    await expect(worker.text('/help')).resolves.toBe('help');
  } finally {
    vi.useRealTimers();
  }
});

it('falls back at once offline or on a server error, using a pending shell only as a last resort', async () => {
  const worker = startWorker({ '/?asala-pending': release('new') });
  await expect(body(worker.visit('/?tab=myWork'))).resolves.toContain('new');
  await expect(worker.visit('/help')).rejects.toThrow('offline');
  worker.fetch.mockResolvedValueOnce(page('down', 'text/html', 503));
  await expect(body(worker.visit('/'))).resolves.toContain('new');
});

it.each([
  ['a missing page', page('gone', 'text/html', 404)],
  ['a non-HTML answer', page('{}', 'application/json')],
  ['a redirect', Object.defineProperty(page('portal'), 'redirected', { value: true })],
])('does not replace the cached shell with %s', async (_, response) => {
  const worker = startWorker({ '/': release('old') });
  worker.fetch.mockResolvedValueOnce(response);
  await worker.visit('/');
  await worker.settle();
  expect(worker.keys()).toEqual(['/']);
  await expect(worker.text('/')).resolves.toContain('old');
});

it('keeps RSC payloads and HTML apart', async () => {
  const worker = startWorker({ '/': release('old') });
  await expect(worker.get('/', { RSC: '1' })).rejects.toThrow('offline');
  worker.fetch.mockResolvedValueOnce(page('bare', 'text/x-component'));
  await expect(body(worker.get('/', { RSC: '1' }))).resolves.toBe('bare');
  worker.fetch.mockResolvedValueOnce(page('payload', 'text/x-component'));
  await expect(body(worker.get('/?_rsc=1', { RSC: '1' }))).resolves.toBe('payload');
  await expect(worker.text('/')).resolves.toContain('old');
  await expect(body(worker.get('/?_rsc=1', { RSC: '1' }))).resolves.toBe('payload');
  await expect(body(worker.visit('/'))).resolves.toContain('old');
});

it.each([true, false])('clears local access immediately on logout when online is %s', async online => {
  vi.stubGlobal('navigator', { onLine: online });
  const requests: unknown[] = [];
  api.defaults.adapter = async config => {
    requests.push([config.url, JSON.parse(config.data)]);
    throw new Error('unreachable');
  };
  setAuthToken('student-a', 'current-refresh');
  endAuthSession();
  expect(api.defaults.headers.common.Authorization).toBeUndefined();
  expect(requests).toEqual(online ? [['/auth/logout', { refresh_token: 'current-refresh' }]] : []);
});

it.each(['valid', 'expired', 'missing', 'unreachable'])('handles a %s refresh on the first sync after reconnect', async mode => {
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', new EventTarget());
  const expired = vi.fn();
  window.addEventListener('asala:session-expired', expired);
  setAuthToken('old', mode === 'missing' ? null : 'saved');
  const paths: string[] = [];
  api.defaults.adapter = async config => {
    paths.push(config.url!);
    if (config.url === '/auth/refresh') {
      expect(JSON.parse(config.data)).toEqual({ refresh_token: 'saved' });
      if (mode === 'unreachable') throw new Error('offline');
      if (mode === 'expired') throw { config, response: { status: 401 } };
    } else if (config.headers.Authorization !== 'Bearer fresh') {
      throw { config, response: { status: 401 } };
    }
    return { config, data: { access_token: 'fresh', refresh_token: 'rotated' }, status: 200, statusText: 'OK', headers: {} };
  };
  const request = api.post('/sync', {});
  if (mode === 'valid') {
    await expect(request).resolves.toMatchObject({ status: 200 });
    expect(paths).toEqual(['/sync', '/auth/refresh', '/sync']);
  } else {
    await expect(request).rejects.toBeDefined();
    expect(paths).toEqual(mode === 'missing' ? ['/sync'] : ['/sync', '/auth/refresh']);
  }
  expect(expired).toHaveBeenCalledTimes(mode === 'expired' || mode === 'missing' ? 1 : 0);
});

it('rotates expired credentials for an access refresh without replaying login requests', async () => {
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', new EventTarget());
  const url = '/auth/me/course-access';
  const attempts: string[] = [];
  setAuthToken('expired', 'refresh');
  api.defaults.adapter = async config => {
    attempts.push(config.url!);
    if (config.url === '/auth/refresh') return { status: 200, statusText: '', headers: {}, config,
      data: { access_token: 'renewed', refresh_token: 'replacement' } };
    if (config.url === url && config.headers.Authorization === 'Bearer renewed') {
      return { data: {}, status: 200, statusText: '', headers: {}, config };
    }
    throw { config, response: { status: 401 } };
  };
  await api.get(url);
  await expect(api.post('/auth/first-password')).rejects.toBeDefined();
  expect(attempts).toEqual([url, '/auth/refresh', url, '/auth/first-password']);
});
