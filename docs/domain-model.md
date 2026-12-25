# Domain model

Terms, entities and invariants. This is the target model; section 5 lists how today's schema (`src/db/schema.ts`) differs. Column-level detail lives in the schema, not here.

## 1. Glossary

| Term | Meaning |
| --- | --- |
| **User** | A login identity (managed auth). May be absent for players who only use links or SMS. |
| **Player** | A person's tennis profile: name, contact methods, ratings. Exists independently of any team. May be linked to a user. |
| **Organization** | A body that runs competitions (USTA section, a club, a facility). Owns leagues. |
| **League** | A competition series, e.g. "USTA New England · Northern Connecticut · Adult 18 & Over". |
| **Season** | A league's play period, e.g. 2027 NCT Adult 18 & Over. |
| **Division / flight** | A grouping inside a season, e.g. "3.0 Men 1/5". |
| **Format** | A versioned definition of a match: its lines, players per line, minimum lines to count, scoring rules, eligibility rules. |
| **Team** | A durable group of people (e.g. "Riverbend Aces") that persists across seasons. |
| **Team season** | A team's entry in one division of one season, with its own roster and schedule. |
| **Membership** | A person's role on a team (captain, co-captain, player). Team-scoped. |
| **Roster entry** | A player's participation in a team season, with eligibility facts (rating, membership expiry, Early Start / dynamic DQ standing). |
| **Calendar subscription** | A private, read-only view of one person’s schedule, a team schedule or the teams they captain. A feed link expires independently of the invitation used to create it. See [calendar subscriptions](calendar.md). |
| **Event** | Anything scheduled: match, practice, clinic, social. Has a local start, an IANA zone, a location. |
| **Match** | An event of type match against an opponent team, played under a format, tagged by stage (`local`, `district`, `sectional`, `national`). |
| **Line** | One contest within a match (S1, D2). Has a type (singles/doubles) and 1 or 2 slots per side. |
| **Availability / RSVP** | A player's answer (yes, maybe, no) for an event, shown as Yes, If needed and No. Append-only history plus current answer. A history entry with no answer is a captain taking back their own entry. |
| **Lineup** | Assignment of players to lines for a match. Draft, then published as numbered immutable revisions. |
| **Result** | Official outcome of a line and match, including finish type (`completed`, `retired`, `default`), entered by authorized users, with corrections kept as revisions. |
| **Rating** | A player's rating in a system (NTRP, UTR, ...), with type (computer, self-rated, appeal) and source. Official and unofficial ratings are never mixed. |
| **Play style** | A player's dominant hand (right, left) and preferred doubles side (deuce, ad, both). Stored on the player, so it follows them across teams. Each is optional: unknown (null) is not the same as any value. Captains and co-captains of a team the player is on can edit it; player links can't (ADR 0006). Shown on the roster and in the Lineup Builder, where a doubles pair that both prefer the same side gets a note. Advice only, never a lineup rule. |
| **Demo team / demo person** | Sandbox data created by the shared demo link (`team.demo`, `person.demo`). Never messaged, never matched to real people, wiped with `npm run demo:wipe`. See [demo.md](demo.md). |
| **Provider record** | Raw data from an external source with provenance. Distinct from normalized records, identity matches and calculated statistics. |

## 2. Entity overview

```
organization 1─* league 1─* season 1─* division
                                  │         │
team 1─* team_season ─────────────┴─────────┘ (team_season: team, division)
 │            │
 │            ├─* roster_entry *─1 player *─0..1 user
 │            └─* event ─ match(extra: opponent, format_version, home/away)
 │                   ├─* rsvp (current) ─* rsvp_event (history)
 │                   ├─* lineup ─* lineup_revision ─* lineup_slot
 │                   └─* line_result (revisions)
 └─* membership (person/user × role)

player 1─* rating            player 1─* external_identity (provider ids, confidence)
notification_preference, consent_record, delivery, job, audit_log (cross-cutting)
```

## 3. Key modeling decisions

**Teams outlive seasons.** A team persists; its season entry (`team_season`) carries roster, division and schedule. This is what lets one captain run the same team across seasons and one user belong to many teams.

