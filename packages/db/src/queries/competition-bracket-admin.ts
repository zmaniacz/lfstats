// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { and, asc, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { db } from "../client";
import {
  competition,
  competitionBracket,
  competitionBracketPosition,
  competitionBracketSeed,
  competitionMatch,
  competitionPool,
  competitionRound,
  competitionTeam,
} from "../schema";
import { compareStandings } from "../lib/match-points";
import { isPlayIn } from "../lib/bracket";
import {
  findPlayInClash,
  loadBracket,
  playInLinkedBrackets,
  syncBracket,
} from "./competition-bracket";
import { getCompetitionStandings } from "./competition-tournament";
import { getLbCompetitionStandings } from "./competition-laserball";

/**
 * Admin reads and writes for native brackets (docs/Brackets_Spec.md, "Admin UI"). Every write
 * returns `{ ok, error }` rather than throwing, so the server actions can show the message.
 */

export type BracketAdminResult = { ok: true } | { ok: false; error: string };

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

export type BracketStatus = "draft" | "seeds_locked" | "in_progress" | "complete";

export interface BracketListItem {
  id: string;
  name: string;
  roundId: string;
  roundName: string;
  format: string;
  /** Only play-in positions: its winners seed another bracket. */
  isPlayIn: boolean;
  /** The team in each seed, seed 1 first; null while empty or waiting on a play-in. */
  seedTeamIds: (string | null)[];
  size: number;
  published: boolean;
  status: BracketStatus;
  championTeamName: string | null;
}

export async function listCompetitionBrackets(competitionId: string): Promise<BracketListItem[]> {
  const rows = await db
    .select({ id: competitionBracket.id, roundName: competitionRound.name })
    .from(competitionBracket)
    .innerJoin(competitionRound, eq(competitionRound.id, competitionBracket.roundId))
    .where(eq(competitionBracket.competitionId, competitionId))
    .orderBy(asc(competitionBracket.sortOrder), asc(competitionBracket.name));
  const teams = await teamNames(competitionId);
  const out: BracketListItem[] = [];
  for (const r of rows) {
    const b = await loadBracket(r.id);
    if (!b) continue;
    const played = b.legs.some((l) => l.gamesPlayed > 0);
    out.push({
      id: b.bracket.id,
      name: b.bracket.name,
      roundId: b.bracket.roundId,
      roundName: r.roundName,
      format: b.bracket.format,
      isPlayIn: isPlayIn(b.positions),
      seedTeamIds: b.seedTeams,
      size: b.bracket.size,
      published: b.bracket.published,
      status: b.resolved.championTeamId
        ? "complete"
        : played
          ? "in_progress"
          : b.bracket.seedsLockedAt
            ? "seeds_locked"
            : "draft",
      championTeamName: b.resolved.championTeamId
        ? (teams.get(b.resolved.championTeamId) ?? null)
        : null,
    });
  }
  return out;
}

async function teamNames(competitionId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: competitionTeam.id, name: competitionTeam.name })
    .from(competitionTeam)
    .where(eq(competitionTeam.competitionId, competitionId));
  return new Map(rows.map((t) => [t.id, t.name]));
}

/** Finals and wildcard rounds, which brackets can live in. */
export async function getBracketRounds(
  competitionId: string,
): Promise<{ id: string; name: string; type: string }[]> {
  return db
    .select({ id: competitionRound.id, name: competitionRound.name, type: competitionRound.type })
    .from(competitionRound)
    .where(
      and(
        eq(competitionRound.competitionId, competitionId),
        inArray(competitionRound.type, ["finals", "wildcard"]),
      ),
    )
    .orderBy(asc(competitionRound.roundNumber));
}

