# 10. Testing

## Current state (verified 14 Dec 2026)

| Suite | Command | Result |
| :--- | :--- | :--- |
| Backend pytest | `cd backend && PYTHONPATH=. pytest -q` | **43 passed** with `sqlmodel==0.0.24`, `sqlalchemy 2.0.x`, `fastapi 0.115.x`. **39 errors** with the latest versions that `requirements.txt` resolves to today (see below) |
| Frontend types | `cd frontend && npm ci && npx tsc --noEmit` | Clean (exit 0) |
| Frontend lint | `npm run lint` | Not part of CI |
| Frontend unit / E2E tests | none | No Jest, Vitest or Playwright setup exists |
| CI | none | No `.github/workflows` |

### The dependency drift problem

`backend/requirements.txt` has only lower bounds. With SQLAlchemy 2.1 and SQLModel ≥0.0.25:

- SQLModel rejects naive datetimes ("Datetime values must have timezone information"), and the models deliberately use naive UTC (`get_naive_utc_now`).
- `postgresql://` URLs default to the `psycopg` (v3) driver, which is not installed (only `psycopg2-binary`).

Workaround until a lock file is committed:

```bash
pip install -r requirements.txt "sqlmodel==0.0.24" "sqlalchemy<2.1" "fastapi<0.116"
```

The permanent fix (roadmap item D-1) is to pin exact versions (`pip freeze` from a known-good env, or `pip-tools`/`uv` lock).

## How the backend tests work

`backend/tests/conftest.py`:

- `session` fixture: fresh **in-memory SQLite** engine with `StaticPool`, `SQLModel.metadata.create_all` (Alembic is not used).
- `client` fixture: FastAPI `TestClient` with `get_session` overridden to the test session.
- `test_educator`, `test_student`, `test_admin` fixtures create users; `*_token_headers` fixtures give `Authorization: Bearer` headers built with `create_access_token`.

Because tests run on SQLite, they do **not** exercise: Postgres sequences (`ServerSequenceGenerator` uses the SQLite fallback), foreign-key enforcement (SQLite FKs are off by default), JSON column behaviour differences, or migrations.

## Test inventory

| File | Tests | What it covers |
| :--- | ---: | :--- |
| `test_auth.py` | 9 | Register, duplicate email, login ok/bad, `/me`, refresh rotation, logout revocation, expired token, switch role |
| `test_courses.py` | 4 | Educator create, student forbidden, list, 404 |
| `test_modules.py` | 1 | Module lifecycle (create, read, update, delete) |
| `test_assignments.py` | 1 | Assignment CRUD and REST grading |
| `test_sync.py` | 9 | Empty batch, gzip body, submission create + idempotency, BR-6 clean merge, BR-6 conflict, BR-4 educator grade, student grade rejection, offline course/module authoring, student course creation rejected |
| `test_admin.py` | 3 | Admin RBAC, `/admin/health`, conflict resolution |
| `test_admin_user_management.py` | 7 | Directory, detail, password reset, suspend/reactivate, dashboard stats, create user, CSV bulk import |
| `test_media.py` | 2 | Upload RBAC, upload → transcoding pipeline (placeholder audio without FFmpeg) |
| `test_backup_health.py` | 3 | `/healthz` with missing, fresh, stale backup status |
| `test_campus_sync.py` | 4 | Unsynced log query, push success, retry on network failure, end-to-end against the cloud router |
| **Total** | **43** | |

(`conftest.py` also has three fixture functions whose names start with `test_`; they are fixtures, not tests, which is why some counts say 46.)

## Gaps in coverage (what to add next)

1. **Postgres integration job**: run the suite against a `postgres:16` service with `alembic upgrade head` instead of `create_all`. Would have caught G-7 (FK) and validates the sequence allocator.
2. **Contract tests for the real frontend payloads**: replay the exact `transactionLogs` shapes produced by `AssignmentWorkspace`, `ModuleViewerModal`, `CourseBuilder`, `GradeBook`, `CohortRoster` through `/sync` (would have caught G-6, G-8).
3. **Ownership tests on `/sync`** (S-6) and registration role (S-1).
4. **Frontend unit tests** (Vitest + `fake-indexeddb`) for `SyncContext` backoff and state transitions, `crypto.ts` round trip, `compress.ts` round trip, mappers.
5. **E2E** (Playwright, which is pre-installed in agent containers): log in, go offline (`context.setOffline(true)`), submit an assignment, go online, assert the server has it.
6. **NFR verification**:
   - NFR 3: Playwright timing of the language toggle to the `dir` change and layout settle.
   - NFR 4: measure `.next/static` + precached assets size in CI.
   - NFR 5: Locust or k6 with 500 concurrent `/sync` posts.
   - NFR 6: `tc netem loss 15%` (or Toxiproxy) between client and API during the E2E sync test.

## Running a single test

```bash
cd backend
PYTHONPATH=. pytest tests/test_sync.py::test_sync_three_way_merge_overlapping_conflict -vv
```
