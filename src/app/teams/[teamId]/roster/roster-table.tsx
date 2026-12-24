"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  type SortingState,
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_basic,
  sortFn_alphanumeric,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, MailX, Search } from "lucide-react";
import type { RosterRow } from "@/lib/roster";
import { Badge, cn } from "@/components/kit";
import { LinkPending } from "@/components/link-pending";
import { ScrollableTable } from "@/components/scrollable-table";

const formTone = (c: string) => (c === "W" ? "" : "text-muted");

// TanStack Table v9: features are registered once at module scope.
const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { basic: sortFn_basic, alphanumeric: sortFn_alphanumeric },
});
// A phone starts with the name, one stat and anything wrong. The rest is one tap away.
const EXTRA = new Set(["rating", "winPct", "form"]);
const helper = createColumnHelper<typeof features, RosterRow>();

export function RosterTable({ rows, selectedId, teamId, levels }: { rows: RosterRow[]; selectedId?: string; teamId: string; levels: string[] }) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [query, setQuery] = useState("");
  const [rating, setRating] = useState("");
  const [position, setPosition] = useState("");
  const [side, setSide] = useState("");
  const [status, setStatus] = useState("active");
  const [allColumns, setAllColumns] = useState(false);
  const extra = (column: string) => !allColumns && EXTRA.has(column) && "max-sm:hidden";

  const data = useMemo(
    () =>
      rows.filter(
        (r) =>
          (!rating || r.ntrp.startsWith(rating)) &&
          (!position || r.prefers === position) &&
          (!side || (side === "unknown" ? r.courtSide == null : side === "left" ? r.hand === "left" : r.courtSide === side || r.courtSide === "both")) &&
          (status === "all" || (status === "active" ? r.active : !r.active)) &&
          r.name.toLowerCase().includes(query.trim().toLowerCase()),
      ),
    [rows, rating, position, side, status, query],
  );

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor("name", {
          header: "Player",
          sortFn: "alphanumeric",
          cell: ({ row: { original: r } }) => (
            <span className="font-medium sm:whitespace-nowrap">
              {r.name}
              {r.active && r.optedOut && (
                <span className="flex items-center gap-1 text-xs font-semibold text-no">
                  <MailX aria-hidden className="h-3.5 w-3.5 shrink-0" /> Opted out of {r.optedOut}
                </span>
              )}
              {(r.role !== "player" || r.plays) && (
                <span className="block text-xs font-normal text-muted">
                  {[r.role !== "player" ? r.role[0].toUpperCase() + r.role.slice(1) : null, r.plays || null].filter(Boolean).join(" · ")}
                </span>
              )}
            </span>
          ),
        }),
        helper.accessor((r) => r.ntrpValue ?? -1, {
          id: "rating",
          header: "NTRP / UTR",
          sortFn: "basic",
          cell: ({ row: { original: r } }) => (
            <span className="whitespace-nowrap">
              {r.ntrp}
              <span className="block text-xs text-muted">{r.utr != null ? `UTR ${r.utr.toFixed(2)}` : "No UTR"}</span>
            </span>
          ),
        }),
        helper.display({
          id: "record",
          header: "Record",
          cell: ({ row: { original: r } }) => (
            <span className="whitespace-nowrap">
              {r.total}
              <span className="block text-xs text-muted">S {r.singles} · D {r.doubles}</span>
            </span>
          ),
        }),
        helper.accessor((r) => r.winPct ?? -1, {
          id: "winPct",
          header: "Win %",
          sortFn: "basic",
          cell: ({ row: { original: r } }) => (r.winPct == null ? <span className="text-muted">–</span> : `${(r.winPct * 100).toFixed(1)}%`),
        }),
        helper.display({
          id: "form",
          header: "Form",
          cell: ({ row: { original: r } }) =>
            r.form ? (
              <span className="font-mono font-semibold tracking-wider" aria-label={`Last results: ${r.form.split("").map((c) => (c === "W" ? "win" : "loss")).join(", ")}`}>
                {r.form.split("").map((c, i) => <span key={i} className={formTone(c)}>{c}</span>)}
              </span>
            ) : (
              <span className="text-muted">–</span>
            ),
        }),
        helper.accessor("status", {
          header: "Status",
          sortFn: "alphanumeric",
          cell: ({ row: { original: r } }) => <Badge tone={r.statusTone}>{r.status}</Badge>,
        }),
      ]),
    [],
  );

  const table = useTable({
    features,
    columns,
    data,
    state: { sorting },
    onSortingChange: setSorting,
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-[min(12rem,100%)] flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-muted pointer-coarse:top-3.5" />
          <label htmlFor="roster-q" className="sr-only">Filter roster</label>
          <input id="roster-q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="input pl-8" />
        </div>
        <label htmlFor="roster-rating" className="sr-only">Rating</label>
        <select id="roster-rating" value={rating} onChange={(e) => setRating(e.target.value)} className="input w-auto">
          <option value="">Rating: all</option>
          {levels.map((l) => <option key={l} value={l}>NTRP {l}</option>)}
        </select>
        <label htmlFor="roster-pos" className="sr-only">Position</label>
        <select id="roster-pos" value={position} onChange={(e) => setPosition(e.target.value)} className="input w-auto">
          <option value="">Position: all</option>
          <option value="singles">Prefers singles</option>
          <option value="doubles">Prefers doubles</option>
          <option value="either">Either</option>
        </select>
        <label htmlFor="roster-side" className="sr-only">Side</label>
        <select id="roster-side" value={side} onChange={(e) => setSide(e.target.value)} className="input w-auto">
          <option value="">Side: all</option>
          <option value="deuce">Plays deuce</option>
          <option value="ad">Plays ad</option>
          <option value="left">Left-handed</option>
          <option value="unknown">Side not set</option>
        </select>
        <label htmlFor="roster-status" className="sr-only">Status</label>
        <select id="roster-status" value={status} onChange={(e) => setStatus(e.target.value)} className="input w-auto">
          <option value="active">Status: active</option>
          <option value="inactive">Inactive</option>
          <option value="all">All</option>
        </select>
      </div>
      <ScrollableTable>
        <table className="w-full text-sm">
          <thead className="table-head">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((h) => {
                  const sorted = h.column.getIsSorted();
                  return (
                    <th key={h.id} scope="col" className={cn("px-3 py-2 whitespace-nowrap", h.column.id === "name" && "sticky-col pl-2", extra(h.column.id))} aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}>
                      {h.column.getCanSort() ? (
                        <button type="button" onClick={h.column.getToggleSortingHandler()} className="btn btn-sm -mx-2 max-w-none gap-1 px-2 border-muted/50">
                          <table.FlexRender header={h} />
                          {sorted === "asc" ? <ArrowUp aria-hidden className="h-3 w-3" /> : sorted === "desc" ? <ArrowDown aria-hidden className="h-3 w-3" /> : <ArrowUpDown aria-hidden className="h-3 w-3 opacity-50" />}
                        </button>
                      ) : (
                        <table.FlexRender header={h} />
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-line">
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id} id={`p-${row.original.id}`} className={cn("has-data-pending:bg-subtle", row.original.id === selectedId && "bg-subtle")} aria-selected={row.original.id === selectedId}>
                {row.getAllCells().map((cell) => {
                  const player = row.original;
                  const column = cell.column.id;
                  const history = ["record", "winPct", "form"].includes(column);
                  const contact = column === "status" && !player.flags;
                  const tab = history ? "&tab=history" : contact ? "&tab=contact" : "";
                  return (
                    <td key={cell.id} className={cn("px-3 py-2.5", column === "name" ? "sticky-col max-w-40 pl-2 sm:max-w-none" : "relative", column === "name" && player.id === selectedId && "bg-subtle", extra(column))}>
                      <Link
                        href={`/teams/${teamId}/roster?player=${player.id}${tab}#player-detail`}
                        prefetch={false}
                        className="cursor-pointer after:absolute after:inset-0 hover:underline outline-hidden! focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
                      >
                        <table.FlexRender cell={cell} />
                        <span className="sr-only">
                          {" — "}{player.name}, {history ? "Match history" : contact ? "Contact & details" : "Overview & stats"}
                        </span>
                        <LinkPending />
                      </Link>
                    </td>
                  );
                })}
              </tr>
            ))}
            {!table.getRowModel().rows.length && (
              <tr>
                <td colSpan={6} className="px-5 py-6 text-center text-muted">No players match these filters</td>
              </tr>
            )}
          </tbody>
        </table>
      </ScrollableTable>
      <button type="button" className="btn btn-sm sm:hidden" aria-pressed={allColumns} onClick={() => setAllColumns((x) => !x)}>
        {allColumns ? "Show fewer columns" : "Compare ratings, wins and form"}
      </button>
    </div>
  );
}
