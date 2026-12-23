// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { Suspense } from "react";
import { MvpModelNotice } from "@/components/mvp/MvpModelNotice";
import { resolveMvpModel } from "@/lib/mvp-model";
import { DateFilter } from "@/components/nightly/DateFilter";
import { FilterBar } from "@/components/filters/FilterBar";
import { HubFilters } from "@/components/filters/HubFilters";
import { NightlyContent } from "@/components/nightly/NightlyContent";
import { NightlySkeleton } from "@/components/nightly/NightlySkeleton";
import { getCenterBySlug, getGameDatesForCenter, getMostRecentSocialCenterSlug } from "@lfstats/db";
import { resolveNightlyCenter } from "@/lib/filter-context";

export const metadata: Metadata = { title: "Nightly Stats" };

export default async function NightlyPage({
  searchParams,
}: {
  searchParams: Promise<{ center?: string; date?: string; mvp?: string | string[] }>;
}) {
  const { center: centerSlugParam, date, mvp } = await searchParams;
  const mvpModel = await resolveMvpModel(mvp);
  // Async server component: renders once per request, so there are no re-renders for an
  // impure call to destabilise.
  // eslint-disable-next-line react/purity
  const today = new Date().toISOString().split("T")[0];

  const { centers, centerSlug, ...hub } = await resolveNightlyCenter(
    { center: centerSlugParam, date },
    "sm5",
    getMostRecentSocialCenterSlug,
  );

  if (!centerSlug) {
    return (
      <HubFilters ctx={hub}>
        <div className="p-6 space-y-6">
          <div className="flex flex-col gap-3">
            <h1 className="text-2xl font-bold">Nightly Stats</h1>
            <div className="flex items-center gap-2">
              <FilterBar
                basePath="/nightly"
                mode="social-only"
                filters={hub.filters}
                centers={centers}
                competitions={[]}
              />
            </div>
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
            <h1 className="text-2xl font-bold">Nightly Stats</h1>
            <div className="flex items-center gap-2">
              <FilterBar
                basePath="/nightly"
                mode="social-only"
                filters={hub.filters}
                centers={centers}
                competitions={[]}
              />
            </div>
          </div>
          <p className="text-muted-foreground">Center not found.</p>
        </div>
      </HubFilters>
    );
  }

  const gameDates = await getGameDatesForCenter(center.id);
  const selectedDate = date ?? gameDates[0] ?? today;

  const contentKey = [centerSlug, selectedDate, mvpModel?.version].join("|");

  return (
    <HubFilters ctx={hub}>
      <div className="p-6 space-y-6">
        <div className="flex flex-col gap-3">
          <h1 className="text-2xl font-bold">Nightly Stats</h1>
          <div className="flex items-center gap-2">
            <FilterBar
              basePath="/nightly"
              mode="social-only"
              filters={hub.filters}
              centers={centers}
              competitions={[]}
            >
              <DateFilter selected={selectedDate} gameDates={gameDates} centerSlug={centerSlug} />
            </FilterBar>
          </div>
        </div>

        <MvpModelNotice model={mvpModel} />
        <Suspense key={contentKey} fallback={<NightlySkeleton />}>
          <NightlyContent centerId={center.id} selectedDate={selectedDate} mvpModel={mvpModel} />
        </Suspense>
      </div>
    </HubFilters>
  );
}
