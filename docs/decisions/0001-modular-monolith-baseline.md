# 0001. API-first modular monolith as the baseline

Status: Accepted (Mark's architecture brief, 2026-12-10)

## Context
A single engineer with LLM assistance will build and run the product for years. Correctness, security and maintainability outrank scale.

## Decision
- One core TypeScript application owns teams, scheduling, RSVPs, lineups, auth and scores, as a modular monolith with feature-organized modules and one Postgres database.
- Web and iOS are clients of the same public REST API. Server-side entry points (Server Actions, Server Components, API handlers, jobs) call the same domain services.
- A Python service handles ingestion, statistics and optimization only; core features never depend on it being up.
- Native iOS (SwiftUI) only. Android users get the PWA. No cross-platform UI frameworks.
- No microservices for ordinary features. No Redis, Kubernetes, GraphQL, search engines, vector databases or event buses without a concrete requirement.

## Consequences
Module boundaries and authorization must be enforced by convention and tests, since the compiler will not separate them. Extraction of the API or any module remains possible because entry points are thin.
