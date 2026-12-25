// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import {
  discordGameMessage,
  discordMatchMessage,
  discordTestMessage,
  escapeDiscordMarkdown,
  ingestedGameTargets,
  normalizeDiscordWebhookUrl,
  postDiscordWebhook,
  type DiscordGameInput,
  type DiscordMatchInput,
} from "./discord";

const siteUrl = "https://lfstats.com";
const hookUrl = "https://discord.com/api/webhooks/123/abc-DEF_1";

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
        team1Score: 30000,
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
  const [header, team1, team2] = discordMatchMessage(firstGame).embeds;
  assert.equal(header.author?.name, "Summer League");
  assert.equal(header.title, "Round 2 · Match 3 · Game 1");
  assert.equal(header.url, "https://lfstats.com/games/4-19-20261102190000");
  // Won on result, despite the lower score.
  assert.equal(header.description, "**Ice\\_Cold** won Game 1");
  assert.equal(header.color, 0xef4444);
  assert.deepEqual(team1.thumbnail, { url: "https://img.test/ice" });
  assert.equal(team2.thumbnail, undefined);
  assert.equal(team2.color, 0x22c55e);
  assert.deepEqual(
    team1.fields?.map((f) => [f.name, f.value]),
    [
      ["Game 1", "🔴 **41,200** (W)"],
      ["Match points", "**2**"],
    ],
  );
});

test("a final game names the match winner, and follows the colour swap", () => {
  const [header, team1, team2] = discordMatchMessage(finalGame).embeds;
  assert.equal(header.description, "**Fire** won Game 2\n🏆 **Ice\\_Cold won the match**");
  assert.equal(header.color, 0x22c55e);
  assert.equal(team1.title, "🏆 Ice\\_Cold");
  assert.equal(team1.color, 0x22c55e);
  assert.equal(team2.color, 0xef4444);
  assert.equal(team1.fields?.[0].value, "🔴 **41,200** (W)");
  assert.equal(team1.fields?.[1].value, "🟢 30,000");
});

test("a forfeit says who forfeited", () => {
  const [header] = discordMatchMessage({ ...firstGame, forfeit: true }).embeds;
  assert.equal(header.description, "**Fire** forfeited Game 1 to **Ice\\_Cold**");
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
  const [header, team1] = discordMatchMessage({
    ...firstGame,
    scoreboard: {
      ...firstGame.scoreboard,
      gameType: "lb",
      games: [half("H1", 3, 2), half("OT1", 0, 1)],
      latestIndex: -1,
      winner: "draw",
    },
  }).embeds;
  assert.equal(header.title, "Round 2 · Match 3");
  assert.equal(header.description, "🤝 **Match tied**");
  assert.deepEqual(
    team1.fields?.map((f) => f.name),
    ["Half 1", "Overtime 1", "Total goals"],
  );
});

const socialGame: DiscordGameInput = {
  siteUrl,
  gameType: "sm5",
  gameSlug: "4-19-20261102190000",
  description: null,
  centerName: "Loveland",
  startedAt: "Nov 2, 7:00 pm",
  outcome: "elimination",
  competitionName: null,
  teams: [
    { name: "Fire Team", colourEnum: 11, score: 50000, result: "loss" },
    { name: "Ice Team", colourEnum: 12, score: 40000, result: "win" },
  ],
};

test("a game outside a match lists the winner first, by result", () => {
  const [header, first, second] = discordGameMessage(socialGame).embeds;
  assert.equal(header.description, "🏆 **Ice Team won** by elimination");
  assert.equal(header.footer?.text, "Loveland · Nov 2, 7:00 pm");
  assert.equal(header.author, undefined);
  assert.equal(first.title, "🧊 Ice Team");
  assert.equal(first.description, "**40,000**");
  assert.equal(second.color, 0xdc2626);
});

test("messages stay inside Discord's limits and never ping", () => {
  const message = discordGameMessage({
    ...socialGame,
    description: "x".repeat(400),
    teams: Array.from({ length: 14 }, () => ({ ...socialGame.teams[0], name: "@everyone" })),
  });
  assert.equal(message.embeds.length, 10);
  assert.equal(message.embeds[0].title.length, 256);
  assert.deepEqual(message.allowed_mentions, { parse: [] });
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
