# Glossary

| Term | Meaning in Asala Hub |
| :--- | :--- |
| **Asala Hub** | The product: offline-first LMS for Sudanese institutions |
| **PWA** | Progressive Web App; the Next.js client installed from the browser |
| **Service worker (SW)** | `frontend/public/sw.js`; caches the app shell and GET responses |
| **IndexedDB / Dexie** | Browser database / the wrapper library used (`frontend/src/lib/db.ts`) |
| **Transaction log** | Queue of offline mutations (`transactionLogs` in Dexie; `transactionlog` table on the server) |
| **Transaction** | One log entry as sent to `POST /sync` |
| **Batch** | Up to 50 transactions in one sync request |
| **Server sequence** | Monotonic number assigned by Postgres sequence `tx_log_server_seq` to each accepted transaction |
| **Idempotency** | Re-sending the same `transaction_id` returns the original result instead of applying twice |
| **Rehydrate** | Pull courses/modules from the REST API into Dexie (`lib/rehydrate.ts`) |
| **LWW** | Last-Write-Wins; the SRS conflict policy name. The code implements arrival-order + version merge + educator-wins |
| **BR-4** | Business rule: educator grade writes win; graded submissions are immutable to students |
| **BR-6** | Business rule: line-based three-way merge of stale student edits |
| **Conflict** | `Submission.sync_status == 'conflict'`; listed and resolved by admins |
| **Campus mode** | `CAMPUS_MODE=true`: a local (on-premises) backend pushes its log to a cloud backend |
| **Campus / edge node** | A Docker host on an institution's LAN |
| **Offline session** | Login without network; token `offline-token-<ts>`; cannot sync |
| **PIN** | Optional 4-digit quick unlock after idle timeout |
| **SSE** | Server-Sent Events, used for grade push (`/assignments/my-submissions-stream`) |
| **Module** | A unit of course content: reading, audio, video, PDF, quiz, or assignment |
| **Syllabus** | Ordered module list for a course (`GET /courses/{id}/modules`) |
| **Cohort** | Educator-defined student group; client-only today |
| **Media variants** | `{original, audio, summary}` produced by the transcoding pipeline |
| **RPO / RTO** | Recovery Point / Time Objective for backups (24 h / 4 h cloud, 24 h campus) |
| **SRS** | Software Requirements Specification v3.0 (31 Jul 2026), the requirements baseline |
| **FR / NFR** | Functional / non-functional requirement IDs from the SRS |
