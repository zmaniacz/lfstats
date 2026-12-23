// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getPlayerByIplId, getPlayerHeadToHeadGames } from "@lfstats/db";
import { FilterBar } from "@/components/filters/FilterBar";
import { HeadToHeadGamesTable, HeadToHeadTotals } from "@/components/players/HeadToHeadGamesTable";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { resolveFilterContext, toGameScopeFilter } from "@/lib/filter-context";
import {
  H2H_POSITIONS,
  headToHeadParams,
  parseHeadToHeadFilter,
  type HeadToHeadSearchParams,
} from "@/lib/head-to-head";
import { buildFilterUrl, playerPath, type FilterSearchParams } from "@/lib/filter-state";
import { PlayerLink, ViewFiltersProvider } from "@/components/filters/ViewFiltersProvider";
import { POSITIONS } from "@/lib/positions";

const getPlayer = cache(getPlayerByIplId);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ iplId: string; targetIplId: string }>;
}): Promise<Metadata> {
  const { iplId, targetIplId } = await params;
  const [main, target] = await Promise.all([getPlayer(iplId), getPlayer(targetIplId)]);
  if (!main || !target) return { title: "Player Not Found" };
  return { title: `${main.currentCallsign} vs ${target.currentCallsign}` };
}

function positionsLabel(positions: number[]): string {
  if (positions.length === H2H_POSITIONS.length) return "Any position";
  return positions.map((p) => POSITIONS[p]?.abbr ?? String(p)).join(", ");
}

const RELATIONSHIP_LABEL = {
  opponent: "As opponents",
  team: "As teammates",
  all: "Opponents and teammates",
} as const;

export default async function HeadToHeadGamesPage({
  params,
  searchParams,
}: {
  params: Promise<{ iplId: string; targetIplId: string }>;
  searchParams: Promise<HeadToHeadSearchParams & FilterSearchParams>;
}) {
  const { iplId, targetIplId } = await params;
  const sp = await searchParams;

  // Head to head is SM5-only (Laserball has its own table with different stats).
  const [main, target, ctx] = await Promise.all([
    getPlayer(iplId),
    getPlayer(targetIplId),
    resolveFilterContext(sp, { page: "detail", gameType: "sm5" }),
  ]);
  if (!main || !target) notFound();

  const filter = parseHeadToHeadFilter(sp);
  const games = await getPlayerHeadToHeadGames(main.id, target.id, filter, toGameScopeFilter(ctx));

  const mainPath = playerPath(main.iplId);

  return (
    <ViewFiltersProvider filters={ctx.filters}>
      <div className="p-6 space-y-6">
        <div className="space-y-4">
          <Link
            href={buildFilterUrl(mainPath, ctx.filters, { tab: "head-to-head" })}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to {main.currentCallsign}&apos;s head to head
          </Link>
          <h1 className="text-2xl font-bold">
            <PlayerLink iplId={main.iplId} className="hover:underline">
              {main.currentCallsign}
            </PlayerLink>{" "}
            <span className="text-muted-foreground font-normal">vs</span>{" "}
            <PlayerLink iplId={target.iplId} className="hover:underline">
              {target.currentCallsign}
            </PlayerLink>
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{RELATIONSHIP_LABEL[filter.relationship]}</Badge>
            <Badge variant="outline">
              {main.currentCallsign}: {positionsLabel(filter.mainPositions)}
            </Badge>
            <Badge variant="outline">
              {target.currentCallsign}: {positionsLabel(filter.targetPositions)}
            </Badge>
          </div>
          <FilterBar
            basePath={`${mainPath}/vs/${target.iplId.replace(/^#/, "")}`}
            filters={ctx.filters}
            centers={ctx.centers}
            competitions={ctx.competitions}
            extras={headToHeadParams(filter)}
          />
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Totals</CardTitle>
            <CardDescription>
              From {main.currentCallsign}&apos;s side: shots and missiles they landed on{" "}
              {target.currentCallsign}, and took from them.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <HeadToHeadTotals games={games} showWinRate={filter.relationship === "opponent"} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Games</CardTitle>
          </CardHeader>
          <CardContent>
            <HeadToHeadGamesTable
              games={games}
              mainCallsign={main.currentCallsign}
              targetCallsign={target.currentCallsign}
            />
          </CardContent>
        </Card>
      </div>
    </ViewFiltersProvider>
  );
}
