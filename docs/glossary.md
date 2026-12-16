# Glossary

| Term | Meaning in Asala Hub |
| :--- | :--- |
| **Asala Hub** | The product: offline-first LMS for Sudanese institutions |
| **PWA** | Progressive Web App; the Next.js client installed from the browser |
| **Service worker (SW)** | `frontend/public/sw.js` caches public shell assets and forwards background sync notifications to open windows. |
| **IndexedDB / Dexie** | Browser database / the wrapper library used (`frontend/src/lib/db.ts`) |
| **Transaction log** | Queue of offline mutations (`transactionLogs` in Dexie; `transactionlog` table on the server) |
| **Transaction** | One log entry as sent to `POST /sync` |
| **Batch** | Up to 50 transactions in one sync request |
| **Server sequence** | Unique server-assigned number. Concurrent transactions may commit out of allocation order. |
| **Submission revision** | The server version of one submission. Edits, grading and admin decisions advance it. The campus relay uses it to deliver dependent changes in order. |
| **Assessment generation** | A counter on the module that advances when an assessment is retired. It keeps an offline answer for the old task separate from a replacement task with the same ID. |
| **Receipt** | Confirmation that one server accepted a particular transaction. A campus receipt confirms local acceptance. Cloud delivery is tracked separately. |
| **Answer sequence** | `answer_sequence` identifies the accepted transaction behind the current answer on that site. Grading preserves it. An admin replacement sets it to zero. |
| **Reviewed answer** | `reviewed_answer` is the campus digest of the answer text, target, author, deletion flag and ordered file identities. The cloud checks it before applying a grade. |
| **Idempotency** | Replaying an accepted transaction from the same actor with the same mutation returns the original receipt. |
| **Rehydrate** | Pull courses, full modules and visible submissions into the active account cache while protecting unsent changes. |
| **LWW** | Last-Write-Wins; the SRS conflict policy name. The code implements arrival-order + version merge + educator-wins |
| **BR-4** | A scored answer stays locked to student changes. **Needs Revision** records feedback. A replacement requires admin review. |
| **BR-6** | Stale edits may merge by line. A correction with a known base can replace an earlier contribution. Ambiguous edits go to review. |
| **Conflict** | `Submission.sync_status == 'conflict'`; listed and resolved by admins |
| **Campus mode** | With `CAMPUS_MODE=true`, the campus server forwards accepted changes to the paired cloud receiver at `POST /sync/campus`. |
| **Blocked delivery** | A permanent rejection or inconsistent receipt holds a campus transaction for [operator review](05-data-model.md#campus-decisions-and-failed-delivery). |
| **Campus / edge node** | A Docker host on an institution's LAN |
| **Offline sign-in** | The device verifies a password locally. It can reopen a matching saved server session or create a local-only session. |
| **Offline session** | Local-only access marked by `offline-token-<ts>`. Use [Sign in to sync](sign-in-and-sync.md) to enable uploads. |
| **Offline verifier** | An account UUID encrypted under the password-derived key. It lets this device check the password without sending it to a server. |
| **Access token** | A short-lived server credential for protected API calls. |
| **Refresh token** | A server credential that can obtain a new access and refresh pair. Rotation revokes the previous refresh token. |
| **PIN** | Optional four-digit unlock for the local screen. Server sign-in requires account credentials. |
| **SSE** | Server-Sent Events. The optional grade stream exists and the browser currently polls for grades. |
| **Module** | A unit of course content: reading, audio, video, PDF, quiz, or assignment |
| **Syllabus** | Ordered module list for a course (`GET /courses/{id}/modules`) |
| **Cohort** | Administrator-managed group of students that can be linked to several courses. [Placement](03-frontend.md#admin-cohort-setup) is separate from account creation. |
| **Course grant** | A student with an active account and membership in an active cohort qualifies for each linked, available course. Any remaining enabled link through such a cohort keeps the course accessible under enforcement. |
| **Course access snapshot** | [Verified account record](06-sync-engine.md#refreshing-course-access) that tells the app whether the catalog is open or restricted and, when restricted, which courses are available. |
| **Student Register** | Read-only [course roster](cohorts.md#report-definitions) that counts each eligible learner once, including those with no submissions. Available in `prepare` and `enforce`. |
| **Media variants** | `{original, audio, summary}` produced by the transcoding pipeline |
| **RPO / RTO** | Recovery Point / Time Objective for backups (24 h / 4 h cloud, 24 h campus) |
| **SRS** | Software Requirements Specification v3.0 (31 Jul 2026), the requirements baseline |
| **FR / NFR** | Functional / non-functional requirement IDs from the SRS |
