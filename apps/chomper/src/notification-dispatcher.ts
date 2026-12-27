// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

/**
 * Drains notification_outbox and sends Web Push messages and Discord webhook posts. It runs beside the SQS loop in the
 * worker, not inside it, because that loop blocks on its long poll and on each file. See
 * docs/Notifications_Spec.md.
 */

import { setTimeout as sleep } from "node:timers/promises";
import {
  TEST_NOTIFICATION_MESSAGE,
  autoAssignReviewMessage,
  bracketMatchupMessage,
  claimDueNotifications,
  deletePushSubscriptions,
  discordGameMessage,
  discordMatchMessage,
  discordNightMessage,
  getAutoAssignReview,
  getBracketMatchupInput,
  getCompetitionById,
  getCompetitionMatchResults,
  getCompetitionUnassignedGamesForAdmin,
  getDiscordGamePost,
  getDiscordNightPost,
  getDiscordWebhook,
  getLbCompetitionMatchResults,
  getMatchGameRecipients,
  getPushRecipient,
  getTeamLogoUrl,
  getUnassignedGameRecipients,
  lbMatchGameMessage,
  markPushDelivered,
  matchGameMessage,
  postDiscordWebhook,
  pruneNotificationOutbox,
  publishLiveEvent,
  pushFailureAction,
  recordDiscordResult,
  recordNotificationDelivery,
  skipNotifications,
  unassignedGamesMessage,
  type DiscordMatchInput,
  type DiscordMessage,
  type LiveMatchScoreboard,
  type NotificationMessage,
  type PushRecipient,
  type WebhookTarget,
} from "@lfstats/db";
import { sendNotification, setVapidDetails, WebPushError } from "web-push";

const POLL_MS = 5_000;
const PRUNE_MS = 3_600_000;
const SEND_CONCURRENCY = 10;
const SEND_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 2_000;
// The alert is about work waiting now, so it isn't worth delivering much later than this.
const UNASSIGNED_TTL_SECONDS = 6 * 3_600;
const MATCH_TTL_SECONDS = 3_600;

type SendResult = "sent" | "gone" | "failed";

function statusOf(err: unknown): number | undefined {
  return err instanceof WebPushError ? err.statusCode : undefined;
}

async function sendOne(
  recipient: PushRecipient,
  message: NotificationMessage,
  ttl: number,
  retried = false,
): Promise<SendResult> {
  try {
    await sendNotification(
      { endpoint: recipient.endpoint, keys: { p256dh: recipient.p256dh, auth: recipient.auth } },
      JSON.stringify(message),
      { TTL: ttl, urgency: "high", timeout: SEND_TIMEOUT_MS },
    );
    return "sent";
  } catch (err) {
    const status = statusOf(err);
    const action = pushFailureAction(status);
    if (action === "delete") return "gone";
    if (action === "retry" && !retried) {
      await sleep(RETRY_DELAY_MS);
      return sendOne(recipient, message, ttl, true);
    }
    // The endpoint is a bearer secret, and WebPushError carries it, so log the status alone.
    console.error(`Push to subscription ${recipient.id} failed with status ${status}`);
    return "failed";
  }
}

async function deliver(
  outboxIds: string[],
  recipients: PushRecipient[],
  message: NotificationMessage,
  ttl: number,
): Promise<void> {
  const sent: string[] = [];
  const gone: string[] = [];
  let failed = 0;

  for (let i = 0; i < recipients.length; i += SEND_CONCURRENCY) {
    const batch = recipients.slice(i, i + SEND_CONCURRENCY);
    const results = await Promise.all(batch.map((r) => sendOne(r, message, ttl)));
    results.forEach((result, index) => {
      if (result === "sent") sent.push(batch[index].id);
      else if (result === "gone") gone.push(batch[index].id);
      else failed += 1;
    });
  }

  await markPushDelivered(sent);
  await deletePushSubscriptions(gone);
  await recordNotificationDelivery(outboxIds, recipients.length, failed);
  console.log(
    `Notification ${message.tag}: ${sent.length} sent, ${gone.length} expired, ${failed} failed`,
  );
}

async function dispatchUnassignedGames(competitionId: string, outboxIds: string[]): Promise<void> {
  const competition = await getCompetitionById(competitionId);
  if (competition?.state !== "active") {
    await skipNotifications(outboxIds, "competition not active");
    return;
  }

  const unassigned = await getCompetitionUnassignedGamesForAdmin(competitionId);
  if (unassigned.length === 0) {
    await skipNotifications(outboxIds, "already assigned");
    return;
  }

  await deliver(
    outboxIds,
    await getUnassignedGameRecipients(competition.hostCenterId),
    unassignedGamesMessage({
      id: competition.id,
      name: competition.name,
      slug: competition.slug,
      count: unassigned.length,
    }),
    UNASSIGNED_TTL_SECONDS,
  );
}

