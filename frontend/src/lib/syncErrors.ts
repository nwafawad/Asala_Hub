import { CURRENT_SCHEMA_VERSION } from '@/types/api';
import type { dictionary } from './dictionary';
import type { TransactionLogItem } from './db';

/**
 * Why a sync attempt failed before the server judged individual changes.
 * Stored in TransactionLogItem.errorMessage next to the server's own
 * per-change codes (version_conflict, graded, invalid, ...).
 */
export type SyncFailure =
  | 'offline' | 'unreachable' | 'waking' | 'timeout' | 'session' | 'account' | 'suspended'
  | 'forbidden' | 'too_large' | 'rate_limited' | 'server' | 'bad_request' | 'server_outdated'
  | 'unconfirmed';

type Messages = (typeof dictionary)['en']['syncErrors'];
type Translations = { syncErrors: Messages };

/** Maps an HTTP status from the health check or the sync request to a failure kind. */
export function statusFailure(status: number, detail?: unknown): SyncFailure {
  if (status === 401) return 'session';
  if (status === 403) {
    const text = typeof detail === 'string' ? detail.toLowerCase() : '';
    return text.includes('account changed') ? 'account' : text.includes('suspended') ? 'suspended' : 'forbidden';
  }
  if (status === 413) return 'too_large';
  if (status === 429) return 'rate_limited';
  // Render's free plan answers 502/503 while a sleeping instance starts.
  if (status === 502 || status === 503 || status === 504) return 'waking';
  if (status >= 500) return 'server';
  if (status >= 400) return 'bad_request';
  return 'unconfirmed';
}

/** Classifies a thrown fetch or axios error. `starting` marks the health check, where a timeout means a cold start. */
export function classifyFailure(error: unknown, starting = false): SyncFailure {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline';
  const e = error as { name?: string; code?: string; response?: { status?: number; data?: { detail?: unknown } } } | null;
  if (e?.name === 'TimeoutError' || e?.code === 'ECONNABORTED' || e?.code === 'ETIMEDOUT') {
    return starting ? 'waking' : 'timeout';
  }
  const status = e?.response?.status;
  return status ? statusFailure(status, e?.response?.data?.detail) : 'unreachable';
}

/**
 * A change sent at this client's newest schema and refused as unsupported means the
 * server is older than the app (for example, a backend deploy that did not go live).
 */
export function serverIsBehind(log: Pick<TransactionLogItem, 'schemaVersion'>) {
  return (log.schemaVersion ?? 2) >= CURRENT_SCHEMA_VERSION;
}

/** User-facing explanation for a queued change's last sync error. */
export function syncErrorText(t: Translations, log: Pick<TransactionLogItem, 'errorMessage' | 'schemaVersion'>): string {
  const code = log.errorMessage;
  const messages = t.syncErrors;
  if (!code) return messages.unknown;
  if (code === 'upgrade' && serverIsBehind(log)) return messages.retryAfterUpdate;
  if (code === 'unsupported_action' || code === 'unsupported_entity') return messages.unsupported;
  return (messages as Record<string, string>)[code] ?? messages.unknown;
}

/** Text for a failure kind that applies to a whole sync attempt. */
export function failureText(t: Translations, failure: SyncFailure): string {
  return t.syncErrors[failure];
}
