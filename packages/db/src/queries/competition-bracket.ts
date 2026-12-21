// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

/**
 * Finals brackets in the database: loading a bracket, scoring its matches, and syncing the
 * resolved teams onto its matches. The bracket logic itself is pure, in lib/bracket.ts and
 * lib/bracket-sync.ts. See docs/Brackets_Spec.md.
 *
 * Every path that can change a bracket match's result calls syncBracketsForMatches() (or the
 * ForGame / ForLbMatch helpers) after its write. A match in no bracket costs one indexed lookup.
 */

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../client";
import {
  competition,
  competitionTeam,
  competitionBracket,
  competitionBracketPosition,
  competitionBracketSeed,
  competitionMatch,
  competitionMatchGame,
  lbMatch,
  lbMatchGame,
  notificationOutbox,
} from "../schema";
import {
  defaultPositionLabel,
  resolveBracket,
  validateBracket,
  type BracketLegResult,
  type BracketPosition,
  type ResolvedBracket,
  type SlotSource,
} from "../lib/bracket";
import {
  lbLegOutcome,
  planBracketSync,
  sm5LegOutcome,
  type BracketMatchRow,
  type BracketSyncConflict,
} from "../lib/bracket-sync";
import type { BracketMatchupInput } from "../lib/notifications";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;

/** How far play-in brackets may chain (a play-in feeding a play-in feeding the main bracket). */
const MAX_BRACKET_CHAIN = 5;

type BracketRow = typeof competitionBracket.$inferSelect;
type PositionRow = typeof competitionBracketPosition.$inferSelect;

function slotSource(
  source: PositionRow["slot1Source"],
  seed: number | null,
  positionId: string | null,
): SlotSource {
  switch (source) {
    case "seed":
      return { kind: "seed", seed: seed! };
    case "winner":
      return { kind: "winner", positionId: positionId! };
    case "loser":
      return { kind: "loser", positionId: positionId! };
    case "bye":
      return { kind: "bye" };
  }
}

export function toBracketPosition(row: PositionRow): BracketPosition {
  return {
    id: row.id,
    code: row.code,
    section: row.section,
    column: row.column,
    row: row.row,
    label: row.label,
    slot1: slotSource(row.slot1Source, row.slot1Seed, row.slot1PositionId),
    slot2: slotSource(row.slot2Source, row.slot2Seed, row.slot2PositionId),
    condition: row.condition,
    conditionPositionId: row.conditionPositionId,
    loserPlacement: row.loserPlacement,
    gamesPerMatch: row.gamesPerMatch,
    decidedTeamId: row.decidedTeamId,
    decidedReason: row.decidedReason,
  };
}

export interface LoadedBracket {
  bracket: BracketRow;
  gameType: "sm5" | "lb";
  positions: BracketPosition[];
  seedTeams: (string | null)[];
  matches: BracketMatchRow[];
  legs: BracketLegResult[];
  resolved: ResolvedBracket;
}

/** Loads a bracket and resolves it. Null if it doesn't exist. */
export async function loadBracket(
  bracketId: string,
  executor: Executor = db,
  depth = 0,
): Promise<LoadedBracket | null> {
  const [row] = await executor
    .select({ bracket: competitionBracket, gameType: competition.gameType })
    .from(competitionBracket)
    .innerJoin(competition, eq(competition.id, competitionBracket.competitionId))
    .where(eq(competitionBracket.id, bracketId));
  if (!row) return null;
  const { bracket, gameType } = row;

  const positionRows = await executor
    .select()
    .from(competitionBracketPosition)
    .where(eq(competitionBracketPosition.bracketId, bracketId));
  // Play order: play-in, winners, losers, then the finals; left to right, top to bottom.
  const positions = positionRows
    .map(toBracketPosition)
    .sort(
      (a, b) =>
        SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section) ||
        a.column - b.column ||
        a.row - b.row,
    );
  const { teams: seedTeams, descriptions: seedDescriptions } = await loadSeedTeams(
    executor,
    bracket,
    depth,
  );
  const { matches, legs } =
    gameType === "lb"
      ? await loadLbLegs(executor, bracketId)
      : await loadSm5Legs(executor, bracket, positions);
  const resolved = resolveBracket({ positions, seedTeams, legs, seedDescriptions });
  return { bracket, gameType, positions, seedTeams, matches, legs, resolved };
}

/** Each seed's team. A play-in seed is resolved from its own bracket. */
async function loadSeedTeams(
  executor: Executor,
  bracket: BracketRow,
  depth: number,
): Promise<{ teams: (string | null)[]; descriptions: (string | null)[] }> {
  const seeds = await executor
    .select({
      seed: competitionBracketSeed.seed,
      source: competitionBracketSeed.source,
      teamId: competitionBracketSeed.teamId,
      sourcePositionId: competitionBracketSeed.sourcePositionId,
      sourceBracketId: competitionBracketPosition.bracketId,
    })
    .from(competitionBracketSeed)
    .leftJoin(
      competitionBracketPosition,
      eq(competitionBracketPosition.id, competitionBracketSeed.sourcePositionId),
    )
    .where(eq(competitionBracketSeed.bracketId, bracket.id));

  const teams: (string | null)[] = Array.from({ length: bracket.size }, () => null);
  const descriptions: (string | null)[] = Array.from({ length: bracket.size }, () => null);
  for (const s of seeds) {
    if (s.seed < 1 || s.seed > bracket.size) continue;
    if (s.source === "bracket_winner" || s.source === "bracket_loser") {
      if (!s.sourceBracketId || !s.sourcePositionId || depth >= MAX_BRACKET_CHAIN) continue;
      const source = await loadBracket(s.sourceBracketId, executor, depth + 1);
      const r = source?.resolved.positions.get(s.sourcePositionId);
      const code = source?.positions.find((p) => p.id === s.sourcePositionId)?.code;
      if (source && code) {
        descriptions[s.seed - 1] =
          `${s.source === "bracket_winner" ? "Winner" : "Loser"} of ${source.bracket.name} ${code}`;
      }
      if (r?.status === "decided" || r?.status === "walkover") {
        teams[s.seed - 1] =
          (s.source === "bracket_winner" ? r.winnerTeamId : r.loserTeamId) ?? null;
      }
    } else {
      teams[s.seed - 1] = s.teamId;
    }
  }
  return { teams, descriptions };
}

