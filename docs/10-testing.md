# 10. Testing

## Current state (verified 14 Dec 2026)

| Suite | Command | Result |
| :--- | :--- | :--- |
| Backend | `PYTHONPATH=. pytest -q` from `backend/` | 56 ordinary tests plus 4 opt-in PostgreSQL cases. All 60 passed with PostgreSQL enabled. |
| Frontend | `npm test` from `frontend/` | 11 passed using Vitest and fake IndexedDB |
| Frontend verification | `npx tsc --noEmit --incremental false`, `npm run lint` and `npm run build` | Passed locally |

## Running the suites

Use a virtual environment. `backend/requirements.txt` constrains SQLModel, SQLAlchemy and FastAPI to compatible versions.

```bash
cd backend
pip install -r requirements.txt
PYTHONPATH=. pytest -q

# Optional. Choose a disposable PostgreSQL 16 database with permission to create schemas.
ASALA_TEST_POSTGRES_URL=postgresql://localhost/asala_test PYTHONPATH=. pytest -q
```

```bash
# From the repository root
cd frontend
npm ci
npm test
npx tsc --noEmit --incremental false
npm run lint
npm run build
```

The production build fetches Google Fonts. The non-incremental type check leaves the tracked build info alone.

## How the backend tests work

`backend/tests/conftest.py`:

- `session` fixture: fresh **in-memory SQLite** engine with `StaticPool`, `SQLModel.metadata.create_all` (Alembic is not used).
- `client` fixture: FastAPI `TestClient` with `get_session` overridden to the test session.
- `test_educator`, `test_student`, `test_admin` fixtures create users; `*_token_headers` fixtures give `Authorization: Bearer` headers built with `create_access_token`.

`backend/tests/test_sync_postgres.py` uses a real PostgreSQL database when `ASALA_TEST_POSTGRES_URL` is set. It creates a randomly named schema per case, sets the search path, applies Alembic through head and drops that schema during teardown. Other tests retain their SQLite fixtures. Without that variable, PostgreSQL cases skip.

## Test inventory

| File | Tests | What it covers |
| :--- | ---: | :--- |
| `test_auth.py` | 9 | Register, duplicate email, login ok/bad, `/me`, refresh rotation, logout revocation, expired token, switch role |
| `test_courses.py` | 5 | OpenAPI module references, Educator create, student forbidden, list, 404 |
| `test_modules.py` | 1 | Module lifecycle (create, read, update, delete) |
| `test_assignments.py` | 1 | Assignment CRUD and REST grading |
| `test_sync.py` | 9 | Empty batch, gzip body, submission create + idempotency, BR-6 clean merge, BR-6 conflict, BR-4 educator grade, student grade rejection, offline course/module authoring, student course creation rejected |
| `test_admin.py` | 3 | Admin RBAC, `/admin/health`, conflict resolution |
| `test_admin_user_management.py` | 7 | Directory, detail, password reset, suspend/reactivate, dashboard stats, create user, CSV bulk import |
| `test_media.py` | 2 | Upload RBAC, upload → transcoding pipeline (placeholder audio without FFmpeg) |
| `test_backup_health.py` | 9 | External receipt lifecycle, failed dumps, invalid sizes and times, `/healthz` with missing, fresh, stale backup status |
| `test_campus_sync.py` | 5 | Separate campus and cloud test databases, preserved actor and action, credentials, retries and receipts |
| `test_sync_integrity.py` | 5 | Assignment identity, scoped reads, two students, attachment validation, ownership, missing and stale grades, conflicts, rollback and schema compatibility |
| `test_sync_postgres.py` | 4 | Fresh and populated upgrades, duplicate detection, simultaneous replay, both orders of grade and edit, eight workers allocating 64,000 distinct sequence values |
| **Backend total** | **60** | |

## Client regressions

- `frontend/tests/sync.test.tsx` mounts real React providers and the assignment workspace with a mock transport. It verifies encrypted drafts, rollback after a failed insert, account switching, incorrect offline passwords, automatic delivery, manual retries below newer successes, a 151-item queue, health failures, receipt validation, file hashes, conflicts and refresh protection.
- `frontend/tests/session.test.ts` exercises the worker’s cache policy during an outage and a late Axios refresh during an account switch.

## Pilot smoke test

Use synthetic accounts on a disposable deployment. Author a course and assignment offline, reconnect and confirm both appear on another device. Queue student A’s answer with an attachment. Switch to B before upload and verify B cannot see or send A’s answer. Submit a different answer as B. Return to A, drop one successful HTTP response and let the retry complete. Confirm one submission per student, identical file hashes, one durable receipt per mutation and the correct grade and feedback after the next poll. Repeat through a paired campus node.

## Gaps in coverage (what to add next)

1. Run the migrated PostgreSQL cases automatically in CI and rehearse upgrades on populated databases.
2. Exercise the smoke test in a real browser with controlled packet loss and the production service worker.
3. Add registration role checks (S-1) and contract tests covering all activity types.
4. Measure performance and resilience.
   - NFR 3: Playwright timing of the language toggle to the `dir` change and layout settle.
   - NFR 4: measure `.next/static` + precached assets size in CI.
   - NFR 5: Locust or k6 with 500 concurrent `/sync` posts.
   - NFR 6: `tc netem loss 15%` (or Toxiproxy) between client and API during the E2E sync test.

## Running a single test

```bash
cd backend
PYTHONPATH=. pytest tests/test_sync.py::test_sync_three_way_merge_overlapping_conflict -vv
```
