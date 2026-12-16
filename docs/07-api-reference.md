# 07. API Reference

Base URL: the backend origin, e.g. `http://localhost:8000`. **There is no `/api/v1` prefix**; paths below are exact. Interactive docs: `/docs` (Swagger) and `/redoc`, generated from the code and always authoritative.

Use `Authorization: Bearer <access_token>` or an HttpOnly access cookie. The explicit bearer takes precedence. An optional `X-Asala-Actor` header must match the authenticated user. Access tokens last 15 minutes. Rotate with `POST /auth/refresh`.

**Errors:** JSON `{"detail": "message"}`; validation errors are FastAPI's 422 array format. Common codes: 401 missing/expired token, 403 role or ownership, 404 not found (also for soft-deleted courses), 409 duplicate email.

Legend for "Who": `any` = any authenticated user, `public` = no auth, `edu-owner` = educator who owns the parent course.

The generated schema at `GET /openapi.json` includes `CourseReadWithModules.modules` as an array of `ModuleRead`. Swagger UI is at `/docs`.

## System

| Method | Path | Who | Description |
| :--- | :--- | :--- | :--- |
| GET | `/health` | public | Liveness: `{"status": "ok"}`. Used by the client sync preflight |
| GET | `/healthz` | public | Database readiness. Returns 503 for a disconnected database. Check `last_backup.stale` separately even on HTTP 200. |
| GET, HEAD | `/uploads/...` | public in `off` and `prepare` | Static media files in open catalog modes |
| GET, HEAD | `/uploads/modules/{module_id}/{filename}` | authenticated course access in `enforce` | Only `original.ext` and `audio.mp3` for an existing module. Range requests are supported. Responses are private and marked `no-store`. |

