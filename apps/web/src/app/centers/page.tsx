// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { Suspense } from "react";
import { MvpModelNotice } from "@/components/mvp/MvpModelNotice";
import { resolveMvpModel } from "@/lib/mvp-model";
import { CenterLink } from "@/components/filters/ViewFiltersProvider";
import { getCenterList } from "@lfstats/db";
import { FilterBar } from "@/components/filters/FilterBar";
import { GameTypeToggle } from "@/components/filters/GameTypeToggle";
import { LbCentersContent } from "@/components/laserball/LbCentersContent";
import { filterKey, resolveFilterContext, toGameScopeFilter } from "@/lib/filter-context";
import type { FilterSearchParams } from "@/lib/filter-state";
import { HubFilters } from "@/components/filters/HubFilters";
import { CentersContent } from "@/components/centers/CentersContent";
import { CentersSkeleton } from "@/components/centers/CentersSkeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export const metadata: Metadata = { title: "Centers" };

export default async function CentersPage({
  searchParams,
}: {
  searchParams: Promise<
    FilterSearchParams & {
      mvp?: string | string[];
    }
  >;
}) {
  const sp = await searchParams;
  const mvpModel = await resolveMvpModel(sp.mvp);
  const ctx = await resolveFilterContext(sp, { page: "hub" });
  const { gameType } = ctx.filters;
  const scopeFilter = toGameScopeFilter(ctx);

  const centers = await getCenterList();

  const contentKey = filterKey(ctx.filters);

  return (
    <HubFilters ctx={ctx}>
      <div className="p-6 space-y-8">
        <div className="space-y-4">
          <h1 className="text-2xl font-bold">Centers</h1>
          <div className="flex items-center gap-3 flex-wrap">
            <GameTypeToggle filters={ctx.filters} />
            <FilterBar
              basePath="/centers"
              filters={ctx.filters}
              centers={ctx.centers}
              competitions={ctx.competitions}
            />
          </div>
        </div>

        {gameType === "lb" ? (
          <Suspense key={contentKey} fallback={<CentersSkeleton />}>
            <LbCentersContent scopeFilter={scopeFilter} />
          </Suspense>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Center</TableHead>
                  <TableHead className="text-right">Games</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {centers.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <CenterLink slug={c.slug} className="hover:underline font-medium">
                        {c.name}
                      </CenterLink>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {c.gameCount.toLocaleString("en-US")}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            <MvpModelNotice model={mvpModel} />
            <Suspense key={contentKey + mvpModel?.version} fallback={<CentersSkeleton />}>
              <CentersContent scopeFilter={scopeFilter} mvpModel={mvpModel} />
            </Suspense>
          </>
        )}
      </div>
    </HubFilters>
  );
}
