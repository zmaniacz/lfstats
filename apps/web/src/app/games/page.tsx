// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { Suspense } from "react";
import { FilterBar } from "@/components/filters/FilterBar";
import { GameTypeToggle } from "@/components/filters/GameTypeToggle";
import { GamesContent } from "@/components/games/GamesContent";
import { GamesTableSkeleton } from "@/components/games/GamesTableSkeleton";
import { LaserballGamesContent } from "@/components/laserball/LaserballGamesContent";
import { filterKey, resolveFilterContext } from "@/lib/filter-context";
import type { FilterSearchParams } from "@/lib/filter-state";
import { HubFilters } from "@/components/filters/HubFilters";

export const metadata: Metadata = { title: "Games" };

export default async function GamesPage({
  searchParams,
}: {
  searchParams: Promise<FilterSearchParams>;
}) {
  const sp = await searchParams;
  const ctx = await resolveFilterContext(sp, { page: "hub" });
  const { gameType, scope } = ctx.filters;

  // Specific competition selected → use the match-aware competition games view. Laserball
  // decides this itself (LaserballGamesContent shows the competition's matches).
  const useCompetitionView =
    gameType === "sm5" && scope === "competition" && ctx.competition !== null;

  const contentKey = filterKey(ctx.filters);

  return (
    <HubFilters ctx={ctx}>
      <div className="p-6 space-y-4">
        <div className="space-y-4">
          <h1 className="text-2xl font-bold">Games</h1>
          <div className="flex items-center gap-3 flex-wrap">
            <GameTypeToggle filters={ctx.filters} />
            <FilterBar
              basePath="/games"
              filters={ctx.filters}
              centers={ctx.centers}
              competitions={ctx.competitions}
            />
          </div>
        </div>

        <Suspense key={contentKey} fallback={<GamesTableSkeleton />}>
          {gameType === "lb" ? (
            <LaserballGamesContent ctx={ctx} />
          ) : (
            <GamesContent ctx={ctx} useCompetitionView={useCompetitionView} />
          )}
        </Suspense>
      </div>
    </HubFilters>
  );
}
