# 10. Testing

## Test results

The [single-server rehearsal](cohort-rehearsal.md) used synthetic accounts and a disposable database. The build result is from the 16 December 2026 cohort rehearsal. The backend result includes the cohort membership fixes on 21 December. The frontend checks on 22 December cover the offline catalog, cohort membership and password recovery changes together. For the earlier hardening release at `4410c9b`, see the [archived verification record](backend-hardening.md#verification-at-merge).

| Suite | Command | Result |
| :--- | :--- | :--- |
| Backend | `python -m pytest -q -rs` from `backend/` with the full environment below | 257 passed, including migrated PostgreSQL tests and a separate restore rehearsal. |
| Frontend | `npm test` from `frontend/` | 273 passed in 24 files. |
| TypeScript | `npx tsc --noEmit --incremental false` | Passed. |
| Lint | `npm run lint` | Passed with a known TypeScript coverage gap (P-17). |
| Production build | `npm run build` | Passed. |

The [cohort regression suites](#cohort-regression-suites) exercise all three modes using isolated fixtures. Keep the test environment in `off` for the rest of the suite. A successful rehearsal does not verify the institution's roster, hosted latency or physical devices.

[Regression CI](../.github/workflows/regression.yml) runs on pull requests and pushes to main. The backend job supplies PostgreSQL 16 and its local restore tools. The frontend job runs a clean install, Vitest, TypeScript, lint and a production build. See [reconnect and load tests](sync-resilience.md) for the optional 500-request run.

## Running the suites

Use a Python 3.11 virtual environment and Node 22 to match CI. The backend's quick run can skip migration and locking tests. Check the skip summary before comparing totals.

```bash
cd backend
pip install -r requirements.txt
PYTHONPATH=.:tests python -m pytest -q -rs
```

For the full backend run, stay in `backend/`. Use a disposable PostgreSQL 16 database with permission to create schemas. The example assumes an existing local test database named `asala_test`. Run as a non-root user with `initdb`, `pg_ctl`, `psql`, `pg_dump`, Bash and gzip on `PATH` for the restore rehearsal.

```bash
export ASALA_TEST_POSTGRES_URL=postgresql://localhost/asala_test
export DATABASE_URL="$ASALA_TEST_POSTGRES_URL"
export CAMPUS_MODE=false
export COHORT_MODE=off
export PYTHONPATH=.:tests
python -m pytest -q -rs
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

To check lint coverage, run `./node_modules/.bin/eslint --print-config src/components/HomeContent.tsx` from `frontend/`. A result of `undefined` means that the source file has no applicable rules.

## How the backend tests work

`backend/tests/conftest.py`:

- `session` fixture: fresh **in-memory SQLite** engine with `StaticPool`, `SQLModel.metadata.create_all` (Alembic is not used).
- `client` fixture: FastAPI `TestClient` with `get_session` overridden to the test session.
- `test_educator`, `test_student`, `test_admin` fixtures create users; `*_token_headers` fixtures give `Authorization: Bearer` headers built with `create_access_token`.

`backend/tests/test_sync_postgres.py` uses a real PostgreSQL database when `ASALA_TEST_POSTGRES_URL` is set. It creates a randomly named schema per case, sets the search path, applies Alembic through head and drops that schema during teardown. The same fixture runs the authentication and submission lock suites. These tests skip without the variable. Separately, `backend/tests/test_restore.py` starts its own PostgreSQL cluster. It requires local server and client binaries on PATH, Bash, gzip and a non-root POSIX user.

## Test inventory

| File | Tests | What it covers |
| :--- | ---: | :--- |
| `test_auth.py` | 18 | Register, duplicate email, login ok/bad, `/me`, refresh rotation, logout revocation, expired tokens, role restrictions, suspension and password byte limits |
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
| `test_sync_postgres.py` | 6 | Fresh and populated upgrades, duplicate detection, competing first writes, simultaneous replay, both orders of grade and edit, eight workers allocating 64,000 distinct sequence values |
| `test_admin_workflows.py` | 7 | Provisioning rollback, CSV validation, search and directory query budget |
| `test_auth_postgres.py` | 11 | Migration-only authentication, populated upgrades, rollback and concurrent rotation |
| `test_batch_efficiency.py` | 3 | Activity query counts and campus worker coordination |
| `test_curriculum.py` | 16 | Graded quizzes, mirrored writes, deletion safeguards and syllabus pagination |
| `test_restore.py` | 1 | Staged restores and recovery from invalid dumps |
| `test_submission_locks_postgres.py` | 5 | Concurrent authoring and grading against edits, deletions and competing grades |
| `test_submission_polling.py` | 3 | Scoped metadata and batch reads, projections and pagination |
| `test_submission_revisions.py` | 16 | Create-only writes, conflict replay, stale decisions and grading parity |
| `test_campus_decisions.py` | 8 | Paired decisions, concurrent writers, grade delivery, divergent answers, rollback and retry ordering |
| `test_deployment.py` | 11 | Production defaults, seeding and exact CORS origins |
| `test_import_postgres.py` | 1 | Concurrent import retries with invalid rows |
| `test_import_recovery.py` | 1 | Admin and file binding, encryption and expiry |
| `test_sync_resilience.py` | 3 | Account checks, pool release, metadata bursts and lost responses |
| `test_answer_lineage.py` | 16 | Reviewed deletes, grade status, replacement and rapid corrections |
| `test_account_hardening.py` | 6 | Import replay after password changes, seeding collisions and poll authorization |
| `test_cohort_inventory.py`, `test_cohort_rollout.py` | 3 | Aggregate inventory, default mode and configuration validation |
| `test_cohort_migration.py`, `test_enrollment.py` | 12 | Existing records, constraints, overlapping and inactive grants |
| `test_cohort_changes.py`, `test_cohort_api.py` | 18 | Admin permissions, role changes, withdrawal, CSV matching and reactivation, transfer, stale review and concurrent retries |
| `test_first_password.py`, `test_cohort_access.py`, `test_cohort_media.py` | 13 | New credentials, direct reads, history, media and stream expiry |
| `test_cohort_sync.py` | 4 | Withdrawal ordering, accepted receipts, older payloads and query budgets |
| `test_course_roster.py`, `test_course_roster_postgres.py` | 6 | Course ownership, filtering, pagination and distinct counts |
| `test_cohort_pilot.py`, `test_cohort_readiness.py`, `test_cohort_readiness_postgres.py` | 22 | Bulk placement, retained grades, approval comparisons and a consistent read during withdrawal |
| **Backend total** | **257** | |

## Client regressions

- `frontend/tests/landing.test.tsx` covers guest navigation, motion preferences, playback, loading and asset budgets (23 tests).
- `frontend/tests/sync.test.tsx` contains 47 tests that mount real React providers and the assignment workspace with a mock transport. They verify encrypted drafts, rollback after a failed insert, account switching, incorrect offline passwords, recovery with saved, expired or missing sessions, changed passwords and revocation of unused server sessions, automatic delivery, manual retries below newer successes, a 151-item queue, health failures, receipt validation, file hashes, conflicts, v8 upgrades, receipt preservation, refresh protection, unreadable pages, late writes and stale tabs during network checks. They also count attachment decrypts across refreshes, check read-only counts and force rollback after an immediately rejected native crypto promise. Access tests cover verified replacement at the same revision and continued delivery while catalog hydration is blocked.
- `frontend/tests/session.test.ts` has 11 tests covering reconnect refresh outcomes, role routing, logout, the worker cache policy and late refresh during account switching.
- `frontend/tests/reload.test.tsx` covers same-tab recovery with rotated tokens, lock preservation, missing tab keys, compatibility with previously encrypted work, single-request profile verification, adoption of a session rotated by another tab, suspension detection, bilingual first-password and recovery prompts, cancellation, wrong previous passwords, deferred recovery, competing tabs, mixed keys, interrupted commits, successive resets, reconnect, notes, roster access, delivery with attachments, role and email changes, late ciphertext, unexpected owners, cache-only resets, graded answers, review warnings, earlier recovery record formats, quota fallback, active-key restores, damaged uploads, interrupted crypto and concurrent edits during a stalled scan (64 tests). Access regressions check that unreadable snapshots survive scans, hold helpers, skipped resets and partial recovery, and that only valid snapshots reopen courses.
- `frontend/tests/assignment-studio.test.tsx` checks that edits retain assignment identity, order and assessment settings (2 tests).
- `frontend/tests/submissionPolling.test.ts` covers metadata and batch polling, late commits, stale grades, retries, merge receipts, encrypted history, grade display and account isolation (21 tests).
- `frontend/tests/answerLineage.test.ts` checks receipt identity, grade status and the transaction behind a correction (6 tests).
- `frontend/tests/course-builder.test.tsx`, `import-recovery.test.tsx` and `syncReconnect.test.tsx` exercise local save failure, recovery key reuse and reconnect after a lost reply.
- `frontend/tests/admin-placement.test.tsx`, `placement-picker.test.tsx`, `placementReview.test.tsx` and `adminReport.test.tsx` cover placement, multi-page selection, reviewed reactivation through search and CSV, previews and administrator counts.
- `frontend/tests/courseAccess.test.ts` (20 tests) checks upgraded caches, snapshot validation, failed refreshes and withdrawals. `frontend/tests/studentCourses.test.tsx` (15 tests) covers bilingual browsing, offline work before the first check, delivery with mocked receipts, and grants or denials during edits.
- `frontend/tests/accessHydration.test.ts`, `myWork.test.tsx` and `enrollmentRecovery.test.tsx` cover stale downloads, retained work and reviewed retries.
- `frontend/tests/hostedMedia.test.ts` and `lessonLabels.test.tsx` check protected recordings, playback and bilingual lesson controls.
- `frontend/tests/courseRoster.test.tsx`, `assessmentReports.test.tsx` and `course-builder-ownership.test.tsx` cover register refresh, grade totals and editing permissions.

## Frontend smoke checks

Track what still needs checking on real devices in the [verification checklist](verification-checklist.md).

Use disposable accounts and local test data. These are manual checks for the [frontend flows](03-frontend.md), separate from the automated test counts above.

| Area | Steps and expected result |
| :--- | :--- |
| Sign-in | Sign in with email remembering disabled. Reload the same tab and check that the session resumes. Reload with an idle lock and check it stays locked. In a fresh tab without the tab key, verify that the password is required. Check access to cached work after an offline sign-in. |
| Mobile controls | At 320, 375, 768 and 1024 CSS px, check English and Arabic. On a short screen, Home, language and theme should clear the sign-in card. After sign-in, check that the header controls line up and opening or dismissing help leaves `#main-content` without horizontal scrolling. |
| First tour | Use a fresh account for each role. Check that a locked session, **Recover saved work**, storage or queue warning and sync sign-in take priority. Clear each blocker and check the tour resumes. Skip or finish, then sign out and back in. Only a different account should get its own first tour. |
| Tour controls | Use **Take the tour** in Help. Tab and Shift+Tab must stay inside. Check Next and Back with a screen reader, switch language midway and verify the step stays put. Check mirrored arrows, dark mode and reduced motion. Escape returns focus to the launch button. No step changes the tab or opens a drawer. At 320 px check the centred card for hidden targets. |
| Offline Help | Load the signed-in shell, disconnect and open **Help** from the sidebar, the header or the profile menu below 375 px. Read both languages and replay the tour. Check that these actions need no new requests. Reconnect and check a Help link to a role-specific tab. Check saved Help tab restoration and the existing Alt+number shortcuts. For admins, only a confirmed enabled cohort mode should show cohort guidance. |
| Admin overview | Load the console, disconnect and open **How Asala Hub works** from the menu. Check all six steps and keyboard navigation to Help at 320 px in English and Arabic, light and dark. Reconnect and check `/admin?tab=about` and saved tab restoration at `/admin`. Only `prepare` and `enforce` should show both mode descriptions and the Cohorts button. |
| Educator actions | Check Curriculum with and without a course. Open both editors and switch to preview. Check that the save and cancel actions fit. With sample submissions, roster records and failed transactions, reach grading, enrollment and retry actions without panning. Check both Sync Queue views, Settings tabs and the clear-data dialog. Cancel without saving or clearing anything. |
| Admin failures | Block dashboard, user list and user detail requests one at a time. Check for an error with Retry and dashes for failed counts. Restore the request and retry. A failed account change must never show success. |
| Admin navigation | In English and Arabic at phone width, open the drawer. Try Escape, the backdrop and tab selection separately. Check the skip link and Alt+1 / Alt+2 with a keyboard. |
| Student submission | Check Arabic instructions and their fallback. Try whitespace alone, then an attachment without text. Wait for file reading to finish. Submit offline and check for a queued state until the server receipt arrives. |
| Grading | Open an ungraded submission. Check the blank initial score and errors for blank, negative and above-maximum values. Save zero and confirm it survives reopening. Check student feedback after the next online poll. |
| Storage | Simulate usage above 80% and fewer than 50 MB remaining separately. Compare 149 and 150 pending transactions. At 150 the queue warning takes priority. Check that Sync now is disabled offline. |
| Local data | With pending and failed transactions, open the clear-data dialog and verify the combined count. Cancel with Escape and confirm the work remains. |

## Login and reconnect checks

Use a disposable test account and an isolated browser profile. Repeat in English and Arabic. Open a course online first. In the network panel, observe routes, response codes and durations without copying credentials. Count application requests separately from browser CORS preflights.

| Scenario | Action and expected result |
| --- | --- |
| Updated client and server | Sign in with an established account. Expect one `POST /auth/login` for authentication and no immediate profile fetch. Course and grading requests can follow independently. |
| Newly issued student or educator in `prepare` or `enforce` | Expect a 409 challenge on first sign-in with no session or offline verifier. Set a different password online. Expect 204 from `POST /auth/first-password` and a successful login with the new password. Sign out and check that only the personal password opens the account offline. |
| Older server | Use a test response with token fields only. Verify one authenticated `GET /auth/me` and the correct role dashboard. |
| Saved server session | Go offline, submit an answer and reconnect with the app unlocked. Expect the same transaction ID to receive one matching receipt when due. |
| Expired access token | With a usable refresh token, trigger a protected request. Expect one rotation and one replay. Verify the queue drains without entering a password. |
| Local-only session | Sign out before creating the test work, go offline and sign back in using the cached account. Submit, reconnect, select **Sign in to sync** and cancel. Check that the queue remains. Retry with the password and verify delivery without signing out. |
| Rejected refresh | Simulate refresh returning 401. Verify the screen locks. Unlocking with a PIN leaves sync sign-in available. A valid account password can recover the same workspace. |
| Wrong password or mismatched account | Reject the password or return another UUID in a test double. Verify that no upload occurs and the original encrypted queue stays unchanged. For a mismatch, expect a `POST /auth/logout` that revokes the session just issued. |
| Changed password | Reset the test account's password, then select **Sign in to sync** with the new password in a local-only session. Expect the unlocked queue to send under the same account with the original transaction IDs. Reload and verify the new password offline. |
| Unreadable access after reset | Skip recovery and interrupt the access request. Check that the encrypted `course-access` row remains, courses stay closed and the snapshot alone causes no recovery warning. Restore connectivity and confirm that only courses granted by the verified response reopen. |
| Stale editor | Type in an assignment in one tab. Reset and sign in from another tab. Check that the first tab shows a sign-in notice, keeps the text available to copy and stops network retries. Sign out there and verify that the second tab retains its session. |
| Skipped recovery | Reset another test account with a queued attachment. Try a wrong previous password, cancel and verify revocation. Sign in again, select **Continue and recover later**, save a new answer and use **Recover saved work** in the header. Check both copies in **My work** and verify only the newer upload runs. |
| Two tabs | Sign in, then open a second tab while the server is unreachable so it reuses the saved session. Wait for the access token to expire and trigger requests in both tabs. Expect one tab to rotate and the other to adopt the new session without locking. A reload of either tab should resume the server session. |
| Slow server or lost reply | Delay the health probe beyond three seconds or interrupt the response after commit. Verify backoff and reuse of the original transaction ID. Check that the server has one accepted change. |

These are manual checks for a target deployment. The [automated reconnect tests](sync-resilience.md#what-to-verify) use simulated transport and separate backend fixtures.

## Landing page checks

Run `npm test` in `frontend/`. The landing suite mounts the actual guest entry with simulated browser signals. It checks route guards, offline sign-in navigation, motion preference changes, visibility, asset errors, playback completion and file budgets. The session suite checks repeat shell loads and excludes decorative art from worker storage.

Use a production build with a fresh profile. Check English and Arabic at narrow and desktop widths. Exercise the menu, roles, FAQ, walkthrough and sign-in. Verify restored student, educator and admin sessions request no files under `/landing/`. Revisit after the worker controls the page with networking disabled. Repeat with motion disabled, data saving, low CPU and WebGL disabled. Confirm that a queued submission is distinct from a delivered one.

For motion testing, wait for **Pause motion** to appear. Sample the frame cadence and resource timeline with a stationary viewport, then scroll away, hide the tab, return and test manual pause. The expected steady-state artwork transfer is zero. Compare cold mobile and desktop Lighthouse reports, including the actual transfer sizes and a throttled run. See [the loading policy](03-frontend.md#artwork-and-motion).

- Check the 759/760 px breakpoint in both directions. The scenery should follow the new poster, the walkthrough illustration should leave room for Arabic labels and neither language should scroll horizontally. Check that **Pause motion** stops the whole scene, that no plant or boat leaves a second outline behind, and that faces stay still. Watch one boat for a full crossing. It should appear from behind the far bank, pass behind the student and never cover the figures or the plants in front. The walkthrough illustration should move only while the walkthrough plays. The mission illustration should settle within five seconds.
- Scroll to the footer and back. Check that feature cards, pilot goals and FAQ rows animate on first entry only. Test a direct `#faq` link and keyboard focus during an entrance. Confirm that all sections remain readable with reduced motion or without Intersection Observer. The landing tests cover one-time entry, hidden tabs, sign-in cleanup and the static fallback.
- Slide between the audience tabs, open and close FAQ answers and the phone menu. Text below should not jump. With reduced motion everything switches at once.
- On a device reporting two CPU threads the poster stays static until **Play motion**. Save-Data and reduced motion suppress the scenery and its controls.
- Scroll to **How it works** without pressing the hero link. Check that the progress bar starts once 35% of the section is visible, freezes off-screen and resumes from the same position. Verify both six-second transitions, manual selection, pause, replay and the final receipt. The component tests simulate animation completion. Check real timing and right-to-left progress in the browser.

### Landing page performance budgets

Local production builds, 14 December 2026. Decimal KB. Poster rows count the selected files on disk, excluding HTTP headers. The Lighthouse 13.8.0 scores and initial transfers below are the earlier static-artwork baseline. Browser checks after the motion changes sampled frame callbacks and repeat artwork requests separately.

| Check | Target | Result |
| --- | --- | --- |
| Mobile poster | ≤150 KB | 103.2 KB with AVIF, 113.2 KB with WebP |
| Desktop poster | ≤300 KB | 112.2 KB with AVIF, 131.2 KB with WebP |
| Scenery script, loaded on demand | ≤10 KB | 5.1 KB compressed, 22 December 2026 |
| Boat sheet, loaded on demand | ≤40 KB | 29.4 KB desktop, 31.0 KB mobile |
| Initial page transfer | ≤1 MB | 499 KB mobile and 568 KB desktop |
| Steady-state animation downloads | 0 KB | No new art requests in a seven-second stationary sample on each layout |
| Frame rate | 30 fps | 30 fps at 375 px and 27 fps at 1440 px, 22 December 2026, with software rendering in headless Chromium. This does not measure a physical phone's GPU. |
| Restored dashboard illustration requests | 0 KB | Component tests confirmed the guest tree never mounts. Confirm with a signed-in browser network trace during the pilot. |

| Lighthouse profile | Performance | Accessibility | First contentful paint | Largest contentful paint |
| --- | ---: | ---: | ---: | ---: |
| Desktop, 1448 × 1086 | 100 | 100 | 0.2 s | 0.7 s |
| Mobile, 390 × 844 | 92 | 100 | 0.8 s | 3.1 s |
| 400 kbps, 400 ms latency, 4× CPU slowdown and reduced motion | 57 | 100 | 9.6 s | 11.8 s |

The constrained cold load is still slow. Deferring the Arabic font on English pages and delaying lower illustrations reduced its largest paint from 17.2 to 11.8 seconds. These scores predate server rendering of the landing page. These measurements do not establish WCAG conformance, physical low-end device performance or live deployment speeds.

Local throttled measurements, 22 December 2026. Production build, 375 × 812, 50,000 bytes per second, 400 ms latency, no CPU slowdown. JavaScript counts transferred bytes.

| Guest cold load | Before | After |
| --- | ---: | ---: |
| Heading visible | 10.4 s | 2.8 s |
| Hero poster loaded | 12.5 s | 10.2 s in English, 13.1 s in Arabic |
| JavaScript before the load event | 335 KB | 254 KB |
| JavaScript after the idle fetch | 335 KB | 340 KB |

Web fonts now arrive after the first paint. Layout shift in this run was 0.015 in English and 0.004 in Arabic. The Arabic poster shares the connection with the Arabic font, so it arrives later.

## Pilot smoke test

Use synthetic accounts on a disposable deployment. Keep `COHORT_MODE=off` for this paired smoke test. Provision matching student, educator and reviewer IDs at both sites. Keep a record of the transaction IDs and revisions.

1. Author an assignment offline. Correct a rejected first save and reconnect. Verify one matching assignment and module appear on the other device. Retire a separate unused assessment and reuse the module for a new graded quiz. An old queued essay must return `stale_assessment`.
2. Queue student A's answer with an attachment. Switch to B before upload. Confirm B cannot see or send A's work. Submit a different answer as B. Return to A, lose one successful reply and let the client retry. Verify one submission per student, matching file hashes and one receipt per accepted mutation.
3. Create two competing answers for the same student. Resolve the conflict through the [admin API](07-api-reference.md#admin-routersadminpy) using the reviewed transaction ID. Grade the chosen answer with **Needs Revision**. Verify the next poll preserves the verdict and feedback, keeps the graded answer locked and never assigns a replaced answer's receipt to the new work.
4. Repeat through a campus node. Interrupt cloud delivery before the decision, then restore connectivity. Exercise both sync and REST grading with separate test submissions. Confirm the queue drains and both sites agree on text, ordered attachment hashes, revision, grade, status and feedback. Server sequences are local to each site.

## Gaps in coverage (what to add next)

1. Rehearse upgrades on representative, sanitized installation copies.
2. Exercise the smoke test in a real browser with controlled packet loss and the production service worker.
3. Add contract tests covering all activity types.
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

## Cohort regression suites

Run `python -m pytest -q tests/test_cohort*.py tests/test_enrollment.py tests/test_first_password.py tests/test_course_roster*.py` from `backend/` with the environment described above. Include migrated PostgreSQL for concurrent confirmations and submission vs. withdrawal ordering. The suites cover the aggregate inventory, role guards, first-password challenges, CSV matching, dormant and overlapping grants, deleted content, direct resources, media, personal history, activity query counts and lost receipts. The frontend placement and admin tests exercise the gated console, CSV review and credential-free handoff. `frontend/tests/reload.test.tsx` covers English and Arabic first sign-in and preservation of encrypted work after an account reset.

### Learner access and recovery

Run from `frontend/` with `npm test -- --run tests/courseAccess.test.ts tests/studentCourses.test.tsx tests/accessHydration.test.ts tests/myWork.test.tsx tests/enrollmentRecovery.test.tsx tests/session.test.ts`. These tests use fake IndexedDB. They cover a populated v10 upgrade, independent device stores, blocked writes, stale responses, switching accounts, interrupted downloads, protected notes, retained files, a zero grade and reviewed recovery. The browser tests in the [pilot procedure](cohort-pilot.md) supplement these simulations.

For a manual check, open a lesson on one device and disconnect a second one. Withdraw the final grant, refresh the first device and reconnect the second. Check My work on both. A blocked file should remain on the originating device. Restore access and check the original assignment before retry. Repeat with a changed assessment or confirmed grade and verify the old upload stays blocked.

### Register and reporting checks

Run `tests/test_course_roster.py` and `tests/test_course_roster_postgres.py` in the backend suite. The migrated database case splits 101 students with the same name and two grants each across two pages. It checks the dashboard, directory and course list against the same learners. SQLite also checks role guards, cross-course isolation and the query count for each page. A roster revision scans the matching grant identifiers for every page, so test larger classes before extending the pilot.

In `frontend/`, run `npm test`. The register tests cover encrypted caching, interrupted pagination and filter state. The reporting tests include a zero grade, a queued local grade, an ungraded submission and students with no submissions. Verify that all current counts exclude historical submissions from a former member.

### Single-server pilot rehearsal

From `backend/` use the disposable PostgreSQL environment above and run `PYTHONPATH=.:tests python -m pytest -q -rs tests/test_cohort_pilot.py tests/test_cohort_readiness*.py`. Check the skip summary. The full rehearsal needs both SQLite and PostgreSQL. The approval tests exercise a placement change while the report is running, invalid identities, malformed CSV and output privacy.

From `frontend/` run `npm test` including `tests/lessonLabels.test.tsx`, `tests/placementReview.test.tsx` and `tests/session.test.ts`. Check the [browser and restore observations](cohort-rehearsal.md) on representative devices before proceeding through the [pilot runbook](cohort-pilot.md).
