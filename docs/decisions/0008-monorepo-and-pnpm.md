# 0008. Monorepo with pnpm, and when to move

Status: Accepted (Mark approved, 2026-12-10)

## Context
Target layout: `apps/web`, `apps/ios`, `packages/{api,domain,database}`, `services/intelligence`, `contracts/`. Today: one npm package at the root.

## Decision
Adopt pnpm workspaces and move the app to `apps/web` as part of Phase 1, **after** the parallel UI redesign work lands, as a single mechanical PR (file moves, import aliases, Vercel root directory, lockfile). Extract `packages/domain` and `packages/database` only when a second consumer exists (the Hono API, jobs, iOS spec generation). Do not create empty packages.

Reasons to wait: a pure-move PR conflicts with every open branch, and nothing in the product needs the split until the API exists.

## Consequences
Until then, keep `src/lib` free of imports from `src/app` so the later extraction is mechanical. Add a lint rule enforcing that.
