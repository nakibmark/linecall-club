# Visual design: "Quiet"

Mark chose this direction on 2026-12-10, after captains found the mockup-style UI cluttered and he found it generic. The three directions that were compared are on the design canvas linked from the PR that introduced this doc.

## Principles

- **Content first, chrome last.** Pages are sections on a white page under a hairline (`.card`), not boxes. The one grouped surface (`.group-box`, soft grey, rounded) is kept for things that need the reader, such as "Needs you" or a form that is open.
- **Quiet by default.** Ink (`--foreground`) on white. Primary actions are ink pills. Red (`--no`) is only for errors, problems that block something, and a player who dropped out. Don't add tinted badges or coloured text for status.
- **Status by shape, not colour.** `AnswerMark` draws availability: filled = yes, half = maybe, cross = no, ring = no answer, dash = not asked. Always pair it with a word or screen-reader text. Lineup confirmation is a different question, so it never borrows these dots: the Overview lineup card uses a check (confirmed), a faint clock (waiting to confirm) and a red cross (dropped out), with a small legend.
- **Don't show what isn't there.** No stat cards that repeat the content below them, no placeholders for features that aren't built (scouting data, win odds), no zero-count filter tabs. Add a section when its data exists.
- **One question per player screen.** The one-tap page asks about one event with three large answers; the rest are compact rows.
- **Answer the tap first.** Show the result of a tap before the server replies: a chosen answer fills in while it saves (`SubmitButton` with `pressed`, styled through `aria-pressed:`), a tapped tab or row highlights while its page loads (`LinkPending` with `has-data-pending:`), and a grid cell keeps its new value (`useOptimistic`). If a save fails, go back to the saved value and say so. Move between pages, tabs and filters with `Link` or `FilterForm`, never a full reload.
- **No flash of skeleton.** Switching tabs inside a team keeps the current page until the next one is ready (usually 0.1 to 0.3 seconds), with the tapped tab highlighted and a thin bar at the top if it takes longer. Don't add `loading.tsx` or a page-wide `<Suspense>` under `teams/[teamId]`: React keeps a placeholder up for at least 300ms once shown, so it makes fast pages slower. Skeletons are for cold opens, where there is nothing to keep.
- **Type.** Hanken Grotesk (`next/font`), tabular numbers everywhere. Page titles are large and tight (`.h1`); section headings are small and semibold (`.h2`). No all-caps labels.
- **Shape.** Pills for buttons and tabs, 8 px inputs, 16 px for the grouped surface. Nothing else is rounded.

## Account themes and appearance

The avatar menu opens **Preferences**. Choosing an appearance (`person.colorMode`: `light`, `dark`, or `system`, defaulting to `system`) and a court theme (`person.theme`) saves both to the signed-in account across teams and devices. Team Settings stay separate. Signed-out visitors see Quiet following the device’s light or dark mode.

Grass, Clay, Hardcourt, Lagoon and Wisteria add colour to primary actions, headings, navigation, focus outlines and grouped surfaces. Keep availability and confirmation marks independent of the theme. The preview courts use the same `data-theme` tokens as the app, with a checkmark and pressed state for the current choice.

Tokens live in `src/app/globals.css` and shared primitives in `src/components/kit.tsx`. Every text colour pair must pass WCAG 2.2 AA in light and dark.