const SECTION_ORDER: BracketPosition["section"][] = [
  "play_in",
  "winners",
  "losers",
  "grand_final",
  "third_place",
  "placement",
];

/** Games per match for a leg: a tiebreak leg is one game; otherwise the position's or bracket's. */
function gamesPerMatchFor(
  bracket: BracketRow,
  positions: Map<string, BracketPosition>,
  positionId: string,
  leg: number,
): number {
  if (leg > 1) return 1;
  return positions.get(positionId)?.gamesPerMatch ?? bracket.gamesPerMatch;
}

async function loadBracketMatchRows(executor: Executor, bracketId: string) {
  return executor
    .select({
      matchId: competitionMatch.id,
      positionId: competitionMatch.bracketPositionId,
      leg: competitionMatch.bracketLeg,
      team1Id: competitionMatch.team1Id,
      team2Id: competitionMatch.team2Id,
    })
    .from(competitionMatch)
    .innerJoin(
      competitionBracketPosition,
      eq(competitionBracketPosition.id, competitionMatch.bracketPositionId),
    )
    .where(eq(competitionBracketPosition.bracketId, bracketId));
}

async function loadSm5Legs(
  executor: Executor,
  bracket: BracketRow,
  positions: BracketPosition[],
): Promise<{ matches: BracketMatchRow[]; legs: BracketLegResult[] }> {
  const rows = await loadBracketMatchRows(executor, bracket.id);
  if (rows.length === 0) return { matches: [], legs: [] };

  // Every assigned game, with its scores when it counts (excluded games score as null), the
  // same rule as getCompetitionMatchResults().
  type GameRow = {
    match_id: string;
    excluded: boolean;
    team1_score: number | null;
    team2_score: number | null;
    team1_result: string | null;
  };
  const games = await executor.execute<GameRow>(sql`
    SELECT cmg.match_id,
           g.exclude AS excluded,
           t1.score + t1.elimination_bonus + coalesce(t1.penalty_score, 0) AS team1_score,
           t2.score + t2.elimination_bonus + coalesce(t2.penalty_score, 0) AS team2_score,
           t1.result::text AS team1_result
    FROM competition_match_game cmg
    JOIN game g ON g.id = cmg.game_id
    JOIN competition_game_side t1 ON t1.id = cmg.team1_game_team_id
    JOIN competition_game_side t2 ON t2.id = cmg.team2_game_team_id
    WHERE cmg.match_id IN (${sql.join(
      rows.map((r) => sql`${r.matchId}`),
      sql`, `,
    )})
    ORDER BY cmg.game_number`);

  const byMatch = new Map<string, GameRow[]>();
  for (const g of games) byMatch.set(g.match_id, [...(byMatch.get(g.match_id) ?? []), g]);
  const positionMap = new Map(positions.map((p) => [p.id, p]));

  const matches: BracketMatchRow[] = [];
  const legs: BracketLegResult[] = [];
  for (const r of rows) {
    const all = byMatch.get(r.matchId) ?? [];
    const counted = all
      .filter((g) => !g.excluded)
      .map((g) => ({
        team1Score: g.team1_score === null ? null : Number(g.team1_score),
        team2Score: g.team2_score === null ? null : Number(g.team2_score),
        team1Result: g.team1_result,
      }));
    const leg = r.leg ?? 1;
    matches.push({
      matchId: r.matchId,
      positionId: r.positionId!,
      leg,
      team1Id: r.team1Id,
      team2Id: r.team2Id,
      hasAssignments: all.length > 0,
    });
    legs.push({
      positionId: r.positionId!,
      leg,
      matchId: r.matchId,
      team1Id: r.team1Id,
      team2Id: r.team2Id,
      gamesPlayed: counted.length,
      outcome: sm5LegOutcome(counted, gamesPerMatchFor(bracket, positionMap, r.positionId!, leg)),
    });
  }
  return { matches, legs };
}

