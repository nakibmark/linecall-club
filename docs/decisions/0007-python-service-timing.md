# 0007. Defer the Python intelligence service

Status: Accepted (Mark approved, 2026-12-10)

## Decision
Do not create `services/intelligence` until a feature needs it: scouting ingestion (Phase 6) or optimization (Phase 7). Start with a small, stateless optimizer that takes eligible players, availability, ratings and constraints and returns candidates with scores and explicit infeasibility. Honest note: for 8–20 player rosters and 5 lines, a TypeScript exhaustive or branch-and-bound search may suffice for lineup optimization; use OR-Tools only if constraints outgrow that. Ingestion and statistics are the stronger reasons for Python. Decide by measuring, not by default.

Persistence only if required, in an `intelligence` schema with its own role and Alembic migrations; it never writes `public`. Jobs follow ADR 0003.
