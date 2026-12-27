// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

/**
 * Discord webhook messages. Kept free of the db client so the rules can be unit-tested directly;
 * see docs/Notifications_Spec.md.
 */

import { setTimeout as sleep } from "node:timers/promises";
import type { LiveMatchScoreboard } from "../queries/live-events";

// ---------------------------------------------------------------------------
// Webhook URLs
// ---------------------------------------------------------------------------

const DISCORD_HOSTS = ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"];

/**
 * The canonical form of a webhook URL, or null if it isn't one. The worker posts to whatever an
 * admin saves, so without this check it could be aimed at the LAN. `thread_id` is kept, since it
 * is how a webhook posts to a thread; every other parameter is dropped.
 */
export function normalizeDiscordWebhookUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return null;
  if (!DISCORD_HOSTS.includes(url.hostname)) return null;
  const match = /^\/api\/(?:v\d+\/)?webhooks\/(\d+)\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
  if (!match) return null;
  const threadId = url.searchParams.get("thread_id");
  if (threadId !== null && !/^\d+$/.test(threadId)) return null;
  return (
    `https://discord.com/api/webhooks/${match[1]}/${match[2]}` +
    (threadId ? `?thread_id=${threadId}` : "")
  );
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** The parts of Discord's component layout used here. Unlike an embed, it fits a logo per team. */
type TextDisplay = { type: 10; content: string };
type Section = {
  type: 9;
  components: TextDisplay[];
  accessory: { type: 11; media: { url: string } };
};
type Separator = { type: 14 };
export type DiscordCard = {
  type: 17;
  accent_color: number;
  components: (TextDisplay | Section | Separator)[];
};

export type DiscordMessage = {
  username: string;
  avatar_url: string;
  allowed_mentions: { parse: [] };
  flags: number;
  components: [DiscordCard];
};

/** Tells Discord the message is made of components, not embeds. */
const IS_COMPONENTS_V2 = 1 << 15;

/** Sidebar colour and emoji per `colour_enum`. The hexes follow TEAM_COLORS in the web app. */
const TEAM_STYLES: Readonly<Record<number, { hex: number; emoji: string }>> = {
  1: { hex: 0xef4444, emoji: "🔴" },
  2: { hex: 0x22c55e, emoji: "🟢" },
  3: { hex: 0xfacc15, emoji: "🟡" },
  4: { hex: 0x3b82f6, emoji: "🔵" },
  5: { hex: 0x06b6d4, emoji: "🩵" },
  6: { hex: 0xa855f7, emoji: "🟣" },
  7: { hex: 0xe5e7eb, emoji: "⚪" },
  8: { hex: 0xf97316, emoji: "🟠" },
  9: { hex: 0xf472b4, emoji: "🩷" },
  10: { hex: 0x111827, emoji: "⚫" },
  11: { hex: 0xdc2626, emoji: "🔥" },
  12: { hex: 0x3b82f6, emoji: "🧊" },
  13: { hex: 0x22c55e, emoji: "🌿" },
  14: { hex: 0xa78bfa, emoji: "🔮" },
  15: { hex: 0xa855f7, emoji: "🌈" },
  17: { hex: 0xef4444, emoji: "🔴" },
  18: { hex: 0x3b82f6, emoji: "🔵" },
};
const NEUTRAL_STYLE = { hex: 0x6b7280, emoji: "▫️" };

function teamStyle(colourEnum: number | undefined) {
  return (colourEnum === undefined ? undefined : TEAM_STYLES[colourEnum]) ?? NEUTRAL_STYLE;
}

/** Discord rejects a message with over 4,000 characters of text, so names and teams are capped. */
const MAX_NAME = 100;
const MAX_TEAMS = 10;

