# Asala Hub Documentation

This folder is the single source of truth for **what Asala Hub is, how it is built today, and where it is going**. It is written for two audiences at once: human contributors and AI coding agents who need to pick up the work without prior context.

> **Ground rule used throughout these docs:** the *code* is the current state. Where the code and the SRS v3.0 (Software Requirements Specification, 31 Jul 2026) disagree, the docs describe what the code does and record the difference as a gap in [12-roadmap-and-known-gaps.md](12-roadmap-and-known-gaps.md).
>
> These guides describe the checkout, including single-request login and session recovery. The [backend review record](backend-hardening.md) and historical sprint reports describe the revisions they tested. Check the deployed API before assuming the new client and server are live.

## Sign-in and sync diagrams

| Question | Diagram |
| --- | --- |
| Did my assignment reach the server? | [From draft to receipt](sign-in-and-sync.md#what-happens-to-my-assignment) |
| Why does the app sometimes ask for a password? | [Offline sign-in and session reuse](03-frontend.md#choosing-a-session-offline) |
| How does login avoid a second request? | [Login and token rotation](09-security.md#online-login-and-token-rotation) |
| How does the backend verify the profile? | [Password check and session issuance](04-backend.md#servicesauth_servicepy) |
| Which records change when I sign in again? | [Session and queue storage](05-data-model.md#session-and-queue-storage) |
| How does a pending upload survive an expired token? | [Reconnect decision tree](06-sync-engine.md#reconnecting-with-queued-work) |
| Is a delay caused by server startup or authentication? | [Timing checks](08-deployment.md#diagnosing-a-slow-sign-in) |

## Start here

| If you want to... | Read |
| :--- | :--- |
| See what the backend reviews fixed and how it was verified | [Backend hardening and re-audit](backend-hardening.md) |
| Upgrade existing installations or reconcile campus grades | [Upgrade order](08-deployment.md#upgrading-the-sync-engine) and [blocked deliveries](05-data-model.md#campus-decisions-and-failed-delivery) |
| Reconcile institution rosters and rehearse restricted rollback | [Cohort pilot runbook](cohort-pilot.md) and [local rehearsal](cohort-rehearsal.md) |
| Assign a group of courses to a cohort | [Administrator walkthrough](cohorts.md#assigning-several-courses-to-one-cohort) and [access modes](cohorts.md#rollout-contract) |
| Check student work after a withdrawal or transfer | [Access and recovery checks](10-testing.md#learner-access-and-recovery) and [register checks](10-testing.md#register-and-reporting-checks) |
| Understand the product, users and scope | [01-product-overview.md](01-product-overview.md) |
| See the whole system on one page | [02-architecture.md](02-architecture.md) |
| Work on the Next.js PWA | [03-frontend.md](03-frontend.md) |
| Check guest animations, loading and reduced motion | [Landing page](03-frontend.md#public-landing-page) and [browser checks](10-testing.md#landing-page-checks) |
| Understand submission, grading and unsent work | [Assignments and grading](03-frontend.md#assignments-and-grading) and [storage warnings](03-frontend.md#storage-warnings-and-local-data) |
| Operate the online admin console | [Navigation, errors and retries](03-frontend.md#admin-console) |
| Work on the FastAPI service | [04-backend.md](04-backend.md) |
| Change the database or IndexedDB schema | [05-data-model.md](05-data-model.md) |
| Touch offline sync or conflict handling | [06-sync-engine.md](06-sync-engine.md) |
| Call or add an HTTP endpoint | [07-api-reference.md](07-api-reference.md) |
| Run, deploy, or set up a campus server | [08-deployment.md](08-deployment.md) |
| Review authentication, encryption and RBAC | [09-security.md](09-security.md) |
| Run or write tests | [10-testing.md](10-testing.md) and [sync resilience](sync-resilience.md) |
| Check a release by hand on real devices | [Verification checklist](verification-checklist.md) |
| Map SRS requirements to code and status | [11-requirements-traceability.md](11-requirements-traceability.md) |
| Know what is broken, missing or next | [12-roadmap-and-known-gaps.md](12-roadmap-and-known-gaps.md) |
| Restore from backup or recover a node | [disaster-recovery.md](disaster-recovery.md) |
| Look up a term | [glossary.md](glossary.md) |

Agents should also read [`/AGENTS.md`](../AGENTS.md) at the repository root: it lists the conventions, commands and traps to know before changing code.

## Reading order for a new contributor

1. [01-product-overview.md](01-product-overview.md) (10 min) for the why.
2. [02-architecture.md](02-architecture.md) (15 min) for the shape of the system.
3. [06-sync-engine.md](06-sync-engine.md) (20 min). Sync is the heart of the product and the area with the most subtle behaviour.
4. Whichever of frontend/backend you are touching.
5. [12-roadmap-and-known-gaps.md](12-roadmap-and-known-gaps.md) before you pick work, so you do not rediscover a known bug.

## Diagrams

GitHub renders the [Mermaid](https://mermaid.js.org/) diagrams inline. The sync guide also includes decision steps and state tables.

| Diagram or walkthrough | Location |
| :--- | :--- |
| Use cases per role | [01-product-overview.md](01-product-overview.md#use-cases) |
| System context and containers | [02-architecture.md](02-architecture.md#system-context) |
| Deployment topologies (cloud, campus, Render/Vercel) | [08-deployment.md](08-deployment.md#topologies) |
| Frontend provider tree and component map | [03-frontend.md](03-frontend.md#provider-tree) |
| Backend layering | [04-backend.md](04-backend.md#layering) |
| Auth and token rotation sequence | [09-security.md](09-security.md#online-login-and-token-rotation) |
| PostgreSQL ER diagram | [05-data-model.md](05-data-model.md#entity-relationship-diagram) |
| Offline submission and sync sequence | [06-sync-engine.md](06-sync-engine.md#end-to-end-sequence) |
| Server-side sync decision flow | [06-sync-engine.md](06-sync-engine.md#server-decision-flow) |
| Client sync state machine | [06-sync-engine.md](06-sync-engine.md#client-sync-state-machine) |
| Campus mode push | [06-sync-engine.md](06-sync-engine.md#campus-mode-cloud-push) |
| Backup and health flow | [08-deployment.md](08-deployment.md#backups-and-health) |

## Keeping these docs current

- When you change behaviour, update the doc that describes it in the same pull request.
- When you fix an item in [12-roadmap-and-known-gaps.md](12-roadmap-and-known-gaps.md), delete or strike it there and update the status in [11-requirements-traceability.md](11-requirements-traceability.md).
- Cite code as repository-relative paths (for example `backend/app/services/sync_service.py`) so links survive moves of the repo.
