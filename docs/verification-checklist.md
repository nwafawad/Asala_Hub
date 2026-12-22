# Verification checklist

Manual checks that automated tests cannot settle. Tick a box only after seeing the expected result on a real device or the actual deployment, and add the date, device and commit beside it. If a check fails, leave it open and record the problem in the [roadmap](12-roadmap-and-known-gaps.md).

Current baseline: commit `b1e0133`, live on Vercel and Render since 21 December 2026 with CI passing. Nothing below has been ticked yet.

Use test accounts and disposable data. Never use a real student's account for a reset or storage test.

## 1. Sign-in after a password reset (do first)

[PR 43](https://github.com/nwafawad/asala_hub/pull/43) changed how unsent work is protected and has only run in simulated browsers. Use a physical phone.

- [ ] **V-1 Recover straight away.** Offline, submit an answer with an attachment. Reset that student's password as admin. Go online, sign in with the new password and enter the old one when asked. The answer and file reach the server once.
- [ ] **V-2 Wrong old password.** Enter an incorrect previous password. The app reports it, the work stays on the device and the correct password still works afterwards.
- [ ] **V-3 Recover later.** Choose **Continue and recover later**, then use **Recover saved work** at the top of the app. The earlier answer becomes readable.
- [ ] **V-4 Two answers.** After skipping recovery, submit a newer answer to the same assignment, then recover the old one. Both appear in **My work** and only the newer one uploads.
- [ ] **V-5 New password offline.** After V-1, sign out, go offline and sign in with the new password. Saved courses and work open.
- [ ] **V-6 Low storage.** Repeat V-1 on a phone that is almost full. If sign-in or recovery fails, the saved work is still there after space is freed.
- [ ] **V-7 Second tab.** With an assignment open in one tab, reset the password and sign in from another. The first tab pauses saving and shows a sign-in notice.
- [ ] **V-8 Arabic.** Repeat V-1 and V-3 in Arabic. The text is translated and laid out right to left.

## 2. Offline courses and sync

- [ ] **V-9 First launch after the update.** On a device with courses saved before 16 December 2026, open the updated app offline. The courses appear and an answer can be queued. If no such device exists, record this as not testable.
- [ ] **V-10 Offline to server.** Submit offline, reconnect and wait for **Submitted**. The educator sees the same text and file.
- [ ] **V-11 Weak connection.** Repeat V-10 on a poor mobile connection. The app retries and the server holds one submission.
- [ ] **V-12 Old app versions.** Pilot users have closed their open Asala Hub tabs and reopened the app. A tab on an older version can overwrite saved work.
- [ ] **V-13 Install.** Install the app on an Android phone, restart it offline and sign in.

More cases: [login and reconnect checks](10-testing.md#login-and-reconnect-checks).

## 3. Cohorts

Run these on a disposable deployment with `COHORT_MODE=prepare`. The cohort console is unavailable in `off`.

- [ ] **V-14 Reactivate by CSV.** Withdraw a student, then import a CSV with their email. They are offered for the cohort and become active after the reviewed change.
- [ ] **V-15 Reactivate by search.** Repeat V-14 with the student picker.
- [ ] **V-16 Restricted access.** Before any live use of `enforce`, complete the [cohort pilot runbook](cohort-pilot.md), including institution approval.

## 4. Live deployment

- [ ] **V-17 Cohort setting.** `COHORT_MODE` on Render is the value you intend. Keep it `off` until V-16 is done.
- [ ] **V-18 Admin credentials (S-8).** The default admin password is rejected on the live site, and any exposed credential has been replaced.
- [ ] **V-19 Allowed origins (S-9).** The live site can sign in and sync, and the backend allows only the origins in use.
- [ ] **V-20 Backup (B-1).** A recent backup of the hosted database exists outside the host, and a protected copy of its recovery key is kept separately.
- [ ] **V-21 Restore (T-1, B-1).** Restore that backup to an isolated database, upgrade it and sign in. Follow [disaster recovery](disaster-recovery.md).

## 5. Before a pilot

- [ ] **V-22 Load (T-5).** 500 concurrent sync requests succeed with the server under 8 GB of RAM.
- [ ] **V-23 Packet loss (T-4).** Offline submission completes in a real browser with 15% packet loss.
- [ ] **V-24 Language and accessibility.** Switching between English and Arabic takes under 200 ms, and the main student screens work by keyboard and screen reader.
- [ ] **V-25 Full walkthrough.** Complete the [pilot smoke test](10-testing.md#pilot-smoke-test) with a student, an educator and an admin.

IDs in brackets refer to the [roadmap](12-roadmap-and-known-gaps.md) and [security weaknesses](09-security.md#known-weaknesses-prioritised).