async function loadLbLegs(
  executor: Executor,
  bracketId: string,
): Promise<{ matches: BracketMatchRow[]; legs: BracketLegResult[] }> {
  const rows = await loadBracketMatchRows(executor, bracketId);
  if (rows.length === 0) return { matches: [], legs: [] };

  // Side 1 of an lb_match filling a competition match is that match's team 1.
  const halves = await executor.execute<{
    competition_match_id: string;
    half: number | null;
    excluded: boolean | null;
    team1_goals: number | null;
    team2_goals: number | null;
  }>(sql`
    SELECT lm.competition_match_id,
           lmg.half,
           g.exclude AS excluded,
           coalesce(s1.score, 0) AS team1_goals,
           coalesce(s2.score, 0) AS team2_goals
    FROM lb_match lm
    LEFT JOIN lb_match_game lmg ON lmg.match_id = lm.id
    LEFT JOIN game g ON g.id = lmg.game_id
    LEFT JOIN lb_game_team s1 ON s1.id = lmg.side1_game_team_id
    LEFT JOIN lb_game_team s2 ON s2.id = lmg.side2_game_team_id
    WHERE lm.competition_match_id IN (${sql.join(
      rows.map((r) => sql`${r.matchId}`),
      sql`, `,
    )})`);

  const linked = new Set<string>();
  const byMatch = new Map<string, { half: number; team1Goals: number; team2Goals: number }[]>();
  for (const h of halves) {
    linked.add(h.competition_match_id);
    if (h.half === null || h.excluded) continue;
    byMatch.set(h.competition_match_id, [
      ...(byMatch.get(h.competition_match_id) ?? []),
      { half: h.half, team1Goals: Number(h.team1_goals), team2Goals: Number(h.team2_goals) },
    ]);
  }

  const matches: BracketMatchRow[] = [];
  const legs: BracketLegResult[] = [];
  for (const r of rows) {
    const counted = byMatch.get(r.matchId) ?? [];
    const leg = r.leg ?? 1;
    matches.push({
      matchId: r.matchId,
      positionId: r.positionId!,
      leg,
      team1Id: r.team1Id,
      team2Id: r.team2Id,
      hasAssignments: linked.has(r.matchId),
    });
    legs.push({
      positionId: r.positionId!,
      leg,
      matchId: r.matchId,
      team1Id: r.team1Id,
      team2Id: r.team2Id,
      gamesPlayed: counted.length,
      outcome: lbLegOutcome(counted),
    });
  }
  return { matches, legs };
}

// ---------------------------------------------------------------------------
// Creating
// ---------------------------------------------------------------------------

export interface CreateBracketInput {
  competitionId: string;
  roundId: string;
  name: string;
  format: BracketRow["format"];
  grandFinal?: BracketRow["grandFinal"];
  thirdPlace?: boolean;
  gamesPerMatch?: number;
  seedingRule?: BracketRow["seedingRule"];
  seedingRoundId?: string | null;
  /** From a generator (bracket-templates.ts), ids being codes. */
  positions: BracketPosition[];
  /** Seed 1 first. Null leaves a seed to fill in later. */
  seedTeamIds: (string | null)[];
  /**
   * A play-in: the seeds of another bracket its winners fill, one per final position in row
   * order. Those seeds stop being teams and become "winner of" this bracket's positions.
   */
  feeds?: { bracketId: string; seeds: number[] };
}

export type CreateBracketResult = { ok: true; bracketId: string } | { ok: false; error: string };

/**
 * Writes a generated bracket: the bracket, its seeds, its positions, and one empty match per
 * fixed position (a reset gets its match only when needed), numbered after the round's existing
 * matches in column order. Then syncs it, which puts the seeded teams into their first matches.
 * Unpublished until an admin publishes it.
 */