type OutboxRow = Awaited<ReturnType<typeof claimDueNotifications>>[number];

async function dispatchAutoAssignReview(row: OutboxRow): Promise<void> {
  const competition = row.competitionId ? await getCompetitionById(row.competitionId) : null;
  if (competition?.state !== "active") {
    await skipNotifications([row.id], "competition not active");
    return;
  }

  // Read at send time: an admin may already have unassigned the game or rostered them.
  const review = await getAutoAssignReview(row.payload.gameId ?? "");
  if (!review) {
    await skipNotifications([row.id], "no longer assigned");
    return;
  }
  if (review.unrostered.length === 0) {
    await skipNotifications([row.id], "players rostered");
    return;
  }

  await deliver(
    [row.id],
    await getUnassignedGameRecipients(competition.hostCenterId),
    autoAssignReviewMessage({
      competitionName: competition.name,
      gameId: row.payload.gameId!,
      gameSlug: review.gameSlug,
      roundName: review.roundName,
      matchNumber: review.matchNumber,
      gameNumber: review.gameNumber,
      callsigns: review.unrostered.map((p) => p.callsign),
    }),
    UNASSIGNED_TTL_SECONDS,
  );
}

/** A bracket match's teams are known: "Championship: Winners Final" / "Ice v Fire, 3:40 pm". */
async function dispatchBracketMatchup(row: OutboxRow): Promise<void> {
  const competition = row.competitionId ? await getCompetitionById(row.competitionId) : null;
  if (competition?.state !== "active") {
    await skipNotifications([row.id], "competition not active");
    return;
  }
  // Read at send time: a result may have been undone, or the bracket unpublished, since.
  const input = await getBracketMatchupInput(row.payload.matchId ?? "");
  if (!input) {
    await skipNotifications([row.id], "teams no longer known");
    return;
  }
  await deliver(
    [row.id],
    await getMatchGameRecipients(competition.id),
    bracketMatchupMessage(input),
    MATCH_TTL_SECONDS,
  );
}

type MatchNotification = {
  message: NotificationMessage;
  scoreboard: LiveMatchScoreboard;
  discord: DiscordMatchInput;
};

function siteUrl(): string {
  return process.env.LFSTATS_SITE_URL ?? "https://lfstats.com";
}

/** Null without a logo, or without the image bucket's configuration: the post is fine without. */
function logoUrl(id: string | null, hasLogo: boolean, version: number): string | null {
  if (!id || !hasLogo) return null;
  try {
    return getTeamLogoUrl(id, version);
  } catch (err) {
    console.warn(`Team logo left out: ${(err as Error).message}`);
    return null;
  }
}

/** Never throws: Discord must not hold up or fail the notifications queued behind it. */
async function postToDiscord(targets: WebhookTarget[], message: DiscordMessage): Promise<number> {
  const results = await Promise.all(
    targets.map(async (target) => {
      const result = await postDiscordWebhook(target.url, message);
      if (!result.ok) console.warn(`Discord webhook ${target.id} failed: ${result.error}`);
      await recordDiscordResult(target, result).catch((err: unknown) => {
        console.warn(`Discord result not recorded: ${(err as Error).message}`);
      });
      return result.ok;
    }),
  );
  return results.filter((ok) => !ok).length;
}

function gameWinner(team1Result: string | null, team2Result: string | null) {
  // From the result, never the scores: an eliminated team can outscore the winner.
  if (team1Result === "win") return "team1" as const;
  if (team2Result === "win") return "team2" as const;
  return null;
}

