// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALL_GAMES,
  applyMemoryPatch,
  buildFilterUrl,
  changeScope,
  parseFilterMemory,
  playerPath,
  resolveFilters,
  type FilterMemory,
  type FilterSearchParams,
  type ResolveFiltersInput,
  type ViewFilters,
} from "./filter-state";

const centers = [{ slug: "4-43" }, { slug: "3-3" }];
// Newest first, as the query returns them.
const competitions = [
  { slug: "newest", gameType: "sm5" as const },
  { slug: "lb-cup", gameType: "lb" as const },
  { slug: "older", gameType: "sm5" as const },
];
const EMPTY: FilterMemory = parseFilterMemory(null);

function resolve(
  searchParams: FilterSearchParams,
  memory: FilterMemory | null = EMPTY,
  options: Partial<ResolveFiltersInput> = {},
) {
  return resolveFilters({ searchParams, memory, centers, competitions, ...options });
}

/** Resolves the search params of a URL the app built. */
function follow(url: string, memory: FilterMemory | null = EMPTY) {
  return resolve(Object.fromEntries(new URL(url, "http://x").searchParams), memory);
}

const socialAt = (center: string | null): ViewFilters => ({
  ...ALL_GAMES,
  scope: "social",
  center,
});
const event = (competition: string | null): ViewFilters => ({
  ...ALL_GAMES,
  scope: "competition",
  competition,
});

test("a player link from a nightly shows that center, whatever is remembered", () => {
  const memory = applyMemoryPatch(EMPTY, { gameType: "lb", scope: "social", center: "4-43" });
  const url = buildFilterUrl(playerPath("#abc"), socialAt("3-3"));
  assert.equal(url, "/players/abc?game=sm5&scope=social&center=3-3");
  assert.deepEqual(follow(url, memory)?.filters, socialAt("3-3"));
});

test("a player link from a tournament shows that competition", () => {
  const memory = applyMemoryPatch(EMPTY, {
    gameType: "sm5",
    scope: "competition",
    competition: "newest",
  });
  assert.deepEqual(
    follow(buildFilterUrl("/players/abc", event("older")), memory)?.filters,
    event("older"),
  );
});

test("every view survives a round trip through its URL", () => {
  const views: ViewFilters[] = [
    ALL_GAMES,
    { ...ALL_GAMES, gameType: "lb" },
    socialAt(null),
    { ...socialAt("4-43"), dateFrom: "2026-01-01", dateTo: "2026-02-01" },
    event(null),
    event("older"),
    { ...event("lb-cup"), gameType: "lb" },
  ];
  // A memory that disagrees with all of them.
  const memory = applyMemoryPatch(EMPTY, { gameType: "sm5", scope: "social", center: "3-3" });
  for (const view of views)
    assert.deepEqual(follow(buildFilterUrl("/x", view), memory)?.filters, view);
});

test("any filter param makes the URL the whole answer", () => {
  const memory = applyMemoryPatch(EMPTY, { gameType: "lb", scope: "social", center: "4-43" });
  assert.deepEqual(resolve({ scope: "social" }, memory)?.filters, socialAt(null));
  assert.equal(resolve({ game: "sm5" }, memory)?.filters.gameType, "sm5");
});

test("a competition param alone implies competition scope", () => {
  assert.deepEqual(resolve({ competition: "older" })?.filters, event("older"));
});

test("a URL naming something that doesn't exist resolves to nothing", () => {
  assert.equal(resolve({ scope: "competition", competition: "nope" }), null);
  assert.equal(resolve({ scope: "social", center: "9-9" }), null);
  assert.equal(resolve({ scope: "bogus" }), null);
  assert.equal(resolve({ game: "chess" }), null);
  assert.equal(resolve({ from: "2026-02-31" }), null);
  // Another game type's competition.
  assert.equal(resolve({ game: "sm5", scope: "competition", competition: "lb-cup" }), null);
  assert.equal(resolve({ competition: "nope" }, EMPTY, { competitionOnly: true }), null);
});

test("a bare hub URL reopens the last view", () => {
  const memory = applyMemoryPatch(EMPTY, { gameType: "sm5", scope: "social", center: "3-3" });
  const resolved = resolve({}, memory);
  assert.deepEqual(resolved?.filters, socialAt("3-3"));
  assert.equal(resolved?.fromMemory, true);
});

