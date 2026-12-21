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
import { db } from "../client";
import {
  competition,
  competitionBracket,
  competitionBracketPosition,
  competitionBracketSeed,
  competitionMatch,
  competitionMatchGame,
  lbMatch,
  lbMatchGame,
} from "../schema";
import {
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
  const positions = positionRows.map(toBracketPosition);
  const seedTeams = await loadSeedTeams(executor, bracket, depth);
  const { matches, legs } =
    gameType === "lb"
      ? await loadLbLegs(executor, bracketId)
      : await loadSm5Legs(executor, bracket, positions);
  const resolved = resolveBracket({ positions, seedTeams, legs });
  return { bracket, gameType, positions, seedTeams, matches, legs, resolved };
}

/** Each seed's team. A play-in seed is resolved from its own bracket. */
async function loadSeedTeams(
  executor: Executor,
  bracket: BracketRow,
  depth: number,
): Promise<(string | null)[]> {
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
  for (const s of seeds) {
    if (s.seed < 1 || s.seed > bracket.size) continue;
    if (s.source === "bracket_winner" || s.source === "bracket_loser") {
      if (!s.sourceBracketId || !s.sourcePositionId || depth >= MAX_BRACKET_CHAIN) continue;
      const source = await loadBracket(s.sourceBracketId, executor, depth + 1);
      const r = source?.resolved.positions.get(s.sourcePositionId);
      if (r?.status === "decided" || r?.status === "walkover") {
        teams[s.seed - 1] =
          (s.source === "bracket_winner" ? r.winnerTeamId : r.loserTeamId) ?? null;
      }
    } else {
      teams[s.seed - 1] = s.teamId;
    }
  }
  return teams;
}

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
    return bracket!.id;
  });

  await syncBracket(bracketId);
  return { ok: true, bracketId };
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
  const result = await db.transaction(async (tx) => {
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
    for (const action of plan.actions) {
      switch (action.kind) {
        case "set_teams": {
          const updated = await tx
            .update(competitionMatch)
            .set({ team1Id: action.team1Id, team2Id: action.team2Id })
            .where(and(eq(competitionMatch.id, action.matchId), matchIsEmpty(action.matchId)))
            .returning({ id: competitionMatch.id });
          changed += updated.length;
          break;
        }
        case "create_match": {
          const [next] = await tx
            .select({ n: sql<number>`coalesce(max(${competitionMatch.matchNumber}), 0) + 1` })
            .from(competitionMatch)
            .where(eq(competitionMatch.roundId, loaded.bracket.roundId));
          await tx.insert(competitionMatch).values({
            competitionId: loaded.bracket.competitionId,
            roundId: loaded.bracket.roundId,
            matchNumber: Number(next!.n),
            team1Id: action.team1Id,
            team2Id: action.team2Id,
            bracketPositionId: action.positionId,
            bracketLeg: action.leg,
          });
          changed++;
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
    return { bracketId, changed, conflicts: plan.conflicts } satisfies BracketSyncResult;
  });
  if (!result) return [];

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
