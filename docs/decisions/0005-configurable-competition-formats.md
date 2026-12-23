# 0005. Configurable competition formats

Status: Accepted (Mark approved, 2026-12-10)

## Context
The schema and code assume USTA 18 & Over, 2 singles + 3 doubles, NTRP "level or 0.5 up". The product must support other formats (mixed doubles with pairing rules, tri-level, other organizations) without redesigning the model.

## Decision
Model formats as versioned data plus named rule functions:
- `format` and `format_version`: lines (key, type, ordinal), players per line, minimum lines to count, default-order rule, scoring rules (sets, tiebreaks, match tiebreak in place of third set), and a list of eligibility rule ids with parameters.
- Eligibility and validity rules are TypeScript functions in the domain, registered by id (`ntrp-level-or-half-up`, `mixed-doubles-pairing`, ...), tested with property-based tests. Matches pin `format_version_id`.
- Local league regulations (e.g. NCT rules about start times, playoff match counts) are rule parameters or rule ids attached to a league or season, not conditionals on a league name.
- Seed the current format as the first definition and make today's tests pass unchanged against it.

## Consequences
More up-front modeling than a `formatKey` string. Adding a new league means adding data and, occasionally, one new rule function with tests.

## Notes
- 2026-12-22: Open positions are allowed at publish because a league may let a team default lines, but only when the captain accepts the ones listed at that moment (`acceptOpenings`). The minimum number of lines comes from the format and stays a warning. An empty first lineup is always refused. A league that forbids defaults would add that as a format rule.