export async function createBracket(input: CreateBracketInput): Promise<CreateBracketResult> {
  const size = input.seedTeamIds.length;
  const errors = validateBracket(input.positions, size);
  if (errors.length > 0) return { ok: false, error: errors.join("; ") };
  const seeded = input.seedTeamIds.filter((t): t is string => t !== null);
  if (new Set(seeded).size !== seeded.length) {
    return { ok: false, error: "A team is seeded twice." };
  }
  const outputs = input.feeds ? playInOutputs(input.positions) : [];
  if (input.feeds) {
    const problem =
      (await checkFeedTarget(input.competitionId, input.feeds, outputs.length)) ??
      (await findPlayInClash([input.feeds.bracketId], seeded, input.feeds.seeds));
    if (problem) return { ok: false, error: problem };
  }
  // A play-in is shown before the bracket it feeds.
  const [fed] = input.feeds
    ? await db
        .select({ sortOrder: competitionBracket.sortOrder })
        .from(competitionBracket)
        .where(eq(competitionBracket.id, input.feeds.bracketId))
    : [];

  const bracketId = await db.transaction(async (tx) => {
    const [bracket] = await tx
      .insert(competitionBracket)
      .values({
        competitionId: input.competitionId,
        roundId: input.roundId,
        name: input.name,
        format: input.format,
        size,
        grandFinal: input.grandFinal ?? "none",
        thirdPlace: input.thirdPlace ?? false,
        gamesPerMatch: input.gamesPerMatch ?? 2,
        seedingRule: input.seedingRule ?? "standings",
        seedingRoundId: input.seedingRoundId ?? null,
        ...(fed && { sortOrder: fed.sortOrder - 1 }),
      })
      .returning({ id: competitionBracket.id });

    await tx.insert(competitionBracketSeed).values(
      input.seedTeamIds.map((teamId, i) => ({
        bracketId: bracket!.id,
        seed: i + 1,
        source: "team" as const,
        teamId,
      })),
    );

    // Positions reference each other, so give them ids first and insert each after the ones it
    // refers to (the self-FKs are checked per statement).
    const ids = new Map(input.positions.map((p) => [p.id, randomUUID()]));
    const ref = (s: SlotSource) => ({
      source: s.kind,
      seed: s.kind === "seed" ? s.seed : null,
      positionId: s.kind === "winner" || s.kind === "loser" ? ids.get(s.positionId)! : null,
    });
    const inserted = new Set<string>();
    const pending = [...input.positions];
    while (pending.length > 0) {
      const i = pending.findIndex((p) =>
        [p.slot1, p.slot2]
          .flatMap((s) => (s.kind === "winner" || s.kind === "loser" ? [s.positionId] : []))
          .concat(p.conditionPositionId ? [p.conditionPositionId] : [])
          .every((dep) => inserted.has(dep)),
      );
      // validateBracket() has ruled out cycles, so something is always ready.
      const [p] = pending.splice(i, 1);
      const s1 = ref(p!.slot1);
      const s2 = ref(p!.slot2);
      await tx.insert(competitionBracketPosition).values({
        id: ids.get(p!.id)!,
        bracketId: bracket!.id,
        code: p!.code,
        section: p!.section,
        column: p!.column,
        row: p!.row,
        label: p!.label,
        slot1Source: s1.source,
        slot1Seed: s1.seed,
        slot1PositionId: s1.positionId,
        slot2Source: s2.source,
        slot2Seed: s2.seed,
        slot2PositionId: s2.positionId,
        condition: p!.condition,
        conditionPositionId: p!.conditionPositionId ? ids.get(p!.conditionPositionId)! : null,
        loserPlacement: p!.loserPlacement,
        gamesPerMatch: p!.gamesPerMatch,
      });
      inserted.add(p!.id);
    }

    const [last] = await tx
      .select({ n: sql<number>`coalesce(max(${competitionMatch.matchNumber}), 0)` })
      .from(competitionMatch)
      .where(eq(competitionMatch.roundId, input.roundId));
    let matchNumber = Number(last!.n);
    // Play order: a match comes after every match it waits on, then winners before losers.
    // Admins can still drag matches into the order they will really be played.
    const depth = playDepths(input.positions);
    const fixed = input.positions
      .filter((p) => p.condition === "always")
      .sort(
        (a, b) =>
          depth.get(a.id)! - depth.get(b.id)! ||
          sectionRank(a) - sectionRank(b) ||
          a.column - b.column ||
          a.row - b.row,
      );
    for (const p of fixed) {
      await tx.insert(competitionMatch).values({
        competitionId: input.competitionId,
        roundId: input.roundId,
        matchNumber: ++matchNumber,
        bracketPositionId: ids.get(p.id)!,
        bracketLeg: 1,
      });
    }
    if (input.feeds) {
      for (const [i, seed] of input.feeds.seeds.entries()) {
        await tx
          .update(competitionBracketSeed)
          .set({
            source: "bracket_winner",
            teamId: null,
            sourcePositionId: ids.get(outputs[i]!.id)!,
            standingsRank: null,
          })
          .where(
            and(
              eq(competitionBracketSeed.bracketId, input.feeds.bracketId),
              eq(competitionBracketSeed.seed, seed),
            ),
          );
      }
    }
    return bracket!.id;
  });

  // Syncing the play-in also syncs the bracket it feeds, which takes the old teams out of the
  // fed seeds' first matches.
  await syncBracket(bracketId);
  return { ok: true, bracketId };
}

/** A play-in's final positions (the ones nothing takes the winner of), top row first. */
function playInOutputs(positions: BracketPosition[]): BracketPosition[] {
  const taken = new Set(
    positions.flatMap((p) =>
      [p.slot1, p.slot2].flatMap((s) => (s.kind === "winner" ? [s.positionId] : [])),
    ),
  );
  return positions
    .filter((p) => !taken.has(p.id))
    .sort((a, b) => b.column - a.column || a.row - b.row);
}

/** Why a play-in can't feed these seeds, or null if it can. */
async function checkFeedTarget(
  competitionId: string,
  feeds: { bracketId: string; seeds: number[] },
  outputCount: number,
): Promise<string | null> {
  const [target] = await db
    .select({
      competitionId: competitionBracket.competitionId,
      size: competitionBracket.size,
      lockedAt: competitionBracket.seedsLockedAt,
      name: competitionBracket.name,
    })
    .from(competitionBracket)
    .where(eq(competitionBracket.id, feeds.bracketId));
  if (!target || target.competitionId !== competitionId) return "No such bracket to feed.";
  if (target.lockedAt) return `${target.name}'s seeds are locked.`;
  if (feeds.seeds.length !== outputCount) {
    return `The play-in sends on ${outputCount} team${outputCount === 1 ? "" : "s"}, so pick ${outputCount} seed${outputCount === 1 ? "" : "s"} of ${target.name}.`;
  }
  if (new Set(feeds.seeds).size !== feeds.seeds.length) return "A seed is picked twice.";
  if (feeds.seeds.some((n) => !Number.isInteger(n) || n < 1 || n > target.size)) {
    return `${target.name} has seeds 1–${target.size}.`;
  }
  const taken = await db
    .select({ seed: competitionBracketSeed.seed })
    .from(competitionBracketSeed)
    .where(
      and(
        eq(competitionBracketSeed.bracketId, feeds.bracketId),
        inArray(competitionBracketSeed.seed, feeds.seeds),
        inArray(competitionBracketSeed.source, ["bracket_winner", "bracket_loser"]),
      ),
    );
  if (taken.length > 0) {
    return `Seed ${taken.map((t) => t.seed).join(", ")} of ${target.name} already comes from a play-in.`;
  }
  return null;
}

