import axios from 'axios';
import { ApiValidationErrorItem } from '@/types/api';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

export const api = axios.create({
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 10000,
});

/**
 * Safely extracts a user-presentable error string from API errors,
 * formatting FastAPI 422 validation arrays without crashing React rendering.
 */
export function extractErrorMessage(error: any, fallback = 'An unexpected error occurred'): string {
  if (!error) return fallback;

  // Handle Axios response payload
  const detail = error.response?.data?.detail;

  if (typeof detail === 'string') return detail;

  // Handle FastAPI 422 Unprocessable Entity validation array
  if (Array.isArray(detail) && detail.length > 0) {
    return detail
      .map((item: ApiValidationErrorItem) => {
        const field = item.loc && item.loc.length > 0 ? item.loc[item.loc.length - 1] : 'Field';
        return `${field}: ${item.msg}`;
      })
      .join(', ');
  }

  if (typeof detail === 'object' && detail?.message) {
    return String(detail.message);
  }

  return error.message || fallback;
}

let inMemoryToken: string | null = null;
let refreshToken: string | null = null;
let sessionGeneration = 0;
let rotation: Promise<string> | undefined;

export function setAuthToken(token: string | null, refresh?: string | null): void {
  if (!token || refresh !== undefined) {
    sessionGeneration++;
    rotation = undefined;
    refreshToken = refresh ?? null;
  }
  inMemoryToken = token;
  if (token) api.defaults.headers.common.Authorization = 'Bearer ' + token;
  else delete api.defaults.headers.common.Authorization;
}

export function revokeRefresh(token: string | null | undefined) {
  if (!token || !navigator.onLine) return;
  // Keep logout local-first even on a slow or unavailable campus network.
  void api.post('/auth/logout', { refresh_token: token }).catch(() => undefined);
}

export function endAuthSession(): void {
  const previous = refreshToken;
  setAuthToken(null);
  revokeRefresh(previous);
}

// A request may only be replayed by the session that sent it.
api.interceptors.response.use(
  response => response,
  async error => {
    const original = error.config;
    const token = inMemoryToken;
    if (error.response?.status === 401 && original && !original._retry &&
        (!original.url?.startsWith('/auth/') || original.url === '/auth/me/course-access') &&
        token && !token.startsWith('offline-token-') &&
        original.headers.Authorization === 'Bearer ' + token && navigator.onLine) {
      if (!refreshToken) {
        window.dispatchEvent(new CustomEvent('asala:session-expired', { detail: { token } }));
        return Promise.reject(error);
      }
      original._retry = true;
      const generation = sessionGeneration;
      if (!rotation) {
        rotation = api.post('/auth/refresh', { refresh_token: refreshToken })
          .then(({ data }) => {
            if (generation !== sessionGeneration || !data.access_token) {
              // A refresh can finish after the local logout or account switch.
              revokeRefresh(data.refresh_token);
              throw new Error('Session changed');
            }
            refreshToken = data.refresh_token;
            setAuthToken(data.access_token);
            window.dispatchEvent(new CustomEvent('asala:tokens-rotated', {
              detail: { accessToken: data.access_token, refreshToken: data.refresh_token ?? null },
            }));
            return data.access_token;
          }).catch(err => {
            if (generation === sessionGeneration && err.response?.status === 401) {
              window.dispatchEvent(new CustomEvent('asala:session-expired', { detail: { token } }));
            }
            throw err;
          }).finally(() => {
            if (generation === sessionGeneration) rotation = undefined;
          });
      }
      const newToken = await rotation;
      if (generation !== sessionGeneration) return Promise.reject(error);
      original.headers.Authorization = 'Bearer ' + newToken;
      return api(original);
    }

    // RBAC 403 Forbidden notification
    if (error.response && error.response.status === 403) {
      if (typeof window !== 'undefined') {
        const detailMsg = extractErrorMessage(error, 'You do not have permission to perform this action.');
        window.dispatchEvent(
          new CustomEvent('asala:permission-denied', { detail: { message: detailMsg } })
        );
      }
    }

    return Promise.reject(error);
  }
);
