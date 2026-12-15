# Backend hardening and re-audit

**15 December 2026** · [Merged revision `4410c9b`](https://github.com/nwafawad/Asala_Hub/commit/4410c9b0d844469304243c40ec1e188dbe196df2) · [Regression run on main](https://github.com/nwafawad/Asala_Hub/actions/runs/49427135872)

All 24 re-audit checks passed on the merged code. The most serious failure had allowed two sites to record the same grade against different answers. The relay now sends changes to a submission in revision order and the receiver checks the exact work behind the grade. **A live campus and cloud rehearsal is still required before the pilot.**

## What changed

The first review led to two rounds of fixes. The re-audit then tested what happens between writes, during delayed delivery and when an older device reconnects.

| Area | Original fixes | Follow-up |
| --- | --- | --- |
| Sync and database load | [#14](https://github.com/nwafawad/Asala_Hub/pull/14) batched activity reads and coordinated campus workers. [#19](https://github.com/nwafawad/Asala_Hub/pull/19) made grade polling fetch details only for changed work. | [#26](https://github.com/nwafawad/Asala_Hub/pull/26) released connections during reconnect bursts. [#27](https://github.com/nwafawad/Asala_Hub/pull/27) aligned [database indexes](05-data-model.md#index-rehearsal-on-postgresql-16) with the models. |
| Deployment and recovery | [#15](https://github.com/nwafawad/Asala_Hub/pull/15) staged and validated restores before switching databases. | [#21](https://github.com/nwafawad/Asala_Hub/pull/21) checked production settings at startup and added migrated PostgreSQL and frontend regression jobs. |
| Accounts | [#16](https://github.com/nwafawad/Asala_Hub/pull/16) committed account changes with their audit records and grouped directory counts. [#18](https://github.com/nwafawad/Asala_Hub/pull/18) migrated refresh sessions and made registration and token rotation atomic. | [#22](https://github.com/nwafawad/Asala_Hub/pull/22) added [recovery for lost CSV import responses](04-backend.md#recovering-a-lost-import-response) and checked legacy session tables. |
| Curriculum | [#17](https://github.com/nwafawad/Asala_Hub/pull/17) kept graded modules and their assignments consistent across REST and sync. | [#23](https://github.com/nwafawad/Asala_Hub/pull/23) protected submitted work, recorded deletions and ordered locks across related writes. |
| Submissions and grades | [#20](https://github.com/nwafawad/Asala_Hub/pull/20) preserved rejected edits on replay and required reviewers to identify the work they saw. | [#24](https://github.com/nwafawad/Asala_Hub/pull/24) reconciled merges and rejected grades on devices. [#25](https://github.com/nwafawad/Asala_Hub/pull/25) forwarded admin decisions and isolated blocked deliveries. |

### Re-audit fixes

Each PR was reviewed separately. The campus changes merged into the submissions branch, then into curriculum, then into the accounts branch. [#28](https://github.com/nwafawad/Asala_Hub/pull/28) brought all four into `main`. Each updated branch passed the regression and diagnostic suites before merging. The files on `main` matched the reviewed files.

| PR | Behaviour after the fix | How it was checked |
| --- | --- | --- |
| [#28 Accounts and polling](https://github.com/nwafawad/Asala_Hub/pull/28) · [CI](https://github.com/nwafawad/Asala_Hub/actions/runs/49426788243) | Import replay withholds replaced passwords. Seeding stops if the email belongs to a non-admin. The migration flags incompatible session uniqueness rules. Submission reads release the connection in the worker that checks the account. | All 80 authenticated metadata requests succeeded in 0.14 s over loopback. Previously 40 returned HTTP 500. A separate run completed 80 polls alongside 80 uploads with no connections left checked out. |
| [#29 Curriculum](https://github.com/nwafawad/Asala_Hub/pull/29) · [CI](https://github.com/nwafawad/Asala_Hub/actions/runs/49426449371) | Correcting an invalid first save queues another create. Graded quizzes keep the grading flag. Sync v4 distinguishes omitted translations from explicit clears. Activity for a deleted module stops retrying. Replacement assessments get a new generation. | The server refused an essay queued for the retired task with a device date of 2099. It accepted the current quiz answer dated 2001. |
| [#30 Submissions](https://github.com/nwafawad/Asala_Hub/pull/30) · [CI](https://github.com/nwafawad/Asala_Hub/actions/runs/49426100967) | Receipts stay with the accepted answer. Corrections can identify the text the student edited. Ambiguous replacements go to review. Delete and restore check the reviewed revision. Grade status survives refresh. | A correction from 10 to 100 preserved another device's contribution and removed 10. A replacement answer lost the old receipt and grade. A stale delete could not hide newer work. |
| [#31 Campus delivery](https://github.com/nwafawad/Asala_Hub/pull/31) · [CI](https://github.com/nwafawad/Asala_Hub/actions/runs/49425591973) | Grades wait for earlier edits and decisions, even across authors. A direct REST grade commits with its delivery record. The receiver checks text and ordered attachment identities. | With each writer paused in turn, both databases agreed on the ordered text, revision 4 and grade 87. The queue drained. A delayed decision recovered after HTTP 503. A separate REST grade reached both sites at revision 3 with grade 90. |

## Verification at merge

| Scope | Result |
| --- | --- |
| [Repository suites](10-testing.md#running-the-suites) | 179 backend and 77 frontend tests passed. TypeScript, lint and the production build passed. The lint configuration still has a TypeScript coverage gap tracked under P-17. |
| Re-audit diagnostics | 19 backend and 5 client checks passed unchanged. These include all 21 cases that failed on [`dc59ec8`](https://github.com/nwafawad/Asala_Hub/commit/dc59ec82fe2597182e56feed6133a9682ad8a552). |
| Earlier diagnostics | 12 backend, 7 client and 14 updated original checks passed. |
| Seven additional checks | Both writer orders, mixed polling and uploads, migration downgrade and re-upgrade, a legacy grade without proof, rollback of a divergent merge and a missing conflict ID all behaved as expected. |
| Loopback sync | 500 authenticated requests completed in 1.48 s. Replaying 75 lost replies took 0.15 s and left exactly 500 unique first revisions. |

Only the repository suites run in [CI](../.github/workflows/regression.yml). The other rows record separate local experiments. The campus tests used two migrated PostgreSQL 16 schemas with in-process HTTP transport. Client tests used fake IndexedDB and mocked HTTP. Timings describe individual runs. See [sync resilience](sync-resilience.md) for the repeatable repository checks.

**Archived test exception.** Thirteen original pre-v3 checks passed unchanged. One expected an admin decision to succeed without identifying the current conflict. The server correctly returned 409 and preserved the unresolved candidate and grade. The updated scenario supplies `conflict_transaction_id` and verifies that a retry preserves the resolution.

## Before the pilot

1. Follow the [upgrade checklist](08-deployment.md#upgrading-the-sync-engine). Vercel reported a successful deployment. The hosted database revision and historical records remain unverified.
2. Reconcile previously reused assessment IDs, direct grades without delivery records and [blocked campus transactions](05-data-model.md#campus-decisions-and-failed-delivery). A past grade without proof of the answer needs human review.
3. Run the [pilot smoke test](10-testing.md#pilot-smoke-test) on a live test pair. Browser behaviour under physical packet loss, sustained gateway load and hosted recovery remain open in the [roadmap](12-roadmap-and-known-gaps.md#testing-and-nfr-proof-t).