/**
 * The brackets tied to this one by a play-in: those it feeds and those that feed it.
 */
export async function playInLinkedBrackets(bracketId: string): Promise<string[]> {
  const fedBy = alias(competitionBracketPosition, "fed_by_position");
  const [feeds, fedFrom] = await Promise.all([
    db
      .selectDistinct({ id: competitionBracketSeed.bracketId })
      .from(competitionBracketSeed)
      .innerJoin(fedBy, eq(fedBy.id, competitionBracketSeed.sourcePositionId))
      .where(eq(fedBy.bracketId, bracketId)),
    db
      .selectDistinct({ id: fedBy.bracketId })
      .from(competitionBracketSeed)
      .innerJoin(fedBy, eq(fedBy.id, competitionBracketSeed.sourcePositionId))
      .where(eq(competitionBracketSeed.bracketId, bracketId)),
  ]);
  return [...new Set([...feeds, ...fedFrom].map((r) => r.id))];
}

/**
 * A team plays in a play-in or in the bracket it feeds, never both. Returns an error naming the
 * first of `teamIds` already seeded into one of `bracketIds`, or null. `exceptSeeds` are seeds
 * about to be taken over by a play-in, so whoever holds them now doesn't count.
 */
export async function findPlayInClash(
  bracketIds: string[],
  teamIds: string[],
  exceptSeeds: number[] = [],
): Promise<string | null> {
  if (bracketIds.length === 0 || teamIds.length === 0) return null;
  const rows = await db
    .select({
      seed: competitionBracketSeed.seed,
      bracketId: competitionBracketSeed.bracketId,
      team: competitionTeam.name,
      bracket: competitionBracket.name,
    })
    .from(competitionBracketSeed)
    .innerJoin(competitionTeam, eq(competitionTeam.id, competitionBracketSeed.teamId))
    .innerJoin(competitionBracket, eq(competitionBracket.id, competitionBracketSeed.bracketId))
    .where(
      and(
        inArray(competitionBracketSeed.bracketId, bracketIds),
        inArray(competitionBracketSeed.teamId, teamIds),
      ),
    );
  const clash = rows.find((r) => !exceptSeeds.includes(r.seed));
  return clash
    ? `${clash.team} is already in ${clash.bracket}. A team can't be in both a play-in and the bracket it feeds.`
    : null;
}

/** How many matches deep each position is: 0 for one between two seeds. */
function playDepths(positions: BracketPosition[]): Map<string, number> {
  const byId = new Map(positions.map((p) => [p.id, p]));
  const depths = new Map<string, number>();
  const depthOf = (id: string): number => {
    const known = depths.get(id);
    if (known !== undefined) return known;
    const p = byId.get(id)!;
    const deps = [p.slot1, p.slot2]
      .flatMap((s) => (s.kind === "winner" || s.kind === "loser" ? [s.positionId] : []))
      .concat(p.conditionPositionId ? [p.conditionPositionId] : []);
    const d = deps.length === 0 ? 0 : 1 + Math.max(...deps.map(depthOf));
    depths.set(id, d);
    return d;
  };
  for (const p of positions) depthOf(p.id);
  return depths;
}

