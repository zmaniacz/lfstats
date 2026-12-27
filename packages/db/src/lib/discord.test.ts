// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import {
  discordGameMessage,
  discordMatchMessage,
  discordNightMessage,
  discordTestMessage,
  escapeDiscordMarkdown,
  ingestedGameTargets,
  normalizeDiscordWebhookUrl,
  postDiscordWebhook,
  type DiscordGameInput,
  type DiscordMatchInput,
  type DiscordMessage,
  type DiscordNightInput,
} from "./discord";

const siteUrl = "https://lfstats.com";
const hookUrl = "https://discord.com/api/webhooks/123/abc-DEF_1";

/** The one card's colour, and each block's text and logo. */
function card(message: DiscordMessage) {
  const [{ accent_color, components }] = message.components;
  const blocks = components.flatMap((c): { text: string; logo: string | null }[] =>
    c.type === 10
      ? [{ text: c.content, logo: null }]
      : c.type === 9
        ? [{ text: c.components[0].content, logo: c.accessory.media.url }]
        : [],
  );
  return { color: accent_color, blocks };
}

const firstGame: DiscordMatchInput = {
  siteUrl,
  url: "/games/4-19-20261102190000",
  competitionSlug: "summer-league",
  forfeit: false,
  team1LogoUrl: "https://img.test/ice",
  team2LogoUrl: null,
  scoreboard: {
    gameType: "sm5",
    competitionName: "Summer League",
    roundName: "Round 2",
    matchNumber: 3,
    team1: { names: ["Ice_Cold"], points: 2 },
    team2: { names: ["Fire"], points: 0 },
    games: [
      {
        label: "G1",
        team1Score: 41200,
        team2Score: 45000,
        team1Colour: 1,
        team2Colour: 2,
        winner: "team1",
      },
    ],
    latestIndex: 0,
    winner: "incomplete",
  },
};

const finalGame: DiscordMatchInput = {
  ...firstGame,
  scoreboard: {
    ...firstGame.scoreboard,
    team1: { names: ["Ice_Cold"], points: 4 },
    team2: { names: ["Fire"], points: 2 },
    games: [
      ...firstGame.scoreboard.games,
      {
        label: "G2",
        team1Score: 39000,
        team2Score: 31000,
        team1Colour: 2,
        team2Colour: 1,
        winner: "team2",
      },
    ],
    latestIndex: 1,
    winner: "team1",
  },
};

test("only Discord webhook URLs are accepted, in canonical form", () => {
  assert.equal(normalizeDiscordWebhookUrl(` ${hookUrl} `), hookUrl);
  assert.equal(
    normalizeDiscordWebhookUrl("https://ptb.discord.com/api/v10/webhooks/123/abc-DEF_1/?wait=true"),
    hookUrl,
  );
  assert.equal(normalizeDiscordWebhookUrl(`${hookUrl}?thread_id=9`), `${hookUrl}?thread_id=9`);
  for (const bad of [
    "",
    "http://discord.com/api/webhooks/123/abc",
    "https://discord.com.evil.test/api/webhooks/123/abc",
    "https://user@discord.com/api/webhooks/123/abc",
    "https://discord.com:8443/api/webhooks/123/abc",
    "https://192.168.1.1/api/webhooks/123/abc",
    "https://discord.com/api/webhooks/123",
    "https://discord.com/api/webhooks/123/abc/github",
    `${hookUrl}?thread_id=x`,
  ]) {
    assert.equal(normalizeDiscordWebhookUrl(bad), null, bad);
  }
});

test("a first game names the game winner but no match winner", () => {
  const { color, blocks } = card(discordMatchMessage(firstGame));
  assert.equal(color, 0xef4444);
  assert.deepEqual(blocks, [
    {
      text:
        "-# [Summer League](https://lfstats.com/standings?competition=summer-league)" +
        " · Round 2 · Match 3 · Game 1\n" +
        // Won on result, despite the lower score.
        "### [Ice\\_Cold won Game 1 but is behind by 3,800 points]" +
        "(https://lfstats.com/games/4-19-20261102190000)",
      logo: null,
    },
    {
      text: "**Ice\\_Cold** · 2 match points\n🔴 Game 1: **41,200** (W)",
      logo: "https://img.test/ice",
    },
    { text: "**Fire** · 0 match points\n🟢 Game 1: 45,000", logo: null },
  ]);
});

test("a first game says how far ahead its winner is", () => {
  const heading = (team1Score: number, winner: "team1" | "team2" | null) => {
    const [game] = firstGame.scoreboard.games;
    const scoreboard = { ...firstGame.scoreboard, games: [{ ...game, team1Score, winner }] };
    return card(discordMatchMessage({ ...firstGame, scoreboard })).blocks[0].text.split("\n")[1];
  };
  assert.match(heading(46234, "team1"), /\[Ice\\_Cold won Game 1 and is ahead by \+1,234 points\]/);
  assert.match(heading(44999, "team2"), /\[Fire won Game 1 and is ahead by \+1 point\]/);
  assert.match(heading(45000, "team1"), /\[Ice\\_Cold won Game 1 and is level on points\]/);
  assert.match(heading(45000, null), /\[Game 1 was a draw\]/);
});

