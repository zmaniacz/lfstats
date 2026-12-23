// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { Suspense } from "react";
import { MvpModelNotice } from "@/components/mvp/MvpModelNotice";
import { resolveMvpModel } from "@/lib/mvp-model";
import {
  getCompetitionRounds,
  getCompetitionUnassignedGamesForAdmin,
  getSoloCompetitionUnenrolledPlayers,
} from "@lfstats/db";
import { RoundFilter } from "./RoundFilter";
import { StandingsContent } from "@/components/competitions/StandingsContent";
import { SoloStandingsContent } from "@/components/competitions/SoloStandingsContent";
import { NoScoringContent } from "@/components/competitions/NoScoringContent";
import { NightlySkeleton } from "@/components/nightly/NightlySkeleton";
import { FinalsContent } from "@/components/competitions/FinalsContent";
import { StandingsHeader } from "@/components/competitions/StandingsHeader";
import { StandingsSkeleton } from "@/components/competitions/StandingsSkeleton";
import { UnassignedGamesBlock } from "@/components/competitions/UnassignedGamesBlock";
import { UnenrolledPlayersBlock } from "@/components/competitions/UnenrolledPlayersBlock";
import { StandingsTabs } from "./StandingsTabs";
import { FinalsBrackets } from "@/components/competitions/FinalsBrackets";
import { LbStandingsContent } from "@/components/competitions/LbStandingsContent";
import { HubFilters } from "@/components/filters/HubFilters";
import { resolveFilterContext } from "@/lib/filter-context";
import {
  enrollAllSoloPlayersAction,
  enrollSoloPlayerAction,
} from "@/app/admin/competitions/[slug]/players/actions";
import { auth } from "@/auth";

export const metadata: Metadata = { title: "Standings" };

