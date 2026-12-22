// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaultPositionLabel,
  isBracketComplete,
  rankPlacements,
  resolveBracket,
  validateBracket,
  type BracketLegResult,
  type BracketPosition,
  type ResolvedBracket,
} from "./bracket";
import {
  doubleElimination,
  pagePlayoff,
  playIn,
  seedOrder,
  singleElimination,
  stepladder,
} from "./bracket-templates";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A played match: the two teams in either order, and the winner. */
type Played = [string, string, string];

/**
 * Replays real results through a bracket, in play order. Before each match the bracket must
 * offer a `ready` position between exactly those two teams — so the generated pairings match
 * what was actually played. Returns the final resolution.
 */
function replay(positions: BracketPosition[], seeds: string[], matches: Played[]) {
  const legs: BracketLegResult[] = [];
  let n = 0;
  for (const [a, b, winner] of matches) {
    n++;
    const before = resolveBracket({ positions, seedTeams: seeds, legs });
    const match = [...before.positions.values()].find(
      (r) =>
        r.status === "ready" &&
        r.side1.kind === "team" &&
        r.side2.kind === "team" &&
        new Set([r.side1.teamId, r.side2.teamId]).size === 2 &&
        [a, b].includes(r.side1.teamId) &&
        [a, b].includes(r.side2.teamId),
    );
    const ready = [...before.positions.values()]
      .filter((r) => r.status === "ready")
      .map((r) => `${r.code}: ${teamOf(r.side1)} v ${teamOf(r.side2)}`);
    assert.ok(match, `Match ${n} (${a} v ${b}) is not ready. Ready: ${ready.join("; ")}`);
    const team1 = (match.side1 as { teamId: string }).teamId;
    const team2 = (match.side2 as { teamId: string }).teamId;
    legs.push({
      positionId: match.id,
      leg: 1,
      matchId: `m${n}`,
      team1Id: team1,
      team2Id: team2,
      gamesPlayed: 2,
      outcome: winner === team1 ? "team1" : "team2",
    });
  }
  return { result: resolveBracket({ positions, seedTeams: seeds, legs }), legs };
}

function teamOf(side: { kind: string; teamId?: string; description?: string }) {
  return side.kind === "team" ? side.teamId : side.kind === "bye" ? "bye" : side.description;
}

function codes(positions: BracketPosition[]) {
  return positions.map((p) => p.code);
}

