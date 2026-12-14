# CLAUDE.md

All agent guidance for this repository lives in [AGENTS.md](AGENTS.md). Read it first, then the relevant file in [docs/](docs/README.md).

Quick reminders:

- Run backend tests with `cd backend && PYTHONPATH=. pytest -q`. See [testing](docs/10-testing.md) for PostgreSQL coverage.
- Run `cd frontend && npm test && npx tsc --noEmit --incremental false`. Do not commit `tsconfig.tsbuildinfo` changes.
- The known-issues backlog is `docs/12-roadmap-and-known-gaps.md`; update it when you fix or find something.
