# 06. Sync Engine and Conflict Resolution

Sync is the core of Asala Hub. This document describes **exactly what the code does today**, then lists where that differs from the SRS and where it is known to break. Read the whole thing before changing `frontend/src/context/SyncContext.tsx`, `backend/app/services/sync_service.py` or `backend/app/schemas/sync.py`.

## Concepts

| Term | Meaning |
| :--- | :--- |
| **Transaction log (client)** | Dexie table `transactionLogs`. One row per user mutation, written in the same handler that updates the local `cached*` table |
| **Transaction** | One log row as sent on the wire: `transaction_id`, `entity_type`, `entity_id`, `action`, `payload`, `client_timestamp`, `schema_version` |
| **Batch** | Up to 50 pending transactions posted in one `POST /sync` |
| **Server sequence** | Monotonic `BIGINT` from Postgres sequence `tx_log_server_seq`, assigned per accepted transaction |
| **Transaction log (server)** | Table `transactionlog`; the durable, append-only record of every accepted transaction, keyed by the client's `transaction_id` |
| **BR-4** | Business rule: only educators write grades; a graded submission can no longer be edited by the student; educator grade writes always win |
| **BR-6** | Business rule: a stale student edit is merged line-by-line with the server copy if the edits do not overlap, otherwise it is a conflict |

## End-to-end sequence

```mermaid
sequenceDiagram
    autonumber
    actor S as Student
    participant UI as AssignmentWorkspace
    participant DX as IndexedDB (Dexie)
    participant SC as SyncContext
    participant API as FastAPI POST /sync
    participant SS as sync_service
    participant PG as PostgreSQL

    Note over S,DX: Offline phase
    S->>UI: Write answer, press Submit
    UI->>DX: transactionLogs.add({action: CREATE_SUBMISSION, status: pending})
    UI->>DX: cachedSubmissions.put({content: enc(lz(text)), syncStatus: pending})
    UI-->>S: "Saved offline" + receipt

    Note over SC,PG: Reconnect phase
    SC->>SC: window 'online' event (or manual Sync / SW message / backoff timer)
    SC->>API: GET /health (3 s timeout preflight)
    SC->>DX: pending logs with id > last synced id (max 50)
    SC->>SC: JSON → gzip (CompressionStream)
    SC->>API: POST /sync, Content-Encoding: gzip, Bearer JWT
    API->>API: middleware gunzips body
    API->>SS: process_sync_batch(user, batch)
    SS->>PG: allocate N sequence numbers (setval/nextval)
    SS->>PG: prefetch existing transactionlog + submissions
    loop each transaction, sorted by (entity_type, entity_id)
        SS->>SS: schema gate, idempotency check
        SS->>PG: SAVEPOINT, apply BR-4 / BR-6 / upsert, insert transactionlog
    end
    SS->>PG: COMMIT (if any accepted)
    API-->>SC: {results[], synced_count, error_count}
    SC->>DX: accepted → status synced + serverSeqNum, rejected → failed + errorMessage
    SC->>DX: purge synced logs older than 7 days
    SC-->>S: SyncIndicator turns green / system message
```

## Client side (`frontend/src/context/SyncContext.tsx`)

### Triggers

| Trigger | Code |
| :--- | :--- |
| Browser `online` event | `handleOnline` → `syncNowRef.current()` |
| Manual "Sync now" | `SyncIndicator`, `SyncQueueView` call `syncNow()` |
| Service worker message `ASALA_TRIGGER_BACKGROUND_SYNC` | listener in the same effect (never fires today; nothing registers the Background Sync tag) |
| Backoff timer | effect that waits for the earliest `nextRetryAt` while `syncState === 'error'` |
| More than 50 pending | re-calls itself 100 ms after a successful batch |

### Algorithm of `syncNow()`

