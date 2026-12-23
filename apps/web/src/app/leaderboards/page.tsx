// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { Suspense } from "react";
import { MvpModelNotice } from "@/components/mvp/MvpModelNotice";
import { resolveMvpModel } from "@/lib/mvp-model";
import { LeaderboardsContent } from "@/components/competitions/LeaderboardsContent";
import { LeaderboardsSkeleton } from "@/components/competitions/LeaderboardsSkeleton";
import { FilterBar } from "@/components/filters/FilterBar";
import { GameTypeToggle } from "@/components/filters/GameTypeToggle";
import { ScopeExtraToggles } from "@/components/filters/ScopeExtraToggles";
import { LbLeaderboardsContent } from "@/components/laserball/LbLeaderboardsContent";
import { hasMatchStructure } from "@lfstats/db";
import { filterKey, resolveFilterContext, toGameScopeFilter } from "@/lib/filter-context";
import type { FilterSearchParams } from "@/lib/filter-state";
import { HubFilters } from "@/components/filters/HubFilters";

export const metadata: Metadata = { title: "Leaderboards" };

export default async function LeaderboardsPage({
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

  // Same loser-board stats for every scope. pool/finals/mercs only apply when a
  // specific competition is selected (they depend on the round structure).
  const showPool = sp.pool !== "0";
  const showFinals = sp.finals === "1";
  const showMercs = sp.mercs === "1";
  const options = { showPool, showFinals, showMercs };
  const scopeFilter = toGameScopeFilter(ctx);
  const specificCompetition =
    gameType === "sm5" && scope === "competition" && ctx.competition !== null;

  const contentKey = [filterKey(ctx.filters), showPool, showFinals, showMercs].join("|");

  return (
    <HubFilters ctx={ctx}>
      <div className="p-6 space-y-6">
        <div className="space-y-4">
          <h1 className="text-2xl font-bold">Leader (Loser) Boards</h1>
          <div className="flex items-center gap-3 flex-wrap">
            <GameTypeToggle filters={ctx.filters} />
            <FilterBar
              basePath="/leaderboards"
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
          <Suspense key={contentKey} fallback={<LeaderboardsSkeleton />}>
            <LbLeaderboardsContent scopeFilter={scopeFilter} />
          </Suspense>
        ) : (
          <>
            {/* Rounds/finals/mercs are match-structure concepts; only a team competition has them. */}
            {specificCompetition &&
              ctx.competition &&
              hasMatchStructure(ctx.competition.format) && (
                <ScopeExtraToggles
                  basePath="/leaderboards"
                  competitionSlug={ctx.competition.slug}
                  showPool={showPool}
                  showFinals={showFinals}
                  showMercs={showMercs}
                />
              )}

            <MvpModelNotice model={mvpModel} />
            <Suspense key={contentKey + mvpModel?.version} fallback={<LeaderboardsSkeleton />}>
              <LeaderboardsContent
                scopeFilter={scopeFilter}
                options={options}
                mvpModel={mvpModel}
              />
            </Suspense>
          </>
        )}
      </div>
    </HubFilters>
  );
}
