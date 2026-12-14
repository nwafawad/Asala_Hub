# Sync recovery after a lost reply

A student can go offline after the server commits but before the device receives a receipt. The device must retain the pending transaction ID and payload. A retry should recover the original receipt without changing the answer a second time.

## Run the checks

Install the [test dependencies](10-testing.md#running-the-suites) first. For the backend, use a disposable PostgreSQL 16 database whose test account can create schemas. The shared fixture in `backend/tests/test_sync_postgres.py` migrates a unique schema to Alembic head and removes it afterward. Keep campus forwarding disabled during the test.

```bash
cd backend
export ASALA_TEST_POSTGRES_URL=postgresql://localhost/asala_test
export CAMPUS_MODE=false
PYTHONPATH=. python -m pytest -q tests/test_sync_resilience.py
ASALA_SYNC_LOAD=1 PYTHONPATH=. python -m pytest -q -s tests/test_sync_resilience.py
cd ../frontend
npm test -- tests/syncReconnect.test.tsx
```

## What to verify

- `backend/tests/test_sync_resilience.py` checks authentication, suspension, mismatched account IDs and empty batches on SQLite. The PostgreSQL case runs when `ASALA_TEST_POSTGRES_URL` is set. It submits one answer per synthetic student through the FastAPI application with signed access tokens. All students use the same assignment.
- The default run starts 80 concurrent requests. Setting `ASALA_SYNC_LOAD=1` raises that to 500. The HTTPX transport withholds the first completed response for three of every twenty students. The test retries exactly those 12 or 75 requests. It compares each replayed receipt with its withheld response, checks IDs and server sequences against the database, verifies each student has one version-one answer, and checks that the connection pool has no remaining checkouts.
- `frontend/tests/syncReconnect.test.tsx` mounts the real sync provider with fake IndexedDB, an encryption key, simulated browser connectivity and a mock API. It queues an answer offline, reconnects, loses the first reply, then disconnects again. Advancing the wall clock past retry backoff and reconnecting must send the same payload and ID automatically. A printable receipt appears only after confirmation.

## Why the handler owns the database lookup

If authentication checks out a connection in one worker and the handler needs another worker slot to write, a reconnect burst can exhaust both pools. In a local run against the migrated test schema, all 15 available connections waited in open transactions after user lookups until a pool checkout timed out. `backend/app/routers/sync.py` verifies the token through the claims dependency and runs the active-account check and batch in the same worker. It releases any remaining transaction before returning. Background telemetry receives the actor UUID captured before commit, avoiding another implicit database read.

## Limits

The backend uses an in-process ASGI transport and real PostgreSQL. Its concurrency count measures overlapping HTTP requests, with database work limited by the worker and connection pools. Timings are diagnostic and have no pass threshold. The 15% loss applies to complete replies after commit. Testing packet loss, a browser connected to a deployed server, and sustained production traffic remains separate pilot work under [T-4 and T-5](12-roadmap-and-known-gaps.md#testing-and-nfr-proof-t).
