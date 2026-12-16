# Single-server cohort rehearsal

On 16 December 2026 a local rehearsal used synthetic accounts, PostgreSQL 16 and a production build of the web app on loopback. Two independent Chrome profiles simulated two devices. The [pilot runbook](cohort-pilot.md) describes the checks a school still needs to perform with its own data.

## Verification environment

The full local runs passed 249 backend tests with PostgreSQL enabled and 179 frontend tests. The TypeScript check, linter and production build passed. See [testing instructions](10-testing.md#single-server-pilot-rehearsal) for the commands. Production settings and institutional data were outside this rehearsal.

## Placement through the API

`backend/tests/test_cohort_pilot.py` exercises the API on SQLite and a freshly migrated PostgreSQL schema. It reduces bcrypt cost inside the import test only. The test cannot predict the time needed to issue passwords at production cost.

| Action | Result |
| --- | --- |
| Import 45 learners, including two with the same name, then retry with the same recovery key | Same import result and one creation audit event |
| Activate a draft with all 45 learners and four courses from two educators in one reviewed request | 180 new grants. Every learner signed in and saw four courses. Each owner saw exactly 45 student IDs per course. Cross-owner reads were denied. |
| Repeat the placement confirmation after a simulated lost response | Same receipt and no second placement event |
| Add a late student, then link a fifth course | The new student inherited four courses. All five registers then contained 46 distinct learners. |
| Change the destination after reviewing a transfer | The server returned 409. Both membership lists stayed intact. |
| Withdraw both sources of access to one graded assignment in sequence | The first withdrawal kept access. The second blocked new work. The learner and owner could still read the single answer graded 80%. |

Two further tests check cost and consistency. `backend/tests/test_cohort_sync.py` requires at most ten SELECTs and one membership query for fifty activity records. `backend/tests/test_course_roster_postgres.py` splits 101 same-name learners with two grants each across pages of 100 and one. Each page still scans matching grants for its revision. See G-17 in [known gaps](12-roadmap-and-known-gaps.md).

## Narrow-screen browser checks

The browser database started with 45 students, four courses and one extra grant through a second identically named cohort. The app ran in `enforce` on one authority.

- At 320 CSS pixels, the learner signed in by keyboard with a temporary password, set a personal password and opened four courses. The English and Arabic lists fit the viewport. After upgrading the shell the Arabic lesson viewer and assignment action also fit at 320 pixels.
- One profile opened a cached lesson offline and saved an Arabic note. After withdrawal, the connected profile refreshed to an empty list with placement guidance. The offline lesson remained available until reconnect. On reconnect the viewer closed and the Arabic placement guidance appeared.
- Reinstating the membership restored four courses on both profiles. The note returned with the lesson. The profile also retained the note across the shell upgrade from `asala-lms-v9` to `asala-lms-v10`.
- The educator saw three owned courses. The shared register showed 45 learners. Choosing the second cohort by its code narrowed the list to one learner with both grant sources. The Arabic page fit the same viewport.
- The administrator saw 45 placed learners, four linked subjects and two distinct cohort codes. The Arabic preview named the two selected courses, their educators and the target cohort code. Confirming those links raised the number of paths from 181 to 183 while distinct student and course pairs stayed at 180. Unlinking both restored the initial counts.

## Reconciliation and recovery

The synthetic approval file contained 180 distinct student and course pairs. The [readiness command](cohort-pilot.md#readiness-command) reported 181 grant paths, one overlap and no missing or unexpected pairs.

A PostgreSQL custom-format dump was restored into a separate empty database. Both copies reported migration `s93fa5e23456`, 46 membership rows, two placement receipts and two audit events. Their readiness reports matched. A backend from the preceding restricted revision `a48c957` ran against the restored copy with enforcement on.

1. The learner saw four subjects. An educator could read only their three registers.
2. Removing the last membership blocked catalog entries, direct reads and nested lessons. The four-course comparison exited 1 and flagged four missing pairs and one unplaced learner.
3. Restoring the membership restored the four courses. The comparison exited 0 and matched the original report.

The separate graded-answer checks use the API fixtures above. The browser backup did not contain student answers. Local browser queues are outside a PostgreSQL dump.

## Before a school rollout

Keep restrictions disabled on an existing open deployment until the institution has approved the actual roster, reviewed exceptions, checked device queues and rehearsed recovery on its own restored backup. Test physical devices and the site's network, including interrupted file uploads. Confirm every worker runs the intended release and mode. A disconnected device can retain previously verified material. Paired campus enforcement remains unsupported.
