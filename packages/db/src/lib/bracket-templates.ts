// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

/**
 * Bracket generators. Each writes the positions for a template; after that a templated bracket
 * is no different from a custom one. Pure — see docs/Brackets_Spec.md.
 *
 * Every generator builds the full power-of-two bracket first, with seeds past the bracket size
 * as byes, then collapses the byes away: a position with a bye in it is removed and its other
 * side moves straight to the next position. So a 10-team bracket gives seeds 1–6 a bye and has
 * two first-round matches, as Challonge does.
 *
 * Generated positions use their code as the id.
 */

import type { BracketPosition, BracketSection, SlotSource } from "./bracket";

const bye: SlotSource = { kind: "bye" };
const winnerOf = (positionId: string): SlotSource => ({ kind: "winner", positionId });
const loserOf = (positionId: string): SlotSource => ({ kind: "loser", positionId });

/**
 * The standard seed order for a bracket of `size` (a power of two), read in pairs:
 * 8 → [1, 8, 4, 5, 2, 7, 3, 6], so 1 v 8 and 2 v 7 are in opposite halves.
 */
export function seedOrder(size: number): number[] {
  if (size < 2 || (size & (size - 1)) !== 0) {
    throw new Error(`Seed order needs a power of two, got ${size}`);
  }
  let order = [1, 2];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

interface Draft {
  id: string;
  section: BracketSection;
  column: number;
  row: number;
  slot1: SlotSource;
  slot2: SlotSource;
  condition: "always" | "reset";
  conditionPositionId: string | null;
}

function draft(
  section: BracketSection,
  column: number,
  row: number,
  slot1: SlotSource,
  slot2: SlotSource,
): Draft {
  const prefix = section === "winners" ? "W" : section === "losers" ? "L" : "X";
  return {
    id: `${prefix}${column}-${row}`,
    section,
    column,
    row,
    slot1,
    slot2,
    condition: "always",
    conditionPositionId: null,
  };
}

const seedOrBye = (seed: number, entrants: number): SlotSource =>
  seed <= entrants ? { kind: "seed", seed } : bye;

/** Winners rounds 1..rounds of a power-of-two bracket. */
function winnersBracket(entrants: number, rounds: number): Draft[] {
  const order = seedOrder(2 ** rounds);
  const drafts: Draft[] = [];
  for (let k = 1; k <= order.length / 2; k++) {
    drafts.push(
      draft(
        "winners",
        1,
        k,
        seedOrBye(order[2 * k - 2]!, entrants),
        seedOrBye(order[2 * k - 1]!, entrants),
      ),
    );
  }
  for (let r = 2; r <= rounds; r++) {
    const count = 2 ** (rounds - r);
    for (let k = 1; k <= count; k++) {
      drafts.push(
        draft("winners", r, k, winnerOf(`W${r - 1}-${2 * k - 1}`), winnerOf(`W${r - 1}-${2 * k}`)),
      );
    }
  }
  return drafts;
}

/**
 * Removes every position with a bye in it, moving its other side on. Repeats until none is
 * left, since a removed position's loser becomes a bye further on (in a losers bracket).
 */
function collapseByes(drafts: Draft[]): Draft[] {
  let list = drafts.map((d) => ({ ...d }));
  for (;;) {
    const p = list.find(
      (d) => d.condition === "always" && (d.slot1.kind === "bye" || d.slot2.kind === "bye"),
    );
    if (!p) return list;
    const other = p.slot1.kind === "bye" ? p.slot2 : p.slot1;
    const replace = (s: SlotSource): SlotSource => {
      if (s.kind === "winner" && s.positionId === p.id) return other;
      if (s.kind === "loser" && s.positionId === p.id) return bye;
      return s;
    };
    list = list
      .filter((d) => d !== p)
      .map((d) => ({ ...d, slot1: replace(d.slot1), slot2: replace(d.slot2) }));
  }
}

/**
 * Renumbers columns and rows to close the gaps the collapse left, gives each position its code,
 * and makes the code its id.
 */
function finish(drafts: Draft[], loserPlacement: (d: Draft) => number | null): BracketPosition[] {
  const columnMap = new Map<string, number>();
  const sections = new Set(drafts.map((d) => d.section));
  for (const section of sections) {
    const columns = [...new Set(drafts.filter((d) => d.section === section).map((d) => d.column))];
    columns.sort((a, b) => a - b);
    columns.forEach((c, i) => columnMap.set(`${section}:${c}`, i + 1));
  }

  // Placements are counted on the original columns, before renumbering.
  const placementOf = new Map(drafts.map((d) => [d.id, loserPlacement(d)]));
  const placed = drafts.map((d) => ({ ...d, column: columnMap.get(`${d.section}:${d.column}`)! }));
  const rowMap = new Map<string, number>();
  const byColumn = new Map<string, Draft[]>();
  for (const d of placed) {
    const key = `${d.section}:${d.column}`;
    byColumn.set(key, [...(byColumn.get(key) ?? []), d]);
  }
  for (const list of byColumn.values()) {
    list.sort((a, b) => a.row - b.row).forEach((d, i) => rowMap.set(d.id, i + 1));
  }

  const codeOf = new Map<string, string>();
  for (const d of placed) {
    const row = rowMap.get(d.id)!;
    let code: string;
    switch (d.section) {
      case "winners":
        code = `W${d.column}-${row}`;
        break;
      case "losers":
        code = `L${d.column}-${row}`;
        break;
      case "play_in":
        code = `P${d.column}-${row}`;
        break;
      case "grand_final":
        code = d.column === 1 ? "GF" : "GF2";
        break;
      case "third_place":
        code = "3P";
        break;
      case "placement":
        code = `PL${d.column}-${row}`;
        break;
    }
    codeOf.set(d.id, code);
  }
  const recode = (s: SlotSource): SlotSource =>
    s.kind === "winner" || s.kind === "loser" ? { ...s, positionId: codeOf.get(s.positionId)! } : s;

  return placed
    .map((d) => {
      const code = codeOf.get(d.id)!;
      return {
        id: code,
        code,
        section: d.section,
        column: d.column,
        row: rowMap.get(d.id)!,
        label: null,
        slot1: recode(d.slot1),
        slot2: recode(d.slot2),
        condition: d.condition,
        conditionPositionId: d.conditionPositionId ? codeOf.get(d.conditionPositionId)! : null,
        loserPlacement: placementOf.get(d.id)!,
        gamesPerMatch: null,
        decidedTeamId: null,
        decidedReason: null,
      } satisfies BracketPosition;
    })
    .sort(
      (a, b) =>
        SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section) ||
        a.column - b.column ||
        a.row - b.row,
    );
}

