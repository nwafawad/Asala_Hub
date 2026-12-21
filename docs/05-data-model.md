# 05. Data Model

There are two databases: the **server** PostgreSQL schema (authoritative) and the **client** IndexedDB schema (a per-device working copy plus the outbound queue). They are related but not identical; `frontend/src/lib/mappers.ts` translates between them.

## Server: PostgreSQL 16

Fifteen of the seventeen application tables in `backend/app/models/` use the mixins in `models/base.py`. `FirstLogin` uses the account ID as its key. `BackupStatus` stores a single backup receipt with `id = 1`.

- `BaseIDModel`: `id UUID PK` (uuid4 by default; clients may supply their own UUIDs through `/sync`).
- `TimestampModel`: `created_at`, `updated_at` as **naive UTC** datetimes (`get_naive_utc_now()`), `updated_at` auto-bumped on update.
- `SoftDeleteMixin`: `version INT default 1`, `is_deleted BOOL default false` (used by `Course` and `Submission` only).

Enums are stored as strings (`native_enum=False`), so adding a value needs no Postgres `ALTER TYPE`, only a model change.

### Entity relationship diagram

```mermaid
erDiagram
    USER ||--o| FIRSTLOGIN : "awaits personal password"
    USER ||--o{ COHORTRECEIPT : "confirms changes"
    USER ||--o{ COHORTMEMBER : "joins"
    COHORT ||--o{ COHORTMEMBER : "groups"
    COHORT ||--o{ COHORTCOURSE : "offers"
    COURSE ||--o{ COHORTCOURSE : "linked by"
    USER ||--o{ IMPORTRECEIPT : "requests (actor_id)"
    COHORT {
        uuid id PK
        string code UK
        string name
        string term
        string program
        string status "draft | active | archived"
        int revision
    }
    COHORTMEMBER {
        uuid id PK
        uuid cohort_id FK
        uuid student_id FK
        string status "active | suspended | completed | withdrawn"
    }
    COHORTCOURSE {
        uuid id PK
        uuid cohort_id FK
        uuid course_id FK
        bool enabled
    }
    COHORTRECEIPT {
        uuid id PK "operation_id"
        uuid actor_id FK
        string digest
        json result
    }
    FIRSTLOGIN {
        uuid user_id PK, FK
        datetime created_at
    }
    CURRICULUMDELETION {
        uuid id PK
        datetime deleted_at
    }
    USER ||--o{ COURSE : "teaches (educator_id)"
    USER ||--o{ SUBMISSION : "submits (student_id)"
    USER ||--o{ TRANSACTIONLOG : "authors (user_id)"
    USER ||--o{ REFRESHTOKEN : "holds (user_id)"
    USER ||--o{ ADMINAUDITEVENT : "acts (actor_id)"
    USER ||--o{ ADMINAUDITEVENT : "is target (target_user_id)"
    USER |o--o{ SUBMISSION : "resolves conflict (resolved_by)"
    COURSE ||--o{ MODULE : contains
    COURSE ||--o{ ASSIGNMENT : contains
    ASSIGNMENT ||--o{ SUBMISSION : receives
    SUBMISSION ||--o{ SUBMISSIONCONFLICT : retains
    USER ||--o{ SUBMISSIONCONFLICT : submits

    USER {
        uuid id PK
        string full_name
        string email UK
        string password_hash
        string role "student | educator | admin"
        string status "active | suspended"
        bool must_change_password
        string preferred_language "en | ar"
        bool requires_guardian_consent
        string guardian_email
        datetime created_at
        datetime updated_at
    }
    COURSE {
        uuid id PK
        string title
        string description
        uuid educator_id FK
        int version
        bool is_deleted
        datetime created_at
        datetime updated_at
    }
    MODULE {
        uuid id PK
        uuid course_id FK
        string title
        string title_ar
        string content_type "text|reading|audio|video|quiz|assignment|pdf"
        text content
        int order_index
        int assessment_generation
        int duration_minutes
        int points
        datetime due_date
        string media_url
        string video_offline_text
        json quiz_schema
        json assignment_schema
        json media_variants
    }
    ASSIGNMENT {
        uuid id PK
        uuid course_id FK
        string title
        string description
        datetime due_date
    }
    SUBMISSION {
        uuid id PK
        uuid assignment_id FK
        uuid student_id FK
        text content
        datetime submitted_at
        string sync_status "synced | pending | conflict"
        string feedback
        json attachments
        json conflict_payload
        uuid conflict_transaction_id
        float grade "0-100"
        string grade_status "graded | needs_revision, null without a grade"
        bigint answer_sequence "server_sequence behind the current answer"
        int version
        bool is_deleted
        string resolution_status
        uuid resolved_by FK
        datetime resolved_at
        string resolution_note
    }
    TRANSACTIONLOG {
        uuid id PK "= client transaction_id"
        uuid user_id FK
        string entity_type
        string action
        uuid entity_id
        json payload
        int schema_version
        bigint server_sequence "tx_log_server_seq"
        int applied_version
        string reviewed_answer
        datetime server_received_at
        datetime client_timestamp
        datetime synced_at
    }
    SUBMISSIONCONFLICT {
        uuid id PK "transaction ID"
        uuid user_id FK
        uuid submission_id FK
        string action
        json payload
        json result
    }
    REFRESHTOKEN {
        uuid id PK
        uuid user_id FK
        string token_hash UK "sha256"
        datetime expires_at
        bool is_revoked
    }
    BACKUP_STATUS {
        int id PK
        datetime completed_at
        bool success
        bigint size_bytes
    }
    ADMINAUDITEVENT {
        uuid id PK
        uuid actor_id FK
        string action_type
        uuid target_user_id FK
        text metadata_json
        datetime created_at
    }
```

