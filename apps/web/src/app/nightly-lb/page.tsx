// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { Suspense } from "react";
import { DateFilter } from "@/components/nightly/DateFilter";
import { FilterBar } from "@/components/filters/FilterBar";
import { HubFilters } from "@/components/filters/HubFilters";
import { NightlyLbContent } from "@/components/laserball/NightlyLbContent";
import { NightlySkeleton } from "@/components/nightly/NightlySkeleton";
import { getCenterBySlug, getLbGameDatesForCenter, getMostRecentLbCenterSlug } from "@lfstats/db";
import { resolveNightlyCenter } from "@/lib/filter-context";

export const metadata: Metadata = { title: "Nightly Laserball" };

export default async function NightlyLbPage({
  searchParams,
}: {
  searchParams: Promise<{ center?: string; date?: string }>;
}) {
  const { center: centerSlugParam, date } = await searchParams;
  // Async server component: renders once per request, so there are no re-renders for an
  // impure call to destabilise.
  // eslint-disable-next-line react/purity
  const today = new Date().toISOString().split("T")[0];

  const { centers, centerSlug, ...hub } = await resolveNightlyCenter(
    { center: centerSlugParam, date },
    "lb",
    getMostRecentLbCenterSlug,
  );

  const filterBar = (
    <FilterBar
      basePath="/nightly-lb"
      mode="social-only"
      filters={hub.filters}
      centers={centers}
      competitions={[]}
    />
  );

  if (!centerSlug) {
    return (
      <HubFilters ctx={hub}>
        <div className="p-6 space-y-6">
          <div className="flex flex-col gap-3">
            <h1 className="text-2xl font-bold">Nightly Laserball</h1>
            <div className="flex items-center gap-2">{filterBar}</div>
          </div>
          <p className="text-muted-foreground">No game data available.</p>
        </div>
      </HubFilters>
    );
  }

  const center = await getCenterBySlug(centerSlug);
  if (!center) {
    return (
      <HubFilters ctx={hub}>
        <div className="p-6 space-y-6">
          <div className="flex flex-col gap-3">
            <h1 className="text-2xl font-bold">Nightly Laserball</h1>
            <div className="flex items-center gap-2">{filterBar}</div>
          </div>
          <p className="text-muted-foreground">Center not found.</p>
        </div>
      </HubFilters>
    );
  }

  const gameDates = await getLbGameDatesForCenter(center.id);
  const selectedDate = date ?? gameDates[0] ?? today;
  const contentKey = [centerSlug, selectedDate].join("|");

  return (
    <HubFilters ctx={hub}>
      <div className="p-6 space-y-6">
        <div className="flex flex-col gap-3">
          <h1 className="text-2xl font-bold">Nightly Laserball</h1>
          <div className="flex items-center gap-2">
            <FilterBar
              basePath="/nightly-lb"
              mode="social-only"
              filters={hub.filters}
              centers={centers}
              competitions={[]}
            >
              <DateFilter
                selected={selectedDate}
                gameDates={gameDates}
                centerSlug={centerSlug}
                basePath="/nightly-lb"
              />
            </FilterBar>
          </div>
        </div>

        <Suspense key={contentKey} fallback={<NightlySkeleton />}>
          <NightlyLbContent centerId={center.id} selectedDate={selectedDate} />
        </Suspense>
      </div>
    </HubFilters>
  );
}
