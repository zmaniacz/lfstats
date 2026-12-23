// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

/**
 * The cross-page filter state: what a view shows, how a URL spells it, and what the sidebar
 * remembers. See "Cross-Page Filter State" in apps/web/CLAUDE.md for the rules.
 *
 * Pure and isomorphic: server components, client components and tests all import it.
 */

/** Game types display fully separately and are remembered separately. */
export type FilterGameType = "sm5" | "lb";

export type Scope = "social" | "competition" | "all";

/** URL and picker value meaning "no specific center/competition". */
export const ALL_VALUE = "all";

/** Everything that decides which games a view covers. */
export type ViewFilters = {
  gameType: FilterGameType;
  scope: Scope;
  /** Center slug, or null for every center. Always null in competition scope. */
  center: string | null;
  /** Competition slug, or null for every competition. Always null outside competition scope. */
  competition: string | null;
  /** YYYY-MM-DD, or null for no bound. Always null in competition scope. */
  dateFrom: string | null;
  dateTo: string | null;
};

/** What a link shows when nothing gives it a context. */
export const ALL_GAMES: ViewFilters = {
  gameType: "sm5",
  scope: "all",
  center: null,
  competition: null,
  dateFrom: null,
  dateTo: null,
};

export function isScope(value: unknown): value is Scope {
  return value === "social" || value === "competition" || value === "all";
}

export function isGameType(value: unknown): value is FilterGameType {
  return value === "sm5" || value === "lb";
}

