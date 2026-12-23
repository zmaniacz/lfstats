// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { cache } from "react";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import {
  getCenterList,
  getCompetitiveCompetitions,
  getGameFilterContext,
  type CenterListItem,
  type CompetitiveCompetitionSummary,
  type GameScopeFilter,
} from "@lfstats/db";
import {
  ALL_GAMES,
  FILTER_MEMORY_COOKIE,
  parseFilterMemory,
  resolveFilters,
  type FilterGameType,
  type FilterMemory,
  type FilterMemoryPatch,
  type FilterSearchParams,
  type ViewFilters,
} from "./filter-state";

/** Resolved filter state plus the option lists the FilterBar needs to render. */
export type FilterContext = {
  /** The view as slugs: what URLs, links and the FilterBar use. */
  filters: ViewFilters;
  /** Selected center, or null for "all centers". */
  center: CenterListItem | null;
  /** Selected competition, or null for "all competitions". */
  competition: CompetitiveCompetitionSummary | null;
  centers: CenterListItem[];
  /** The competitions this page can pick from. */
  competitions: CompetitiveCompetitionSummary[];
  /** For <RememberFilters>, on hub pages only. */
  remember: FilterMemoryPatch;
  fromMemory: boolean;
};

export type ResolveFilterContextOptions = {
  /**
   * "hub": a page the sidebar opens; a bare URL reopens the last view.
   * "detail": a player, center, … page; a bare URL shows every game.
   */
  page: "hub" | "detail";
  /** Fixes the game type on a page that shows only one. */
  gameType?: FilterGameType;
  /**
   * The page always shows one specific competition. Without a `gameType` it picks from both
   * game types, and the selected competition decides which one the page is (standings).
   */
  competitionOnly?: boolean;
};

/** The remembered last hub view. */
export async function readFilterMemory(): Promise<FilterMemory> {
  const cookieStore = await cookies();
  return parseFilterMemory(cookieStore.get(FILTER_MEMORY_COOKIE)?.value);
}

const getAllCompetitions = cache(() => getCompetitiveCompetitions("all"));

/**
 * Resolves what a page shows from its URL (and, for a bare hub URL, the memory). 404s when the
 * URL names a center, competition, scope, game type or date that doesn't exist.
 */
export async function resolveFilterContext(
  searchParams: FilterSearchParams,
  options: ResolveFilterContextOptions,
): Promise<FilterContext> {
  const [centers, allCompetitions, memory] = await Promise.all([
    getCenterList(),
    getAllCompetitions(),
    options.page === "hub" ? readFilterMemory() : null,
  ]);

  const resolved = resolveFilters({
    searchParams,
    memory,
    gameType: options.gameType,
    competitionOnly: options.competitionOnly,
    centers,
    competitions: allCompetitions,
  });
  if (!resolved) notFound();

  const { filters } = resolved;
  const listedGameType = options.competitionOnly ? options.gameType : filters.gameType;
  return {
    ...resolved,
    center: centers.find((c) => c.slug === filters.center) ?? null,
    competition: allCompetitions.find((c) => c.slug === filters.competition) ?? null,
    centers,
    competitions: allCompetitions.filter((c) => !listedGameType || c.gameType === listedGameType),
  };
}

/**
 * The center a nightly page opens on: the URL's, else (for a bare URL) the last one looked at,
 * else the one that played most recently. The page itself reports an unknown center.
 */
export async function resolveNightlyCenter(
  searchParams: { center?: string; date?: string },
  gameType: FilterGameType,
  getMostRecentCenterSlug: () => Promise<string | null>,
): Promise<
  Pick<FilterContext, "filters" | "remember" | "fromMemory" | "centers"> & {
    centerSlug: string | null;
  }
> {
  const [centers, memory] = await Promise.all([getCenterList(), readFilterMemory()]);
  const isBare = !searchParams.center && !searchParams.date;
  const remembered = isBare
    ? centers.find((c) => c.slug === memory[gameType].lastCenter)?.slug
    : undefined;
  const chosen = searchParams.center || remembered;
  const centerSlug = chosen ?? (await getMostRecentCenterSlug());
  const exists = (slug: string | null) => centers.some((c) => c.slug === slug);
  return {
    centers,
    centerSlug,
    filters: {
      ...ALL_GAMES,
      gameType,
      scope: "social",
      center: exists(centerSlug) ? centerSlug : null,
    },
    remember: {
      gameType,
      scope: "social",
      // Neither a default nor a center that doesn't exist is worth remembering.
      center: chosen && exists(chosen) ? chosen : undefined,
    },
    fromMemory: remembered !== undefined,
  };
}

/** Adapts a resolved FilterContext into the db-layer GameScopeFilter. */
export function toGameScopeFilter(ctx: FilterContext): GameScopeFilter {
  const { scope, dateFrom, dateTo } = ctx.filters;
  if (scope === "competition") {
    return ctx.competition
      ? {
          scope,
          competitionId: ctx.competition.id,
          format: ctx.competition.format,
        }
      : { scope };
  }
  return {
    scope,
    ...(ctx.center && { centerId: ctx.center.id }),
    ...(dateFrom && { dateFrom }),
    ...(dateTo && { dateTo }),
  };
}

/** Identifies a view, for Suspense keys. */
export function filterKey(filters: ViewFilters): string {
  return JSON.stringify(filters);
}

/**
 * The context a competition gives its pages' links. One with no public pages (preshow, or not
 * competitive) can't be linked to, so its links fall back to every competition.
 */
export async function competitionViewFilters(
  competitionSlug: string,
  gameType: FilterGameType,
): Promise<ViewFilters> {
  const competitions = await getAllCompetitions();
  const listed = competitions.some((c) => c.slug === competitionSlug && c.gameType === gameType);
  return {
    ...ALL_GAMES,
    gameType,
    scope: "competition",
    competition: listed ? competitionSlug : null,
  };
}

/** The context a game gives its page's links: its competition, or its center's social games. */
export async function gameViewFilters(
  gameId: string,
  gameType: FilterGameType,
): Promise<ViewFilters> {
  const context = await getGameFilterContext(gameId);
  if (!context) return { ...ALL_GAMES, gameType };
  if (context.competitionSlug) return competitionViewFilters(context.competitionSlug, gameType);
  return { ...ALL_GAMES, gameType, scope: "social", center: context.centerSlug };
}
