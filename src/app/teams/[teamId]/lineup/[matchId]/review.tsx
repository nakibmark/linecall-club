"use client";
import { Send } from "lucide-react";
import type { Issue, Slots, lineupOpenings, publishAudience } from "@/lib/lineup";
import { type Format, playersPerLine } from "@/lib/usta";
import { ReviewLine } from "@/components/request-review";
import { Sheet } from "@/components/sheet";

/**
 * What publishing would do, before it does it: the lines, what's in the way,
 * and who hears about it. Open lines have their own button, so a lineup with
 * defaults is always a choice.
 */
export function LineupReview({
  format,
  slots,
  nameOf,
  issues,
  openings,
  audience,
  reachable,
  version,
  live,
  pending,
  error,
  onPublish,
  onFix,
  onClose,
}: {
  format: Format;
  slots: Slots;
  nameOf: (personId: string) => string;
  issues: Issue[];
  openings: ReturnType<typeof lineupOpenings>;
  audience: ReturnType<typeof publishAudience>;
  reachable: (personId: string) => boolean;
  /** The version this would become. */
  version: number;
  /** Players can already see an earlier version. */
  live: boolean;
  pending: boolean;
  error?: string;
  onPublish: (acceptOpenings: boolean) => void;
  onFix: (slot: string) => void;
  onClose: () => void;
}) {
  const errors = issues.filter((i) => i.level === "error");
  const warnings = issues.filter((i) => i.level === "warning");
  const empty = !live && !openings.players;
  const names = (ids: string[]) => ids.map(nameOf);
  const messages = [...audience.assignment, ...audience.removal, ...audience.info];
  const unreachable = messages.filter((id) => !reachable(id));
  const assignment = audience.assignment.filter(reachable);
  const removal = audience.removal.filter(reachable);
  const info = audience.info.filter(reachable);
  const openLines = openings.open.map((l) => l.line);
  const publishLabel = live ? `Publish changes (v${version})` : "Publish lineup";

  return (
    <Sheet
      open
      onClose={onClose}
      title="Review lineup"
      sub={`${openings.full} of ${format.lines.length} lines full`}
      footer={
        <div className="space-y-2">
          {error && (
            <p role="alert" className="text-sm text-no">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {!errors.length && !openings.open.length && (
              <button type="button" className="btn-primary" disabled={pending} onClick={() => onPublish(false)}>
                <Send aria-hidden className="h-4 w-4" /> {pending ? "Publishing…" : publishLabel}
              </button>
            )}
            <button type="button" className={errors.length || openings.open.length ? "btn-primary" : "btn"} onClick={onClose}>
              Keep working on it
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-5 text-sm">
        <dl className="divide-y divide-line border-y border-line">
          {format.lines.map((l) => {
            const ids = Array.from({ length: playersPerLine(l) }, (_, i) => slots[`${l.key}-${i + 1}`]);
            const open = ids.some((id) => !id);
            return (
              <div key={l.key} className="flex gap-3 py-2">
                <dt className="w-8 shrink-0 font-semibold">{l.key}</dt>
                <dd className={open ? "text-muted" : undefined}>{ids.every((id) => !id) ? "Open" : ids.map((id) => (id ? nameOf(id) : "needs a partner")).join(" and ")}</dd>
              </div>
            );
          })}
        </dl>

        {errors.length > 0 && (
          <section>
            <h3 className="font-medium">Fix before publishing</h3>
            <ul className="mt-1 space-y-1">
              {errors.map((i, n) => (
                <li key={n} className="text-no">
                  {i.message}{" "}
                  {i.slot && (
                    <button type="button" className="font-medium underline underline-offset-4" onClick={() => onFix(i.slot!)}>
                      Go to {i.slot.split("-")[0]}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {warnings.length > 0 && (
          <section>
            <h3 className="font-medium">Worth a look</h3>
            <ul className="mt-1 space-y-1 text-muted">
              {warnings.map((i, n) => (
                <li key={n}>{i.message}</li>
              ))}
            </ul>
          </section>
        )}

        {empty ? (
          <p className="text-muted">Add at least one player before you publish</p>
        ) : (
          !errors.length && (
            <section>
              <h3 className="sr-only">Who hears about it</h3>
              {messages.length ? (
                <dl className="space-y-3">
                  {assignment.length > 0 && <ReviewLine title="Get their line and partner to confirm" names={names(assignment)} />}
                  {removal.length > 0 && <ReviewLine title="Told they’re out of the lineup" names={names(removal)} />}
                  {info.length > 0 && <ReviewLine title="Told they’re sitting this one out" names={names(info)} />}
                  {audience.leftOut.length > 0 && <ReviewLine title="Not messaged because they said No" names={names(audience.leftOut)} />}
                  {unreachable.length > 0 && <ReviewLine title="No way to reach" names={names(unreachable)} />}
                </dl>
              ) : (
                <p className="text-muted">Nobody needs a message about this change</p>
              )}
            </section>
          )
        )}

        {!errors.length && !empty && openings.open.length > 0 && (
          <section className="group-box space-y-3 py-4">
            <div>
              <h3 className="font-medium">Leaving {openLines.join(", ")} open on purpose?</h3>
              <p className="text-muted">
                {openLines.length === 1 ? "That line counts as a default" : "Those lines count as defaults"} unless you fill {openLines.length === 1 ? "it" : "them"} later
              </p>
            </div>
            <button type="button" className="btn whitespace-normal" disabled={pending} onClick={() => onPublish(true)}>
              {pending ? "Publishing…" : `Publish with ${openLines.join(", ")} open`}
            </button>
          </section>
        )}
      </div>
    </Sheet>
  );
}
