// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { Suspense } from "react";
import { MvpModelNotice } from "@/components/mvp/MvpModelNotice";
import { resolveMvpModel } from "@/lib/mvp-model";
import { HubFilters } from "@/components/filters/HubFilters";
import { FilterBar } from "@/components/filters/FilterBar";
import { ScopeExtraToggles } from "@/components/filters/ScopeExtraToggles";
import { AllStarContent } from "@/components/competitions/AllStarContent";
import { AllStarSkeleton } from "@/components/competitions/AllStarSkeleton";
import { hasMatchStructure } from "@lfstats/db";
import { resolveFilterContext } from "@/lib/filter-context";

export const metadata: Metadata = { title: "All-Star Rankings" };

export default async function AllStarPage({
  searchParams,
}: {
  searchParams: Promise<{
    mvp?: string | string[];
    game?: string;
    scope?: string;
    competition?: string;
    pool?: string;
    finals?: string;
    mercs?: string;
  }>;
}) {
  const sp = await searchParams;
  const mvpModel = await resolveMvpModel(sp.mvp);

  const showPool = sp.pool !== "0";
  const showFinals = sp.finals === "1";
  const showMercs = sp.mercs === "1";

  const ctx = await resolveFilterContext(sp, {
    page: "hub",
    gameType: "sm5",
    competitionOnly: true,
  });

  if (ctx.competitions.length === 0 || !ctx.competition) {
    return (
      <div className="p-6 space-y-4">
        <h2 className="text-xl font-semibold">All-Star Rankings</h2>
        <p className="text-muted-foreground text-sm">No competitive competitions found.</p>
      </div>
    );
  }

  const activeComp = ctx.competition;
  const options = { showPool, showFinals, showMercs };

  const contentKey = [activeComp.slug, showPool, showFinals, showMercs, mvpModel?.version].join(
    "|",
  );

  return (
    <HubFilters ctx={ctx}>
      <div className="p-6 space-y-6">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <h2 className="text-xl font-semibold">All-Star Rankings</h2>
          <FilterBar
            basePath="/all-star"
            mode="competition-only"
            filters={ctx.filters}
            centers={ctx.centers}
            competitions={ctx.competitions}
          />
        </div>

        {/* Rounds/finals/mercs are all match-structure concepts; only a team competition has them. */}
        {hasMatchStructure(activeComp.format) && (
          <ScopeExtraToggles
            basePath="/all-star"
            competitionSlug={activeComp.slug}
            showPool={showPool}
            showFinals={showFinals}
            showMercs={showMercs}
          />
        )}

        <MvpModelNotice model={mvpModel} />
        <Suspense key={contentKey} fallback={<AllStarSkeleton />}>
          <AllStarContent
            mvpModel={mvpModel}
            competitionId={activeComp.id}
            options={options}
            format={activeComp.format}
          />
        </Suspense>
      </div>
    </HubFilters>
  );
}
