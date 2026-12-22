// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { and, asc, eq } from "drizzle-orm";
import { db } from "../client";
import { competition, competitionBracket, competitionTeam } from "../schema";
import {
  defaultPositionLabel,
  isBracketComplete,
  rankPlacements,
  resolveBracket,
  type BracketPosition,
  type BracketSection,
  type PositionStatus,
  type ResolvedSide,
} from "../lib/bracket";
import { loadBracket, type LoadedBracket } from "./competition-bracket";
import { getCompetitionMatchResults } from "./competition-tournament";
import { getLbCompetitionMatchResults } from "./competition-laserball";
import { getTeamLogoUrl } from "../lib/team-logos";

/**
 * Brackets shaped for drawing: every position with its label, its two sides (team, seed and
 * score), its status and the positions that feed it. Plain data, so it can cross into a client
 * component.
 */

export interface BracketViewTeam {
  id: string;
  name: string;
  shortName: string | null;
  slug: string;
  hasLogo: boolean;
  logoVersion: number;
}

export type BracketViewSide =
  | {
      kind: "team";
      teamId: string;
      /** The bracket seed, when the team was seeded into this bracket. */
      seed: number | null;
      /** Match total for SM5 (game points + match bonus), goals for Laserball. Null unplayed. */
      score: number | null;
      won: boolean;
      lost: boolean;
    }
  | { kind: "bye" }
  | { kind: "pending"; description: string };

export interface BracketViewLeg {
  leg: number;
  matchId: string;
  matchNumber: number;
  /** In the position's side order, not the match's team order. */
  side1Score: number | null;
  side2Score: number | null;
  gamesPlayed: number;
}

export interface BracketViewPosition {
  id: string;
  code: string;
  section: BracketSection;
  column: number;
  row: number;
  label: string;
  /** A grand final reset, played only if the losers-bracket team wins the grand final. */
  isReset: boolean;
  status: PositionStatus;
  side1: BracketViewSide;
  side2: BracketViewSide;
  winnerTeamId: string | null;
  /** The last leg with games ended level, and nothing has decided the position yet. */
  drawn: boolean;
  /** The first leg's match, for linking. Null for a walkover or an unneeded reset. */
  matchId: string | null;
  matchNumber: number | null;
  scheduledAt: Date | null;
  /** Every leg; a second one is a tiebreak. */
  legs: BracketViewLeg[];
  decidedByAdmin: boolean;
  decidedReason: string | null;
  /** The positions whose winner or loser fills each slot, for connector lines. */
  feeds: { slot: 1 | 2; positionId: string; kind: "winner" | "loser" }[];
}

export interface BracketView {
  id: string;
  name: string;
  published: boolean;
  gameType: "sm5" | "lb";
  positions: BracketViewPosition[];
  teams: Record<string, BracketViewTeam>;
  championTeamId: string | null;
  placements: { teamId: string; placement: number }[];
  /** Every needed match is decided, so the final order stands. */
  complete: boolean;
  /** `placements` one team per rank, shared placements split by bracket seed. */
  finalOrder: { teamId: string; placement: number; rank: number }[];
  conflictCount: number;
}

/**
 * A competition's brackets, published ones only unless `includeUnpublished` (admins), in
 * sort order.
 */
export async function getCompetitionBracketViews(
  competitionId: string,
  options: { includeUnpublished?: boolean; bracketId?: string } = {},
): Promise<BracketView[]> {
  const rows = await db
    .select({ id: competitionBracket.id })
    .from(competitionBracket)
    .where(
      and(
        eq(competitionBracket.competitionId, competitionId),
        options.includeUnpublished ? undefined : eq(competitionBracket.published, true),
        options.bracketId ? eq(competitionBracket.id, options.bracketId) : undefined,
      ),
    )
    .orderBy(asc(competitionBracket.sortOrder), asc(competitionBracket.name));
  if (rows.length === 0) return [];

  const loaded = (await Promise.all(rows.map((r) => loadBracket(r.id)))).filter(
    (b): b is NonNullable<typeof b> => b !== null,
  );
  if (loaded.length === 0) return [];
  const gameType = loaded[0]!.gameType;

  const teams = await competitionTeams(competitionId);

  // Each match's score per team, whichever side of the match the team is on.
  const scores = new Map<string, Map<string, number>>();
  const scheduled = new Map<string, Date | null>();
  const matchNumbers = new Map<string, number>();
  if (gameType === "lb") {
    const results = await getLbCompetitionMatchResults(competitionId);
    for (const r of results) {
      matchNumbers.set(r.matchId, r.matchNumber);
      if (r.halves.length === 0 || !r.team1 || !r.team2) continue;
      scores.set(
        r.matchId,
        new Map([
          [r.team1.id, r.outcome.team1Goals],
          [r.team2.id, r.outcome.team2Goals],
        ]),
      );
    }
  } else {
    const results = await getCompetitionMatchResults(competitionId, undefined, "all");
    for (const r of results) {
      matchNumbers.set(r.matchId, r.matchNumber);
      scheduled.set(r.matchId, r.game1ScheduledStartTime);
      if (r.games.length === 0 || !r.team1Id || !r.team2Id) continue;
      scores.set(
        r.matchId,
        new Map([
          [r.team1Id, r.team1TotalPoints],
          [r.team2Id, r.team2TotalPoints],
        ]),
      );
    }
  }

  return loaded.map((b) => toBracketView(b, { teams, scores, scheduled, matchNumbers }));
}

