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
import { POSITIONS } from "@/lib/positions";

const getPlayer = cache(getPlayerByIplId);

function stripHash(iplId: string): string {
  return iplId.replace(/^#/, "");
}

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
  searchParams: Promise<
    HeadToHeadSearchParams & {
      scope?: string;
      center?: string;
      competition?: string;
      from?: string;
      to?: string;
    }
  >;
}) {
  const { iplId, targetIplId } = await params;
  const sp = await searchParams;

  // Head to head is SM5-only (Laserball has its own table with different stats).
  const [main, target, ctx] = await Promise.all([
    getPlayer(iplId),
    getPlayer(targetIplId),
    resolveFilterContext(sp, { gameType: "sm5" }),
  ]);
  if (!main || !target) notFound();

  const filter = parseHeadToHeadFilter(sp);
  const games = await getPlayerHeadToHeadGames(main.id, target.id, filter, toGameScopeFilter(ctx));

  const mainPath = `/players/${stripHash(main.iplId)}`;
  const backParams = new URLSearchParams({ tab: "head-to-head" });
  if (sp.scope) backParams.set("scope", sp.scope);
  if (sp.center) backParams.set("center", sp.center);
  if (sp.competition) backParams.set("competition", sp.competition);
  if (sp.from) backParams.set("from", sp.from);
  if (sp.to) backParams.set("to", sp.to);

  return (
    <div className="p-6 space-y-6">
      <div className="space-y-4">
        <Link
          href={`${mainPath}?${backParams.toString()}`}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to {main.currentCallsign}&apos;s head to head
        </Link>
        <h1 className="text-2xl font-bold">
          <Link href={mainPath} className="hover:underline">
            {main.currentCallsign}
          </Link>{" "}
          <span className="text-muted-foreground font-normal">vs</span>{" "}
          <Link href={`/players/${stripHash(target.iplId)}`} className="hover:underline">
            {target.currentCallsign}
          </Link>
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
          basePath={`${mainPath}/vs/${stripHash(target.iplId)}`}
          scope={ctx.scope}
          activeCenterSlug={ctx.center?.slug ?? null}
          activeCompetitionSlug={ctx.competition?.slug ?? null}
          activeDateFrom={ctx.dateFrom}
          activeDateTo={ctx.dateTo}
          centers={ctx.centers}
          competitions={ctx.competitions}
          extras={headToHeadParams(filter)}
          gameType="sm5"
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
  );
}