async function sm5MatchMessage(
  competition: { id: string; name: string; slug: string },
  payload: OutboxRow["payload"],
): Promise<MatchNotification | null> {
  const results = await getCompetitionMatchResults(competition.id, undefined, "all");
  const match = results.find((m) => m.matchId === payload.matchId);
  const game = match?.games.find((g) => g.gameId === payload.gameId);
  // Gone means an admin undid the assignment, or excluded the game, before the next poll.
  if (!match || !game) return null;

  const sideNames = (name: string, partners: { name: string }[]) => [
    name,
    ...partners.map((p) => p.name),
  ];
  const sideName = (name: string, partners: { name: string }[]) =>
    sideNames(name, partners).join(" & ");
  const games = [...match.games].sort((a, b) => a.gameNumber - b.gameNumber);
  const scoreboard: LiveMatchScoreboard = {
    gameType: "sm5",
    competitionName: competition.name,
    roundName: match.roundName,
    matchNumber: match.matchNumber,
    team1: {
      names: sideNames(match.team1Name, match.team1Partners),
      points: match.team1TotalPoints,
    },
    team2: {
      names: sideNames(match.team2Name, match.team2Partners),
      points: match.team2TotalPoints,
    },
    games: games.map((g) => ({
      label: `G${g.gameNumber}`,
      team1Score: g.team1Score,
      team2Score: g.team2Score,
      team1Colour: g.team1ColourEnum,
      team2Colour: g.team2ColourEnum,
      winner: gameWinner(g.team1Result, g.team2Result),
    })),
    latestIndex: games.findIndex((g) => g.gameId === game.gameId),
    winner: match.matchWinner,
  };
  const message = matchGameMessage({
    competitionName: competition.name,
    competitionSlug: competition.slug,
    roundName: match.roundName,
    matchId: match.matchId,
    gameId: game.gameId,
    gameNumber: game.gameNumber,
    gameSlug: game.gameSlug,
    forfeit: payload.forfeit === true,
    team1Name: sideName(match.team1Name, match.team1Partners),
    team2Name: sideName(match.team2Name, match.team2Partners),
    team1Score: game.team1Score,
    team2Score: game.team2Score,
    team1Result: game.team1Result,
    team2Result: game.team2Result,
    team1Points: match.team1TotalPoints,
    team2Points: match.team2TotalPoints,
    matchWinner: match.matchWinner,
  });
  const discord: DiscordMatchInput = {
    siteUrl: siteUrl(),
    url: message.url,
    competitionSlug: competition.slug,
    forfeit: payload.forfeit === true,
    team1LogoUrl: logoUrl(match.team1Id, match.team1HasLogo, match.team1LogoVersion),
    team2LogoUrl: logoUrl(match.team2Id, match.team2HasLogo, match.team2LogoVersion),
    scoreboard,
  };
  return { message, scoreboard, discord };
}

async function lbMatchMessage(
  competition: { id: string; name: string; slug: string },
  payload: OutboxRow["payload"],
): Promise<MatchNotification | null> {
  const [match] = await getLbCompetitionMatchResults(competition.id, {
    matchId: payload.matchId,
  });
  const halves = match?.halves.filter((h) => !h.excluded) ?? [];
  if (!match || match.lbMatchId !== payload.lbMatchId || halves.length === 0) return null;

  const team1Name = match.team1?.name ?? "TBD";
  const team2Name = match.team2?.name ?? "TBD";
  const scoreboard: LiveMatchScoreboard = {
    gameType: "lb",
    competitionName: competition.name,
    roundName: match.roundName,
    matchNumber: match.matchNumber,
    team1: { names: [team1Name], points: match.outcome.team1Goals },
    team2: { names: [team2Name], points: match.outcome.team2Goals },
    games: halves.map((h) => ({
      label: h.half > 2 ? `OT${h.half - 2}` : `H${h.half}`,
      team1Score: h.team1Goals,
      team2Score: h.team2Goals,
      team1Colour: h.team1ColourEnum,
      team2Colour: h.team2ColourEnum,
      winner: h.team1Goals > h.team2Goals ? "team1" : h.team2Goals > h.team1Goals ? "team2" : null,
    })),
    // Both halves are assigned together, so the whole match is the news.
    latestIndex: -1,
    winner:
      match.outcome.winner === 1
        ? "team1"
        : match.outcome.winner === 2
          ? "team2"
          : match.outcome.winner === "tie"
            ? "draw"
            : "incomplete",
  };
  const message = lbMatchGameMessage({
    competitionName: competition.name,
    roundName: match.roundName,
    matchId: match.matchId,
    lbMatchId: match.lbMatchId,
    team1Name,
    team2Name,
    halves,
    team1Goals: match.outcome.team1Goals,
    team2Goals: match.outcome.team2Goals,
    winner: match.outcome.winner,
  });
  const lbLogoUrl = (team: typeof match.team1) =>
    team && logoUrl(team.id, team.hasLogo, team.logoVersion);
  const discord: DiscordMatchInput = {
    siteUrl: siteUrl(),
    url: message.url,
    competitionSlug: competition.slug,
    forfeit: false,
    team1LogoUrl: lbLogoUrl(match.team1),
    team2LogoUrl: lbLogoUrl(match.team2),
    scoreboard,
  };
  return { message, scoreboard, discord };
}