### Table notes

| Table | File | Notes |
| :--- | :--- | :--- |
| `user` | `models/user.py` | Email unique. `password_hash` is bcrypt. `status` added by migration 7 |
| `course` | `models/course.py` | Soft-deleted via `is_deleted`; every read in `crud/courses.py` filters it out. REST and sync edits both increment `version` |
| `module` | `models/module.py` | Assignment modules and graded quizzes populate the matching `assignment` row through `services/curriculum_service.py`. |
| `assignment` | `models/assignment.py` | Uses the module UUID for mirrored work. The due date is optional. REST-only assignments are supported. The curriculum service blocks deletion or ungrading when submissions exist. |
| `submission` | `models/assignment.py` | Unique student and assignment pair. Stores version, content, files, grade, feedback, conflicting payload, conflict transaction ID and resolution metadata. |
| `curriculumdeletion` | `models/module.py` | Retains retired UUIDs so a delayed edit cannot recreate a deleted target. |
| `importreceipt` | `models/audit.py` | Binds an import ID to its admin and file digest. Keyed imports store a short-lived encrypted response. |
| `submissionconflict` | `models/assignment.py` | Keeps each rejected candidate and its original result for idempotent replay. These records are excluded from the accepted campus stream. |
| `backup_status` | `models/backup.py` | Single external backup receipt with naive UTC completion time, success and byte count. No backup data. |
| `transactionlog` | `models/transaction.py` | Durable receipt keyed by transaction UUID with actor, action, normalized payload, unique sequence and applied submission version. Campus `synced_at` records cloud confirmation. |
| `refreshtoken` | `models/auth.py` | Raw tokens never stored; only SHA-256. Index on `(user_id, is_revoked)` for force-logout |
| `adminauditevent` | `models/audit.py` | Action types include `password_reset`, `account_suspended`, `account_reactivated`, `force_logout`, `account_created`, `bulk_accounts_created` and `cohort_changed`. `metadata_json` is a JSON string |
| `cohort` | `models/cohort.py` | The service trims and uppercases unique codes. The revision starts at 1 and advances on edits and applied changes. |
| `cohortmember` | `models/cohort.py` | One row per cohort and student. Changing membership status leaves the account status intact. |
| `cohortcourse` | `models/cohort.py` | One row per cohort and course. Unlinking sets `enabled` to false. Relinking reuses the row. |
| `cohortreceipt` | `models/cohort.py` | Binds the operation UUID to the administrator, a digest of the change and review token, and the original result. |
| `firstlogin` | `models/cohort.py` | A pending [first-password challenge](09-security.md#first-login-with-a-temporary-password) for an issued account. The server deletes the row on completion. |

### Cohort placement

Alembic `s93fa5e23456` creates five empty tables. Legacy roster events, previous submissions and old `must_change_password` flags do not create placements or challenges.

`backend/app/crud/enrollment.py` derives grants from active student accounts with active memberships in active cohorts linked to an undeleted course through an enabled link. Reverse indexes support lookups by student and course. Multiple grants produce one student and course pair, so removing one path preserves access through any remaining path.

`backend/app/services/cohorts.py` previews a change without writing and rechecks the impact before committing it with the audit and receipt. On PostgreSQL an exclusive advisory lock serializes placement changes. In enforced mode, student sync batches take the shared lock before acquiring curriculum locks. See [placement policy](cohorts.md).

### Domain rules encoded in the schema

| Rule | Where enforced |
| :--- | :--- |
| One submission per student per assignment | `uq_submission_assignment_student` |
| Grades are 0 to 100 | `GradePayload` / `GradeUpdate` validators (`ge=0, le=100`) |
| Direct grading requires the course owner (BR-4) | `submission_service.grade_submission` checks the educator and reviewed version. An admin can explicitly regrade during [conflict resolution](06-sync-engine.md#answer-lineage-deletion-and-grade-status). |
| Graded submissions are immutable to students (BR-4) | `submission_service` marks `conflict` and rejects |
| Educators can only modify their own courses | `get_valid_course_for_educator` and router helpers |
| Server sequences are unique | PostgreSQL `nextval` per value and `uq_transactionlog_sequence`. Allocation may interleave across workers. |

## Client: IndexedDB (Dexie)

Dexie version 11 in `frontend/src/lib/db.ts`. `AsalaHubDB` holds identities and the current session. `AsalaHubDB:<user UUID>` isolates each account’s working stores. Old unowned work stays in the original database for manual reconciliation.

| Table | Primary key | Indexes | Holds |
| :--- | :--- | :--- | :--- |
| `transactionLogs` | `++id` | `offlineId`, `ownerId`, `action`, `entityType`, `entityId`, `timestamp`, `status`, `serverSeqNum`, `[status+id]`, `[status+nextRetryAt]` | Encrypted payload plus scheduling and receipt metadata |
| `cachedCourses` | `id` | `title`, `code`, `educatorName` | Course cards, `isCachedOffline`, `sizeMb` |
| `cachedModules` | `id` | `courseId`, `type`, `sequenceOrder`, `isCachedOffline`, `[courseId+sequenceOrder]` | Module bodies, quiz/assignment schema, audio buffer, completion and notes |
| `cachedSubmissions` | `id` | `assignmentId`, `studentName`, `syncStatus`, `serverSeqNum`, `[assignmentId+syncStatus]` | Encrypted snapshot, version and pending transaction ID. `draft` means local autosave only. |
| `users` | `id` | `email`, `role`, `status` | Cached profile and encrypted offline verifier |
| `userSession` | `id` (always `'current_session'`) | `token`, `rememberMe`, `expiresAt` | Encrypted access or offline token, optional encrypted refresh token, `tabSeal` for [same-tab recovery](09-security.md#offline-login), profile, PIN and expiry |
| `privateCache` | `id` | None | Sealed account access, preserved notes and completion after withdrawal, owned course index and educator roster snapshots. Reserved `recovery:` keys hold locked or review-only records with original metadata and encrypted payloads. |
| `cachedCohorts` | `id` | `name`, `courseId`, `educatorId` | Legacy educator groups, excluded from grants |
| `cohortEnrollments` | `id` (`cohortId_studentId`) | `cohortId`, `studentId`, `studentName`, `status` | Legacy device flags and rows, excluded from grants |

### Session and queue storage

```mermaid
flowchart TD
    Tab["Tab key in sessionStorage"] -->|Opens tabSeal on reload| Key["In-memory encryption key"]
    Password["Password and account email"] -->|Derive key on sign-in| Key
    Key -->|Opens verifier and credentials| Identity["AsalaHubDB<br/>users and userSession"]
    Key -->|Opens encrypted work| Store["AsalaHubDB per account UUID<br/>cachedSubmissions and transactionLogs"]
    Login["Verified sync sign-in"] -->|Update credentials| Identity
    Store -->|Due transaction| Sync["Authenticated sync"]
    Sync -->|Matching receipt| Store
```

The shared identity database holds one current session. The account database owns the work and keeps its authoritative encrypted verifier in its own `users` table. After an email change this row retains prior email addresses as PBKDF2 salt inputs. A submission can flag a local edit outside the encrypted snapshot so recovery can distinguish it from a delivered copy. No new index or database version is needed. [Recovery](09-security.md#recovering-work-after-a-reset) commits that verifier with the work before saving the shared session. A successful reconnect updates the session record in place. A token refresh leaves transaction IDs, submission revisions and attachment hashes alone. Logging out clears the session while retaining the account database. Clearing site data removes both. See `frontend/src/lib/db.ts`, `frontend/src/lib/tabSession.ts` and [client protection](09-security.md#client-side-protection).

Dexie 11 adds `privateCache` alongside the version 10 stores. The sync v4 wire contract is unchanged. The client fetches [course access](07-api-reference.md#course-access) and [rosters](07-api-reference.md#course-roster) separately from the outbound queue.

### `TransactionLogItem`

```ts
{
  id?: number;              // Dexie auto-increment for local history
  offlineId: string;        // UUID v4, sent as transaction_id
  action: 'CREATE_SUBMISSION' | 'SUBMIT_ASSIGNMENT' | 'UPDATE_COURSE' | 'GRADE_ASSIGNMENT'
        | 'COMPLETE_MODULE' | 'CREATE_MODULE' | 'UPDATE_MODULE' | 'CREATE_ASSIGNMENT'
        | 'UPDATE_ASSIGNMENT' | 'UPDATE_ROSTER';
  entityType: string;       // lower-cased before sending
  entityId: string;         // UUID; non-UUIDs are mapped server-side to uuid5(NAMESPACE_DNS, value)
  payload: Record<string, unknown>;
  timestamp: string;        // ISO client time → client_timestamp
  status: 'pending' | 'synced' | 'failed' | 'superseded';
  errorMessage?: string;
  serverSeqNum?: number;
  retryCount?: number;      // exponential backoff capped at 60 seconds
  nextRetryAt?: string;
  ownerId?: string;
  schemaVersion?: number;
}
```

### Client ↔ server field mapping (selected)

| Client (`Cached*`) | Server | Mapper |
| :--- | :--- | :--- |
| `CachedModule.type` | `Module.content_type` (`text` maps to `reading`) | `mapModuleReadToCached` |
| `sequenceOrder` | `order_index` | both directions; sync accepts either name |
| `titleAr`, `durationMinutes`, `videoUrl`/`audioUrl`, `videoOfflineText`, `quizSchema`, `assignmentSchema`, `dueDate` | snake_case equivalents | `sync_service` accepts both camelCase and snake_case keys |
| `CachedSubmission.score` | `Submission.grade` | `normalize_payload` also maps legacy `score` → `grade`, `body` → `content`, `ver` → `version` |
| `CachedModule.assessmentGeneration`, `CachedSubmission.assessmentGeneration` | `Module.assessment_generation` | Full module and submission reads expose the generation. A missing value means the original target, generation 0. |
| `CachedSubmission.gradeStatus` | `Submission.grade_status` | Submission reads return `pending` without a grade and `graded` for a legacy score without a status. |
| `CachedSubmission.serverSeqNum` | `Submission.answer_sequence` | On refresh, `rehydrate.ts` compares the receipt with the transaction behind the current answer. A reviewer replacement sets the server value to 0. |
| `CachedSubmission.derivedFrom` | `derived_from` in the submission payload | Identifies the merged transaction behind a correction made before the device fetched the merge. |
| `CachedCourse.code`, `educatorName`, `moduleCount` | absent from `CourseRead` | `mapCourseReadToCached` sets local values. In enforced mode, `frontend/src/lib/studentCatalog.ts` uses `educator_name` and `cohorts` from the access snapshot for display. |

### Storage budgets

- SRS target: up to **50 MB** of IndexedDB lesson data, PWA static cache under **20 MB**.
- `StorageContext` caps the estimated budget at 500 MB. Rounded use above 80% or less than 50 MB remaining triggers a [storage warning](03-frontend.md#storage-warnings-and-local-data).
- Submission files use ArrayBuffers in memory, encrypted snapshots on disk and base64 with SHA-256 receipts in transit. The limit is 20 files totalling 10 MiB.
- Synced logs older than 7 days are garbage-collected after each successful sync.

### Campus decisions and failed delivery

A campus admin resolution writes a dedicated `campus_resolution` transaction in the same commit as the reviewed answer. The paired receiver checks the student, the active admin, the prior answer fingerprint and revision before applying the next revision. The browser sync handler cannot issue this event. Deploy both sides before enabling forwarding. Historical decisions need separate reconciliation.

**Delivery order.** Sequence numbers are reserved before a write takes its submission lock, so two writes to one answer can be numbered in the opposite order from their revisions. The relay therefore sends one answer's rows (student writes, decisions and grades, from any actor) strictly by `transactionlog.applied_version`, and by sequence for other rows. Such a row waits while any earlier row for the same answer is unsent. A failure fences only later work. A row never waits on a blocked or delayed row that came after it, so a prerequisite stays eligible when a later grade fails. A delayed or blocked row also holds later rows by the same actor and later rows for the same target.

**Exact answer.** Each campus submission transaction stores `transactionlog.reviewed_answer`, a SHA-256 digest of the student, assignment, submission, deletion flag, text and ordered attachment names, types, sizes and hashes. It covers grades from `/sync` and from `PUT /assignments/{assignment_id}/submissions/{submission_id}/grade`. The latter writes its delivery record (a deterministic ID from the submission and resulting revision) in the same commit as the grade, so a rollback removes both and a repeat adds nothing. The cloud compares the digest under the submission lock and rejects a different answer as `diverged`. Upgrade the cloud first. Historical campus grades without a digest require separate review.

**Receipts.** A receipt confirms a submission or decision only if its `submission_version` equals the campus `applied_version` and the expected answer digest and attachment hashes match. An accepted receipt for a different state is quarantined as if rejected, never acknowledged. A receipt without a revision is retried.

A permanent rejection sets `transactionlog.relay_blocked_at` without setting `synced_at`. Inspect pending records with the following query on the campus database.

```sql
SELECT id, entity_type, entity_id, user_id, server_sequence, relay_blocked_at, relay_retry_at
FROM transactionlog WHERE synced_at IS NULL ORDER BY server_sequence;
```

Compare the affected record and receipts at both sites. Once the underlying mismatch is resolved, release only the reviewed rows. The worker replays the same transaction ID. Verify cloud confirmation before releasing any additional rows. Never mark a row synced manually or edit its payload. A divergent cloud answer requires review with its owner.

```bash
cd backend
python -m app.scripts.campus_release_blocked              # list blocked rows
python -m app.scripts.campus_release_blocked "$REVIEWED_ID"  # clear relay_blocked_at on those rows
```

**Rows blocked before ordering was enforced.** Earlier relays could reject a grade as `stale_grade` while the decision it depended on was delayed, and the blocked grade then held the decision. List the blocked rows, compare each grade with its decision (same `entity_id`, lower `applied_version`), allow its prerequisites to drain, then release only the reviewed grade. The relay now sends the decision first, then the grade. If the cloud still rejects a grade as `stale_grade` or `diverged`, the sites disagree. Review the answer with its owner and regrade at the cloud instead of forcing it. A REST grade written before this change has no delivery row. Compare the campus and cloud grade, then regrade at the cloud.

### Index rehearsal on PostgreSQL 16

Before applying `n4ea50f78901`, take a verified backup and allow a maintenance window for index changes. The migration retains primary keys and the unique submission pair. It removes six redundant ID indexes and the extra non-unique submission pair index. It adds the two missing indexes declared in the models.

A synthetic local rehearsal used 10,000 courses and 50,000 assignments. With `EXPLAIN (ANALYZE, TIMING OFF)` the first 100 active courses in creation order used a backward scan of `idx_course_active_created` reading 101 rows, down from a sequential scan returning 8,000 active rows. A per-course due-date query for the next 20 assignments read 20 rows using `idx_assignment_course_due`. The current creation-date endpoint continued to use the existing course ID index.

For 10,000 synthetic submission inserts, PostgreSQL reported about 7.5 MB of write-ahead log after the change versus 9.9 MB before it. This single run did not demonstrate a latency improvement for writes. Recheck the plans, disk space and lock duration on a representative copy of each installation.
