// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { and, asc, desc, eq, gt, or, sql } from "drizzle-orm";
import { db } from "../client";
import {
  ingestedGameTargets,
  type DiscordGameInput,
  type DiscordPostResult,
  type WebhookTarget,
} from "../lib/discord";
import {
  center,
  competition,
  competitionMatchGame,
  discordWebhook,
  game,
  lbGameTeam,
  lbScorecard,
  notificationOutbox,
  sm5GameTeam,
  sm5Scorecard,
} from "../schema";
import { hasMatchStructure } from "./admin";

export type DiscordWebhookOwner = { type: "center" | "competition"; id: string };

function ownerColumn(owner: DiscordWebhookOwner) {
  return owner.type === "center" ? discordWebhook.centerId : discordWebhook.competitionId;
}

/** What an admin page may show. The URL is a secret, so it stays on the server. */
export type DiscordWebhookStatus = { lastError: string | null };

export async function getDiscordWebhookStatus(
  owner: DiscordWebhookOwner,
): Promise<DiscordWebhookStatus | null> {
  const [row] = await db
    .select({ lastError: discordWebhook.lastError })
    .from(discordWebhook)
    .where(eq(ownerColumn(owner), owner.id));
  return row ?? null;
}

/** Includes the secret URL: only for sending. */
export async function getDiscordWebhook(owner: DiscordWebhookOwner): Promise<WebhookTarget | null> {
  const [row] = await db
    .select({ id: discordWebhook.id, url: discordWebhook.url })
    .from(discordWebhook)
    .where(eq(ownerColumn(owner), owner.id));
  return row ?? null;
}

/** `url` must already have been through `normalizeDiscordWebhookUrl`. */
export async function setDiscordWebhook(owner: DiscordWebhookOwner, url: string): Promise<void> {
  await db
    .insert(discordWebhook)
    .values({
      url,
      ...(owner.type === "center" ? { centerId: owner.id } : { competitionId: owner.id }),
    })
    .onConflictDoUpdate({ target: ownerColumn(owner), set: { url, lastError: null } });
}

export async function deleteDiscordWebhook(owner: DiscordWebhookOwner): Promise<void> {
  await db.delete(discordWebhook).where(eq(ownerColumn(owner), owner.id));
}

/** Matches on the URL too, so a slow failure can't mark a webhook replaced in the meantime. */
export async function recordDiscordResult(
  target: WebhookTarget,
  result: DiscordPostResult,
): Promise<void> {
  await db
    .update(discordWebhook)
    .set({ lastError: result.ok ? null : result.error })
    .where(and(eq(discordWebhook.id, target.id), eq(discordWebhook.url, target.url)));
}

/**
 * Queues the Discord post for a newly ingested game, if its center or competition has a webhook.
 * Aborted games and games over two days old are skipped, so uploading a backlog doesn't flood a
 * channel. (Two days, not one, because start_time is center-local.) Never throws: the game is
 * already committed.
 */
export async function enqueueDiscordGame(gameId: string): Promise<void> {
  try {
    const [row] = await db
      .select({ competitionId: game.competitionId })
      .from(game)
      .innerJoin(
        discordWebhook,
        or(
          eq(discordWebhook.centerId, game.centerId),
          eq(discordWebhook.competitionId, game.competitionId),
        ),
      )
      .where(
        and(
          eq(game.id, gameId),
          eq(game.exclude, false),
          sql`${game.startTime} > localtimestamp - interval '2 days'`,
        ),
      )
      .limit(1);
    if (!row) return;

    await db
      .insert(notificationOutbox)
      .values({
        kind: "discord_game",
        competitionId: row.competitionId,
        dedupeKey: `discord_game:${gameId}`,
        payload: { gameId },
      })
      .onConflictDoNothing();
  } catch (err) {
    console.warn(`Discord post not queued for ${gameId}: ${(err as Error).message}`);
  }
}

export type DiscordGamePost = {
  targets: WebhookTarget[];
  game: Omit<DiscordGameInput, "siteUrl">;
  /** Set when the game already fills a match slot, which says who the teams are. */
  match: { competitionId: string; matchId: string } | null;
};

const TOP_GUNS = 3;

