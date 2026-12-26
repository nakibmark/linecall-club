# 0015. Run Safari on a dedicated desktop

**Accepted**

## Context

Safari automation takes over the active desktop. Concurrent browser suites also compete for memory across worktrees.

## Options

A local reminder cannot stop a direct driver launch. A permanent remote runner would require another service and a new way to authorize code execution. The existing T3 connection can already delegate a check to a trusted Mac.

## Decision

Require per-run desktop permission for Safari, including in the hosted workflow. Agents use the [T3 handoff](../../CONTRIBUTING.md#t3-handoff) with a checked revision or reviewed patch. Never fall back to the laptop. No credentials or new inbound network access are needed.

On macOS, Vitest holds one per-user browser lock across worktrees until teardown. Use the system lockf utility with an inherited descriptor. Hosted GitHub runners have independent machines. Limit local browser workers to three on 16 GB machines, with a single Safari worker.

## Consequences

The mini needs a logged-in desktop. A disconnected mini can delay Safari verification. The local lock requires macOS lockf with descriptor support. Waiting runs report the holder. Watch mode holds the lock until exit. A crash releases the lock immediately, so cleanup of orphaned processes can briefly overlap the next run. Builds and unit tests remain independent.
