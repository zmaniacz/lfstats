// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { ViewFiltersProvider } from "@/components/filters/ViewFiltersProvider";
import { gameViewFilters } from "@/lib/filter-context";
import type { Metadata } from "next";
import { cache } from "react";
import { auth } from "@/auth";
import { DeleteGameButton } from "@/components/games/DeleteGameButton";
import { EditModeToggle } from "@/components/games/EditModeToggle";
import { ExcludeToggleButton } from "@/components/games/ExcludeToggleButton";
import { FavoriteButton } from "@/components/games/FavoriteButton";
import { GameCompetitionManager } from "@/components/games/GameCompetitionManager";
import { GameHighlightsCard } from "@/components/games/GameHighlightsCard";
import { GameMomentumTab } from "@/components/games/GameMomentumTab";
import { GameTagManager } from "@/components/games/GameTagManager";
import { MvpModelNotice } from "@/components/mvp/MvpModelNotice";
import { MarkAbortedButton } from "@/components/games/MarkAbortedButton";
import { MarkReplayButton } from "@/components/games/MarkReplayButton";
import { PdfGameDetail } from "@/components/sm5-pdf/PdfGameDetail";
import { ReplayTab } from "@/components/games/ReplayTab";
import { TeamPenaltyManager } from "@/components/games/TeamPenaltyManager";
import { TeamStatsTable } from "@/components/games/TeamStatsTable";
import { VideoManager } from "@/components/games/VideoManager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EDIT_MODE_COOKIE } from "@/lib/edit-mode";
import { formatDateTime, formatGameName, formatMs, formatScore } from "@/lib/format";
import { getTeamColor } from "@/lib/team-colors";
import { getTdfArchiveUrl } from "@/lib/tdf";
import { resolveMvpModel } from "@/lib/mvp-model";
import {
  getAvailableMatchesForGame,
  getCompetitionGameNavigation,
  getCompetitionsByState,
  getGameDetailBySlug,
  getGameHighlights,
  getGameMatchAssignment,
  getGamePenalties,
  getGameTeamPenalties,
  getGameVideos,
  getPdfGameDetailBySlug,
  getTagsByCenter,
  isFavorite,
  selectShownHighlights,
} from "@lfstats/db";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  addFavoriteAction,
  addGameToCompetitionAction,
  addGameVideoAction,
  addPenaltyAction,
  addTeamPenaltyAction,
  assignGameToMatchAction,
  assignTagAction,
  deletePenaltyAction,
  deleteTeamPenaltyAction,
  markGameAsAbortedAction,
  markGameAsReplayAction,
  removeFavoriteAction,
  removeGameFromCompetitionAction,
  removeGameFromMatchAction,
  removeGameVideoAction,
  updateGameVideoAction,
  removeTagAction,
  rescindPenaltyAction,
  rescindTeamPenaltyAction,
  setScorecardMercenaryAction,
  toggleExcludeAction,
  updatePenaltyAction,
  updateTeamPenaltyAction,
} from "./actions";

const getGame = cache(getGameDetailBySlug);
// Legacy PDF-era games share the URL space; they are looked up only when no TDF game matches.
const getPdfGame = cache(getPdfGameDetailBySlug);
const getMatchAssignment = cache(getGameMatchAssignment);

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ mvp?: string | string[] }>;
}): Promise<Metadata> {
  const [{ slug }, { mvp }] = await Promise.all([params, searchParams]);
  const game = await getGame(slug, await resolveMvpModel(mvp));
  if (!game) {
    const pdfGame = await getPdfGame(slug);
    return {
      title: pdfGame
        ? `${formatGameName(pdfGame.description, pdfGame.startTime)} – ${pdfGame.centerName}`
        : "Game Not Found",
    };
  }

  const matchAssignment = await getMatchAssignment(game.id);
  const title = matchAssignment
    ? `${matchAssignment.team1Name} vs ${matchAssignment.team2Name} – Game ${matchAssignment.gameNumber}`
    : `${formatGameName(game.description, game.startTime)} – ${game.centerName}`;

  return { title };
}

