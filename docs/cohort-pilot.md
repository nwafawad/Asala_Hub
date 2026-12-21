# Cohort pilot runbook

This runbook covers phase 7 of the [cohort rollout](cohorts.md). It is a rehearsal and operating guide for one institution on one server. **Leave an open deployment in `off` for the initial upgrade.** Run every step on a disposable restored copy first. The [synthetic rehearsal](cohort-rehearsal.md) provides a worked example. Changing live access requires separate institution approval and checks on the actual deployment.

The readiness command reads data and prints counts. It does not change modes, accounts, placements or files. It cannot see device drafts, browser queues or copies held on disconnected devices.

## Single authority

One institution and one server own placement for the pilot. Do not run the pilot with campus forwarding or a paired campus secret. Forwarding is one-way and cannot carry administrator placement changes. The server refuses `COHORT_MODE=enforce` while campus forwarding or a paired secret is configured. The readiness report shows `campus_relay_configured`. It must be `false` before enforcement.

## Readiness command

Run from `backend/` in the target backend environment after migration `s93fa5e23456`. In production Compose, use `docker compose -f docker-compose.prod.yml exec backend python -m app.scripts.cohort_readiness`. For a comparison, append `--approved` and the path inside a protected, read-only mount. An operator shell reports its own configuration. Confirm the database, check relay settings on each worker and compare `cohort_mode` with an authenticated admin request to `GET /admin/cohort-mode` on the running service.

```bash
python -m app.scripts.cohort_readiness
python -m app.scripts.cohort_readiness --approved approved.csv
```

The output is one JSON line. The reporting connection disables SQL echo, including when the application enables it. The top-level fields `cohort_mode` and `campus_relay_configured` describe the reporting process. Comparisons appear in `approval` when a file is supplied. Names, identifiers, file paths, file contents and connection settings are never printed. The `counts` object has the following fields.

| Key | Meaning |
| --- | --- |
| `active_students` | Student accounts with active status |
| `placed_students` | Active students with at least one current grant |
| `unplaced_students` | `active_students` minus `placed_students`, the same population as the admin overview |
| `nondeleted_courses` | Courses that are not soft deleted |
| `unlinked_courses` | Nondeleted courses with no enabled link to an active cohort. A course linked only to a draft or archived cohort counts here. |
| `grant_paths` | Every qualifying membership and link, counting each overlapping source |
| `active_pairs` | Distinct student and course pairs with access |
| `overlapping_pairs` | Pairs reached by more than one cohort |
| `ungranted_work_pairs` | Student and course pairs with a nondeleted submission on a nondeleted course and no current grant |
| `ungranted_work_students` | Distinct learners in those pairs, including suspended accounts |
| `pending_submissions` | Nondeleted submissions marked pending on the server |
| `unresolved_conflicts` | Nondeleted submission conflicts awaiting resolution |

A grant uses the same rule as course access in `backend/app/crud/enrollment.py`. The student account is active, the membership is active, the cohort is active, the link is enabled and the course is not deleted.

On PostgreSQL every count and the pair comparison come from one repeatable read, read-only transaction. SQLite runs the same queries without that isolation and is suitable only for tests.

### Approved roster file

The institution supplies a UTF-8 CSV with the header `course_id,student_id` and one row per approved pair. Both values are UUIDs from the server. Blank lines are ignored. The file must contain at least one pair and no duplicate pairs.

The command compares the file with the full set of current distinct pairs.

- `missing` counts approved pairs with no current grant.
- `unexpected` counts current grants absent from the file.
- `invalid_course_ids` and `invalid_student_ids` count distinct invalid references within missing pairs. Check for missing or deleted courses, unknown accounts and accounts with another role. A suspended student is a valid identity but has no current grant.
- `approved_pairs` is the number of distinct pairs in the file. A `status` of `match` requires both `missing` and `unexpected` to be zero.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Counts printed and, when supplied, the approved file matches exactly |
| 1 | The approved file is valid but does not match |
| 2 | The approved file is unreadable, empty, has the wrong header, an invalid row, an invalid UUID or a duplicate pair. The report gives an error code and, when available, a line number. The database is not opened. |
| 3 | Configuration or database failure. The message is generic by design. Check connectivity and settings privately. If `enforce` refuses to start, verify that both campus forwarding and the paired secret are disabled. |

A match proves that the server grants equal the approved list at that moment. It does not prove the list is correct, that devices have synced or that learners have upgraded.

## Preflight

