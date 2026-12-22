# 12. Roadmap and Known Gaps

This is the working backlog for anyone (human or agent) picking up Asala Hub. Items are grouped by theme with stable IDs that other docs reference. When you fix one, delete it here and update [11-requirements-traceability.md](11-requirements-traceability.md).

Reviewed on 16 December 2026. The [backend hardening record](backend-hardening.md) lists the fixes merged in PRs #14–31. The [test inventory](10-testing.md) separates automated coverage from manual and deployment checks. Outstanding manual checks are in the [verification checklist](verification-checklist.md).

## Where the project is

- **Sprints 1 to 3 (13 Jul to 2 Aug 2026)** delivered the foundation, the offline sync engine, the grading loop, the admin console, backups and campus mode scaffolding. Sprint 3 stretch items were left open: media transcoding, i18n buffer, packet-loss bug bash, clean deploy plus backup demo video ([`sprint_progress_report.md`](../sprint_progress_report.md)).
- **After Sprint 3** commits focused on performance (Dexie indexes, memoisation, LZ compression, code-splitting the admin), Arabic RTL fixes and auth token synchronisation on account switch.
- **SRS v3.0** descoped the Creative Marketplace and realigned FR 6 and FR 7 with admin and operations.
- **December 2026** brought shared grading and curriculum rules, safer account recovery, verified receipts and ordered campus deliveries. Cohort management and register reporting ship with `COHORT_MODE=off`. The [local cohort rehearsal](cohort-rehearsal.md) used synthetic accounts. Keep enforcement disabled pending [institutional reconciliation](cohort-pilot.md#approved-reconciliation). Production migration and restore checks (T-1, B-1) and a live campus pair (G-3) remain open. Follow the [upgrade order](08-deployment.md#upgrading-the-sync-engine).

## Recommended next phase: "pilot-ready"

Ordered so that each step unblocks the next.

```mermaid
flowchart LR
    P0["Migration rehearsal<br/>T-1"] --> P1["Review legacy queues<br/>G-15"]
    P1 --> P2["Account controls<br/>S-7…S-9"]
    P2 --> P3["Cross-device reads and admin UI<br/>G-8, G-13, P-5"]
    P3 --> P4["Phase 4<br/>Prove the NFRs<br/>T-2…T-5"]
    P4 --> P5["Phase 5<br/>Campus mode + media<br/>G-3, M-1…M-3"]
```

## Build, dependencies and tooling (D)

| ID | Issue | Fix |
| :--- | :--- | :--- |
| D-3 | `frontend/tsconfig.tsbuildinfo` is committed and can change during incremental type checks | Remove from git, add to `.gitignore` |
| D-4 | `pytest` and `httpx` are in runtime `requirements.txt` | Split into `requirements-dev.txt` |
| D-5 | Python 3.11 is the target but nothing enforces it locally | Add `.python-version` / `pyproject.toml` |
| D-6 | Render backend deploys failed silently from PR #21 to 15 Dec 2026 while Vercel deployed every frontend, so clients sent sync v4 to a v3 server. The client now waits as `server_outdated` instead of failing the work. | Alert on failed Render deploys, and report the supported sync schema range from `/health` so the app can warn before sending. |

## Sync and data integrity (G)

Sync v4 carries the assessment generation on reused targets and identifies corrections made before a merge is fetched. The engine distinguishes initial submissions from edits, records rejected candidates and advances reviewed grade revisions. Ambiguous legacy browser creates now require review on an existing answer. Explicit bare v2 edits remain compatible. Upgrade receivers before sending v4 entries or reviewed campus decisions. Inspect legacy grade deliveries without an answer digest and previously reused assessment IDs before rollout. Paired test schemas verify resolution followed by grading. Rehearse that sequence on the target sites before rollout (G-3).

The sync update addressed G-2, G-5 through G-7 and G-9 through G-12. [Grade polling](03-frontend.md#assignments-and-grading) addresses G-4 by scanning visible metadata and downloading only changed submissions after initial hydration. Version 2 adds verified receipts, atomic account-specific storage, attachment transfer and conflict persistence. Offline credential checks and sync ownership address S-4 and S-6. The worker registration issues P-3 and P-4 and dependency compatibility issue D-1 are also addressed.

| ID | Issue | Where | Fix |
| :--- | :--- | :--- | :--- |
| G-3 | The campus relay supports upstream push only | `campus_sync_service.py` | Test paired live deployments, reconcile historical rows and rehearse [blocked group recovery](05-data-model.md#campus-decisions-and-failed-delivery) and design cloud-to-campus pull |
| G-8 | Completion is accepted as student activity but has no cross-device read model | `module_progress` | Materialize and return per-user progress |
| G-13 | Admin-managed cohorts and enrollment checks use server tables. Administrators can withdraw members who no longer have the student role and reactivate withdrawn students through search or CSV. Legacy roster events and quiz attempts remain log-only. | [Cohort policy](cohorts.md), sync | The read-only register uses server placements. Complete [institution reconciliation](cohort-pilot.md) and field checks before enabling access restrictions. Design cross-device quiz history separately. In enforced mode, a course created before the latest access snapshot and accepted after it can stay hidden from **Curriculum** until the next snapshot. The data is not removed. Offline reports never count missing work. See [authoring ownership](03-frontend.md#course-authoring-ownership). |
| G-14 | `client_timestamp` is not used for conflict decisions, unlike the SRS wording of LWW | `sync_service.py` | Either implement timestamp LWW for course/module edits or update the SRS to describe the version-based policy |
| G-15 | Shared v7 work lacks reliable ownership | `frontend/src/lib/db.ts` | Keep the original rows isolated until ownership can be verified. [Password reset recovery](09-security.md#recovering-work-after-a-reset) covers account databases only. |
| G-16 | SRS §6.1 lists eight server tables. The server also stores backup status, rejected submissions, deleted curriculum IDs, import receipts and five tables for placement and first login. | `backend/app/models/backup.py`, `backend/app/models/assignment.py`, `backend/app/models/cohort.py` | Reconcile the next SRS revision with the [seventeen server tables](05-data-model.md). |
| G-17 | Each register page scans all matching grants to verify consistency. | `backend/app/crud/enrollment.py` | Benchmark larger classes before expansion. Consider a maintained roster revision if the scan exceeds the refresh budget. |
| G-18 | Authors can specify assignment points while educators enter grades as percentages. | `frontend/src/components/educator/ModuleEditor.tsx` | Clarify the scale with teachers before introducing point-based grading. |

## Security (S)

S-1 through S-3 and S-5 / P-7 are addressed. Public registration creates students only, role changes are blocked, suspended accounts lose protected access, and the UI routes by account role. Before a pilot, review [account and deployment risks](09-security.md#known-weaknesses-prioritised), especially S-7, S-8 and S-9.

## PWA and frontend (P)

The Cohorts upgrade no longer hides a student's cached courses before the first successful access check. Until then the device may show a course the student has lost. In `enforce`, sync refuses new work without a grant and the device retains it for review. See [learner upgrades](cohorts.md#upgrading-a-learner-device) and the [pilot checks](cohort-pilot.md#first-sign-in-device-upgrade-and-queues).

P-2 was addressed with 192 px, 512 px and maskable PNG icons in `frontend/public/manifest.json`. Verify installation on physical Android devices before the pilot.

The landing page scroll flicker was fixed: entrances now hold only items below the fold in their starting pose, so on-screen content never dims, and the walkthrough no longer replays its step each time it scrolls back into view.
Reconnect recovery now reuses same-account credentials or offers in-place server sign-in. A tab whose refresh is rejected adopts a session another tab already rotated. Login includes the verified profile, saving a round trip on upgraded servers. See [client authentication](03-frontend.md#authentication-on-the-client). Verify [hosted timing](08-deployment.md#diagnosing-a-slow-sign-in) and [reconnect behavior](10-testing.md#login-and-reconnect-checks) on pilot devices. Reset recovery preserves encrypted work across password and email changes. Stale tabs pause and alert the user. Only unsent work triggers recovery warnings. [Unreadable access snapshots](06-sync-engine.md#refreshing-course-access) remain in place so a reset cannot look like a first access check. Test older open tabs, low-storage recovery and [attachment scan costs](06-sync-engine.md#reconnecting-with-queued-work) on pilot phones. G-15 remains open for unowned v7 data.

P-18 was fixed in `ba8efbb`. [Same-tab recovery](03-frontend.md#authentication-on-the-client) restores an unexpired session with the matching tab key and preserves screen locks. See `frontend/tests/reload.test.tsx`.

Returning visitors no longer stay on an old release. Pages load from the network first, and the offline shell changes only after its scripts are cached. See [the service worker](03-frontend.md#service-worker-and-offline-shell) and `frontend/tests/session.test.ts`. An updated worker carries the saved app over, so going offline during the change still opens it.

| ID | Issue | Fix |
| :--- | :--- | :--- |
| P-1 | Only 4 URLs pre-cached. first offline load after install depends on what was visited | Generate a precache manifest at build time (Serwist / Workbox `injectManifest`), keep custom fetch logic |
| P-5 | No admin UI for conflict resolution (FR 6.2) although the API exists | Add a Conflicts view to the admin console |
| P-6 | First-password challenge implemented for newly issued accounts in prepare and enforce modes. Public student registration remains API-only. | Review legacy credentials and offline key recovery with each institution before extending the challenge. See [cohorts](cohorts.md). |
| P-8 | The course browser, lesson controls, cohort screens and register use English and Arabic labels. Some assignment, dashboard and authoring views still contain English text (F-11). | Move remaining literals into `dictionary.ts` (en and ar), student screens first |
| P-9 | "Download for offline" and "Evict" only toggle flags; nothing is fetched or freed (F-13) | Fetch module media on download; delete blobs on evict |
| P-10 | Tabs use `?tab=` and `router.replace`, so Back skips tab changes. Local overrides can take precedence over URL changes and assignment selection is lost on reload (F-16). | Make navigation follow the URL and support assignment deep links. |
| P-11 | Student dashboard shows static or misleading figures; educator journey invents course codes and counts (F-14, F-18) | Compute from cached data; show the real course code |
| P-12 | Quiz runner lacks retries, time limit and answer reveal (F-19) | Implement per `QuizSchema` |
| P-13 | Course details and the lesson viewer use `formatDueDate`. The assignment list and workspace still show raw due dates (F-24). | Format with `Intl.DateTimeFormat` in the user's language |
| P-14 | Educator audio and PDF modules publish device-only links (F-07); depends on M-3 | Label as device-only until upload exists |
| P-15 | Course titles now use keyboard-accessible buttons. Login still preselects consent. Settings and grader dialogs lack focus trapping (F-12, F-23). | Use the shared Radix `Modal` everywhere; real opt-in consent |
| P-16 | Several components and hooks appear unused, including `ModuleEditor`, `StudioToolbar`, `SecuritySettingsPanel`, `StorageMetricsPanel` and `useCourseSearch` (F-28). Some are still imported. | Check usage and remove unused imports and implementations together. |
| P-17 | ESLint lacks matching rules for TS/TSX files. [The lint command](10-testing.md#running-the-suites) can succeed while skipping `HomeContent.tsx` (F-30). | Configure TypeScript file patterns and parser, enable hooks and accessibility rules, then verify coverage. |

## Media pipeline (M)

| ID | Issue | Fix |
| :--- | :--- | :--- |
| M-1 | FFmpeg not installed in the backend image; failures produce a fake MP3 and still report success | Install FFmpeg; report real status in `media_variants` (`processing/ready/failed`) |
| M-2 | Summary is a fixed placeholder string; no transcript | Integrate a speech-to-text step (offline-capable model on campus, or a hosted API in cloud) |
| M-3 | Educator UI does not call the upload endpoint; no size/type limits | Wire `MediaVariantPanel` to `POST .../media`; validate uploads |

## Testing and NFR proof (T)

D-2 is complete. The [reconnect tests](sync-resilience.md) exercise the client queue and concurrent authenticated requests with 15% simulated reply loss. Real network and hosted checks remain below.

| ID | Work |
| :--- | :--- |
| T-1 | Migrated tests run in [CI](../.github/workflows/regression.yml). Rehearse the [upgrade and restore](08-deployment.md#upgrading-the-sync-engine) on representative copies, including legacy refresh-session constraints and reused assessment IDs. |
| T-2 | Replay captured client requests from all authoring and activity screens through the API in CI |
| T-3 | Expand the Vitest client tests to cover browser compression and device-specific storage limits |
| T-4 | Playwright offline E2E (submit offline → reconnect → server has it), with 15% loss via netem/Toxiproxy (NFR 6) |
| T-5 | k6/Locust 500 concurrent `/sync` (NFR 5); bundle size budget (NFR 4); RTL switch timing (NFR 3); memory profile (NFR 2, 256 MB client) |

## Backup operations

- **B-1** Verify recurring external backups and separate recovery key custody for each hosted installation. Alert on `last_backup.stale` and rehearse a restore on an isolated host. See [disaster recovery](disaster-recovery.md#external-backup-runner).

## Documentation and housekeeping (H)

| ID | Issue | Fix |
| :--- | :--- | :--- |
| H-1 | Arabic documentation required by the SRS does not exist | Translate at least the user-facing guides |
| H-2 | Code comments cite old requirement IDs (FR-8, FR-14..20, NFR-11, NFR-13, NFR-16) | Map per [11-requirements-traceability.md](11-requirements-traceability.md#business-rules-referenced-in-code) and update comments when touching files |
| H-3 | `sprint_progress_report.md` references the pre-refactor frontend layout | Kept as a historical record (banner added) |
| H-4 | No `LICENSE` file | Owner to choose a licence |

## Explicitly out of scope

- Creative Marketplace, Culture Creator, Portfolio Studio, payments (descoped in SRS v3.0).
- Native mobile apps (the PWA is the delivery vehicle).