/** Rounds whose standings can seed a bracket, and whether each has pools. */
export async function getSeedingRounds(
  competitionId: string,
): Promise<{ id: string; name: string; hasPools: boolean }[]> {
  const rounds = await db
    .select({ id: competitionRound.id, name: competitionRound.name })
    .from(competitionRound)
    .where(
      and(
        eq(competitionRound.competitionId, competitionId),
        inArray(competitionRound.type, ["pool", "split-pool", "wildcard"]),
      ),
    )
    .orderBy(asc(competitionRound.roundNumber));
  const pools = await db
    .selectDistinct({ roundId: competitionPool.roundId })
    .from(competitionPool)
    .where(
      inArray(
        competitionPool.roundId,
        rounds.map((r) => r.id),
      ),
    );
  const withPools = new Set(pools.map((p) => p.roundId));
  return rounds.map((r) => ({ ...r, hasPools: withPools.has(r.id) }));
}

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

export interface SeedSuggestion {
  teamId: string;
  teamName: string;
  /** Why the team is here: "#3 overall", "Pool B winner". */
  source: string;
}

export type SeedSuggestionResult =
  { ok: true; seeds: SeedSuggestion[]; warnings: string[] } | { ok: false; error: string };

/**
 * Seeds by a seeding rule (Brackets_Spec.md, "Seeding"): every team in order, best first. The
 * caller takes as many as the bracket needs. `manual` gives every team in name order.
 */
export async function suggestBracketSeeds(input: {
  competitionId: string;
  rule: "standings" | "pool_winners_first" | "manual";
  /** The standings to seed from; null for the whole competition. */
  roundId: string | null;
}): Promise<SeedSuggestionResult> {
  const [comp] = await db
    .select({ gameType: competition.gameType })
    .from(competition)
    .where(eq(competition.id, input.competitionId));
  if (!comp) return { ok: false, error: "No such competition." };

  if (input.rule === "manual") {
    const teams = await db
      .select({ id: competitionTeam.id, name: competitionTeam.name })
      .from(competitionTeam)
      .where(eq(competitionTeam.competitionId, input.competitionId))
      .orderBy(asc(competitionTeam.name));
    return {
      ok: true,
      seeds: teams.map((t) => ({ teamId: t.id, teamName: t.name, source: "Picked" })),
      warnings: [],
    };
  }

  // Whole-competition standings: the order every group is sorted by.
  const overall =
    comp.gameType === "lb"
      ? (await getLbCompetitionStandings(input.competitionId)).map((r) => ({
          teamId: r.teamId,
          teamName: r.teamName,
        }))
      : (await getCompetitionStandings(input.competitionId)).map((r) => ({
          teamId: r.teamId,
          teamName: r.teamName,
        }));
  const rank = new Map(overall.map((r, i) => [r.teamId, i + 1]));

  if (input.rule === "standings") {
    const rows = input.roundId
      ? comp.gameType === "lb"
        ? await getLbCompetitionStandings(input.competitionId, input.roundId)
        : await getCompetitionStandings(input.competitionId, input.roundId)
      : null;
    const ordered = rows ? rows.map((r) => ({ teamId: r.teamId, teamName: r.teamName })) : overall;
    return {
      ok: true,
      seeds: ordered.map((r, i) => ({
        teamId: r.teamId,
        teamName: r.teamName,
        source: `#${i + 1} ${input.roundId ? "in round" : "overall"}`,
      })),
      warnings: [],
    };
  }

  // Pool winners first.
  if (!input.roundId) return { ok: false, error: "Pool winners first needs a round with pools." };
  if (comp.gameType === "lb") {
    return { ok: false, error: "Pool winners first is not available for Laserball yet." };
  }
  const pools = await db
    .select({ id: competitionPool.id, name: competitionPool.name })
    .from(competitionPool)
    .where(eq(competitionPool.roundId, input.roundId))
    .orderBy(asc(competitionPool.sortOrder), asc(competitionPool.name));
  if (pools.length === 0) return { ok: false, error: "That round has no pools." };

  const warnings: string[] = [];
  const winners: SeedSuggestion[] = [];
  for (const pool of pools) {
    const rows = (
      await getCompetitionStandings(input.competitionId, input.roundId, pool.id)
    ).filter((r) => r.matchWins + r.matchLosses + r.matchDraws > 0);
    if (rows.length === 0) {
      warnings.push(`${pool.name} has no results yet, so has no winner.`);
      continue;
    }
    if (rows.length > 1 && compareStandings(rows[0]!, rows[1]!) === 0) {
      warnings.push(
        `${pool.name} is tied for first between ${rows[0]!.teamName} and ${rows[1]!.teamName}: ` +
          `${rows[0]!.teamName} is shown as winner. Swap them if the other team won the pool.`,
      );
    }
    winners.push({
      teamId: rows[0]!.teamId,
      teamName: rows[0]!.teamName,
      source: `${pool.name} winner`,
    });
  }
  const byOverall = (a: { teamId: string }, b: { teamId: string }) =>
    (rank.get(a.teamId) ?? 1e9) - (rank.get(b.teamId) ?? 1e9);
  winners.sort(byOverall);
  const winnerIds = new Set(winners.map((w) => w.teamId));
  const rest = overall
    .filter((r) => !winnerIds.has(r.teamId))
    .map((r) => ({
      teamId: r.teamId,
      teamName: r.teamName,
      source: `#${rank.get(r.teamId)} overall`,
    }));
  return { ok: true, seeds: [...winners, ...rest], warnings };
}