**Roles are team-scoped.** A user can captain one team and play on another. Permissions come from the membership for the resource's team, never from a global role. Organization-level roles (league coordinator, club admin) are separate and added only when a feature needs them.

**Formats are data.** A format version defines lines (`key`, `type`, `ordinal`), minimum positions to count, default-order rules (e.g. defaults bottom-up), and a reference to eligibility rules. Matches pin the format version they were created under so later rule changes do not alter history. Rules that need code (rating-spread checks, mixed-doubles pairing eligibility, "level or half a point up") are named, tested rule functions selected by the format version, not inline conditionals on league names. See [ADR 0005](decisions/0005-configurable-competition-formats.md).

**Championship eligibility is rules plus evidence.** Each match has a stage (local, district, sectional, national) and each line result a finish (played, retired, default). Eligibility for a stage is computed from published lineups and results, never stored. Played and retired matches count for both sides, defaults received count up to a cap, defaults given never count. Minimums and caps are team settings (`settings.championshipRules`) pre-filled from a section or district preset over the USTA defaults (2026 National Regulations 2.03A(3)–(4)); self-rated and appealed players have their own numbers. A roster entry's standing (Early Start bump, clearly above level, dynamic DQ) limits stages separately. USTA removed the exception for 2.5 teams from the Early Start rule in 2026, so there isn't one here.

**Ratings are exact.** Store NTRP as integer tenths (3.0 → 30) or `numeric(2,1)`; UTR as `numeric(4,2)`. Each rating records system, value, type, source and effective date. Unofficial or inferred ratings are labeled as such everywhere they are displayed.