/** A real calendar date as YYYY-MM-DD: anything else would fail as a Postgres `::date`. */
export function isDateParam(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

type RawParam = string | string[] | undefined;

export type FilterSearchParams = {
  game?: RawParam;
  scope?: RawParam;
  center?: RawParam;
  competition?: RawParam;
  from?: RawParam;
  to?: RawParam;
};

export const FILTER_PARAMS = ["game", "scope", "center", "competition", "from", "to"] as const;

/** The first non-empty value of a param. */
export function firstParam(value: RawParam): string | undefined {
  return (Array.isArray(value) ? value[0] : value) || undefined;
}

/**
 * The params that spell out a view. Nothing is left implicit: "every center" is `center=all`,
 * so the same link always means the same thing.
 */
export function filterParams(filters: ViewFilters): URLSearchParams {
  const params = new URLSearchParams({ game: filters.gameType, scope: filters.scope });
  if (filters.scope === "competition") {
    params.set("competition", filters.competition ?? ALL_VALUE);
    return params;
  }
  params.set("center", filters.center ?? ALL_VALUE);
  if (filters.dateFrom) params.set("from", filters.dateFrom);
  if (filters.dateTo) params.set("to", filters.dateTo);
  return params;
}

/** A page URL carrying the filters plus any page-specific params (empty ones are dropped). */
export function buildFilterUrl(
  basePath: string,
  filters: ViewFilters,
  extras?: Record<string, string | null | undefined>,
): string {
  const params = filterParams(filters);
  for (const [key, value] of Object.entries(extras ?? {})) {
    if (value) params.set(key, value);
  }
  return `${basePath}?${params.toString()}`;
}

/** The profile route segment carries the IPL id without its leading '#'. */
export function playerPath(iplId: string): string {
  return `/players/${encodeURIComponent(iplId.replace(/^#/, ""))}`;
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

export const FILTER_MEMORY_COOKIE = "filterMemory";

type GameTypeMemory = {
  scope?: Scope;
  /** Last center choice; null = every center, undefined = never chosen. */
  center?: string | null;
  /** Last competition choice; null = every competition, undefined = never chosen. */
  competition?: string | null;
  /** Last specific ones, for pages that can't show "all" (nightly, standings, all-star). */
  lastCenter?: string;
  lastCompetition?: string;
};

/** The last hub view, which bare sidebar links reopen. One cookie, so it can't half-update. */
export type FilterMemory = {
  gameType?: FilterGameType;
  sm5: GameTypeMemory;
  lb: GameTypeMemory;
};

/**
 * What viewing a page adds to the memory. `undefined` leaves the remembered value alone: a page
 * passes it for a dimension it doesn't use, or one it filled with a default nobody chose.
 */
export type FilterMemoryPatch = {
  gameType: FilterGameType;
  scope: Scope;
  center?: string | null;
  competition?: string | null;
};

export function applyMemoryPatch(memory: FilterMemory, patch: FilterMemoryPatch): FilterMemory {
  const next: GameTypeMemory = { ...memory[patch.gameType], scope: patch.scope };
  if (patch.center !== undefined) {
    next.center = patch.center;
    if (patch.center) next.lastCenter = patch.center;
  }
  if (patch.competition !== undefined) {
    next.competition = patch.competition;
    if (patch.competition) next.lastCompetition = patch.competition;
  }
  return { ...memory, gameType: patch.gameType, [patch.gameType]: next };
}

function parseGameTypeMemory(raw: unknown): GameTypeMemory {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const memory: GameTypeMemory = {};
  if (isScope(r.scope)) memory.scope = r.scope;
  if (typeof r.center === "string" || r.center === null) memory.center = r.center;
  if (typeof r.competition === "string" || r.competition === null) {
    memory.competition = r.competition;
  }
  if (typeof r.lastCenter === "string") memory.lastCenter = r.lastCenter;
  if (typeof r.lastCompetition === "string") memory.lastCompetition = r.lastCompetition;
  return memory;
}

/** Reads the (URL-decoded) cookie value. Anything malformed is simply not remembered. */
export function parseFilterMemory(value: string | undefined | null): FilterMemory {
  let raw: unknown = null;
  try {
    raw = value ? JSON.parse(value) : null;
  } catch {
    // Fall through to an empty memory.
  }
  if (!raw || typeof raw !== "object") return { sm5: {}, lb: {} };
  const r = raw as Record<string, unknown>;
  return {
    ...(isGameType(r.gameType) && { gameType: r.gameType }),
    sm5: parseGameTypeMemory(r.sm5),
    lb: parseGameTypeMemory(r.lb),
  };
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

export type ResolveFiltersInput = {
  searchParams: FilterSearchParams;
  /** The sidebar memory, or null on a detail page, where a bare link means every game. */
  memory: FilterMemory | null;
  /** Fixes the game type on a page that shows only one. */
  gameType?: FilterGameType;
  /** A page that always shows one specific competition (standings, all-star). */
  competitionOnly?: boolean;
  centers: readonly { slug: string }[];
  /** Newest first. May list both game types; only the resolved one's are selectable. */
  competitions: readonly { slug: string; gameType: FilterGameType }[];
};

export type ResolvedFilters = {
  filters: ViewFilters;
  /** What viewing this page should remember. */
  remember: FilterMemoryPatch;
  /** True when the URL was bare and the memory supplied every choice shown. */
  fromMemory: boolean;
};

/**
 * Decides what a page shows. A URL with any filter param is the whole answer and the memory is
 * ignored; only a bare URL consults it. Returns null when the URL names something that doesn't
 * exist, which the caller turns into a 404 rather than quietly showing something else.
 */
export function resolveFilters(input: ResolveFiltersInput): ResolvedFilters | null {
  const { searchParams, centers, competitions, competitionOnly = false } = input;
  const param = (name: keyof FilterSearchParams) => firstParam(searchParams[name]);

  const explicit = FILTER_PARAMS.some((name) => param(name) !== undefined);
  const memory = explicit ? null : input.memory;
  const gameParam = param("game");
  const scopeParam = param("scope");
  const competitionParam = param("competition");

  if (gameParam && !isGameType(gameParam)) return null;
  if (scopeParam && !isScope(scopeParam)) return null;

  if (competitionOnly) {
    const selectable = competitions.filter((c) => !input.gameType || c.gameType === input.gameType);
    const find = (slug: string | undefined) => selectable.find((c) => c.slug === slug);

    let found = undefined as (typeof selectable)[number] | undefined;
    if (competitionParam && competitionParam !== ALL_VALUE) {
      found = find(competitionParam);
      if (!found) return null;
    } else if (memory) {
      const first = input.gameType ?? memory.gameType ?? "sm5";
      const second = first === "sm5" ? "lb" : "sm5";
      found = find(memory[first].lastCompetition) ?? find(memory[second].lastCompetition);
    }
    const chosen = found !== undefined;
    const shown = found ?? selectable[0];
    const gameType = shown?.gameType ?? input.gameType ?? "sm5";
    return {
      filters: {
        ...ALL_GAMES,
        gameType,
        scope: "competition",
        competition: shown?.slug ?? null,
      },
      remember: {
        gameType,
        scope: "competition",
        ...(chosen && { competition: shown?.slug }),
      },
      fromMemory: memory !== null && chosen,
    };
  }

  const gameType =
    input.gameType ?? (isGameType(gameParam) ? gameParam : memory?.gameType) ?? "sm5";
  const remembered = memory?.[gameType];
  // Almost all Laserball games are social, so its hub pages open there.
  const defaultScope: Scope = gameType === "lb" && input.memory ? "social" : "all";
  // `?competition=x` alone can only mean that competition.
  const impliedScope = competitionParam ? "competition" : undefined;
  const scope: Scope = isScope(scopeParam)
    ? scopeParam
    : (impliedScope ?? remembered?.scope ?? defaultScope);

  if (scope === "competition") {
    const selectable = competitions.filter((c) => c.gameType === gameType);
    const exists = (slug: string) => selectable.some((c) => c.slug === slug);

    let choice: string | null | undefined;
    if (competitionParam === ALL_VALUE) choice = null;
    else if (competitionParam) {
      if (!exists(competitionParam)) return null;
      choice = competitionParam;
    } else if (remembered?.competition !== undefined) {
      const slug = remembered.competition;
      // A remembered competition that has since been removed is just forgotten.
      if (slug === null || exists(slug)) choice = slug;
    }
    return {
      filters: {
        ...ALL_GAMES,
        gameType,
        scope,
        // Nothing chosen: open on the newest event rather than a mix of all of them.
        competition: choice === undefined ? (selectable[0]?.slug ?? null) : choice,
      },
      remember: { gameType, scope, competition: choice },
      fromMemory: remembered?.scope !== undefined && choice !== undefined,
    };
  }

  const exists = (slug: string) => centers.some((c) => c.slug === slug);
  const centerParam = param("center");
  let center: string | null = null;
  if (centerParam && centerParam !== ALL_VALUE) {
    if (!exists(centerParam)) return null;
    center = centerParam;
  } else if (remembered?.center && exists(remembered.center)) {
    center = remembered.center;
  }

  const dateFrom = param("from") ?? null;
  const dateTo = param("to") ?? null;
  for (const date of [dateFrom, dateTo]) {
    if (date && date !== ALL_VALUE && !isDateParam(date)) return null;
  }

  return {
    filters: {
      gameType,
      scope,
      center,
      competition: null,
      dateFrom: dateFrom === ALL_VALUE ? null : dateFrom,
      dateTo: dateTo === ALL_VALUE ? null : dateTo,
    },
    remember: { gameType, scope, center },
    fromMemory: remembered?.scope !== undefined,
  };
}

// ---------------------------------------------------------------------------
// Changing filters
// ---------------------------------------------------------------------------

/**
 * The view after switching scope. The dimension being switched to isn't in the current view, so
 * it comes from the memory: going Social → Competition reopens the last competition.
 */
export function changeScope(
  filters: ViewFilters,
  scope: Scope,
  memory: FilterMemory,
  competitions: readonly { slug: string }[],
  centers: readonly { slug: string }[],
): ViewFilters {
  const remembered = memory[filters.gameType];
  if (scope === "competition") {
    const slug = remembered.competition;
    const usable = slug === null || competitions.some((c) => c.slug === slug);
    return {
      ...ALL_GAMES,
      gameType: filters.gameType,
      scope,
      competition: slug !== undefined && usable ? slug : (competitions[0]?.slug ?? null),
    };
  }
  if (filters.scope !== "competition") return { ...filters, scope };
  const center = centers.find((c) => c.slug === remembered.center)?.slug ?? null;
  return { ...ALL_GAMES, gameType: filters.gameType, scope, center };
}
