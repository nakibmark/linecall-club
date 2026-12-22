# Demo mode

Share a private link such as `https://tennis.example/demo/<DEMO_CODE>` to let friends try the app without an account. Use your deployment’s domain and configured code. Keep the full link private.

The hosted demo runs in Vercel’s Production environment. Changes merged to `main` deploy there automatically. The code stays in Vercel, so a normal redeploy preserves existing invitation links.

## What a visitor gets

1. The link shows a short page with a **Start the demo** button. Opening the
   link creates nothing (link previews and scanners only GET); the button POSTs.
2. The button creates a made-up captain ("Demo Captain") and their own copy of
   a made-up NCT 3.0 women's team (Ace Angels), set around today's date: three played matches with
   results, the next match in 3 days with a published lineup, answers coming in
   for later matches, a practice and a sent announcement. It is built through
   the normal domain functions (`createDemoTeam` in `src/lib/demo.ts`).
3. The browser is signed in as that captain for 7 days (a `cc_session` cookie;
   see `startDemoSession` in `src/lib/auth.ts`).
4. A banner on every team page says it's a demo and offers **See it as a
   player**, which opens one made-up player's one-tap page (`/r/<token>`).

Each visitor gets their own team, so friends don't step on each other.

## Why it's safe to run on production

- **No real data.** The visitor is a new person who captains only their new
  team. Every team page and action checks team membership, so real teams 404.
  Demo people and teams carry `demo = true`.
- **Nothing is sent.** `notifyPerson` puts every message for a demo team (or to
  a demo person) in the Outbox with provider `demo`, even once Twilio and
  Resend are configured. Made-up phones are 555-01xx, emails `@example.com`.
- **No crossover with real people.** Roster entry on a demo team only matches
  demo people by phone/email (and real teams only real people), so typing a
  real number into a demo roster can't reveal or attach anyone. Inbound texts
  and email sign-in never resolve to a demo person.
- **Demo sessions can't become real ones.** With Supabase Auth on, the
  `cc_session` cookie is honoured only for demo people.
- **Abuse limits.** The demo is off unless `DEMO_CODE` is set (8+ characters),
  and at most `DEMO_MAX_TEAMS` (default 100) demo teams exist at once.

## Turning it on and off

- On: set `DEMO_CODE` (Production) in Vercel and redeploy. Share
  `https://tennis.example/demo/<DEMO_CODE>`.
- Off: remove `DEMO_CODE` and redeploy. The link 404s; existing demo sessions
  keep working until wiped or expired.
- Optional: `DEMO_MAX_TEAMS` to change the cap.

## Non-production `@example.com` sign-in

Outside production (local development, tests, and Vercel preview/development
deployments), submitting any `@example.com` address on the sign-in form skips
email delivery and starts a fresh demo session directly (still subject to
`DEMO_MAX_TEAMS`, and never enabled in production). When `LINECALL_LOCAL=1`,
already-seeded local accounts such as `captain@example.com` still use local
sign-in.

## Wiping demo data

Deletes every demo team and demo person; foreign-key cascades remove their
matches, answers, lineups, results, broadcasts, messages, links and sessions.
Real teams and people are untouched.

```bash
POSTGRES_URL='<Supabase connection string>' npm run demo:wipe
```

Equivalent SQL (Supabase SQL editor, or ask Claude to run it with the Supabase connector):

```sql
begin;
delete from team where demo;
delete from person where demo;
commit;
```

A full reset before real users arrive (deleting real teams too) is a separate,
deliberate step, not this command.
