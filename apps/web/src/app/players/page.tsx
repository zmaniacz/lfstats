// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { Suspense } from "react";
import { MvpModelNotice } from "@/components/mvp/MvpModelNotice";
import { resolveMvpModel } from "@/lib/mvp-model";
import { FilterBar } from "@/components/filters/FilterBar";
import { GameTypeToggle } from "@/components/filters/GameTypeToggle";
import { ScopeExtraToggles } from "@/components/filters/ScopeExtraToggles";
import { MinGamesProvider } from "@/components/players/MinGamesContext";
import { PlayersContent } from "@/components/players/PlayersContent";
import { PlayersSkeleton } from "@/components/players/PlayersSkeleton";
import { LbPlayersContent } from "@/components/laserball/LbPlayersContent";
import { hasMatchStructure } from "@lfstats/db";
import { filterKey, resolveFilterContext, toGameScopeFilter } from "@/lib/filter-context";
import type { FilterSearchParams } from "@/lib/filter-state";
import { HubFilters } from "@/components/filters/HubFilters";

export const metadata: Metadata = { title: "Players" };

export default async function PlayersPage({
  searchParams,
}: {
  searchParams: Promise<
    FilterSearchParams & {
      mvp?: string | string[];
      pool?: string;
      finals?: string;
      mercs?: string;
    }
  >;
}) {
  const sp = await searchParams;
  const mvpModel = await resolveMvpModel(sp.mvp);
  const ctx = await resolveFilterContext(sp, { page: "hub" });
  const { gameType, scope } = ctx.filters;

  const specificCompetition = scope === "competition" && ctx.competition !== null;
  const useCompetitionView = gameType === "sm5" && specificCompetition;

  const showPool = sp.pool !== "0";
  const showFinals = sp.finals === "1";
  const showMercs = sp.mercs === "1";
  const options = { showPool, showFinals, showMercs };

  const contentKey = [filterKey(ctx.filters), showPool, showFinals, showMercs].join("|");

  return (
    <HubFilters ctx={ctx}>
      <div className="p-6 space-y-6">
        <div className="space-y-4">
          <h1 className="text-2xl font-bold">Players</h1>
          <div className="flex items-center gap-3 flex-wrap">
            <GameTypeToggle filters={ctx.filters} />
            <FilterBar
              basePath="/players"
              filters={ctx.filters}
              centers={ctx.centers}
              competitions={ctx.competitions}
              extras={{
                pool: sp.pool,
                finals: sp.finals,
                mercs: sp.mercs,
              }}
            />
          </div>
        </div>

        {gameType === "lb" ? (
          // One competition is a small sample, so no minimum, as for SM5.
          <MinGamesProvider enabled={!specificCompetition}>
            <Suspense key={contentKey} fallback={<PlayersSkeleton tables={1} />}>
              <LbPlayersContent scopeFilter={toGameScopeFilter(ctx)} />
            </Suspense>
          </MinGamesProvider>
        ) : (
          <MinGamesProvider enabled={!useCompetitionView}>
            {/* Rounds/finals/mercs are match-structure concepts; only a team competition has them. */}
            {useCompetitionView && ctx.competition && hasMatchStructure(ctx.competition.format) && (
              <ScopeExtraToggles
                basePath="/players"
                competitionSlug={ctx.competition.slug}
                showPool={showPool}
                showFinals={showFinals}
                showMercs={showMercs}
              />
            )}

            <MvpModelNotice model={mvpModel} />
            <Suspense key={contentKey + mvpModel?.version} fallback={<PlayersSkeleton />}>
              <PlayersContent
                options={options}
                scopeFilter={toGameScopeFilter(ctx)}
                mvpModel={mvpModel}
              />
            </Suspense>
          </MinGamesProvider>
        )}
      </div>
    </HubFilters>
  );
}
