import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { api, setAuthToken } from '@/lib/api';

const adapter = api.defaults.adapter;
afterEach(() => {
  api.defaults.adapter = adapter;
  setAuthToken(null);
  vi.unstubAllGlobals();
});

it('never serves another account’s work from the service worker during an outage', async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const self = {
    addEventListener(name: string, handler: (event: unknown) => void) { handlers[name] = handler; },
    clients: { claim: vi.fn() },
  };
  const caches = {
    match: vi.fn(() => 'private work'), open: vi.fn(), delete: vi.fn(),
    keys: async () => ['asala-lms-v1', 'asala-lms-v2', 'other'],
  };
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  runInNewContext(readFileSync('public/sw.js', 'utf8'), { self, caches, fetch, URL });
  let result!: Promise<unknown>;
  const receive = (p: Promise<unknown>) => { result = p; };
  handlers.activate({ waitUntil: receive });
  await result;
  expect(caches.delete.mock.calls).toEqual([['asala-lms-v1']]);
  for (const path of ['/auth/me', '/courses/', '/assignments/my-submissions']) {
    const request = new Request('https://school.example' + path);
    handlers.fetch({ request, respondWith: receive });
    await expect(result).rejects.toThrow('offline');
    expect(fetch).toHaveBeenCalledWith(request, { cache: 'no-store' });
  }
  expect(caches.match).not.toHaveBeenCalled();
  expect(caches.open).not.toHaveBeenCalled();
});

it('discards a late token rotation when the shared device has changed accounts', async () => {
  vi.stubGlobal('navigator', { onLine: true });
  setAuthToken('student-a', 'refresh-a');
  const attempts: string[] = [];
  api.defaults.adapter = async config => {
    attempts.push(config.url!);
    if (config.url === '/sync') throw { config, response: { status: 401 } };
    if (config.url === '/auth/refresh') setAuthToken('student-b', 'refresh-b');
    return { data: { access_token: 'new-a' }, config, status: 200, statusText: 'OK', headers: {} };
  };
  await expect(api.post('/sync', {})).rejects.toThrow('Session changed');
  expect(api.defaults.headers.common.Authorization).toBe('Bearer student-b');
  expect(attempts).toEqual(['/sync', '/auth/refresh']);
});