async function competitionTeams(competitionId: string): Promise<Record<string, BracketViewTeam>> {
  const rows = await db
    .select({
      id: competitionTeam.id,
      name: competitionTeam.name,
      shortName: competitionTeam.shortName,
      slug: competitionTeam.slug,
      hasLogo: competitionTeam.hasLogo,
      logoVersion: competitionTeam.logoVersion,
    })
    .from(competitionTeam)
    .where(eq(competitionTeam.competitionId, competitionId));
  return Object.fromEntries(rows.map((t) => [t.id, t]));
}

type ViewSource = Pick<
  LoadedBracket,
  "gameType" | "positions" | "seedTeams" | "matches" | "legs" | "resolved"
> & {
  bracket: { id: string; name: string; published: boolean };
};

interface ViewContext {
  teams: Record<string, BracketViewTeam>;
  scores: Map<string, Map<string, number>>;
  scheduled: Map<string, Date | null>;
  matchNumbers: Map<string, number>;
}

function toBracketView(b: ViewSource, ctx: ViewContext): BracketView {
  const { teams, scores, scheduled, matchNumbers } = ctx;
  const doubleElim = b.positions.some((p) => p.section === "losers");
  const columns = new Map<BracketSection, number>();
  for (const p of b.positions) {
    columns.set(p.section, Math.max(columns.get(p.section) ?? 0, p.column));
  }
  const seedOf = new Map<string, number>();
  b.seedTeams.forEach((t, i) => {
    if (t) seedOf.set(t, i + 1);
  });

  const positions: BracketViewPosition[] = b.positions.map((p) => {
    const r = b.resolved.positions.get(p.id)!;
    const legs = b.matches.filter((m) => m.positionId === p.id).sort((x, y) => x.leg - y.leg);
    const teamOf = (s: ResolvedSide) => (s.kind === "team" ? s.teamId : null);
    const t1 = teamOf(r.side1);
    const t2 = teamOf(r.side2);
    const viewLegs: BracketViewLeg[] = legs.map((m) => {
      const s = scores.get(m.matchId);
      const played = b.legs.find((l) => l.matchId === m.matchId)?.gamesPlayed ?? 0;
      return {
        leg: m.leg,
        matchId: m.matchId,
        matchNumber: matchNumbers.get(m.matchId) ?? 0,
        side1Score: s && t1 ? (s.get(t1) ?? null) : null,
        side2Score: s && t2 ? (s.get(t2) ?? null) : null,
        gamesPlayed: played,
      };
    });
    const first = viewLegs[0] ?? null;
    const side = (s: ResolvedSide, score: number | null): BracketViewSide => {
      if (s.kind !== "team") return s;
      return {
        kind: "team",
        teamId: s.teamId,
        seed: seedOf.get(s.teamId) ?? null,
        score,
        won: r.winnerTeamId === s.teamId && r.status === "decided",
        lost: r.loserTeamId === s.teamId && r.status === "decided",
      };
    };
    const feeds: BracketViewPosition["feeds"] = [];
    for (const [slot, src] of [
      [1, p.slot1],
      [2, p.slot2],
    ] as const) {
      if (src.kind === "winner" || src.kind === "loser") {
        feeds.push({ slot, positionId: src.positionId, kind: src.kind });
      }
    }
    return {
      id: p.id,
      code: p.code,
      section: p.section,
      column: p.column,
      row: p.row,
      label: p.label ?? defaultPositionLabel(p, columns.get(p.section)!, doubleElim),
      isReset: p.condition === "reset",
      status: r.status,
      side1: side(r.side1, first?.side1Score ?? null),
      side2: side(r.side2, first?.side2Score ?? null),
      winnerTeamId: r.winnerTeamId,
      drawn: r.drawn,
      matchId: first?.matchId ?? null,
      matchNumber: first?.matchNumber ?? null,
      scheduledAt: first ? (scheduled.get(first.matchId) ?? null) : null,
      legs: viewLegs,
      decidedByAdmin: r.decidedByAdmin,
      decidedReason: p.decidedReason,
      feeds,
    };
  });

  const usedTeams = new Set<string>();
  for (const p of positions) {
    for (const s of [p.side1, p.side2]) if (s.kind === "team") usedTeams.add(s.teamId);
  }
  for (const t of b.seedTeams) if (t) usedTeams.add(t);

  return {
    id: b.bracket.id,
    name: b.bracket.name,
    published: b.bracket.published,
    gameType: b.gameType,
    positions,
    teams: Object.fromEntries(
      [...usedTeams].filter((id) => teams[id]).map((id) => [id, teams[id]!]),
    ),
    championTeamId: b.resolved.championTeamId,
    placements: b.resolved.placements,
    complete: isBracketComplete(
      b.resolved.championTeamId,
      positions.map((p) => p.status),
    ),
    finalOrder: rankPlacements(b.resolved.placements, (t) => seedOf.get(t) ?? null),
    conflictCount: positions.filter((p) => p.status === "conflict").length,
  };
}