1. Re-entrancy guard (`isSyncingRef`) and `navigator.onLine` check.
2. Refuse if the stored token starts with `offline-token-` (offline login session) and show `UNAUTHORIZED_OFFLINE_SESSION`.
3. Preflight `GET {NEXT_PUBLIC_API_URL}/health` with a 3 s timeout; on failure state is `offline`.
4. `lastAckedId` = Dexie `id` of the newest `synced` log. Select `pending` logs with `id > lastAckedId`, take the first 50.
5. Build the payload: `entity_type` lower-cased, `client_last_acked_id`, `schema_version = CURRENT_SCHEMA_VERSION` (1, from `types/api.ts`).
6. Gzip with `CompressionStream('gzip')` if available, else send plain JSON.
7. On HTTP success, `handleBatchSuccess`: for each log, `rejected` → `status: failed` with `errorMessage` (and a system message for BR-4 or version errors, plus `asala:version-conflict` event); anything else → `status: synced` with `serverSeqNum`.
8. On network or HTTP error, `handleBackoffRetry`: increments `retryCount`, sets `nextRetryAt = now + min(2s × 2^(n-1) + jitter(0-500 ms), 60 s)`; after 5 failures the log becomes `failed`.
9. Purge `synced` logs older than 7 days; refresh counts.

### Client sync state machine

```mermaid
stateDiagram-v2
    [*] --> synced
    synced --> pending: new log written
    pending --> syncing: syncNow() and online and /health ok
    syncing --> synced: batch accepted, queue empty
    syncing --> pending: more than 50 queued (next chunk in 100 ms)
    syncing --> error: POST failed (backoff scheduled)
    error --> syncing: nextRetryAt reached and online
    synced --> offline: 'offline' event
    pending --> offline: 'offline' event, nothing queued
    offline --> syncing: 'online' event
    note right of error
        retryCount > 5 → log marked failed
        failed logs are never retried automatically
    end note
```

### Other client behaviour

- **Grade pull heartbeat**: every 30 s online, `GET /assignments/my-submissions` and copy `grade` into `cachedSubmissions.score`. **That endpoint does not exist** (only `/assignments/my-submissions-stream` does), so this silently does nothing (gap G-2).
- **Rehydration**: `lib/rehydrate.ts` pulls courses and modules from REST and merges them into Dexie, throttled, five courses at a time. There is no delta pull of other users' transactions (gap G-4).

## Wire contract (`backend/app/schemas/sync.py`)

```jsonc
// POST /sync  (optionally Content-Encoding: gzip)
{
  "client_last_acked_id": 42,              // informational, unused by the server
  "transactions": [
    {
      "transaction_id": "7a3c...-uuid",    // idempotency key
      "entity_type": "submission",         // submission | course | module | assignment | <anything else>
      "entity_id": "c0ffee...-uuid",       // non-UUID strings → uuid5(NAMESPACE_DNS, value)
      "action": "CREATE_SUBMISSION",       // free text; GRADE_ASSIGNMENT and DELETE are special
      "payload": { "assignment_id": "...", "content": "...", "version": 1 },
      "client_timestamp": "2026-12-14T09:00:00Z",
      "schema_version": 1                  // must be within [MIN_SUPPORTED, CURRENT] = [1, 1]
    }
  ]
}
```

```jsonc
// 200 OK
{
  "results": [
    { "transaction_id": "...", "status": "accepted", "server_sequence": 1043, "synced_at": "...", "error": null },
    { "transaction_id": "...", "status": "rejected", "server_sequence": 1044, "synced_at": null,
      "error": "Cannot modify content of an already-graded submission (BR-4 violation)" }
  ],
  "synced_count": 1,
  "error_count": 1
}
```

`status` is one of `accepted`, `rejected`, `unsupported_schema_version` (`skipped` is declared but not produced). The HTTP status is 200 even when every transaction is rejected; clients must inspect `results`.

## Server side (`backend/app/services/sync_service.py`)

### Server decision flow

```mermaid
flowchart TD
    A[Transaction] --> B{schema_version in 1..1?}
    B -- no --> R0[unsupported_schema_version]
    B -- yes --> C{transaction_id in LRU cache<br/>or transactionlog?}
    C -- yes --> OK0[accepted, original sequence<br/>idempotent replay]
    C -- no --> D[normalize_payload<br/>score→grade, body→content, ver→version]
    D --> E{entity_type}

    E -- submission --> F{grade write?<br/>action GRADE_ASSIGNMENT<br/>or payload has grade}
    F -- yes --> F1{user is educator?}
    F1 -- no --> RJ1[rejected BR-4]
    F1 -- yes --> F2[set grade, synced<br/>educator always wins]
    F -- no --> G{action DELETE?}
    G -- yes --> G1[soft delete if exists]
    G -- no --> H{submission exists?}
    H -- no --> H1[insert Submission<br/>student_id = caller]
    H -- yes --> I{already graded?}
    I -- yes --> RJ2[mark conflict<br/>rejected BR-4]
    I -- no --> J{client version < server version?}
    J -- no --> J1["overwrite content<br/>version = max(v+1, client v)"]
    J -- yes --> K{merge_submission_content ok?}
    K -- yes --> K1[merged text, version+1]
    K -- no --> RJ3[mark conflict<br/>rejected BR-6]

    E -- course/module/assignment --> L{educator or admin?}
    L -- no --> RJ4[rejected unauthorized]
    L -- yes --> L1[upsert Course or Module<br/>assignment → Module row]

    E -- other --> M[no domain change]

    F2 & G1 & H1 & J1 & K1 & L1 & M --> Z[insert transactionlog<br/>server_sequence, synced_at=now<br/>accepted]
```

