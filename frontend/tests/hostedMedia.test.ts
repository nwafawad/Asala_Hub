import { afterEach, expect, it, vi } from 'vitest';
import { api, setAuthToken } from '@/lib/api';
import { activateAccount } from '@/lib/db';
import { cacheAudioLecture, getCachedAudioObjectUrl, isAudioCached } from '@/lib/audioCache';
import { hostedMediaPath, loadHostedMedia } from '@/lib/hostedMedia';
import { mapModuleReadToCached } from '@/lib/mappers';

const adapter = api.defaults.adapter;
const moduleId = crypto.randomUUID();
const path = '/uploads/modules/' + moduleId + '/audio.mp3';

afterEach(() => {
  activateAccount(null);
  api.defaults.adapter = adapter;
  setAuthToken(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('uses authenticated requests only for application media and keeps it out of shared audio storage', async () => {
  const host = 'https://files.example.org';
  vi.stubEnv('NEXT_PUBLIC_API_URL', host);
  const caches = {open: vi.fn()};
  vi.stubGlobal('window', {caches});
  vi.stubGlobal('caches', caches);
  const owner = crypto.randomUUID();
  activateAccount(owner);
  setAuthToken('sample');
  const calls: string[] = [];
  api.defaults.adapter = async config => {
    expect(config.headers.Authorization).toBe('Bearer sample');
    expect(config.headers['X-Asala-Actor']).toBe(owner);
    expect(config.responseType).toBe('blob');
    calls.push(config.url!);
    return {data: new Blob(['audio']), status: 200, statusText: 'OK', headers: {}, config};
  };
  const signal = new AbortController().signal;
  for (const url of [path, host + path]) {
    expect(hostedMediaPath(url)).toBe(path);
    expect(await isAudioCached(url)).toBe(false);
    expect(await cacheAudioLecture(url)).toBe(false);
    expect(await getCachedAudioObjectUrl(url)).toBeNull();
    expect(await (await loadHostedMedia(url, signal)).text()).toBe('audio');
  }
  expect(caches.open).not.toHaveBeenCalled();
  for (const url of [host + '.elsewhere.org' + path, '//external.example' + path, '/auth/me', path + '/extra']) {
    expect(hostedMediaPath(url)).toBeNull();
    await expect(loadHostedMedia(url, signal)).rejects.toThrow('Unavailable media');
  }
  expect(calls).toEqual([path, path]);
});

it('rejects a late file response after switching accounts', async () => {
  activateAccount(crypto.randomUUID());
  api.defaults.adapter = async config => {
    activateAccount(crypto.randomUUID());
    return {data: new Blob(['private']), status: 200, statusText: 'OK', headers: {}, config};
  };
  await expect(loadHostedMedia(path, new AbortController().signal)).rejects.toBeDefined();
});

it('maps server variants without displacing an explicit media URL', () => {
  const original = path.replace('audio.mp3', 'original.mp4');
  const dto = {id: moduleId, course_id: 'course', title: 'Media', content: '', order_index: 1,
    created_at: '', updated_at: '', media_variants: {original, audio: path}};
  expect(mapModuleReadToCached({...dto, content_type: 'video'}).videoUrl).toBe(original);
  expect(mapModuleReadToCached({...dto, content_type: 'audio'}).audioUrl).toBe(path);
  expect(mapModuleReadToCached({...dto, content_type: 'audio', media_url: 'external'}).audioUrl).toBe('external');
});
