// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

/**
 * Finals brackets: the structure types, validation, and the resolver that works out who plays
 * in each position from the seeds and the match results. Pure — no database access. See
 * docs/Brackets_Spec.md.
 *
 * Positions reference each other by `id`. Generated templates (bracket-templates.ts) use the
 * position code as the id; the database layer maps codes to uuids when it inserts them.
 */

export type BracketSection =
  "play_in" | "winners" | "losers" | "grand_final" | "third_place" | "placement";

export type SlotSource =
  | { kind: "seed"; seed: number }
  | { kind: "winner"; positionId: string }
  | { kind: "loser"; positionId: string }
  | { kind: "bye" };

export interface BracketPosition {
  id: string;
  code: string;
  section: BracketSection;
  column: number;
  row: number;
  label: string | null;
  /** Slot 1 is the better seed or the winners-bracket side. */
  slot1: SlotSource;
  slot2: SlotSource;
  condition: "always" | "reset";
  /** `reset`: the grand final this position follows. Played only if that one's slot 2 won. */
  conditionPositionId: string | null;
  /** Final placement of the loser, when the loser is eliminated here. */
  loserPlacement: number | null;
  gamesPerMatch: number | null;
  decidedTeamId: string | null;
  decidedReason: string | null;
}

/** One match played for a position, as the caller scored it. */
export interface BracketLegResult {
  positionId: string;
  leg: number;
  matchId: string;
  team1Id: string | null;
  team2Id: string | null;
  gamesPlayed: number;
  /**
   * The match outcome by the competition's own rules (SM5 match total, Laserball goals), with
   * the position's games-per-match applied. `incomplete` until it is decided.
   */
  outcome: "team1" | "team2" | "draw" | "incomplete";
}

export type ResolvedSide =
  { kind: "team"; teamId: string } | { kind: "bye" } | { kind: "pending"; description: string };

export type PositionStatus =
  /** A team is not known yet. */
  | "waiting"
  /** Both teams known, no games yet. */
  | "ready"
  /** Games played but no winner yet (including a drawn match). */
  | "in_progress"
  | "decided"
  /** One side is a bye: the other advances with no match. */
  | "walkover"
  /** A reset grand final that wasn't needed. */
  | "not_needed"
  /**
   * The match already has games, but its teams disagree with the bracket, or a team it should
   * have is no longer known (an earlier result was undone after it was played).
   */
  | "conflict";

export interface ResolvedPosition {
  id: string;
  code: string;
  status: PositionStatus;
  side1: ResolvedSide;
  side2: ResolvedSide;
  /** Null for a walkover between two byes, and until decided. */
  winnerTeamId: string | null;
  loserTeamId: string | null;
  /** The last leg with games ended level and nothing has decided the position. */
  drawn: boolean;
  /** Decided by an admin rather than by a match. */
  decidedByAdmin: boolean;
  legs: BracketLegResult[];
  /** `conflict`: the leg whose teams disagree. */
  conflictLeg: BracketLegResult | null;
}

