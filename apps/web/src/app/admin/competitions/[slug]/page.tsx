// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import Link from "next/link";
import {
  getCompetitionBySlug,
  getCenterList,
  getCompetitionTeams,
  getCompetitionRounds,
  getCompetitionUnassignedGamesForAdmin,
  getCompetitionExcludedGamesForAdmin,
  getSoloCompetitionEnrollments,
  hasMatchStructure,
  getCompetitionAssignedGamesForAdmin,
  getLbCompetitionMatchResults,
  getDiscordWebhookStatus,
} from "@lfstats/db";
import { auth } from "@/auth";
import { DiscordWebhookCard } from "@/components/admin/DiscordWebhookCard";
import { canManageCenter } from "@/lib/auth-guards";
import { CompetitionDetailsCard } from "@/components/admin/CompetitionDetailsCard";
import { BulkAssignForm } from "@/components/admin/BulkAssignForm";
import { DeleteCompetitionButton } from "@/components/admin/DeleteCompetitionButton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DeleteEntityButton } from "@/components/admin/competition/DeleteEntityButton";
import { AutoAssignButton } from "@/components/admin/competition/AutoAssignButton";
import { formatDateTime, formatGameName } from "@/lib/format";
import { getTeamColor } from "@/lib/team-colors";
import {
  updateCompetitionAction,
  deleteCompetitionAction,
  bulkAssignGamesAction,
  removeGameFromCompetitionAction,
  unassignGameFromMatchAction,
  autoAssignPendingGamesAction,
} from "../actions";

const getCompetition = cache(getCompetitionBySlug);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const comp = await getCompetition(slug);
  if (!comp) return { title: "Admin: Competition Not Found" };

  return { title: `Admin: ${comp.name}` };
}