async function bracketHasGames(bracketId: string): Promise<boolean> {
  const [row] = await db.execute<{ played: boolean }>(sql`
    select exists (
      select 1 from competition_match m
      join competition_bracket_position p on p.id = m.bracket_position_id
      where p.bracket_id = ${bracketId}
        and (exists (select 1 from competition_match_game g where g.match_id = m.id)
          or exists (select 1 from lb_match l where l.competition_match_id = m.id))
    ) as played`);
  return Boolean(row?.played);
}

/**
 * Replaces the seeds, in order (seed 1 first; null leaves a seed empty), then syncs so the
 * first matches pick up the new teams. Refused once the seeds are locked.
 */
export async function setBracketSeeds(
  bracketId: string,
  teamIds: (string | null)[],
): Promise<BracketAdminResult> {
  const [bracket] = await db
    .select({ size: competitionBracket.size, lockedAt: competitionBracket.seedsLockedAt })
    .from(competitionBracket)
    .where(eq(competitionBracket.id, bracketId));
  if (!bracket) return { ok: false, error: "No such bracket." };
  if (bracket.lockedAt) return { ok: false, error: "The seeds are locked." };
  if (teamIds.length !== bracket.size) {
    return { ok: false, error: `The bracket has ${bracket.size} seeds, not ${teamIds.length}.` };
  }
  const chosen = teamIds.filter((t): t is string => t !== null);
  if (new Set(chosen).size !== chosen.length)
    return { ok: false, error: "A team is seeded twice." };
  if (await bracketHasGames(bracketId)) {
    return { ok: false, error: "Games have been played, so the seeds can't change." };
  }
  // A decision names a team in its match; reseeding could leave it naming one that isn't.
  const [decided] = await db
    .select({ code: competitionBracketPosition.code })
    .from(competitionBracketPosition)
    .where(
      and(
        eq(competitionBracketPosition.bracketId, bracketId),
        isNotNull(competitionBracketPosition.decidedTeamId),
      ),
    )
    .limit(1);
  if (decided) {
    return {
      ok: false,
      error: `${decided.code} has been decided by hand. Clear the decision to change the seeds.`,
    };
  }

  // Seeds filled by a play-in stay as they are; only team seeds are replaced.
  const fromPlayIn = new Set(
    (await getBracketSeedRows(bracketId)).filter((r) => r.fromBracket).map((r) => r.seed),
  );
  const clash = teamIds.findIndex((t, i) => t !== null && fromPlayIn.has(i + 1));
  if (clash !== -1) return { ok: false, error: `Seed ${clash + 1} comes from a play-in.` };
  const linked = await findPlayInClash(await playInLinkedBrackets(bracketId), chosen);
  if (linked) return { ok: false, error: linked };

  await db.transaction(async (tx) => {
    await tx
      .delete(competitionBracketSeed)
      .where(
        and(
          eq(competitionBracketSeed.bracketId, bracketId),
          notInArray(competitionBracketSeed.source, ["bracket_winner", "bracket_loser"]),
        ),
      );
    const rows = teamIds
      .map((teamId, i) => ({ bracketId, seed: i + 1, source: "team" as const, teamId }))
      .filter((r) => !fromPlayIn.has(r.seed));
    if (rows.length > 0) await tx.insert(competitionBracketSeed).values(rows);
  });
  await syncBracket(bracketId);
  return { ok: true };
}

