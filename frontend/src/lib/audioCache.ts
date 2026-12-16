/**
 * Offline Audio Lecture Caching Engine using CacheStorage API.
 * Enables students to pre-fetch audio lectures for offline playback.
 */

import { hostedMediaPath } from './hostedMedia';

const AUDIO_CACHE_NAME = 'asala-audio-v1';

export async function isAudioCached(audioUrl: string): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window) || !audioUrl || hostedMediaPath(audioUrl)) return false;
  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    const match = await cache.match(audioUrl);
    return !!match;
  } catch (err) {
    console.warn('Error checking audio cache:', err);
    return false;
  }
}

export async function cacheAudioLecture(audioUrl: string): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window) || !audioUrl || hostedMediaPath(audioUrl)) return false;
  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    const response = await fetch(audioUrl);
    if (response.ok && !response.redirected && !/no-store|private/i.test(response.headers.get('Cache-Control') || '')) {
      await cache.put(audioUrl, response);
      return true;
    }
    return false;
  } catch (err) {
    console.warn('Error pre-fetching audio lecture:', err);
    return false;
  }
}

export async function getCachedAudioObjectUrl(audioUrl: string): Promise<string | null> {
  if (typeof window === 'undefined' || !('caches' in window) || !audioUrl || hostedMediaPath(audioUrl)) return null;
  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    const response = await cache.match(audioUrl);
    if (response) {
      const blob = await response.blob();
      return URL.createObjectURL(blob);
    }
    return null;
  } catch (err) {
    console.warn('Error reading cached audio blob:', err);
    return null;
  }
}

/**
 * Revokes a blob object URL created by getCachedAudioObjectUrl.
 * Call this in the audio component's cleanup / useEffect return to prevent memory leaks (Perf #2).
 */
export function revokeAudioObjectUrl(url: string | null): void {
  if (url && url.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(url);
    } catch (err) {
      console.warn('Error revoking audio object URL:', err);
    }
  }
}

export async function evictAudioCache(audioUrl: string): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window) || !audioUrl || hostedMediaPath(audioUrl)) return false;
  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    return await cache.delete(audioUrl);
  } catch (err) {
    console.warn('Error evicting audio cache:', err);
    return false;
  }
}
