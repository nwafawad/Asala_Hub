# Asala Hub — Sprint Progress Report

> **Historical record.** This report is a snapshot of Sprints 1 to 3 (13 Jul to 2 Aug 2026). The frontend links below point to the earlier layout preserved in commit `02ff0ba` before the app was restructured. For the current code map see [docs/02-architecture.md](docs/02-architecture.md) and for open work see [docs/12-roadmap-and-known-gaps.md](docs/12-roadmap-and-known-gaps.md).

**Date of Report:** July 29, 2026
**Current Phase:** Sprint 3 (Grading Loop & UI Polish) 100% Completed

---

## Executive Summary
As of today (Wednesday, July 29, 2026), **Sprint 1 (Foundation)**, **Sprint 2 (Offline Sync Engine)**, and **Sprint 3 (Grading Loop, Student Workspaces, Security, & UI Polish)** are fully completed.

### Sprint 3 Key Deliverables & Accomplishments:
* **Student Assignment Hub & Workspace (`/?tab=assignments`):** Interactive selection grid (`AssignmentListView.tsx`), drag-and-drop file attachment dropzone, single-click attachment deletion (`Trash2`), 1.5s debounced autosave, version snapshot history, official **Grade Recorded Cards** (`Score / MaxScore`), instructor feedback callouts, and printable cryptographic submission receipts.
* **Dynamic GPA & Analytics Engines:** 100% data-driven GPA calculation on a 4.0 scale from graded IndexedDB submissions (`ProgressTracker.tsx`) and dynamic educator analytics (pass rates, completion rates, A/B/C grade distribution breakdowns).
* **Cryptographic Re-Authentication & Security:** AES-GCM token decryption password verification, 1-second loading spinner delay (`ReAuthModal.tsx`), wrong password error feedback, 2-step PIN setup (`New PIN` + `Confirm PIN`) in `SettingsView.tsx`, and `InfoTooltip` question mark popovers.
* **Active Session Keep-Alive:** Background session extension on tab navigation (`HomeContent.tsx` & `AuthContext.tsx`) eliminating unwanted re-auth popups during active usage.
* **Fixed Layout & Accessibility Polish:** Pinned navigation sidebar (`sticky top-0 h-screen`), single-line button formatting (`whitespace-nowrap`), and full replacement of spec status pills with accessible bottom-positioned `InfoTooltip` question mark icons across all views.

---

## 📋 Detailed Progress Checklist

### Sprint 1 — Foundation (Mon Jul 13 – Sun Jul 19)
- [x] **Mon 7/13**: Repo + `docker-compose.yml` (FastAPI, Postgres; **NFR 7 Multi-Environment Dockerization**); SQLModel schema — User, Course, Module, Assignment, Submission, TransactionLog; first Alembic migration
- [x] **Tue 7/14**: Auth: JWT register/login, bcrypt hashing, role field (**FR 5.1 / RBAC Auth Guards**)
- [x] **Wed 7/15**: Course + Module CRUD (**FR 1.2 Offline Course Navigation**, **FR 5.1 Offline Lesson Compiling**); seed script
- [x] **Thu 7/16**: Next.js scaffold (App Router + Tailwind CSS); layout shell with persistent Sync Status indicator
- [x] **Fri 7/17**: Educator dashboard (**FR 5.1**) + student dashboard (**FR 1.2**), wired end to end
- [x] **Sat 7/18**: PWA manifest + Workbox service worker registration — app-shell precache (**FR 1.1 Local Static Asset Caching**, **NFR 4 Lightweight Storage Footprint**)
- [x] **Sun 7/19**: Sprint Review & Online Demo Flow

---

### Sprint 2 — Offline Sync Engine (Mon Jul 20 – Sun Jul 26)
- [x] **Mon 7/20**: Add Dexie.js; define local schema mirroring TransactionLog + Course/Module cache table (**FR 2.1 Local IndexedDB Write**, **FR 2.2 Transaction Log Queueing**)
- [x] **Tue 7/21**: Extend Workbox to runtime-cache Course/Module API responses (**FR 1.1 Local Static Asset Caching**, **FR 1.2 Offline Course Navigation**)
- [x] **Wed 7/22**: Offline-aware assignment submission: write to Dexie + create timestamped TransactionLog entry (**FR 2.1 Local IndexedDB Write**, **FR 2.2 Transaction Log Queueing**)
- [x] **Thu 7/23**: Network status detection (`online`/`offline` events + heartbeats); trigger `syncNow()` on reconnect (**FR 3.1 Network Status Detection**)
- [x] **Fri 7/24**: Build delta payload from unsynced logs, batch into compressed JSON, POST to FastAPI `/sync` endpoint (**FR 3.2 Delta Payload Transmission**, **NFR 4 Lightweight Storage Footprint**)
- [x] **Sat 7/25**: Wire success/failure handling, status UI updates, retries (**FR 3.3 Conflict State Resolution**, **NFR 6 Fault-Tolerant Network Resiliency**)
- [x] **Sun 7/26**: Sprint Review (Demonstrate offline submission to Postgres sync)