/** Team names and descriptions are free text, so an underscore must not turn into italics. */
export function escapeDiscordMarkdown(text: string): string {
  return text.replace(/[\\*_~`|>#[\]()]/g, "\\$&");
}

/** Free text made safe to put on one line of a message. */
function plain(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  // Clipped before escaping, so a backslash is never cut off from what it escapes.
  return escapeDiscordMarkdown(line.length > MAX_NAME ? `${line.slice(0, MAX_NAME - 1)}…` : line);
}

function formatScore(score: number | null): string {
  return score === null ? "—" : score.toLocaleString("en-US");
}

function textBlock(lines: (string | null)[]): TextDisplay {
  return { type: 10, content: lines.filter((line) => line !== null).join("\n") };
}

const SEPARATOR: Separator = { type: 14 };

function discordMessage(
  siteUrl: string,
  color: number,
  components: DiscordCard["components"],
): DiscordMessage {
  return {
    username: "LFstats",
    avatar_url: `${siteUrl}/icons/icon-512.png`,
    // A team called "@everyone" must not ping the server.
    allowed_mentions: { parse: [] },
    flags: IS_COMPONENTS_V2,
    components: [{ type: 17, accent_color: color, components }],
  };
}

export type DiscordMatchInput = {
  siteUrl: string;
  /** Path on the site: the game page, or the standings for a forfeit. */
  url: string;
  competitionSlug: string;
  forfeit: boolean;
  team1LogoUrl: string | null;
  team2LogoUrl: string | null;
  scoreboard: LiveMatchScoreboard;
};

function formatPoints(points: number): string {
  return `${points.toLocaleString("en-US")} point${points === 1 ? "" : "s"}`;
}

/** What the game did to the match: who leads and by how much, or the final match score. */
function matchHeading(
  { scoreboard: s, forfeit }: DiscordMatchInput,
  names: { team1: string; team2: string },
  gameName: string | undefined,
): { heading: string; detail: string | null } {
  const isLb = s.gameType === "lb";
  const latest = s.games[s.latestIndex];
  // Team 1's lead in score over the whole match, which is what decides an SM5 match.
  const lead = s.games.reduce((sum, g) => sum + (g.team1Score ?? 0) - (g.team2Score ?? 0), 0);

  let game: string | null = null;
  if (latest && gameName) {
    if (!latest.winner) game = `${gameName} was a draw`;
    else {
      const loser = latest.winner === "team1" ? "team2" : "team1";
      game = forfeit
        ? `${names[loser]} forfeited ${gameName} to ${names[latest.winner]}`
        : `${names[latest.winner]} won ${gameName}`;
    }
  }

  if (s.winner === "team1" || s.winner === "team2") {
    const loser = s.winner === "team1" ? "team2" : "team1";
    // A Laserball match score is already the goals, so the difference would say nothing new.
    const margin = isLb || lead === 0 ? "" : ` by +${formatPoints(Math.abs(lead))}`;
    return {
      heading: `🏆 ${names[s.winner]} won the match ${s[s.winner].points}–${s[loser].points}${margin}`,
      detail: game,
    };
  }
  if (s.winner === "draw") {
    const drawn = isLb ? "Match tied" : "Match drawn";
    return { heading: `🤝 ${drawn} ${s.team1.points}–${s.team2.points}`, detail: game };
  }
  if (!game) return { heading: `${names.team1} vs ${names.team2}`, detail: null };
  if (forfeit || !latest?.winner) return { heading: game, detail: null };

  // An elimination can win a game on the lower score, so the winner isn't always ahead.
  const winnerLead = latest.winner === "team1" ? lead : -lead;
  const standing =
    winnerLead > 0
      ? `is ahead by +${formatPoints(winnerLead)}`
      : winnerLead < 0
        ? `is behind by ${formatPoints(-winnerLead)}`
        : "is level on points";
  return { heading: `${game} ${winnerLead < 0 ? "but" : "and"} ${standing}`, detail: null };
}

/** A game added to a match: the outcome, then each side with its logo and scores. */
export function discordMatchMessage(input: DiscordMatchInput): DiscordMessage {
  const { siteUrl, scoreboard: s } = input;
  const isLb = s.gameType === "lb";
  const names = {
    team1: plain(s.team1.names.join(" & ")),
    team2: plain(s.team2.names.join(" & ")),
  };
  // A Laserball match is reported whole, so it has no single latest game.
  const latest = s.games[s.latestIndex];
  // Sides swap colours between games, so the card takes the newest game's.
  const colours = latest ?? s.games.at(-1);
  const gameName = latest?.label.replace(/^G(\d+)$/, "Game $1");

  const { heading, detail } = matchHeading(input, names, gameName);

  const highlight =
    s.winner === "team1" || s.winner === "team2" ? s.winner : (latest?.winner ?? null);
  const colourOf = (side: "team1" | "team2") =>
    side === "team1" ? colours?.team1Colour : colours?.team2Colour;

  const sideBlock = (side: "team1" | "team2"): TextDisplay | Section => {
    const logoUrl = side === "team1" ? input.team1LogoUrl : input.team2LogoUrl;
    const points = s[side].points;
    const unit = isLb ? "goal" : "match point";
    const text = textBlock([
      `**${names[side]}** · ${points} ${unit}${points === 1 ? "" : "s"}`,
      ...s.games.map((g) => {
        const colour = side === "team1" ? g.team1Colour : g.team2Colour;
        const score = formatScore(side === "team1" ? g.team1Score : g.team2Score);
        const label = g.label
          .replace(/^G(\d+)$/, "Game $1")
          .replace(/^H(\d+)$/, "Half $1")
          .replace(/^OT(\d+)$/, "Overtime $1");
        return `${teamStyle(colour).emoji} ${label}: ${g.winner === side ? `**${score}** (W)` : score}`;
      }),
    ]);
    return logoUrl
      ? { type: 9, components: [text], accessory: { type: 11, media: { url: logoUrl } } }
      : text;
  };

  const context = [plain(s.roundName), `Match ${s.matchNumber}`, gameName]
    .filter(Boolean)
    .join(" · ");
  const standingsUrl = `${siteUrl}/standings?competition=${encodeURIComponent(input.competitionSlug)}`;
  return discordMessage(
    siteUrl,
    highlight ? teamStyle(colourOf(highlight)).hex : NEUTRAL_STYLE.hex,
    [
      textBlock([
        `-# [${plain(s.competitionName)}](${standingsUrl}) · ${context}`,
        `### [${heading}](${siteUrl}${input.url})`,
        detail,
      ]),
      SEPARATOR,
      sideBlock("team1"),
      sideBlock("team2"),
    ],
  );
}

