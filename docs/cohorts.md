# Cohorts and student placement

For the operating steps see the [pilot runbook](cohort-pilot.md) and [local rehearsal results](cohort-rehearsal.md).

## Rollout contract

The seven changes tracked under G-13 ship with **`COHORT_MODE=off`**. Installing the release and migrating the database leave the catalog open by default. A deployment operator controls the mode for the whole server. An administrator can check the current value with `GET /admin/cohort-mode`.

| Mode | Placement and register | Course access |
| --- | --- | --- |
| `off` (default) | Cohort management and the server register are disabled. | Active accounts see the full catalog. |
| `prepare` | Administrators can assign students and courses. Educators can review proposed registers. | Active accounts still see the full catalog. |
| `enforce` | Placements govern access. | Students see granted courses, educators see their own courses and admins retain access. |

Keep the default until the institution is ready to prepare placement. Enforcement is a separate deployment decision after roster approval, client upgrades and [recovery checks](cohort-pilot.md). The server refuses enforced mode when campus forwarding or a paired secret is configured.

### Who does what

Administrators create accounts and manage placement while connected. Educators create and own individual courses. A course must finish syncing before an administrator can link it. The same course shared across cohorts has the same teacher, assignments, deadlines and grades. A repeat attempt in another term or a separate instructor requires a distinct course.

Students can belong to multiple cohorts. Each distinct course counts once when at least one active membership in an active cohort links to that available course. A draft or archived cohort, a disabled course link, or a suspended, completed or withdrawn membership grants no access of its own. A suspended account loses all protected server access.

If a member's account no longer has the student role, administrators can still review and apply cohort status and course changes. The member stays on the membership list but receives no grants and counts toward neither activation nor the unplaced total. Administrators can withdraw that membership. Adding, activating, suspending, completing or transferring a non-student returns HTTP 422. A role change after preview requires a fresh review.

Keep one answer per student and assignment. In `enforce`, losing the last grant stops new work and live course reads. Existing private submission history and the owner's ability to finish grading follow the current deletion rules. An active account can recover an exact receipt for a previously accepted upload. Hold unaccepted work for review if access ended before delivery. A disconnected device can use the last confirmed copy until it learns about a change.

### Assigning several courses to one cohort

Use a connected administrator account in `prepare` or `enforce`. Creating a student account alone gives it no cohort membership.

1. Open **Admin → Cohorts**. Select the cohort by code and term or choose **Create a cohort**. Save a name, unique code, academic term and optional program. New cohorts start as drafts.
2. Choose **Add students** and select active students. To match existing accounts by email, upload a UTF-8 CSV with an `email` column, choose **Preview CSV**, check skipped rows and choose **Select matched students**. Choose **Review changes** and **Confirm changes**.
3. Choose **Assign courses**. Search by title or educator and select all intended courses, including across pages. Choose **Review changes**. Check the cohort code, each course title, educator and short ID, even when the number of new grants is zero. Choose **Confirm changes**.
4. For a draft, choose **Activate cohort** once at least one active student and one course are linked. Review the gains, losses and students left without courses, then confirm. In `prepare`, activation changes the proposed register while the catalog stays open.
5. Check **Assigned courses** and have each educator verify the **Student Register** for their course. Later additions to an active cohort inherit its enabled courses. Linking another course includes every active member with an active student account.

To bring a withdrawn student back, use **Add students**. Search and CSV matching both mark eligible students as **Previously withdrawn**. Review and confirm to reactivate the same membership and preserve its audit history. Only active student accounts qualify. CSV reports active, suspended and completed memberships as `existing`. To change those memberships, select them in the member list.

To move active members between two active cohorts, select the students in the source register, choose **Transfer** and select the destination. Review the effect before confirming. The server withdraws the source memberships and activates the destination memberships together. If another change invalidates the preview, reload and review again.

