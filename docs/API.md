# Public API Reference

Routes live under `https://lfstats.com/api/` in `apps/web/src/app/api/**/route.ts` and are backed
by query functions in `packages/db/src/queries/`.

Everything here is an unauthenticated GET **except `POST` and `DELETE /api/videos`** and the
**TDF upload routes**, which require an API key — see [Video routes](#post-apivideos) and
[TDF uploads](#post-apiuploads) below.

The one piece of data that is not public is **player profile pictures**. They are returned only
by `GET /api/competitions/[slug]/stats`, and only to a key with `picture:read` — see
[Player pictures](#player-pictures-player_picture_url).

---

## `GET /api/games`

Returns a list of played games (SM5 and/or Laserball) with a link to the raw TDF file in the
`lfstats-modern-archive` S3 bucket. Intended as a feed for external consumers to pull newly
played games without scraping the site.

Defined in `apps/web/src/app/api/games/route.ts`, backed by `getGamesForExport` in
`packages/db/src/queries/games.ts`.

### Query parameters

| Param         | Required | Format                                       | Default           | Description                                    |
| ------------- | -------- | -------------------------------------------- | ----------------- | ---------------------------------------------- |
| `start_date`  | no       | `YYYY-MM-DD`                                 | see date defaults | Inclusive start of the date range (local time) |
| `end_date`    | no       | `YYYY-MM-DD`                                 | see date defaults | Inclusive end of the date range (local time)   |
| `game_type`   | no       | `sm5` \| `lb`                                | both              | Filter to one game type                        |
| `center`      | no       | center slug, e.g. `4-23`                     | all centers       | Filter to one center                           |
| `competition` | no       | competition slug, e.g. `internationals_2026` | all games         | Filter to one competition's games              |

Games with `exclude = true` are always omitted. Competition games are included.

### Date defaults

Without `competition`, an omitted `start_date` defaults to 10 days before today and an omitted
`end_date` defaults to today. This rolling window keeps the unfiltered feed small.

**`competition` opts out of that window**: when `competition` is supplied and a date bound is
omitted, that bound is left unbounded, so `?competition=<slug>` alone returns every game in the
competition regardless of how long ago it was played. Explicit `start_date`/`end_date` values
still apply on top of the competition filter, and each bound is independent — you can pass just
one.

### Response

```json
{
  "data": [
    {
      "game_slug": "4-23-20260712155024",
      "center_slug": "4-23",
      "timestamp": "2026-07-12T15:50:24.000Z",
      "game_type": "sm5",
      "tdf_url": "https://lfstats-modern-archive.s3.us-west-1.amazonaws.com/4-23-20260712155024.tdf",
      "competition_slug": "2026-mlaa",
      "round_number": 2,
      "match_number": 7,
      "game_number": 1
    }
  ]
}
```

Sorted by `timestamp` descending. `timestamp` is the game's stored local start time — no timezone
conversion is applied (see root `CLAUDE.md`'s "no UTC conversion" convention), but note that
`NextResponse.json` serializes JS `Date` values with a `Z` suffix regardless.

`game_slug` is the game's [slug](#game-slugs) — the same value `POST /api/videos` expects, so a
consumer can feed this route's output straight back into the video routes.

`competition_slug` is `null` for social games. `round_number`, `match_number` and `game_number`
come from the competition's match schedule (`competition_match_game` → `competition_match` →
`competition_round`) and are `null` both for social games and for competition games that haven't
been assigned to a match.

### Errors

`400` with `{ "error": "..." }` for an unparseable `start_date`/`end_date`, an invalid
`game_type`, a `center` slug that doesn't match any center, or a `competition` slug that doesn't
match any competition.

### Example — all filters combined

```
https://lfstats.com/api/games?start_date=2026-07-01&end_date=2026-07-12&game_type=lb&center=4-23
```

Laserball games at center `4-23` played between 2026-07-01 and 2026-07-12 inclusive.

---

## `GET /api/games/[slug]`

Returns one game's header and its full entity roster — who and what was on the field, not how
they did. Keyed by the public [game slug](#game-slugs); both SM5 and Laserball resolve.

Defined in `apps/web/src/app/api/games/[game]/route.ts`, backed by `getGameSummaryBySlug` in
`packages/db/src/queries/games.ts`.

No query parameters. `404` with `{ "error": "Not found" }` for a malformed or unknown slug.

### Response

```json
{
  "game_slug": "4-19-20260805223932",
  "game_type": "sm5",
  "tdf_url": "https://lfstats-modern-archive.s3.us-west-1.amazonaws.com/4-19-20260805223932.tdf",
  "start_date": "2026-08-05",
  "start_time": "22:39:32",
  "scheduled_length": "15:00",
  "actual_length": "15:00",
  "center_slug": "4-19",
  "center_name": "Loveland",
  "teams": [
    {
      "name": "Earth Team",
      "colour_enum": 13,
      "is_neutral": false,
      "players": [{ "ipl_id": "#jRw9Q93", "codename": "Burnt_lettuce" }]
    },
    { "name": "Neutral", "colour_enum": 0, "is_neutral": true, "players": [] }
  ],
  "targets": [
    { "entity_id": "@247", "codename": "Beacon (Red Base)", "type": "beacon", "team": "Red Team" }
  ],
  "referees": [{ "ipl_id": null, "entity_id": "@235", "codename": "Zen" }]
}
```

`start_date` and `start_time` split the game's stored local start time — no timezone conversion
(see root `CLAUDE.md`). `scheduled_length` and `actual_length` are `m:ss`, formatted from the
stored millisecond durations.

### Entity groups

Entities are grouped by kind rather than all nested under teams, because a referee belongs to no
team and a target's team says which side _owns_ it, not who played on it.

- **`teams`** — one per team in `tdf_team_index` order, including the neutral team (which
  normally has no players). `players` lists every scorecard on that team, sorted by codename.
- **`targets`** — every non-player target entity in the game (beacons, generators, warbots),
  sorted by hardware id, each with the name of its owning team or `null`. Always `[]` for
  Laserball, which declares no target entities.
- **`referees`** — sorted by codename.

`ipl_id` is the `#xxxxxxx` Laserforce member id; `entity_id` is the `@NNN` center-local hardware
id. See [Appendix C of `TDF_Spec.md`](./TDF_Spec.md) for both formats.

A player's `ipl_id` is `null` for a guest. Guests play under a `@NNN` id that ingest does not
persist on the scorecard, so **a guest is identifiable only by codename** — there is no
`entity_id` to fall back on. Referees carry whichever of the two ids they signed in with.

---

## `GET /api/games/[slug]/stats`

One game in full: the header, every team with every player's stats, penalties, referees, tags,
linked videos, the targets and who destroyed them, and the game's highlights. Where
[`GET /api/games/[slug]`](#get-apigamesslug) says who was on the field, this says how they did.

Defined in `apps/web/src/app/api/games/[game]/stats/route.ts`. It returns the `data` object of the
query API's [`GET /games/{slug}`](Query_API_Spec.md#get-gamesslug) unwrapped, plus a `warnings`
array, and takes the same optional query parameters: `include_penalties` (default `true`),
`include_mvp_components` (default `false`) and `include_highlights` (default **`true`** here). SM5,
Laserball and legacy PDF-era games all resolve; the field lists for each are in that spec.

`404` for a malformed or unknown slug, `400` for an unknown query parameter.

---

## `GET /api/players/[iplId]`

One player's profile. `iplId` is the IPL id with or without its `#` (`/api/players/kzWkJy`), the
same value as in `/players/[iplId]` page URLs. Callsigns are not accepted: this route never
guesses between players. Use [`GET /api/players/averages`](#get-apiplayersaverages) to find an id.

Defined in `apps/web/src/app/api/players/[iplId]/route.ts`, backed by `resolvePlayer` and
`getPlayerStats` in `packages/db/src/queries/analytics/`.

Two optional query parameters:

| Param       | Format                   | Description                                         |
| ----------- | ------------------------ | --------------------------------------------------- |
| `game_type` | `sm5` (default) \| `lb`  | Which game type `overall` and `by_position` cover   |
| `center`    | center slug, e.g. `4-23` | Only games played at this center count in the stats |

```jsonc
{
  "ipl_id": "#kzWkJy",
  "member_id": "3-1-6683", // null if never recorded
  "callsign": "Brew",
  "previous_callsigns": ["RainbowPanthaV2", "YAmIASadBrew"], // most recently used first
  "home_center": { "slug": "4-23", "name": "Syracuse" }, // center with the most games
  "games_played": 428, // SM5 + Laserball, non-excluded
  "last_played": "2026-11-04",
  "game_type": "sm5",
  "center": null, // the `center` slug when given
  "overall": {
    "games": 428, // this game type (and center, when given) only
    "win_rate": 0.593,
    "avg_mvp": 21.02,
    "avg_score": 7255.7,
    "avg_accuracy": 0.776,
    "avg_hit_diff": 1.67,
  },
  "by_position": [{ "position": "commander", "games": 76, "win_rate": 0.697, "avg_mvp": 22.39 }],
  "rating": { "rank": 14, "of": 175, "rating": 1.21 }, // null when not in the global ranking
  "web_url": "https://lfstats.com/players/kzWkJy",
}
```

`overall` and `by_position` hold the query API's default metrics, computed exactly as
[`player_stats`](Query_API_Spec.md#post-player_stats) computes them over every non-excluded game.
With `?game_type=lb`, `overall` holds games, win rate, goals, assists, steals and blocks, and
`by_position` and `rating` are omitted (Laserball has neither). A player with no games of the
requested type comes back with `overall.games: 0` and null metrics.

`center` narrows only `overall` and `by_position`. `home_center`, `games_played`, `last_played`
and `rating` stay career-wide and global; the rating is never per center. A player who never
played at the center comes back with `overall.games: 0`, like a player with no games of the type.

`404` for an unknown IPL id or a `center` slug that matches no center, `400` for an invalid
`game_type`.

---

## `GET /api/centers`

Every center, busiest first. No parameters. Defined in `apps/web/src/app/api/centers/route.ts`,
backed by `listDirectory` in `packages/db/src/queries/analytics/competitions.ts`.

```json
{
  "data": [
    {
      "slug": "4-19",
      "name": "Loveland",
      "short_name": "LLT",
      "city": null,
      "country": null,
      "sm5_games": 2506,
      "laserball_games": 618,
      "legacy_sm5_games": 525,
      "last_played": "2026-11-08"
    }
  ]
}
```

The game counts include excluded games, since they still happened there. `legacy_sm5_games` are
the PDF-era games (see [Legacy_Migration_PDF_Games.md](Legacy_Migration_PDF_Games.md)).

## `GET /api/competitions`

Every competition, newest first. Defined in `apps/web/src/app/api/competitions/route.ts`, backed
by the same `listDirectory`.

| Param       | Format                                             | Description                              |
| ----------- | -------------------------------------------------- | ---------------------------------------- |
| `game_type` | `sm5` \| `lb`                                      | Only this game type                      |
| `year`      | `YYYY`                                             | Only competitions that started that year |
| `category`  | `internationals` \| `tournament` \| `league`       | Only this browsing category              |
| `state`     | `preshow` \| `upcoming` \| `active` \| `completed` | Only this state                          |
| `type`      | `competitive` \| `social`                          | Only this type                           |
| `center`    | center slug, e.g. `4-23`                           | Only competitions this center hosted     |
| `limit`     | 1–200                                              | Default 200                              |

```json
{
  "data": [
    {
      "slug": "internationals_2026",
      "name": "Internationals 2026",
      "type": "competitive",
      "game_type": "sm5",
      "format": "team",
      "category": "internationals",
      "state": "completed",
      "start_date": "2026-07-13",
      "end_date": "2026-07-18",
      "host_center": "4-23",
      "games": 312
    }
  ],
  "truncated": false
}
```

`games` counts the competition's non-excluded games. `400` for an invalid parameter value or an
unknown parameter; `404` for a `center` slug that matches no center.

## `GET /api/rankings`

The global SM5 player ranking, best first: the same board as the site's `/rankings` page
([Player_Rating.md](Player_Rating.md)). Defined in `apps/web/src/app/api/rankings/route.ts`,
backed by `getRankings` in `packages/db/src/queries/analytics/rankings.ts`.

Query parameters: `limit` (1–200, default 100) and `offset` (default 0).

```jsonc
{
  "data": [
    {
      "rank": 1,
      "ipl_id": "#sppDpM3",
      "callsign": "Taipan",
      "rating": 1.644,
      "standard_error": 0.15,
      "rating_group": 6, // players in one group are too close to separate with confidence
      "games_played": 233, // inside the rating window
      "wins": 159,
      "losses": 74,
      "draws": 0,
    },
  ],
  "ranked_players": 175, // everyone ranked, not just this page
  "window_start": "2024-11-10",
  "window_end": "2026-11-10",
  "computed_at": "2026-11-10T08:30:30",
  "model_version": "2026.08",
  "truncated": true, // more ranks follow this page
}
```

`data` is empty, with the window fields null, when no ranking has been computed yet.

---

## `GET /api/live`

A Server-Sent Events stream of live events, for pages that update as games are ingested. Public
and read-only: the events carry only ids and text that the site already shows. Defined in
`apps/web/src/app/api/live/route.ts`; the events come from
`packages/db/src/queries/live-events.ts`.

Each message is `event: <type>` with a JSON `data:` payload. The stream sends a `: ping` comment
every 25 seconds so idle proxies keep it open, and tells the browser to reconnect after 10
seconds if it drops. It is a stream, not a request/response route: open it with `EventSource`.

---

## `GET /api/players/averages`

Returns overall and per-position career averages for every player. Defined in
`apps/web/src/app/api/players/averages/route.ts`, backed by `getPlayerOverallAverages` in
`packages/db/src/queries/players.ts`. Response: `{ "data": [...] }`, one object per player
(`player_IPL_ID`, `player_name`, MVP/accuracy/games-played/games-won broken out overall and per
position — commander/heavy/scout/ammo/medic).

Two optional query parameters:

| Param       | Format                   | Description                                                |
| ----------- | ------------------------ | ---------------------------------------------------------- |
| `game_type` | `sm5` (default) \| `lb`  | Which game type to average; anything else is a `400`       |
| `center`    | center slug, e.g. `4-23` | Only games played at this center count toward the averages |

`center` filters by where the game was played, not by a player's home center: a visiting player
appears with just their games at that center, and players who never played there are left out.
A slug that matches no center is a `404`. Center slugs are listed by
[`GET /api/centers`](#get-apicenters), which also maps each `short_name` to its slug.

`?game_type=lb` returns Laserball career averages instead, from `getLbPlayerAverages` in
`packages/db/src/queries/laserball.ts`, over every non-excluded game including mercenary ones:

```jsonc
{
  "data": [
    {
      "player_IPL_ID": "#bfCFgk8",
      "player_name": "Perc Muncher",
      "games_won": 104,
      "games_played": 222,
      "total_goals": 427,
      "avg_goals": 1.92, // per game; likewise assists, steals, blocks, clears, passes
      "avg_assists": 0.21,
      "avg_steals": 6.18,
      "avg_blocks": 20.23,
      "avg_clears": 0.2,
      "avg_passes": 1.09,
      "avg_possession_ms": 33349.3,
    },
  ],
}
```

---

## `GET /api/games/[game]/replay`

Full SM5 replay data (events, per-tick player states, non-player actors) for one game. `[game]` is
either the internal game UUID (what the game view's replay tab sends) or the public
[game slug](#game-slugs), like its parent [`GET /api/games/[slug]`](#get-apigamesslug). A value
shaped like a UUID is used as-is; anything else is resolved with `getGameBySlug`. Defined in
`apps/web/src/app/api/games/[game]/replay/route.ts` (the directory is named `[game]` because
Next.js requires one name per dynamic segment), backed by `getGameReplayData` in
`packages/db/src/queries/games.ts`. Returns `404` with `{ "error": "Not found" }` for an unknown
UUID or slug, or for a slug that names a Laserball or PDF-era game.

## `GET /api/games/[gameId]/players/[scorecardId]/timeline`

One SM5 player's activity over a game, for the expandable timeline on the game view's scoreboard.
It returns:

- the score, lives and shots series;
- the running step total, or `null` when the TDF carried no step lines;
- step activity: steps per minute in 15-second slices (the trailing partial slice folded into
  the one before it, ending at elimination), plus `maxRate`, the busiest slice of any player in
  the game so every player's lane shares one scale. `null` alongside the step total;
- downtime spans, each classified `resupply` or `down`;
- missile and nuke markers.

Each segment takes either form. The game is the internal game UUID (what the game page sends)
or the public [game slug](#game-slugs). The player is the internal scorecard UUID or the
player's IPL id, with or without its `#`:

```
/api/games/4-23-20261104194503/players/3HcR6fG/timeline
```

A guest has no IPL id, so a guest's timeline is reachable by scorecard UUID only. Defined in
`apps/web/src/app/api/games/[game]/players/[scorecard]/timeline/route.ts`, backed by
`getPlayerTimeline` in `packages/db/src/queries/games.ts`. Returns `404` with
`{ "error": "Not found" }` for an unknown game, a Laserball or PDF-era game, or a player who
isn't in that game.

Downtime spans run from a player's first deactivation to their reactivation. They can add up to
more than the scorecard's `resupply_downtime` + `other_downtime`, because the simulator restarts
its downtime clock when a player is re-deactivated during state 2.

## `GET /api/laserball/games/[gameId]/replay`

Laserball equivalent of the above. The segment accepts either the internal `gameId` (UUID, what
the Laserball game view's replay tab sends) or the public game slug. Defined in
`apps/web/src/app/api/laserball/games/[gameId]/replay/route.ts`, backed by `getLbGameReplayData`
in `packages/db/src/queries/laserball.ts`. Returns `404` with `{ "error": "Not found" }` for an
unknown id or slug, or a slug that names a non-Laserball game.

## `GET /api/laserball/matches/[matchId]/replay`

Replay data for a Laserball **match** — both halves of a two-game match stitched together — keyed
by internal `lb_match` UUID. Backed by `getLbMatchReplayData` in
`packages/db/src/queries/lb-match.ts`. Returns `404` with `{ "error": "Not found" }` for an
unknown `matchId`.

A Laserball match links two games that are the same two teams with sides swapped at the half. Side
identity is match-scoped: `lb_match_game` records which `lb_game_team` row is "Side 1" and "Side 2"
in each half, because the same real-world team normally carries a different colour in each. There
is no persistent Laserball team table — this is a lighter structure than the SM5
`competition_match` model.

---

## `GET /api/competitions/[slug]/stats`

Per-player stats for a competition, keyed by competition slug. Backed by
`getCompetitionPlayerStats` in `packages/db/src/queries/competition-tournament.ts`. `404` if the
slug doesn't match a competition.

### Player pictures (`player_picture_url`)

Each SM5 row carries `team_logo_url` and `player_picture_url`. Logos are public. **Player
pictures are private**: `player_picture_url` is `null` unless the request carries an API key with
the `picture:read` permission (issued at `/admin/api-keys`, sent as for
[`POST /api/videos`](#post-apivideos)):

```
Authorization: Bearer lfs_xxxxxxxxxxxxxxxxxxxx
```

With such a key, each player who has a picture gets a signed URL that **expires after one hour**,
and the response is `Cache-Control: private, no-store`. Fetch the stats again for fresh URLs
rather than storing them. Without a key the route behaves as before, minus the pictures. A key
without `picture:read` also gets `null`; a key that is unknown or revoked is a `401`.

Pictures live in the private `PLAYER_PICTURES_BUCKET` under `player-pictures/<roster entry id>`
(`apps/web/src/lib/player-picture-storage.ts`). Nothing else in the API or the MCP server returns
them, and OAuth tokens never can: `picture:read` exists only on API keys.

For a **solo** competition (`competition.format = 'solo'`) the player list comes from
`competition_player` rather than team rosters, and the per-competition aggregate counts every
non-excluded game assigned to the competition. `team_name` is an empty string and `team_logo_url`
is null for every row, since solo competitions have no teams.

For a **no-scoring** competition (`competition.format = 'none'`) there is no roster of any kind, so
the player list is every player holding a scorecard in one of the competition's non-excluded games.
Game scoping and the empty `team_name` / null `team_logo_url` match the solo case.

For a **Laserball** competition (`competition.game_type = 'lb'`) the response is
`{ "<slug>": [...] }` with no `alltime` key, from `getLbCompetitionPlayerStats` in
`packages/db/src/queries/competition-laserball.ts`: one row per player and the team they played
for, totalled over the competition's non-excluded halves (finals included, mercenary halves left
out). Only players with a half played appear.

```jsonc
{
  "syracuse_laserball_tournament_2026": [
    {
      "ipl_id": "#rhypLSR",
      "player_name": "anchovy!",
      "team_name": "Savory Not Sweet",
      "games_played": 20, // halves
      "goals": 15,
      "assists": 0,
      "steals": 50,
      "blocks": 100,
      "passes": 20,
      "clears": 0,
      "possession_ms": 290742,
    },
  ],
}
```

## `GET /api/competitions/[slug]/schedule`

Competition schedule (rounds/matches), keyed by competition slug. Backed by
`getCompetitionSchedule` in `packages/db/src/queries/competition-tournament.ts`. `404` if the slug
doesn't match a competition.

An array with one entry per game slot, ordered by scheduled start time, unscheduled entries last.
A slot with neither a scheduled time nor an assigned game is left out.

```jsonc
[
  {
    // syracuse_trios_2026: a trios side is two teams
    "gameName": "R1 M1 G1",
    "roundNumber": 1,
    "roundName": "Day 1",
    "roundType": "pool", // pool | split-pool | wildcard | finals
    "matchNumber": 1,
    "gameNumber": 1, // 1 or 2
    "gameSlug": "4-23-20261102154552", // null until played — see GET /api/games/[slug]
    "team1Teams": [
      {
        "slug": "boob",
        "name": "Baden's Overly Optimistic Buddies",
        "shortName": "BOOB",
        "logoUrl": null,
      },
      { "slug": "fbf", "name": "Fireball Friends", "shortName": "FBF", "logoUrl": "https://…" },
    ],
    "team2Teams": [
      {
        "slug": "dbk",
        "name": "Death By Budder Knife",
        "shortName": "DBK",
        "logoUrl": "https://…",
      },
      { "slug": "sex", "name": "Still Expendable", "shortName": "SEx", "logoUrl": null },
    ],
    "team1Name": "Baden's Overly Optimistic Buddies & Fireball Friends",
    "team2Name": "Death By Budder Knife & Still Expendable",
    "team1LogoUrl": null,
    "team2LogoUrl": "https://…",
    "scheduledStartTime": "2026-11-02T15:00:00.000Z", // center-local wall clock, despite the Z
    "actualStartTime": "2026-11-02T15:45:52.000Z", // null until played
    "team1Score": 41172, // null until played
    "team2Score": 11229,
    "scoreDifferential": 29943,
  },
]
```

- **Games not yet played** have a `scheduledStartTime` and null `actualStartTime`, `gameSlug`,
  `team1Score`, `team2Score` and `scoreDifferential`. Once a game is assigned, `gameSlug` is the
  key for [`GET /api/games/[slug]`](#get-apigamesslug) and `/api/games/[slug]/stats`.
- **`team1Teams` / `team2Teams`** are the competition teams on each side. Most competitions have
  one per side; a **trios** side has two (two trios of three players) and a **duos** side three,
  playing together as one team in the game (see [Competition_Structure.md](Competition_Structure.md#trios-competitions)). The
  first entry is the match's primary slot. `slug` matches `teamSlug` in the standings. Empty while
  a side is still TBD (e.g. finals before seeding), when the name is `"TBD"`.
- `team1Name` / `team2Name` are the side's team names joined with `&`, and `team1LogoUrl` /
  `team2LogoUrl` are the primary team's logo; both predate the `*Teams` arrays.
- Timestamps are stored as center-local wall-clock time and serialized with a `Z` suffix that
  does not mean UTC.

For a **Laserball** competition the entries come from `getLbCompetitionSchedule` in
`packages/db/src/queries/competition-laserball.ts`: one per **half** rather than per game slot, named
`R1 M5 H1`, `R1 M5 H2`, then `R1 M5 OT1`, `OT2`… for overtime halves (`Finals M5 H1` in a finals
round), with `halfNumber` (3 and up for overtime) in place of `gameNumber` and always one team per
`*Teams` array. Halves 1 and 2 take the match's two scheduled start times; overtime halves have none. The
score fields are goals: `team1Goals`, `team2Goals` and `goalDifferential` in place of
`team1Score`, `team2Score` and `scoreDifferential`. Ordering and the skipping of halves with
neither a scheduled time nor a game match the SM5 route.

## `GET /api/competitions/[slug]/brackets`

A competition's published finals brackets, in display order, from `getCompetitionBracketsApi` in
`packages/db/src/queries/competition-bracket-view.ts`. `404` if the slug doesn't match a
competition; `[]` when it has no published bracket (older events link a Challonge bracket instead,
`challongeLink` on the competition). Teams are keyed by slug and positions by code; no internal
ids are exposed.

```jsonc
[
  {
    "name": "Championship",
    "gameType": "sm5", // sm5 | lb
    "champion": "syra", // team slug, null until decided
    "placements": [
      { "team": "syra", "placement": 1 },
      { "team": "utah", "placement": 2 },
    ],
    "teams": {
      "syra": { "name": "Hidden Valley Sanch", "shortName": "SYRA", "logoUrl": "https://…" },
    },
    "positions": [
      {
        "code": "W2-1",
        "section": "winners", // play_in | winners | losers | grand_final | third_place | placement
        "column": 2,
        "row": 1,
        "label": "Winners Final",
        "status": "decided", // waiting | ready | in_progress | decided | walkover | not_needed | conflict
        "side1": { "kind": "team", "team": "syra", "seed": 1, "score": 81200 },
        "side2": { "kind": "pending", "description": "Winner of W1-2" }, // or { "kind": "bye" }
        "winner": "syra",
        "drawn": false,
        "matchNumber": 12,
        "scheduledAt": "2026-07-18T15:00:00.000Z", // center-local wall clock, despite the Z
        "legs": [
          {
            "leg": 1,
            "matchNumber": 12,
            "side1Score": 81200,
            "side2Score": 74100,
            "gamesPlayed": 2,
          },
        ],
        "decidedByAdmin": false,
        "decidedReason": null,
        "feeds": [{ "slot": 1, "from": "W1-1", "kind": "winner" }],
      },
    ],
  },
]
```

- **`score`** is the SM5 match total (game points plus match bonus) or Laserball goals; null
  until played. `legs` has a second entry when a drawn match went to a one-game tiebreak.
- **`placements`** fill in as teams are knocked out; `champion` and place 2 come from the final
  (or the grand final, when no reset was needed). Every team gets its own place: teams knocked
  out in the same round are ordered by bracket seed, best seed first, and take consecutive places
  (two teams out in the same losers round are 5th and 6th, not both 5th), as the Finals tab shows. A play-in bracket has no champion or
  placements: its winners become seeds of another bracket.
- **`feeds`** say which position's winner or loser fills each slot, for drawing connector lines.
- `decidedByAdmin` marks a position an admin decided over the match result, with the reason.

## `GET /api/competitions/[slug]/standings`

Competition standings/leaderboard, keyed by competition slug. `404` if the slug doesn't match a
competition. **The response shape depends on `competition.format`.**

A **Laserball** competition (`competition.game_type = 'lb'`, always `format = 'team'`) gets its own
rows, from `getLbCompetitionStandingsData` in `packages/db/src/queries/competition-laserball.ts`,
ranked as the standings page ranks them (finals rounds left out, adjustments included):

```jsonc
[
  {
    "teamId": "…",
    "teamName": "Gabe's Babes",
    "teamSlug": "gb",
    "teamShortName": "GB",
    "teamLogoUrl": null,
    "matchesPlayed": 5,
    "wins": 4,
    "ties": 1,
    "losses": 0,
    "points": 4.5, // a tied match is worth half a point; includes adjustmentPoints
    "goalsFor": 29,
    "goalsAgainst": 11,
    "goalDifference": 18,
    "adjustmentPoints": 0,
  },
]
```

See [Competition_Structure.md](Competition_Structure.md#laserball-competitions) for how a match's
result comes from its halves. The format-specific shapes below are SM5 only.

`format = 'none'` — **`404`**, with
`{ "error": "This competition has no standings; its scoring is maintained elsewhere." }`. A
no-scoring competition is scored by a third party and has neither teams nor enrolments, so neither
standings shape applies; the route says so rather than returning a misleading empty array.

`format = 'team'` — team standings, backed by `getCompetitionStandingsData` in
`packages/db/src/queries/competition-tournament.ts`: one row per team with match/game records,
points, and score ratio. `matchPoints` includes any standings adjustments, whose net is also
given as `adjustmentPoints` (`0` for a team with none) — see
[Competition_Structure.md](Competition_Structure.md#competition_team_adjustment).

`format = 'trios'` — the same shape and query, one row per **trio**. Each trio is credited with
everything its side earned, and `scoreFor` / `scoreAgainst` hold the trio's own player score and
the score of the opponents it faced rather than the side's team score — see
[Competition_Structure.md](Competition_Structure.md#trios-competitions).

`format = 'duos'` — the same as `trios`, one row per **duo**, with three duos sharing each side —
see [Competition_Structure.md](Competition_Structure.md#duos-competitions).

`format = 'solo'` — per-player standings, backed by `getSoloCompetitionStandingsData` in
`packages/db/src/queries/competition-solo.ts`, ordered by `totalMvp` descending:

```jsonc
[
  {
    "rank": 1,
    "playerId": "…",
    "iplId": "#1234567",
    "callsign": "SHRAPNEL",
    "handicap": 0, // whole number, may be negative
    "totalMvp": 312.5, // best-N sum + handicap * gamesCounted
    "gamesCounted": 24, // at most 30
    "totalGames": 47, // every non-excluded game played
    "avgMvp": 11.4, // over ALL games, handicap-free; null if none
    "avgScore": 38915.2, // over ALL games; null if none
  },
]
```

See [Competition_Structure.md](Competition_Structure.md#solo-competitions) for how the counted set
and the handicap are defined. Note that `avgMvp * gamesCounted` is deliberately not `totalMvp`.

---

## Game slugs

`GET /api/games`, `GET /api/games/[slug]`, the video routes and the game replay routes
([`GET /api/games/[game]/replay`](#get-apigamesgamereplay) and
[`GET /api/laserball/games/[gameId]/replay`](#get-apilaserballgamesgameidreplay), which also
take a UUID) identify a game by its **slug**:

```
{countryCode}-{siteCode}-{YYYYMMDDHHmmss}
```

For example `4-23-20260808212334` — center `4-23`, game starting `2026-08-08 21:23:34` local
center time. This is **the same string used in game page URLs**
(`/games/4-23-20260808212334`), so a slug from either source works anywhere one is accepted.

Parsing goes through `parseGameSlug` in `packages/db/src/lib/game-slug.ts`, the single inverse of
the `concat(...)` expression that builds these SQL-side. Lookup for the video routes and both game
replay routes is `getGameBySlug` in `packages/db/src/queries/videos.ts`, which covers both SM5
and Laserball games (the per-type `getGameDetailBySlug` / `getLbGameDetailBySlug` filter by
type; the replay routes check `type` themselves).

## `POST /api/videos`

Attaches a YouTube link to a game (scoreboard/arena cam) or to one player's performance in that
game (POV footage). Intended for external capture tooling.

**This, [`DELETE /api/videos`](#delete-apivideos) and [`POST /api/uploads`](#post-apiuploads)
are the only authenticated, mutating routes in the API.** They require a key issued at
`/admin/api-keys` by a superAdmin:

```
Authorization: Bearer lfs_xxxxxxxxxxxxxxxxxxxx
```

The value is the entire `lfs_…` string shown once at creation — there is no separate id to pair
with it. The `Bearer` prefix is matched **case-sensitively**, so send it capitalised exactly as
above; a lowercase `bearer` is rejected with `401 Missing API key`. (The header _name_ is
case-insensitive, as usual.)

The key must hold the `video:write` permission, chosen when the key is created. A valid key without
it is rejected with `403`. Keys are global — a permitted key may post for any center. Keys can be revoked, after which they are
rejected immediately.

### Request body

| Field               | Required | Description                                                                        |
| ------------------- | -------- | ---------------------------------------------------------------------------------- |
| `game_slug`         | yes      | Game slug, e.g. `4-23-20260808212334`                                              |
| `youtube_url`       | yes      | `youtu.be/…`, `/watch?v=…`, `/shorts/…`, `/embed/…`, or `/live/…`                  |
| `ipl_id`            | no       | Player's IPL id (e.g. `#1234567`). Omit for a game-level video.                    |
| `label`             | no       | Free text, e.g. `Arena Cam 2`                                                      |
| `start_seconds`     | no       | Non-negative integer offset where playback begins; overrides the URL's. See below. |
| `game_start_offset` | no       | Non-negative integer offset where the game clock hits 0:00. See below.             |
| `overwrite`         | no       | `true` rewrites an already-linked video instead of no-opping. Default `false`.     |

```json
{
  "game_slug": "4-23-20260808212334",
  "youtube_url": "https://youtu.be/dQw4w9WgXcQ?t=1h2m3s",
  "ipl_id": "#1234567",
  "label": "Red Commander POV",
  "game_start_offset": 3800,
  "overwrite": true
}
```

### Start offsets

A center often publishes one multi-hour recording covering a whole night rather than a clip per
game, so a link is only useful if it jumps to where the game starts.

Any start time in `youtube_url` is parsed and stored, and every link LFstats renders is rebuilt
with it. Both of YouTube's forms are accepted, on `?t=`, `?start=`, or a legacy `#t=` fragment:
bare seconds (`3675`, `3675s`) and durations (`1h2m3s`, `2m30s`, `1h30m`).

`start_seconds` sets the offset directly and wins over whatever the URL carries — for a tool that
computes offsets into a long recording, it's simpler than rewriting the URL. An unparseable offset
in the URL is ignored rather than failing the request; an invalid `start_seconds` is a `400`.

Neither offset is part of the uniqueness key, so a corrected offset for a video already linked to
a game is an update (see below), never a second copy of the same link.

### `game_start_offset` — where the game actually starts

`start_seconds` is where the viewer is dropped in. `game_start_offset` is where the **game clock
hits 0:00**. They differ whenever a link deliberately opens early to catch preroll worth watching:

```
0:00        video start
1:41:00  ── start_seconds     = 6060   (opens on the huddle)
1:42:30  ── game_start_offset = 6150   (game clock 0:00)
```

**Both are measured from the start of the video**, so `game_start_offset` is _not_ "seconds of
preroll" — the preroll is the gap between them. Timing it absolutely means re-cutting how much
preroll a link opens on never invalidates the game start.

- Whole non-negative seconds. `400` otherwise, and `400` if `game_start_offset < start_seconds`.
- `0` is meaningful and preserved — a recording that opens exactly on the starting horn. (A
  `start_seconds` of `0` is stored as `null`, since "starts at the beginning" is the absence of an
  offset.)
- Omitted leaves it `null`. It is never inferred from the URL; only this field sets it.

It exists to anchor replay-to-video sync — `videoPosition = game_start_offset + gameClockSeconds`
— though nothing consumes it that way yet. Today it drives a "Game @ h:mm:ss" link on the game
page's Videos tab.

### Idempotency and `overwrite`

Re-posting the same video for the same game and player is a no-op by default: the stored row is
returned untouched with `200` and `"created": false`. This is enforced by a
`UNIQUE NULLS NOT DISTINCT (game_id, player_id, youtube_video_id)` constraint, so retries and
re-runs are safe and won't clutter the game page with duplicates.

`"overwrite": true` makes that conflict an update instead: `youtube_url`, `start_seconds`,
`game_start_offset` and `label` are rewritten from the request. Use it when re-running a tool with
corrected data — a resynced start offset, a fixed label. Note that this rewrites from the request
wholesale: omitting `game_start_offset` on an overwrite clears a value already stored, so re-send
every field you want kept. `created_at` and the original creator are preserved, since
this is the same link being corrected rather than a new one.

`"updated"` in the response distinguishes a real change from a no-op — re-posting identical data
with `overwrite: true` still reports `"updated": false`.

Overwrite is scoped to the matching `(game, player, video)` row. It never touches _other_ videos
on the game, so it can't clobber a second arena cam or another player's POV footage.

### Responses

| Status | Meaning                                                                        |
| ------ | ------------------------------------------------------------------------------ |
| `201`  | Video created (`"created": true`)                                              |
| `200`  | Video already existed — updated (`"updated": true`) or unchanged               |
| `400`  | Missing/invalid field, unparseable YouTube URL, or malformed JSON body         |
| `401`  | Missing, unknown, or revoked API key                                           |
| `403`  | API key lacks the `video:write` permission                                     |
| `404`  | Game not found, or `ipl_id` belongs to a player with no scorecard in that game |

```json
{
  "id": "2c77bbbf-0ade-4e67-afbb-092a46ae80cc",
  "game_slug": "4-23-20260808212334",
  "ipl_id": null,
  "youtube_url": "https://youtu.be/dQw4w9WgXcQ?t=1h2m3s",
  "start_seconds": 3723,
  "game_start_offset": 3800,
  "label": "Arena Cam",
  "created": true,
  "updated": false
}
```

Note the `404` on `ipl_id`: a POV video may only be attached to someone who actually played the
game, so a mistyped id belonging to a real player elsewhere is rejected rather than silently
mis-attributed.

## `DELETE /api/videos`

Removes a video link, so a capture tool can clean up one it posted by mistake. Same
`Authorization: Bearer` header and `video:write` permission as
[`POST /api/videos`](#post-apivideos). The video itself stays on YouTube; only the link is removed.

Identify the video in one of two ways, as query parameters:

```
DELETE /api/videos?id=2c77bbbf-0ade-4e67-afbb-092a46ae80cc
DELETE /api/videos?game_slug=4-23-20260808212334&youtube_url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ&ipl_id=%231234567
```

| Param         | Description                                                                      |
| ------------- | -------------------------------------------------------------------------------- |
| `id`          | The video's `id`, as returned by `POST` or `GET /api/videos`                     |
| `game_slug`   | With `youtube_url`, instead of `id`: the game the video is linked to             |
| `youtube_url` | With `game_slug`: any URL for the same YouTube video (URL-encoded)               |
| `ipl_id`      | Optional, with `game_slug`: the POV player. Omit to target the game-level video. |

Send either `id` or `game_slug` + `youtube_url`; mixing them is a `400`. The second form uses the
same identity `POST` deduplicates on — game, player, and YouTube video — so it finds exactly the
row a `POST` with those values would have created or updated. Only the video id is taken from
`youtube_url`: its start time, and whether it's a `youtu.be` or `/watch?v=` link, don't matter.
Omitting `ipl_id` means the game-level video specifically, never "this video for any player"; to
remove a POV link, pass the `ipl_id` it was posted with.

Any `video:write` key can remove any video, whatever its `source` and whichever key posted it —
the same reach `POST` with `overwrite: true` already has. This matters when a tool posts a video
someone already added on the game page: the dedup hands back that `admin` row, and the tool must
be able to unlink it later.

| Status | Meaning                                                                                                   |
| ------ | --------------------------------------------------------------------------------------------------------- |
| `204`  | Removed; no body                                                                                          |
| `400`  | No target, both forms mixed, or an unparseable `youtube_url`                                              |
| `401`  | Missing, unknown, or revoked API key                                                                      |
| `403`  | Key lacks `video:write`                                                                                   |
| `404`  | No such video (including an `id` that isn't a UUID), game not found, or `ipl_id` didn't play in that game |

Deleting an already-deleted video is a `404`, so a retry after a lost response should treat
`404` as success.

## `GET /api/videos`

Unauthenticated. Lists the videos attached to a game, so a tool can check what it already
uploaded.

### Query parameters

| Param       | Required | Description                           |
| ----------- | -------- | ------------------------------------- |
| `game_slug` | yes      | Game slug, e.g. `4-23-20260808212334` |

### Response

```json
{
  "data": [
    {
      "id": "819a5295-f52d-4000-97db-1ed841d3cb83",
      "ipl_id": null,
      "callsign": null,
      "youtube_url": "https://youtu.be/dQw4w9WgXcQ?t=3675",
      "youtube_video_id": "dQw4w9WgXcQ",
      "start_seconds": 3675,
      "game_start_offset": 3750,
      "label": "Scoreboard Cam",
      "source": "api",
      "created_at": "2026-08-06T20:47:22.688Z"
    }
  ]
}
```

`ipl_id`/`callsign` are `null` for game-level videos and populated for player POV videos.
`source` is `admin` (added through the game page UI) or `api` (posted through this endpoint).
`start_seconds` is the normalized playback offset (see [Start offsets](#start-offsets)) and is
`null` when the video has none; `game_start_offset` is where the game clock hits 0:00 (see
[`game_start_offset`](#game_start_offset--where-the-game-actually-starts)) and is `null` when
unset. Both count from the start of the video. `youtube_url` is the URL exactly as submitted.

`400` if `game_slug` is absent, `404` if it doesn't resolve to a game.

---

## `POST /api/uploads`

Uploads one or more TDF files for ingestion — the API counterpart of the `/upload` page, intended
for tools at a center (e.g. a script on the scoring PC). Defined in
`apps/web/src/app/api/uploads/route.ts`.

Needs a Bearer API key (sent as for [`POST /api/videos`](#post-apivideos)) holding **`tdf:write`**.
Unlike every other permission, `tdf:write` is **bound to one center**, chosen by the superAdmin
when the key is created at `/admin/api-keys`. The key may upload only:

- TDFs whose line 0 `centre` is that center (`{country}-{site}`, e.g. `4-43`), and
- for a competition, one that is `active` and hosted by that center — the same rule the `/upload`
  page applies to `centerAdmin` and `uploader` users.

The file is sent through the web server, which stores it in the incoming bucket under the same key
the `/upload` page would use (`[<competition-slug>/]<filename>`). From there ingestion is identical:
an S3 event queues it for chomper. Every request is logged to `api_request_log`.

### Request

`multipart/form-data`:

| Field         | Required | Description                                                                 |
| ------------- | -------- | --------------------------------------------------------------------------- |
| `file`        | yes      | A `.tdf` file. Repeat the field for several files (at most 20 per request). |
| `competition` | no       | Competition slug. Omit for social games.                                    |

A request must send `Content-Length` and be at most **9 MB** in total (`src/proxy.ts` buffers
request bodies only to 10 MB). A TDF is typically under 1 MB; send larger batches in several
requests.

```sh
curl -X POST https://lfstats.com/api/uploads \
  -H "Authorization: Bearer lfs_xxxxxxxxxxxxxxxxxxxx" \
  -F "file=@4-43_20261220193012.tdf" \
  -F "file=@4-43_20261220195540.tdf" \
  -F "competition=winter-league-2026"
```

### Validation is all or nothing

Every file is checked before any is stored, so a batch with one bad file uploads nothing. A file is
rejected if its name is not a plain `*.tdf` name (no `/` or `\`), it appears twice in the request,
it is not a TDF (UTF-16 LE with a line 0 header), or it was recorded at another center.

### Responses

| Status | Meaning                                                                                |
| ------ | -------------------------------------------------------------------------------------- |
| `201`  | Every file stored and queued for ingestion                                             |
| `400`  | Bad form, no `file`, more than 20 files, or a file failed validation (see `files`)     |
| `401`  | Missing, invalid or revoked key                                                        |
| `403`  | Key lacks `tdf:write` or has no center, or the competition is hosted by another center |
| `404`  | Competition not found                                                                  |
| `409`  | Competition is not `active`                                                            |
| `411`  | No `Content-Length`                                                                    |
| `413`  | Request over 9 MB                                                                      |
| `502`  | Storage refused one or more files (see `uploads[].uploaded`); retry those              |

```json
{
  "competition": "winter-league-2026",
  "uploads": [
    {
      "filename": "4-43_20261220193012.tdf",
      "key": "winter-league-2026/4-43_20261220193012.tdf",
      "uploaded": true
    }
  ]
}
```

A validation failure lists every rejected file:

```json
{
  "error": "No files were uploaded",
  "files": [
    {
      "filename": "3-3_20261220.tdf",
      "error": "Recorded at center 3-3; this API key uploads for 4-43"
    }
  ]
}
```

**Re-uploading is safe.** The storage key is the filename, so sending the same file again replaces
it and chomper re-ingests it — the same as uploading it twice on the `/upload` page. Retrying a
failed or uncertain request in full is fine.

---

## `GET /api/uploads/status`

Ingest status of uploaded files, by the `key` values `POST /api/uploads` returned. Same `tdf:write`
key. Defined in `apps/web/src/app/api/uploads/status/route.ts`.

```
GET /api/uploads/status?key=winter-league-2026/4-43_20261220193012.tdf&key=…
```

At most 50 `key` parameters. Like the job table on the `/upload` page, it sees only jobs started in
the last hour; a key with no job is `pending` (queued, or chomper has not picked it up yet).

```json
{
  "data": [
    {
      "key": "winter-league-2026/4-43_20261220193012.tdf",
      "status": "completed",
      "game_slug": "4-43-20261220193012",
      "reason": null,
      "started_at": "2026-12-20T19:46:01.000Z",
      "completed_at": "2026-12-20T19:46:04.000Z"
    }
  ]
}
```

`status` is `pending`, `processing`, `completed`, `failed`, `rejected` or `skipped`. `reason`
carries the skip reason or error for the last four. `game_slug` is set once a game exists; look it
up with [`GET /api/games/[slug]`](#get-apigamesslug).

---

## Query API — `/api/query/v1/*`

Analytics endpoints for open-ended questions, built for an MCP server and other LLM clients. Fully
specified in [Query_API_Spec.md](Query_API_Spec.md); this is only an index.

**Every route needs an API key with the `query:read` permission** (`401`/`403` otherwise), unlike
the rest of this API. Requests are rate limited per key and logged to `api_request_log`. Errors are
`{ "error": { "code", "message", "field?", "hint?", "valid_values?" } }`.

| Route                                   | Purpose                                                       |
| --------------------------------------- | ------------------------------------------------------------- |
| `GET /api/query/v1/catalog`             | Metrics, filter values, defaults and limits                   |
| `POST /api/query/v1/resolve`            | Player, center and competition names → ids                    |
| `POST /api/query/v1/leaderboard`        | Rank players by one metric within a scope                     |
| `POST /api/query/v1/player_stats`       | 1–10 players side by side: breakdowns, baseline, head-to-head |
| `POST /api/query/v1/search_games`       | Find games by scope, players, margin, outcome and highlight   |
| `GET /api/query/v1/games/{slug}`        | One game with every player's stats and penalties              |
| `GET /api/query/v1/competitions/{slug}` | One competition with standings, schedule and rosters          |
| `POST /api/query/v1/rankings`           | The global SM5 player ranking                                 |
| `POST /api/query/v1/penalties`          | Player penalties across games                                 |
| `POST /api/query/v1/list`               | Every center, competition or game tag                         |

The same ten operations are exposed as MCP tools at **`/mcp`** (Streamable HTTP, stateless, same
key and limits); see [Query_API_Spec.md](Query_API_Spec.md#mcp-server). `/mcp` also supports OAuth,
so any signed-in LFstats user can connect an MCP client without a key; see
[Query_API_Spec.md](Query_API_Spec.md#oauth).

Routes live in `apps/web/src/app/api/query/v1/**/route.ts` and share the pipeline in
`apps/web/src/lib/query-api/handler.ts`. Query logic is in `packages/db/src/queries/analytics/`,
exported as `@lfstats/db/analytics`.

---

## Conventions for new routes

- A public route may reuse a query API read function through `publicRead` in
  `apps/web/src/lib/query-api/public.ts`, as `/api/centers`, `/api/rankings` and
  `/api/games/[slug]/stats` do. Only fixed-shape, bounded reads belong there; anything that
  takes an open-ended scope stays behind a key in `/api/query/v1`.
- Default to no auth — every route here is public except `POST` and `DELETE /api/videos` and the
  `/api/uploads` routes, which need a Bearer API key because they write. Follow that precedent for
  any future mutating route.
- Never return a player picture URL from a public response. Sign it with `signPlayerPictureUrls`
  and only for a key holding `picture:read`, as `GET /api/competitions/[slug]/stats` does.
- Request and response bodies use `snake_case` field names, not the `camelCase` used internally.
- Query logic belongs in `packages/db/src/queries/`, never inline in `app/api/**/route.ts`.
- Prefer `NextResponse.json({ data })` for list endpoints; a 404 with `{ "error": "Not found" }`
  for single-resource lookups that can miss.
- Add new routes to this file when they're added.
