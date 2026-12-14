# 05. Data Model

There are two databases: the **server** PostgreSQL schema (authoritative) and the **client** IndexedDB schema (a per-device working copy plus the outbound queue). They are related but not identical; `frontend/src/lib/mappers.ts` translates between them.

## Server: PostgreSQL 16

Models live in `backend/app/models/`. All tables share base mixins from `models/base.py`:

- `BaseIDModel`: `id UUID PK` (uuid4 by default; clients may supply their own UUIDs through `/sync`).
- `TimestampModel`: `created_at`, `updated_at` as **naive UTC** datetimes (`get_naive_utc_now()`), `updated_at` auto-bumped on update.
- `SoftDeleteMixin`: `version INT default 1`, `is_deleted BOOL default false` (used by `Course` and `Submission` only).

Enums are stored as strings (`native_enum=False`), so adding a value needs no Postgres `ALTER TYPE`, only a model change.

### Entity relationship diagram

```mermaid
erDiagram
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
        float grade "0-100"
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
        datetime server_received_at
        datetime client_timestamp
        datetime synced_at
    }
    REFRESHTOKEN {
        uuid id PK
        uuid user_id FK
        string token_hash UK "sha256"
        datetime expires_at
        bool is_revoked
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
| `course` | `models/course.py` | Soft-deleted via `is_deleted`; every read in `crud/courses.py` filters it out. `version` exists but is not incremented by REST updates |
| `module` | `models/module.py` | Hard delete. Index `(course_id, order_index)`. **Two kinds of "assignment" exist**: a `Module` with `content_type='assignment'` (what the educator UI creates through sync) and the `Assignment` table (what the REST API and `Submission.assignment_id` use). See gap G-5 |
| `assignment` | `models/assignment.py` | Index `(course_id, due_date)`. Cascade deletes submissions |
| `submission` | `models/assignment.py` | Unique `(assignment_id, student_id)` so one submission per student per assignment. `version` drives BR-6 merge. `grade` is a 0-100 percentage. There is **no feedback column**; `GradeUpdate.feedback` is accepted and discarded |
| `transactionlog` | `models/transaction.py` | Append-only audit of every accepted sync transaction. `id` is the client's `transaction_id`, which makes retries idempotent. Index `(user_id, synced_at, client_timestamp)` |
| `refreshtoken` | `models/auth.py` | Raw tokens never stored; only SHA-256. Index on `(user_id, is_revoked)` for force-logout |
| `adminauditevent` | `models/audit.py` | Action types: `password_reset`, `account_suspended`, `account_reactivated`, `force_logout`, `account_created`, `bulk_accounts_created`. `metadata_json` is a JSON string |

### Domain rules encoded in the schema

| Rule | Where enforced |
| :--- | :--- |
| One submission per student per assignment | `uq_submission_assignment_student` |
| Grades are 0 to 100 | `GradePayload` / `GradeUpdate` validators (`ge=0, le=100`) |
| Only educators can grade (BR-4) | `sync_service.process_sync_batch`, `require_role(educator)` on the grade route |
| Graded submissions are immutable to students (BR-4) | `sync_service` marks `conflict` and rejects |
| Educators can only modify their own courses | `get_valid_course_for_educator` and router helpers |
| Server sequence is strictly increasing | Postgres sequence `tx_log_server_seq`; block-allocated per batch |

## Client: IndexedDB (Dexie)

Database name `AsalaHubDB`, class `AsalaHubDatabase` in `frontend/src/lib/db.ts`, current schema **version 7**.

| Table | Primary key | Indexes | Holds |
| :--- | :--- | :--- | :--- |
| `transactionLogs` | `++id` (auto) | `offlineId`, `action`, `entityType`, `entityId`, `timestamp`, `status`, `serverSeqNum`, `[status+id]` | The outbound mutation queue (`TransactionLogItem`) |
| `cachedCourses` | `id` | `title`, `code`, `educatorName` | Course cards, `isCachedOffline`, `sizeMb` |
| `cachedModules` | `id` | `courseId`, `type`, `sequenceOrder`, `isCachedOffline`, `[courseId+sequenceOrder]` | Module bodies, quiz/assignment schema, audio buffer, completion and notes |
| `cachedSubmissions` | `id` | `assignmentId`, `studentName`, `syncStatus`, `serverSeqNum`, `[assignmentId+syncStatus]` | Drafts and submissions (content encrypted), attachments, draft history, grades |
| `users` | `id` | `email`, `role`, `status` | Profiles seen on this device (used for offline login) |
| `userSession` | `id` (always `'current_session'`) | `token`, `rememberMe`, `expiresAt` | Encrypted token, profile, PIN, expiry |
| `cachedCohorts` | `id` | `name`, `courseId`, `educatorId` | Educator cohorts (**client only**, no server table) |
| `cohortEnrollments` | `id` (`cohortId_studentId`) | `cohortId`, `studentId`, `studentName`, `status` | Roster rows (**client only**) |

### `TransactionLogItem`

```ts
{
  id?: number;              // Dexie auto-increment, used for ordering and "last acked"
  offlineId: string;        // UUID v4, sent as transaction_id
  action: 'CREATE_SUBMISSION' | 'SUBMIT_ASSIGNMENT' | 'UPDATE_COURSE' | 'GRADE_ASSIGNMENT'
        | 'COMPLETE_MODULE' | 'CREATE_MODULE' | 'UPDATE_MODULE' | 'CREATE_ASSIGNMENT'
        | 'UPDATE_ASSIGNMENT' | 'UPDATE_ROSTER';
  entityType: string;       // lower-cased before sending
  entityId: string;         // UUID; non-UUIDs are mapped server-side to uuid5(NAMESPACE_DNS, value)
  payload: Record<string, unknown>;
  timestamp: string;        // ISO client time → client_timestamp
  status: 'pending' | 'synced' | 'failed';
  errorMessage?: string;
  serverSeqNum?: number;
  retryCount?: number;      // backoff counter, failed after 5
  nextRetryAt?: string;
  lastAckedId?: number;
}
```

### Client ↔ server field mapping (selected)

| Client (`Cached*`) | Server | Mapper |
| :--- | :--- | :--- |
| `CachedModule.type` | `Module.content_type` (`text` maps to `reading`) | `mapModuleReadToCached` |
| `sequenceOrder` | `order_index` | both directions; sync accepts either name |
| `titleAr`, `durationMinutes`, `videoUrl`/`audioUrl`, `videoOfflineText`, `quizSchema`, `assignmentSchema`, `dueDate` | snake_case equivalents | `sync_service` accepts both camelCase and snake_case keys |
| `CachedSubmission.score` | `Submission.grade` | `normalize_payload` also maps legacy `score` → `grade`, `body` → `content`, `ver` → `version` |
| `CachedCourse.code`, `educatorName`, `moduleCount` | not stored on server | derived in `mapCourseReadToCached` |

### Storage budgets

- SRS target: up to **50 MB** of IndexedDB lesson data, PWA static cache under **20 MB**.
- `StorageContext` reports usage against a 500 MB budget cap and flags "near full" at 80% or under 50 MB free.
- Attachments are stored as `ArrayBuffer` (about 33% smaller than the legacy base64 `dataUrl`).
- Synced logs older than 7 days are garbage-collected after each successful sync.