test("a final game names the match winner, and follows the colour swap", () => {
  const { color, blocks } = card(discordMatchMessage(finalGame));
  assert.deepEqual(blocks[0].text.split("\n").slice(1), [
    "### [🏆 Ice\\_Cold won the match 4–2 by +4,200 points](https://lfstats.com/games/4-19-20261102190000)",
    "Fire won Game 2",
  ]);
  assert.equal(color, 0x22c55e);
  assert.equal(
    blocks[1].text,
    "**Ice\\_Cold** · 4 match points\n🔴 Game 1: **41,200** (W)\n🟢 Game 2: 39,000",
  );
});

test("a forfeit says who forfeited", () => {
  const { blocks } = card(discordMatchMessage({ ...firstGame, forfeit: true }));
  assert.match(blocks[0].text, /\n### \[Fire forfeited Game 1 to Ice\\_Cold\]/);
});

test("a Laserball match is reported whole, with a tie", () => {
  const half = (label: string, a: number, b: number) => ({
    label,
    team1Score: a,
    team2Score: b,
    team1Colour: 11,
    team2Colour: 12,
    winner: null,
  });
  const { blocks } = card(
    discordMatchMessage({
      ...firstGame,
      scoreboard: {
        ...firstGame.scoreboard,
        gameType: "lb",
        team1: { names: ["Ice_Cold"], points: 3 },
        team2: { names: ["Fire"], points: 3 },
        games: [half("H1", 3, 2), half("OT1", 0, 1)],
        latestIndex: -1,
        winner: "draw",
      },
    }),
  );
  assert.match(blocks[0].text, / · Round 2 · Match 3\n### \[🤝 Match tied 3–3\]/);
  assert.equal(blocks[1].text, "**Ice\\_Cold** · 3 goals\n🔥 Half 1: 3\n🔥 Overtime 1: 0");
});

const socialGame: DiscordGameInput = {
  siteUrl,
  gameType: "sm5",
  gameSlug: "4-19-20261102190000",
  centerName: "Loveland",
  startDate: "Nov 2",
  startTime: "17:30",
  outcome: "elimination",
  competitionName: null,
  teams: [
    { name: "Fire Team", colourEnum: 11, score: 50000, result: "loss" },
    { name: "Ice Team", colourEnum: 12, score: 40000, result: "win" },
  ],
  topGuns: [],
};

test("a game outside a match lists the winner first, by result", () => {
  const { color, blocks } = card(discordGameMessage(socialGame));
  assert.equal(color, 0x3b82f6);
  assert.deepEqual(
    blocks.map((b) => b.text),
    [
      "### [SM5 - Game @ 17:30](https://lfstats.com/games/4-19-20261102190000)\n" +
        "🏆 **Ice Team won** by elimination\n" +
        "🧊 Ice Team: **40,000**\n" +
        "🔥 Fire Team: **50,000**\n" +
        "-# Loveland · Nov 2",
    ],
  );
});

test("top guns follow the scores, in their team's colour", () => {
  const topGuns = [
    { callsign: "Ice_Man", position: 2, colourEnum: 12, value: 24.082 },
    { callsign: "Maverick", position: 1, colourEnum: 11, value: 17.7 },
  ];
  const { blocks } = card(discordGameMessage({ ...socialGame, topGuns }));
  assert.ok(!blocks[0].text.includes("Loveland"));
  assert.equal(
    blocks[1].text,
    "**Top Guns**\n" +
      "🧊 **Ice\\_Man** · Heavy · 24.08 MVP\n" +
      "🔥 **Maverick** · Commander · 17.70 MVP\n" +
      "-# Loveland · Nov 2",
  );

  const scorers = [
    { callsign: "Goose", position: null, colourEnum: 11, value: 4 },
    { callsign: "Iceman", position: null, colourEnum: 12, value: 1 },
  ];
  const laserball = discordGameMessage({ ...socialGame, gameType: "lb", topGuns: scorers });
  assert.match(
    card(laserball).blocks[1].text,
    /^\*\*Top Guns\*\*\n🔥 \*\*Goose\*\* · 4 goals\n🧊 \*\*Iceman\*\* · 1 goal\n/,
  );
});

const nightCard = (playerId: string | null, callsign: string, mvp: number, medicHits: number) => ({
  playerId,
  callsign,
  mvp,
  medicHits,
  position: 2,
  colourEnum: 11,
  gameSlug: "4-19-20261223204316",
  startTime: "20:43",
});
const night: DiscordNightInput = {
  siteUrl,
  centerName: "Loveland",
  centerSlug: "4-19",
  date: "2026-12-23",
  dateLabel: "Wed, Dec 23",
  sm5Games: 2,
  lbGames: 1,
  scorecards: [
    nightCard("a", "Ace", 25, 1),
    nightCard("a", "Ace", 5, 2),
    nightCard("b", "Bo_b", 18, 3),
    nightCard("b", "Bo_b", 17, 0),
    nightCard(null, "Guest", 4, 9),
  ],
};

test("a night names its best game, best average and most medic hits", () => {
  const { blocks } = card(discordNightMessage(night));
  assert.deepEqual(
    blocks.map((b) => b.text),
    [
      "### [Loveland - Nightly stats are ready](https://lfstats.com/nightly?center=4-19&date=2026-12-23)\n" +
        "Wed, Dec 23 · 2 SM5 games · 1 Laserball game",
      "🎯 **Highest game MVP**\n" +
        "🔥 **Ace** · Heavy · 25.00 MVP · [Game @ 20:43](https://lfstats.com/games/4-19-20261223204316)\n" +
        "📈 **Highest average MVP**\n**Bo\\_b** · 17.50 MVP over 2 games\n" +
        // A tie names both; the guest is left out, as on the nightly page.
        "💉 **Most medic hits**\n**Ace**, **Bo\\_b** · 3 medic hits",
      "[Laserball nightly stats](https://lfstats.com/nightly-lb?center=4-19&date=2026-12-23)",
    ],
  );
});

test("a Laserball-only night links to its own page, without MVP awards", () => {
  const { blocks } = card(discordNightMessage({ ...night, sm5Games: 0, scorecards: [] }));
  assert.equal(blocks.length, 1);
  assert.match(
    blocks[0].text,
    /\/nightly-lb\?center=4-19&date=2026-12-23\)\nWed, Dec 23 · 1 Laser/,
  );
});

test("messages stay inside Discord's limits and never ping", () => {
  const message = discordGameMessage({
    ...socialGame,
    centerName: "x\n".repeat(400),
    competitionName: "_".repeat(400),
    teams: Array.from({ length: 14 }, () => ({ ...socialGame.teams[0], name: "_".repeat(400) })),
  });
  const { text } = card(message).blocks[0];
  assert.ok(text.length < 4000);
  // Competition, heading, outcome, ten teams and the footer: line breaks in names are gone.
  assert.equal(text.split("\n").length, 13);
  assert.deepEqual(message.allowed_mentions, { parse: [] });
  const laserball = card(discordGameMessage({ ...socialGame, gameType: "lb" })).blocks[0].text;
  assert.match(
    laserball,
    /^### \[Laserball - Game @ 17:30\]\(https:\/\/lfstats.com\/laserball\/games\//,
  );
  assert.equal(escapeDiscordMarkdown("a_b*[c](d)"), "a\\_b\\*\\[c\\]\\(d\\)");
});

test("routing: matches wait for assignment, and a shared channel hears once", () => {
  const center = { id: "c", url: "u1" };
  const comp = (over: object) => ({ id: "k", url: "u2", active: true, hasMatches: true, ...over });
  const ids = (competition: Parameters<typeof ingestedGameTargets>[0]["competition"]) =>
    ingestedGameTargets({ center, competition }).map((t) => t.id);
  assert.deepEqual(ids(null), ["c"]);
  assert.deepEqual(ids(comp({})), ["c"]);
  assert.deepEqual(ids(comp({ hasMatches: false })), ["c", "k"]);
  assert.deepEqual(ids(comp({ hasMatches: false, active: false })), ["c"]);
  assert.deepEqual(ids(comp({ url: "u1" })), []);
  assert.deepEqual(ids(comp({ url: "u1", hasMatches: false })), ["k"]);
  assert.deepEqual(ids(comp({ url: "u1", active: false })), ["c"]);
});

afterEach(() => mock.restoreAll());

test("posting retries a rate limit once, and keeps the URL out of errors", async () => {
  const message = discordTestMessage(siteUrl, "Loveland");
  const replies = [
    new Response(null, { status: 429, headers: { "retry-after": "0.01" } }),
    new Response("{}", { status: 200 }),
    Response.json({ message: "Unknown Webhook" }, { status: 404 }),
  ];
  const fetchMock = mock.method(globalThis, "fetch", async () => {
    const reply = replies.shift();
    if (!reply) throw new TypeError(`fetch failed: ${hookUrl}`);
    return reply;
  });
  assert.deepEqual(await postDiscordWebhook(hookUrl, message), { ok: true });
  assert.equal(fetchMock.mock.callCount(), 2);

  for (const calls of [3, 4]) {
    const result = await postDiscordWebhook(hookUrl, message);
    assert.equal(result.ok, false);
    assert.ok(!JSON.stringify(result).includes("abc-DEF_1"));
    assert.equal(fetchMock.mock.callCount(), calls);
  }
});
