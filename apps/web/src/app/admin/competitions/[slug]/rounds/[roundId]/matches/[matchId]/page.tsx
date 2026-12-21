// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import Link from "next/link";
import {
  getCompetitionBySlug,
  getCompetitionMatchById,
  getMatchBracketInfo,
  getMatchGameAssignments,
  getUnassignedCompetitionGames,
  getCompetitionTeams,
  teamsPerSide,
  getAssignableLbMatches,
  getLbCompetitionGames,
  getLbCompetitionMatchResults,
  getMatchGameUnrosteredPlayers,
  AUTO_ASSIGNED_BY,
} from "@lfstats/db";
import { LbMatchAssignForm } from "@/components/admin/competition/LbMatchAssignForm";
import { MatchGameAssignForm } from "@/components/admin/competition/MatchGameAssignForm";
import { DeleteEntityButton } from "@/components/admin/competition/DeleteEntityButton";
import { EditMatchTeamsForm } from "@/components/admin/competition/EditMatchTeamsForm";
import { EditMatchScheduleForm } from "@/components/admin/competition/EditMatchScheduleForm";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { TEAM_COLORS } from "@/lib/team-colors";
import { formatGameName, formatDateTime } from "@/lib/format";
import {
  assignGameAction,
  removeGameAction,
  createForfeitAction,
  updateMatchTeamsAction,
  updateMatchScheduleAction,
  assignLbMatchAction,
  linkLbHalvesAction,
  unassignLbMatchAction,
} from "./actions";
import { ForfeitButtons } from "./ForfeitButtons";

const getCompetition = cache(getCompetitionBySlug);
const getMatch = cache(getCompetitionMatchById);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string; roundId: string; matchId: string }>;
}): Promise<Metadata> {
  const { slug, matchId } = await params;
  const comp = await getCompetition(slug);
  if (!comp) return { title: "Admin: Competition Not Found" };

  const match = await getMatch(matchId);
  if (!match) return { title: "Admin: Match Not Found" };

  return { title: `Admin: ${match.team1Name} vs ${match.team2Name}` };
}

