# 04. Backend (FastAPI)

Location: `backend/`. Python 3.11, FastAPI, SQLModel/SQLAlchemy 2.0, Pydantic v2, Alembic, PostgreSQL 16. Entry point `app.main:app`.

## Commands

```bash
cd backend
python3.11 -m venv venv && source venv/bin/activate
pip install -r requirements.txt

export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/asalahub
export JWT_SECRET_KEY=dev-only-secret
alembic upgrade head
python -m app.scripts.seed_admin          # creates admin@asalahub.org
uvicorn app.main:app --reload --port 8000 # Swagger UI at /docs

PYTHONPATH=. pytest -q                     # See docs/10-testing.md for PostgreSQL coverage
```

## Layering

```mermaid
flowchart TB
    R["routers/*<br/>HTTP shape, Depends() guards"] --> S["services/*<br/>business workflows"]
    R --> C["crud/*<br/>data access"]
    S --> C
    C --> M["models/*<br/>SQLModel tables"]
    S --> M
    R -. DTOs .-> SC["schemas/*<br/>Pydantic models"]
    S -. DTOs .-> SC
    CORE["core/<br/>config · database · security · dependencies · middleware · exceptions"] --- R & S & C
```

Rules of thumb used in the codebase:

- **Routers** validate input with schemas, resolve the user and resource with dependencies, call a service or CRUD function, and return a schema. No raw SQL.
- **Services** hold multi-step logic (`auth_service`, `sync_service`, `media_service`, `campus_sync_service`).
- **CRUD** modules provide queries and persistence. Some accept a `commit` flag for callers that manage the transaction. `crud/admin.py` also coordinates conflict resolution with the submission and campus decision services.
- Raise `DomainException` subclasses (`ResourceNotFoundError`, `PermissionDeniedError`, `ResourceConflictError`, `AuthenticationError`) instead of `HTTPException`; the global handler in `core/exceptions.py` turns them into `{"detail": message}`.

## Application startup (`app/main.py`)

1. `lifespan` creates `MEDIA_UPLOAD_DIR` and `backups/`; if `CAMPUS_MODE` is true, starts `run_campus_sync_loop()` as an asyncio task and cancels it on shutdown.
2. Registers `DomainException` handler.
3. Middleware (outermost last added): CORS → security headers + access log → gzip request decompression → `GZipMiddleware(minimum_size=500)`.
4. `GET /health` (liveness) and `GET /healthz` (DB `SELECT 1` + backup freshness).
5. Registers the `auth`, `access`, `courses`, `modules`, `assignments`, `sync`, `admin` and `cohorts` routers without an `/api/v1` prefix.
6. Calls `backend/app/routers/media.py` at startup. In enforced mode, authenticated routes serve authorized module files. The other modes mount public `StaticFiles` at `/uploads`.

In Docker, `entrypoint.sh` validates deployment settings, then waits up to 30 s for Postgres, runs `alembic upgrade head`, optionally runs `seed_admin` when `AUTO_SEED=true`, then `exec`s the command (`uvicorn ... --port ${PORT:-8000}`; prod Compose overrides with `--workers 4`).

## Configuration (`app/core/config.py`)