export default async function CompetitionDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const comp = await getCompetition(slug);
  if (!comp) notFound();

  const isSolo = comp.format === "solo";
  // Solo and no-scoring competitions alike have no matches, so nothing is ever "assigned"
  // and there is no roster or round structure to count. Only solo has enrolments — a
  // no-scoring event has no participant list at all, just its games.
  const hasMatches = hasMatchStructure(comp.format);
  // A Laserball match is filled by an lb_match, not game slots: list matches instead.
  const isLb = comp.gameType === "lb";
  const session = await auth();
  const canManage = canManageCenter(session?.user?.roles, comp.hostCenterId);
  const webhookOwner = { type: "competition", id: comp.id } as const;

  const [
    unassignedGames,
    excludedGames,
    assignedGames,
    centers,
    teams,
    rounds,
    soloPlayers,
    lbMatches,
    webhook,
  ] = await Promise.all([
    getCompetitionUnassignedGamesForAdmin(comp.id),
    getCompetitionExcludedGamesForAdmin(comp.id),
    hasMatches && !isLb ? getCompetitionAssignedGamesForAdmin(comp.id) : Promise.resolve([]),
    getCenterList(),
    hasMatches ? getCompetitionTeams(comp.id) : Promise.resolve([]),
    hasMatches ? getCompetitionRounds(comp.id) : Promise.resolve([]),
    isSolo ? getSoloCompetitionEnrollments(comp.id) : Promise.resolve([]),
    isLb ? getLbCompetitionMatchResults(comp.id) : Promise.resolve([]),
    canManage ? getDiscordWebhookStatus(webhookOwner) : Promise.resolve(null),
  ]);
  const assignedLbMatches = lbMatches.filter((m) => m.lbMatchId);

  const boundUpdate = updateCompetitionAction.bind(null, comp.id);
  const boundRemoveGame = removeGameFromCompetitionAction.bind(null, comp.id);
  const boundUnassignGame = unassignGameFromMatchAction.bind(null, comp.id);

  return (
    <div className="space-y-8">
      <div className="flex items-start justify-between">
        <div>
          <Link
            href="/admin/competitions"
            className="text-sm text-muted-foreground hover:underline"
          >
            ← Competitions
          </Link>
          <h2 className="text-xl font-semibold mt-1">{comp.name}</h2>
        </div>
        <DeleteCompetitionButton
          competitionId={comp.id}
          competitionName={comp.name}
          action={deleteCompetitionAction}
        />
      </div>

      <CompetitionDetailsCard competition={comp} centers={centers} action={boundUpdate} />

      {canManage && (
        <DiscordWebhookCard
          owner={webhookOwner}
          status={webhook}
          description={
            hasMatches
              ? "While the competition is active, posts each game to a Discord channel once it is assigned to a match."
              : "While the competition is active, posts each game to a Discord channel as it is uploaded."
          }
        />
      )}

      <Card>
        <CardHeader>
          <CardTitle>Bulk Assign Games</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground mb-4">
            Assign all games from a center within a date range to this competition.
          </p>
          <BulkAssignForm
            competitionId={comp.id}
            centers={centers}
            action={bulkAssignGamesAction}
          />
        </CardContent>
      </Card>

      {comp.type === "competitive" && hasMatches && (
        <div className="grid grid-cols-2 gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Teams</CardTitle>
            </CardHeader>
            <CardContent className="flex items-center justify-between">
              <p className="text-2xl font-bold tabular-nums">{teams.length}</p>
              <Button asChild variant="outline" size="sm">
                <Link href={`/admin/competitions/${comp.slug}/teams`}>Manage Teams</Link>
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Rounds</CardTitle>
            </CardHeader>
            <CardContent className="flex items-center justify-between">
              <p className="text-2xl font-bold tabular-nums">{rounds.length}</p>
              <Button asChild variant="outline" size="sm">
                <Link href={`/admin/competitions/${comp.slug}/rounds`}>Manage Rounds</Link>
              </Button>
            </CardContent>
          </Card>

          {comp.format === "team" && (
            <Card>
              <CardHeader>
                <CardTitle>Brackets</CardTitle>
              </CardHeader>
              <CardContent className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">Finals brackets</p>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/admin/competitions/${comp.slug}/brackets`}>Manage Brackets</Link>
                </Button>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {comp.type === "competitive" && isSolo && (
        <Card>
          <CardHeader>
            <CardTitle>Enrolled Players</CardTitle>
          </CardHeader>
          <CardContent className="flex items-center justify-between">
            <p className="text-2xl font-bold tabular-nums">{soloPlayers.length}</p>
            <Button asChild variant="outline" size="sm">
              <Link href={`/admin/competitions/${comp.slug}/players`}>Manage Players</Link>
            </Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>
            {hasMatches
              ? `Unassigned Games (${unassignedGames.length})`
              : `Games (${unassignedGames.length})`}
          </CardTitle>
          {/* Auto-assignment matches SM5 rosters to game teams; Laserball fills matches whole. */}
          {hasMatches && !isLb && comp.state === "active" && unassignedGames.length > 0 && (
            <AutoAssignButton competitionId={comp.id} action={autoAssignPendingGamesAction} />
          )}
        </CardHeader>
        <CardContent>
          {unassignedGames.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {hasMatches ? "No unassigned games." : "No games in this competition."}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Game</TableHead>
                  <TableHead>Center</TableHead>
                  <TableHead>Started</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {unassignedGames.map((g) => (
                  <TableRow key={g.id}>
                    <TableCell>
                      <Link
                        href={
                          g.gameType === "lb" ? `/laserball/games/${g.slug}` : `/games/${g.slug}`
                        }
                        className="hover:underline font-medium"
                      >
                        {formatGameName(g.description, g.startTime)}
                      </Link>
                    </TableCell>
                    <TableCell>{g.centerName}</TableCell>
                    <TableCell className="tabular-nums">{formatDateTime(g.startTime)}</TableCell>
                    <TableCell className="capitalize">{g.outcome}</TableCell>
                    <TableCell className="text-right">
                      <DeleteEntityButton
                        id={g.id}
                        label={formatGameName(g.description, g.startTime)}
                        description="This removes the game from the competition. The game itself is not deleted."
                        action={boundRemoveGame}
                        confirmLabel="Remove"
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {isLb && (
        <Card>
          <CardHeader>
            <CardTitle>Assigned Matches ({assignedLbMatches.length})</CardTitle>
          </CardHeader>
          <CardContent>
            {assignedLbMatches.length === 0 ? (
              <p className="text-sm text-muted-foreground">No halves assigned to matches yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Match</TableHead>
                    <TableHead>Halves</TableHead>
                    <TableHead>Goals</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {assignedLbMatches.map((m) => (
                    <TableRow key={m.matchId}>
                      <TableCell>
                        <Link
                          href={`/admin/competitions/${comp.slug}/rounds/${m.roundId}/matches/${m.matchId}`}
                          className="hover:underline font-medium"
                        >
                          {m.roundName} · Match {m.matchNumber} · {m.team1?.name ?? "TBD"} vs{" "}
                          {m.team2?.name ?? "TBD"}
                        </Link>
                      </TableCell>
                      <TableCell className="tabular-nums">{m.halves.length}</TableCell>
                      <TableCell className="tabular-nums">
                        {m.outcome.team1Goals}–{m.outcome.team2Goals}
                        {m.outcome.overtime && (
                          <Badge variant="outline" className="ml-2">
                            OT
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {hasMatches && !isLb && (
        <Card>
          <CardHeader>
            <CardTitle>Assigned Games ({assignedGames.length})</CardTitle>
          </CardHeader>
          <CardContent>
            {assignedGames.length === 0 ? (
              <p className="text-sm text-muted-foreground">No games assigned to matches yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Game</TableHead>
                    <TableHead>Started</TableHead>
                    <TableHead>Outcome</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {assignedGames.map((g) => {
                    const t1Color = getTeamColor(g.team1ColourEnum);
                    const t2Color = getTeamColor(g.team2ColourEnum);
                    return (
                      <TableRow key={g.id}>
                        <TableCell>
                          <Link href={`/games/${g.slug}`} className="hover:underline font-medium">
                            {g.roundName} · Match {g.matchNumber} · Game {g.gameNumber} ·{" "}
                            <span className={t1Color?.text}>{g.team1Name}</span>
                            {" vs "}
                            <span className={t2Color?.text}>{g.team2Name}</span>
                          </Link>
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {formatDateTime(g.startTime)}
                        </TableCell>
                        <TableCell className="capitalize">{g.outcome}</TableCell>
                        <TableCell className="text-right">
                          <DeleteEntityButton
                            id={g.matchGameId}
                            label={`${g.roundName} · Match ${g.matchNumber} · Game ${g.gameNumber} · ${g.team1Name} vs ${g.team2Name}`}
                            description="This removes the game from its match slot. The game stays in the competition."
                            action={boundUnassignGame}
                            confirmLabel="Unassign"
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Excluded Games ({excludedGames.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {excludedGames.length === 0 ? (
            <p className="text-sm text-muted-foreground">No excluded games.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Game</TableHead>
                  <TableHead>Center</TableHead>
                  <TableHead>Started</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {excludedGames.map((g) => (
                  <TableRow key={g.id}>
                    <TableCell>
                      <Link
                        href={
                          g.gameType === "lb" ? `/laserball/games/${g.slug}` : `/games/${g.slug}`
                        }
                        className="hover:underline font-medium"
                      >
                        {formatGameName(g.description, g.startTime)}
                      </Link>
                    </TableCell>
                    <TableCell>{g.centerName}</TableCell>
                    <TableCell className="tabular-nums">{formatDateTime(g.startTime)}</TableCell>
                    <TableCell className="capitalize">{g.outcome}</TableCell>
                    <TableCell className="text-right">
                      {/* Removing clears only game.competition_id, which would strand the
                          match slot, so a slotted game has to be unassigned first. */}
                      {g.inMatch ? (
                        <Badge variant="outline">In match</Badge>
                      ) : (
                        <DeleteEntityButton
                          id={g.id}
                          label={formatGameName(g.description, g.startTime)}
                          description="This removes the game from the competition. The game itself is not deleted."
                          action={boundRemoveGame}
                          confirmLabel="Remove"
                        />
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