const SECTION_ORDER: BracketSection[] = [
  "play_in",
  "winners",
  "losers",
  "grand_final",
  "third_place",
  "placement",
];

/** Positions in `section` strictly after `column` — each eliminates one team. */
function laterCount(drafts: Draft[], section: BracketSection, column: number): number {
  return drafts.filter((d) => d.section === section && d.column > column).length;
}

function roundsFor(entrants: number): number {
  if (!Number.isInteger(entrants) || entrants < 2) {
    throw new Error(`A bracket needs at least 2 entrants, got ${entrants}`);
  }
  return Math.ceil(Math.log2(entrants));
}

export function singleElimination(
  entrants: number,
  options: { thirdPlace?: boolean } = {},
): BracketPosition[] {
  const rounds = roundsFor(entrants);
  if (options.thirdPlace && entrants < 4) {
    throw new Error("A third-place match needs at least 4 entrants");
  }
  const drafts = winnersBracket(entrants, rounds);
  if (options.thirdPlace) {
    drafts.push(
      draft("third_place", 1, 1, loserOf(`W${rounds - 1}-1`), loserOf(`W${rounds - 1}-2`)),
    );
  }
  const collapsed = collapseByes(drafts);
  // Each later winners position knocks out one more team, so a loser's place is that count + 2.
  return finish(collapsed, (d) => {
    if (d.section === "third_place") return 4;
    return 2 + laterCount(collapsed, "winners", d.column);
  });
}