The [cohort administration API](07-api-reference.md#cohort-administration) backs these controls. The [approved roster file](cohort-pilot.md#approved-roster-file) uses UUID pairs for an independent comparison and cannot be used for email matching.

### Before migration

1. Record the server and client releases. Check the current Alembic head. Rehearse [backup and recovery](disaster-recovery.md) on a disposable restore of the appropriate release.
2. From `backend/`, run `python -m app.scripts.cohort_inventory` against the intended database. It reports aggregate counts only. Device drafts and local browser queues cannot be counted by a server query. Ask pilot operators to check those devices separately.
3. Obtain the approved student and course lists. Old local roster rows, legacy transaction logs, grades and catalog counts are insufficient evidence of membership. Preserve unowned legacy stores in isolation.
4. Verify that one institution controls this deployment. Campus forwarding is one-way and cannot distribute administrator placement changes.
5. [Migrate the restored copy](08-deployment.md#upgrading-the-sync-engine) before running [readiness checks](cohort-pilot.md#preflight). Review unassigned learners, unlinked courses, duplicate paths and students with past work. Test overlapping grants, loss of the last grant, a lost receipt, a pending upload and a transfer. Keep restricted deployments on a compatible restricted build or block learner traffic at the proxy during recovery.

### Acceptance example

A cohort of 45 students linked to four subjects creates 45 memberships and four course links. With no overlap, the result is 180 accessible student and course pairs. A student also receiving one subject from an elective cohort keeps that subject after leaving the first cohort. Withdrawing from both ends new access without deleting the submitted work.

### Delivery order

1. Read-only inventory, opt-in configuration and policy.
2. Database migration, membership changes, history and access queries.
3. Administrator API, CSV matching, review and placement screens.
4. First sign-in, course access, protected media and sync checks.
5. Account-specific offline access, revocation and recovery.
6. Teacher roster, grades and current enrollment counts.
7. Full rehearsal, release checks and operating instructions.

Relevant code includes `backend/app/core/config.py`, `backend/app/scripts/cohort_inventory.py` and `backend/tests/test_cohort_rollout.py`. Follow [the sync contract](06-sync-engine.md) for old transactions.

## Access enforcement

`backend/app/core/dependencies.py` guards individual reads. The catalog filters before pagination. `backend/app/routers/access.py` returns a full account grant list under a shared placement lock. Grade polling, downloads of the student's own work and the grade stream preserve personal history. The stream checks the token, account status and student role at each heartbeat and closes when validation fails. Shared courses keep the owner's grading authority following withdrawal.

In enforced mode `backend/app/routers/media.py` replaces the static uploads mount. Test the final proxy and storage configuration so clients cannot retrieve protected course files outside this application. Existing copies on disconnected devices or third-party services cannot be recalled by an API change. See [course access](07-api-reference.md#course-access).

### Unlinking a course before deletion

In `prepare` and `enforce`, an educator receives HTTP 409 when deleting a course with an enabled link to any cohort. Draft and archived cohorts retain their links even though they grant no access.

1. In **Admin → Cohorts**, open each linked cohort. For an archived cohort, choose **Restore to draft** and confirm. The cohort remains inactive.
2. Under **Assigned courses**, select the course and choose **Unlink selected courses**. Review the effect on students before choosing **Confirm changes**.
3. Once every link is disabled, the owning educator can retry deletion. Soft deletion also hides the course's submission history. To end access while retaining visible history, stop after unlinking.

See `backend/app/routers/courses.py`, `backend/app/services/cohorts.py` and `frontend/src/components/admin/CohortManagement.tsx`.

### Recording playback

The player requests protected files on demand. A learner can cancel the transfer or retry a failed download. Playback uses the whole file in memory and requires connectivity to start a new download. Uploaded audio uses the original recording when possible because the default backend image generates a placeholder for derived MP3s. Test real encoding and playback before depending on converted video soundtracks.

## Upgrading a learner device

Deploy the access endpoint before installing the upgraded client. Keep the old account store intact until pending work and any legacy rows are reconciled. Until the first successful access check, a student can use courses and lessons cached for that account, write notes and queue answers, quizzes and completion offline.

The tradeoff is that an upgraded device can still show a course the student has since lost. In `enforce`, the server refuses new work for that course at sync. The device keeps the work for review. A damaged or wrong-account snapshot blocks course access until a verified refresh succeeds.

A disconnected device can use its last verified snapshot until it reconnects. Withdrawing a student cannot recall copies on a disconnected device. After reconnect, verify **My Courses** and **My work** separately. A failed access refresh preserves the last good copy. In `enforce`, a verified empty snapshot removes cached course material while retaining the learner’s answers and files. In `off` and `prepare`, an empty list in the snapshot means the catalog is open. See [the recovery procedure](06-sync-engine.md#refreshing-course-access).

## Report definitions

These definitions apply in `prepare` and `enforce`. In `off`, student accounts show catalog counts and educators can still open grading history. Placement counts and cohort registers are unavailable.

| Screen | Population and calculation |
| --- | --- |
| Admin overview | All student accounts equal placed active students plus active students with no course plus suspended students. Each learner counts once regardless of overlaps. |
| Account details | The course total is independent of the five preview rows. A shared course shows all applicable sources. In preparation mode these are proposed grants. |
| Admin cohort | Distinguish active members on active accounts from suspended memberships, completed memberships, withdrawals and active memberships on suspended accounts. Draft and archived cohorts grant no course access. |
| Student Register | Unique active students for the educator’s selected course and optional cohort, including students with no work. |
| Assignment totals | Eligible students come from the filtered register. Missing work equals eligible students minus distinct students with an accepted answer for this assessment. An educator’s pending grade does not erase the received answer. A conflict stays visible for review but counts as missing until the server confirms an answer. |
| Grades | Grades are percentages. Only confirmed grades contribute to the assignment average. Zero counts, an ungraded submission does not. Historical work stays available for grading independently of current headcounts. |

These are current counts based on the latest downloaded data. They do not reconstruct membership at a past deadline. The report withholds missing counts and names while offline, after an incomplete refresh or when a received answer lacks a student ID. Reconnect and refresh before acting on missing work. Class-wide completion is unavailable until the server can read per-learner progress. An open catalog alone never establishes membership.