/** Play-in and winners matches before losers, then the finals. */
function sectionRank(p: BracketPosition): number {
  return ["play_in", "winners", "losers", "grand_final", "third_place", "placement"].indexOf(
    p.section,
  );
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

export interface BracketSyncResult {
  bracketId: string;
  changed: number;
  conflicts: BracketSyncConflict[];
}

/** Guards a write to a match: true only while nothing is assigned to it. */
const matchIsEmpty = (matchId: string) => sql`NOT EXISTS (
    SELECT 1 FROM competition_match_game WHERE match_id = ${matchId}
  ) AND NOT EXISTS (
    SELECT 1 FROM lb_match WHERE competition_match_id = ${matchId}
  )`;

/**
 * Brings one bracket's matches in line with its resolution (see planBracketSync), then syncs
 * any bracket it seeds through a play-in. Runs in its own transaction, serialized per bracket,
 * so two results landing at once can't interleave.
 */
export async function syncBracket(bracketId: string, depth = 0): Promise<BracketSyncResult[]> {
  const outcome = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`bracket:${bracketId}`}))`);
    const loaded = await loadBracket(bracketId, tx);
    if (!loaded) return null;
    // A bracket with games played can't be reseeded, so its seeds lock themselves.
    if (!loaded.bracket.seedsLockedAt && loaded.legs.some((l) => l.gamesPlayed > 0)) {
      await tx
        .update(competitionBracket)
        .set({ seedsLockedAt: sql`now()` })
        .where(eq(competitionBracket.id, bracketId));
    }
    const plan = planBracketSync(loaded.positions, loaded.resolved, loaded.matches);

    let changed = 0;
    // Matches that now know both teams: each may alert the competition's followers.
    const matchups: { matchId: string; team1Id: string; team2Id: string }[] = [];
    for (const action of plan.actions) {
      switch (action.kind) {
        case "set_teams": {
          const updated = await tx
            .update(competitionMatch)
            .set({ team1Id: action.team1Id, team2Id: action.team2Id })
            .where(and(eq(competitionMatch.id, action.matchId), matchIsEmpty(action.matchId)))
            .returning({ id: competitionMatch.id });
          changed += updated.length;
          if (updated.length > 0 && action.team1Id && action.team2Id) {
            matchups.push({
              matchId: action.matchId,
              team1Id: action.team1Id,
              team2Id: action.team2Id,
            });
          }
          break;
        }
        case "create_match": {
          const [next] = await tx
            .select({ n: sql<number>`coalesce(max(${competitionMatch.matchNumber}), 0) + 1` })
            .from(competitionMatch)
            .where(eq(competitionMatch.roundId, loaded.bracket.roundId));
          const [created] = await tx
            .insert(competitionMatch)
            .values({
              competitionId: loaded.bracket.competitionId,
              roundId: loaded.bracket.roundId,
              matchNumber: Number(next!.n),
              team1Id: action.team1Id,
              team2Id: action.team2Id,
              bracketPositionId: action.positionId,
              bracketLeg: action.leg,
            })
            .returning({ id: competitionMatch.id });
          changed++;
          if (action.team1Id && action.team2Id) {
            matchups.push({
              matchId: created!.id,
              team1Id: action.team1Id,
              team2Id: action.team2Id,
            });
          }
          break;
        }
        case "delete_match": {
          const [deleted] = await tx
            .delete(competitionMatch)
            .where(and(eq(competitionMatch.id, action.matchId), matchIsEmpty(action.matchId)))
            .returning({
              roundId: competitionMatch.roundId,
              matchNumber: competitionMatch.matchNumber,
            });
          if (deleted) {
            await closeMatchNumberGap(tx, deleted.roundId, deleted.matchNumber);
            changed++;
          }
          break;
        }
      }
    }
    return {
      sync: { bracketId, changed, conflicts: plan.conflicts } satisfies BracketSyncResult,
      matchups,
    };
  });
  if (!outcome) return [];
  const { sync: result, matchups } = outcome;

  // After the commit; the helper never throws.
  for (const m of matchups) await enqueueBracketMatchup(m.matchId, m.team1Id, m.team2Id);

  // Brackets this one seeds through a play-in.
  const results = [result];
  if (depth < MAX_BRACKET_CHAIN) {
    for (const fed of await bracketsSeededBy(bracketId)) {
      results.push(...(await syncBracket(fed, depth + 1)));
    }
  }
  return results;
}

/**
 * Renumbers a round's later matches down by one after a delete, so the round stays numbered
 * 1-N. Mirrors deleteCompetitionMatch().
 */
async function closeMatchNumberGap(tx: Tx, roundId: string, matchNumber: number): Promise<void> {
  const later = await tx
    .select({ id: competitionMatch.id, matchNumber: competitionMatch.matchNumber })
    .from(competitionMatch)
    .where(
      and(
        eq(competitionMatch.roundId, roundId),
        sql`${competitionMatch.matchNumber} > ${matchNumber}`,
      ),
    )
    .orderBy(asc(competitionMatch.matchNumber));
  // Ascending, one at a time, so (round_id, match_number) stays unique throughout.
  for (const m of later) {
    await tx
      .update(competitionMatch)
      .set({ matchNumber: m.matchNumber - 1 })
      .where(eq(competitionMatch.id, m.id));
  }
}

async function bracketsSeededBy(bracketId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ bracketId: competitionBracketSeed.bracketId })
    .from(competitionBracketSeed)
    .innerJoin(
      competitionBracketPosition,
      eq(competitionBracketPosition.id, competitionBracketSeed.sourcePositionId),
    )
    .where(eq(competitionBracketPosition.bracketId, bracketId));
  return rows.map((r) => r.bracketId).filter((id) => id !== bracketId);
}

/**
 * Syncs every bracket the given matches belong to. Matches in no bracket are skipped.
 *
 * Called after a write that has already happened, so it never throws: a failure is logged and
 * the next sync (any later result in the bracket, or opening its editor) catches up, since a
 * sync always works from scratch.
 */
export async function syncBracketsForMatches(matchIds: string[]): Promise<BracketSyncResult[]> {
  try {
    return await syncBracketsForMatchesUnsafe(matchIds);
  } catch (e) {
    console.error("Bracket sync failed for matches", matchIds, e);
    return [];
  }
}

async function syncBracketsForMatchesUnsafe(matchIds: string[]): Promise<BracketSyncResult[]> {
  const ids = [...new Set(matchIds)];
  if (ids.length === 0) return [];
  const rows = await db
    .selectDistinct({ bracketId: competitionBracketPosition.bracketId })
    .from(competitionMatch)
    .innerJoin(
      competitionBracketPosition,
      eq(competitionBracketPosition.id, competitionMatch.bracketPositionId),
    )
    .where(and(inArray(competitionMatch.id, ids), isNotNull(competitionMatch.bracketPositionId)));
  const results: BracketSyncResult[] = [];
  for (const r of rows) results.push(...(await syncBracket(r.bracketId)));
  return results;
}

/**
 * The competition matches a game counts towards: its SM5 match slot, or the match its
 * Laserball half's lb_match fills. Read this before deleting a game.
 */
export async function competitionMatchIdsForGame(gameId: string): Promise<string[]> {
  const sm5 = await db
    .select({ matchId: competitionMatchGame.matchId })
    .from(competitionMatchGame)
    .where(eq(competitionMatchGame.gameId, gameId));
  const lb = await db
    .select({ matchId: lbMatch.competitionMatchId })
    .from(lbMatchGame)
    .innerJoin(lbMatch, eq(lbMatch.id, lbMatchGame.matchId))
    .where(and(eq(lbMatchGame.gameId, gameId), isNotNull(lbMatch.competitionMatchId)));
  return [...sm5.map((r) => r.matchId), ...lb.map((r) => r.matchId!)];
}

/** After a game's result or exclusion changes. */
export async function syncBracketsForGame(gameId: string): Promise<BracketSyncResult[]> {
  try {
    return await syncBracketsForMatches(await competitionMatchIdsForGame(gameId));
  } catch (e) {
    console.error("Bracket sync failed for game", gameId, e);
    return [];
  }
}

/** The competition match an lb_match fills, if any. Read this before deleting an lb_match. */
export async function competitionMatchIdForLbMatch(lbMatchId: string): Promise<string | null> {
  const [row] = await db
    .select({ matchId: lbMatch.competitionMatchId })
    .from(lbMatch)
    .where(eq(lbMatch.id, lbMatchId));
  return row?.matchId ?? null;
}

/** After a half is added to or removed from an lb_match. */
export async function syncBracketsForLbMatch(lbMatchId: string): Promise<BracketSyncResult[]> {
  try {
    const matchId = await competitionMatchIdForLbMatch(lbMatchId);
    return matchId ? await syncBracketsForMatches([matchId]) : [];
  } catch (e) {
    console.error("Bracket sync failed for lb_match", lbMatchId, e);
    return [];
  }
}

/** The bracket position a match is played for, if any — for refusing hand edits to its teams. */
export async function getMatchBracketPosition(
  matchId: string,
): Promise<{ bracketId: string; code: string } | null> {
  const [row] = await db
    .select({
      bracketId: competitionBracketPosition.bracketId,
      code: competitionBracketPosition.code,
    })
    .from(competitionMatch)
    .innerJoin(
      competitionBracketPosition,
      eq(competitionBracketPosition.id, competitionMatch.bracketPositionId),
    )
    .where(eq(competitionMatch.id, matchId));
  return row ?? null;
}

/**
 * Queues the alert for a bracket match whose two teams just became known (Brackets_Spec.md,
 * "Notifications"). Followers of the competition get it. Only a published bracket in an active
 * competition sends one, and each pairing alerts once. Never throws: called after a sync commits.
 */
export async function enqueueBracketMatchup(
  matchId: string,
  team1Id: string,
  team2Id: string,
): Promise<void> {
  try {
    const [row] = await db
      .select({
        competitionId: competition.id,
        state: competition.state,
        published: competitionBracket.published,
      })
      .from(competitionMatch)
      .innerJoin(competition, eq(competition.id, competitionMatch.competitionId))
      .innerJoin(
        competitionBracketPosition,
        eq(competitionBracketPosition.id, competitionMatch.bracketPositionId),
      )
      .innerJoin(
        competitionBracket,
        eq(competitionBracket.id, competitionBracketPosition.bracketId),
      )
      .where(eq(competitionMatch.id, matchId));
    if (row?.state !== "active" || !row.published) return;

    const pair = [team1Id, team2Id].sort().join(":");
    await db
      .insert(notificationOutbox)
      .values({
        kind: "bracket_matchup",
        competitionId: row.competitionId,
        dedupeKey: `bracket_matchup:${matchId}:${pair}`,
        payload: { matchId },
      })
      .onConflictDoNothing();
  } catch (err) {
    console.warn(`Bracket matchup notification failed for ${matchId}: ${(err as Error).message}`);
  }
}

/**
 * What the bracket_matchup alert says, read at send time. Null when the match no longer has
 * both teams, or its bracket is unpublished.
 */
export async function getBracketMatchupInput(matchId: string): Promise<BracketMatchupInput | null> {
  const team1 = alias(competitionTeam, "team1");
  const team2 = alias(competitionTeam, "team2");
  const [row] = await db
    .select({
      bracketId: competitionBracket.id,
      published: competitionBracket.published,
      bracketName: competitionBracket.name,
      competitionName: competition.name,
      competitionSlug: competition.slug,
      section: competitionBracketPosition.section,
      column: competitionBracketPosition.column,
      label: competitionBracketPosition.label,
      leg: competitionMatch.bracketLeg,
      team1Name: team1.name,
      team2Name: team2.name,
      // Formatted by the database: the stored time is center-local wall clock.
      time: sql<
        string | null
      >`lower(to_char(${competitionMatch.game1ScheduledStartTime}, 'FMHH12:MI AM'))`,
    })
    .from(competitionMatch)
    .innerJoin(
      competitionBracketPosition,
      eq(competitionBracketPosition.id, competitionMatch.bracketPositionId),
    )
    .innerJoin(competitionBracket, eq(competitionBracket.id, competitionBracketPosition.bracketId))
    .innerJoin(competition, eq(competition.id, competitionMatch.competitionId))
    .leftJoin(team1, eq(team1.id, competitionMatch.team1Id))
    .leftJoin(team2, eq(team2.id, competitionMatch.team2Id))
    .where(eq(competitionMatch.id, matchId));
  if (!row || !row.published || !row.team1Name || !row.team2Name) return null;

  let label = row.label;
  if (!label) {
    const sections = await db
      .select({
        section: competitionBracketPosition.section,
        columns: sql<number>`max(${competitionBracketPosition.column})`,
      })
      .from(competitionBracketPosition)
      .where(eq(competitionBracketPosition.bracketId, row.bracketId))
      .groupBy(competitionBracketPosition.section);
    const columns = Number(sections.find((s) => s.section === row.section)?.columns ?? row.column);
    label = defaultPositionLabel(
      row,
      columns,
      sections.some((s) => s.section === "losers"),
    );
  }
  return {
    matchId,
    competitionName: row.competitionName,
    competitionSlug: row.competitionSlug,
    bracketName: row.bracketName,
    label,
    leg: row.leg ?? 1,
    team1Name: row.team1Name,
    team2Name: row.team2Name,
    time: row.time,
  };
}

export type ReplacePositionsResult = { ok: true } | { ok: false; error: string };

/**
 * Custom editing (Brackets_Spec.md, "The bracket editor"): replaces the bracket's positions with
 * `positions`. A position whose id is one of the bracket's keeps that id (so play-in seeds and
 * matches pointing at it stay put); any other id is a new position. Allowed only while no match
 * in the bracket has a game. Matches follow on the sync: new positions get one, removed ones lose
 * theirs.
 */
export async function replaceBracketPositions(
  bracketId: string,
  positions: BracketPosition[],
): Promise<ReplacePositionsResult> {
  const loaded = await loadBracket(bracketId);
  if (!loaded) return { ok: false, error: "No such bracket." };
  if (loaded.legs.some((l) => l.gamesPlayed > 0)) {
    return { ok: false, error: "A match in this bracket has games, so its layout is fixed." };
  }
  const errors = validateBracket(positions, loaded.bracket.size);
  if (errors.length > 0) return { ok: false, error: errors.join("; ") };

  const existing = new Set(loaded.positions.map((p) => p.id));
  const kept = new Set(positions.filter((p) => existing.has(p.id)).map((p) => p.id));
  const removed = [...existing].filter((id) => !kept.has(id));

  if (removed.length > 0) {
    const feeding = await db
      .select({ seed: competitionBracketSeed.seed, name: competitionBracket.name })
      .from(competitionBracketSeed)
      .innerJoin(competitionBracket, eq(competitionBracket.id, competitionBracketSeed.bracketId))
      .where(inArray(competitionBracketSeed.sourcePositionId, removed));
    if (feeding.length > 0) {
      const f = feeding[0]!;
      return {
        ok: false,
        error: `A removed position fills seed ${f.seed} of ${f.name}. Change that seed first.`,
      };
    }
  }

  const ids = new Map(positions.map((p) => [p.id, kept.has(p.id) ? p.id : randomUUID()]));
  const values = (p: BracketPosition) => {
    const slot = (s: SlotSource) => ({
      source: s.kind,
      seed: s.kind === "seed" ? s.seed : null,
      positionId: s.kind === "winner" || s.kind === "loser" ? ids.get(s.positionId)! : null,
    });
    const s1 = slot(p.slot1);
    const s2 = slot(p.slot2);
    return {
      code: p.code,
      section: p.section,
      column: p.column,
      row: p.row,
      label: p.label,
      slot1Source: s1.source,
      slot1Seed: s1.seed,
      slot1PositionId: s1.positionId,
      slot2Source: s2.source,
      slot2Seed: s2.seed,
      slot2PositionId: s2.positionId,
      condition: p.condition,
      conditionPositionId: p.conditionPositionId ? ids.get(p.conditionPositionId)! : null,
      loserPlacement: p.loserPlacement,
      gamesPerMatch: p.gamesPerMatch,
      decidedTeamId: p.decidedTeamId,
      decidedReason: p.decidedTeamId ? p.decidedReason : null,
    };
  };
  // Placeholder while references are rewired: no references, and a code that can't clash.
  const blank = (id: string) => ({
    code: `~${id}`,
    slot1Source: "bye" as const,
    slot1Seed: null,
    slot1PositionId: null,
    slot2Source: "bye" as const,
    slot2Seed: null,
    slot2PositionId: null,
    condition: "always" as const,
    conditionPositionId: null,
  });

  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`bracket:${bracketId}`}))`);
    // 1. Every existing position lets go of the others.
    for (const id of existing) {
      await tx
        .update(competitionBracketPosition)
        .set(blank(id))
        .where(eq(competitionBracketPosition.id, id));
    }
    // 2. Removed positions go, with their (empty) matches.
    if (removed.length > 0) {
      const gone = await tx
        .delete(competitionMatch)
        .where(inArray(competitionMatch.bracketPositionId, removed))
        .returning({
          roundId: competitionMatch.roundId,
          matchNumber: competitionMatch.matchNumber,
        });
      for (const m of gone.sort((a, b) => b.matchNumber - a.matchNumber)) {
        await closeMatchNumberGap(tx, m.roundId, m.matchNumber);
      }
      await tx
        .delete(competitionBracketPosition)
        .where(inArray(competitionBracketPosition.id, removed));
    }
    // 3. New positions arrive as placeholders, so every reference has a row to point at.
    for (const p of positions.filter((p) => !kept.has(p.id))) {
      const id = ids.get(p.id)!;
      await tx.insert(competitionBracketPosition).values({
        ...values(p),
        ...blank(id),
        id,
        bracketId,
      });
    }
    // 4. Then all take their real slots and codes.
    for (const p of positions) {
      await tx
        .update(competitionBracketPosition)
        .set(values(p))
        .where(eq(competitionBracketPosition.id, ids.get(p.id)!));
    }
    await tx
      .update(competitionBracket)
      .set({ format: "custom" })
      .where(eq(competitionBracket.id, bracketId));
  });

  await syncBracket(bracketId);
  return { ok: true };
}
