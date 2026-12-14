# CLAUDE.md

All agent guidance for this repository lives in [AGENTS.md](AGENTS.md). Read it first, then the relevant file in [docs/](docs/README.md).

Quick reminders:

- Backend tests: `cd backend && PYTHONPATH=. pytest -q` (expect 43 passed; pin `sqlmodel==0.0.24`, `sqlalchemy<2.1`, `fastapi<0.116` until requirements are locked).
- Frontend check: `cd frontend && npx tsc --noEmit`, and do not commit the resulting `tsconfig.tsbuildinfo` change.
- The known-issues backlog is `docs/12-roadmap-and-known-gaps.md`; update it when you fix or find something.