function placementOf(result: ResolvedBracket, team: string) {
  return result.placements.find((p) => p.teamId === team)?.placement;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

test("seedOrder pairs 1 v N in opposite halves from 2 v N-1", () => {
  assert.deepEqual(seedOrder(2), [1, 2]);
  assert.deepEqual(seedOrder(4), [1, 4, 2, 3]);
  assert.deepEqual(seedOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
  assert.throws(() => seedOrder(6));
});

test("every generated bracket is valid, for every size", () => {
  for (let n = 2; n <= 33; n++) {
    assert.deepEqual(validateBracket(singleElimination(n), n), [], `single elim ${n}`);
    assert.deepEqual(
      validateBracket(doubleElimination(n, { grandFinal: "reset" }), n),
      [],
      `double elim ${n}`,
    );
    assert.deepEqual(
      validateBracket(doubleElimination(n, { grandFinal: "single" }), n),
      [],
      `double elim single GF ${n}`,
    );
    if (n >= 4) {
      assert.deepEqual(
        validateBracket(singleElimination(n, { thirdPlace: true }), n),
        [],
        `single elim + 3rd ${n}`,
      );
    }
  }
});

test("match counts: n-1 for single elim, 2n-2 (+1 reset) for double elim", () => {
  for (let n = 2; n <= 33; n++) {
    assert.equal(singleElimination(n).length, n - 1, `single ${n}`);
    const de = doubleElimination(n, { grandFinal: "reset" });
    // Every team but the champion loses twice, except the GF loser when no reset is needed:
    // 2n-2 fixed positions, plus the conditional reset.
    assert.equal(de.filter((p) => p.condition === "always").length, 2 * n - 2, `double ${n}`);
    assert.equal(de.filter((p) => p.condition === "reset").length, 1);
  }
});

test("byes go to the top seeds and never become positions", () => {
  // 10 teams: seeds 1–6 skip round 1; 7 v 10 and 8 v 9 play it.
  const de = doubleElimination(10, { grandFinal: "reset" });
  const round1 = de.filter((p) => p.section === "winners" && p.column === 1);
  assert.deepEqual(
    round1.map((p) => [p.slot1, p.slot2]),
    [
      [
        { kind: "seed", seed: 8 },
        { kind: "seed", seed: 9 },
      ],
      [
        { kind: "seed", seed: 7 },
        { kind: "seed", seed: 10 },
      ],
    ],
  );
  assert.ok(de.every((p) => p.slot1.kind !== "bye" && p.slot2.kind !== "bye"));
});

test("a 3-team single elim is one play-in and a final (ltc_2018_season_1)", () => {
  const se = singleElimination(3);
  assert.deepEqual(codes(se), ["W1-1", "W2-1"]);
  assert.deepEqual(se[0]!.slot1, { kind: "seed", seed: 2 });
  assert.deepEqual(se[1]!.slot1, { kind: "seed", seed: 1 });
  assert.deepEqual(se[1]!.slot2, { kind: "winner", positionId: "W1-1" });
});

test("an 8-team double elim has the standard 14 + reset layout", () => {
  const de = doubleElimination(8, { grandFinal: "reset" });
  assert.deepEqual(codes(de), [
    "W1-1",
    "W1-2",
    "W1-3",
    "W1-4",
    "W2-1",
    "W2-2",
    "W3-1",
    "L1-1",
    "L1-2",
    "L2-1",
    "L2-2",
    "L3-1",
    "L4-1",
    "GF",
    "GF2",
  ]);
  // Losers from winners round 2 cross over.
  const l21 = de.find((p) => p.code === "L2-1")!;
  assert.deepEqual(l21.slot2, { kind: "loser", positionId: "W2-2" });
  const gf2 = de.find((p) => p.code === "GF2")!;
  assert.equal(gf2.condition, "reset");
  assert.equal(gf2.conditionPositionId, "GF");
});

// ---------------------------------------------------------------------------
// Real brackets
// ---------------------------------------------------------------------------

test("wct_5: 4-team single elim with a third-place match", () => {
  const seeds = ["St George", "Sacramento", "Chula Vista", "Germany"];
  const { result } = replay(singleElimination(4, { thirdPlace: true }), seeds, [
    ["St George", "Germany", "St George"],
    ["Chula Vista", "Sacramento", "Sacramento"],
    ["Chula Vista", "Germany", "Chula Vista"],
    ["St George", "Sacramento", "St George"],
  ]);
  assert.equal(result.championTeamId, "St George");
  assert.equal(placementOf(result, "Sacramento"), 2);
  assert.equal(placementOf(result, "Chula Vista"), 3);
  assert.equal(placementOf(result, "Germany"), 4);
});

test("internationals_2025: 8-team double elim, no reset needed", () => {
  const seeds = [
    "BrisBOOM",
    "BDRL",
    "Laserforce Crew",
    "Auckland A",
    "All American Supercharged",
    "International Men of Mystery",
    "Loveland Curveballs",
    "Olympus (Zone)",
  ];
  const { result } = replay(doubleElimination(8, { grandFinal: "reset" }), seeds, [
    ["BrisBOOM", "Olympus (Zone)", "BrisBOOM"],
    ["Auckland A", "All American Supercharged", "All American Supercharged"],
    ["BDRL", "Loveland Curveballs", "BDRL"],
    ["Laserforce Crew", "International Men of Mystery", "International Men of Mystery"],
    ["Auckland A", "Olympus (Zone)", "Auckland A"],
    ["Loveland Curveballs", "Laserforce Crew", "Laserforce Crew"],
    ["BrisBOOM", "All American Supercharged", "BrisBOOM"],
    ["International Men of Mystery", "BDRL", "BDRL"],
    ["Laserforce Crew", "All American Supercharged", "All American Supercharged"],
    ["Auckland A", "International Men of Mystery", "International Men of Mystery"],
    ["All American Supercharged", "International Men of Mystery", "International Men of Mystery"],
    ["BrisBOOM", "BDRL", "BrisBOOM"],
    ["International Men of Mystery", "BDRL", "BDRL"],
    ["BrisBOOM", "BDRL", "BrisBOOM"],
  ]);
  assert.equal(result.championTeamId, "BrisBOOM");
  assert.equal(result.positions.get("GF2")!.status, "not_needed");
  assert.equal(placementOf(result, "BDRL"), 2);
  assert.equal(placementOf(result, "International Men of Mystery"), 3);
  assert.equal(placementOf(result, "All American Supercharged"), 4);
  assert.equal(placementOf(result, "Auckland A"), 5);
  assert.equal(placementOf(result, "Laserforce Crew"), 5);
  assert.equal(placementOf(result, "Olympus (Zone)"), 7);
  assert.equal(placementOf(result, "Loveland Curveballs"), 7);
});

test("internationals_2026: 10-team double elim with six byes", () => {
  // Seeds as Challonge listed them.
  const seeds = [
    "Hidden Valley Sanch",
    "Utah Heatseekers",
    "Team Olympus",
    "Altitude Issues",
    "Loveland Reloaded",
    "No Lives From Jackal",
    "HYBRIS",
    "Sweets And Savory",
    "The Expendables",
    "Armagedd You",
  ];
  // Challonge match numbers 1–18, in order.
  const { result } = replay(doubleElimination(10, { grandFinal: "reset" }), seeds, [
    ["Sweets And Savory", "The Expendables", "Sweets And Savory"],
    ["HYBRIS", "Armagedd You", "HYBRIS"],
    ["Altitude Issues", "Loveland Reloaded", "Loveland Reloaded"],
    ["Team Olympus", "No Lives From Jackal", "Team Olympus"],
    ["Hidden Valley Sanch", "Sweets And Savory", "Hidden Valley Sanch"],
    ["Utah Heatseekers", "HYBRIS", "Utah Heatseekers"],
    ["Altitude Issues", "Armagedd You", "Altitude Issues"],
    ["No Lives From Jackal", "The Expendables", "No Lives From Jackal"],
    ["Sweets And Savory", "Altitude Issues", "Altitude Issues"],
    ["HYBRIS", "No Lives From Jackal", "No Lives From Jackal"],
    ["Hidden Valley Sanch", "Loveland Reloaded", "Hidden Valley Sanch"],
    ["Utah Heatseekers", "Team Olympus", "Team Olympus"],
    ["Loveland Reloaded", "No Lives From Jackal", "Loveland Reloaded"],
    ["Utah Heatseekers", "Altitude Issues", "Utah Heatseekers"],
    ["Loveland Reloaded", "Utah Heatseekers", "Utah Heatseekers"],
    ["Hidden Valley Sanch", "Team Olympus", "Hidden Valley Sanch"],
    ["Team Olympus", "Utah Heatseekers", "Utah Heatseekers"],
    ["Hidden Valley Sanch", "Utah Heatseekers", "Hidden Valley Sanch"],
  ]);
  assert.equal(result.championTeamId, "Hidden Valley Sanch");
  assert.equal(result.positions.get("GF2")!.status, "not_needed");
  // Challonge's final results: Utah 2nd, Olympus 3rd.
  assert.equal(placementOf(result, "Utah Heatseekers"), 2);
  assert.equal(placementOf(result, "Team Olympus"), 3);
  assert.equal(placementOf(result, "Loveland Reloaded"), 4);
  assert.equal(placementOf(result, "The Expendables"), 9);
  assert.equal(placementOf(result, "Armagedd You"), 9);
  assert.equal(result.placements.length, 10);

  assert.ok(
    isBracketComplete(
      result.championTeamId,
      [...result.positions.values()].map((r) => r.status),
    ),
  );
  // Shared placements are split by seed: Altitude (4) over NLFJ (6), HYBRIS (7) over Sweets (8).
  const seedOf = (team: string) => seeds.indexOf(team) + 1 || null;
  assert.deepEqual(
    rankPlacements(result.placements, seedOf).map((p) => `${p.rank} ${p.teamId}`),
    [
      "1 Hidden Valley Sanch",
      "2 Utah Heatseekers",
      "3 Team Olympus",
      "4 Loveland Reloaded",
      "5 Altitude Issues",
      "6 No Lives From Jackal",
      "7 HYBRIS",
      "8 Sweets And Savory",
      "9 The Expendables",
      "10 Armagedd You",
    ],
  );
});

test("isBracketComplete: needs a champion and nothing left to play", () => {
  assert.equal(isBracketComplete(null, ["decided"]), false);
  assert.equal(isBracketComplete("a", ["decided", "not_needed", "walkover"]), true);
  assert.equal(isBracketComplete("a", ["decided", "conflict"]), false);
  assert.equal(isBracketComplete("a", ["decided", "ready"]), false);
});

test("rankPlacements: a bracket in play ranks its knocked-out teams from their placement", () => {
  // Only the first losers round is done: two teams share 9th.
  assert.deepEqual(
    rankPlacements(
      [
        { teamId: "x", placement: 9 },
        { teamId: "y", placement: 9 },
      ],
      (t) => (t === "x" ? 10 : 9),
    ).map((p) => [p.teamId, p.rank]),
    [
      ["y", 9],
      ["x", 10],
    ],
  );
});

test("rankPlacements: unseeded teams go after seeded ones in a shared placement", () => {
  const seeds: Record<string, number | null> = { a: 2, b: null, c: 5 };
  assert.deepEqual(
    rankPlacements(
      [
        { teamId: "b", placement: 3 },
        { teamId: "c", placement: 3 },
        { teamId: "a", placement: 1 },
      ],
      (t) => seeds[t] ?? null,
    ).map((p) => [p.teamId, p.rank]),
    [
      ["a", 1],
      ["c", 3],
      ["b", 4],
    ],
  );
});

test("europe_championship_2026: 5-team double elim where the reset is played", () => {
  const seeds = [
    "Hyper Hobbits",
    "Hyper Hobbits 2",
    "Flying Unicorns",
    "Gammers Beauties",
    "Lasergame Říčany",
  ];
  const { result } = replay(doubleElimination(5, { grandFinal: "reset" }), seeds, [
    ["Gammers Beauties", "Lasergame Říčany", "Gammers Beauties"],
    ["Hyper Hobbits 2", "Flying Unicorns", "Hyper Hobbits 2"],
    ["Hyper Hobbits", "Gammers Beauties", "Hyper Hobbits"],
    ["Flying Unicorns", "Lasergame Říčany", "Flying Unicorns"],
    ["Gammers Beauties", "Flying Unicorns", "Flying Unicorns"],
    ["Hyper Hobbits", "Hyper Hobbits 2", "Hyper Hobbits 2"],
    ["Hyper Hobbits", "Flying Unicorns", "Hyper Hobbits"],
    // Grand final: the losers-bracket team wins, so the reset is played.
    ["Hyper Hobbits 2", "Hyper Hobbits", "Hyper Hobbits"],
    ["Hyper Hobbits", "Hyper Hobbits 2", "Hyper Hobbits"],
  ]);
  assert.equal(result.positions.get("GF2")!.status, "decided");
  assert.equal(result.championTeamId, "Hyper Hobbits");
  assert.equal(placementOf(result, "Hyper Hobbits 2"), 2);
  assert.equal(placementOf(result, "Flying Unicorns"), 3);
});

// ---------------------------------------------------------------------------
// Resolver behaviour
// ---------------------------------------------------------------------------

const four = singleElimination(4);
const fourSeeds = ["A", "B", "C", "D"];

function leg(
  positionId: string,
  team1Id: string,
  team2Id: string,
  outcome: BracketLegResult["outcome"],
  extra: Partial<BracketLegResult> = {},
): BracketLegResult {
  return {
    positionId,
    leg: 1,
    matchId: `${positionId}-${extra.leg ?? 1}`,
    team1Id,
    team2Id,
    gamesPlayed: outcome === "incomplete" ? 1 : 2,
    outcome,
    ...extra,
  };
}

test("later positions wait, with a description of where their teams come from", () => {
  const r = resolveBracket({ positions: four, seedTeams: fourSeeds, legs: [] });
  const final = r.positions.get("W2-1")!;
  assert.equal(final.status, "waiting");
  assert.deepEqual(final.side1, { kind: "pending", description: "Winner of W1-1" });
  assert.equal(r.positions.get("W1-1")!.status, "ready");
  assert.equal(r.championTeamId, null);
});

test("an unfilled seed leaves its position waiting", () => {
  const r = resolveBracket({ positions: four, seedTeams: ["A", null, "C", "D"], legs: [] });
  assert.equal(r.positions.get("W1-2")!.status, "waiting");
  assert.deepEqual(r.positions.get("W1-2")!.side1, { kind: "pending", description: "Seed 2" });
});

test("a half-played match is in progress, and a drawn one says so", () => {
  let r = resolveBracket({
    positions: four,
    seedTeams: fourSeeds,
    legs: [leg("W1-1", "A", "D", "incomplete")],
  });
  assert.equal(r.positions.get("W1-1")!.status, "in_progress");
  assert.equal(r.positions.get("W1-1")!.drawn, false);

  r = resolveBracket({
    positions: four,
    seedTeams: fourSeeds,
    legs: [leg("W1-1", "A", "D", "draw")],
  });
  assert.equal(r.positions.get("W1-1")!.status, "in_progress");
  assert.equal(r.positions.get("W1-1")!.drawn, true);
  assert.equal(r.positions.get("W2-1")!.status, "waiting");
});

test("a tiebreak leg decides a drawn match", () => {
  const r = resolveBracket({
    positions: four,
    seedTeams: fourSeeds,
    legs: [
      leg("W1-1", "A", "D", "draw"),
      leg("W1-1", "D", "A", "team1", { leg: 2, gamesPlayed: 1 }),
    ],
  });
  const p = r.positions.get("W1-1")!;
  assert.equal(p.status, "decided");
  assert.equal(p.winnerTeamId, "D");
  assert.equal(p.loserTeamId, "A");
});

test("an admin decision overrides the match result", () => {
  const positions = four.map((p) =>
    p.id === "W1-1" ? { ...p, decidedTeamId: "D", decidedReason: "A forfeited" } : p,
  );
  const r = resolveBracket({
    positions,
    seedTeams: fourSeeds,
    legs: [leg("W1-1", "A", "D", "draw")],
  });
  const p = r.positions.get("W1-1")!;
  assert.equal(p.winnerTeamId, "D");
  assert.equal(p.decidedByAdmin, true);
  assert.deepEqual(r.positions.get("W2-1")!.side1, { kind: "team", teamId: "D" });
});

test("a match whose teams disagree with the bracket is a conflict, and stops advancement", () => {
  const r = resolveBracket({
    positions: four,
    seedTeams: fourSeeds,
    legs: [leg("W1-1", "A", "C", "team1")],
  });
  const p = r.positions.get("W1-1")!;
  assert.equal(p.status, "conflict");
  assert.equal(p.conflictLeg?.matchId, "W1-1-1");
  assert.equal(r.positions.get("W2-1")!.status, "waiting");
});

test("an empty leg with stale teams is not a conflict", () => {
  const r = resolveBracket({
    positions: four,
    seedTeams: fourSeeds,
    legs: [leg("W1-1", "A", "C", "incomplete", { gamesPlayed: 0 })],
  });
  assert.equal(r.positions.get("W1-1")!.status, "ready");
});

test("a reset waits until the grand final is decided", () => {
  const de = doubleElimination(2, { grandFinal: "reset" });
  assert.deepEqual(codes(de), ["W1-1", "GF", "GF2"]);
  const seeds = ["A", "B"];
  let r = resolveBracket({ positions: de, seedTeams: seeds, legs: [] });
  assert.equal(r.positions.get("GF2")!.status, "waiting");

  const legs = [leg("W1-1", "A", "B", "team1")];
  r = resolveBracket({ positions: de, seedTeams: seeds, legs });
  // GF is a rematch: the winner of W1-1 against its loser.
  assert.deepEqual(r.positions.get("GF")!.side1, { kind: "team", teamId: "A" });
  assert.deepEqual(r.positions.get("GF")!.side2, { kind: "team", teamId: "B" });

  r = resolveBracket({
    positions: de,
    seedTeams: seeds,
    legs: [...legs, leg("GF", "A", "B", "team2")],
  });
  const reset = r.positions.get("GF2")!;
  assert.equal(reset.status, "ready");
  assert.deepEqual(reset.side1, { kind: "team", teamId: "A" });
  assert.equal(r.championTeamId, null);
});

test("a hand-placed bye is a walkover", () => {
  const positions: BracketPosition[] = [
    {
      id: "a",
      code: "P1",
      section: "winners",
      column: 1,
      row: 1,
      label: null,
      slot1: { kind: "seed", seed: 1 },
      slot2: { kind: "bye" },
      condition: "always",
      conditionPositionId: null,
      loserPlacement: null,
      gamesPerMatch: null,
      decidedTeamId: null,
      decidedReason: null,
    },
    {
      id: "b",
      code: "F",
      section: "winners",
      column: 2,
      row: 1,
      label: null,
      slot1: { kind: "winner", positionId: "a" },
      slot2: { kind: "seed", seed: 2 },
      condition: "always",
      conditionPositionId: null,
      loserPlacement: 2,
      gamesPerMatch: null,
      decidedTeamId: null,
      decidedReason: null,
    },
  ];
  const r = resolveBracket({ positions, seedTeams: ["A", "B"], legs: [] });
  assert.equal(r.positions.get("a")!.status, "walkover");
  assert.equal(r.positions.get("a")!.winnerTeamId, "A");
  assert.equal(r.positions.get("b")!.status, "ready");
});

// ---------------------------------------------------------------------------
// Validation and labels
// ---------------------------------------------------------------------------

test("validation catches cycles, reused seeds and outcomes, and missing seeds", () => {
  const base = singleElimination(4);
  const cyclic = base.map((p) =>
    p.id === "W1-1" ? { ...p, slot1: { kind: "winner" as const, positionId: "W2-1" } } : p,
  );
  assert.ok(validateBracket(cyclic, 4).some((e) => e.includes("cycle")));

  const reusedSeed = base.map((p) =>
    p.id === "W1-2" ? { ...p, slot1: { kind: "seed" as const, seed: 1 } } : p,
  );
  const errors = validateBracket(reusedSeed, 4);
  assert.ok(errors.some((e) => e.includes("seed 1 is already used")));
  assert.ok(errors.some((e) => e.includes("Seed 2 is not placed")));

  const reusedOutcome = base.map((p) =>
    p.id === "W2-1" ? { ...p, slot2: { kind: "winner" as const, positionId: "W1-1" } } : p,
  );
  assert.ok(validateBracket(reusedOutcome, 4).some((e) => e.includes("already goes to")));

  assert.throws(() => resolveBracket({ positions: cyclic, seedTeams: fourSeeds, legs: [] }));
});

test("default labels name the rounds", () => {
  assert.equal(defaultPositionLabel({ section: "winners", column: 3 }, 3, false), "Final");
  assert.equal(defaultPositionLabel({ section: "winners", column: 2 }, 3, false), "Semifinal");
  assert.equal(defaultPositionLabel({ section: "winners", column: 3 }, 3, true), "Winners Final");
  assert.equal(defaultPositionLabel({ section: "losers", column: 4 }, 4, true), "Losers Final");
  assert.equal(defaultPositionLabel({ section: "losers", column: 2 }, 4, true), "Losers Round 2");
  assert.equal(
    defaultPositionLabel({ section: "grand_final", column: 2 }, 2, true),
    "Grand Final Reset",
  );
});

test("every size plays to completion and places every team", () => {
  // Play whatever is ready until nothing is, with a chosen winner rule each time.
  const playOut = (positions: BracketPosition[], n: number, upset: boolean) => {
    const seeds = Array.from({ length: n }, (_, i) => `T${i + 1}`);
    const rank = (t: string) => Number(t.slice(1));
    const legs: BracketLegResult[] = [];
    for (let guard = 0; guard < 200; guard++) {
      const r = resolveBracket({ positions, seedTeams: seeds, legs });
      const ready = [...r.positions.values()].find((p) => p.status === "ready");
      if (!ready) return r;
      const t1 = (ready.side1 as { teamId: string }).teamId;
      const t2 = (ready.side2 as { teamId: string }).teamId;
      // The better seed wins, except in grand finals when `upset` forces the reset.
      const lowerWins = upset && ready.code.startsWith("GF") && ready.code !== "GF2";
      const t1Wins = lowerWins ? rank(t1) > rank(t2) : rank(t1) < rank(t2);
      legs.push(leg(ready.id, t1, t2, t1Wins ? "team1" : "team2"));
    }
    throw new Error("did not finish");
  };

  for (let n = 2; n <= 20; n++) {
    for (const [name, positions, upset] of [
      ["single", singleElimination(n), false],
      ["double", doubleElimination(n, { grandFinal: "reset" }), false],
      ["double with reset played", doubleElimination(n, { grandFinal: "reset" }), true],
    ] as const) {
      const r = playOut(positions, n, upset);
      const label = `${name} ${n}`;
      // With an upset in the first grand final, the reset is played and seed 1 wins it.
      assert.equal(r.championTeamId, "T1", label);
      if (name !== "single") {
        assert.equal(r.positions.get("GF2")!.status, upset ? "decided" : "not_needed", label);
      }
      assert.equal(r.placements.length, n, `${label}: every team placed`);
      assert.equal(new Set(r.placements.map((p) => p.teamId)).size, n, label);
      assert.equal(r.placements.find((p) => p.placement === 2)?.teamId, "T2", label);
      for (const p of r.positions.values()) {
        assert.ok(
          ["decided", "walkover", "not_needed"].includes(p.status),
          `${label}: ${p.code} left ${p.status}`,
        );
      }
    }
  }
});

test("games played before a team is known again is a conflict", () => {
  // W2-1 was played with A, then W1-1's result was undone.
  const r = resolveBracket({
    positions: four,
    seedTeams: fourSeeds,
    legs: [leg("W1-2", "B", "C", "team1"), leg("W2-1", "A", "B", "team1")],
  });
  const final = r.positions.get("W2-1")!;
  assert.equal(final.status, "conflict");
  assert.equal(final.conflictLeg?.matchId, "W2-1-1");
  assert.equal(r.championTeamId, null);
});

// ---------------------------------------------------------------------------
// Page playoff, stepladder, play-in
// ---------------------------------------------------------------------------

test("page playoff: the 1 v 2 loser gets a second chance", () => {
  const positions = pagePlayoff();
  assert.deepEqual(validateBracket(positions, 4), []);
  assert.deepEqual(codes(positions), ["W1-1", "W1-2", "W2-1", "GF"]);
  // B wins the qualifying final; A loses it but comes back through the preliminary final.
  const { result } = replay(
    positions,
    ["A", "B", "C", "D"],
    [
      ["A", "B", "B"],
      ["C", "D", "C"],
      ["A", "C", "A"],
      ["B", "A", "A"],
    ],
  );
  assert.equal(result.championTeamId, "A");
  assert.equal(placementOf(result, "B"), 2);
  assert.equal(placementOf(result, "C"), 3);
  assert.equal(placementOf(result, "D"), 4);
  assert.equal(positions.find((p) => p.code === "W2-1")!.label, "Preliminary Final");
});

test("stepladder: each winner meets the next seed up", () => {
  const positions = stepladder(5);
  assert.deepEqual(validateBracket(positions, 5), []);
  assert.equal(positions.length, 4);
  const { result } = replay(
    positions,
    ["A", "B", "C", "D", "E"],
    [
      ["D", "E", "E"],
      ["C", "E", "E"],
      ["B", "E", "B"],
      ["A", "B", "A"],
    ],
  );
  assert.equal(result.championTeamId, "A");
  assert.deepEqual(
    ["B", "E", "C", "D"].map((t) => placementOf(result, t)),
    [2, 3, 4, 5],
  );
});

test("play-in: entrants play down to the slots out, with no champion", () => {
  const two = playIn(4, 2);
  assert.deepEqual(validateBracket(two, 4), []);
  assert.deepEqual(codes(two), ["P1-1", "P1-2"]);
  // Seeds 1 and 2 are kept apart: 1 v 4 and 2 v 3.
  assert.deepEqual(
    two.map((p) => [p.slot1, p.slot2].map((s) => (s.kind === "seed" ? s.seed : s.kind))),
    [
      [1, 4],
      [2, 3],
    ],
  );
  const { result } = replay(
    two,
    ["A", "B", "C", "D"],
    [
      ["A", "D", "D"],
      ["B", "C", "B"],
    ],
  );
  assert.equal(result.championTeamId, null);
  assert.deepEqual(result.placements, []);
  assert.equal(result.positions.get("P1-1")!.winnerTeamId, "D");

  // Three teams for one slot: seed 1 waits for the winner of 2 v 3.
  const three = playIn(3, 1);
  assert.deepEqual(validateBracket(three, 3), []);
  assert.equal(three.length, 2);
  assert.throws(() => playIn(3, 2));
  assert.throws(() => playIn(6, 3));
});

test("more than one final is still an error outside a play-in", () => {
  const twoFinals = playIn(4, 2).map((p) => ({ ...p, section: "winners" as const }));
  assert.ok(validateBracket(twoFinals, 4).some((e) => e.includes("more than one final")));
});