async function dispatchMatchGame(row: OutboxRow): Promise<void> {
  const competition = row.competitionId ? await getCompetitionById(row.competitionId) : null;
  if (competition?.state !== "active") {
    await skipNotifications([row.id], "competition not active");
    return;
  }

  const built = row.payload.lbMatchId
    ? await lbMatchMessage(competition, row.payload)
    : await sm5MatchMessage(competition, row.payload);
  if (!built) {
    await skipNotifications([row.id], "no longer assigned");
    return;
  }
  const { message, scoreboard, discord } = built;

  // Open tabs get a toast whether or not anyone follows the competition.
  await publishLiveEvent({
    type: "match_game",
    competitionId: competition.id,
    ...message,
    scoreboard,
  });
  await deliver([row.id], await getMatchGameRecipients(competition.id), message, MATCH_TTL_SECONDS);

  const webhook = await getDiscordWebhook({ type: "competition", id: competition.id });
  if (webhook) await postToDiscord([webhook], discordMatchMessage(discord));
}

/** A game was ingested: its center's channel hears, and its competition's if it has no matches. */
async function dispatchDiscordGame(row: OutboxRow): Promise<void> {
  const post = await getDiscordGamePost(row.payload.gameId ?? "");
  if (!post) {
    await skipNotifications([row.id], "game gone or excluded");
    return;
  }
  if (post.targets.length === 0) {
    await skipNotifications([row.id], "no webhook for this game");
    return;
  }

  // An auto-assigned game already has a match, so the center sees the teams and match score too.
  const competition = post.match ? await getCompetitionById(post.match.competitionId) : null;
  const match =
    post.match && competition
      ? await sm5MatchMessage(competition, {
          matchId: post.match.matchId,
          gameId: row.payload.gameId,
        })
      : null;
  const failed = await postToDiscord(
    post.targets,
    match
      ? discordMatchMessage(match.discord)
      : discordGameMessage({ siteUrl: siteUrl(), ...post.game }),
  );
  await recordNotificationDelivery([row.id], post.targets.length, failed);
}

/** A center has gone an hour without a new social game: its channel gets the night's summary. */
async function dispatchDiscordNight(row: OutboxRow): Promise<void> {
  const { centerId, date } = row.payload;
  const post = centerId && date ? await getDiscordNightPost(centerId, date) : null;
  if (!post) {
    await skipNotifications([row.id], "no webhook or no social games");
    return;
  }
  const failed = await postToDiscord(
    [post.target],
    discordNightMessage({ siteUrl: siteUrl(), ...post.night }),
  );
  await recordNotificationDelivery([row.id], 1, failed);
}

async function dispatchDue(): Promise<void> {
  const due = await claimDueNotifications();

  const stale = due.filter((row) => row.stale);
  await skipNotifications(
    stale.map((row) => row.id),
    "stale",
  );

  // Rows for one competition collapse into a single alert.
  const unassignedByCompetition = new Map<string, string[]>();
  const discordGames: OutboxRow[] = [];
  const discordNights: OutboxRow[] = [];
  for (const row of due) {
    if (row.stale) continue;
    if (row.kind === "test") {
      const recipient = await getPushRecipient(row.payload.subscriptionId ?? "");
      if (recipient) await deliver([row.id], [recipient], TEST_NOTIFICATION_MESSAGE, 60);
      else await skipNotifications([row.id], "subscription gone");
    } else if (row.kind === "match_game") {
      await dispatchMatchGame(row);
    } else if (row.kind === "auto_assign_review") {
      await dispatchAutoAssignReview(row);
    } else if (row.kind === "bracket_matchup") {
      await dispatchBracketMatchup(row);
    } else if (row.kind === "discord_game") {
      discordGames.push(row);
    } else if (row.kind === "discord_night") {
      discordNights.push(row);
    } else if (row.competitionId) {
      const ids = unassignedByCompetition.get(row.competitionId) ?? [];
      unassignedByCompetition.set(row.competitionId, [...ids, row.id]);
    }
  }

  for (const [competitionId, ids] of unassignedByCompetition) {
    await dispatchUnassignedGames(competitionId, ids);
  }

  // Last, so a slow Discord doesn't hold up anyone's push.
  for (const row of discordGames) await dispatchDiscordGame(row);
  for (const row of discordNights) await dispatchDiscordNight(row);
}

/** Runs until `signal` aborts. Without VAPID keys it stops at once and the outbox just waits. */
export async function runNotificationDispatcher(signal: AbortSignal): Promise<void> {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) {
    console.log("Notification dispatcher disabled: VAPID keys are not set");
    return;
  }
  setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  console.log("Notification dispatcher started");

  let lastPrune = 0;
  while (!signal.aborted) {
    try {
      await dispatchDue();
      if (Date.now() - lastPrune >= PRUNE_MS) {
        await pruneNotificationOutbox();
        lastPrune = Date.now();
      }
    } catch (err) {
      console.error(`Notification dispatch failed: ${(err as Error).message}`);
    }
    await sleep(POLL_MS, undefined, { signal }).catch(() => {});
  }
}