export default async function StandingsPage({
  searchParams,
}: {
  searchParams: Promise<{
    mvp?: string | string[];
    game?: string;
    scope?: string;
    competition?: string;
    round?: string;
    tab?: string;
  }>;
}) {
  const sp = await searchParams;
  const mvpModel = await resolveMvpModel(sp.mvp);
  const roundIdParam = sp.round;

  // A competition is SM5 or Laserball, never both, so the picker offers every competition and
  // the selected one decides which standings render. There is no game-type toggle here.
  const ctx = await resolveFilterContext(sp, {
    page: "hub",
    competitionOnly: true,
  });

  if (ctx.competitions.length === 0 || !ctx.competition) {
    return (
      <HubFilters ctx={ctx}>
        <div className="p-6 space-y-4">
          <StandingsHeader ctx={ctx} competitionSlug={null} isAdmin={false} />
          <p className="text-muted-foreground text-sm">No competitive competitions found.</p>
        </div>
      </HubFilters>
    );
  }

  const activeComp = ctx.competition;
  const activeId = activeComp.id;

  const session = await auth();
  const roles = session?.user?.roles ?? [];
  const isAdmin = roles.some(
    (r) => r.role === "superAdmin" || r.role === "admin" || r.role === "centerAdmin",
  );

  // A no-scoring competition is scored by a third party; LFstats only holds the
  // scorecards. There is nothing to stand anyone up in, so the page becomes a flat view of
  // every game in the event — no rounds, tabs, finals, rosters or enrolments, and no
  // unassigned-games block either, since every game in the event is unassigned by
  // definition.
  if (activeComp.format === "none") {
    return (
      <HubFilters ctx={ctx}>
        <div className="p-6 space-y-6">
          <StandingsHeader ctx={ctx} competitionSlug={activeComp.slug} isAdmin={isAdmin} />

          <p className="text-muted-foreground text-sm">
            This event&apos;s scoring is maintained elsewhere — LFstats is a record of its games and
            scorecards only.
          </p>

          <MvpModelNotice model={mvpModel} />
          <Suspense key={activeComp.slug + mvpModel?.version} fallback={<NightlySkeleton />}>
            <NoScoringContent competitionId={activeId} mvpModel={mvpModel} />
          </Suspense>
        </div>
      </HubFilters>
    );
  }

  // A solo competition has no rounds, matches or finals, so none of the tab/round
  // machinery below applies — `?round` and `?tab` are simply inert. In place of the
  // unassigned-games block (every game counts, so none are ever unassigned) it shows the
  // players who have games here but have not been enrolled.
  if (activeComp.format === "solo") {
    const unenrolled = isAdmin ? await getSoloCompetitionUnenrolledPlayers(activeId) : [];

    return (
      <HubFilters ctx={ctx}>
        <div className="p-6 space-y-6">
          {isAdmin && (
            <UnenrolledPlayersBlock
              players={unenrolled}
              enrollAction={enrollSoloPlayerAction.bind(null, activeId)}
              enrollAllAction={enrollAllSoloPlayersAction.bind(null, activeId)}
            />
          )}
          <StandingsHeader ctx={ctx} competitionSlug={activeComp.slug} isAdmin={isAdmin} />

          <MvpModelNotice model={mvpModel} />
          <Suspense key={activeComp.slug + mvpModel?.version} fallback={<StandingsSkeleton />}>
            <SoloStandingsContent
              activeId={activeId}
              competitionName={activeComp.name}
              mvpModel={mvpModel}
            />
          </Suspense>
        </div>
      </HubFilters>
    );
  }

  const [allRounds, unassignedGames] = await Promise.all([
    getCompetitionRounds(activeId),
    isAdmin ? getCompetitionUnassignedGamesForAdmin(activeId) : Promise.resolve([]),
  ]);
  const standingsRounds = allRounds
    .filter((r) => r.type === "pool" || r.type === "split-pool" || r.type === "wildcard")
    .sort((a, b) => a.roundNumber - b.roundNumber);
  const finalsRounds = allRounds
    .filter((r) => r.type === "finals")
    .sort((a, b) => a.roundNumber - b.roundNumber);

  const activeRound = standingsRounds.find((r) => r.id === roundIdParam) ?? null;
  const activeRoundId = activeRound?.id ?? null;
  const activeRoundType = activeRound?.type ?? null;

  const contentKey = [activeComp.slug, activeRoundId].join("|");
  const activeTab = sp.tab === "finals" && finalsRounds.length > 0 ? "finals" : "standings";
  // Everything from here on has matches, and a finished competition has no more games to announce.
  const followCompetitionId =
    activeComp.state === "active" || activeComp.state === "upcoming" ? activeId : undefined;

  // Laserball: a tournament only, so always rounds and matches, but scored on match results and
  // goals — see LbStandingsContent.
  if (activeComp.gameType === "lb") {
    return (
      <HubFilters ctx={ctx}>
        <div className="p-6 space-y-6">
          {isAdmin && <UnassignedGamesBlock games={unassignedGames} />}
          <StandingsHeader
            ctx={ctx}
            competitionSlug={activeComp.slug}
            isAdmin={isAdmin}
            followCompetitionId={followCompetitionId}
          />
          <StandingsTabs
            defaultTab={activeTab}
            hasFinals={finalsRounds.length > 0}
            standingsContent={
              <>
                {standingsRounds.length > 1 && (
                  <RoundFilter
                    competitionSlug={activeComp.slug}
                    rounds={standingsRounds.map((r) => ({ id: r.id, name: r.name }))}
                    activeRoundId={activeRoundId}
                  />
                )}
                <Suspense key={contentKey} fallback={<StandingsSkeleton />}>
                  <LbStandingsContent
                    activeId={activeId}
                    activeRoundId={activeRoundId}
                    competitionSlug={activeComp.slug}
                    competitionName={activeComp.name}
                  />
                </Suspense>
              </>
            }
            finalsContent={
              <Suspense fallback={<StandingsSkeleton />}>
                <FinalsBrackets
                  competitionId={activeId}
                  competitionSlug={activeComp.slug}
                  isAdmin={isAdmin}
                  challongeLink={activeComp.challongeLink}
                  challongeBracketHeight={activeComp.challongeBracketHeight}
                />
                <LbStandingsContent
                  activeId={activeId}
                  activeRoundId={null}
                  competitionSlug={activeComp.slug}
                  competitionName={activeComp.name}
                  finals
                />
              </Suspense>
            }
          />
        </div>
      </HubFilters>
    );
  }

  return (
    <HubFilters ctx={ctx}>
      <div className="p-6 space-y-6">
        {isAdmin && <UnassignedGamesBlock games={unassignedGames} />}
        <StandingsHeader
          ctx={ctx}
          competitionSlug={activeComp.slug}
          isAdmin={isAdmin}
          followCompetitionId={followCompetitionId}
        />

        <StandingsTabs
          defaultTab={activeTab}
          hasFinals={finalsRounds.length > 0}
          standingsContent={
            <>
              {standingsRounds.length > 1 && (
                <RoundFilter
                  competitionSlug={activeComp.slug}
                  rounds={standingsRounds.map((r) => ({ id: r.id, name: r.name }))}
                  activeRoundId={activeRoundId}
                />
              )}

              <Suspense key={contentKey} fallback={<StandingsSkeleton />}>
                <StandingsContent
                  activeId={activeId}
                  activeRoundId={activeRoundId}
                  activeRoundType={activeRoundType}
                  competitionSlug={activeComp.slug}
                  competitionName={activeComp.name}
                  format={activeComp.format}
                />
              </Suspense>
            </>
          }
          finalsContent={
            <Suspense fallback={<StandingsSkeleton />}>
              <FinalsContent
                activeId={activeId}
                competitionSlug={activeComp.slug}
                isAdmin={isAdmin}
                challongeLink={activeComp.challongeLink}
                challongeBracketHeight={activeComp.challongeBracketHeight}
              />
            </Suspense>
          }
        />
      </div>
    </HubFilters>
  );
}