test("a bare detail URL shows every game", () => {
  assert.deepEqual(resolve({}, null)?.filters, ALL_GAMES);
  assert.deepEqual(resolve({ game: "lb" }, null)?.filters, { ...ALL_GAMES, gameType: "lb" });
});

test("a remembered competition or center that is gone is forgotten, not a 404", () => {
  let memory = applyMemoryPatch(EMPTY, { gameType: "sm5", scope: "social", center: "9-9" });
  assert.deepEqual(resolve({}, memory)?.filters, socialAt(null));
  memory = applyMemoryPatch(memory, { gameType: "sm5", scope: "competition", competition: "gone" });
  assert.deepEqual(resolve({}, memory)?.filters, event("newest"));
});

test("a default is shown but not remembered", () => {
  const generic = resolve({ scope: "competition" });
  assert.equal(generic?.filters.competition, "newest");
  assert.equal(generic?.remember.competition, undefined);

  const standings = resolve({}, EMPTY, { competitionOnly: true });
  assert.equal(standings?.filters.competition, "newest");
  assert.equal(standings?.remember.competition, undefined);
  assert.equal(standings?.fromMemory, false);
});

test("viewing a Laserball event leaves the SM5 competition alone", () => {
  let memory = applyMemoryPatch(EMPTY, {
    gameType: "sm5",
    scope: "competition",
    competition: "older",
  });
  const viewed = resolve({ competition: "lb-cup" }, memory, { competitionOnly: true });
  assert.equal(viewed?.filters.gameType, "lb");
  memory = applyMemoryPatch(memory, viewed!.remember);
  assert.equal(memory.lb.lastCompetition, "lb-cup");
  assert.equal(memory.sm5.lastCompetition, "older");
  // Standings reopens what was last viewed; all-star is SM5 only.
  const standings = resolve({}, memory, { competitionOnly: true });
  assert.equal(standings?.filters.competition, "lb-cup");
  const allStar = resolve({}, memory, { competitionOnly: true, gameType: "sm5" });
  assert.equal(allStar?.filters.competition, "older");
});

test("choosing All Competitions doesn't strand the pages that need a specific one", () => {
  let memory = applyMemoryPatch(EMPTY, {
    gameType: "sm5",
    scope: "competition",
    competition: "older",
  });
  memory = applyMemoryPatch(memory, { gameType: "sm5", scope: "competition", competition: null });
  assert.deepEqual(resolve({}, memory)?.filters, event(null));
  assert.equal(
    resolve({}, memory, { competitionOnly: true, gameType: "sm5" })?.filters.competition,
    "older",
  );
  assert.equal(
    resolve({ competition: "all" }, EMPTY, { competitionOnly: true })?.filters.competition,
    "newest",
  );
});

test("viewing a nightly keeps the remembered competition for later", () => {
  let memory = applyMemoryPatch(EMPTY, {
    gameType: "sm5",
    scope: "competition",
    competition: "older",
  });
  memory = applyMemoryPatch(memory, { gameType: "sm5", scope: "social", center: "3-3" });
  const view = resolve({}, memory)!.filters;
  assert.deepEqual(changeScope(view, "competition", memory, competitions, centers), event("older"));
  assert.deepEqual(
    changeScope(event("older"), "social", memory, competitions, centers),
    socialAt("3-3"),
  );
});

test("switching between social and all keeps the center and dates", () => {
  const view = { ...socialAt("3-3"), dateFrom: "2026-01-01" };
  assert.deepEqual(changeScope(view, "all", EMPTY, competitions, centers), {
    ...view,
    scope: "all",
  });
});

test("the memory survives its cookie and ignores garbage", () => {
  const memory = applyMemoryPatch(EMPTY, { gameType: "lb", scope: "social", center: null });
  assert.deepEqual(parseFilterMemory(JSON.stringify(memory)), memory);
  for (const bad of ["", "{", "null", "[]", '"x"', '{"sm5":7,"gameType":"x","lb":{"scope":1}}']) {
    assert.deepEqual(parseFilterMemory(bad), EMPTY);
  }
});
