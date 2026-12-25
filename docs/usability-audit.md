# Line Call Club · Usability and responsiveness audit

22 December 2026 · [b426901](https://github.com/nakibmark/linecall-club/commit/b4269016da69517240e463f675d3bef8f80fec24) · Local, fictional seasons

> **Status, 22 December 2026:** the recommendations below are implemented on the `t3/ui-ux-usability-audit` branch. See [Resolution](#resolution) for the choices made and what still needs a person or a device. The findings and screenshots describe the app before that work, so line numbers in source links have moved.

**Keep Quiet. Make every consequential action predictable.** The [player card](images/usability-2026-12/player390.png) is the best expression of the product. It asks one human question, puts the date in context and makes all three answers easy to reach on a typical phone. Give captains that same clarity about which event they’re editing, who will hear from them and what they can still undo.

The biggest risk is that two people can leave the app with different ideas about who is playing. The next is that the app can contact an entire team when a captain thinks they’re still editing. I’d address those before changing typography, colour or animation.

## What to fix first

| Order | Risk | First change | How to tell it worked |
| --- | --- | --- | --- |
| 1 | A player thinks they’re back in a lineup | Separate availability from a live assignment in the reply | A corrected answer explains whether the player still needs the captain |
| 2 | An accidental team message or empty lineup | Require a deliberate final action for sending and publishing | Return in a text field and an unreviewed empty lineup produce zero notices |
| 3 | A captain contacts the wrong group or nobody | Put the event, recipients and action together | The selected date agrees with the grid, preview, request and outcome |
| 4 | Work disappears or looks saved too early | Preserve input and distinguish pending from saved | A bad date costs one correction, a temporary network failure costs no answers |
| 5 | A small window loses context or controls | Compact the header, keep names and actions visible, support keyboard travel | Reach every control at 320 px and complete a lineup without shuttling between lists |

This walkthrough ranks issues by consequences and ease of recovery. Measuring frequency would require observing captains and players.

## 1. Make the player’s commitment unambiguous

### A corrected Yes can leave the captain looking for a substitute

In Ace Angels, Beth was assigned to D2. From her availability page I changed the answer for that match from Yes to No, waited for the save, then changed it back to Yes. Both requests succeeded. The player saw “You’re all set” and “Saved Yes.” The captain still saw “Beth Carter dropped out of D2” and “Find a sub.”

| Player after the correction | Captain after the same correction |
| --- | --- |
| ![Beth sees a saved Yes for December 25 and a completion heading](images/usability-2026-12/changedYes.png) | ![Overview still reports a dropout on D2 and offers to find a sub](images/usability-2026-12/dropout.png) |

[Recording No](../src/lib/availability.ts#L129-L190) declines a published place and triggers the captain alert path. A later availability Yes changes availability only. This distinction is sensible if someone has already found a replacement. The [player page](../src/app/(links)/r/%5Btoken%5D/page.tsx#L230-L284) gives no hint of it.

**Recommendation.** Keep ordinary replies one tap. For an assigned player, explain the consequence before dropping out, such as “Give up D2 and tell your captain?” On a later Yes, say “You’re available again. Check with your captain about D2.” Show only the player’s own current information within the link’s [existing scope](decisions/0006-player-access-links.md). Never silently restore a place or promise a delivered message. Include a player responding from an old email and a captain who has already reassigned the spot in the regression cases.

### A pending answer deserves a pending headline

In WebKit with reduced motion and dark appearance, I blocked the answer requests and answered three events. [The page said “You’re all set” and “Still trying to save 3 answers” together](images/usability-2026-12/retryall.png). On reconnect, all three choices survived a reload and matched the captain’s grid. Expanding the cards also survived a reload.

Keep the [queue and retry behaviour](../src/lib/answer-deck.ts). In the [deck heading](../src/components/answer-deck.tsx#L290-L352), give errors and unsaved answers precedence over completion. Use “Saving 3 answers…” while sending and “3 answers haven’t saved yet. We’ll keep trying” on retry. Reserve “You’re all set” for confirmed saves. If a player edits an older row well below the heading, put the outcome beside that row too. Test a rejected save separately from a temporary failure.

## 2. Make sending deliberate and editing safe

### Return can send a scheduled announcement immediately

**Reproduced in WebKit and Chrome.** Start an announcement, enter a message and future time, then revise Title and press Return. I intercepted the submit event before transmission. Both engines chose **Send now** (`intent=send`). The [composer](../src/app/teams/%5BteamId%5D/communications/page.tsx#L134-L196) makes that the first submit button. The [send path](../src/lib/broadcast.ts#L52-L91) discards the scheduled time for that intent.

Make the safe default **Review**. Show the chosen channels, distinct reachable people, anyone excluded and the send time in the team’s time zone. Use a specific final action such as “Schedule for Monday at 6:30 PM.” Keep **Save draft** available. When changing the time, update the action. Avoid a second generic confirmation after a clear review. Test Return in every single-line field, including editing an existing scheduled message. No field should implicitly contact anyone.

### Eight open spots can become a published lineup

From Schedule I opened an untouched future match in Ace Angels. The builder showed “0 of 8 spots filled · eligibility checks pass.” I clicked **Publish lineup** once. The [result after reloading](images/usability-2026-12/published.png) was version 1 with all spots open, 13 simulated notices and one failed notice. Schedule then said “Lineup set.” No real messages went out.

The [minimum-line check](../src/lib/lineup.ts#L164-L182) is a warning. [First publication](../src/lib/lineup-service.ts#L289-L321) includes informational notices for unassigned players. Here, everyone was unassigned. A warning beneath the courts is easy to miss from the publish button.

**Recommendation.** Keep incomplete drafts easy to save. Make **Review lineup** show full lines, open positions, defaults, blockers and who will be told they’re sitting out. Offer a clearly separate path for intentional defaults if the league permits them. Decide that policy explicitly using the [format definition](decisions/0005-configurable-competition-formats.md). Enforce the agreed rule in the shared publish service. A first publication with no players must never send routine lineup notices by accident. Test first publish, replacements, removals, defaults and stale revisions.

### The same key has three surprising effects in the builder

| Focus when Return was pressed | Submit intent captured in both engines | Expected behaviour |
| --- | --- | --- |
| Roster search in a working lineup | Save draft | Filter players only |
| Roster search in a locked published lineup | Save as new draft | Filter players only |
| Name field in Save as new draft on a working lineup | Save draft | Save the named copy only |

The [builder](../src/app/teams/%5BteamId%5D/lineup/%5BmatchId%5D/builder.tsx#L125-L254) wraps the search and draft controls in one form. Give search and naming independent behaviour. Escape should dismiss naming and restore focus. Test that Return from search creates no revisions or drafts.

While locked, clicking a player still produced “Selected. Now choose a court.” The filled court offered a swap and clicking it did nothing. Remove drag handles, placement instructions and move actions in read-only mode. Keep **Edit lineup** and **Save as new draft**. After an edit, make undo available for replacement, removal and an entire suggested lineup. Preserve the saved version until explicit publication.

## 3. Put the event in charge of Availability

**Reproduced with Riverbend Aces.** I selected March 6, the eighth event. The matrix still ran from January 8 to February 14. **Ask the team** returned “Everyone has already been asked or has answered” directly above “Waiting on 14” and “Not asked yet.” [See the conflicting messages](images/usability-2026-12/asked.png).

Three different scopes share one screen. The [selector](../src/app/teams/%5BteamId%5D/availability/page.tsx#L38-L51) changes the follow-up list. The matrix always takes the first six events. [Ask the team](../src/app/actions.ts#L408-L425) uses the configured [look-ahead window](../src/lib/availability.ts#L367-L398), which contained no events that day. The same generic success text covers several reasons for sending nothing. The [notification path](../src/lib/messaging/notify.ts#L36-L68) can also return an unconfirmed outcome that the ask counter treats as sent. I verified this last point in the source only. **Remind all** includes reachable “Maybe” players here, while Schedule’s **Remind** skips them.

**Proposed hierarchy**

1. Lead with the event, date, time and location. Changing it must update the list and reveal the matching column. On a phone, default to a list for that one event and offer the matrix as a secondary view.
2. Give the selected event one action. For this fixture, “Review request for 14 players.” Distinguish a first request from a reminder. Name people who can’t be reached and show whether tentative replies are included.
3. Put bulk requests in **More** with explicit time ranges such as “Next 10 days” and “Rest of season.” Derive the number from settings. When empty, say “No events in the next 10 days.” Report actual outcomes, including simulated, failed or unconfirmed attempts.
4. Keep the player’s wording. “If needed” can mean willingness to substitute. “Maybe” can sound like indecision. Use the same phrase in the [player choices](../src/components/answer-deck.tsx#L23-L27), captain views and reminders, or explicitly distinguish those meanings before asking captains to chase a reply.

**Recovery.** I changed a blank matrix cell to Yes. The [remaining choices](../src/components/answer-cell.tsx#L73-L85) were Yes, Maybe and No. Add an immediate, scoped way to correct an accidental entry. Preserve the previous state and history, and guard against undoing a newer player reply. Explain any already-triggered notification. Don’t present restoring a value as recalling a message.

## 4. Preserve the work people put in

| Reproduced behaviour | Better outcome |
| --- | --- |
| In Add event, I supplied opponent, venue, both dates and notes. An end before the start [cleared all five fields](images/usability-2026-12/lost.png). Pasting an invalid schedule also emptied the textarea in both engines. | Keep values through validation, focus Ends and associate the error with it. Clear only on success. For partial imports show accepted rows and leave rejected lines editable without resubmitting successes. Check [ActionForm](../src/components/forms.tsx#L7-L53) and [Schedule](../src/app/teams/%5BteamId%5D/schedule/page.tsx#L123-L144). |
| I typed a private note for Beth, selected Chloe, then returned to Beth. The unsaved note was gone. Reloading an edited lineup also lost the placement. | Keep an in-session draft per team and player, or offer Save, Discard and Stay before losing work. Keep private notes out of persistent browser storage by default. Show the saved state near the edit. See [profile notes](../src/app/teams/%5BteamId%5D/roster/page.tsx#L237-L246). |
| A new team showed a check beside “Add your roster” before I had added a single teammate. “Collect availability” looked ready with no event. | [Creating the team](../src/app/actions.ts#L178-L186) adds its captain. Show “Just you so far,” make Add players prominent, and explain when availability opens. Let people add a schedule first. Base [setup progress](../src/app/teams/%5BteamId%5D/page.tsx#L79-L103) on the task the captain has completed. |

## 5. Design around the working space

### iPhone and narrow windows

| Measured in WebKit, in CSS pixels | Recommended change and acceptance check |
| --- | --- |
| At 320 × 568 the [team header](images/usability-2026-12/overview320.png) forced the document to 354 wide. The avatar began beyond the right edge. At 390 × 844 the pinned header took 161 px. At 844 × 390 it used 41% of the height. | Put the team switcher, a labelled add action and account access in one compact toolbar. Let the wordmark scroll away in a team. Keep full access to navigation at 320 without sideways page scrolling. [Team layout](../src/app/teams/%5BteamId%5D/layout.tsx#L86-L120) |
| The seven [navigation links](../src/components/team-nav.tsx) spanned about 761 px. Opening Settings at 390 centred it as far as possible. Resizing to 844 and back left Settings starting at x=670. | Keep frequent destinations visible, put secondary ones in a labelled More menu that shows its selected destination, and retain direct links. If keeping the strip, reveal the active tab after resize and text changes too. |
| At 390, the first full-size answer ran from y=565 to 621. At 320 it started at y=605, below the 568 px screen. | On short screens move the answer row directly below date, time and place. Offer the month beneath it or behind Show calendar. Keep the original calendar at comfortable heights and stable button positions when advancing. Test long names, long venues and six-week months. |
| At 390 the roster table was 584 wide in 358 px. [Scrolling to eligibility hid every name](images/usability-2026-12/rosterscroll.png). The Availability table already freezes names. | Start with name, availability or issue, and one useful stat. Freeze the name when comparing columns. Keep the selected row and scroll position on Back. The existing record link correctly opened Match history below the pinned header. [Roster table](../src/app/teams/%5BteamId%5D/roster/roster-table.tsx#L159-L208) |
| In a 520 px window, [Save as new draft](images/usability-2026-12/saveas520.png) extended to x=600, hiding Save. At 390 with the root font doubled, Overview reached 701 px and the player page 431 px. | Constrain popovers to the visible window and use an inline editor or sheet when they won’t fit. Wrap action rows and stack wide choices at larger text sizes. Retest real browser zoom and iOS Larger Text. The root-font override is a stress test. |

**Touch comfort.** The [shared styles](../src/app/globals.css) yield 36 px buttons and 28 px small buttons. Team tabs measured 32 px, the event selector 24 px tall in touch WebKit, and the front card answers 56 px. Give frequent or consequential touch controls a generous hit area, aiming for 44 × 44 CSS px where practical. Retain compact pointer controls. Apple’s [iOS design default](https://developer.apple.com/design/human-interface-guidelines/accessibility) is expressed in points. [WCAG 2.2 AA target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) uses 24 CSS px with exceptions including spacing. The larger target here is a usability goal.

### Lineup Builder needs an intermediate layout

On the same unpublished match, the Courts heading was at y=320 at 1280 × 800 and y=859 at 1180 × 820. A slightly narrower window removed every court from the first view. At 390 × 844 it started at y=1090. On another draft with Everyone selected it reached y=1721. After I picked a player and scrolled, each slot said [“Place here”](images/usability-2026-12/mobilepicked.png) with no visible name. After placing her, “Unsaved changes” was 864 px above the viewport.

| Available space | Layout to try |
| --- | --- |
| Wide Mac | Keep Players and Courts side by side with scouting in an inspector. Let the inspector yield first when stats truncate. Keep draft status and Review in the same toolbar. |
| Smaller Mac or tablet | Keep the two working columns while they fit. Move scouting below them or behind a disclosure. Test 1024, 1180 and either side of 1280 with real doubles names. |
| Phone | Lead with the courts. Tapping the open D2 position opens a searchable player picker titled “D2 · Choose a partner.” Show the existing partner, eligibility and availability. Return focus to D2 with the name filled in, a visible save state and Undo. |

Choose the layout from the space left inside the [builder](../src/app/teams/%5BteamId%5D/lineup/%5BmatchId%5D/builder.tsx#L219-L323) after the sidebar and margins. Keep tap and keyboard placement alongside drag and drop. When I tried an ineligible player at 1440 × 900, the inline court warning was visible but the returned form error was at y=1491, far below Publish at y=232. Bring the relevant court into view and surface the outcome at the action as well.

### Keyboard, focus and legibility

- **Visible focus comes first.** At 768 × 650 in Chrome, Tab visited 84 roster cell links and 84 availability selectors in their respective tables. Reversing through them with Shift-Tab placed 42 roster links and 18 selectors fully behind the 161 px header in that run. Reserve the actual pinned height when scrolling focused controls into view. Verify both directions, particularly after a resize. In Add event, the [type radio](../src/components/event-fields.tsx#L33-L44) received focus on a hidden 1 × 1 input. Draw the focus ring on the visible label. See [Focus Not Obscured](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html).
- **Make dense tables efficient.** Keep native selects and direct cell links. Add a visible-on-focus way past each table to the selected profile or next section. Consider a single active cell with arrow navigation only if native editing and assistive technology still work. Team pages shared the browser title “Line Call Club.” Use a unique title like “Roster · Ace Angels · Line Call Club” for tabs and history. The route announcer did identify Roster in a client-side transition.
- **Use text to explain eligibility.** Axe reported 2.43:1 on faded player details in light mode and 3.3:1 on comparable dark details. These rows remained interactive. Calendar spillover dates measured 1.9:1 on light mobile and 3.3:1 on dark desktop. Use readable muted text, show the eligibility reason and distinguish adjacent months without lowering contrast. Check [normal text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) after opacity is applied in [player rows](../src/app/teams/%5BteamId%5D/lineup/%5BmatchId%5D/builder.tsx#L348-L375) and the [calendar](../src/app/teams/%5BteamId%5D/schedule/schedule-calendar.tsx).
- **Fix semantics before adding shortcuts.** Axe flagged nested wrappers in the [eligibility description list](../src/app/teams/%5BteamId%5D/roster/page.tsx#L171-L189) and accessible names in the builder. Keep each term and description together in a valid group. A visible “Open” slot was named “S1 is empty. Select a player first.” Include the visible wording and put instructions in a description. Check [Label in Name](https://www.w3.org/WAI/WCAG22/Understanding/label-in-name.html) with Voice Control and VoiceOver.

## The finishing pass

Use [Quiet](design.md) as the visual baseline. Keep Fraunces for the human question and Public Sans for controls, the distinct marks for answers and confirmations, the Mac sidebar, the restrained dark palette and the player’s calendar circle. Borrow the behaviours in Apple’s [design principles](https://developer.apple.com/design/human-interface-guidelines/design-principles), [Mac guidance](https://developer.apple.com/design/human-interface-guidelines/designing-for-macos) and [undo guidance](https://developer.apple.com/design/human-interface-guidelines/undo-and-redo).

- **Lead with the decision.** Overview already pairs the next match with tasks. In “Needs you,” put a live dropout above unanswered requests and surface “Find a sub” first. In Schedule, keep time, place and price readable. The practice fee was truncated to “$1…” at 1280 and disappeared at 390. Let important details wrap.
- **Give controls distinct jobs.** On Schedule, event categories, List/Calendar, navigation and row actions all resemble pills. Use one compact segmented view switch, a single Filters control with an active count on phones, and ordinary row actions. Reserve the ink fill for the action that moves the current task forward. Keep the full set of filters visible when space permits.
- **Let wording earn its place.** Try “Roster” and “Messages” in navigation. Remove the roster feature inventory and “Schedule for (to schedule).” Use “Send Monday at 6:30 PM ET” when the team time zone is Eastern. Move optional CSV export into a menu on phones. Keep account Preferences separate from team Settings.
- **Keep interaction feedback local.** The player’s immediate choice, retry queue and preserved state are the reference. Apply that care to drafts, notes and validation. Keep the calendar dialog’s visible close control. At 320 × 476 an outside tap left it open and Escape closed it.

## Verification and limits

I ran `npm ci --offline --no-audit --no-fund` and `npm run dev:local` with the local season on Node 24. Temporary Playwright scripts used WebKit 26.5 and installed Chrome. No application or dependency changes were needed. Delivery was isolated to fictional recipients and the Outbox. Captures omit the development indicator, local/demo notices and Outbox shortcut to approximate the regular layout. No production data or private links are included.

The WebKit sweep covered Overview, schedule list, calendar, new event, Availability, roster, player profile, working and published lineups, Communications, Settings, Preferences, new team and player replies. Viewports were 320 × 568, 375 × 667, 390 × 844, 430 × 932, 768 × 1024, 844 × 390, 1024 × 768, 1180 × 820, 1280 × 800 and 1440 × 900. Additional probes covered keyboard navigation, resize, failure and recovery, setup, local sign-in and a 520 px popover. Axe-core 4.14.1 sampled those 14 views in Chrome at 390 light and 1280 dark. An automated scan alone cannot establish WCAG conformance.

**Retest before rollout**

1. Use the [isolated season](../README.md#try-a-season-locally). Use Start fresh as captain for Ace Angels, and the local sign-in link for Riverbend. Dates move in Ace Angels. Choose an assigned player, a blank draft and an event beyond the configured ask window. Never test sends on a real team.
2. Repeat No → Yes, losing connectivity on the final answer, pasting a mixed schedule, editing a private note, Return in each composer field, and empty versus partial publish. Verify both people’s views and the actual Outbox recipients.
3. With a keyboard, complete the same draft at 1180 and 1440. Reverse through both tables, dismiss menus and check restored focus. Resize across the sidebar and builder breakpoints. Check [reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html) at 320 and browser zoom, keeping two-dimensional scrolling local to tables.
4. On physical iPhones, check Safari and Home Screen launch, the software keyboard, rotation, Larger Text, VoiceOver and returning from Calendar on a poor connection. On Mac, try Safari with keyboard navigation and Voice Control. These device checks, real delivery, production sign-in, production latency and observed sessions with actual captains and players remain untested.

For a short usability session, ask a player who corrected a reply “Are you playing, and how do you know?” Ask a captain to show who will get a reminder before touching Send. Watch whether either person needs an explanation.

## Resolution

| Finding | What it does now |
| --- | --- |
| Corrected Yes | A No from someone in the lineup asks "Give up D2?" first. A later Yes says to check with the captain, on the page and by text. |
| Pending answers | Errors and unsaved answers come before "You're all set", and an edited older row shows its own outcome. |
| Accidental send | Review is the only button Return can press in a message. The review lists recipients, exclusions and the time, and only its own button sends. If the message, event or recipients changed since the review, it comes back for another look. A double tap sends once. |
| Empty lineup | The publish service refuses an empty first lineup and needs open positions accepted by name. |
| Builder keys and locked mode | Search and draft naming stand apart from saving. A published lineup is read-only until Edit lineup. Undo covers placements, removals and suggestions. |
| Availability scopes | The chosen event drives the list, the action and the highlighted column. Wider requests are in More with their range. Every request is reviewed first and reports real outcomes. |
| Mistaken entry | Undo after each grid entry, refused if the player has answered since. |
| Lost work | Forms keep their values, partial pastes leave only the rejected lines, and unsaved lineups and notes survive moving around the team. |
| Small windows and large text | No sideways page scrolling from 320 to 1440, or at 320 and 390 with the root font doubled. On a sideways phone (844 × 390) the answers fit under the question. |
| Keyboard, contrast, semantics, titles | Focus stays clear of pinned bars, tables have skip links, ineligible players give their reason in readable text, and pages have their own titles. |

**Choices worth knowing.** Intentional defaults are allowed after an explicit acknowledgement, and too few lines warns without blocking ([ADR 0005](decisions/0005-configurable-competition-formats.md)). "If needed" is the one wording for the middle answer. Unsaved lineups and notes are kept in memory only, so a reload warns first and then loses them.

**Still to test with people and devices.** Physical iPhones (Safari, Home Screen, software keyboard, Larger Text), VoiceOver and Voice Control, real delivery, production sign-in and latency, and the two short usability sessions above.
