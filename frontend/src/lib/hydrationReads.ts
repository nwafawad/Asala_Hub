import { api } from './api';
import type { AsalaHubDatabase, CachedSubmission } from './db';
import { assertActive } from './offline';
import type { SubmissionReadDTO } from '@/types/api';

type SubmissionMetadata = Pick<SubmissionReadDTO,
  'id' | 'version' | 'updated_at' | 'sync_status' | 'student_name' | 'assignment_title'>;
type CanReplace = (existing: CachedSubmission, incoming: Pick<CachedSubmission, 'version' | 'syncStatus'>) => boolean;

const path = '/assignments/my-submissions';
const applied = new WeakMap<AsalaHubDatabase, Map<string, string>>();

async function read<T>(store: AsalaHubDatabase, url: string, params: { skip: number } | URLSearchParams) {
  assertActive(store);
  const response = await api.get<T[]>(url, {
    params, signal: store.abort.signal, headers: { 'X-Asala-Actor': store.ownerId },
  });
  assertActive(store);
  if (!Array.isArray(response.data)) throw new Error('Invalid page');
  return response.data;
}

export async function pages<T>(store: AsalaHubDatabase, url: string, size: number) {
  const items: T[] = [];
  for (;;) {
    const page = await read<T>(store, url, { skip: items.length });
    items.push(...page);
    if (page.length < size) return items;
  }
}

// A grade or feedback edit may keep the submission version. Joined display
// labels can also change independently of the submission's updated_at.
function marker(dto: SubmissionMetadata) {
  return JSON.stringify([dto.version, dto.updated_at, dto.sync_status, dto.student_name, dto.assignment_title]);
}

// Remember the response actually written, only after IndexedDB commits.
// Reopening an account creates a different store and starts with no markers.
export function rememberSubmissions(store: AsalaHubDatabase, rows: SubmissionReadDTO[]) {
  const known = applied.get(store) ?? new Map<string, string>();
  for (const row of rows) known.set(row.id, marker(row));
  applied.set(store, known);
}

// A local receipt confirms delivery, but carries no timestamp for the merged answer.
export function forgetSubmission(store: AsalaHubDatabase, id: string) {
  applied.get(store)?.delete(id);
}

async function changedSubmissions(store: AsalaHubDatabase, dirty: Set<string>, canReplace: CanReplace) {
  const metadata = await pages<SubmissionMetadata>(store, path + '/metadata', 200);
  const known = applied.get(store);
  // Read index keys only for unchanged synced submissions, avoiding encrypted file blobs.
  const synced = new Set(await store.cachedSubmissions.where('syncStatus').equals('synced').primaryKeys());
  const changed = new Set<string>();
  for (const dto of metadata) {
    if (dirty.has(dto.id)) continue;
    const unchanged = known?.get(dto.id) === marker(dto);
    if (unchanged && synced.has(dto.id)) continue;
    const existing = await store.cachedSubmissions.get(dto.id);
    if (existing) {
      if (unchanged && !existing.pendingId) continue;
      const syncStatus = dto.sync_status === 'conflict' ? 'failed' : dto.sync_status;
      if (!canReplace(existing, { version: dto.version, syncStatus })) continue;
    }
    changed.add(dto.id);
  }

  const ids = [...changed];
  const rows: SubmissionReadDTO[] = [];
  for (let i = 0; i < ids.length; i += 10) {
    const group = ids.slice(i, i + 10);
    const params = new URLSearchParams();
    for (const id of group) params.append('ids', id);
    const batch = await read<SubmissionReadDTO>(store, path + '/batch', params);
    for (const row of batch) {
      if (!row.is_deleted && group.includes(row.id)) rows.push(row);
    }
  }
  return rows;
}

export async function submissionPages(store: AsalaHubDatabase, gradesOnly: boolean,
  dirty: Set<string>, canReplace: CanReplace) {
  if (gradesOnly) {
    try {
      return await changedSubmissions(store, dirty, canReplace);
    } catch (error) {
      // Servers predating the two polling routes still support the full list.
      const status = (error as { response?: { status?: number } })?.response?.status;
      if (status !== 404 && status !== 405) throw error;
    }
  }
  return pages<SubmissionReadDTO>(store, path, 50);
}