**Identity is layered.** `user` (can sign in) ≠ `player` (tennis profile) ≠ `external_identity` (a provider's id for someone, with match confidence and who confirmed it). Never merge players automatically by name similarity; a low-confidence match is a suggestion a human confirms.

**Lineups have revisions.** Editing a draft is free. Publishing creates revision N, immutable. Notifications go out per revision to affected players. The currently published revision is a pointer. Results reference the revision actually played.

**Results are corrected, not overwritten.** A correction writes a new revision with actor and reason; the latest is current. Statistics read current revisions only.

**Missing is not zero.** Unknown rating, no score entered, and a 0–0 forfeit are different states. Use nullable columns and explicit status enums.

**Events carry local time.** `starts_at timestamptz` plus `timezone` (IANA). A change of time zone rules or a DST change must not move "7:00 PM at the club". Recurring practices are generated from a rule (local time + zone), not a fixed UTC offset.

## 4. Invariants

Enforce in the database wherever practical; the domain layer enforces the rest and returns typed errors.

**Memberships and access**
- One membership per (team, person). A team has at least one active captain.
- Every authorization decision derives the team from the loaded resource, not from the request.

**Events and RSVPs**
- Exactly one current RSVP per (event, player); history is append-only and never edited.
- An RSVP can only be recorded for a player on that team season's roster (or invited as a sub).
- Rescheduling or cancelling an event invalidates pending reminders for it.
- An event with answers, a lineup (saved or published) or results is never deleted; captains cancel it instead. Only an event added by mistake can be deleted. Enforced by the `match_keep_history` trigger (and translated by `deleteEvent`); deleting a whole team still cascades.

**Lineups**
- A player holds at most one slot per lineup revision. Doubles have exactly positions 1 and 2; singles position 1.
- Every slot's player is on the roster and passes the format's eligibility rules for the match date. Hard constraints are checked at publish, not only in the UI.
- Championship matches (`match.stage` other than `local`) also need each player's qualifying matches for that stage. Suggested lineups and available subs use the same check (`isCandidateEligible`).
- No published slot holds a player whose availability answer for the match is "no". If they can play after all, the captain changes the answer first. (No answer or "maybe" is a warning, not a block.)
- A published lineup changes only by publishing a new version (the builder locks it until the captain chooses Edit lineup); drafts are separate. Players' links always show the current published lineup.
- Availability and a place in the lineup are separate. A "no" from a player with a published place gives the place up and the captains hear about it, so the page and text replies ask first. A later "yes" changes availability only: it never puts them back, and tells them to check with the captain. A captain can put them back by publishing, which asks them to confirm again.
- Captains can undo the latest answer one of them entered for a player. It restores the previous answer, note and source, and a place that entry gave up. It is refused once a newer answer exists, or when it would restore a "no" for someone now in the published lineup. A message already sent can't be recalled, so captains who got one are told the player is back.
- A lineup with nobody in it is never published as the first version. Open positions need the captain to accept them by name; fewer lines than the format needs is a warning they see in the review. The shared publish service enforces both.
- Confirmation means "I'll play that day", so it belongs to the player for the match, not to a line. A confirmed player who is moved stays confirmed and is told their new line; a newly added player starts pending. Confirming records availability "yes".
- A published revision is immutable. Version numbers are gapless per lineup.
- Concurrent editors: writes carry the base revision; a mismatch is a 409, not a silent overwrite.

**Results**
- A line result requires a published lineup revision. Set scores are validated against the format's scoring rules (set count, tiebreak thresholds, retirement/default markers).
- Match totals are derived from line results, not stored independently.

**Communications**
- A message is sent at most once per (recipient, purpose, subject, revision), enforced by a unique key. Opted-out channels are never used. Consent and opt-out are recorded with timestamp and source.
- Automatic requests and reminders go to players only after a captain has approved them for that team (`team.auto_asks_since`). Captain alerts don't need it.
- The first publish of a lineup also tells players sitting out, except those whose current answer for the match is No. Players given a spot or taken out of one are told whatever they answered. `publishAudience` decides this for both the captain's review and the send.
- A button in an email opens a page and the browser records the answer, never the request that opens the link ([ADR 0006](decisions/0006-player-access-links.md)). A survey's button names its choice by a hash of the words, so it can't come to mean another choice, and it does nothing once that choice is gone.
- Captains hear about places given up or taken back in one message each, covering every change since the last one, 10 minutes after the first (2 when a match starts within a day). It says where each player ended up, compared with what that captain was last told, and nothing goes out when nothing is different. See [ADR 0014](decisions/0014-captain-alert-batching.md).
- Schedule edits wait 4 minutes after the last edit, capped at 10 minutes from the first, so quick follow-ups combine into one net-change message compared with what players were last told (`schedule_notice`), and nothing goes out if the event is edited back. The exception is a published lineup whose confirmations were already reset: its players are asked to confirm again. A notice that reached only some players stays queued for the rest, still compared with the oldest state any of them has; a further change, or undoing one, is then told to everyone affected (see [dispatch](dispatch.md)). Cancellations, deletions, and changes whose old or new start is within 24 hours go out right away. Start-time changes and reopens revoke old lineup links and reset confirmations immediately. Cancelling keeps `availability_request` rows so unanswered players are still notified if the event reopens.
- An email opt-out belongs to the address, on every team, and only the link in an email lifts it. See [ADR 0012](decisions/0012-player-outreach.md).

**External data**
- Raw provider records are immutable and carry source, URL or file, and retrieval time. Normalized records point to the raw record they came from. Statistics are recomputable from normalized records.

## 5. Where today's schema differs

| Target | Today (`src/db/schema.ts`) |
| --- | --- |
| user / player / external identity | single `person` table (login identity and roster row) |
| organization, league, season, division | free-text `section`, `district`, `league`, `flight` on `team` |
| team vs team season | one `team` row per season entry; no continuity across seasons |
| format as data | `team.formatKey` plus the `LINES` constant and `FORMATS` in `src/lib/usta.ts` |
| event types | `match` only |
| `team.gender` men/women, `level` real | needed to become format/division attributes; ratings as exact values |
| roster entry with eligibility facts | `membership.ustaExpires`, `onTennisLink` (NCT-specific) |
| RSVP history | present: `availability` + `availabilityEvent` (keep) |
| lineup revisions | `lineup.version` counter; slots overwritten in place |
| results, ratings, audit log, consent, jobs | not present |
| notification dedupe | `delivery` log has no uniqueness key; lineup notices are unique per lineup, version and player (`lineup_notice`) and are claimed before sending; `spot_alert` holds what each captain was last told about each player's place; `schedule_notice` holds what players were last told about an event while quick edits settle |