export function doubleElimination(
  entrants: number,
  options: { grandFinal: "single" | "reset" },
): BracketPosition[] {
  const rounds = roundsFor(entrants);
  const size = 2 ** rounds;
  const drafts = winnersBracket(entrants, rounds);

  let losersChampion: SlotSource;
  if (rounds === 1) {
    losersChampion = loserOf("W1-1");
  } else {
    // Losers round 1 pairs the winners-round-1 losers.
    for (let k = 1; k <= size / 4; k++) {
      drafts.push(draft("losers", 1, k, loserOf(`W1-${2 * k - 1}`), loserOf(`W1-${2 * k}`)));
    }
    for (let r = 2; r <= rounds; r++) {
      // Drop round: the survivors meet the teams losing winners round r. The drop order is
      // reversed on even rounds so teams don't meet again straight away; checked against the
      // Challonge brackets of internationals 2025 (8 teams) and 2026 (10 teams).
      const drop = 2 * r - 2;
      const count = size / 2 ** r;
      for (let k = 1; k <= count; k++) {
        const from = r % 2 === 0 ? count + 1 - k : k;
        drafts.push(
          draft("losers", drop, k, winnerOf(`L${drop - 1}-${k}`), loserOf(`W${r}-${from}`)),
        );
      }
      // Pairing round: the drop round's winners play each other, until one is left.
      if (r < rounds) {
        for (let k = 1; k <= count / 2; k++) {
          drafts.push(
            draft(
              "losers",
              drop + 1,
              k,
              winnerOf(`L${drop}-${2 * k - 1}`),
              winnerOf(`L${drop}-${2 * k}`),
            ),
          );
        }
      }
    }
    losersChampion = winnerOf(`L${2 * rounds - 2}-1`);
  }

  const gf = draft("grand_final", 1, 1, winnerOf(`W${rounds}-1`), losersChampion);
  gf.id = "GF";
  drafts.push(gf);
  if (options.grandFinal === "reset") {
    // Slot 1 stays the winners-bracket team, who lost the first grand final if this is played.
    const reset = draft("grand_final", 2, 1, loserOf("GF"), winnerOf("GF"));
    reset.id = "GF2";
    reset.condition = "reset";
    reset.conditionPositionId = "GF";
    drafts.push(reset);
  }

  const collapsed = collapseByes(drafts);
  return finish(collapsed, (d) => {
    if (d.section === "grand_final") return 2;
    if (d.section === "losers") return 3 + laterCount(collapsed, "losers", d.column);
    // A winners-bracket loser drops to the losers bracket rather than going out.
    return null;
  });
}

/**
 * A Page playoff for 4: 1 v 2 (the winner goes to the grand final, the loser gets another
 * chance), 3 v 4 (the loser is out), the loser of 1 v 2 against the winner of 3 v 4, then the
 * grand final.
 */
export function pagePlayoff(): BracketPosition[] {
  const drafts = [
    draft("winners", 1, 1, { kind: "seed", seed: 1 }, { kind: "seed", seed: 2 }),
    draft("winners", 1, 2, { kind: "seed", seed: 3 }, { kind: "seed", seed: 4 }),
    draft("winners", 2, 1, loserOf("W1-1"), winnerOf("W1-2")),
  ];
  const gf = draft("grand_final", 1, 1, winnerOf("W1-1"), winnerOf("W2-1"));
  gf.id = "GF";
  drafts.push(gf);
  const labels: Record<string, string> = {
    "W1-1": "Qualifying Final",
    "W1-2": "Elimination Final",
    "W2-1": "Preliminary Final",
  };
  return finish(drafts, (d) => {
    if (d.section === "grand_final") return 2;
    if (d.id === "W2-1") return 3;
    if (d.id === "W1-2") return 4;
    return null;
  }).map((p) => ({ ...p, label: labels[p.code] ?? null }));
}

/**
 * A stepladder: the two lowest seeds play, and each winner meets the next seed up, until the
 * final against seed 1. The better seed is always slot 1.
 */
export function stepladder(entrants: number): BracketPosition[] {
  if (!Number.isInteger(entrants) || entrants < 3) {
    throw new Error(`A stepladder needs at least 3 entrants, got ${entrants}`);
  }
  const drafts: Draft[] = [];
  for (let col = 1; col < entrants; col++) {
    const better: SlotSource = { kind: "seed", seed: entrants - col };
    const other: SlotSource =
      col === 1 ? { kind: "seed", seed: entrants } : winnerOf(`W${col - 1}-1`);
    drafts.push(draft("winners", col, 1, better, other));
  }
  // The loser of step k finishes just below the seed that came in at step k + 1.
  return finish(drafts, (d) => entrants + 1 - d.column);
}

/**
 * A play-in: `entrants` teams play down to `slotsOut` winners, each of which becomes a seed of
 * another bracket (a `bracket_winner` seed). Built as the first rounds of a single-elimination
 * bracket, so the top play-in seeds are kept apart. Every entrant plays: `slotsOut` must be a
 * power of two and at most half the entrants (a team that would get a bye belongs in the main
 * bracket instead).
 */
export function playIn(entrants: number, slotsOut: number): BracketPosition[] {
  if (!Number.isInteger(slotsOut) || slotsOut < 1 || (slotsOut & (slotsOut - 1)) !== 0) {
    throw new Error(`A play-in's slots out must be a power of two, got ${slotsOut}`);
  }
  if (!Number.isInteger(entrants) || entrants < 2 * slotsOut) {
    throw new Error(`A play-in with ${slotsOut} slots out needs at least ${2 * slotsOut} entrants`);
  }
  const outRounds = Math.log2(slotsOut);
  const rounds = roundsFor(entrants);
  const kept = winnersBracket(entrants, rounds)
    .filter((d) => d.column <= rounds - outRounds)
    .map((d) => ({ ...d, section: "play_in" as const }));
  return finish(collapseByes(kept), () => null);
}
