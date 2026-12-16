import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { api, setAuthToken } from '@/lib/api';
import { activateAccount } from '@/lib/db';
import { cacheAudioLecture, getCachedAudioObjectUrl, isAudioCached } from '@/lib/audioCache';
import { hostedMediaPath, loadHostedMedia } from '@/lib/hostedMedia';
import { mapModuleReadToCached } from '@/lib/mappers';
import { dictionary, type Language } from '@/lib/dictionary';
import { ModuleViewerModal } from '@/components/student/ModuleViewerModal';

let language: Language = 'en';
vi.mock('@/context/I18nContext', () => ({ useI18n: () => ({ t: dictionary[language], language }) }));
vi.mock('@/context/SyncContext', () => ({ useSync: () => ({ isOnline: true }) }));
vi.mock('@/lib/sanitize', () => ({ sanitizeHtml: (html: string) => html }));

const adapter = api.defaults.adapter;
const moduleId = crypto.randomUUID();
const path = '/uploads/modules/' + moduleId + '/audio.mp3';

afterEach(() => {
  activateAccount(null);
  api.defaults.adapter = adapter;
  setAuthToken(null);
  vi.restoreAllMocks();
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
    expect(config.timeout).toBe(0);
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
  const uploaded = path.replace('audio.mp3', 'original.mp3');
  const audio = {...dto, media_variants: {original: uploaded, audio: path}, content_type: 'audio' as const};
  expect(mapModuleReadToCached(audio).audioUrl).toBe(uploaded);
  expect(mapModuleReadToCached({...audio, media_url: 'external'}).audioUrl).toBe('external');
});

it.each(['en', 'ar'] as const)('loads on demand, cancels and retries after network or decode failure (%s)', async locale => {
  language = locale;
  const t = dictionary[language].coursesPage;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  activateAccount(crypto.randomUUID());
  const revoked = vi.spyOn(URL, 'revokeObjectURL');
  const original = path.replace('audio.mp3', 'original.mp4');
  const module = mapModuleReadToCached({
    id: moduleId, course_id: 'course', title: 'Recording', content: '', order_index: 1,
    created_at: '', updated_at: '', content_type: 'video', media_variants: { original },
  });
  let calls = 0;
  let aborted = false;
  api.defaults.adapter = async config => {
    calls++;
    if (calls === 1) await new Promise<void>(resolve => {
      config.signal!.addEventListener!('abort', () => { aborted = true; resolve(); });
    });
    if (calls === 2) throw new Error('Disconnected');
    return {data: new Blob(['media']), status: 200, statusText: 'OK', headers: {}, config};
  };
  let root!: ReactTestRenderer;
  const click = (text: string) => act(async () => {
    const button = root.root.findAllByType('button').find(node => node.children.includes(text));
    expect(button).toBeDefined();
    button!.props.onClick();
  });
  await act(async () => {
    root = create(React.createElement(ModuleViewerModal, { module, isOpen: true, onClose: vi.fn() }));
  });
  try {
    expect(calls).toBe(0);
    await click(t.loadMedia);
    expect(calls).toBe(1);
    await click(t.cancelMedia);
    expect(aborted).toBe(true);
    await click(t.loadMedia);
    expect(JSON.stringify(root.toJSON())).toContain(t.mediaUnavailable);
    await click(t.retryMedia);
    const video = root.root.findByType('video');
    const url = video.props.src;
    expect(url).toMatch(/^blob:/);
    await act(async () => { video.props.onError(); });
    expect(revoked).toHaveBeenCalledWith(url);
    expect(JSON.stringify(root.toJSON())).toContain(t.mediaPlaybackFailed);
    await click(t.retryMedia);
    expect(root.root.findByType('video').props.src).not.toBe(url);
  } finally {
    await act(async () => root.unmount());
  }
  expect(revoked).toHaveBeenCalledTimes(2);
});

it('reports audio decoder errors and releases playback resources before a retry', async () => {
  language = 'en';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  activateAccount(crypto.randomUUID());
  const original = path.replace('audio.mp3', 'original.mp3');
  const module = mapModuleReadToCached({
    id: moduleId, course_id: 'course', title: 'Audio', content: '', order_index: 1,
    created_at: '', updated_at: '', content_type: 'audio', media_variants: { original, audio: path },
  });
  const files: string[] = [];
  api.defaults.adapter = async config => {
    files.push(config.url!);
    return {data: new Blob(['audio']), status: 200, statusText: 'OK', headers: {}, config};
  };
  const audio = {src: '', pause: vi.fn(), getAttribute: () => audio.src};
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(React.createElement(ModuleViewerModal, { module, isOpen: true, onClose: vi.fn() }), {
      createNodeMock: node => node.type === 'audio' ? audio : null,
    });
  });
  try {
    expect(files).toHaveLength(0);
    const t = dictionary.en.coursesPage;
    await act(async () => {
      root.root.findAllByType('button').find(node => node.children.includes(t.loadMedia))!.props.onClick();
    });
    expect(files).toEqual([original]);
    expect(audio.src).toMatch(/^blob:/);
    await act(async () => { root.root.findByType('audio').props.onError({currentTarget: audio}); });
    expect(audio.src).toBe('');
    expect(JSON.stringify(root.toJSON())).toContain(t.mediaPlaybackFailed);
    expect(JSON.stringify(root.toJSON())).toContain(t.retryMedia);
  } finally {
    await act(async () => root.unmount());
  }
});