export default async function MatchDetailPage({
  params,
}: {
  params: Promise<{ slug: string; roundId: string; matchId: string }>;
}) {
  const { slug, roundId, matchId } = await params;
  const comp = await getCompetition(slug);
  if (!comp) notFound();

  const [match, assignments, unassignedGames, teams, bracketInfo] = await Promise.all([
    getMatch(matchId),
    getMatchGameAssignments(matchId),
    getUnassignedCompetitionGames(comp.id),
    getCompetitionTeams(comp.id),
    getMatchBracketInfo(matchId),
  ]);

  if (!match) notFound();

  const unrostered = await getMatchGameUnrosteredPlayers(assignments.map((a) => a.gameId));

  const assignedNumbers = new Set(assignments.map((a) => a.gameNumber));
  const availableGameNumbers = [1, 2].filter((n) => !assignedNumbers.has(n));

  const boundAssign = assignGameAction.bind(null, comp.id, matchId);
  const boundRemove = removeGameAction.bind(null, comp.id, matchId);
  const boundForfeit = createForfeitAction.bind(null, comp.id, matchId);
  const boundUpdateTeams = updateMatchTeamsAction.bind(null, comp.id, matchId);
  const boundUpdateSchedule = updateMatchScheduleAction.bind(null, comp.id, matchId);

  const teamsCard = bracketInfo ? (
    <Card>
      <CardHeader>
        <CardTitle>Teams</CardTitle>
      </CardHeader>
      <CardContent className="text-sm">
        This is {bracketInfo.code}
        {bracketInfo.leg > 1 ? ` (tiebreak ${bracketInfo.leg - 1})` : ""} in the{" "}
        <Link
          href={`/admin/competitions/${comp.slug}/brackets/${bracketInfo.bracketId}`}
          className="underline"
        >
          {bracketInfo.bracketName}
        </Link>{" "}
        bracket, which sets its teams as earlier results come in. Assign games here as usual.
      </CardContent>
    </Card>
  ) : (
    <Card>
      <CardHeader>
        <CardTitle>Teams</CardTitle>
      </CardHeader>
      <CardContent>
        <EditMatchTeamsForm
          teams={teams}
          initialTeam1Id={match.team1Id}
          initialTeam2Id={match.team2Id}
          initialTeam1PartnerId={match.team1PartnerId}
          initialTeam1Partner2Id={match.team1Partner2Id}
          initialTeam2PartnerId={match.team2PartnerId}
          initialTeam2Partner2Id={match.team2Partner2Id}
          teamsPerSide={teamsPerSide(comp.format)}
          action={boundUpdateTeams}
        />
      </CardContent>
    </Card>
  );

  // A Laserball match is one lb_match — its two halves (and any overtime) — not two game
  // slots, and has no forfeit flow.
  if (comp.gameType === "lb") {
    const [result] = await getLbCompetitionMatchResults(comp.id, { matchId });
    const [assignable, unlinked] = result?.lbMatchId
      ? [[], []]
      : await Promise.all([
          getAssignableLbMatches(comp.id),
          getLbCompetitionGames(comp.id, { unlinkedOnly: true }),
        ]);
    return (
      <div className="space-y-6">
        <div>
          <Link
            href={`/admin/competitions/${comp.slug}/rounds/${roundId}`}
            className="text-sm text-muted-foreground hover:underline"
          >
            ← Round Matches
          </Link>
          <h2 className="text-xl font-semibold mt-1">
            {match.team1Name} vs {match.team2Name}
          </h2>
        </div>

        {teamsCard}

        <Card>
          <CardHeader>
            <CardTitle>Halves</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {result?.lbMatchId ? (
              <>
                <div className="divide-y border rounded-md">
                  {result.halves.map((h) => (
                    <div key={h.half} className="flex items-center gap-3 px-3 py-2 text-sm">
                      <Badge variant={h.half > 2 ? "outline" : "secondary"}>
                        {h.half > 2 ? `OT ${h.half - 2}` : `Half ${h.half}`}
                      </Badge>
                      <Link href={`/laserball/games/${h.gameSlug}`} className="hover:underline">
                        {formatDateTime(h.startTime)}
                      </Link>
                      <span className={TEAM_COLORS[h.team1ColourEnum]?.text}>
                        {match.team1Name} {h.team1Goals}
                      </span>
                      <span>–</span>
                      <span className={TEAM_COLORS[h.team2ColourEnum]?.text}>
                        {h.team2Goals} {match.team2Name}
                      </span>
                      {h.excluded && <Badge variant="destructive">Excluded</Badge>}
                    </div>
                  ))}
                </div>
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">
                    Overtime halves are added from either half&apos;s game page.
                  </p>
                  <DeleteEntityButton
                    id={matchId}
                    label="these halves"
                    description="This empties the match. The two games stay linked to each other and in the competition, so they can be assigned again."
                    action={unassignLbMatchAction.bind(null, comp.id)}
                    confirmLabel="Unassign"
                  />
                </div>
              </>
            ) : !match.team1Id || !match.team2Id ? (
              <p className="text-sm text-muted-foreground">
                Set both teams before assigning halves.
              </p>
            ) : (
              <LbMatchAssignForm
                team1Name={match.team1Name}
                team2Name={match.team2Name}
                assignableMatches={assignable}
                unlinkedGames={unlinked}
                assignAction={assignLbMatchAction.bind(null, comp.id, matchId)}
                linkAction={linkLbHalvesAction.bind(null, comp.id, matchId)}
              />
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          href={`/admin/competitions/${comp.slug}/rounds/${roundId}`}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← Round Matches
        </Link>
        <h2 className="text-xl font-semibold mt-1">
          {match.team1Name} vs {match.team2Name}
        </h2>
      </div>

      {teamsCard}

      <Card>
        <CardHeader>
          <CardTitle>Schedule</CardTitle>
        </CardHeader>
        <CardContent>
          <EditMatchScheduleForm
            initialGame1ScheduledStartTime={match.game1ScheduledStartTime}
            initialGame2ScheduledStartTime={match.game2ScheduledStartTime}
            action={boundUpdateSchedule}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Assigned Games</CardTitle>
        </CardHeader>
        <CardContent>
          {assignments.length === 0 ? (
            <p className="text-sm text-muted-foreground">No games assigned yet.</p>
          ) : (
            <div className="divide-y border rounded-md">
              {assignments.map((a) => {
                const t1Color = TEAM_COLORS[a.team1ColourEnum];
                const t2Color = TEAM_COLORS[a.team2ColourEnum];
                const gameUnrostered = unrostered.filter((p) => p.gameId === a.gameId);
                return (
                  <div key={a.id} className="flex items-center justify-between px-3 py-2 text-sm">
                    <div className="flex items-center gap-3">
                      <Badge variant="secondary">Game {a.gameNumber}</Badge>
                      <span className="font-medium">
                        {formatGameName(a.gameDescription, a.gameStartTime)}
                      </span>
                      <span className="text-muted-foreground">
                        {formatDateTime(a.gameStartTime)}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {match.team1Name}={t1Color?.label ?? "?"} / {match.team2Name}=
                        {t2Color?.label ?? "?"}
                      </span>
                      {a.assignedBy === AUTO_ASSIGNED_BY && <Badge variant="outline">Auto</Badge>}
                      {gameUnrostered.length > 0 && (
                        <Badge
                          variant="outline"
                          className="border-amber-500/50 text-amber-600 dark:text-amber-400"
                          title={`Not on their side's roster: ${gameUnrostered.map((p) => p.callsign).join(", ")}. Roster them, then reassign the game so merc flags apply.`}
                        >
                          {gameUnrostered.length} unrostered
                        </Badge>
                      )}
                    </div>
                    <DeleteEntityButton
                      id={a.id}
                      label={`Game ${a.gameNumber}`}
                      description="This unlinks the game from the match. The game itself is not affected."
                      action={boundRemove}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {availableGameNumbers.length > 0 && match.team1Id && match.team2Id && (
        <Card>
          <CardHeader>
            <CardTitle>Assign Game</CardTitle>
          </CardHeader>
          <CardContent>
            {unassignedGames.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No unassigned competition games available.{" "}
                <Link href={`/admin/competitions/${comp.slug}`} className="underline">
                  Assign more games to this competition
                </Link>{" "}
                first.
              </p>
            ) : (
              <MatchGameAssignForm
                team1Name={match.team1Name}
                team2Name={match.team2Name}
                availableGameNumbers={availableGameNumbers}
                unassignedGames={unassignedGames}
                action={boundAssign}
              />
            )}
            <div className="mt-4 pt-4 border-t">
              <p className="text-sm text-muted-foreground mb-2">
                Record a forfeit for game slot {availableGameNumbers[0]}:
              </p>
              <ForfeitButtons
                team1Name={match.team1Name}
                team2Name={match.team2Name}
                gameNumber={availableGameNumbers[0]}
                action={boundForfeit}
              />
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