/** The best players of a game, by MVP or by goals in Laserball, where only scorers count. */
async function getTopGuns(gameId: string, isLb: boolean): Promise<DiscordGameInput["topGuns"]> {
  if (isLb) {
    return db
      .select({
        callsign: lbScorecard.callsign,
        colourEnum: lbGameTeam.colourEnum,
        position: sql<null>`null`,
        value: lbScorecard.goals,
      })
      .from(lbScorecard)
      .innerJoin(lbGameTeam, eq(lbGameTeam.id, lbScorecard.teamId))
      .where(
        and(
          eq(lbScorecard.gameId, gameId),
          eq(lbGameTeam.isNeutral, false),
          gt(lbScorecard.goals, 0),
        ),
      )
      .orderBy(
        desc(lbScorecard.goals),
        desc(sql`${lbScorecard.assists1} + ${lbScorecard.assists2}`),
        asc(lbScorecard.id),
      )
      .limit(TOP_GUNS);
  }
  return db
    .select({
      callsign: sm5Scorecard.callsign,
      colourEnum: sm5GameTeam.colourEnum,
      position: sm5Scorecard.position,
      value: sm5Scorecard.mvpPoints,
    })
    .from(sm5Scorecard)
    .innerJoin(sm5GameTeam, eq(sm5GameTeam.id, sm5Scorecard.teamId))
    .where(and(eq(sm5Scorecard.gameId, gameId), eq(sm5GameTeam.isNeutral, false)))
    .orderBy(desc(sm5Scorecard.mvpPoints), desc(sm5Scorecard.score), asc(sm5Scorecard.id))
    .limit(TOP_GUNS);
}

/** Null if the game was deleted or excluded since it was queued. */
export async function getDiscordGamePost(gameId: string): Promise<DiscordGamePost | null> {
  const [row] = await db
    .select({
      centerId: game.centerId,
      competitionId: game.competitionId,
      type: game.type,
      gameSlug: sql<string>`concat(${center.countryCode}::text, '-', ${center.siteCode}::text, '-', to_char(${game.startTime}, 'YYYYMMDDHH24MISS'))`,
      centerName: center.name,
      startDate: sql<string>`to_char(${game.startTime}, 'Mon FMDD')`,
      startTime: sql<string>`to_char(${game.startTime}, 'HH24:MI')`,
      outcome: game.outcome,
      competitionName: competition.name,
      competitionState: competition.state,
      competitionFormat: competition.format,
      matchId: competitionMatchGame.matchId,
    })
    .from(game)
    .innerJoin(center, eq(center.id, game.centerId))
    .leftJoin(competition, eq(competition.id, game.competitionId))
    .leftJoin(competitionMatchGame, eq(competitionMatchGame.gameId, game.id))
    .where(and(eq(game.id, gameId), eq(game.exclude, false)));
  if (!row) return null;

  const isLb = row.type === "lb";
  const [centerHook, competitionHook, teams, topGuns] = await Promise.all([
    getDiscordWebhook({ type: "center", id: row.centerId }),
    row.competitionId ? getDiscordWebhook({ type: "competition", id: row.competitionId }) : null,
    isLb
      ? db
          .select({
            name: lbGameTeam.name,
            colourEnum: lbGameTeam.colourEnum,
            score: lbGameTeam.score,
            result: lbGameTeam.result,
          })
          .from(lbGameTeam)
          .where(and(eq(lbGameTeam.gameId, gameId), eq(lbGameTeam.isNeutral, false)))
          .orderBy(asc(lbGameTeam.tdfTeamIndex))
      : db
          .select({
            name: sm5GameTeam.name,
            colourEnum: sm5GameTeam.colourEnum,
            score: sql<
              number | null
            >`${sm5GameTeam.score} + coalesce(${sm5GameTeam.eliminationBonus}, 0) + coalesce(${sm5GameTeam.penaltyScore}, 0)`,
            result: sm5GameTeam.result,
          })
          .from(sm5GameTeam)
          .where(and(eq(sm5GameTeam.gameId, gameId), eq(sm5GameTeam.isNeutral, false)))
          .orderBy(asc(sm5GameTeam.tdfTeamIndex)),
    row.competitionId ? [] : getTopGuns(gameId, isLb),
  ]);

  return {
    targets: ingestedGameTargets({
      center: centerHook,
      competition: competitionHook && {
        ...competitionHook,
        active: row.competitionState === "active",
        hasMatches: row.competitionFormat !== null && hasMatchStructure(row.competitionFormat),
      },
    }),
    game: {
      gameType: isLb ? "lb" : "sm5",
      gameSlug: row.gameSlug,
      centerName: row.centerName,
      startDate: row.startDate,
      startTime: row.startTime,
      outcome: row.outcome,
      competitionName: row.competitionName,
      teams,
      topGuns,
    },
    match:
      row.matchId && row.competitionId
        ? { competitionId: row.competitionId, matchId: row.matchId }
        : null,
  };
}
