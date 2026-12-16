# Sync recovery and grade polling

A student can go offline after the server commits but before the device receives a receipt. The device must retain the pending transaction ID and payload. A retry should recover the original receipt without changing the answer a second time.

## Run the checks

Install the [test dependencies](10-testing.md#running-the-suites) first. For the backend, use a disposable PostgreSQL 16 database whose test account can create schemas. The shared fixture in `backend/tests/test_sync_postgres.py` migrates a unique schema to Alembic head and removes it afterward. Keep campus forwarding disabled during the test.

```bash
cd backend
export ASALA_TEST_POSTGRES_URL=postgresql://localhost/asala_test
export DATABASE_URL="$ASALA_TEST_POSTGRES_URL"
export CAMPUS_MODE=false
export COHORT_MODE=off
export PYTHONPATH=.:tests
python -m pytest -q -rs tests/test_sync_resilience.py
ASALA_SYNC_LOAD=1 python -m pytest -q -rs -s tests/test_sync_resilience.py
cd ../frontend
npm test -- tests/syncReconnect.test.tsx tests/sync.test.tsx tests/session.test.ts tests/reload.test.tsx
```

## What to verify

- `frontend/tests/sync.test.tsx` exercises saved, expired and local-only sessions with the real providers. It checks that failed sign-in, a mismatched UUID and a changed password leave the queue untouched, that unused server sessions are revoked and that recovery sends the pending change once.
- `frontend/tests/session.test.ts` checks token rotation, missing credentials, rejected refresh, network failure and a late response after an account switch. `frontend/tests/reload.test.tsx` covers the embedded profile, the older server fallback, tab restoration, adoption of a session another tab rotated and suspension detection.
- `backend/tests/test_sync_resilience.py` checks authentication, suspension, mismatched account IDs and empty batches on SQLite. The PostgreSQL case runs when `ASALA_TEST_POSTGRES_URL` is set. It submits one answer per synthetic student through the FastAPI application with signed access tokens. All students use the same assignment.
- The reconnect case starts 80 concurrent requests. Setting `ASALA_SYNC_LOAD=1` raises that to 500. The HTTPX transport withholds the first completed response for three of every twenty students. The test retries exactly those 12 or 75 requests. It compares each replayed receipt with its withheld response, checks IDs and server sequences against the database, verifies each student has one version-one answer, and checks that the connection pool has no remaining checkouts.
- The metadata case always starts 80 authenticated requests to `GET /assignments/my-submissions/metadata`. All must return HTTP 200 within ten seconds and return every connection to the pool. The separate [re-audit measurements](backend-hardening.md#re-audit-fixes) also covered loopback TCP and simultaneous uploads.
- `frontend/tests/syncReconnect.test.tsx` mounts the real sync provider with fake IndexedDB, an encryption key, simulated browser connectivity and a mock API. It queues an answer offline, reconnects, loses the first reply, then disconnects again. Advancing the wall clock past retry backoff and reconnecting must send the same payload and ID automatically. A printable receipt appears only after confirmation.

## Reconnecting after a course withdrawal

The load test assumes an open catalog. To check enforced access separately, run the [cohort suites](10-testing.md#cohort-regression-suites) against disposable fixtures. `backend/tests/test_cohort_sync.py` verifies that a previously accepted answer can recover its original receipt after withdrawal. An unaccepted write after the last grant ends returns `enrollment_required`. The app retains the work on that device and stops automatic delivery for that item. After access returns, the student can [review the saved upload](sign-in-and-sync.md#if-course-access-ended-before-delivery). `frontend/tests/enrollmentRecovery.test.tsx` covers the checks before retry.

## Why the handler owns the database lookup

If authentication checks out a connection in one worker and the handler needs another worker slot to write, a reconnect burst can exhaust both pools. In a local run against the migrated test schema, all 15 available connections waited in open transactions after user lookups until a pool checkout timed out. `backend/app/routers/sync.py` verifies the token through the claims dependency and runs the active-account check and batch in the same worker. It releases any remaining transaction before returning. Background telemetry receives the actor UUID captured before commit, avoiding another implicit database read.

The same problem affected grade polling. `_authorized_read` in `backend/app/routers/assignments.py` now loads the account and materialises metadata, batch or full submission rows within one worker. Its `finally` block releases the read transaction, including when authorisation fails.

## Limits

The backend suite uses in-process ASGI transport and real PostgreSQL. Concurrency counts overlapping requests. Worker and connection pools limit simultaneous database operations. Only the metadata burst enforces a time limit. The 15% loss applies to replies after commit. Physical packet loss, a deployed browser and sustained traffic remain pilot work under [T-4 and T-5](12-roadmap-and-known-gaps.md#testing-and-nfr-proof-t).