| Setting | Default | Purpose |
| :--- | :--- | :--- |
| `ENVIRONMENT` | `development` | `production`/`prod` forces Secure cookies |
| `DATABASE_URL` | `postgresql://postgres:postgres@db:5432/asalahub` | `postgres://` is normalised to `postgresql://`; `sqlite...` disables pooling |
| `ALLOWED_HOSTS` | `http://localhost:3000,http://127.0.0.1:3000` | Exact CORS origins, comma-separated. Production requires HTTPS and rejects wildcards. |
| `JWT_SECRET_KEY` | `CHANGE-ME-IN-PRODUCTION-DEFAULT-SECRET-KEY` | HS256 signing key. In production supply a private value of at least 32 characters. |
| `JWT_ALGORITHM` | `HS256` | |
| `JWT_ACCESS_TOKEN_EXPIRE_MINUTES` | `15` | |
| `JWT_REFRESH_TOKEN_EXPIRE_DAYS` | `7` | |
| `POOL_SIZE` / `MAX_OVERFLOW` / `POOL_RECYCLE` / `POOL_TIMEOUT` / `POOL_PRE_PING` | 20 / 10 / 1800 / 30 / true | SQLAlchemy pool |
| `COOKIE_MAX_AGE`, `COOKIE_SECURE`, `COOKIE_SAMESITE` | 7 days, false, `lax` | Auth cookies |
| `COHORT_MODE` | `off` | `prepare` enables cohort management and first sign-in for newly issued student and educator accounts. `enforce` also restricts course access and requires campus forwarding and pairing to be disabled. See [rollout](cohorts.md). |
| `CAMPUS_MODE` | false | Enables upstream push loop |
| `CLOUD_SYNC_ENDPOINT` | `http://localhost:8000/sync/campus` | Set this to the cloud relay URL on a campus node |
| `CAMPUS_SERVICE_ACCOUNT_TOKEN` | empty | Paired secret, required for forwarding and receiving |
| `CAMPUS_SYNC_INTERVAL_SECONDS` / `_BATCH_SIZE` / `_MAX_RETRIES` | 30 / 50 / 3 | Push loop tuning |
| `MEDIA_UPLOAD_DIR` | `uploads` | Media storage root |
| `MEDIA_STORAGE_BACKEND` | `local` | Declared but unused |
| `BACKUP_STATUS_SOURCE` | `database` on Render, `file` elsewhere | External backup receipt or Compose status file |
| `BACKUP_STATUS_FILE` | `backups/last_backup_status.json` | Falls back to `/backups/last_backup_status.json` |

