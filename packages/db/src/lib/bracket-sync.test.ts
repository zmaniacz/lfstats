// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveBracket, type BracketLegResult, type BracketPosition } from "./bracket";
import { doubleElimination, singleElimination } from "./bracket-templates";
import { lbLegOutcome, planBracketSync, sm5LegOutcome, type BracketMatchRow } from "./bracket-sync";

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

test("an SM5 two-game match is decided on the match total, not game wins", () => {
  // HYBRIS v No Lives From Jackal, internationals_2026 match 10: a game each, NLFJ on total.
  const games = [
    { team1Score: 40000, team2Score: 30000, team1Result: "win" },
    { team1Score: 23420, team2Score: 44822, team1Result: "loss" },
  ];
  assert.equal(sm5LegOutcome(games, 2), "team2");
  assert.equal(sm5LegOutcome(games.slice(0, 1), 2), "incomplete");
  assert.equal(
    sm5LegOutcome(
      [
        { team1Score: 50000, team2Score: 40000, team1Result: "win" },
        { team1Score: 40000, team2Score: 50000, team1Result: "loss" },
      ],
      2,
    ),
    "draw",
  );
});

test("an SM5 one-game match is decided by the game's result, which respects eliminations", () => {
  // Team 1 was eliminated but outscored team 2: the result says team 2 won.
  assert.equal(
    sm5LegOutcome([{ team1Score: 60000, team2Score: 30000, team1Result: "loss" }], 1),
    "team2",
  );
  assert.equal(sm5LegOutcome([], 1), "incomplete");
});

test("a Laserball match needs both halves, and a tie stays a draw until overtime", () => {
  assert.equal(lbLegOutcome([{ half: 1, team1Goals: 3, team2Goals: 1 }]), "incomplete");
  const level = [
    { half: 1, team1Goals: 3, team2Goals: 1 },
    { half: 2, team1Goals: 0, team2Goals: 2 },
  ];
  assert.equal(lbLegOutcome(level), "draw");
  assert.equal(lbLegOutcome([...level, { half: 3, team1Goals: 0, team2Goals: 1 }]), "team2");
});

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

/** One empty match per position, as generation creates them (resets excluded). */
function generatedMatches(positions: BracketPosition[]): BracketMatchRow[] {
  return positions
    .filter((p) => p.condition === "always")
    .map((p) => ({
      matchId: `m-${p.id}`,
      positionId: p.id,
      leg: 1,
      team1Id: null,
      team2Id: null,
      hasAssignments: false,
    }));
}

function decidedLeg(positionId: string, t1: string, t2: string, winner: string): BracketLegResult {
  return {
    positionId,
    leg: 1,
    matchId: `m-${positionId}`,
    team1Id: t1,
    team2Id: t2,
    gamesPlayed: 2,
    outcome: winner === t1 ? "team1" : "team2",
  };
}

test("a fresh bracket fills the first-round matches and leaves the rest empty", () => {
  const positions = singleElimination(4);
  const matches = generatedMatches(positions);
  const resolved = resolveBracket({ positions, seedTeams: ["A", "B", "C", "D"], legs: [] });
  const plan = planBracketSync(positions, resolved, matches);
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(plan.actions, [
    { kind: "set_teams", matchId: "m-W1-1", team1Id: "A", team2Id: "D" },
    { kind: "set_teams", matchId: "m-W1-2", team1Id: "B", team2Id: "C" },
  ]);
});

test("a decided match moves its winner into the next match, half-filled", () => {
  const positions = singleElimination(4);
  const matches = generatedMatches(positions).map((m) =>
    m.positionId === "W1-1"
      ? { ...m, team1Id: "A", team2Id: "D", hasAssignments: true }
      : m.positionId === "W1-2"
        ? { ...m, team1Id: "B", team2Id: "C" }
        : m,
  );
  const resolved = resolveBracket({
    positions,
    seedTeams: ["A", "B", "C", "D"],
    legs: [decidedLeg("W1-1", "A", "D", "D")],
  });
  const plan = planBracketSync(positions, resolved, matches);
  assert.deepEqual(plan.actions, [
    { kind: "set_teams", matchId: "m-W2-1", team1Id: "D", team2Id: null },
  ]);
});

test("a needed reset gets a match, and loses it again if the grand final is undone", () => {
  const positions = doubleElimination(2, { grandFinal: "reset" });
  const seeds = ["A", "B"];
  const w1 = decidedLeg("W1-1", "A", "B", "A");
  const base = generatedMatches(positions).map((m) =>
    m.positionId === "W1-1"
      ? { ...m, team1Id: "A", team2Id: "B", hasAssignments: true }
      : { ...m, team1Id: "A", team2Id: "B", hasAssignments: m.positionId === "GF" },
  );

  // B wins the grand final from the losers side: the reset is needed.
  let resolved = resolveBracket({
    positions,
    seedTeams: seeds,
    legs: [w1, decidedLeg("GF", "A", "B", "B")],
  });
  let plan = planBracketSync(positions, resolved, base);
  assert.deepEqual(plan.actions, [
    { kind: "create_match", positionId: "GF2", leg: 1, team1Id: "A", team2Id: "B" },
  ]);

  // The grand final's game is unassigned: the empty reset match goes.
  const withReset: BracketMatchRow[] = [
    ...base.map((m) => (m.positionId === "GF" ? { ...m, hasAssignments: false } : m)),
    {
      matchId: "m-GF2",
      positionId: "GF2",
      leg: 1,
      team1Id: "A",
      team2Id: "B",
      hasAssignments: false,
    },
  ];
  resolved = resolveBracket({ positions, seedTeams: seeds, legs: [w1] });
  plan = planBracketSync(positions, resolved, withReset);
  assert.deepEqual(plan.actions, [{ kind: "delete_match", matchId: "m-GF2" }]);
});

