# 06. Sync engine and conflict resolution

The browser saves work locally first. **Queued** means the device committed the change. **Submitted** means the receiving server committed it and returned a matching receipt. In campus mode that first receipt comes from the campus database. A separate process forwards the log to the cloud.

## Refreshing the educator register

`frontend/src/lib/roster.ts` downloads the owning educator’s course list and register separately from submissions. It replaces the encrypted register only after all pages agree on revision, learner identities, counts and cohort labels. An interrupted refresh retains the last complete copy. A denial invalidates it. Each grade remains bound to the student ID in the encrypted submission snapshot. Older records without an ID need a fresh download before they can contribute to a class report. See [how reports are calculated](cohorts.md#report-definitions).

## Refreshing course access

An online student or educator session requests `GET /auth/me/course-access` on sign-in, reconnect, manual refresh and every 30 seconds. `frontend/src/lib/courseAccess.ts` checks account ownership, completeness, unique IDs and the server digest on download and on local reads. Only an absent snapshot lets an upgraded student device use its own cache before the first check. A stored row that fails decryption or validation blocks course access. In `off` and `prepare`, an empty `courses` list means the catalog is open. In `enforce`, an empty list confirms there are no current grants.

An existing `course-access` row records that the device has already checked access. If the app cannot decrypt or validate that snapshot, cached courses stay closed. Recovery and background scans leave the row in place. A matching previous password can rotate it. A complete, verified server response can replace it if the original ciphertext and account verifier still match at commit. Replacing an unreadable snapshot triggers a full download even if the server revision stayed the same.

A changed grant list triggers a full download. An incomplete course download is retried. Otherwise the periodic refresh uses grade metadata. A failed access check preserves the last verified snapshot. `frontend/src/context/SyncContext.tsx` still attempts to refresh personal submissions and grades.

The client serializes refreshes per account. A write also compares the last encrypted value inside the transaction. Cross-tab storage events trigger a new read. Downloads and new learner actions check the grant revision again before they commit. If the first snapshot arrives during an edit, `frontend/src/lib/studentCatalog.ts` lets the write proceed when the course is still permitted and the lesson identity, type and assessment generation match.

In enforced mode a confirmed withdrawal closes the lesson and removes the affected course and lesson bodies. The same transaction saves any existing notes and completion state in encrypted form for restoration. Submitted work, local drafts, attachments and queue entries stay in their account stores.

After the server returns `enrollment_required`, automatic delivery stops for that entry. **Sync now** only advances pending entries. **My work** shows the preserved answer. After renewed access, [review the item in Sync Queue](sign-in-and-sync.md#if-course-access-ended-before-delivery) and explicitly retry it. `frontend/src/lib/enrollmentRecovery.ts` checks the live lesson, assessment generation and applicable submission state before rescheduling the original transaction. A changed task or locked grade requires separate review. New access metadata uses a read endpoint, so the v1 through v4 queue formats remain unchanged.

## End-to-end sequence

```mermaid
sequenceDiagram
    participant U as Student
    participant A as AssignmentWorkspace
    participant D as Account IndexedDB
    participant S as SyncProvider
    participant B as POST /sync
    participant P as PostgreSQL
    U->>A: Edit
    A->>D: Save encrypted draft
    U->>A: Submit
    A->>D: Commit encrypted snapshot and log together
    D-->>A: Queued
    A->>S: Queue changed
    S->>S: Check active session, network and due time
    S->>B: Send up to 50 transactions
    B->>P: Check replay, lock rows, apply items and commit
    P-->>B: Commit succeeded
    B-->>S: Result per transaction ID
    alt Confirmed receipt
        S->>D: Confirm log and matching snapshot in one transaction
        D-->>A: Submitted
    else Missing receipt or temporary error
        S->>D: Keep item pending and set nextRetryAt
    else Rejected edit
        S->>D: Save failure and encrypted server copy if supplied
    end
```

## Local storage and account changes

`frontend/src/lib/db.ts` defines Dexie version 11. The upgrade treats ambiguous unconfirmed version 1 drafts in an owned v8 account as first drafts, preserving their encrypted work, confirmed rows and existing queue entries. `AsalaHubDB` holds identity and session records. Each authenticated account has its own `AsalaHubDB:<user UUID>` with independent coursework, queues, grades and retry history. The guest store cannot enqueue. Switching accounts aborts outstanding requests, closes the previous store and remounts the sync provider. Logout retains the author's data for the next login.

**Upgrade precaution.** Old shared v7 work has no reliable owner. The upgrade leaves these rows in the original database. They are excluded from all account queues, exports and automatic uploads. Before upgrading shared devices, reconcile existing work with its verified authors. Preserve the old storage until that review is complete.

`frontend/src/lib/offline.ts` seals the queue payload and submission snapshot with the in-memory password-derived key. IDs, status, dates and retry indexes remain queryable. A missing key or failed encryption stops the write. Signing in online establishes a password verifier for future offline login. An unexpired session can resume after a reload with the matching [tab key](09-security.md#offline-login). Without it the user must sign in again.

## Reconnecting with queued work

`frontend/src/context/SyncContext.tsx` checks for due entries on reconnect. The client must be open, unlocked and finished restoring the session. The current user must own the active database. A local-only session can save changes but cannot upload them.

```mermaid
flowchart TD
    Start["Pending work on an unlocked, connected device"] --> Auth{"Server credentials available?"}
    Auth -->|No| Prompt["Offer Sign in to sync"]
    Prompt -->|Account verified and work unlocked| Due
    Prompt -->|Cancel or fail| Hold["Leave work queued"]
    Auth -->|Yes| Due["Wait until the next retry is due"]
    Due --> Health{"GET /health succeeds?"}
    Health -->|No| Retry["Back off with the same transaction ID"]
    Retry --> Due
    Health -->|Yes| Send["POST /sync"]
    Send -->|401| Refresh{"Refresh outcome"}
    Refresh -->|New tokens| Replay["Replay request once"]
    Refresh -->|Network failure| Retry
    Refresh -->|Missing token or refresh 401| Newer{"Another tab saved a newer session?"}
    Newer -->|Yes| Adopt["Adopt it and retry when due"]
    Adopt --> Due
    Newer -->|No| Lock["Lock screen and retain work locally"]
    Lock -->|After local unlock| Auth
    Send -->|Timeout| Retry
    Send -->|Batch results| Check["Verify each receipt"]
    Replay -->|Batch results| Check
    Check -->|Confirmed| Done["Mark matching work synced"]
    Check -->|Missing or retryable| Retry
    Check -->|Permanent rejection| Review["Keep failed item for review"]
```

`frontend/src/lib/api.ts` shares a single rotation across concurrent 401 responses for the current session. A changed account invalidates the pending rotation. Tabs share the stored session, so another tab can rotate the refresh token first. Before locking, `AuthContext` adopts a newer session that tab saved for the same account. When it locks, it records the local-only session only if the stored session is still the rejected one. A timeout during refresh leaves work pending. A 403 follows the permission error path and does not start token rotation.

On expiry, a PIN restores local access. Unlocking with the account password while online also attempts server sign-in, reusing the key the unlock derived. If the server accepts a changed password, `frontend/src/context/AuthContext.tsx` checks the unlocked key and rotates the encrypted work in place. The first-password challenge is separate and issues no session. The user can retry from the header or **Sync Now**. [Sign-in checks](09-security.md#offline-login) protect the open queue. A successful login enables the scheduler, while only a verified receipt confirms delivery.

If a user skips [password recovery](09-security.md#recovering-work-after-a-reset), locked rows stay outside the active queue. Counts include held unsent work. A snapshot and its pending upload share one count. No retry, receipt, cleanup or supersession runs against it. Recovery restores the original transaction IDs and sealed payloads under the active password and wakes the scheduler. When a newer answer exists, the recovered answer remains a reviewable draft in **My work** and the earlier transaction stays out of delivery. Older access grants and registers are never reinstated over later access decisions.

An older build may still write encrypted rows after a reset. On account activation, `frontend/src/lib/passwordRecovery.ts` checks held records with the current key and scans for late writes. Dexie mutation notifications identify subsequent changes, including writes from other tabs. The background check reads one row at a time outside write transactions. A short transaction compares the complete ciphertext again before moving a row. Only the background scan uses the row ID, length and ends of the ciphertext to skip repeat decrypts. Ordinary readers, delivery and replacement writes still authenticate the actual data.

Queue and storage counts read archive keys without starting or waiting for scans. Earlier recovery records missing classification in the key require a metadata lookup. Delete Local Data waits for pending checks and verifies the account again. A count can briefly lag an incoming write while the scan runs.

Page selection in `frontend/src/lib/sync.ts` moves unreadable or foreign entries out of the due index in the transaction that reads them. Only readable rows count toward the page size and byte limits. Foreign transactions stay isolated even after successful recovery.

`frontend/src/context/SyncContext.tsx` watches the account verifier and checks it before sync and course refresh. A changed verifier pauses scheduling, invalidates this tab’s API credentials and leaves open assignment text available to copy. A second check after the health request prevents a stale upload. The shared session belongs to the newer sign-in.

## Client sync state machine

`frontend/src/context/SyncContext.tsx` schedules work. `frontend/src/lib/sync.ts` implements page selection, transport, validation and local receipts.

| Event | Result |
| --- | --- |
| Draft autosave | Encrypted `draft` snapshot, no log. A revision guard invalidates delayed autosaves after submit. |
| Local commit | A UUID transaction, owner, action, entity ID, schema version and due time are persisted with the cache change. A failed insert rolls both back. |
| Login, queue change, reconnect or worker notification | Read the earliest pending due time from `[status+nextRetryAt]` across this account. The visible history is independent of scheduling. |
| Send | One run per open store starts before the health probe. Fetch at most 50 due entries, targeting 2 million encrypted characters per page and allowing one larger item. Use gzip when available. |
| Positive receipt | Exactly one matching `accepted` result with a positive safe integer sequence and matching ordered attachment hashes. For v3 and v4 answers and grades, require a positive safe integer `submission_version`. Update the submission only if `pendingId` still matches. |
| Timeout, failed health check, missing, malformed or duplicate result, retryable rejection | Keep `pending` with the original transaction ID and record the failure kind. Exponential delay starts at two seconds with jitter and caps at one minute. The health probe allows 10 seconds and the sync request 60 seconds. The provider checks again after each page. |
| Server older than the app | `unsupported_schema_version` for an entry at the client's newest schema means the backend is behind, for example after a failed deploy. Keep it `pending` as `server_outdated` and retry every five minutes. Entries an older client marked `failed` as `upgrade` return to the queue unless newer work for the same item follows. |
| Course access ended | Mark that item `failed` with `enrollment_required`. Requeue it only after [review and online verification](#refreshing-course-access). Other items in the batch keep their own results. |
| Permanent rejection | Keep `failed` and the reason. Unsupported schema on an older entry requires an app update. Manual retry resets the due time even for an old ID. An accepted correction retires earlier failed attempts for that submission and action as `superseded`. |
| Cleanup | Only `synced` log entries can be cleared or aged out after seven days. |

### Failure reasons shown to users

`frontend/src/lib/syncErrors.ts` classifies each failed attempt and stores the kind in `errorMessage`, next to the server's per-change `code`. `syncErrorText()` turns either into an English or Arabic sentence from the `syncErrors` section of `dictionary.ts`. The sync drawer, the transaction queue and the assignment page show it. A manual "Sync now" (`syncNow(true)`) skips the retry delay for waiting changes and shows the result as a toast.

| Kind | Cause |
| --- | --- |
| `offline` | The browser reports no connection |
| `unreachable` | Network error before any HTTP response (DNS, TLS, blocked host, CORS) |
| `waking` | Health probe timed out, or HTTP 502, 503 or 504 while a sleeping host starts |
| `timeout` | The sync request exceeded 60 seconds |
| `session`, `account`, `suspended`, `forbidden` | HTTP 401 after refresh, or 403 for an account switch, a suspension or a role |
| `too_large`, `rate_limited`, `server`, `bad_request` | HTTP 413, 429, other 5xx, other 4xx |
| `server_outdated` | The backend refused the newest sync schema |
| `unconfirmed` | No valid receipt for this change |

`frontend/public/sw.js` skips shared API caches. When available, Background Sync registration for an offline enqueue wakes open windows with `ASALA_TRIGGER_BACKGROUND_SYNC`. Uploads require an open, unlocked client. The worker never reads encrypted queues.

## Wire contract (`backend/app/schemas/sync.py`)

Three fields answer different questions when a device reconnects.

| Field | Meaning | Example |
| --- | --- | --- |
| `schema_version` | Which wire format is this transaction using? | The current format is 4. The client still sends ordinary generation-zero answers as v3. |
| `payload.assessment_generation` | Which task did the student answer? | Retiring the original assessment advances generation 0 to 1. A new graded quiz under that module ID uses 1. |
| `payload.version` | Which submission revision did the author review? | In v3 and v4, 0 creates a first answer. A positive value identifies the reviewed revision for an edit. |

If another device created an answer first, even revision 1 requires review. A receipt that advances exactly one revision can supply the next edit's base. A larger jump indicates a possible merge. `frontend/src/lib/offline.ts` keeps the acknowledged revision on the outer record and the reviewed base in the encrypted snapshot. A [rapid correction](#answer-lineage-deletion-and-grade-status) can then identify the contributing transaction.

When a student corrects a failed v1 or v2 first attempt without confirmation or conflict history, the new submission uses version 0. If a legacy edit lost its receipt, version 0 can prompt review. Retrying an unchanged transaction always keeps its original ID and payload.

The matching client types live in `frontend/src/types/api.ts`. Send JSON to `POST /sync` with a bearer token. `actor_id` must match the authenticated user when present. Legacy clients can omit it. The envelope permits up to 50 transactions. The server accepts versions 1 through 4. Omitted versions default to 1. `normalize_payload` maps legacy `score`, `body` and `ver`, strips a v1 `assign-` prefix and fills a missing v1 or v2 answer version with 1. Browser v1 and v2 queued creates at version 1 require conflict review if a submission exists. Existing bare v2 API edits with an explicit version and no attachments retain their prior meaning. See [the API reference](07-api-reference.md#sync-routerssyncpy). Update the receiving server before upgrading clients.

This example shows a first answer to a replacement task. The full module read returned `assessment_generation: 1`.

```json
{
  "actor_id": "1665d40e-804a-4b94-a853-a11fe01650c5",
  "transactions": [{
    "transaction_id": "ef83d390-c479-4412-adde-6c8c1ff73e8b",
    "entity_type": "submission",
    "entity_id": "98637972-cebd-8ea7-8854-09a35ddd68e5",
    "action": "CREATE_SUBMISSION",
    "client_timestamp": "2026-12-14T08:00:00Z",
    "schema_version": 4,
    "payload": {
      "assignment_id": "2a70e655-5565-4fed-9ea5-a3543386affc",
      "assessment_generation": 1,
      "version": 0,
      "content": "42",
      "attachments": []
    }
  }]
}
```

The response below shows the receipt fields the client checks. The server assigns the sequence, shown here as 81. Replaying the same transaction returns the same receipt.

```json
{
  "results": [{
    "transaction_id": "ef83d390-c479-4412-adde-6c8c1ff73e8b",
    "status": "accepted",
    "server_sequence": 81,
    "submission_version": 1,
    "attachment_refs": []
  }],
  "synced_count": 1,
  "error_count": 0
}
```

Match by transaction ID because replies follow processing order. HTTP 200 can contain mixed outcomes. `code` and `retryable` describe rejection handling. `unsupported_schema_version` has code `upgrade`. `client_last_acked_id` is accepted for compatibility and has no effect on selection.

A student may attach up to 20 files totalling 10 MiB before encoding. Each entry has `name`, `type`, `size`, base64 `data` and a lowercase hexadecimal `sha256`. The server validates decoded length and digest and stores the bytes with the submission and log. `attachment_refs` echoes the digests in order. This increases storage and transfer size. Educator media uploads are a separate pipeline.

## Server decision flow

`backend/app/services/sync_service.py` handles each batch in a database transaction.

1. Check the actor is active. Process courses before modules and assignments, then other entities. Sort by entity ID within a priority and preserve the input order for the same target.
2. On PostgreSQL, acquire transaction-scoped advisory locks in key order for the transaction IDs. Look up durable receipts. Replay requires the same actor, entity, action and normalized payload. Reuse with different data fails.
3. Fetch individual `nextval` values using `generate_series`. The unique constraint protects stored sequences. Gaps are normal. Allocation order can differ from commit order, so this number alone is unsafe as a delta cursor.
4. Use a savepoint per item. The shared submission service in `backend/app/services/submission_service.py` checks ownership, locks the current submission using `FOR UPDATE` and re-reads its fields. For an absent row PostgreSQL serializes first writes to the same student and assignment pair with an advisory lock, then checks for the row again. An out-of-order parent or grade target can be retried. A recorded curriculum deletion returns a permanent `deleted_parent` rejection.
5. Commit even when all results are conflicts. Only return receipts after commit. A lost response can be retried with the same ID.

## Entity coverage

| Entity | Author and effect |
| --- | --- |
| `course` | Owning educator or admin. Creates or updates the course. |
| `module`, `assignment` | Course owner or admin. Assignment modules and graded quizzes have a matching `Assignment` row with the same UUID. Migration `i7d38e90123a` backfills existing rows. |
| `submission` | New client IDs derive from the student UUID and assignment UUID, with the generation appended to the assignment UUID for replacement tasks. Existing IDs are retained. The server enforces one row per student and assignment. |
| `submission` with `GRADE_ASSIGNMENT` | Owning educator. Supply `grade` from 0 through 100, reviewed `version`, optional `feedback` and optional `grade_status` (`graded` by default, or `needs_revision`). `normalize_payload` maps the client's `gradeStatus`. A null or `pending` status means `graded`. |
| `submission` with `DELETE` | Student owner. Every delete must carry the reviewed `version`. A different revision returns `stale_delete`. A delete never applies to graded or conflicted work. An accepted delete advances the revision. |
| `module_progress`, legacy `module` completion, `quiz_attempt` | Student activity is recorded in the transaction log. |
| `cohort_enrollment` | Legacy educator events remain log-only. The current register is read-only. Admin placement uses a separate online preview and confirmation. |

Student activity remains log-only. Legacy roster transactions never change an administrator's placement decisions. Unknown entities are rejected.

### Enrollment and offline delivery

In `COHORT_MODE=enforce`, new student answers, edits, deletions, restores, completion events and quiz attempts require at least one current [cohort access path](cohorts.md). `backend/app/services/submission_service.py` checks the locked assignment's course. `backend/app/crud/sync.py` checks the stored module parent in one query per activity batch and repeats the same check for a single deferred target. A course ID in the client payload cannot grant permission. This applies across supported sync versions without changing the wire format.

On PostgreSQL, `backend/app/services/sync_service.py` takes a shared placement lock before locking the batch. This lets student uploads run concurrently and orders each upload against administrator changes. An active account can replay an identical accepted transaction after withdrawal to recover its original receipt. If an upload first reaches the server after its last grant ends, that item receives `rejected` with `code=enrollment_required` and `retryable=false`. Preserve the encrypted work for review. The course owner can still grade accepted submissions. See `backend/tests/test_cohort_sync.py`.

### Conflict policy

Both REST and sync lock the course and assignment before the submission, verify ownership and active status, then advance the revision on each accepted grade, including feedback corrections. A grade applies only to the version reviewed. A stale grade returns `stale_grade`. Once graded, student changes cannot replace the text or delete the row (BR-4). A stale ungraded submission uses a two-text heuristic (BR-6). It keeps matching text or extensions on complete line boundaries and combines distinct lines. For example, 10 and 100 are different answers. Different single-line answers, incompatible keyed lines or differing stale attachment lists require review. The heuristic has no common ancestor.

Conflicts preserve the server submission and the incoming `conflict_payload`, clear old resolution metadata and return `server_content`, `submission_version` and a machine-readable code. The client stores the server copy encrypted and notifies only the affected workspace. Choosing draft text requires a new submission. Each state-changing rejection stores the candidate and original response in `submissionconflict`, separately from the accepted campus stream. Identical retries replay that response even after resolution. Admins read the current `conflict_transaction_id` from `GET /admin/conflicts` and echo it in `POST /admin/conflicts/{submission_id}/resolve`. A stale or missing identity for a new candidate returns 409. An older conflict without an identity can still be resolved without one. Earlier candidates remain in the database. The next poll applies a newer resolved version, including after an `unresolved` grade rejection. It marks the rejected entry and all earlier failures for that submission and action as `superseded` and keeps their encrypted payloads. Drafts and pending work still take precedence. The progress tracker prints receipts only for confirmed submissions with a real server sequence. A receipt is tied to the answer lineage, as described below. Course and module edits use server processing order. Client clocks do not decide conflicts.

### Answer lineage, deletion and grade status

Migration `q71d83c01234` adds `submission.answer_sequence` and `submission.grade_status`. Both sides support sync v4. Unchanged student answer payloads for the original generation still use v3. Corrections can name the prior transaction in `derived_from`. For replacement tasks, include the `assessment_generation` from the module read. Older queues retain their original schema version.

- **Lineage.** `answer_sequence` holds the `server_sequence` of the accepted transaction that produced the current answer after a create, edit, merge or restore. A grade does not change it. An admin resolution that changes the text or files sets it to 0, so no student receipt matches. A null value means a row from before the migration. `GET /assignments/my-submissions` and `/batch` return it with `grade_status`. The client keeps a stored receipt only when `answer_sequence` equals that receipt's sequence. Against a server that returns no sequence it falls back to the older inference. That fallback accepts a grade that follows a merge only when the receipted text is still represented in the merged text, and never a replacement that dropped it. Receipts are per site. A campus assigns its own sequences, so a sequence does not identify an answer across sites.
- **Corrections after a merge.** The server merges a stale edit by lines without a common ancestor. A device that corrects its own text before fetching the server's merge sends `derived_from`, the ID of the merged transaction. The server then applies only that edit to the merged text with a three-way merge, so a corrected `10` to `100` does not leave both. It requires the merge to be the latest revision, the replaced lines to be unchanged and unrepeated, and otherwise records a `version_conflict`. Without `derived_from`, a stale edit from the merged transaction's base that drops its lines is also a conflict, since it may be that correction.
- **Delete and restore.** A stale delete cannot hide newer work. A deleted row keeps its ID and its student-assignment pair, so a create with another ID is an `identity` rejection. Only a v3 or later write with the same ID and the exact deleted revision can restore it. Version 0 cannot resurrect an item. Deletion is refused for graded work, so a restore never brings back a grade.
- **Grade status.** `needs_revision` is a label stored with the grade and returned on reads. Scored work stays locked whichever label it has (BR-4). A student edit still returns `graded` and goes to an admin. An educator who wants a new answer must have an admin accept it, which clears the grade. Reopening submissions for revision is a product decision and is not implemented.
- **Admin decisions.** Accepting a client candidate or supplying `content` replaces the answer, so the grade, status and feedback are cleared unless the request also carries `grade`, with optional `feedback` and `grade_status`. Keeping the server answer leaves them as they were. Paired sites forward the verdict and feedback. Each site invalidates its own answer receipt on replacement.

## Refresh and grades

`frontend/src/lib/rehydrate.ts` pages through `GET /courses/`, `GET /courses/{course_id}/modules/full` and `GET /assignments/my-submissions`. It checks pending changes before and after network requests and preserves local drafts, media, notes and completion flags. `frontend/src/lib/mappers.ts` maps nested quiz and assignment fields. The provider polls visible submissions every 30 seconds while online and enabled. Students see their own work. Educators see submissions to their courses. A stale grade can be reviewed against the refreshed copy.

## Campus mode cloud push

On campus, `server_received_at` records local acceptance. The log's `synced_at` stays null until the cloud confirms delivery. [Pair both sites](08-deployment.md#campus-lan-server) with a shared service secret and matching user UUIDs. Forwarding is one-way. Cohort placements do not travel through this relay. `backend/app/core/config.py` rejects `COHORT_MODE=enforce` on either a campus node or a receiver configured with the pairing secret.

1. **Select eligible changes.** `backend/app/services/campus_sync_service.py` waits for earlier unsent revisions of the same answer across students, reviewers and graders. It compares `applied_version` when both rows have revisions, using `server_sequence` for ties or missing revisions. Sequence allocation can precede the submission lock.
2. **Send one actor's work.** Among eligible rows the relay selects in sequence order and stops the batch at a change of actor or repeated target. A `campus_resolution` travels alone under the student ID. The receiver checks the active reviewer and prior state.
3. **Verify the receipt.** For campus submission writes and grades, the receiver compares the `reviewed_answer` digest under lock. The relay checks the matching transaction, revision, digest and applicable attachment hashes. A direct REST grade has a delivery record in the same commit as the grade.
4. **Handle incomplete delivery.** A missing receipt or retryable rejection schedules another attempt. A conflicting receipt or permanent rejection needs [operator reconciliation](05-data-model.md#campus-decisions-and-failed-delivery). A failed grade cannot hold back its prerequisite decision.

## Extending the protocol

1. Write the local entity and transaction through `enqueue` in `frontend/src/lib/offline.ts`. Seal sensitive fields and test failed inserts.
2. Update both contracts, increment `CURRENT_SCHEMA_VERSION` for changed shapes and normalize older versions.
3. Add explicit authorization, validation, dependency ordering, idempotency and rejection handling in the server service. Keep each item inside its savepoint.
4. For schema changes, append an Alembic migration and a complete Dexie version block as applicable. Include upgrade tests.
5. Exercise the new action, a replay, conflicts and an unauthorized actor. Update [tests](10-testing.md), [traceability](11-requirements-traceability.md) and the [roadmap](12-roadmap-and-known-gaps.md).
