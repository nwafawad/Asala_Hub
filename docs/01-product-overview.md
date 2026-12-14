# 01. Product Overview

## Mission

Asala Hub is an **offline-first learning management system (LMS)** for Sudanese educational institutions whose operations were disrupted by the conflict that began in 2023. Students download course content when a connection is available, study, take quizzes and write assignments with no connection at all, and their work synchronises automatically the next time the device comes online. Educators author courses and grade work the same way; administrators keep the user base, backups and data conflicts under control.

The product thesis from SRS v3.0 §1.4:

> With a low-bandwidth pipeline and offline-first synchronization, at least **3 local organizations** and **5,000 students** will have unbroken educational paths, with a **sync success rate above 85%** on intermittent connections.

Author and owner: Nawaf Ahmed, African Leadership University. Release target: **1.0-MVP**. Development model: Agile, three one-week sprints (13 Jul to 2 Aug 2026); see [`sprint_progress_report.md`](../sprint_progress_report.md).

## Scope at a glance

| In scope (MVP) | Out of scope / descoped |
| :--- | :--- |
| Offline course browsing and reading (text, audio, video, PDF, quiz modules) | Creative Marketplace, Culture Creator and Portfolio Studio. Removed in SRS v3.0 and **must not be rebuilt** unless the owner re-scopes it |
| Offline assignment drafting, submission and quizzes | Payments and checkout |
| Transaction-log queue with automatic sync on reconnect | Real-time collaboration |
| Educator course/module/quiz authoring, offline | Native mobile apps (the PWA is the mobile app) |
| Educator grading, gradebook, cohort roster, analytics | |
| Admin user lifecycle, CSV bulk import, audit trail, conflict resolution, health | |
| Daily database backups, health checks, campus (on-premises) mode | |
| English and Arabic UI with RTL layout | |
| Media transcoding of lecture video to audio and text (**prototype only**) | |

## User classes

| Role | Who | Typical use | Privileges in code |
| :--- | :--- | :--- | :--- |
| **Student** (`UserRole.student`) | Learners in Sudan or displacement settings, low-to-mid digital literacy | Daily. Browse cached courses, read modules, take quizzes, write and submit assignments, track progress | Read courses/modules/assignments; create/edit own submissions through `/sync` |
| **Educator** (`UserRole.educator`) | Professors, teachers, registrars | Weekly. Author courses and modules, grade, monitor cohorts | Owns courses they create; CRUD on own courses/modules/assignments; grade submissions in own courses |
| **System Administrator** (`UserRole.admin`) | DevOps / IT staff of the institution | Constant, background. Users, conflicts, backups, health | All `/admin/*` endpoints. Redirected to `/admin` console in the UI |

Role enum: `backend/app/models/user.py`. RBAC guards: `backend/app/core/dependencies.py`. Frontend role routing: `frontend/src/components/HomeContent.tsx` (admins are redirected to `/admin`).

## Use cases

```mermaid
flowchart LR
    S([Student])
    E([Educator])
    A([System Administrator])

    subgraph Learning["Learning (offline-capable)"]
        UC1[Browse and cache courses]
        UC2[Read modules / play audio]
        UC3[Take quiz]
        UC4[Draft and submit assignment]
        UC5[Track progress and GPA]
    end

    subgraph Teaching["Teaching (offline-capable)"]
        UC6[Build course and modules]
        UC7[Author quiz / assignment]
        UC8[Grade submissions]
        UC9[Manage cohort roster]
        UC10[View performance analytics]
        UC11[Upload lecture video]
    end

    subgraph Operations["Operations (online)"]
        UC12[Create / bulk-import users]
        UC13[Suspend, reactivate, reset password, force logout]
        UC14[Resolve sync conflicts]
        UC15[Review audit trail]
        UC16[Monitor health and backups]
    end

    SYNC{{Synchronize offline data}}

    S --> UC1 & UC2 & UC3 & UC4 & UC5
    E --> UC6 & UC7 & UC8 & UC9 & UC10 & UC11
    A --> UC12 & UC13 & UC14 & UC15 & UC16

    UC3 -. include .-> SYNC
    UC4 -. include .-> SYNC
    UC6 -. include .-> SYNC
    UC7 -. include .-> SYNC
    UC8 -. include .-> SYNC
    UC9 -. include .-> SYNC
    UC14 -. resolves .-> SYNC
```

Every mutation a student or educator makes while offline is written to the local IndexedDB and appended to a transaction log; the *Synchronize offline data* use case drains that log to the server. See [06-sync-engine.md](06-sync-engine.md).

## Functional modules (SRS §2.2)

1. **Institutional learning management (offline-first suite).** Course catalogue, module viewer, assignment workspace, progress tracker. Code: `frontend/src/components/student/*`.
2. **Local-first synchronization and media.** Dexie queue, `SyncContext`, `/sync` endpoint, FFmpeg media pipeline. Code: `frontend/src/context/SyncContext.tsx`, `backend/app/services/sync_service.py`, `backend/app/services/media_service.py`.
3. **Grading and assessment.** GradeBook, SubmissionGrader, SSE grade stream, 4.0-scale progress tracker. Code: `frontend/src/components/educator/GradeBook.tsx`, `backend/app/routers/assignments.py`.
4. **Administration and platform operations.** Admin console, audit trail, backups, campus mode. Code: `frontend/src/components/admin/*`, `backend/app/routers/admin.py`, `scripts/backup.sh`, `backend/app/services/campus_sync_service.py`.

## Operating environment (SRS §2.4 to §2.5)

| Side | Target |
| :--- | :--- |
| Client devices | Android 8+, iOS 14+, Windows 10/11, Linux, macOS; Chrome/Edge 100+, Firefox 102+; ≥4 GB RAM; app must stay under **256 MB** runtime memory |
| Cloud host | ≥2 vCPU, 4 GB RAM, 40 GB SSD; Ubuntu Server 22.04/24.04 LTS |
| Campus server | Desktop tower, i5-class CPU, 8 GB RAM (hard cap 16 GB), 100 GB disk |
| Runtime | Docker Engine 24+, Compose v2.20+, Python 3.11, PostgreSQL 16, Node 20 |
| Network | Must complete sync with up to **15% packet loss** (2G/3G emulation) |

## Key non-functional targets (SRS §5)

| ID | Target |
| :--- | :--- |
| NFR 1 | IndexedDB data encrypted at rest with AES-GCM 256, key from PBKDF2 (310,000 iterations) |
| NFR 2 | Server stack under 8 GB RAM |
| NFR 3 | English/Arabic LTR↔RTL switch under 200 ms without layout breakage |
| NFR 4 | PWA static footprint in browser cache under 20 MB |
| NFR 5 | 500 concurrent sync connections without gateway timeouts |
| NFR 6 | Sync survives 15% packet loss with exponential backoff, no lost or corrupted rows |
| NFR 7 | `docker compose up` on cloud and campus with separate dev and prod configs |

How well the code meets each of these today is tracked in [11-requirements-traceability.md](11-requirements-traceability.md).

## Product direction

The MVP is feature-complete for the core loop (author → cache → work offline → sync → grade). The next phase is **hardening for a real institutional pilot**: closing the security gaps, making campus mode actually forward data, finishing the media pipeline, proving NFR 5 and NFR 6 with load and chaos tests, and adding a server-to-client pull path so devices receive other users' changes. The prioritised list lives in [12-roadmap-and-known-gaps.md](12-roadmap-and-known-gaps.md).
