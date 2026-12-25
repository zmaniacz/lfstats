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

export type DiscordEmbed = {
  author?: { name: string; url?: string };
  title: string;
  url?: string;
  description?: string;
  color?: number;
  thumbnail?: { url: string };
  fields?: { name: string; value: string; inline: boolean }[];
  footer?: { text: string };
};

export type DiscordMessage = {
  username: string;
  avatar_url: string;
  allowed_mentions: { parse: [] };
  embeds: DiscordEmbed[];
};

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

/** Discord rejects the whole message if a title or author name is longer than this. */
const MAX_TITLE = 256;
/** Discord's limit is ten: a header and one per team. */
const MAX_TEAM_EMBEDS = 9;

function clip(text: string): string {
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1)}…` : text;
}

/** Team names and descriptions are free text, so an underscore must not turn into italics. */
export function escapeDiscordMarkdown(text: string): string {
  return text.replace(/[\\*_~`|>#[\]()]/g, "\\$&");
}

function formatScore(score: number | null): string {
  return score === null ? "—" : score.toLocaleString("en-US");
}

function discordMessage(siteUrl: string, embeds: DiscordEmbed[]): DiscordMessage {
  return {
    username: "LFstats",
    avatar_url: `${siteUrl}/icons/icon-512.png`,
    // A team called "@everyone" must not ping the server.
    allowed_mentions: { parse: [] },
    embeds,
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

/** A game added to a match: a header with the outcome, then a card per side in its colour. */
export function discordMatchMessage(input: DiscordMatchInput): DiscordMessage {
  const { siteUrl, scoreboard: s } = input;
  const isLb = s.gameType === "lb";
  const names = {
    team1: escapeDiscordMarkdown(s.team1.names.join(" & ")),
    team2: escapeDiscordMarkdown(s.team2.names.join(" & ")),
  };
  // A Laserball match is reported whole, so it has no single latest game.
  const latest = s.games[s.latestIndex];
  // Sides swap colours between games, so the cards take the newest game's.
  const colours = latest ?? s.games.at(-1);
  const gameName = latest?.label.replace(/^G(\d+)$/, "Game $1");

  const lines: string[] = [];
  if (latest && gameName) {
    if (!latest.winner) lines.push(`${gameName} was a draw`);
    else {
      const loser = latest.winner === "team1" ? "team2" : "team1";
      lines.push(
        input.forfeit
          ? `**${names[loser]}** forfeited ${gameName} to **${names[latest.winner]}**`
          : `**${names[latest.winner]}** won ${gameName}`,
      );
    }
  }
  if (s.winner === "team1" || s.winner === "team2") {
    lines.push(`🏆 **${names[s.winner]} won the match**`);
  } else if (s.winner === "draw") {
    lines.push(isLb ? "🤝 **Match tied**" : "🤝 **Match drawn**");
  }

  const highlight =
    s.winner === "team1" || s.winner === "team2" ? s.winner : (latest?.winner ?? null);
  const colourOf = (side: "team1" | "team2") =>
    side === "team1" ? colours?.team1Colour : colours?.team2Colour;

  const sideEmbed = (side: "team1" | "team2"): DiscordEmbed => {
    const logoUrl = side === "team1" ? input.team1LogoUrl : input.team2LogoUrl;
    return {
      title: clip(`${s.winner === side ? "🏆 " : ""}${names[side]}`),
      color: teamStyle(colourOf(side)).hex,
      ...(logoUrl ? { thumbnail: { url: logoUrl } } : {}),
      fields: [
        ...s.games.map((g) => {
          const colour = side === "team1" ? g.team1Colour : g.team2Colour;
          const score = formatScore(side === "team1" ? g.team1Score : g.team2Score);
          return {
            name: g.label
              .replace(/^G(\d+)$/, "Game $1")
              .replace(/^H(\d+)$/, "Half $1")
              .replace(/^OT(\d+)$/, "Overtime $1"),
            value: `${teamStyle(colour).emoji} ${g.winner === side ? `**${score}** (W)` : score}`,
            inline: true,
          };
        }),
        {
          name: isLb ? "Total goals" : "Match points",
          value: `**${s[side].points}**`,
          inline: true,
        },
      ],
    };
  };

  return discordMessage(siteUrl, [
    {
      author: {
        name: clip(s.competitionName),
        url: `${siteUrl}/standings?competition=${encodeURIComponent(input.competitionSlug)}`,
      },
      title: clip(
        [escapeDiscordMarkdown(s.roundName), `Match ${s.matchNumber}`, gameName]
          .filter(Boolean)
          .join(" · "),
      ),
      url: `${siteUrl}${input.url}`,
      ...(lines.length > 0 ? { description: lines.join("\n") } : {}),
      color: highlight ? teamStyle(colourOf(highlight)).hex : NEUTRAL_STYLE.hex,
    },
    sideEmbed("team1"),
    sideEmbed("team2"),
  ]);
}

export type DiscordGameInput = {
  siteUrl: string;
  gameType: "sm5" | "lb";
  gameSlug: string;
  description: string | null;
  centerName: string;
  /** Center-local wall clock, already formatted by the database: "Dec 25, 7:40 pm". */
  startedAt: string;
  outcome: string;
  competitionName: string | null;
  teams: {
    name: string;
    colourEnum: number;
    /** Includes the elimination bonus and penalties, like every score on the site. */
    score: number | null;
    result: "win" | "loss" | "draw" | null;
  }[];
};

/** A game outside a match: a header with the winner, then a card per team in its colour. */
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
    ? `🏆 **${escapeDiscordMarkdown(winner.name)} won**` +
      (input.outcome === "elimination" ? " by elimination" : "")
    : teams.some((t) => t.result === "draw")
      ? "🤝 **Draw**"
      : null;

  return discordMessage(siteUrl, [
    {
      ...(input.competitionName ? { author: { name: clip(input.competitionName) } } : {}),
      title: clip(
        escapeDiscordMarkdown(input.description || (isLb ? "Laserball game" : "Space Marines 5")),
      ),
      url: `${siteUrl}${isLb ? "/laserball/games" : "/games"}/${input.gameSlug}`,
      ...(outcome ? { description: outcome } : {}),
      color: teamStyle(winner?.colourEnum).hex,
      footer: { text: `${input.centerName} · ${input.startedAt}` },
    },
    ...teams.slice(0, MAX_TEAM_EMBEDS).map((t) => ({
      title: clip(`${teamStyle(t.colourEnum).emoji} ${escapeDiscordMarkdown(t.name)}`),
      description: `**${formatScore(t.score)}**${isLb ? (t.score === 1 ? " goal" : " goals") : ""}`,
      color: teamStyle(t.colourEnum).hex,
    })),
  ]);
}

export function discordTestMessage(siteUrl: string, ownerName: string): DiscordMessage {
  return discordMessage(siteUrl, [
    {
      title: "LFstats is connected",
      description: `Game results for **${escapeDiscordMarkdown(ownerName)}** will be posted here.`,
      color: 0x22c55e,
    },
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