test("an unneeded reset never gets a match", () => {
  const positions = doubleElimination(2, { grandFinal: "reset" });
  const matches = generatedMatches(positions).map((m) => ({
    ...m,
    team1Id: "A",
    team2Id: "B",
    hasAssignments: true,
  }));
  const resolved = resolveBracket({
    positions,
    seedTeams: ["A", "B"],
    legs: [decidedLeg("W1-1", "A", "B", "A"), decidedLeg("GF", "A", "B", "A")],
  });
  assert.deepEqual(planBracketSync(positions, resolved, matches), { actions: [], conflicts: [] });
});

test("a played match is never rewritten; a disagreement is a conflict", () => {
  const positions = singleElimination(4);
  // W1-1's result changed after W2-1 was played with the old winner, A.
  const matches = generatedMatches(positions).map((m) =>
    m.positionId === "W1-1"
      ? { ...m, team1Id: "A", team2Id: "D", hasAssignments: true }
      : m.positionId === "W1-2"
        ? { ...m, team1Id: "B", team2Id: "C", hasAssignments: true }
        : { ...m, team1Id: "A", team2Id: "B", hasAssignments: true },
  );
  const resolved = resolveBracket({
    positions,
    seedTeams: ["A", "B", "C", "D"],
    legs: [decidedLeg("W1-1", "A", "D", "D"), decidedLeg("W1-2", "B", "C", "B")],
  });
  const plan = planBracketSync(positions, resolved, matches);
  assert.deepEqual(plan.actions, []);
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0]!.code, "W2-1");
});

test("a team that is no longer known is cleared from an empty match", () => {
  const positions = singleElimination(4);
  const matches = generatedMatches(positions).map((m) =>
    m.positionId === "W2-1" ? { ...m, team1Id: "D", team2Id: null } : m,
  );
  // W1-1 has no result any more.
  const resolved = resolveBracket({ positions, seedTeams: ["A", "B", "C", "D"], legs: [] });
  const plan = planBracketSync(positions, resolved, matches);
  assert.ok(
    plan.actions.some(
      (a) => a.kind === "set_teams" && a.matchId === "m-W2-1" && a.team1Id === null,
    ),
  );
});

test("a fixed position whose match was deleted gets a new one", () => {
  const positions = singleElimination(4);
  const matches = generatedMatches(positions).filter((m) => m.positionId !== "W2-1");
  const resolved = resolveBracket({ positions, seedTeams: ["A", "B", "C", "D"], legs: [] });
  const plan = planBracketSync(positions, resolved, matches);
  assert.ok(plan.actions.some((a) => a.kind === "create_match" && a.positionId === "W2-1"));
});

test("a tiebreak leg gets the position's teams too", () => {
  const positions = singleElimination(2);
  const matches: BracketMatchRow[] = [
    { matchId: "m1", positionId: "W1-1", leg: 1, team1Id: "A", team2Id: "B", hasAssignments: true },
    {
      matchId: "m2",
      positionId: "W1-1",
      leg: 2,
      team1Id: null,
      team2Id: null,
      hasAssignments: false,
    },
  ];
  const resolved = resolveBracket({
    positions,
    seedTeams: ["A", "B"],
    legs: [{ ...decidedLeg("W1-1", "A", "B", "A"), matchId: "m1", outcome: "draw" }],
  });
  assert.deepEqual(planBracketSync(positions, resolved, matches).actions, [
    { kind: "set_teams", matchId: "m2", team1Id: "A", team2Id: "B" },
  ]);
});

test("a played match whose team is no longer known is a conflict, not cleared", () => {
  const positions = singleElimination(4);
  const matches = generatedMatches(positions).map((m) =>
    m.positionId === "W2-1" ? { ...m, team1Id: "A", team2Id: "B", hasAssignments: true } : m,
  );
  // W1-1 has no result any more, but the final was played with A.
  const resolved = resolveBracket({
    positions,
    seedTeams: ["A", "B", "C", "D"],
    legs: [decidedLeg("W1-2", "B", "C", "B")],
  });
  const plan = planBracketSync(positions, resolved, matches);
  assert.ok(!plan.actions.some((a) => a.kind === "set_teams" && a.matchId === "m-W2-1"));
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0]!.code, "W2-1");
});