export interface BracketSeedRow {
  seed: number;
  /** Filled by another bracket's result (a play-in), not picked. */
  fromBracket: boolean;
  /** For a play-in seed: "Winner of Play-in P1-1". */
  label: string | null;
}

/** The bracket's seeds and where each comes from, seed 1 first. */
export async function getBracketSeedRows(bracketId: string): Promise<BracketSeedRow[]> {
  const rows = await db
    .select({
      seed: competitionBracketSeed.seed,
      source: competitionBracketSeed.source,
      code: competitionBracketPosition.code,
      sourceBracketName: competitionBracket.name,
    })
    .from(competitionBracketSeed)
    .leftJoin(
      competitionBracketPosition,
      eq(competitionBracketPosition.id, competitionBracketSeed.sourcePositionId),
    )
    .leftJoin(competitionBracket, eq(competitionBracket.id, competitionBracketPosition.bracketId))
    .where(eq(competitionBracketSeed.bracketId, bracketId))
    .orderBy(asc(competitionBracketSeed.seed));
  return rows.map((r) => {
    const fromBracket = r.source === "bracket_winner" || r.source === "bracket_loser";
    return {
      seed: r.seed,
      fromBracket,
      label: fromBracket
        ? `${r.source === "bracket_winner" ? "Winner" : "Loser"} of ${r.sourceBracketName} ${r.code}`
        : null,
    };
  });
}

export async function lockBracketSeeds(bracketId: string): Promise<BracketAdminResult> {
  const b = await loadBracket(bracketId);
  if (!b) return { ok: false, error: "No such bracket." };
  // A play-in seed has no team until the play-in is played, and needs none to lock.
  const fromPlayIn = new Set(
    (await getBracketSeedRows(bracketId)).filter((r) => r.fromBracket).map((r) => r.seed),
  );
  if (b.seedTeams.some((t, i) => t === null && !fromPlayIn.has(i + 1))) {
    return { ok: false, error: "Every seed needs a team before the seeds can be locked." };
  }
  await db
    .update(competitionBracket)
    .set({ seedsLockedAt: sql`now()` })
    .where(eq(competitionBracket.id, bracketId));
  return { ok: true };
}

