// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { MvpModelNotice } from "@/components/mvp/MvpModelNotice";
import { resolveMvpModel } from "@/lib/mvp-model";
import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import {
  getCenterBySlug,
  getCenterGameCount,
  getCenterWinsByColor,
  getCenterMvpBoxPlot,
  getCenterMvpComponents,
} from "@lfstats/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { WinsByColorChart } from "@/components/centers/WinsByColorChart";
import { MvpBoxPlotChart } from "@/components/centers/MvpBoxPlotChart";
import { MvpComponentsChart } from "@/components/centers/MvpComponentsChart";
import { FilterBar } from "@/components/filters/FilterBar";
import { GameTypeToggle } from "@/components/filters/GameTypeToggle";
import { LbCenterDetailContent } from "@/components/laserball/LbCenterDetailContent";
import { resolveFilterContext, toGameScopeFilter } from "@/lib/filter-context";
import type { FilterSearchParams } from "@/lib/filter-state";
import { ViewFiltersProvider } from "@/components/filters/ViewFiltersProvider";

const getCenter = cache(getCenterBySlug);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const centerDetail = await getCenter(slug);
  if (!centerDetail) return { title: "Center Not Found" };

  return { title: centerDetail.name };
}

export default async function CenterDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<FilterSearchParams & { mvp?: string | string[] }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const mvpModel = await resolveMvpModel(sp.mvp);

  const centerDetail = await getCenter(slug);
  if (!centerDetail) notFound();

  const ctx = await resolveFilterContext({ ...sp, center: undefined }, { page: "detail" });
  const { gameType } = ctx.filters;
  // Links off this page stay at this center.
  const linkFilters =
    ctx.filters.scope === "competition"
      ? ctx.filters
      : { ...ctx.filters, center: centerDetail.slug };

  // Center is fixed to this page's center (any ?center= is ignored), so the scope filter
  // never carries a centerId — every query below ANDs its own eq(game.centerId, id) instead.
  const scopeFilter = toGameScopeFilter(ctx);

  const filterBar = (
    <div className="flex items-center gap-3 flex-wrap">
      <GameTypeToggle filters={ctx.filters} />
      <FilterBar
        basePath={`/centers/${slug}`}
        mode="center-detail"
        filters={ctx.filters}
        centers={ctx.centers}
        competitions={ctx.competitions}
      />
    </div>
  );

  const header = (
    <div className="space-y-1">
      <h1 className="text-2xl font-bold">{centerDetail.name}</h1>
      <div className="text-sm text-muted-foreground space-y-0.5">
        {centerDetail.city && (
          <p>
            {centerDetail.city}
            {centerDetail.countryName ? `, ${centerDetail.countryName}` : ""}
          </p>
        )}
      </div>
    </div>
  );

  if (gameType === "lb") {
    return (
      <div className="p-6 space-y-6">
        <div className="space-y-4">
          {header}
          {filterBar}
        </div>
        <ViewFiltersProvider filters={linkFilters}>
          <LbCenterDetailContent centerId={centerDetail.id} scopeFilter={scopeFilter} />
        </ViewFiltersProvider>
      </div>
    );
  }

  const [gameCount, winsByColor, mvpBoxPlot, mvpComponents] = await Promise.all([
    getCenterGameCount(centerDetail.id, scopeFilter),
    getCenterWinsByColor(centerDetail.id, scopeFilter),
    getCenterMvpBoxPlot(centerDetail.id, scopeFilter, mvpModel),
    getCenterMvpComponents(centerDetail.id, scopeFilter, mvpModel),
  ]);

  return (
    <div className="p-6 space-y-6">
      <div className="space-y-4">
        {header}
        {filterBar}
        <MvpModelNotice model={mvpModel} />
        <p className="text-sm text-muted-foreground">{gameCount.toLocaleString("en-US")} games</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Wins by Team Color</CardTitle>
          </CardHeader>
          <CardContent>
            <WinsByColorChart data={winsByColor} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>MVP Distribution by Position</CardTitle>
          </CardHeader>
          <CardContent>
            <MvpBoxPlotChart data={mvpBoxPlot} />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Average MVP Composition by Position</CardTitle>
        </CardHeader>
        <CardContent>
          <MvpComponentsChart data={mvpComponents} />
        </CardContent>
      </Card>
    </div>
  );
}