const POSITION_NAMES: Readonly<Record<number, string>> = {
  1: "Commander",
  2: "Heavy",
  3: "Scout",
  4: "Ammo",
  5: "Medic",
};

export type DiscordGameInput = {
  siteUrl: string;
  gameType: "sm5" | "lb";
  gameSlug: string;
  centerName: string;
  /** Center-local, already formatted by the database: "Dec 25" and "17:30". */
  startDate: string;
  startTime: string;
  outcome: string;
  competitionName: string | null;
  teams: {
    name: string;
    colourEnum: number;
    /** Includes the elimination bonus and penalties, like every score on the site. */
    score: number | null;
    result: "win" | "loss" | "draw" | null;
  }[];
  /** Best first, by MVP or by goals in Laserball. Empty unless it is a social game. */
  topGuns: {
    callsign: string;
    colourEnum: number;
    /** Null in Laserball, which has no positions. */
    position: number | null;
    /** MVP points, or goals in Laserball. */
    value: number;
  }[];
};

/** A game outside a match: the winner, then a line per team. */
export function discordGameMessage(input: DiscordGameInput): DiscordMessage {
  const { siteUrl } = input;
  const isLb = input.gameType === "lb";
  // By result first: an eliminated team can outscore the winner.
  const teams = [...input.teams].sort(
    (a, b) =>
      Number(b.result === "win") - Number(a.result === "win") || (b.score ?? 0) - (a.score ?? 0),
  );
  const winner = teams.find((t) => t.result === "win");
  const outcome = winner
    ? `🏆 **${plain(winner.name)} won**` +
      (input.outcome === "elimination" ? " by elimination" : "")
    : teams.some((t) => t.result === "draw")
      ? "🤝 **Draw**"
      : null;

  const title = `${isLb ? "Laserball" : "SM5"} - Game @ ${input.startTime}`;
  const gameUrl = `${siteUrl}${isLb ? "/laserball/games" : "/games"}/${input.gameSlug}`;
  const footer = `-# ${plain(input.centerName)} · ${input.startDate}`;
  const topGuns = input.topGuns.map((p) =>
    [
      `${teamStyle(p.colourEnum).emoji} **${plain(p.callsign)}**`,
      p.position === null ? null : POSITION_NAMES[p.position],
      isLb ? `${p.value} goal${p.value === 1 ? "" : "s"}` : `${p.value.toFixed(2)} MVP`,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  return discordMessage(siteUrl, teamStyle(winner?.colourEnum).hex, [
    textBlock([
      input.competitionName ? `-# ${plain(input.competitionName)}` : null,
      `### [${title}](${gameUrl})`,
      outcome,
      ...teams.slice(0, MAX_TEAMS).map((t) => {
        const unit = isLb ? (t.score === 1 ? " goal" : " goals") : "";
        return `${teamStyle(t.colourEnum).emoji} ${plain(t.name)}: **${formatScore(t.score)}**${unit}`;
      }),
      topGuns.length === 0 ? footer : null,
    ]),
    ...(topGuns.length > 0 ? [SEPARATOR, textBlock(["**Top Guns**", ...topGuns, footer])] : []),
  ]);
}

export type DiscordNightScorecard = {
  /** Null for a guest. */
  playerId: string | null;
  callsign: string;
  position: number;
  colourEnum: number;
  mvp: number;
  medicHits: number;
  gameSlug: string;
  /** Center-local "17:30". */
  startTime: string;
};

export type DiscordNightInput = {
  siteUrl: string;
  centerName: string;
  centerSlug: string;
  /** YYYY-MM-DD, as the nightly page takes it. */
  date: string;
  /** The same date for reading: "Wed, Dec 23". */
  dateLabel: string;
  sm5Games: number;
  lbGames: number;
  /** One per player per social SM5 game. */
  scorecards: DiscordNightScorecard[];
};

const NIGHT_COLOUR = 0xfacc15;
const MAX_TIED = 3;

function best<T>(items: T[], value: (item: T) => number): T | undefined {
  return items.reduce<T | undefined>(
    (top, item) => (top === undefined || value(item) > value(top) ? item : top),
    undefined,
  );
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** The end of a center's social night: its best players, linking to the nightly stats. */
export function discordNightMessage(input: DiscordNightInput): DiscordMessage {
  const { siteUrl } = input;
  const query = `center=${encodeURIComponent(input.centerSlug)}&date=${input.date}`;
  const sm5Url = `${siteUrl}/nightly?${query}`;
  const lbUrl = `${siteUrl}/nightly-lb?${query}`;

  // Grouped as the nightly page does, so the numbers match it: guests by callsign.
  const byPlayer = new Map<string, DiscordNightScorecard[]>();
  for (const card of input.scorecards) {
    const key = card.playerId ?? `guest:${card.callsign}`;
    byPlayer.set(key, [...(byPlayer.get(key) ?? []), card]);
  }
  const players = [...byPlayer.values()].map((cards) => ({
    callsign: plain(cards[0].callsign),
    isGuest: cards[0].playerId === null,
    games: cards.length,
    averageMvp: cards.reduce((sum, c) => sum + c.mvp, 0) / cards.length,
    medicHits: cards.reduce((sum, c) => sum + c.medicHits, 0),
  }));

  const awards: string[] = [];
  const topGame = best(input.scorecards, (c) => c.mvp);
  if (topGame) {
    const gameLink = `[Game @ ${topGame.startTime}](${siteUrl}/games/${topGame.gameSlug})`;
    awards.push(
      "🎯 **Highest game MVP**",
      [
        `${teamStyle(topGame.colourEnum).emoji} **${plain(topGame.callsign)}**`,
        POSITION_NAMES[topGame.position],
        `${topGame.mvp.toFixed(2)} MVP`,
        gameLink,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }
  const topAverage = best(players, (p) => p.averageMvp);
  if (topAverage) {
    awards.push(
      "📈 **Highest average MVP**",
      `**${topAverage.callsign}** · ${topAverage.averageMvp.toFixed(2)} MVP over ${count(topAverage.games, "game")}`,
    );
  }
  // The nightly page's medic hits table leaves guests out.
  const members = players.filter((p) => !p.isGuest);
  const mostMedicHits = Math.max(0, ...members.map((p) => p.medicHits));
  if (mostMedicHits > 0) {
    const tied = members.filter((p) => p.medicHits === mostMedicHits);
    const names = tied.slice(0, MAX_TIED).map((p) => `**${p.callsign}**`);
    const more = tied.length - names.length;
    awards.push(
      "💉 **Most medic hits**",
      `${names.join(", ")}${more > 0 ? ` +${more} more` : ""} · ${count(mostMedicHits, "medic hit")}`,
    );
  }

  const hasSm5 = input.sm5Games > 0;
  const games = [
    hasSm5 ? count(input.sm5Games, "SM5 game") : null,
    input.lbGames > 0 ? count(input.lbGames, "Laserball game") : null,
  ].filter(Boolean);
  return discordMessage(siteUrl, NIGHT_COLOUR, [
    textBlock([
      `### [${plain(input.centerName)} - Nightly stats are ready](${hasSm5 ? sm5Url : lbUrl})`,
      `${input.dateLabel} · ${games.join(" · ")}`,
    ]),
    ...(awards.length > 0 ? [SEPARATOR, textBlock(awards)] : []),
    ...(hasSm5 && input.lbGames > 0 ? [textBlock([`[Laserball nightly stats](${lbUrl})`])] : []),
  ]);
}

export function discordTestMessage(siteUrl: string, ownerName: string): DiscordMessage {
  return discordMessage(siteUrl, 0x22c55e, [
    textBlock([
      "### LFstats is connected",
      `Game results for **${plain(ownerName)}** will be posted here.`,
    ]),
  ]);
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

export type WebhookTarget = { id: string; url: string };

/**
 * Where a newly ingested game is posted. A competition with matches posts when a game is assigned
 * to one (`match_game`), because only then are the teams known, so its webhook is left out here.
 * A center and a competition can share a channel, and it must not hear about a game twice.
 */
export function ingestedGameTargets(input: {
  center: WebhookTarget | null;
  competition: (WebhookTarget & { active: boolean; hasMatches: boolean }) | null;
}): WebhookTarget[] {
  const { center, competition } = input;
  const targets: WebhookTarget[] = [];
  const sharedChannel = center !== null && center.url === competition?.url;
  if (center && !(sharedChannel && competition?.active)) {
    targets.push({ id: center.id, url: center.url });
  }
  if (competition?.active && !competition.hasMatches) {
    targets.push({ id: competition.id, url: competition.url });
  }
  return targets;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

const POST_TIMEOUT_MS = 10_000;
const DEFAULT_RETRY_MS = 2_000;
const MAX_RETRY_MS = 10_000;

export type DiscordPostResult = { ok: true } | { ok: false; error: string };

async function discordError(response: Response): Promise<string> {
  if (response.status === 401 || response.status === 404) {
    return "Discord doesn't recognise this webhook. It may have been deleted.";
  }
  const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
  const detail = typeof body?.message === "string" ? `: ${body.message.slice(0, 200)}` : "";
  return `Discord answered ${response.status}${detail}`;
}

/**
 * Posts to a webhook. Never throws, and never puts the URL in an error, because it is a secret.
 * Retries once when Discord says it did not take the message; a timeout is not retried, since the
 * message may have arrived.
 */
export async function postDiscordWebhook(
  webhookUrl: string,
  message: DiscordMessage,
): Promise<DiscordPostResult> {
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      const url = new URL(webhookUrl);
      // Makes Discord confirm the message was posted, rather than just accepted.
      url.searchParams.set("wait", "true");
      // Without this, Discord ignores components from a webhook that no app owns.
      url.searchParams.set("with_components", "true");
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(message),
        redirect: "error",
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, error: "Couldn't reach Discord." };
    }
    if (response.ok) return { ok: true };

    const retryable = response.status === 429 || response.status >= 500;
    const retryAfter = Number(response.headers.get("retry-after")) * 1_000 || DEFAULT_RETRY_MS;
    if (!retryable || attempt > 1 || retryAfter > MAX_RETRY_MS) {
      return { ok: false, error: await discordError(response) };
    }
    await sleep(retryAfter);
  }
}