/** Unlocks the seeds again, as long as no games have been played. */
export async function unlockBracketSeeds(bracketId: string): Promise<BracketAdminResult> {
  if (await bracketHasGames(bracketId)) {
    return { ok: false, error: "Games have been played, so the seeds stay locked." };
  }
  await db
    .update(competitionBracket)
    .set({ seedsLockedAt: null })
    .where(eq(competitionBracket.id, bracketId));
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Publishing, renaming, deleting
// ---------------------------------------------------------------------------

export async function setBracketPublished(
  bracketId: string,
  published: boolean,
): Promise<BracketAdminResult> {
  await db
    .update(competitionBracket)
    .set({ published })
    .where(eq(competitionBracket.id, bracketId));
  return { ok: true };
}

/**
 * Deletes a bracket and its matches. Refused while any of its matches has games, or while
 * another bracket is seeded from it.
 */
export async function deleteBracket(bracketId: string): Promise<BracketAdminResult> {
  if (await bracketHasGames(bracketId)) {
    return {
      ok: false,
      error: "Games are assigned to this bracket's matches. Remove them first.",
    };
  }
  const positionIds = db
    .select({ id: competitionBracketPosition.id })
    .from(competitionBracketPosition)
    .where(eq(competitionBracketPosition.bracketId, bracketId));
  // A play-in's seeds in the bracket it feeds become empty again, while that bracket can still
  // be reseeded.
  const feeding = await db
    .select({
      seedId: competitionBracketSeed.id,
      bracketId: competitionBracket.id,
      name: competitionBracket.name,
      lockedAt: competitionBracket.seedsLockedAt,
    })
    .from(competitionBracketSeed)
    .innerJoin(competitionBracket, eq(competitionBracket.id, competitionBracketSeed.bracketId))
    .where(inArray(competitionBracketSeed.sourcePositionId, positionIds));
  const fedIds = [...new Set(feeding.map((f) => f.bracketId))];
  for (const f of feeding) {
    if (f.lockedAt) {
      return {
        ok: false,
        error: `${f.name} is seeded from this bracket and its seeds are locked. Unlock them first.`,
      };
    }
  }
  for (const id of fedIds) {
    if (await bracketHasGames(id)) {
      const name = feeding.find((f) => f.bracketId === id)!.name;
      return { ok: false, error: `${name} is seeded from this bracket and has games.` };
    }
  }

  await db.transaction(async (tx) => {
    if (feeding.length > 0) {
      await tx
        .update(competitionBracketSeed)
        .set({ source: "team", teamId: null, sourcePositionId: null })
        .where(
          inArray(
            competitionBracketSeed.id,
            feeding.map((f) => f.seedId),
          ),
        );
    }
    const matches = await tx
      .select({ id: competitionMatch.id, roundId: competitionMatch.roundId })
      .from(competitionMatch)
      .where(inArray(competitionMatch.bracketPositionId, positionIds));
    if (matches.length > 0) {
      await tx.delete(competitionMatch).where(
        inArray(
          competitionMatch.id,
          matches.map((m) => m.id),
        ),
      );
    }
    await tx.delete(competitionBracketSeed).where(eq(competitionBracketSeed.bracketId, bracketId));
    await tx.delete(competitionBracket).where(eq(competitionBracket.id, bracketId));
    const roundIds = [...new Set(matches.map((m) => m.roundId))];
    for (const roundId of roundIds) await renumberRound(tx, roundId);
  });
  for (const id of fedIds) await syncBracket(id);
  return { ok: true };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Closes the gaps a deleted bracket leaves in its round's match numbers. */
async function renumberRound(tx: Tx, roundId: string): Promise<void> {
  const rows = await tx
    .select({ id: competitionMatch.id, n: competitionMatch.matchNumber })
    .from(competitionMatch)
    .where(eq(competitionMatch.roundId, roundId))
    .orderBy(asc(competitionMatch.matchNumber));
  // Two passes, through negative numbers, so the unique (round, number) index never clashes.
  for (const r of rows) {
    await tx
      .update(competitionMatch)
      .set({ matchNumber: -r.n })
      .where(eq(competitionMatch.id, r.id));
  }
  for (const [i, r] of rows.entries()) {
    await tx
      .update(competitionMatch)
      .set({ matchNumber: i + 1 })
      .where(eq(competitionMatch.id, r.id));
  }
}

// ---------------------------------------------------------------------------
// Positions: decisions and tiebreaks
// ---------------------------------------------------------------------------

/**
 * Records an admin's decision on who advances from a position, over its match result. Pass a
 * null team to clear it. A decision needs a reason, shown on the public bracket.
 */
export async function decideBracketPosition(
  positionId: string,
  teamId: string | null,
  reason: string | null,
): Promise<BracketAdminResult> {
  const [p] = await db
    .select({ bracketId: competitionBracketPosition.bracketId })
    .from(competitionBracketPosition)
    .where(eq(competitionBracketPosition.id, positionId));
  if (!p) return { ok: false, error: "No such position." };
  if (teamId) {
    const trimmed = reason?.trim() ?? "";
    if (!trimmed) return { ok: false, error: "A decision needs a reason." };
    const b = await loadBracket(p.bracketId);
    const r = b?.resolved.positions.get(positionId);
    const inMatch = [r?.side1, r?.side2].some((s) => s?.kind === "team" && s.teamId === teamId);
    if (!inMatch) return { ok: false, error: "That team isn't in this match." };
    await db
      .update(competitionBracketPosition)
      .set({ decidedTeamId: teamId, decidedReason: trimmed })
      .where(eq(competitionBracketPosition.id, positionId));
  } else {
    await db
      .update(competitionBracketPosition)
      .set({ decidedTeamId: null, decidedReason: null })
      .where(eq(competitionBracketPosition.id, positionId));
  }
  await syncBracket(p.bracketId);
  return { ok: true };
}

/**
 * Adds a one-game tiebreak match after a position's last leg, in the same round, numbered after
 * the round's other matches. Only for a position whose match ended level.
 */
export async function addBracketTiebreakLeg(positionId: string): Promise<BracketAdminResult> {
  const [p] = await db
    .select({
      bracketId: competitionBracketPosition.bracketId,
      competitionId: competitionBracket.competitionId,
      roundId: competitionBracket.roundId,
    })
    .from(competitionBracketPosition)
    .innerJoin(competitionBracket, eq(competitionBracket.id, competitionBracketPosition.bracketId))
    .where(eq(competitionBracketPosition.id, positionId));
  if (!p) return { ok: false, error: "No such position." };
  const b = await loadBracket(p.bracketId);
  const r = b?.resolved.positions.get(positionId);
  if (!r?.drawn) return { ok: false, error: "A tiebreak is only for a match that ended level." };

  const legs = await db
    .select({ leg: competitionMatch.bracketLeg, roundId: competitionMatch.roundId })
    .from(competitionMatch)
    .where(
      and(
        eq(competitionMatch.bracketPositionId, positionId),
        isNotNull(competitionMatch.bracketLeg),
      ),
    );
  const nextLeg = Math.max(0, ...legs.map((l) => l.leg ?? 0)) + 1;
  const roundId = legs[0]?.roundId ?? p.roundId;
  const [last] = await db
    .select({ n: sql<number>`coalesce(max(${competitionMatch.matchNumber}), 0)` })
    .from(competitionMatch)
    .where(eq(competitionMatch.roundId, roundId));
  await db.insert(competitionMatch).values({
    competitionId: p.competitionId,
    roundId,
    matchNumber: Number(last!.n) + 1,
    bracketPositionId: positionId,
    bracketLeg: nextLeg,
  });
  await syncBracket(p.bracketId);
  return { ok: true };
}

/** The bracket a competition match belongs to, for the match page. */
export async function getMatchBracketInfo(matchId: string): Promise<{
  bracketId: string;
  bracketName: string;
  code: string;
  leg: number;
} | null> {
  const [row] = await db
    .select({
      bracketId: competitionBracket.id,
      bracketName: competitionBracket.name,
      code: competitionBracketPosition.code,
      leg: competitionMatch.bracketLeg,
    })
    .from(competitionMatch)
    .innerJoin(
      competitionBracketPosition,
      eq(competitionBracketPosition.id, competitionMatch.bracketPositionId),
    )
    .innerJoin(competitionBracket, eq(competitionBracket.id, competitionBracketPosition.bracketId))
    .where(eq(competitionMatch.id, matchId));
  return row ? { ...row, leg: row.leg ?? 1 } : null;
}