1. Record server and client releases and the Alembic head.
2. Take a backup and restore it to a disposable database following [disaster recovery](disaster-recovery.md).
3. Run `python -m app.scripts.cohort_inventory` against the restored copy. If the backup predates cohort tables, follow the [server upgrade steps](08-deployment.md#upgrading-the-sync-engine) and verify `alembic current` matches `alembic heads`. The migration creates empty membership and course link tables. Previous submissions and local roster edits do not establish grants.
4. Run `python -m app.scripts.cohort_readiness` on the migrated copy. Keep both reports with the release record. Before initial rollout confirm `cohort_mode` is `off` or `prepare` and `campus_relay_configured` is `false`. Keep a restricted restore in `enforce` throughout recovery.
5. Review `unplaced_students`, `unlinked_courses`, `overlapping_pairs` and the ungranted work counts with the institution. Overlaps are allowed but should be intended.
6. Ask pilot operators to check devices for drafts and unsent work. The server cannot count them.

## Approved reconciliation

1. Obtain the approved CSV from the institution. Keep it in protected institution storage and out of version control.
2. For a preparation exercise, set `COHORT_MODE=prepare` on the isolated server and restart it. Verify the mode, then [place students, link courses and activate the cohorts](cohorts.md#assigning-several-courses-to-one-cohort). Repeat on the live system only when the institution is ready to start preparation. Keep an existing restricted system in `enforce`.
3. Run the command with `--approved`. Repeat placement changes until it exits 0.
4. Investigate every learner with retained work and no grant. Their history stays private and gradable, but they cannot submit new work in `enforce`.
5. Re-run immediately before switching modes. Any placement change after the last run invalidates the result.

## First sign-in, device upgrade and queues

1. Deploy the server with the access endpoint before installing the upgraded client.
2. Students and educators issued accounts by an administrator in `prepare` or `enforce` must replace their temporary password online before receiving a session. A pending first sign-in survives a mode change. The migration leaves legacy accounts and offline keys alone.
3. On an upgraded test device with no snapshot, disconnect and open a lesson from the student's own cache. Queue an answer and a quiz. Reconnect and check the **Last confirmed** time and delivery receipts. Arrange a successful check on each pilot device before enforcement.
4. Keep the old account store until pending work and legacy rows are reconciled. Check **My Courses** and **My work** separately after reconnect.
5. Review unresolved conflicts and wait for device queues to drain before enforcement. Zero pending submissions on the server cannot establish that every device is clear. See [refreshing course access](06-sync-engine.md#refreshing-course-access).

Until its first successful check, an upgraded device can show cached courses the student has since lost. In `enforce`, the server refuses new work without a grant at sync. On the rehearsal server, verify that the first enforced snapshot removes the withdrawn course and that the refused answer remains in **My work**. A failed check leaves the cache and any existing restrictions in place.

## Pause

To pause, stop placement changes and keep the current mode. Keep `enforce` in place once content is restricted. Both `off` and `prepare` open the catalog. An open catalog makes restricted content visible again. Work arriving during a pause is still checked against current grants in `enforce`.

## Monitored deployment

1. Pause placement writes, restrict public traffic at the proxy, run the readiness command with `--approved` and require exit 0. Record sign-off on the exceptions and device checks.
2. Set `COHORT_MODE=enforce` through the normal deployment process and restart.
3. Confirm the running mode on every worker and compare against the pre-switch report. Placement counts should be unchanged. Reopen access after the access checks pass.
4. Watch the admin overview, unresolved conflicts, pending sync items and backup health during the first sessions.
5. Spot check one overlapping learner, one withdrawn learner and one learner with retained work.

## Restore and rollback

Follow [cohort recovery](disaster-recovery.md#recovering-a-cohort-deployment). Compare the restored grants with the latest approved roster using `--approved` before reopening access. Two reports can have equal totals but different learners.

When restricted data is present, roll back only to a release that still understands cohort tables and enforcement. Older or open builds expose course content to every active account. If no compatible build is available, keep the service unavailable to learners at the proxy or hosting layer until a fix is deployed. The application has no built-in maintenance mode. Disconnected devices keep their last verified copy whatever the server does.

## Limitations

- The command reads current state only. It does not reconstruct membership at a past date.
- It cannot see device drafts, browser queues or copies on disconnected devices.
- A valid identity in the wrong course can still look legitimate. Have each teacher check the approved list independently.
- Reads on SQLite are not isolated as a snapshot.

## Tests

See the [local rehearsal record](cohort-rehearsal.md) for actual browser observations and recovery checks.

`backend/tests/test_cohort_readiness.py` covers the counts and approval handling on SQLite fixtures. See [testing](10-testing.md) for running the suites and the opt-in PostgreSQL coverage. `backend/tests/test_cohort_readiness_postgres.py` commits a withdrawal between the count and the comparison. The first report must stay consistent and the next must flag the missing grant.
