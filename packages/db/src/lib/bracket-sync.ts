// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

/**
 * The pure half of syncing a bracket to its matches: scoring a bracket match as a leg, and
 * planning what to write. queries/competition-bracket.ts loads the rows and applies the plan.
 * See docs/Brackets_Spec.md, "Syncing to matches".
 */

import type { BracketLegResult, BracketPosition, ResolvedBracket } from "./bracket";
import { lbMatchOutcome } from "./lb-match-points";

/** A match in a bracket, as stored. */
export interface BracketMatchRow {
  matchId: string;
  positionId: string;
  leg: number;
  team1Id: string | null;
  team2Id: string | null;
  /**
   * Anything assigned to the match, excluded games and unscored halves included. A match with
   * anything assigned is never rewritten.
   */
  hasAssignments: boolean;
}

/**
 * An SM5 bracket match's outcome. `games` are its counted (non-excluded) games. With one game
 * per match the game's result decides it; with two, the match total does (score + elimination
 * bonus + penalties, as the match card), a tie being a draw. Fewer games is incomplete.
 */
export function sm5LegOutcome(
  games: { team1Score: number | null; team2Score: number | null; team1Result: string | null }[],
  gamesPerMatch: number,
): BracketLegResult["outcome"] {
  if (games.length < gamesPerMatch) return "incomplete";
  if (gamesPerMatch === 1) {
    const [only] = games;
    return only!.team1Result === "win" ? "team1" : only!.team1Result === "loss" ? "team2" : "draw";
  }
  const t1 = games.reduce((n, g) => n + (g.team1Score ?? 0), 0);
  const t2 = games.reduce((n, g) => n + (g.team2Score ?? 0), 0);
  return t1 > t2 ? "team1" : t2 > t1 ? "team2" : "draw";
}

/**
 * A Laserball bracket match's outcome, by goals over every counted half, overtime included. A
 * tie stays a draw: the teams play overtime halves until it isn't.
 */
export function lbLegOutcome(
  halves: { half: number; team1Goals: number; team2Goals: number }[],
): BracketLegResult["outcome"] {
  const o = lbMatchOutcome(halves);
  if (!o.complete || o.winner === null) return "incomplete";
  return o.winner === 1 ? "team1" : o.winner === 2 ? "team2" : "draw";
}

export type BracketSyncAction =
  | { kind: "set_teams"; matchId: string; team1Id: string | null; team2Id: string | null }
  | {
      kind: "create_match";
      positionId: string;
      leg: number;
      team1Id: string | null;
      team2Id: string | null;
    }
  | { kind: "delete_match"; matchId: string };

export interface BracketSyncConflict {
  positionId: string;
  code: string;
  matchId: string | null;
  message: string;
}

export interface BracketSyncPlan {
  actions: BracketSyncAction[];
  conflicts: BracketSyncConflict[];
}

/**
 * What to write so the matches agree with the resolved bracket:
 *
 * - every leg with nothing assigned gets the position's resolved teams (null where unknown);
 * - a position that will be played and has no match gets one (a needed reset, or a fixed
 *   position whose match was deleted);
 * - an empty match for a position that won't be played (an unneeded reset, a walkover) is
 *   deleted;
 * - a match with anything assigned is never touched; where it disagrees, it is a conflict.
 */
export function planBracketSync(
  positions: BracketPosition[],
  resolved: ResolvedBracket,
  matches: BracketMatchRow[],
): BracketSyncPlan {
  const actions: BracketSyncAction[] = [];
  const conflicts: BracketSyncConflict[] = [];
  const byPosition = new Map<string, BracketMatchRow[]>();
  for (const m of matches) {
    byPosition.set(m.positionId, [...(byPosition.get(m.positionId) ?? []), m]);
  }

  for (const p of positions) {
    const r = resolved.positions.get(p.id);
    if (!r) continue;
    const legs = (byPosition.get(p.id) ?? []).sort((a, b) => a.leg - b.leg);

    // A reset still waiting on its grand final has no match yet (its grand final can be undone
    // after the reset was created, by unassigning a game).
    const resetUndecided = p.condition === "reset" && r.status === "waiting";

    // Unplayed positions: remove empty matches, flag played ones.
    if (r.status === "not_needed" || r.status === "walkover" || resetUndecided) {
      for (const m of legs) {
        if (m.hasAssignments) {
          conflicts.push({
            positionId: p.id,
            code: p.code,
            matchId: m.matchId,
            message:
              r.status === "walkover"
                ? `${p.code} is a walkover, but its match has games`
                : r.status === "not_needed"
                  ? `${p.code} wasn't needed, but its match has games`
                  : `${p.code} has games before its grand final is decided`,
          });
        } else {
          actions.push({ kind: "delete_match", matchId: m.matchId });
        }
      }
      continue;
    }

    const team1Id = r.side1.kind === "team" ? r.side1.teamId : null;
    const team2Id = r.side2.kind === "team" ? r.side2.teamId : null;

    // Every position that will be played has a match.
    if (legs.length === 0) {
      actions.push({ kind: "create_match", positionId: p.id, leg: 1, team1Id, team2Id });
      continue;
    }

    for (const m of legs) {
      if (m.hasAssignments) {
        if (!team1Id || !team2Id) {
          conflicts.push({
            positionId: p.id,
            code: p.code,
            matchId: m.matchId,
            message: `${p.code}${m.leg > 1 ? ` leg ${m.leg}` : ""} has games, but the bracket no longer knows both its teams`,
          });
          continue;
        }
        const expected = new Set<string | null>([team1Id, team2Id]);
        if (!(expected.has(m.team1Id) && expected.has(m.team2Id))) {
          conflicts.push({
            positionId: p.id,
            code: p.code,
            matchId: m.matchId,
            message: `${p.code}${m.leg > 1 ? ` leg ${m.leg}` : ""} has games between other teams than the bracket expects`,
          });
        }
        continue;
      }
      if (m.team1Id !== team1Id || m.team2Id !== team2Id) {
        actions.push({ kind: "set_teams", matchId: m.matchId, team1Id, team2Id });
      }
    }
  }

  return { actions, conflicts };
}