`last_backup.status` reports `ok`, `stale`, `missing`, `invalid`, `failed`, `unverified` or `error`. A valid report includes `timestamp`, `age_hours` and `size_bytes`. Database receipts also include `source` set to `database`. See [backup monitoring](08-deployment.md#backups-and-health).

## Auth (`backend/app/routers/auth.py`)

| Method | Path | Who | Body | Response |
| :--- | :--- | :--- | :--- | :--- |
| POST | `/auth/register` | public | `UserRegister {full_name, email, password, role=student, preferred_language="en", requires_guardian_consent=false, guardian_email?}` | 201 token pair and cookies. Non-student roles or passwords over 72 UTF-8 bytes return 422. |
| POST | `/auth/login` | public | form-urlencoded `username` (email), `password` | `LoginResponse` (token fields plus `user: UserRead`) + cookies. 401 bad credentials, 403 suspended, 409 `PASSWORD_CHANGE_REQUIRED` with no session for a pending [first sign-in](#first-sign-in-for-issued-accounts) |
| POST | `/auth/first-password` | active account with pending first sign-in and valid temporary password | JSON `{email, temporary_password, new_password}` | 204 with no session. 401 invalid or consumed credentials, 403 suspended, 422 invalid or unchanged password |
| POST | `/auth/refresh` | public | optional `{refresh_token}`; else `refresh_token` cookie | New token pair; old refresh token revoked. 401 if missing/expired/revoked |
| POST | `/auth/logout` | public | optional `{refresh_token}` | Revokes the refresh token, clears cookies |
| GET | `/auth/me` | any | | `UserRead {id, full_name, email, role, status, must_change_password, preferred_language, requires_guardian_consent, guardian_email, created_at, updated_at}` |
| GET | `/auth/me/course-access` | student or educator | | Complete [course access snapshot](#course-access) for the current account |
| POST | `/auth/switch-role` | authenticated | `{role}` | Deprecated. Rejects role changes with 403. |

### Login response compatibility

Submit the email as `username` and the password as `password` using `application/x-www-form-urlencoded`. A successful response has the following shape. This example abbreviates the profile and replaces both secrets.

```json
{
  "access_token": "<redacted>",
  "refresh_token": "<redacted>",
  "token_type": "bearer",
  "user": {
    "id": "4274e131-7bb9-42cc-a98c-b328e448584f",
    "email": "student@example.org",
    "full_name": "Example Student",
    "role": "student",
    "status": "active",
    "preferred_language": "ar"
  }
}
```

| Client and server | Profile source |
| --- | --- |
| Updated client and server | Use `user` from the login response. An account without a pending password change needs one sign-in request. |
| Updated client and older server | If `user` is absent, send the new bearer token to `GET /auth/me`. |
| Older client and updated server | Existing top-level token fields and `GET /auth/me` remain available. Upgrade the client to complete a first-password challenge. |

The profile matches the `UserRead` returned by `GET /auth/me`. Registration and refresh keep their token-only response bodies. Avoid logging passwords, response bodies, cookies or authorization headers. See the [login sequence](09-security.md#online-login-and-token-rotation) and [request-count checks](10-testing.md#login-and-reconnect-checks).

### First sign-in for issued accounts

New administrator-issued students and educators in preparation or enforcement mode must set a personal password. After valid temporary credentials, `POST /auth/login` returns 409 with `PASSWORD_CHANGE_REQUIRED` and no session. `POST /auth/first-password` accepts `email`, `temporary_password` and `new_password`. A successful change returns 204. Sign in with the personal password to obtain a session. The marker survives a mode change until it is consumed. Existing accounts, public student signup and later password resets have separate semantics. A public student account starts without any grant in enforced mode.

## Course access

`GET /auth/me/course-access` returns `actor_id`, `mode`, `complete: true`, a content digest `revision` and `courses`. In `off` and `prepare`, `courses: []` means the catalog stays open. In `enforce`, students receive their granted courses with all qualifying cohorts. Educators receive their own courses with `cohorts: []`. Only a verified empty course list in `enforce` means the account has no available courses. Keep the last verified snapshot if a request fails.

`backend/app/routers/access.py` computes the SHA-256 hex digest of compact UTF-8 JSON for `[actor_id, mode, courses]`, with each course ordered as `id, educator_name, cohorts` and each source as `id, name`. Preserve the returned order and Unicode characters when verifying.

For the course, module and assignment tables below, **any** means any active signed-in user in open catalog mode. With `COHORT_MODE=enforce`, students need an active grant, educators have their own courses and administrators retain administrative reads. This applies to direct detail links as well as paginated reads. In `prepare` and `enforce`, unlink the course from every cohort before deletion. The existing paths under `/uploads/modules/{module_id}/` require authenticated course access in enforced mode. Private external links must be protected by their provider.

## Courses (`routers/courses.py`)

| Method | Path | Who | Body / query | Response |
| :--- | :--- | :--- | :--- | :--- |
| POST | `/courses/` | educator | `CourseCreate {title (1-200), description (≤2000)}` | 201 `CourseRead` |
| GET | `/courses/` | any | `skip=0`, `limit=100`, `educator_id?` | `CourseRead[]` (not deleted, newest first) |
| GET | `/courses/{course_id}/roster` | owner or admin | `skip=0`, `limit=100` (1–100), optional `cohort_id` and `search` | [Course roster](#course-roster) |
| GET | `/courses/{course_id}` | any | | `CourseReadWithModules` (includes full `ModuleRead[]`) |
| PUT | `/courses/{course_id}` | edu-owner | `CourseUpdate {title?, description?}` | `CourseRead` |
| DELETE | `/courses/{course_id}` | edu-owner | | 204 soft delete. In `prepare` or `enforce`, 409 while any cohort link is enabled. See [unlinking a course](cohorts.md#unlinking-a-course-before-deletion). |

`CourseRead`: `{id, title, description, educator_id, created_at, updated_at}`.

## Modules (`routers/modules.py`)

| Method | Path | Who | Body | Response |
| :--- | :--- | :--- | :--- | :--- |
| POST | `/courses/{course_id}/modules` | edu-owner | `ModuleCreate` | 201 `ModuleRead` |
| GET | `/courses/{course_id}/modules` | any | `skip=0`, `limit=100` (1–100) | `ModuleSyllabusRead[]` ordered by `order_index`, then ID. Omits lesson content, schema JSON and media fields. |
| GET | `/courses/{course_id}/modules/full` | any | `skip=0` | Up to 100 `ModuleRead` entries including content, assignment and quiz schemas |
| GET | `/courses/{course_id}/modules/{module_id}` | any | | `ModuleRead` |
| PUT | `/courses/{course_id}/modules/{module_id}` | edu-owner | `ModuleUpdate` (all optional) | `ModuleRead` |
| DELETE | `/courses/{course_id}/modules/{module_id}` | edu-owner | | 204 for an unused module and its mirror. 409 if a submission exists. |
| POST | `/courses/{course_id}/modules/{module_id}/media` | edu-owner | multipart `file` | 202 `{status: "processing", message, module_id, original_filename}`; background job fills `media_variants` |

`ModuleCreate`: `title`, `title_ar?`, `content_type` (`text|reading|audio|video|quiz|assignment|pdf`), `content=""`, `order_index ≥ 0`, `duration_minutes=15`, `points=100`, `due_date?`, `media_url?`, `video_offline_text?`, `quiz_schema? {questions[{id, type, prompt, prompt_ar?, options?[{id, text, text_ar?, is_correct}], correct_answer?, points, explanation?}], passing_score_percentage=70, time_limit_minutes?, allow_retries=true, is_graded_assignment=false}`, `assignment_schema? {instructions, instructions_ar?, submission_method? (online_text|file_upload|graded_quiz), allowed_file_types?, max_file_size_mb=10, rubric_criteria?}`.

`ModuleRead` adds `id`, `course_id`, `assessment_generation`, `media_variants {original, audio, summary}` and timestamps.

The curriculum service in `backend/app/services/curriculum_service.py` shares module and assignment writes between REST and offline sync. Both accept snake case and camel case in quiz and assignment schemas. Assignment modules and graded quizzes have an assignment with the same ID. Updating either side keeps the title, instructions and due date aligned. When both content and assignment instructions are supplied, the instructions take precedence. Converting to ungraded content removes an unused mirror. Existing submissions block removal or conversion with HTTP 409 or a rejected sync item. REST-only assignments can remain standalone.

A deleted course hides its child module and assignment endpoints, including direct lookups and media uploads. Both REST and offline course edits advance the stored course version.

On module updates, a supplied quiz or assignment schema patches existing fields. Sending a list replaces that list. For example, changing only `quizSchema.timeLimitMinutes` keeps questions, retry settings and the grading target. To ungrade a quiz, set `isGradedAssignment` to `false` explicitly. Clearing the schema of a graded quiz returns 409. Renaming an assignment preserves instructions held only in its module.

Migration `m2c83de5678f` records deleted curriculum IDs in `curriculumdeletion`, including recoverable IDs from earlier accepted authoring transactions. A removed ID cannot be created again. Stale authoring requests and offline answers to removed assignments receive the permanent `deleted_parent` code. Updates to unknown targets never create them. An unknown parent can still arrive through sync, so `missing_parent` remains retryable. Older REST-only deletions with no surviving record cannot be distinguished from a delayed upload.

## Assignments and grading (`routers/assignments.py`)

| Method | Path | Who | Body | Response |
| :--- | :--- | :--- | :--- | :--- |
| POST | `/courses/{course_id}/assignments` | edu-owner | `AssignmentCreate {title, description="", due_date}` | 201 `AssignmentRead` |
| GET | `/courses/{course_id}/assignments` | any | `skip`, `limit` | `AssignmentRead[]` |
| GET | `/courses/{course_id}/assignments/{assignment_id}` | any | | `AssignmentRead` |
| PUT | `/courses/{course_id}/assignments/{assignment_id}` | edu-owner | `AssignmentUpdate` | `AssignmentRead` |
| DELETE | `/courses/{course_id}/assignments/{assignment_id}` | edu-owner | | 204 for an unused assignment and its mirror. 409 if a submission exists. |
| PUT | `/assignments/{assignment_id}/submissions/{submission_id}/grade` | edu-owner | `{grade, version=1, feedback?, grade_status="graded"\|"needs_revision"}` | Persists grade, status and feedback and advances the submission version. HTTP 409 if the reviewed version changed or a conflict is open. |
| GET | `/assignments/my-submissions` | student or educator | `skip=0` | Up to 50 submissions belonging to the student or the educator’s courses, each with `grade_status` (`pending`, `graded` or `needs_revision`) and `answer_sequence` |
| GET | `/assignments/my-submissions/metadata` | student or educator | `skip=0` | Up to 200 visible rows with `id`, `version`, `updated_at`, `sync_status`, `student_name` and `assignment_title` |
| GET | `/assignments/my-submissions/batch` | student or educator | Repeat the `ids` query parameter with 1 to 10 UUIDs | Visible `SubmissionRead[]` for the requested IDs |
| GET | `/assignments/my-submissions-stream` | student | | `text/event-stream`: `grade_update` events with `[{id, grade, updated_at}]` and `heartbeat` every 15 s |

Create submissions through `POST /sync`. The initial list, metadata and batch endpoints all order by submission ID and exclude deleted submissions and courses. Each batch checks visibility again and omits missing or inaccessible IDs. See `backend/app/crud/submission_reads.py`.

`SubmissionRead` includes `id`, `assignment_id`, `assessment_generation`, `student_id`, `grade_status`, `answer_sequence`, `content`, `submitted_at`, `sync_status`, `grade`, `feedback`, `attachments`, `student_name`, `assignment_title`, `version`, `is_deleted`, `created_at` and `updated_at`.

## Sync (`routers/sync.py`)

| Method | Path | Who | Body | Response |
| :--- | :--- | :--- | :--- | :--- |
| POST | `/sync` | active account | `actor_id` and up to 50 transactions, optionally gzip | `SyncBatchResponse` with individual receipts or rejection codes |
| POST | `/sync/campus` | paired campus secret | Required `actor_id` and transactions for one active student or educator | Campus submission receipts echo the verified `reviewed_answer` digest. A grade without proof requires manual review. Disabled on campus receivers and when the secret is unset. |

See the [sync contract and examples](06-sync-engine.md#wire-contract-backendappschemassyncpy).

Read each result by `transaction_id`, even on HTTP 200. The client uses the result's `retryable` flag. Keep the original transaction ID for a retry. A corrected write needs a new ID.

| Result code | What to do |
| --- | --- |
| `missing_parent`, `missing_submission` | Retry only when `retryable` is true. A prerequisite may still be uploading. |
| `enrollment_required` | Stop automatic retries. Keep the encrypted work for review after access returns. An identical replay of a previously accepted transaction can still recover its original receipt after withdrawal. |
| `deleted_parent`, `stale_assessment` | Keep the original work for review. Refresh the module before starting work on a replacement task. |
| `version_conflict`, `graded` | Check the current work and any stored candidate. Student writes cannot replace a scored answer. |
| `stale_grade`, `stale_delete` | Fetch the latest submission and review it before issuing another grade or delete. |
| `unverified_grade`, `diverged` | On the paired relay, compare the reviewed work at both sites before [reconciling delivery](05-data-model.md#campus-decisions-and-failed-delivery). |

Only the paired relay may supply the transaction's top-level `reviewed_answer` digest. A browser sending it to `POST /sync` receives a `forbidden` result. Admin decisions use a separate paired-only `campus_resolution` event.

Each new mutation must match its entity. An unrelated action returns `unsupported_action` without creating an accepted receipt. The supported actions in `backend/app/services/sync_service.py` are listed below.

| Entity | Actions |
| --- | --- |
| `course` | `CREATE_COURSE`, `UPDATE_COURSE`, `CREATE`, `UPDATE`. Offline course creation uses `UPDATE_COURSE`. |
| `module` | `CREATE_MODULE`, `UPDATE_MODULE`, `CREATE`, `UPDATE`, legacy `COMPLETE_MODULE` |
| `assignment` | `CREATE_ASSIGNMENT`, `UPDATE_ASSIGNMENT`, `CREATE`, `UPDATE` |
| `submission` | `CREATE_SUBMISSION`, `GRADE_ASSIGNMENT`, `CREATE`, `UPDATE`, `DELETE`. Only v1/v2 also accept a grade through `UPDATE`. |
| `module_progress` | `COMPLETE_MODULE` |
| `quiz_attempt` | `SUBMIT_ASSIGNMENT` |
| `cohort_enrollment` | `UPDATE_ROSTER` records a legacy course-owner event only. Use [cohort administration](#cohort-administration) to change placement. |

Use version 0 for new answers. A module with a nonzero `assessment_generation` requires the same value in a v4 answer. The original target uses generation zero and still accepts v3. On an existing submission, legacy v1 creates and version-1 browser v2 creates with an attachment list (including an empty list) require review. A v2 create missing its version also requires review. The older bare v2 API shape with an explicit version and no attachment list retains edit semantics. Never use that shape to submit an independent draft.

If the server merges an answer, `backend/app/services/submission_service.py` remembers the contributing receipt. An immediate edit that claims the merged revision and drops server-added lines returns `version_conflict`. This preserves both candidates even for clients that have not refreshed. PostgreSQL batches reserve parent rows by UUID before child writes, with courses first, then modules and assignments. REST authoring takes the same course lock before changing a child.

## Admin (`routers/admin.py`)

All require role `admin` unless noted.

| Method | Path | Body / query | Response |
| :--- | :--- | :--- | :--- |
| GET | `/admin/conflicts` | `skip`, `limit` | Unresolved conflicts with student, assignment, `conflict_transaction_id` and stored `conflict_payload` |
| POST | `/admin/conflicts/{submission_id}/resolve` | `{conflict_transaction_id, strategy: keep_server\|accept_client\|manual_merge, content?, grade?, feedback?, grade_status?, resolution_note?}` | `ConflictSubmissionRead` on success. A changed answer clears the old grade, status and feedback unless `grade` is supplied. Echo the ID you reviewed. A mismatch returns 409. Only pre-migration candidates can omit the ID. Returns 400 if there is no unresolved conflict. |
| GET | `/admin/health` | | `{status, database, total_transaction_logs, unresolved_conflicts, max_server_sequence, users_count{role: n}}` |
| GET | `/admin/dashboard-stats` | | `{cohort_mode, total_students, total_educators, active_accounts, suspended_accounts, placed_students, unplaced_students, suspended_students, unresolved_conflicts, pending_sync_items, recent_audit_events[]}` |
| POST | `/admin/users` | `{full_name, email, role=student, preferred_language, mode: generate\|custom, custom_password?}` | 201 `{user, temporary_password, message}`. Sets `must_change_password` and records `account_created`. |
| POST | `/admin/users/bulk-import` | Multipart `file` (CSV with `full_name`, `email`, optional `role`, `preferred_language`/`language`) and optional `recovery_key` | `{import_id, total_rows, success_count, skipped_count, created_users[{..., temporary_password, credential_invalidated}], errors[{row_number, email, reason}], message}`. Audit event `bulk_accounts_created`. |
| GET | `/admin/users` | `skip`, `limit`, `role?`, `status?`, `search?` | `AdminUserRead[]` with `cohort_mode`, `course_count`, `submission_count`, `pending_sync_count` |
| GET | `/admin/users/{user_id}` | | `AdminUserDetail` (+ `courses`, `recent_submissions`, `active_session_count`) |
| POST | `/admin/users/{user_id}/reset-password` | `{mode: generate\|custom, custom_password?}` | `{success, temporary_password?, message}`. Custom mode requires a password. Revokes sessions and records `password_reset`. |
| POST | `/admin/users/{user_id}/suspend` | | `{success, had_unsynced_work, message}`; revokes sessions; audit `account_suspended` |
| POST | `/admin/users/{user_id}/reactivate` | | `{status: "active", message}`; audit `account_reactivated` |
| POST | `/admin/users/{user_id}/force-logout` | | `{status: "logged_out", message}`; audit `force_logout` |
| GET | `/admin/audit-events` | `limit=50` | `AuditEventRead[]` newest first |
| POST | `/admin/consent/guardian-notify` | **educator** role; `{student_id, guardian_email, consent_notes?}` | Logs only, no email is sent (stub) |

For [import recovery](04-backend.md#recovering-a-lost-import-response), supply 64 random lowercase hex characters and retry with the same file, key and admin within 15 minutes. Mismatches return 409 and expired results return 410. A password changed after import comes back as an empty string with `credential_invalidated: true`. The account keeps its current password.

The client prompts for elevated admin re-authentication. The server checks the admin role without an additional re-authentication step.

## Adding an endpoint

1. Pydantic schemas in `backend/app/schemas/<area>.py` (separate `Create`, `Update`, `Read`).
2. Data access in `backend/app/crud/<area>.py`, business logic in `services/` if multi-step.
3. Route in `backend/app/routers/<area>.py` with an explicit `response_model`, `status_code` and a guard (`require_role`, `get_valid_course_for_educator`, `require_admin`).
4. Tests in `backend/tests/test_<area>.py` using the fixtures in `conftest.py`.
5. Update this file and, if the frontend uses it, the DTO types in `frontend/src/types/api.ts` and the mapper in `frontend/src/lib/mappers.ts`.

## Cohort administration

The routes in `backend/app/routers/cohorts.py` require an administrator. `GET /admin/cohort-mode` returns `{"mode":"off"}` by default. In `off` the remaining cohort administration routes return 404. In `prepare`, administrators can review and store placements while students retain catalog access. The UI is in `frontend/src/components/admin/CohortManagement.tsx`. List endpoints take `skip=0` and `limit=100` (1–100).

| Method and path | Purpose |
| --- | --- |
| GET and POST `/admin/cohorts` | List or create drafts. Supply name, unique code, term and optional program. |
| GET and PATCH `/admin/cohorts/{id}` | Read details or replace those four fields with the reviewed revision. |
| GET `/admin/cohorts/{id}/members` and `/admin/cohorts/{id}/courses` | All membership statuses and enabled course links. |
| GET `/admin/cohort-courses` | Available courses with educator name. Optional `search`. |
| POST `/admin/cohorts/{id}/members/preview-import` | Send multipart `file` with a UTF-8 CSV, unique headers including `email`, at most 2 MiB and 5,000 data rows. Returns `matched` students and `errors` with a reason and row number starting at 1 for the first data row. No account or membership changes. |
| POST `/admin/cohort-changes/preview` | Submit a `CohortChange` from `backend/app/schemas/cohorts.py`. Returns `gained`, `lost`, `retained`, `unplaced`, per-student impact in `students` and a `review_token`. |
| POST `/admin/cohort-changes/apply` | Submit `{change, operation_id, review_token}`. Returns the four counts, source `cohort_id` and its updated `revision`. |

CSV matching returns `missing`, `ambiguous`, `duplicate`, `suspended`, `role` or `existing` for skipped rows. Review the matches before passing their IDs as `member_ids` to the change preview. Use [bulk account import](#admin-routersadminpy) separately for new accounts.

### Assign multiple courses to one cohort

Fetch the current cohort revision and select course UUIDs from `GET /admin/cohort-courses`. Send the following shape directly to `POST /admin/cohort-changes/preview`, replacing the sample values.

```json
{
  "cohort_id": "4e7a1970-c355-439d-a077-15ebe3078d14",
  "revision": 3,
  "enable_courses": [
    "2c58cfb2-23f8-47ae-a579-15fd58199551",
    "6cc0dbdd-b540-4483-8960-4a21c3570022"
  ]
}
```

Review the affected students. `gained`, `lost` and `retained` count distinct student and course pairs across all cohorts. `unplaced` counts affected active students left with no course. A draft grants no access until activated.

For `POST /admin/cohort-changes/apply`, put the exact preview request under `change`, copy the returned `review_token` and generate a fresh UUID for `operation_id`. If the response is lost, retry the identical body as the same administrator to recover the result. HTTP 409 indicates a stale review or a conflicting operation ID. Reload the cohort, preview again and use a new operation ID for a new decision.

Each course list (`enable_courses` or `disable_courses`) accepts up to 500 distinct UUIDs. A course cannot appear in both lists. Submit up to 5,000 distinct student UUIDs in `member_ids` with `member_status` set to `active` (default), `suspended`, `completed` or `withdrawn`. A transfer uses `member_ids` and `transfer_to` between two active groups in a separate change. Setting `status` to `active` requires active students and available courses. Only an archived group may return to `draft`.

## Course roster

`GET /courses/{course_id}/roster` takes an authenticated course owner or administrator. In `off` mode it returns 404. In both `prepare` and `enforce` it reports distinct active learners in this course even before their first submission. Search matches student names and email addresses within that scope. A cohort filter restricts the students while retaining their other active sources for this course.

The response includes `course_id`, `revision`, filtered `total`, active linked `cohorts` with IDs, names, codes and terms, and a page of `students` with `student_id`, `full_name`, `email` and `cohort_ids`. The revision tracks displayed fields and grant paths. Restart pagination if it changes. A disabled register returns 404 with `code=ROSTER_DISABLED`. A deleted course returns a plain 404. See `backend/app/crud/enrollment.py` and `backend/app/schemas/courses.py`.

In preparation and enforcement modes, the admin directory and user detail return the student's distinct assigned `course_count`. User detail also returns up to five course previews with source cohorts. Preparation mode previews placement while the catalog is open. The dashboard separates placed and unplaced active learners from suspended learners. In `off`, students retain the catalog count and the dashboard returns zero for both placement figures. Hide those figures in that mode.