### Mechanics worth knowing

- **Ordering:** transactions are processed sorted by `(entity_type, entity_id)` to keep lock order deterministic, **not** in client order. Two edits to the same entity in one batch are applied in input order only by luck of a stable sort.
- **Sequence allocation:** on Postgres, `SELECT setval('tx_log_server_seq', nextval(...) + N-1)` reserves a block in one round trip; on SQLite (tests) it uses `max(server_sequence)`. Rejected transactions still consume a sequence number.
- **Isolation:** each transaction runs in `session.begin_nested()` (a SAVEPOINT) so one failure does not roll back the others. A single `commit()` at the end persists everything accepted.
- **Idempotency:** an in-process `IdempotencyLRUCache` (10,000 entries) plus a DB lookup of `transactionlog.id`. With `--workers 4` each worker has its own LRU; the DB lookup is the real guarantee.
- **Errors:** `ValidationError` → `rejected` with `Invalid payload format: ...`; any other exception → `rejected` with `str(e)`.
- **Telemetry:** `post_sync_telemetry` runs as a FastAPI background task and only logs.

### BR-6 merge (`merge_submission_content`)

Applied only when the client's `payload.version` is lower than the server `Submission.version`:

1. Identical, or one side empty → take the non-empty side.
2. One text is a prefix of the other → take the longer (append-only edits merge cleanly).
3. Both single-line and different → conflict.
4. Any pair of differing lines sharing the same `key:` prefix (e.g. `Answer: A` vs `Answer: B`) → conflict.
5. Otherwise union of non-empty, stripped lines, server lines first, de-duplicated, joined with `\n`.

Consequences: whitespace and blank lines are normalised away on merge; deleting a line on one side is not respected (the line comes back from the other side).

### Conflict policy

The SRS (FR 3.3) says "analyze incoming timestamps ... Last-Write-Wins". The code does **not** compare `client_timestamp`; it stores it for audit only. The effective policy is:

| Situation | Winner |
| :--- | :--- |
| Educator grade vs anything | Educator grade |
| Student edit after grading | Server (edit rejected, submission flagged `conflict`) |
| Student edit with current or newer version | Last **arrival** at the server |
| Student edit with stale version, non-overlapping | Merge |
| Student edit with stale version, overlapping | Server (flagged `conflict`, admin resolves) |
| Course/module edits | Last arrival, no version check |

Admin resolution (`POST /admin/conflicts/{submission_id}/resolve`) supports `keep_server`, `accept_client` (with `content`) and `manual_merge` (with `content`), optional `grade`, and bumps `version`. Note that the client's rejected content is not stored server-side, so for `accept_client` the admin must supply it.

## Entity coverage

What the frontend actually enqueues, and what the server does with it:

| Frontend source | `action` | `entity_type` sent | Server effect today |
| :--- | :--- | :--- | :--- |
| `student/AssignmentWorkspace.tsx` | `CREATE_SUBMISSION` | `submission` | Upsert `Submission` (see bugs G-6, G-7) |
| `educator/GradeBook.tsx` | `GRADE_ASSIGNMENT` | `submission` | Sets `grade` (educators only) |
| `educator/CourseBuilder.tsx` | `UPDATE_COURSE` | `course` | Upsert `Course` (owner = caller on create; no ownership check on update, gap S-6) |
| `educator/CourseBuilder.tsx` | `CREATE_MODULE` / `UPDATE_MODULE` | `module` | Upsert `Module` |
| `educator/CourseBuilder.tsx` | `CREATE_ASSIGNMENT` / `UPDATE_ASSIGNMENT` | `assignment` | Upsert a **`Module`** row with `content_type='assignment'`, not an `Assignment` row |
| `student/ModuleViewerModal.tsx` | `COMPLETE_MODULE` | `module` (from `'Module'`) | **Rejected for students** ("Only educators can create or edit modules"). Progress never reaches the server (gap G-8) |
| `student/ModuleViewerModal.tsx` | `SUBMIT_ASSIGNMENT` | `quiz_attempt` | Logged in `transactionlog` only; no domain table |
| `educator/CohortRoster.tsx` | `UPDATE_ROSTER` | `cohort_enrollment` | Logged only; cohorts are client-side |