Only a subset of these are passed by the Compose files (see [08-deployment.md](08-deployment.md#environment-variables)). Others must be added to the `environment:` block or a `.env` inside the backend working directory.

## Authentication and RBAC (`core/security.py`, `core/dependencies.py`)

- `get_token_from_request` prefers an explicit bearer header, then checks the access cookie. `X-Asala-Actor` can pin a request to the expected account.
- `get_current_user_claims`: decodes the JWT (`sub`, `role`, `iat`, `exp`) without hitting the DB.
- `get_current_user` loads the account and any pending `FirstLogin` marker. Suspended and pending accounts receive 403 even with an unexpired access token.
- `require_role(*roles)` / `RoleChecker`: 403 unless the DB role is in the list. `require_admin` is `require_role(admin)`.
- `get_valid_course` returns 404 for missing or soft-deleted courses. In enforced mode, reads require an active student grant, educator ownership or administrator access. `get_valid_course_for_educator` always requires the owning educator.
- Ownership of modules/assignments is checked in the router helpers `_get_module_or_raise` and `_get_assignment_or_raise`.

Full flow and the token lifecycle: [09-security.md](09-security.md).

## Routers

| Router | Prefix | Highlights |
| :--- | :--- | :--- |
| `routers/auth.py` | `/auth` | Student registration, login (OAuth2 form), first password, refresh, logout and profile. The deprecated switch-role endpoint returns 403. |
| `routers/access.py` | `/auth/me/course-access` | Complete, account-specific course access snapshot with a revision digest |
| `routers/cohorts.py` | `/admin` | Cohort management, CSV matching, review and application of enrollment changes |
| `routers/media.py` | `/uploads` | Protected module media in enforced mode, including HEAD and range reads |
| `routers/courses.py` | `/courses` | Educator CRUD on own courses, scoped list and detail reads, owner or admin roster, soft deletion after unlinking in preparation and enforcement modes |
| `routers/modules.py` | `/courses/{course_id}/modules` | Educator CRUD; syllabus list; `POST .../{module_id}/media` multipart upload + background transcoding; delete is hard |
| `routers/assignments.py` | none (paths start `/courses/...` and `/assignments/...`) | Assignment CRUD under a course; `PUT /assignments/{aid}/submissions/{sid}/grade`; SSE `GET /assignments/my-submissions-stream` |
| `routers/sync.py` | `/sync` | Client batches and a separate paired campus relay |
| `routers/admin.py` | `/admin` | Conflicts, health, dashboard stats, user lifecycle, CSV import, audit events, guardian-consent stub |

Endpoint-by-endpoint reference: [07-api-reference.md](07-api-reference.md).

## Services

### Admin accounts and queries

`backend/app/services/admin_accounts.py` commits new users and audit records together. CSV imports validate rows, group duplicate lookups, hash passwords with up to five concurrent bcrypt operations per process and use a savepoint per accepted account. Rows containing unsupported fields or zero bytes are reported by row number. An unexpected failure rolls back the import. A custom reset requires a password. Revocation workflows lock the account before invalidating its refresh sessions.

`backend/app/crud/admin_queries.py` loads a nonempty directory page and its counts in three queries with cohorts off or four with placement enabled. User details share the same totals and limit both course and submission previews to five, including for educators. Audit labels load with their events.

#### Recovering a lost import response

`frontend/src/components/admin/BulkUserImportModal.tsx` creates a random 256-bit recovery key per upload. The import request uses a dedicated 120-second timeout. If the connection fails, keep the dialog open and retry the selected file without replacing it. The same administrator can recover the result for 15 minutes after processing finishes. Closing the dialog or reloading discards the key. If it is lost or expires, check the directory and use the account reset action for the missing credentials. Check for unsent work before resetting any account that has already been used.

`POST /admin/users/bulk-import` accepts a multipart `file` and an optional `recovery_key` of 64 lowercase hex characters. Request a new random key for each new upload. `backend/app/services/import_recovery.py` derives the import ID from the key, binds it to the administrator and file digest, and atomically commits the encrypted report, new accounts and audit record. The same key with a different file or administrator returns 409. Expired retries return 410. Legacy clients without a key receive a one-time response. Responses contain `import_id`, also recorded in audit metadata for successful imports.

### Cohort placement and reporting

`backend/app/services/cohorts.py` creates draft groups and manages changes to their members, courses and status. The [administrator API](07-api-reference.md#cohort-administration) previews the impact across all active groups. Applying a change rechecks the review token and writes the placement, audit event and retry receipt in one transaction. A transfer updates both groups. Legacy `UPDATE_ROSTER` sync events never change placement.

`backend/app/crud/enrollment.py` provides the shared grant query for course reads, student writes, registers and reporting. It counts a student once per course while retaining each qualifying cohort for display. The [readiness command](cohort-pilot.md#readiness-command) uses the same query to compare placements with an approved roster.

### `services/auth_service.py`
The login route returns `LoginResponse` from `backend/app/schemas/auth.py`. The profile comes from the same account row that passed the password and status checks. [Client compatibility](07-api-reference.md#login-response-compatibility) lets older campus deployments upgrade independently.

```mermaid
sequenceDiagram
    participant C as Browser
    participant A as Auth service
    participant D as PostgreSQL
    C->>A: POST /auth/login
    A->>D: Look up account by email
    A->>A: Verify password with bcrypt
    A->>D: Lock and reread account
    alt Password hash changed or account unavailable
        A-->>C: 401 or 403
    else Pending first login
        A-->>C: 409 PASSWORD_CHANGE_REQUIRED
        C->>A: POST /auth/first-password
        A->>D: Verify again, update hash, revoke sessions and consume marker
        A-->>C: 204, then sign in with the new password
    else Verified active account
        A->>A: Copy allowed fields into UserRead
        A->>D: Insert hashed refresh token and commit
        A-->>C: Tokens, profile and cookies
    end
```

The diagram follows a password that passed the initial check. Invalid credentials return 401 before locking. Unknown emails use a dummy bcrypt hash. The [first-login challenge](09-security.md#first-login-with-a-temporary-password) issues no session. For a completed sign-in, capturing `UserRead` before the commit avoids reloading the expired ORM row and excludes the password hash. The updated client can skip the separate profile request.

Registration commits guardian fields and the first session together. Refresh locks the account before its token row, commits revocation and replacement together, then sets cookies. Registration and refresh still return `TokenResponse`. Logout revokes the supplied refresh token and clears cookies.

### `services/sync_service.py`
The [sync service](06-sync-engine.md) checks schema versions and durable receipts, acquires PostgreSQL locks, assigns unique sequence values and commits per-item outcomes in one outer transaction.

### Curriculum and submissions

`backend/app/services/curriculum_service.py` maintains assignment mirrors and protects existing work from deletion. `backend/app/services/submission_service.py` handles student writes, stale text merges and educator grading. REST and sync use the same grade checks. The following rules apply.

- A graded quiz always stores `is_graded_assignment: true` while its assignment row exists.
- A legacy v1–v3 UPDATE for a missing item that carries a course, title, type and order is treated as a CREATE (older clients answer a rejected first create this way). A sparser UPDATE still returns retryable `missing_parent`.
- A legacy full-replacement assignment UPDATE that omits `instructionsAr` clears it. Sparse patches keep omitted fields, and an explicit `null` always clears.
- Activity for a permanently deleted module returns non-retryable `deleted_parent`.
- Ungraded conversions retire the current target by advancing `module.assessment_generation`. New answers for a replacement assessment must carry that generation in v4. Older queues default to zero, regardless of device time. Mismatches return `stale_assessment`. Check previously reused IDs before rollout, since old data lacks this history.

Submission writes lock the course and assignment before the submission. `backend/app/crud/submission_reads.py` applies the same visibility rules to metadata, batch and full reads. In `backend/app/routers/assignments.py`, `_authorized_read` loads the active account, checks its role and materialises the rows in one worker. It ends the read transaction before returning so concurrent polls can reuse the connection. See the [polling and reconnect tests](sync-resilience.md).

### `services/media_service.py`
`save_uploaded_file_chunked` (1 MB copy chunks) → `process_media_transcoding` (FastAPI `BackgroundTasks`): runs `ffmpeg -vn -acodec libmp3lame -ab 64k -ar 22050 -ac 1` with a 60 s timeout, writes `uploads/modules/{id}/audio.mp3`, generates a **placeholder** text summary string, stores `{"original", "audio", "summary"}` in `Module.media_variants`. If FFmpeg is missing or fails, it writes the bytes `AUDIO_TRACK_PLACEHOLDER` as the MP3 and still reports success. The backend Dockerfile does **not** install FFmpeg. Status: prototype (FR 4.1/4.2 partial).

### `services/campus_sync_service.py`
The campus relay selects eligible rows for one actor and sends them to `POST /sync/campus` with the paired service secret. An earlier pending submission revision holds back later changes to that answer, including another actor's grade. See [delivery order and retries](06-sync-engine.md#campus-mode-cloud-push).

| Write path | Who records the outbound change |
| --- | --- |
| Student work or educator grade through `POST /sync` | `services/sync_service.py` stores the accepted transaction and, on campus, its answer digest. |
| Direct REST grade | `routers/assignments.py` calls `services/campus_delivery.py` before committing. A failed commit rolls back the grade and its delivery record together. |
| Admin conflict resolution | `crud/admin.py` calls `services/campus_decisions.py` in the resolution transaction. The paired receiver checks the reviewer and the previous state. |

## Middleware (`core/middleware.py`)

| Middleware | Behaviour |
| :--- | :--- |
| `gzip_request_decompression_middleware` | If `Content-Encoding: gzip`, replaces the request body with the decompressed bytes. Errors are logged and the raw body is passed on |
| `security_and_logging_middleware` | Adds `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, HSTS, `Referrer-Policy`, `Permissions-Policy`; logs `[METHOD] path -> status (ms)` |
| `setup_cors` | `allow_credentials=True`, all methods and headers; only exact origins from `ALLOWED_HOSTS` |
| `GZipMiddleware` | Compresses responses ≥ 500 bytes |

## Server-Sent Events

The optional `GET /assignments/my-submissions-stream` endpoint emits grade updates and heartbeats every 15 seconds and releases its database connection between reads. The stream rechecks token expiry, account status and role before each read. The PWA uses paginated polling instead.

## Migrations

Linear Alembic history in `backend/alembic/versions/`:

| Order | Revision | Change |
| :--- | :--- | :--- |
| 1 | `16da51baf570` | Initial schema |
| 2 | `b2b899c8275e` | Indexes and optimisations |
| 3 | `c1f92e34567a` | `transactionlog.schema_version` |
| 4 | `d2e83f45678b` | `transactionlog.server_sequence` + `tx_log_server_seq` |
| 5 | `467567e12720` | Course `version`, `is_deleted` |
| 6 | `e3f94a56789c` | Guardian consent fields on user |
| 7 | `f4a05b67890d` | Admin fields (`status`, `must_change_password`) and `adminauditevent` table |
| 8 | `g5b16c78901e` | `transactionlog.action` |
| 9 | `h6c27d89012f` | Rich module fields (`title_ar`, quiz/assignment schema, media variants, ...) |
| 10 | `i7d38e90123a` | Submission ownership uniqueness, resolution metadata, feedback, attachments, module mirrors, receipt versions and unique sequences |
| 11 | `j8e49fa1234b` | Singleton external backup receipt |
| 12 | `k9f50ab2345c` | Create or adopt `refreshtoken` with existing sessions intact |
| 13 | `l0a61bc3456d` | Rejected submission receipts and the current conflict transaction ID |
| 14 | `m1b72cd4567e` | Verify adopted session storage and add import receipts |
| 15 | `m2c83de5678f` | Retain curriculum deletions and reference merged answers |
| 16 | `m3d94ef67890` | Persist campus quarantine and retry times |
| 17 | `n4ea50f78901` | Align course and assignment indexes and remove redundant identity indexes |
| 18 | `o5fb61a89012` | Check legacy session uniqueness before rotation |
| 19 | `p60c72b90123` | Track retired module assessments by generation |
| 20 | `q71d83c01234` | Identify the current answer and preserve the educator’s verdict |
| 21 | `r82e94d12345` | Store the campus answer digest with its delivery record |
| 22 | `s93fa5e23456` | Add [cohort placement](05-data-model.md#cohort-placement), operation receipts and first-login markers |

Run `alembic upgrade head` before starting the updated API even with `COHORT_MODE=off`. Protected requests check `firstlogin` in every mode. Revision `s93fa5e23456` creates empty tables and leaves existing accounts and course access unchanged. Downgrading drops all five tables, including pending challenges. Follow the [restore and rollback procedure](cohort-pilot.md#restore-and-rollback) to preserve them.

Revision `m1b72cd4567e` rejects legacy session tables if the token hash cannot hold 64 characters, timestamps are timezone-aware or extra required columns prevent inserts. Inspect and back up affected installations first. Widen short columns, convert timestamps to naive UTC while preserving their instants and review required columns before retrying the upgrade. A downgrade drops the receipt table, including any pending import results.

Upgrade receiving APIs before campus relays and v4 clients. Revision `l0a61bc3456d` refuses to downgrade a populated conflict history. Keep a verified pre-upgrade backup.

After a model change, run `alembic revision --autogenerate -m "..."`, review it and exercise the upgrade with the [PostgreSQL tests](10-testing.md). Check sequences and enum changes manually.

Run `alembic upgrade head` against the database before seeding. Alembic and the app both normalize `postgres://` URLs. On PostgreSQL, `backend/alembic/env.py` supplies temporary defaults only while upgrading from `d2e83f45678b` through `467567e12720`. Existing courses and submissions start at version 1 with `is_deleted=false`. The hook removes these defaults before the next revision.

Revision `k9f50ab2345c` checks the shape of an existing session table from an older seeder, keeps its rows and adds missing indexes. A downgrade keeps that table because earlier app versions also rely on it. Its foreign key prevents a full downgrade to an empty database. Use a verified pre-upgrade backup for a full rollback. See `backend/tests/test_auth_postgres.py` for upgrade and session tests.

## Seeding

`python -m app.scripts.seed_admin` creates one administrator. Development defaults are `admin@asalahub.org` and `AdminPassword123!`. Production requires a private `ADMIN_PASSWORD` of 12–72 UTF-8 bytes. An existing admin is left unchanged. If `ADMIN_EMAIL` belongs to a student or educator, the command stops. Choose a distinct address. See [production provisioning](08-deployment.md#2-production-on-a-single-host).