export default async function GameDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    tab?: string | string[];
    t?: string | string[];
    mvp?: string | string[];
  }>;
}) {
  const [{ slug }, { tab, t, mvp }] = await Promise.all([params, searchParams]);
  const mvpModel = await resolveMvpModel(mvp);
  const [game, session, cookieStore] = await Promise.all([
    getGame(slug, mvpModel),
    auth(),
    cookies(),
  ]);

  if (!game) {
    const pdfGame = await getPdfGame(slug);
    if (!pdfGame) notFound();
    return (
      <ViewFiltersProvider filters={await gameViewFilters(pdfGame.id, "sm5")}>
        <PdfGameDetail game={pdfGame} />
      </ViewFiltersProvider>
    );
  }

  const roles = session?.user.roles ?? [];
  const canDelete = roles.some(
    (r) =>
      r.role === "superAdmin" ||
      r.role === "admin" ||
      (r.role === "centerAdmin" && r.centerId === game.centerId),
  );
  const editMode = cookieStore.get(EDIT_MODE_COOKIE)?.value === "true";
  const canEdit = canDelete && editMode;

  const [
    centerTags,
    favorited,
    availableCompetitions,
    availableMatches,
    matchAssignment,
    gameNav,
    allPenalties,
    allTeamPenalties,
    videos,
    allHighlights,
  ] = await Promise.all([
    canEdit ? getTagsByCenter(game.centerId) : Promise.resolve([]),
    session?.user?.id ? isFavorite(session.user.id, game.id) : Promise.resolve(false),
    canEdit
      ? getCompetitionsByState(["active"], { order: "desc", gameType: "sm5" })
      : Promise.resolve([]),
    canEdit && game.competitionId
      ? getAvailableMatchesForGame(game.competitionId)
      : Promise.resolve([]),
    getMatchAssignment(game.id),
    game.competitionId
      ? getCompetitionGameNavigation(game.competitionId, game.id)
      : Promise.resolve(null),
    getGamePenalties(game.id),
    getGameTeamPenalties(game.id),
    getGameVideos(game.id),
    getGameHighlights(game.id),
  ]);

  const penaltiesByScorecard = new Map(
    allPenalties.reduce((acc, p) => {
      const list = acc.get(p.scorecardId) ?? [];
      list.push(p);
      acc.set(p.scorecardId, list);
      return acc;
    }, new Map<string, typeof allPenalties>()),
  );

  const teamPenaltiesByTeam = new Map(
    allTeamPenalties.reduce((acc, p) => {
      const list = acc.get(p.gameTeamId) ?? [];
      list.push(p);
      acc.set(p.gameTeamId, list);
      return acc;
    }, new Map<string, typeof allTeamPenalties>()),
  );

  const penaltyActions = {
    addAction: addPenaltyAction,
    updateAction: updatePenaltyAction,
    rescindAction: rescindPenaltyAction,
    deleteAction: deletePenaltyAction,
  };

  const teamPenaltyActions = {
    addAction: addTeamPenaltyAction,
    updateAction: updateTeamPenaltyAction,
    rescindAction: rescindTeamPenaltyAction,
    deleteAction: deleteTeamPenaltyAction,
  };

  const mercenaryAction = canEdit ? setScorecardMercenaryAction.bind(null, game.id) : undefined;

  // Guests have no player row, so they can't be the subject of a POV video.
  const videoRoster = game.teams
    .flatMap((t) => t.players)
    .filter((p) => p.playerId !== null)
    .map((p) => ({ playerId: p.playerId!, callsign: p.callsign }));

  const showVideosTab = videos.length > 0 || canDelete;

  const displayTeams = matchAssignment
    ? game.teams.map((t) => ({
        ...t,
        name:
          t.id === matchAssignment.team1GameTeamId
            ? matchAssignment.team1Name
            : t.id === matchAssignment.team2GameTeamId
              ? matchAssignment.team2Name
              : t.name,
      }))
    : game.teams;

  // Match assignments rename teams, so comeback text must use the same names as the scoreboard.
  const highlights = allHighlights.map((h) => ({
    ...h,
    teamName: displayTeams.find((team) => team.id === h.teamId)?.name ?? h.teamName,
  }));
  const shownHighlights = selectShownHighlights(highlights);

  const tabs = ["scoreboard", "momentum", "replay", ...(showVideosTab ? ["videos"] : [])];
  const activeTab = typeof tab === "string" && tabs.includes(tab) ? tab : "scoreboard";
  const parsedTime = typeof t === "string" ? Number(t) : Number.NaN;
  const highlightTime = Number.isFinite(parsedTime) && parsedTime >= 0 ? parsedTime : null;

  const linkFilters = await gameViewFilters(game.id, "sm5");

  return (
    <ViewFiltersProvider filters={linkFilters}>
      <div className="p-6 space-y-8">
        <div className="space-y-2">
          <MvpModelNotice model={mvpModel} />
          {game.competitionName && (
            <p className="text-sm font-medium text-muted-foreground">{game.competitionName}</p>
          )}
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold">
              {matchAssignment
                ? (() => {
                    const t1 = displayTeams.find((t) => t.id === matchAssignment.team1GameTeamId);
                    const t2 = displayTeams.find((t) => t.id === matchAssignment.team2GameTeamId);
                    const t1Color = t1 ? getTeamColor(t1.colourEnum) : undefined;
                    const t2Color = t2 ? getTeamColor(t2.colourEnum) : undefined;
                    return (
                      <>
                        {matchAssignment.roundName} · Match {matchAssignment.matchNumber} · Game{" "}
                        {matchAssignment.gameNumber} ·{" "}
                        <span className={t1Color?.text}>{matchAssignment.team1Name}</span>
                        {" vs "}
                        <span className={t2Color?.text}>{matchAssignment.team2Name}</span>
                      </>
                    );
                  })()
                : formatGameName(game.description, game.startTime)}
            </h1>
            {session?.user && (
              <FavoriteButton
                gameId={game.id}
                isFavorited={favorited}
                addAction={addFavoriteAction}
                removeAction={removeFavoriteAction}
              />
            )}
          </div>
          <p className="text-muted-foreground text-sm">
            {game.centerName} · {formatDateTime(game.startTime)} · {formatMs(game.actualDuration)}
          </p>
          <p className="text-muted-foreground text-sm">
            <a
              href={getTdfArchiveUrl(game.tdfFilename)}
              className="hover:underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              {game.tdfFilename}
            </a>
          </p>
          {game.outcome === "aborted" && <Badge variant="destructive">Aborted</Badge>}
          {game.outcome === "replay" && <Badge variant="destructive">Replay</Badge>}
          {game.exclude && <Badge variant="destructive">Excluded from Stats</Badge>}
          {canDelete && <EditModeToggle editMode={editMode} />}
          <div className="flex items-center gap-2 flex-wrap">
            {canEdit && (
              <>
                <DeleteGameButton gameId={game.id} />
                <ExcludeToggleButton
                  gameId={game.id}
                  excluded={game.exclude}
                  action={toggleExcludeAction}
                />
                <MarkReplayButton
                  gameId={game.id}
                  isReplay={game.outcome === "replay"}
                  action={markGameAsReplayAction}
                />
                <MarkAbortedButton
                  gameId={game.id}
                  isAborted={game.outcome === "aborted"}
                  action={markGameAsAbortedAction}
                />
              </>
            )}
          </div>
          {canEdit && (
            <GameCompetitionManager
              gameId={game.id}
              gameTeams={displayTeams.map((t) => ({
                id: t.id,
                name: t.name,
                colourEnum: t.colourEnum,
              }))}
              competitionId={game.competitionId}
              competitionName={game.competitionName}
              matchAssignment={matchAssignment}
              availableCompetitions={availableCompetitions}
              availableMatches={availableMatches}
              addToCompetitionAction={addGameToCompetitionAction}
              removeFromCompetitionAction={removeGameFromCompetitionAction}
              assignToMatchAction={assignGameToMatchAction}
              removeFromMatchAction={removeGameFromMatchAction}
            />
          )}
          {gameNav && (
            <div className="flex items-center gap-2">
              {gameNav.prevSlug ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={`/games/${gameNav.prevSlug}`}>← Previous</Link>
                </Button>
              ) : (
                <Button variant="outline" size="sm" disabled>
                  ← Previous
                </Button>
              )}
              <span className="text-sm text-muted-foreground tabular-nums">
                {gameNav.position} / {gameNav.total}
              </span>
              {gameNav.nextSlug ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={`/games/${gameNav.nextSlug}`}>Next →</Link>
                </Button>
              ) : (
                <Button variant="outline" size="sm" disabled>
                  Next →
                </Button>
              )}
            </div>
          )}
          {canEdit && (
            <GameTagManager
              gameId={game.id}
              tags={game.tags}
              availableTags={centerTags}
              assignAction={assignTagAction}
              removeAction={removeTagAction}
            />
          )}
        </div>
        {/* Keyed so following a highlight link from this page reopens the tabs at that moment. */}
        <Tabs key={`${activeTab}:${highlightTime}`} defaultValue={activeTab}>
          <TabsList>
            <TabsTrigger value="scoreboard">Scoreboard</TabsTrigger>
            <TabsTrigger value="momentum">Momentum</TabsTrigger>
            <TabsTrigger value="replay">Replay</TabsTrigger>
            {showVideosTab && <TabsTrigger value="videos">Videos</TabsTrigger>}
          </TabsList>
          <TabsContent value="scoreboard" className="mt-6">
            <>
              {shownHighlights.length > 0 && (
                <div className="mb-6">
                  <GameHighlightsCard slug={slug} highlights={shownHighlights} />
                </div>
              )}
              {displayTeams.map((team) => {
                const color = getTeamColor(team.colourEnum);
                const baseScore = team.score ?? 0;
                const elimBonus = team.eliminationBonus ?? 0;
                const penaltyScore = team.penaltyScore ?? 0;
                const totalScore = baseScore + elimBonus;

                return (
                  <section key={team.id} className="space-y-0">
                    <div
                      className={`flex items-center justify-between px-4 py-2 border-l-4 ${color?.border ?? "border-border"} bg-muted/40 rounded-tr-md`}
                    >
                      <div className="flex items-center gap-2">
                        <span className={`font-bold text-lg ${color?.text ?? ""}`}>
                          {team.name}
                        </span>
                        {team.result === "win" && <Badge variant="default">Win</Badge>}
                        {team.result === "loss" && <Badge variant="secondary">Loss</Badge>}
                        {team.eliminated && (
                          <Badge variant="destructive" className="text-xs px-1 py-0">
                            ELIMINATED
                          </Badge>
                        )}
                        {team.result === "draw" && <Badge variant="secondary">Draw</Badge>}
                      </div>
                      <span className="tabular-nums font-semibold">
                        {formatScore(totalScore + penaltyScore)}
                        {elimBonus > 0 && (
                          <span className="text-muted-foreground font-normal ml-1">
                            ({formatScore(elimBonus)})
                          </span>
                        )}
                        {penaltyScore < 0 && (
                          <span className="text-destructive font-normal ml-1">
                            ({formatScore(penaltyScore)} pen)
                          </span>
                        )}
                      </span>
                    </div>

                    {(canEdit || (teamPenaltiesByTeam.get(team.id)?.length ?? 0) > 0) && (
                      <div className="px-4 py-2 border-l-4 border-transparent">
                        <TeamPenaltyManager
                          gameId={game.id}
                          gameTeamId={team.id}
                          penalties={teamPenaltiesByTeam.get(team.id) ?? []}
                          canEdit={canEdit}
                          actions={teamPenaltyActions}
                        />
                      </div>
                    )}

                    <TeamStatsTable
                      team={team}
                      gameId={game.id}
                      gameStartTime={game.startTime}
                      gameDuration={game.actualDuration}
                      penaltiesByScorecard={penaltiesByScorecard}
                      canEdit={canEdit}
                      penaltyActions={penaltyActions}
                      mercenaryAction={mercenaryAction}
                    />
                  </section>
                );
              })}
            </>
          </TabsContent>
          <TabsContent value="momentum" className="mt-6">
            <GameMomentumTab
              gameId={game.id}
              teamNames={new Map(displayTeams.map((t) => [t.id, t.name]))}
            />
          </TabsContent>
          <TabsContent value="replay" className="mt-6">
            <ReplayTab
              gameId={game.id}
              duration={game.actualDuration}
              highlightTime={highlightTime}
              highlights={highlights}
            />
          </TabsContent>
          {showVideosTab && (
            <TabsContent value="videos" className="mt-6">
              <VideoManager
                gameId={game.id}
                videos={videos}
                roster={videoRoster}
                canEdit={canEdit}
                addAction={addGameVideoAction}
                removeAction={removeGameVideoAction}
                updateAction={updateGameVideoAction}
              />
            </TabsContent>
          )}
        </Tabs>
      </div>
    </ViewFiltersProvider>
  );
}
