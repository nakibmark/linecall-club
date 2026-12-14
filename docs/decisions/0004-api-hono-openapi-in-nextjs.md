# 0004. Public API: Hono + OpenAPI inside Next.js

Status: Accepted (Mark approved, 2026-12-10)

## Context
iOS needs a stable, versioned API. The brief calls for Hono in Next.js Route Handlers with OpenAPI from Zod schemas, and generated clients for TypeScript and Swift.

## Decision
- Mount Hono in `apps/web/app/api/v1/[[...route]]/route.ts` with `@hono/zod-openapi`. Handlers only parse input, resolve the actor, call a domain service, and map the result. They contain no business rules.
- Commit the generated spec at `contracts/openapi.json`. CI regenerates it and fails on drift, and runs an OpenAPI diff tool to fail on breaking changes against the last released spec.
- TypeScript clients: openapi-typescript + openapi-fetch. iOS: Swift OpenAPI Generator.

## Verify before committing to it
Swift OpenAPI Generator supports OpenAPI 3.0 and 3.1 with some gaps (for example around certain `oneOf`/`anyOf` patterns and nullable handling). Zod 4's generated schemas must be checked against it. **Spike in Phase 1:** generate the spec for three real endpoints and run both generators in CI before expanding the API. If a construct fails, restrict our schemas to the supported subset rather than hand-writing clients.

## Consequences
Server components call domain services directly, not this API. The web app's own mutations may stay Server Actions, as long as they call the same services.
