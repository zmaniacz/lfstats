// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { CenterLink } from "@/components/filters/ViewFiltersProvider";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { HeadToHeadGameRow } from "@lfstats/db";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatDateTime,
  formatGameName,
  formatRatio,
  formatScore,
  formatWinRate,
} from "@/lib/format";
import { getTeamColor } from "@/lib/team-colors";
import { POSITIONS } from "@/lib/positions";

const PAGE_SIZE = 15;

type SortColumn = "game" | "center" | "outcome" | "shot" | "shotBy" | "missiled" | "missiledBy";

type SortState = { column: SortColumn; dir: "asc" | "desc" };

function outcomeLabel(g: HeadToHeadGameRow): string {
  if (g.outcome === "draw") return "Draw";
  const how = g.outcome === "elimination" ? "Elimination" : "Score";
  if (g.mainResult === "win") return `Win — ${how}`;
  if (g.mainResult === "loss") return `Loss — ${how}`;
  return g.outcome;
}

function getSortValue(g: HeadToHeadGameRow, col: SortColumn): string | number {
  switch (col) {
    case "game":
      return g.startTime.getTime();
    case "center":
      return g.centerName.toLowerCase();
    case "outcome":
      return outcomeLabel(g);
    case "shot":
      return g.shotsHit;
    case "shotBy":
      return g.shotsHitBy;
    case "missiled":
      return g.missileHits;
    case "missiledBy":
      return g.missileHitsBy;
  }
}

function SortableHead({
  column,
  sort,
  onSort,
  children,
}: {
  column: SortColumn;
  sort: SortState;
  onSort: (col: SortColumn) => void;
  children: React.ReactNode;
}) {
  const isActive = sort.column === column;
  const Icon = isActive ? (sort.dir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <TableHead>
      <button
        className="flex items-center gap-1 hover:text-foreground transition-colors"
        onClick={() => onSort(column)}
      >
        {children}
        <Icon className={`h-3 w-3 ${isActive ? "" : "opacity-40"}`} />
      </button>
    </TableHead>
  );
}

function PositionCell({ position, colourEnum }: { position: number; colourEnum: number }) {
  return (
    <span className={getTeamColor(colourEnum)?.text ?? ""}>
      {POSITIONS[position]?.abbr ?? String(position)}
    </span>
  );
}

