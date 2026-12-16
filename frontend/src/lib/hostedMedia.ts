import { api } from './api';
import { db } from './db';

// Only canonical application paths may be passed to the authenticated client.
// Educator-supplied external URLs stay in the browser's native media player.
export function hostedMediaPath(value?: string): string | null {
  if (!value) return null;
  try {
    const base = new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000');
    const url = new URL(value, base);
    if (url.origin !== base.origin || url.username || url.password) return null;
    return /^\/uploads\/modules\/[0-9a-f-]{36}\/(?:audio\.mp3|original\.[a-z0-9]+)$/i.test(url.pathname)
      ? url.pathname : null;
  } catch {
    return null;
  }
}

export async function loadHostedMedia(value: string, signal: AbortSignal): Promise<Blob> {
  const path = hostedMediaPath(value);
  const account = db;
  if (!path || !account.ownerId) throw new Error('Unavailable media');
  const response = await api.get<Blob>(path, {
    signal: AbortSignal.any([account.abort.signal, signal]),
    headers: { 'X-Asala-Actor': account.ownerId },
    responseType: 'blob',
    // Slow links can take minutes to complete a recording. The learner can
    // cancel at any time, and closing the viewer or account aborts the request.
    timeout: 0,
  });
  if (signal.aborted || account !== db || account.abort.signal.aborted) throw new Error('Inactive preview');
  return response.data;
}