## Known defects in the sync path

These are verified by reading the code; reproduce against a real Postgres before fixing. IDs match [12-roadmap-and-known-gaps.md](12-roadmap-and-known-gaps.md).

- **G-6 Submission identity is per assignment, not per student.** The workspace uses `entityId = "sub-" + assignmentId`, which the server maps to a deterministic `uuid5`. Every student submitting to the same assignment produces the same submission id, and the server does not check `existing_submission.student_id == caller`, so a second student's submission is treated as an edit of the first student's row. Fix: generate a per-student UUID (or derive from `assignmentId + userId`) and enforce ownership on the server.
- **G-7 Submissions reference modules, not assignments.** Student-visible assignments are `Module` rows; `payload.assignment_id` is a module id. `Submission.assignment_id` is a foreign key to `assignment.id`, so on PostgreSQL the insert should fail with an FK error (SQLite tests do not enforce FKs). Decide on one assignment model (see G-5).
- **G-8 `COMPLETE_MODULE` from students is rejected** by the RBAC branch for `module`. Use a distinct `entity_type` (e.g. `module_progress`) and a server table, or accept and ignore.
- **G-9 Local submission status never flips to synced from sync.** `handleBatchSuccess` checks `item.entityType === 'Submission'` (capital S) but logs use `'submission'`.
- **G-10 `failed` logs are terminal.** After 5 retries or any rejection there is no automatic retry or UI to re-queue, apart from what `SyncQueueView` exposes.
- **G-11 Client-order is not preserved** within a batch (server sorts by entity).

## Campus mode cloud push

```mermaid
sequenceDiagram
    participant L as Campus backend (CAMPUS_MODE=true)
    participant LDB as Campus Postgres
    participant C as Cloud backend /sync
    loop every CAMPUS_SYNC_INTERVAL_SECONDS (30 s)
        L->>LDB: SELECT transactionlog WHERE synced_at IS NULL ORDER BY created_at LIMIT 50
        alt rows found
            L->>C: POST CLOUD_SYNC_ENDPOINT, Bearer service token
            alt 200
                C-->>L: results
                L->>LDB: UPDATE synced_at = now WHERE id IN accepted
            else error
                L->>L: retry with 0.5 s, 1 s backoff (max 3 attempts)
            end
        end
    end
```

**Gap G-3: this loop has nothing to push.** `sync_service` writes every accepted campus transaction with `synced_at = now`, so `synced_at IS NULL` never matches rows created by normal use. In addition: the forwarded transactions are applied on the cloud as the service account (so a forwarded submission would get the service user as `student_id`); the default service token is a self-signed JWT for user `00000000-0000-0000-0000-000000000001`, which only works if both sides share `JWT_SECRET_KEY` and that user exists in the cloud DB; and `CLOUD_SYNC_ENDPOINT`/`CAMPUS_SERVICE_ACCOUNT_TOKEN` are not passed through by either Compose file. There is no cloud→campus pull. Treat campus mode as a design sketch, not a working feature.

## Extending the protocol

1. Add the action to `TransactionLogItem['action']` in `frontend/src/lib/db.ts`.
2. Write the Dexie change and `transactionLogs.add(...)` in the same handler (ideally in one `db.transaction('rw', ...)`).
3. Add a branch in `process_sync_batch` for the `entity_type`, with an explicit RBAC check and ownership check.
4. Validate the payload with a dedicated Pydantic model in `schemas/sync.py` (never trust free-form dict keys).
5. If the payload shape changes incompatibly, bump `CURRENT_SCHEMA_VERSION` on **both** sides and teach `normalize_payload` to upgrade older versions.
6. Add tests in `backend/tests/test_sync.py` covering accept, reject, idempotent replay and the gzipped path.