export function HeadToHeadGamesTable({
  games,
  mainCallsign,
  targetCallsign,
}: {
  games: HeadToHeadGameRow[];
  mainCallsign: string;
  targetCallsign: string;
}) {
  const [sort, setSort] = useState<SortState>({ column: "game", dir: "desc" });
  const [page, setPage] = useState(1);

  function handleSort(col: SortColumn) {
    setSort((prev) =>
      prev.column === col
        ? { column: col, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { column: col, dir: "desc" },
    );
    setPage(1);
  }

  const sorted = useMemo(() => {
    return [...games].sort((a, b) => {
      const va = getSortValue(a, sort.column);
      const vb = getSortValue(b, sort.column);
      const cmp =
        typeof va === "number" ? va - (vb as number) : (va as string).localeCompare(vb as string);
      return sort.dir === "asc" ? cmp : -cmp;
    });
  }, [games, sort]);

  const totalPages = Math.ceil(sorted.length / PAGE_SIZE);
  const pageGames = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const showRelation = games.some((g) => g.isSameTeam) && games.some((g) => !g.isSameTeam);

  if (games.length === 0) {
    return <p className="text-muted-foreground">No games match these filters.</p>;
  }

  return (
    <div className="space-y-4">
      <Table>
        <TableHeader>
          <TableRow>
            <SortableHead column="game" sort={sort} onSort={handleSort}>
              Game
            </SortableHead>
            <SortableHead column="center" sort={sort} onSort={handleSort}>
              Center
            </SortableHead>
            <SortableHead column="outcome" sort={sort} onSort={handleSort}>
              Outcome
            </SortableHead>
            <TableHead>Team Score</TableHead>
            <TableHead title={mainCallsign}>Player</TableHead>
            <TableHead title={targetCallsign}>Target</TableHead>
            <SortableHead column="shot" sort={sort} onSort={handleSort}>
              Shot
            </SortableHead>
            <SortableHead column="shotBy" sort={sort} onSort={handleSort}>
              Shot By
            </SortableHead>
            <SortableHead column="missiled" sort={sort} onSort={handleSort}>
              Missiled
            </SortableHead>
            <SortableHead column="missiledBy" sort={sort} onSort={handleSort}>
              Missiled By
            </SortableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pageGames.map((g) => {
            const winner = g.teams.find((t) => t.result === "win");
            const winnerColor = winner ? getTeamColor(winner.colourEnum) : undefined;
            const sortedTeams = [...g.teams].sort((a, b) =>
              a.result === "win" ? -1 : b.result === "win" ? 1 : 0,
            );
            return (
              <TableRow key={g.id}>
                <TableCell>
                  <Link
                    href={`/games/${g.gameSlug}`}
                    className={`hover:underline font-medium ${winnerColor?.text ?? "text-muted-foreground"}`}
                  >
                    {formatGameName(g.description, g.startTime)}
                  </Link>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {formatDateTime(g.startTime)}
                  </div>
                </TableCell>
                <TableCell>
                  <CenterLink slug={g.centerSlug} className="hover:underline">
                    {g.centerName}
                  </CenterLink>
                </TableCell>
                <TableCell>
                  {outcomeLabel(g)}
                  {showRelation && (
                    <Badge variant="outline" className="ml-2 text-xs px-1 py-0">
                      {g.isSameTeam ? "Teammate" : "Opponent"}
                    </Badge>
                  )}
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-1.5 tabular-nums">
                    {sortedTeams.map((team, i) => (
                      <Fragment key={i}>
                        {i > 0 && <span className="text-muted-foreground">–</span>}
                        <span className={getTeamColor(team.colourEnum)?.text ?? ""}>
                          {formatScore(
                            (team.score ?? 0) +
                              (team.eliminationBonus ?? 0) +
                              (team.penaltyScore ?? 0),
                          )}
                        </span>
                      </Fragment>
                    ))}
                  </span>
                </TableCell>
                <TableCell>
                  <PositionCell position={g.mainPosition} colourEnum={g.mainColourEnum} />
                </TableCell>
                <TableCell>
                  <PositionCell position={g.targetPosition} colourEnum={g.targetColourEnum} />
                  {g.targetCallsign !== targetCallsign && (
                    <span className="ml-1 text-xs text-muted-foreground">
                      as {g.targetCallsign}
                    </span>
                  )}
                </TableCell>
                <TableCell className="tabular-nums">{g.shotsHit}</TableCell>
                <TableCell className="tabular-nums">{g.shotsHitBy}</TableCell>
                <TableCell className="tabular-nums">{g.missileHits}</TableCell>
                <TableCell className="tabular-nums">{g.missileHitsBy}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          {games.length} {games.length === 1 ? "game" : "games"} · page {page} of{" "}
          {Math.max(1, totalPages)}
        </p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPage((p) => p - 1)}
            disabled={page <= 1}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPage((p) => p + 1)}
            disabled={page >= totalPages}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}

export function HeadToHeadTotals({
  games,
  showWinRate,
}: {
  games: HeadToHeadGameRow[];
  /** Only meaningful when every game is against the target as an opponent. */
  showWinRate: boolean;
}) {
  const t = games.reduce(
    (acc, g) => ({
      shot: acc.shot + g.shotsHit,
      shotBy: acc.shotBy + g.shotsHitBy,
      missiled: acc.missiled + g.missileHits,
      missiledBy: acc.missiledBy + g.missileHitsBy,
    }),
    { shot: 0, shotBy: 0, missiled: 0, missiledBy: 0 },
  );
  const items: [string, string][] = [
    ["Games", String(games.length)],
    ["Shot", String(t.shot)],
    ["Shot By", String(t.shotBy)],
    ["Shot Ratio", formatRatio(t.shot, t.shotBy)],
    ["Missiled", String(t.missiled)],
    ["Missiled By", String(t.missiledBy)],
    ["Missile Ratio", formatRatio(t.missiled, t.missiledBy)],
  ];
  if (showWinRate) {
    const wins = games.filter((g) => g.mainResult === "win").length;
    items.splice(1, 0, ["Win Rate", formatWinRate(wins, games.length)]);
  }
  return (
    <dl className="flex flex-wrap gap-x-10 gap-y-4">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-xl font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