export interface ResolvedBracket {
  positions: Map<string, ResolvedPosition>;
  /** Null until the final is decided. */
  championTeamId: string | null;
  /** Every final placement known so far, best first. Ties share a placement. */
  placements: { teamId: string; placement: number }[];
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function slotRefs(p: BracketPosition): { slot: 1 | 2; source: SlotSource }[] {
  return [
    { slot: 1, source: p.slot1 },
    { slot: 2, source: p.slot2 },
  ];
}

/**
 * Structural problems that make a bracket unplayable. Empty when it is valid. A bracket that
 * fails can be kept as a draft but not published.
 */
export function validateBracket(positions: BracketPosition[], seedCount: number): string[] {
  const errors: string[] = [];
  const byId = new Map(positions.map((p) => [p.id, p]));
  const codes = new Set<string>();
  for (const p of positions) {
    if (codes.has(p.code)) errors.push(`Duplicate position code ${p.code}`);
    codes.add(p.code);
  }

  const seedsUsed = new Map<number, string>();
  const outcomesUsed = new Map<string, string>();
  for (const p of positions) {
    for (const { slot, source } of slotRefs(p)) {
      const where = `${p.code} slot ${slot}`;
      if (source.kind === "seed") {
        if (!Number.isInteger(source.seed) || source.seed < 1 || source.seed > seedCount) {
          errors.push(`${where}: seed ${source.seed} is outside 1–${seedCount}`);
        } else if (seedsUsed.has(source.seed)) {
          errors.push(
            `${where}: seed ${source.seed} is already used by ${seedsUsed.get(source.seed)}`,
          );
        } else {
          seedsUsed.set(source.seed, p.code);
        }
      } else if (source.kind === "winner" || source.kind === "loser") {
        const target = byId.get(source.positionId);
        if (!target) {
          errors.push(`${where}: unknown position ${source.positionId}`);
          continue;
        }
        if (target.id === p.id) errors.push(`${where}: refers to itself`);
        const key = `${source.kind}:${target.id}`;
        if (outcomesUsed.has(key)) {
          errors.push(
            `${where}: the ${source.kind} of ${target.code} already goes to ${outcomesUsed.get(key)}`,
          );
        } else {
          outcomesUsed.set(key, p.code);
        }
      }
    }
    if (p.condition === "reset") {
      const target = p.conditionPositionId ? byId.get(p.conditionPositionId) : undefined;
      if (!target) errors.push(`${p.code}: reset condition names no position`);
      else if (target.id === p.id) errors.push(`${p.code}: reset condition refers to itself`);
    } else if (p.conditionPositionId) {
      errors.push(`${p.code}: condition position set without a reset condition`);
    }
    if (p.decidedTeamId && !p.decidedReason) {
      errors.push(`${p.code}: a decision needs a reason`);
    }
  }

  for (let seed = 1; seed <= seedCount; seed++) {
    if (!seedsUsed.has(seed)) errors.push(`Seed ${seed} is not placed in the bracket`);
  }

  if (findCycle(positions, byId)) errors.push("The bracket has a cycle");
  else {
    const finals = finalPositions(positions);
    // A play-in has one final per team it sends on.
    if (finals.length !== 1 && !(finals.length > 1 && isPlayIn(positions))) {
      errors.push(
        finals.length === 0
          ? "The bracket has no final"
          : `The bracket has more than one final (${finals.map((p) => p.code).join(", ")})`,
      );
    }
  }
  return errors;
}

function dependencies(p: BracketPosition): string[] {
  const deps: string[] = [];
  for (const { source } of slotRefs(p)) {
    if (source.kind === "winner" || source.kind === "loser") deps.push(source.positionId);
  }
  if (p.conditionPositionId) deps.push(p.conditionPositionId);
  return deps;
}

function findCycle(positions: BracketPosition[], byId: Map<string, BracketPosition>): boolean {
  const state = new Map<string, 1 | 2>(); // 1 visiting, 2 done
  const visit = (id: string): boolean => {
    const s = state.get(id);
    if (s === 2) return false;
    if (s === 1) return true;
    state.set(id, 1);
    const p = byId.get(id);
    if (p) for (const d of dependencies(p)) if (visit(d)) return true;
    state.set(id, 2);
    return false;
  };
  return positions.some((p) => visit(p.id));
}

/**
 * The positions that decide the champion: their winner goes nowhere, they are not a
 * third-place match, and no reset follows them (the reset is the final instead).
 */
/** A bracket of play-in positions only: its winners seed another bracket. */
export function isPlayIn(positions: BracketPosition[]): boolean {
  return positions.length > 0 && positions.every((p) => p.section === "play_in");
}

function finalPositions(positions: BracketPosition[]): BracketPosition[] {
  const winnerConsumed = new Set<string>();
  const resetTargets = new Set<string>();
  for (const p of positions) {
    for (const { source } of slotRefs(p)) {
      if (source.kind === "winner") winnerConsumed.add(source.positionId);
    }
    if (p.condition === "reset" && p.conditionPositionId) resetTargets.add(p.conditionPositionId);
  }
  return positions.filter(
    (p) => !winnerConsumed.has(p.id) && !resetTargets.has(p.id) && p.section !== "third_place",
  );
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

export function describeSource(source: SlotSource, codeOf: (id: string) => string): string {
  switch (source.kind) {
    case "seed":
      return `Seed ${source.seed}`;
    case "winner":
      return `Winner of ${codeOf(source.positionId)}`;
    case "loser":
      return `Loser of ${codeOf(source.positionId)}`;
    case "bye":
      return "Bye";
  }
}

/**
 * Works out every position's teams, status and result.
 *
 * `seedTeams[i]` is the team in seed i + 1, or null if not known (an unfilled seed, or a
 * play-in winner not decided yet — the caller resolves the play-in bracket first).
 *
 * Throws on a cycle; call validateBracket() before trusting an edited bracket.
 */
export function resolveBracket(input: {
  positions: BracketPosition[];
  seedTeams: (string | null)[];
  legs: BracketLegResult[];
  /** What to call a seed with no team yet, in place of "Seed 5": "Winner of Play-in P2-1". */
  seedDescriptions?: (string | null)[];
}): ResolvedBracket {
  const { positions, seedTeams } = input;
  const byId = new Map(positions.map((p) => [p.id, p]));
  if (findCycle(positions, byId)) throw new Error("Bracket has a cycle");
  const codeOf = (id: string) => byId.get(id)?.code ?? id;

  const legsByPosition = new Map<string, BracketLegResult[]>();
  for (const leg of input.legs) {
    const list = legsByPosition.get(leg.positionId) ?? [];
    list.push(leg);
    legsByPosition.set(leg.positionId, list);
  }
  for (const list of legsByPosition.values()) list.sort((a, b) => a.leg - b.leg);

  const resolved = new Map<string, ResolvedPosition>();

  const sideFor = (source: SlotSource): ResolvedSide => {
    switch (source.kind) {
      case "bye":
        return { kind: "bye" };
      case "seed": {
        const team = seedTeams[source.seed - 1] ?? null;
        return team
          ? { kind: "team", teamId: team }
          : {
              kind: "pending",
              description:
                input.seedDescriptions?.[source.seed - 1] ?? describeSource(source, codeOf),
            };
      }
      case "winner":
      case "loser": {
        const r = resolve(source.positionId);
        if (r.status === "decided" || r.status === "walkover") {
          const team = source.kind === "winner" ? r.winnerTeamId : r.loserTeamId;
          // A walkover has no loser, and a walkover between byes has no winner: a bye passes on.
          return team ? { kind: "team", teamId: team } : { kind: "bye" };
        }
        if (r.status === "not_needed") return { kind: "bye" };
        return { kind: "pending", description: describeSource(source, codeOf) };
      }
    }
  };

  const resolve = (id: string): ResolvedPosition => {
    const done = resolved.get(id);
    if (done) return done;
    const p = byId.get(id);
    if (!p) throw new Error(`Unknown bracket position ${id}`);
    const legs = legsByPosition.get(id) ?? [];
    const base = {
      id: p.id,
      code: p.code,
      winnerTeamId: null,
      loserTeamId: null,
      drawn: false,
      decidedByAdmin: false,
      legs,
      conflictLeg: null,
    };

    let result: ResolvedPosition;
    const gate = p.condition === "reset" ? resetGate(p) : "needed";
    if (gate === "not_needed") {
      result = {
        ...base,
        status: "not_needed",
        side1: { kind: "bye" },
        side2: { kind: "bye" },
      };
    } else if (gate === "unknown") {
      result = {
        ...base,
        status: "waiting",
        side1: { kind: "pending", description: describeSource(p.slot1, codeOf) },
        side2: { kind: "pending", description: describeSource(p.slot2, codeOf) },
      };
    } else {
      result = decide(p, base, sideFor(p.slot1), sideFor(p.slot2), legs);
    }
    resolved.set(id, result);
    return result;
  };

  /** A reset is needed when slot 2 of the grand final it follows won it. */
  const resetGate = (p: BracketPosition): "needed" | "not_needed" | "unknown" => {
    const gf = resolve(p.conditionPositionId!);
    if (gf.status !== "decided") return "unknown";
    if (gf.side2.kind === "team" && gf.winnerTeamId === gf.side2.teamId) return "needed";
    return "not_needed";
  };

  const decide = (
    p: BracketPosition,
    base: Omit<ResolvedPosition, "status" | "side1" | "side2">,
    side1: ResolvedSide,
    side2: ResolvedSide,
    legs: BracketLegResult[],
  ): ResolvedPosition => {
    if (side1.kind === "bye" || side2.kind === "bye") {
      const other = side1.kind === "bye" ? side2 : side1;
      if (other.kind === "pending") return { ...base, status: "waiting", side1, side2 };
      return {
        ...base,
        status: "walkover",
        side1,
        side2,
        winnerTeamId: other.kind === "team" ? other.teamId : null,
      };
    }
    const played = legs.filter((l) => l.gamesPlayed > 0);
    if (side1.kind === "pending" || side2.kind === "pending") {
      // Games played before both teams are known: an earlier result was undone after this
      // match was played.
      if (played.length > 0) {
        return { ...base, status: "conflict", side1, side2, conflictLeg: played[0]! };
      }
      return { ...base, status: "waiting", side1, side2 };
    }

    const teams = new Set([side1.teamId, side2.teamId]);
    const conflictLeg =
      played.find((l) => !(teams.has(l.team1Id ?? "") && teams.has(l.team2Id ?? ""))) ?? null;
    if (conflictLeg) return { ...base, status: "conflict", side1, side2, conflictLeg };

    const loserOf = (winner: string) => (winner === side1.teamId ? side2.teamId : side1.teamId);

    if (p.decidedTeamId && teams.has(p.decidedTeamId)) {
      return {
        ...base,
        status: "decided",
        side1,
        side2,
        winnerTeamId: p.decidedTeamId,
        loserTeamId: loserOf(p.decidedTeamId),
        decidedByAdmin: true,
      };
    }

    // The last leg with a decisive result wins: a tiebreak leg after a drawn match.
    for (let i = played.length - 1; i >= 0; i--) {
      const leg = played[i]!;
      const winner =
        leg.outcome === "team1" ? leg.team1Id : leg.outcome === "team2" ? leg.team2Id : null;
      if (winner) {
        return {
          ...base,
          status: "decided",
          side1,
          side2,
          winnerTeamId: winner,
          loserTeamId: loserOf(winner),
        };
      }
    }

    if (played.length === 0) return { ...base, status: "ready", side1, side2 };
    const last = played[played.length - 1]!;
    return { ...base, status: "in_progress", side1, side2, drawn: last.outcome === "draw" };
  };

  for (const p of positions) resolve(p.id);

  return {
    positions: resolved,
    ...placementsFor(positions, resolved),
  };
}

function placementsFor(
  positions: BracketPosition[],
  resolved: Map<string, ResolvedPosition>,
): Pick<ResolvedBracket, "championTeamId" | "placements"> {
  const placements = new Map<string, number>();

  // The champion and runner-up come from the final, or from the grand final when an unneeded
  // reset follows it.
  let championTeamId: string | null = null;
  // A play-in has no champion: its winners go on to another bracket.
  const finals = isPlayIn(positions) ? [] : finalPositions(positions);
  const final = finals.length === 1 ? finals[0] : undefined;
  if (final) {
    let decider = resolved.get(final.id)!;
    if (decider.status === "not_needed" && final.conditionPositionId) {
      decider = resolved.get(final.conditionPositionId)!;
    }
    if (decider.status === "decided" || decider.status === "walkover") {
      championTeamId = decider.winnerTeamId;
      if (championTeamId) placements.set(championTeamId, 1);
      if (decider.loserTeamId) placements.set(decider.loserTeamId, 2);
    }
  }

  // A loser carries on if a later position takes it, or if a needed reset replays the match.
  const loserTaken = new Set<string>();
  for (const p of positions) {
    for (const s of [p.slot1, p.slot2]) if (s.kind === "loser") loserTaken.add(s.positionId);
    if (p.condition === "reset" && p.conditionPositionId) {
      const reset = resolved.get(p.id)!;
      if (reset.status !== "not_needed") loserTaken.add(p.conditionPositionId);
    }
  }

  for (const p of positions) {
    const r = resolved.get(p.id)!;
    if (r.status !== "decided") continue;
    if (p.loserPlacement !== null && r.loserTeamId && !loserTaken.has(p.id)) {
      if (!placements.has(r.loserTeamId)) placements.set(r.loserTeamId, p.loserPlacement);
    }
    // A third-place match's winner finishes one place above its loser.
    if (p.section === "third_place" && p.loserPlacement !== null && r.winnerTeamId) {
      placements.set(r.winnerTeamId, p.loserPlacement - 1);
    }
  }

  return {
    championTeamId,
    placements: [...placements.entries()]
      .map(([teamId, placement]) => ({ teamId, placement }))
      .sort((a, b) => a.placement - b.placement),
  };
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/**
 * The label shown for a position with no label of its own. `columnsInSection` is the number of
 * columns its section has; `doubleElim` says whether the bracket has a losers bracket.
 */
export function defaultPositionLabel(
  p: Pick<BracketPosition, "section" | "column">,
  columnsInSection: number,
  doubleElim: boolean,
): string {
  const fromEnd = columnsInSection - p.column;
  switch (p.section) {
    case "winners":
      if (doubleElim) {
        if (fromEnd === 0) return "Winners Final";
        if (fromEnd === 1) return "Winners Semifinal";
        return `Winners Round ${p.column}`;
      }
      if (fromEnd === 0) return "Final";
      if (fromEnd === 1) return "Semifinal";
      if (fromEnd === 2) return "Quarterfinal";
      return `Round ${p.column}`;
    case "losers":
      if (fromEnd === 0) return "Losers Final";
      return `Losers Round ${p.column}`;
    case "grand_final":
      return p.column === 1 ? "Grand Final" : "Grand Final Reset";
    case "third_place":
      return "Third Place";
    case "play_in":
      return columnsInSection === 1 ? "Play-in" : `Play-in Round ${p.column}`;
    case "placement":
      return "Placement";
  }
}

/**
 * Whether every match the bracket needs has been decided: it has a champion, and no position
 * is still waiting, ready, in progress or in conflict.
 */
export function isBracketComplete(
  championTeamId: string | null,
  statuses: Iterable<PositionStatus>,
): boolean {
  if (championTeamId === null) return false;
  for (const s of statuses) {
    if (s !== "decided" && s !== "walkover" && s !== "not_needed") return false;
  }
  return true;
}

/**
 * One rank per team. Teams sharing a placement (two 5th, losing in the same round) are ordered
 * by bracket seed, best seed first, and take consecutive ranks from that placement (5th, 6th);
 * an unseeded team goes after seeded ones. Ranks count from each placement, not from 1, so a
 * bracket still in play, which knows only its knocked-out teams, ranks them correctly too.
 */
export function rankPlacements(
  placements: { teamId: string; placement: number }[],
  seedOf: (teamId: string) => number | null,
): { teamId: string; placement: number; rank: number }[] {
  const seed = (id: string) => seedOf(id) ?? Number.POSITIVE_INFINITY;
  const sorted = [...placements].sort(
    (a, b) => a.placement - b.placement || seed(a.teamId) - seed(b.teamId),
  );
  return sorted.map((p, i) => {
    let before = 0;
    for (let j = i - 1; j >= 0 && sorted[j]!.placement === p.placement; j--) before++;
    return { ...p, rank: p.placement + before };
  });
}
