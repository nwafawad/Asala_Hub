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
  const caches = {
    match: vi.fn(async () => 'private work'), open: vi.fn(async () => audio), delete: vi.fn(),
    keys: async () => ['asala-lms-v1', 'asala-lms-v2', 'asala-lms-v3', 'asala-lms-v4', 'asala-lms-v5', 'asala-lms-v6', 'asala-lms-v7', 'asala-lms-v8', 'asala-lms-v9', 'asala-lms-v10', 'asala-audio-v1', 'other'],
  };
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, caches, fetch, URL });
  let result!: Promise<unknown>;
  const receive = (p: Promise<unknown>) => { result = p; };
  handlers.activate({ waitUntil: receive });
  await result;
  expect(caches.delete.mock.calls).toEqual([['asala-lms-v1'], ['asala-lms-v2'], ['asala-lms-v3'], ['asala-lms-v4'], ['asala-lms-v5'], ['asala-lms-v6'], ['asala-lms-v7'], ['asala-lms-v8'], ['asala-lms-v9']]);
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
  caches.match.mockResolvedValueOnce('').mockResolvedValueOnce('public shell');
  handlers.fetch({ request: { url: 'https://school.example/?tab=myWork', headers: new Headers(),
    method: 'GET', mode: 'navigate' }, respondWith: receive });
  await expect(result).resolves.toBe('public shell');
  expect(caches.match).toHaveBeenLastCalledWith('/');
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

it('serves a cached shell on repeat visits without storing landing art with course assets', async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const origin = 'https://school.example';
  const self = {
    location: { origin },
    addEventListener(name: string, handler: (event: unknown) => void) { handlers[name] = handler; },
  };
  const caches = { match: vi.fn(async () => 'offline shell'), open: vi.fn() };
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, caches, fetch, URL });
  const receive = vi.fn();
  for (const file of ['desktop.avif','mobile.webp','desktop-motion.webp','writing.webp']) {
    handlers.fetch({ request: new Request(origin + '/landing/' + file), respondWith: receive });
  }
  expect(receive).not.toHaveBeenCalled();
  expect(caches.match).not.toHaveBeenCalled();
  handlers.fetch({ request: new Request(origin + '/'), respondWith: receive });
  await expect(receive.mock.calls[0][0]).resolves.toBe('offline shell');
  expect(fetch).not.toHaveBeenCalled();
  expect(caches.open).not.toHaveBeenCalled();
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