---

### Sprint 3 — Grading Loop, Polish, Triage (Mon Jul 27 – Sun Aug 2)
- [x] **Mon 7/27**: Educator: submissions list & grading UI (`GradeBook.tsx`, `SubmissionGrader.tsx`, **FR 5.2 Asynchronous Grade Updating**)
- [x] **Tue 7/28**: Student: sync progress tracker & metrics refactoring (`ProgressTracker.tsx`, dynamic 4.0 GPA scale, `AssignmentListView.tsx`, `AssignmentWorkspace.tsx` drag-and-drop & printable receipts; **FR 2.1**, **FR 2.2**)
- [x] **Wed 7/29**: Triage checkpoint, Requirement Traceability (§9 & §4) & UI Polish:
  - Strip legacy `§X.X` section numbers from all rendered UI titles, tooltips, and status badges
  - Correct SRS traceability: Re-trace Message Catalog to SRS §3.1, LZ payload compression to SRS §2.5 (exceeding spec via lossless encoding), and backup sidecar to SRS §2.5 & §3.4
  - Preserve/update internal developer code comments with exact SRS FR 1.1–FR 7 and NFR 1–7 titles
  - Document Deferred Scope (**FR 6.1 Portfolio Studio Creation**, **FR 7 Marketplace Checkout Processing**) in README.md tables while omitting from UI
  - Fixed sidebar positioning (`sticky top-0 h-screen`), `whitespace-nowrap` single-line buttons
  - ReAuthModal AES-GCM decryption password verification (**NFR 1 Local Offline Data Security**)
  - Docker frontend container rebuilt and verified (`npm run build` code 0; **NFR 7**)
- [ ] **Thu 7/30**: Stretch item part 1 (**FR 4.1 Automated Media Interception**, **FR 4.2 Video-to-Audio/Text Compression**)
- [ ] **Fri 7/31**: Stretch item part 2 / buffer (**NFR 3 Bidirectional Internationalization**)
- [ ] **Sat 8/1**: Bug bash & simulated packet-loss resilience testing (**NFR 6 Fault-Tolerant Network Resiliency**)
- [ ] **Sun 8/2**: Clean deploy validation & backup demo video (**NFR 7 Multi-Environment Dockerization**)

---

## 🛠️ Summary of Active Codebase References

### Backend Services
*   **Infrastructure (Core Config, DB Connection, Security):**
    *   Database Engine Setup: [database.py](backend/app/core/database.py)
    *   System Configurations: [config.py](backend/app/core/config.py)
    *   Security & JWT Cryptography: [security.py](backend/app/core/security.py)
    *   Auth Guards & Dependencies: [dependencies.py](backend/app/core/dependencies.py)
*   **Database Models Package:** [models/](backend/app/models) (including `user.py`, `course.py`, `module.py`, `assignment.py`, `transaction.py`)
*   **API Router Controllers:** [routers/](backend/app/routers) (including `auth.py`, `courses.py`, `modules.py`)
*   **Pydantic Validation Schemas:** [schemas/](backend/app/schemas) (including `auth.py`, `courses.py`, `modules.py`)
*   **Database CRUD Services:** [crud/](backend/app/crud) (including `user.py`, `courses.py`, `modules.py`)


### Frontend Client
*   **Root Layout:** [layout.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/app/layout.tsx)
*   **Layout Shell:** [LayoutShell.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/LayoutShell.tsx)
*   **Web App Manifest:** [manifest.ts](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/app/manifest.ts)
*   **SW Registration Component:** [ServiceWorkerRegister.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/ServiceWorkerRegister.tsx)
*   **Connectivity context:** [connectivity-context.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/lib/connectivity-context.tsx)
*   **API Client:** [api.ts](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/lib/api.ts)
*   **Auth Context:** [auth-context.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/lib/auth-context.tsx)
*   **Login Page:** [login/page.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/app/login/page.tsx)
*   **Register Page:** [register/page.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/app/register/page.tsx)
*   **Dashboard Router:** [dashboard/page.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/app/dashboard/page.tsx)
*   **Home Redirect View:** [page.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/app/page.tsx)
*   **Educator Dashboard:** [EducatorDashboard.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/EducatorDashboard.tsx)
    *   [CourseOutline.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/educator/CourseOutline.tsx)
    *   [ModuleEditor.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/educator/ModuleEditor.tsx)
    *   [CourseConfig.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/educator/CourseConfig.tsx)
    *   [ContentBlock.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/shared/ContentBlock.tsx)
*   **Student Dashboard:** [StudentDashboard.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/StudentDashboard.tsx)
    *   [CourseCatalog.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/student/CourseCatalog.tsx)
    *   [CourseViewer.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/student/CourseViewer.tsx)
    *   [LessonNav.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/student/LessonNav.tsx)
    *   [LessonContent.tsx](https://github.com/nwafawad/Asala_Hub/blob/02ff0ba655375f4fc1b3944eb407c0c467c822c8/frontend/components/student/LessonContent.tsx)