/**
 * A bracket that hasn't been created yet, drawn from a template and seeds, for the new-bracket
 * wizard's preview.
 */
export async function previewBracketView(input: {
  competitionId: string;
  name: string;
  positions: BracketPosition[];
  seedTeamIds: (string | null)[];
}): Promise<BracketView> {
  const [comp] = await db
    .select({ gameType: competition.gameType })
    .from(competition)
    .where(eq(competition.id, input.competitionId));
  const resolved = resolveBracket({
    positions: input.positions,
    seedTeams: input.seedTeamIds,
    legs: [],
  });
  return toBracketView(
    {
      bracket: { id: "preview", name: input.name, published: false },
      gameType: comp?.gameType ?? "sm5",
      positions: input.positions,
      seedTeams: input.seedTeamIds,
      matches: [],
      legs: [],
      resolved,
    },
    {
      teams: await competitionTeams(input.competitionId),
      scores: new Map(),
      scheduled: new Map(),
      matchNumbers: new Map(),
    },
  );
}

// ---------------------------------------------------------------------------
// Public API shape (GET /api/competitions/[slug]/brackets, docs/API.md)
// ---------------------------------------------------------------------------

export type ApiBracketSide =
  | { kind: "team"; team: string; seed: number | null; score: number | null }
  | { kind: "bye" }
  | { kind: "pending"; description: string };

export interface ApiBracket {
  name: string;
  gameType: "sm5" | "lb";
  /** Team slug. */
  champion: string | null;
  placements: { team: string; placement: number }[];
  teams: Record<string, { name: string; shortName: string | null; logoUrl: string | null }>;
  positions: {
    code: string;
    section: BracketSection;
    column: number;
    row: number;
    label: string;
    status: PositionStatus;
    side1: ApiBracketSide;
    side2: ApiBracketSide;
    winner: string | null;
    drawn: boolean;
    matchNumber: number | null;
    scheduledAt: Date | null;
    legs: {
      leg: number;
      matchNumber: number;
      side1Score: number | null;
      side2Score: number | null;
      gamesPlayed: number;
    }[];
    decidedByAdmin: boolean;
    decidedReason: string | null;
    feeds: { slot: 1 | 2; from: string; kind: "winner" | "loser" }[];
  }[];
}

/**
 * A competition's published brackets for the public API: teams by slug and positions by code,
 * so no internal ids leak out.
 */
export async function getCompetitionBracketsApi(competitionId: string): Promise<ApiBracket[]> {
  const views = await getCompetitionBracketViews(competitionId);
  return views.map((v) => {
    const slugOf = (id: string | null) => (id ? (v.teams[id]?.slug ?? null) : null);
    const codeOf = new Map(v.positions.map((p) => [p.id, p.code]));
    const side = (s: BracketViewSide): ApiBracketSide =>
      s.kind === "team"
        ? { kind: "team", team: slugOf(s.teamId) ?? "", seed: s.seed, score: s.score }
        : s;
    return {
      name: v.name,
      gameType: v.gameType,
      champion: slugOf(v.championTeamId),
      // One team per place: shared placements split by bracket seed, as the Finals tab shows.
      placements: v.finalOrder.map((p) => ({
        team: slugOf(p.teamId) ?? "",
        placement: p.rank,
      })),
      teams: Object.fromEntries(
        Object.values(v.teams).map((t) => [
          t.slug,
          {
            name: t.name,
            shortName: t.shortName,
            logoUrl: t.hasLogo ? getTeamLogoUrl(t.id, t.logoVersion) : null,
          },
        ]),
      ),
      positions: v.positions.map((p) => ({
        code: p.code,
        section: p.section,
        column: p.column,
        row: p.row,
        label: p.label,
        status: p.status,
        side1: side(p.side1),
        side2: side(p.side2),
        winner: slugOf(p.winnerTeamId),
        drawn: p.drawn,
        matchNumber: p.matchNumber,
        scheduledAt: p.scheduledAt,
        legs: p.legs.map(({ matchId: _matchId, ...leg }) => leg),
        decidedByAdmin: p.decidedByAdmin,
        decidedReason: p.decidedReason,
        feeds: p.feeds.map((f) => ({
          slot: f.slot,
          from: codeOf.get(f.positionId) ?? "",
          kind: f.kind,
        })),
      })),
    };
  });
}
