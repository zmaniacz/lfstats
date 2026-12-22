// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import Link from "next/link";
import { useState } from "react";
import { MedalIcon } from "@phosphor-icons/react";
import type {
  BracketSection,
  BracketView,
  BracketViewPosition,
  BracketViewSide,
} from "@lfstats/db";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TeamLogo } from "@/components/teams/TeamLogo";
import { formatDateTime, formatOrdinal, formatTeamWithShortName } from "@/lib/format";
import { cn } from "@/lib/utils";

// Layout, in pixels.
const CARD_W = 232;
const CARD_H = 76;
const COL_GAP = 40;
const ROW_GAP = 14;
const HEADING_H = 28;
const SECTION_GAP = 36;

interface Placed {
  p: BracketViewPosition;
  x: number;
  y: number;
}

/**
 * A native finals bracket: positions as cards in columns, joined by lines from each match to
 * the one its winner goes on to. Play-in on the left, the winners bracket on top, the losers
 * bracket under it, the grand final (and reset) and third-place match on the right. Once every
 * match is decided, the medal winners and the rest of the final order sit above it.
 *
 * A grand final reset is drawn only once it is needed; `showUnplayedReset` (the admin editor
 * and wizard) draws it regardless.
 */
export function Bracket({
  bracket,
  competitionSlug,
  showTitle,
  showUnplayedReset = false,
}: {
  bracket: BracketView;
  competitionSlug: string;
  showTitle: boolean;
  showUnplayedReset?: boolean;
}) {
  const [hoverTeam, setHoverTeam] = useState<string | null>(null);
  const shown = showUnplayedReset
    ? bracket.positions
    : bracket.positions.filter(
        (p) => !(p.isReset && (p.status === "waiting" || p.status === "not_needed")),
      );
  const { placed, headings, width, height } = layout(shown);
  const byId = new Map(placed.map((pl) => [pl.p.id, pl]));

  // Lines follow winners only; a loser dropping into the losers bracket is named on its card.
  // The reset takes both grand finalists, so it gets one line.
  const lines: { from: Placed; to: Placed; slot: 1 | 2; teamId: string | null }[] = [];
  for (const to of placed) {
    const seen = new Set<string>();
    for (const f of to.p.feeds) {
      const from = byId.get(f.positionId);
      if (!from || seen.has(f.positionId)) continue;
      if (f.kind === "loser" && to.p.section !== "grand_final") continue;
      seen.add(f.positionId);
      lines.push({ from, to, slot: f.slot, teamId: from.p.winnerTeamId });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {showTitle ? bracket.name : "Bracket"}
          {!bracket.published && <Badge variant="outline">Unpublished</Badge>}
          {bracket.conflictCount > 0 && (
            <Badge variant="destructive">
              {bracket.conflictCount} conflict{bracket.conflictCount === 1 ? "" : "s"}
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {bracket.complete && bracket.finalOrder.length > 0 && (
          <FinalStandings bracket={bracket} competitionSlug={competitionSlug} />
        )}
        <div className="overflow-x-auto pb-2">
          <div className="relative" style={{ width, height }}>
            <svg
              width={width}
              height={height}
              className="pointer-events-none absolute inset-0 text-border"
              aria-hidden
            >
              {lines.map(({ from, to, slot, teamId }) => {
                const x1 = from.x + CARD_W;
                const y1 = from.y + CARD_H / 2;
                const x2 = to.x;
                // Into the slot the team fills; a straight line when there is only one feeder.
                const y2 = to.p.feeds.length > 1 ? to.y + slotY(slot) : to.y + CARD_H / 2;
                const mid = x2 - COL_GAP / 2;
                const lit = hoverTeam !== null && teamId === hoverTeam;
                return (
                  <path
                    key={`${from.p.id}-${to.p.id}`}
                    d={`M${x1},${y1} H${mid} V${y2} H${x2}`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={lit ? 2.5 : 1.5}
                    className={cn(lit && "text-primary")}
                  />
                );
              })}
            </svg>
            {headings.map((h) => (
              <div
                key={`${h.x}-${h.y}`}
                className="absolute truncate text-xs font-medium text-muted-foreground"
                style={{ left: h.x, top: h.y, width: CARD_W }}
              >
                {h.text}
              </div>
            ))}
            {placed.map(({ p, x, y }) => (
              <PositionCard
                key={p.id}
                position={p}
                bracket={bracket}
                competitionSlug={competitionSlug}
                hoverTeam={hoverTeam}
                onHoverTeam={setHoverTeam}
                style={{ left: x, top: y }}
              />
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function slotY(slot: 1 | 2): number {
  // The middle of each team row (see PositionCard: a 20px header, then two 28px rows).
  return slot === 1 ? 20 + 14 : 20 + 28 + 14;
}

function PositionCard({
  position: p,
  bracket,
  competitionSlug,
  hoverTeam,
  onHoverTeam,
  style,
}: {
  position: BracketViewPosition;
  bracket: BracketView;
  competitionSlug: string;
  hoverTeam: string | null;
  onHoverTeam: (teamId: string | null) => void;
  style: React.CSSProperties;
}) {
  const faded = p.status === "not_needed";
  const tiebreak = p.legs.find((l) => l.leg > 1 && l.gamesPlayed > 0);
  const hasTeam = (s: BracketViewSide) => s.kind === "team" && s.teamId === hoverTeam;
  const lit = hoverTeam !== null && (hasTeam(p.side1) || hasTeam(p.side2));

  return (
    <div
      className={cn(
        "absolute flex flex-col overflow-hidden rounded-md border bg-card text-sm shadow-xs",
        faded && "opacity-50",
        lit && "ring-2 ring-primary",
        p.status === "conflict" && "border-destructive",
      )}
      style={{ ...style, width: CARD_W, height: CARD_H }}
    >
      <div className="flex h-5 items-center gap-1.5 border-b bg-muted/50 px-2 text-[11px] text-muted-foreground">
        {p.matchId ? (
          <a href={`#match-${p.matchId}`} className="hover:underline">
            {p.code}
          </a>
        ) : (
          <span>{p.code}</span>
        )}
        <span className="ml-auto flex items-center gap-1.5 truncate">
          <StatusText position={p} tiebreak={tiebreak !== undefined} />
          {p.decidedByAdmin && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="cursor-help font-medium text-foreground">Admin</span>
              </TooltipTrigger>
              <TooltipContent>{p.decidedReason ?? "Decided by an admin"}</TooltipContent>
            </Tooltip>
          )}
        </span>
      </div>
      {[p.side1, p.side2].map((side, i) => (
        <SideRow
          key={i}
          side={side}
          tiebreakScore={tiebreak ? (i === 0 ? tiebreak.side1Score : tiebreak.side2Score) : null}
          bracket={bracket}
          competitionSlug={competitionSlug}
          onHoverTeam={onHoverTeam}
          bordered={i === 0}
        />
      ))}
    </div>
  );
}

function StatusText({
  position: p,
  tiebreak,
}: {
  position: BracketViewPosition;
  tiebreak: boolean;
}) {
  switch (p.status) {
    case "in_progress":
      return (
        <span className="flex items-center gap-1 text-foreground">
          <span className="size-1.5 rounded-full bg-primary" aria-hidden />
          {p.drawn ? "Tied" : p.legs.some((l) => l.leg > 1) ? "Tiebreak" : "In progress"}
        </span>
      );
    case "not_needed":
      return <span>Not needed</span>;
    case "walkover":
      return <span>Bye</span>;
    case "conflict":
      return <span className="text-destructive">Conflict</span>;
    case "decided":
      return <span>{tiebreak ? "Final · tiebreak" : "Final"}</span>;
    default:
      return p.scheduledAt ? <span>{formatDateTime(p.scheduledAt)}</span> : null;
  }
}

function SideRow({
  side,
  tiebreakScore,
  bracket,
  competitionSlug,
  onHoverTeam,
  bordered,
}: {
  side: BracketViewSide;
  tiebreakScore: number | null;
  bracket: BracketView;
  competitionSlug: string;
  onHoverTeam: (teamId: string | null) => void;
  bordered: boolean;
}) {
  const base = cn("flex h-7 items-center gap-2 px-2", bordered && "border-b");
  if (side.kind === "bye") {
    return <div className={cn(base, "text-muted-foreground italic")}>Bye</div>;
  }
  if (side.kind === "pending") {
    return (
      <div className={cn(base, "truncate text-xs text-muted-foreground")}>{side.description}</div>
    );
  }
  const team = bracket.teams[side.teamId];
  const name = team?.shortName ?? team?.name ?? "Unknown team";
  return (
    <div
      className={cn(base, side.won && "font-semibold", side.lost && "text-muted-foreground")}
      onMouseEnter={() => onHoverTeam(side.teamId)}
      onMouseLeave={() => onHoverTeam(null)}
    >
      <span className="w-4 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
        {side.seed ?? ""}
      </span>
      <TeamLogo
        teamId={side.teamId}
        hasLogo={team?.hasLogo ?? false}
        logoVersion={team?.logoVersion}
        name={name}
        size={18}
        className="text-[9px]"
      />
      {team ? (
        <Link
          href={`/competitions/${competitionSlug}/teams/${team.slug}`}
          className="min-w-0 flex-1 truncate hover:underline"
          title={team.name}
        >
          {name}
        </Link>
      ) : (
        <span className="min-w-0 flex-1 truncate">{name}</span>
      )}
      <span className="shrink-0 tabular-nums">
        {side.score ?? ""}
        {tiebreakScore !== null && (
          <span className="ml-1 text-xs text-muted-foreground">({tiebreakScore})</span>
        )}
      </span>
    </div>
  );
}

const MEDALS = [
  { label: "1st", className: "text-amber-400" },
  { label: "2nd", className: "text-slate-400" },
  { label: "3rd", className: "text-amber-700" },
] as const;

/** The medal winners, then everyone else in final order (shared placements split by seed). */
function FinalStandings({
  bracket,
  competitionSlug,
}: {
  bracket: BracketView;
  competitionSlug: string;
}) {
  const podium = bracket.finalOrder.slice(0, MEDALS.length);
  const rest = bracket.finalOrder.slice(MEDALS.length);
  const teamLink = (teamId: string, className?: string) => {
    const team = bracket.teams[teamId];
    if (!team) return <span className={className}>Unknown team</span>;
    return (
      <Link
        href={`/competitions/${competitionSlug}/teams/${team.slug}`}
        className={cn("hover:underline", className)}
        title={team.name}
      >
        {formatTeamWithShortName(team.name, team.shortName)}
      </Link>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <ol className="grid gap-3 sm:grid-cols-3" aria-label="Final standings">
        {podium.map(({ teamId }, i) => {
          const medal = MEDALS[i]!;
          const team = bracket.teams[teamId];
          return (
            <li
              key={teamId}
              className="flex min-w-0 items-center gap-3 rounded-md border bg-muted/30 px-3 py-2"
            >
              <MedalIcon
                weight="fill"
                className={cn("size-8 shrink-0", medal.className)}
                aria-hidden
              />
              <TeamLogo
                teamId={teamId}
                hasLogo={team?.hasLogo ?? false}
                logoVersion={team?.logoVersion}
                name={team?.name ?? "?"}
                size={32}
              />
              <div className="flex min-w-0 flex-col">
                <span className="text-xs text-muted-foreground">{medal.label}</span>
                {teamLink(teamId, "font-semibold leading-tight break-words")}
              </div>
            </li>
          );
        })}
      </ol>
      {rest.length > 0 && (
        <ol className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
          {rest.map(({ teamId, rank }) => (
            <li key={teamId} className="flex items-center gap-1.5">
              <span className="tabular-nums">{formatOrdinal(rank)}</span>
              {teamLink(teamId, "text-foreground")}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/**
 * Places every position. Each section is a band of columns; within a column a position sits
 * level with the matches that feed it from its own section (a tree), or in row order when
 * nothing does. Bands: play-in left of everything, winners on top, losers below, finals right.
 */
function layout(positions: BracketViewPosition[]) {
  const bySection = (s: BracketSection) => positions.filter((p) => p.section === s);
  const maxCol = (ps: BracketViewPosition[]) => Math.max(0, ...ps.map((p) => p.column));
  const playIn = bySection("play_in");
  const winners = bySection("winners");
  const losers = bySection("losers");
  const finals = [...bySection("grand_final"), ...bySection("placement")];
  const third = bySection("third_place");

  const step = CARD_W + COL_GAP;
  const playInCols = maxCol(playIn);
  const mainCols = Math.max(maxCol(winners), maxCol(losers));
  const placed = new Map<string, Placed>();
  const headings: { x: number; y: number; text: string }[] = [];

  /** Lays out one band from `top`; returns its bottom. */
  const band = (ps: BracketViewPosition[], xOffset: number, top: number): number => {
    if (ps.length === 0) return top;
    const inBand = new Set(ps.map((p) => p.id));
    const cols = maxCol(ps);
    const columnAt = (col: number) =>
      ps.filter((p) => p.column === col).sort((a, b) => a.row - b.row);
    const xAt = (col: number) => xOffset + (col - 1) * step;
    const first = top + HEADING_H;
    const rowStep = CARD_H + ROW_GAP;
    /** Places a column's cards at their wanted y, in row order, pushing down any overlap. */
    const place = (col: number, wanted: (p: BracketViewPosition, i: number) => number) => {
      let next = first;
      for (const [i, p] of columnAt(col).entries()) {
        const y = Math.max(next, wanted(p, i));
        placed.set(p.id, { p, x: xAt(col), y });
        next = y + rowStep;
      }
    };
    const winnerFeeders = (p: BracketViewPosition) =>
      p.feeds
        .filter((f) => f.kind === "winner" && inBand.has(f.positionId))
        .map((f) => placed.get(f.positionId))
        .filter((f): f is Placed => f !== undefined);

    // The fullest column is spaced evenly. Byes leave earlier columns with fewer matches; each
    // of those sits beside the match it feeds. Later columns sit level with their feeders.
    let anchor = 1;
    for (let col = 2; col <= cols; col++) {
      if (columnAt(col).length > columnAt(anchor).length) anchor = col;
    }
    place(anchor, (_p, i) => first + i * rowStep);
    for (let col = anchor - 1; col >= 1; col--) {
      place(col, (p) => {
        const target = columnAt(col + 1).find((t) =>
          t.feeds.some((f) => f.kind === "winner" && f.positionId === p.id),
        );
        const at = target ? placed.get(target.id) : undefined;
        if (!at) return first;
        const siblings = target!.feeds.filter(
          (f) => f.kind === "winner" && columnAt(col).some((c) => c.id === f.positionId),
        );
        if (siblings.length < 2) return at.y;
        const mine = siblings.findIndex((f) => f.positionId === p.id);
        return at.y + (mine === 0 ? -rowStep / 2 : rowStep / 2);
      });
    }
    for (let col = anchor + 1; col <= cols; col++) {
      place(col, (p) => {
        const feeders = winnerFeeders(p);
        return feeders.length > 0
          ? feeders.reduce((sum, f) => sum + f.y, 0) / feeders.length
          : first;
      });
    }

    let bottom = top;
    for (let col = 1; col <= cols; col++) {
      const column = columnAt(col);
      if (column.length === 0) continue;
      headings.push({ x: xAt(col), y: top, text: column[0]!.label });
      for (const p of column) bottom = Math.max(bottom, placed.get(p.id)!.y + CARD_H);
    }
    return bottom;
  };

  const playInBottom = band(playIn, 0, 0);
  const mainX = playInCols * step;
  const winnersBottom = band(winners, mainX, 0);
  const losersTop = losers.length > 0 ? winnersBottom + SECTION_GAP : winnersBottom;
  const losersBottom = band(losers, mainX, losersTop);

  // Finals: level with what feeds them, one column each to the right.
  const finalsX = mainX + mainCols * step;
  let finalsBottom = 0;
  for (const p of finals.sort((a, b) => a.column - b.column)) {
    const feeders = p.feeds
      .map((f) => placed.get(f.positionId))
      .filter((f): f is Placed => f !== undefined);
    const x = finalsX + (p.column - 1) * step;
    const y = feeders.length > 0 ? feeders.reduce((s, f) => s + f.y, 0) / feeders.length : 0;
    // A reset has the grand final as both feeders, so it sits level with it.
    placed.set(p.id, { p, x, y: Math.max(HEADING_H, y) });
    headings.push({ x, y: Math.max(HEADING_H, y) - HEADING_H + 6, text: p.label });
    finalsBottom = Math.max(finalsBottom, Math.max(HEADING_H, y) + CARD_H);
  }
  // Third place: under the final, in the final's column.
  for (const p of third) {
    const finalPos = [...placed.values()]
      .filter((pl) => pl.p.section === "winners")
      .sort((a, b) => b.p.column - a.p.column)[0];
    const x = finalPos ? finalPos.x : finalsX;
    const y = (finalPos ? finalPos.y : 0) + CARD_H + SECTION_GAP + HEADING_H;
    placed.set(p.id, { p, x, y });
    headings.push({ x, y: y - HEADING_H + 6, text: p.label });
    finalsBottom = Math.max(finalsBottom, y + CARD_H);
  }

  const width = Math.max(...[...placed.values()].map((pl) => pl.x + CARD_W), CARD_W);
  const height = Math.max(playInBottom, winnersBottom, losersBottom, finalsBottom);
  return { placed: [...placed.values()], headings, width, height };
}
