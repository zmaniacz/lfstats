# Brackets Spec

**Status:** Design settled 2026-12-21. Build steps 1 (schema, resolver, single and double elim
generators), 2 (syncing results to matches), 3 (the public bracket), 4 (the admin wizard and
editor), 5 (Page, stepladder, play-in, custom layout editing) and 6 (API route, MCP placements,
`bracket_matchup` notification) are on branch `feat/native-brackets`. The admin pages (steps 4
and 5) have not yet been tried in a browser; the database code of steps 5 and 6 passed
integration tests on a throwaway copy of the schema. Brackets can also be created with a script:

```sh
pnpm --filter @lfstats/db create-bracket --competition <slug> --round "Finals" \
  --format double_elim --teams <slug>,<slug>,... [--grand-final reset|single] [--third-place] \
  [--name Championship] [--games-per-match 2] [--publish] [--dry-run]
```

Finals brackets are built and run on LFstats instead of embedded from Challonge. An admin picks a
format, seeds it from the standings, and the site creates the finals matches. As games are
assigned, winners and losers move into their next matches on their own. Fans see a live bracket
on the Finals tab, with every result linking to its games.

**In scope:** single elimination, double elimination (with an optional grand-final reset), a
third-place match, byes for any bracket size, play-in brackets that feed a main bracket, Page
playoffs and stepladders, and a custom format for anything else. SM5 and Laserball `team`
competitions.

**Out of scope for now:** multi-match series (best-of-N or aggregate), trios and duos brackets (their sides are re-paired every match, so
"the winner advances" has no single team to move), round robin as a bracket format (that is what
pools already are), Swiss, and converting past Challonge brackets (logged under [TODO](#todo)). The schema
should not prevent any of these later.

---

## What the existing data asks for

Sixteen competitions carry a `challonge_link`, and 37 have a `finals` or `wildcard` round. These
were reviewed on 2026-12-21, from the database and from the Challonge pages.

### Challonge brackets

| Competition                        | Teams | Challonge format | Finals matches in DB | Notes                                                 |
| ---------------------------------- | ----: | ---------------- | -------------------: | ----------------------------------------------------- |
| ect_7                              |     6 | Double elim      |                   11 |                                                       |
| wct_2018                           |     6 | Single elim      |                    6 | 5 bracket matches + third place; final never recorded |
| ltc_2018_season_1                  |     3 | Single elim      |                    2 | 3-team bracket: one bye                               |
| internationals_2018                |   6/9 | Single elim      |                   10 | Top 6 of 9; ends in a **one-game tiebreak** match     |
| syracuse_random_draw_2019          |     6 | Double elim      |                   10 |                                                       |
| internationals_2019                |     8 | Double elim      |                   15 | Grand-final reset played                              |
| wct_5                              |     4 | Single elim      |                    4 | Third-place match                                     |
| ect_2020                           |     8 | Double elim      |                   13 | Pool A/B crossover seeding; reset played              |
| wct_2022                           |     8 | Double elim      |                   15 | Reset slot created but not needed, left empty         |
| st_george_random_bonanza_2022      |     4 | Double elim      |                    4 |                                                       |
| internationals_2023                |     6 | Double elim      |                   10 |                                                       |
| inter_nationals_2024               |     8 | Double elim      |                   14 | No reset needed                                       |
| internationals_2025                |     8 | Double elim      |                   14 | No reset needed                                       |
| internationals_2026                |    10 | Double elim      |                   18 | 6 byes; plus a separate one-match **Wildcard** round  |
| syracuse_laserball_tournament_2026 |     6 | Double elim      |                    8 | Laserball                                             |
| europe_championship_2026           |     5 | Double elim      |                    9 | 3 byes; reset played                                  |

The Challonge score on each match is the LFstats **match points** (4–2, 6–0), not game wins.

### Finals without Challonge

| Competition            | What the matches show                                                   |
| ---------------------- | ----------------------------------------------------------------------- |
| internationals_2015/17 | Double elim with a reset grand final                                    |
| ect_2025, shindig_2022 | Double elim with an empty reset slot that was never needed              |
| brisbane_2019_season_2 | 4-team Page-style playoff where **every pairing is a two-match series** |
| detroit_2018           | 6 teams, 16 matches: double elim with repeated pairings                 |
| internationals_2014    | 7 teams, 12 matches: a ladder that doesn't fit a standard template      |
| loveland_duos_2023     | Duos finals, **one game per match**                                     |

### What this means for the design

1. **Double elimination is the default** and the grand-final reset is common. A reset is played
   only when the losers-bracket team wins the first grand final. Today an empty "Match 15" is left
   behind when it isn't needed, which the design should stop doing.
2. **Bracket sizes are rarely powers of two** (3, 5, 6, 10). Byes must be generated, not entered.
3. **Advancement uses the match total, not game wins.** HYBRIS beat No Lives From Jackal in one
   game and lost the match on total score (internationals_2026, match 10). This is the existing
   `matchWinner` rule and the bracket must reuse it.
4. **A drawn or disputed match needs a way through:** a one-game tiebreak (internationals_2018)
   or an admin decision.
5. **Some matches are one game** (duos, tiebreaks, Brisbane), so games per match is a setting.
6. **Play-ins exist** (internationals_2026's wildcard round), and seeding can cross pools
   (ECT 2020: A1 v B2).
7. **Odd formats exist** (Brisbane, Detroit, 2014). A custom format must let an admin wire any
   graph of matches by hand, using the same engine.

---

## Design decisions

- **A bracket is structure on top of `competition_match`, not a replacement for it.** Every
  bracket position that is played is an ordinary `competition_match` in the bracket's round.
  Game assignment, auto-assignment, forfeits, Laserball linking, match cards, match points,
  notifications and the analytics API all keep working with no bracket awareness.
- **Advancement is derived, then synced.** Who plays in each position is computed from the seeds
  and the match results by one pure function, `resolveBracket()`. The computed teams are then
  copied onto `competition_match.team1_id` / `team2_id`, because auto-assignment and the admin
  match pages need them there. This follows "points are derived, never stored": the bracket
  stores only its structure, its seeds and any admin decisions.
- **Sync never overwrites a played match.** If a result changes after the next match already has
  games (a game unassigned, a score corrected), that match is marked as a conflict for an admin.
  Its teams are not changed under its games.
- **Seeds are a snapshot.** "Seed from standings" writes the teams into the seed rows, ordered by the bracket's seeding rule. A later
  standings change (an adjustment, a corrected game) does not reshuffle a running bracket. Before
  the seeds are locked, the editor previews them live from the standings.
- **Matches are created when needed.** Matches for fixed positions are created when the bracket is
  generated, with empty teams until they are known, so the schedule can be set ahead. A
  conditional position (the reset) gets its match only when its condition is met, and an empty one
  is removed again if the condition is undone. Byes never get a match.
- **Match numbers stay play order.** `competition_match.match_number` is still the per-round
  sequence that admins drag to reorder. The bracket position has its own structural code (`W2-1`,
  `L3-2`, `GF`), shown in the bracket and as a label on the match card.
- **Templates generate, the engine runs.** Single elim, double elim, Page and stepladder are
  generators that write position rows. After generation there is no difference between a
  templated and a custom bracket, so the resolver, renderer and editor have one code path.
- **The Challonge embed remains a fallback.** A competition with a native bracket shows it; one
  with only a `challonge_link` shows the embed as today. Past events keep their links.

---

## Concepts

| Term      | Meaning                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------- |
| Bracket   | A set of positions and seeds living in one round. A round may hold more than one (gold/silver)      |
| Seed      | A numbered entry, 1 = best. Filled from standings, from another bracket, or by hand                 |
| Position  | One place in the bracket where two entrants meet. Has a code, a section, a column and a row         |
| Slot      | One of a position's two sides. Says where its team comes from                                       |
| Leg       | One match played for a position. Almost always one; an admin-added tiebreak is leg 2                |
| Section   | `play_in`, `winners`, `losers`, `grand_final`, `third_place`, `placement`                           |
| Condition | When a position is played. `always`, or `reset`: only if the lower side won the position it follows |

A slot's source is one of:

| Source   | Meaning                                                        |
| -------- | -------------------------------------------------------------- |
| `seed`   | Seed N of this bracket                                         |
| `winner` | The winner of position P                                       |
| `loser`  | The loser of position P (how teams drop into a losers bracket) |
| `bye`    | Nobody. The other slot advances without a match                |

### An 8-team double-elimination bracket

```
Winners                                             Grand final
W1-1 (1 v 8) ─┐
              ├─ W2-1 ─┐
W1-2 (4 v 5) ─┘        │
                       ├─ W3-1 (winners final) ─┐
W1-3 (2 v 7) ─┐        │                        ├─ GF ──(lower side wins)──> GF2
              ├─ W2-2 ─┘                        │
W1-4 (3 v 6) ─┘                                 │
                                                │
Losers                                          │
L1-1 (L W1-1 v L W1-2) ─ L2-1 (v L W2-2) ─┐     │
                                          ├─ L3-1 ─ L4-1 (v L W3-1) ─┘
L1-2 (L W1-3 v L W1-4) ─ L2-2 (v L W2-1) ─┘
```

Losers drop in crossed over (the loser of `W2-1` meets the bottom half) so early rematches are
avoided, as Challonge does. 14 matches, plus `GF2` if needed: the 14/15 seen in
internationals_2019, 2024 and 2025.

---

## Schema

Three new tables and two columns on `competition_match`. All cascade from the competition.

### `competition_bracket`

| Column             | Type                        | Notes                                                                                                                                                  |
| ------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`               | uuid PK                     |                                                                                                                                                        |
| `competition_id`   | uuid FK → competition       | cascade delete                                                                                                                                         |
| `round_id`         | uuid FK → competition_round | cascade delete. The round the bracket's matches are created in (`finals` or `wildcard`)                                                                |
| `name`             | text                        | "Championship", "Play-in", "Silver". Unique per competition                                                                                            |
| `format`           | enum                        | `single_elim` \| `double_elim` \| `page` \| `stepladder` \| `custom`. Records the template used; nothing reads it after generation except the editor   |
| `size`             | integer                     | Number of seeds                                                                                                                                        |
| `grand_final`      | enum                        | `single` \| `reset` \| `none`. Double elim only; default `reset`. `reset`: a second grand final, played only if the losers-bracket team wins the first |
| `third_place`      | boolean                     | default `false`. Single elim only                                                                                                                      |
| `games_per_match`  | integer                     | default `2`. `1` decides a match on its one game straight away                                                                                         |
| `seeding_rule`     | enum                        | `standings` (default) \| `pool_winners_first` \| `manual`. How "seed from standings" orders teams. See [Seeding](#seeding)                             |
| `seeding_round_id` | uuid FK → competition_round | nullable. The standings to seed from: null = whole competition. `pool_winners_first` needs a round with pools                                          |
| `seeds_locked_at`  | timestamp                   | nullable. Set when seeds are locked; seeds can't change after                                                                                          |
| `published`        | boolean                     | default `false`. Unpublished brackets are visible only to admins                                                                                       |
| `sort_order`       | integer                     | default `0`. Order of brackets on the Finals tab                                                                                                       |
| `created_at`       | timestamp                   | defaults to now                                                                                                                                        |

### `competition_bracket_seed`

| Column               | Type                                   | Notes                                                                                                      |
| -------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `id`                 | uuid PK                                |                                                                                                            |
| `bracket_id`         | uuid FK → competition_bracket          | cascade delete                                                                                             |
| `seed`               | integer                                | 1-based                                                                                                    |
| `source`             | enum                                   | `team` \| `standings` \| `bracket_winner` \| `bracket_loser`                                               |
| `team_id`            | uuid FK → competition_team             | nullable. The seeded team. Written by "seed from standings" or by hand. Deleting the team empties the seed |
| `standings_round_id` | uuid FK → competition_round            | nullable. `standings`: which standings (null = whole competition)                                          |
| `standings_pool_id`  | uuid FK → competition_pool             | nullable. `standings`: a pool's standings, for crossover seeding (A1, B2)                                  |
| `standings_rank`     | integer                                | nullable. `standings`: the rank taken, within the pool when `standings_pool_id` is set (1 = pool winner)   |
| `source_position_id` | uuid FK → competition_bracket_position | nullable. `bracket_winner`/`bracket_loser`: a position in **another** bracket (a play-in)                  |

**Unique:** `(bracket_id, seed)`, and `(bracket_id, team_id)` where `team_id` is not null.

`standings` seeds keep their rule after locking, so the editor can show "Pool A #1" beside the
team. A `bracket_winner` seed leaves `team_id` null; the resolver fills it from the play-in.

### `competition_bracket_position`

| Column                  | Type                          | Notes                                                                                                                                                                    |
| ----------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                    | uuid PK                       |                                                                                                                                                                          |
| `bracket_id`            | uuid FK → competition_bracket | cascade delete                                                                                                                                                           |
| `code`                  | text                          | `W1-1`, `L3-2`, `GF`, `GF2`, `3P`, `P1`. Unique per bracket                                                                                                              |
| `section`               | enum                          | `play_in` \| `winners` \| `losers` \| `grand_final` \| `third_place` \| `placement`                                                                                      |
| `column`                | integer                       | Layout column within the section, 1 = leftmost                                                                                                                           |
| `row`                   | integer                       | Layout order within the column                                                                                                                                           |
| `label`                 | text                          | nullable. "Winners Final", "Grand Final". Default label comes from section + column                                                                                      |
| `slot1_source`          | enum                          | `seed` \| `winner` \| `loser` \| `bye`                                                                                                                                   |
| `slot1_seed`            | integer                       | nullable. `seed` only                                                                                                                                                    |
| `slot1_position_id`     | uuid FK → self                | nullable. `winner`/`loser` only                                                                                                                                          |
| `slot2_…`               |                               | the same three columns for slot 2                                                                                                                                        |
| `condition`             | enum                          | `always` (default) \| `reset`                                                                                                                                            |
| `condition_position_id` | uuid FK → self                | nullable. `reset`: the grand final this one follows                                                                                                                      |
| `loser_placement`       | integer                       | nullable. Final placement of this position's loser (3 for the losers final). Ties share a value: both semi-final losers get 3 in single elim without a third-place match |
| `games_per_match`       | integer                       | nullable. Overrides the bracket's                                                                                                                                        |
| `decided_team_id`       | uuid FK → competition_team    | nullable. An admin's decision on who advances, over the match result. Deleting the team clears it                                                                        |
| `decided_reason`        | text                          | nullable, required with `decided_team_id`. Shown on the bracket                                                                                                          |
| `decided_by`            | text                          | nullable. Admin email, like `assigned_by`                                                                                                                                |

**Unique:** `(bracket_id, code)` · **Checks:** each slot's columns match its source; a position
cannot point to itself; `decided_reason` is required with `decided_team_id` (it can outlive a
deleted team's decision, unread).

Slot 1 is the better seed or the winners-bracket side. That is what the `reset` condition means
by "the lower side": slot 2 of the grand final.

### `competition_match` (new columns)

| Column                | Type                                   | Notes                                                                                        |
| --------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------- |
| `bracket_position_id` | uuid FK → competition_bracket_position | nullable, `ON DELETE SET NULL`. Null for every pool match and every pre-bracket finals match |
| `bracket_leg`         | integer                                | nullable. 1 for the match itself, 2 for a tiebreak leg (more reserved for future series)     |

**Unique:** `(bracket_position_id, bracket_leg)`.

`SET NULL` rather than cascade, so deleting a bracket never deletes a match that has games. The
"delete bracket" action deletes the empty matches itself and refuses if any has games, unless the
admin chooses to keep them as plain finals matches.

---

## Resolving a bracket

`resolveBracket(bracket, seeds, positions, matchResults, externalPositions)` is pure and lives in
`packages/db/src/lib/bracket.ts`, tested like `match-points.ts`. It returns, per position:

| Field            | Meaning                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `team1`/`team2`  | The resolved teams, or null with a description ("Winner of W1-2")                                                                                                      |
| `status`         | `waiting` (a team unknown), `ready`, `in_progress`, `decided`, `walkover`, `not_needed`, `conflict` (games played between other teams, or before both teams are known) |
| `winner`/`loser` | When decided                                                                                                                                                           |
| `legs`           | The legs' match results, with match points for display                                                                                                                 |

and for the bracket: the champion, every placement it can give so far, and a list of conflicts.

**Order.** Positions are visited in dependency order. A cycle is a validation error in the editor
and can never be saved.

**Teams.** A `seed` slot takes the seed's team. A `winner`/`loser` slot takes the result of the
position it names, once decided. A `bye` slot is empty: the position is a `walkover` and its
other side is the winner. A position where both sides are byes passes the bye on. A play-in seed
resolves through the other bracket's position.

**Winner of a position**, in this order:

1. `decided_team_id`, if set.
2. The last leg that has a decisive `matchWinner` from `getCompetitionMatchResults`, the same
   result the match card shows: SM5 by total score with eliminations and penalties, Laserball by
   goals including overtime halves. With `games_per_match = 1`, a match with one game is decided
   as soon as it has that game, rather than waiting for the competition to be completed.
3. Otherwise not decided. A drawn match stays `in_progress` with a "drawn — add a tiebreak or
   decide" prompt for admins.

**Reset.** A `reset` position is `not_needed` when slot 1 won its grand final, and needed when
slot 2 did. Its match is created only when needed.

**Conflicts.** If the teams a position resolves to differ from the teams on its match, and the
match already has games, the position is a `conflict`. The bracket shows both, and admins see a
banner on the bracket and on the match page.

### Syncing to matches

`syncBracket(bracketId)` (`packages/db/src/queries/competition-bracket.ts`) loads the bracket,
resolves it, asks the pure planner `planBracketSync()` (`lib/bracket-sync.ts`) what to write,
and applies it:

- writes resolved teams onto matches that have nothing assigned (clearing a team that is no
  longer known);
- creates the match for a position that will be played and has none: a newly needed `reset`,
  or a fixed position whose match was deleted;
- deletes an empty match for a position that won't be played: an unneeded reset, a reset whose
  grand final has been undone, or a walkover;
- leaves any match with something assigned untouched (excluded games and unscored halves
  count), and reports where it disagrees as a conflict.

Each write re-checks in SQL that the match is still empty. The sync runs in its own
transaction, after the write that triggered it has committed, under a per-bracket advisory lock
so two results landing at once can't interleave. It always works from scratch, so running it
again is harmless.

**Scoring a leg.** An SM5 match is scored on its counted (non-excluded) games: with two games
per match, by the match total (score + elimination bonus + penalties), a tie being a draw; with
one, by the game's `result`. A tiebreak leg is always one game. A Laserball match is scored by
goals over every counted half, overtime included, once both regulation halves are in; a tie stays
a draw until an overtime half breaks it.

**Where it is called.** Every path that can change a bracket match's result calls
`syncBracketsForMatches()`, `syncBracketsForGame()` or `syncBracketsForLbMatch()` after its write:

| Path                                  | Function                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------ |
| Assigning or unassigning an SM5 game  | `assignGameToMatch`, `removeGameFromMatch` (auto-assignment included)    |
| Recording a forfeit                   | `createForfeitGame`                                                      |
| Filling or emptying a Laserball match | `assignLbMatchToCompetitionMatch`, `unassignLbMatchFromCompetitionMatch` |
| Adding, removing or unlinking halves  | `addLbMatchOvertimeGame`, `removeLbMatchOvertimeGame`, `unlinkLbMatch`   |
| Excluding a game                      | `setGameExcluded`, `markGameAsReplay`, `markGameAsAborted`               |
| Deleting a game                       | `deleteGame` (reads the match links first)                               |
| A penalty that changes a score        | every add/update/delete in `penalties.ts` that recalculates the result   |
| Reingest                              | `reingestSm5Game`, the Laserball bulk reingest                           |

A match in no bracket costs one indexed lookup. These hooks never throw: the triggering write has
already happened, so a failed sync is logged and the next one catches up. Chomper's
auto-assignment goes through `assignGameToMatch`, so the next match is filled before its games
arrive, which auto-assignment needs.

A bracket's sync also syncs every bracket it seeds through a play-in.

**Hand edits.** `updateCompetitionMatchTeams` applies only the pool to a bracket match, and
`deleteCompetitionMatch` refuses one; both return `false`. The admin match pages don't show why
yet; the editor (build step 4) replaces those controls on bracket matches.

---

## Generating a bracket

Generators write seeds and positions. They are pure, in `packages/db/src/lib/bracket-templates.ts`,
and are tested against the real brackets listed above: the generated pairings for wct_5,
europe_championship_2026, ect_2020 and internationals_2026 must match what was played.

| Template     | Options                                  | What it builds                                                                             |
| ------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| Single elim  | size, third-place match                  | Standard seeding (1 v N, 2 v N−1, halves balanced). Byes go to the top seeds               |
| Double elim  | size, grand final: single / reset / none | Winners bracket as above, losers bracket with crossover drops, grand final, optional reset |
| Page playoff | 4 teams                                  | 1 v 2 (winner to final), 3 v 4, loser of 1 v 2 v winner of 3 v 4, final                    |
| Stepladder   | size                                     | Lowest two seeds play; the winner meets the next seed up, until seed 1                     |
| Play-in      | entrants, slots out                      | A small bracket whose winners become `bracket_winner` seeds of a chosen bracket            |
| Custom       | none                                     | An empty bracket for the editor                                                            |

Byes are generated, never stored as positions with matches: a 10-team double elim gives seeds
1–6 a bye, which is internationals_2026. `loser_placement` is filled in by the generators
(double elim: losers final 3rd, the next losers round 4th, then 5th–6th, 7th–8th...).

`createBracket()` (`queries/competition-bracket.ts`) writes a generated bracket: the bracket, its
seeds, its positions, and an empty match for every fixed position, numbered in play order (each
match after the ones it waits on, winners before losers, the grand final last). It then syncs,
which fills the seeded teams into their first matches. A reset gets its match only when needed.

**Regenerating** is allowed while no match in the bracket has a game. It deletes the bracket's
positions and empty matches and starts again. After that, changes are made in the editor.

---

## Seeding

"Seed from standings" fills every seed row by the bracket's `seeding_rule`, replacing what was
there. After that, admins can reorder or swap teams by hand until the seeds are locked.

| Rule                 | Order                                                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `standings`          | The standings of `seeding_round_id` (or the whole competition), sorted by `compareStandings`: match points, score ratio, game wins |
| `pool_winners_first` | Every pool winner of `seeding_round_id` first, then every other team. Each group is ordered by the whole-competition standings     |
| `manual`             | Nothing is filled. The admin picks every seed                                                                                      |

**Pool winners first**, step by step:

1. For each pool in the seeding round, rank its teams with `compareStandings` over that pool's
   matches only (the pool standings the standings page already shows). The top team is the
   pool winner.
2. Order the pool winners among themselves by the whole-competition standings. A pool winner
   with fewer points than a runner-up elsewhere is still seeded above that runner-up.
3. Order the remaining teams by the whole-competition standings.
4. Seed 1 onward from that list, taking the first `size` teams.

The whole-competition standings here are the ones the standings page shows with no round
selected: non-finals rounds, adjustments included.

A tie for first place in a pool (identical points, ratio and game wins) is not broken
automatically: the wizard flags the pool and asks the admin to pick its winner, as for a drawn
finals match. The seed rows record the source, so the editor shows "Pool B winner" or "#4
overall" beside each team.

Example: two pools of four, top six advance. Pool A's winner has 20 points, Pool B's has 16, and
Pool A's runner-up has 18. `standings` seeds them 1, 2, 3 as A1, A2, B1. `pool_winners_first`
seeds A1, B1, A2.

Seeding only orders the teams. Where each seed is placed is the template's job (1 v N, byes to
the top seeds), so the two pool winners land in opposite halves of the bracket.

---

## Admin UI

Who can do it: the same as editing the competition, so `admin` and above anywhere, and
`centerAdmin` for competitions at their center ([Role_Spec.md](Role_Spec.md)).

### Where it lives

- **`/admin/competitions/[slug]/brackets`** — the competition's brackets, each with its round,
  format, size, status (draft, seeds locked, in progress, complete) and a published toggle.
  "New bracket" opens the wizard.
- **`/admin/competitions/[slug]/brackets/[bracketId]`** — the editor.
- The round page for a bracket round lists its matches as today, each tagged with its position
  code, and links to the editor.

### New bracket wizard

1. **Round.** Pick an existing `finals`/`wildcard` round or create one ("Finals", type `finals`).
2. **Format.** Cards for each template with a small preview. Options appear for the chosen one
   (size, grand final, third place, games per match).
3. **Seeds.** The default is "top N from the whole-competition standings". Alternatives: one
   round's standings, **pool winners first** (offered when a round has pools; see
   [Seeding](#seeding)), per-pool ranks for crossover (the wizard offers "A1 v B2" patterns for two
   pools), winners of a play-in bracket, or by hand. The current standings fill the list live;
   rows can be dragged to reorder or swapped for any team.
4. **Preview and create.** The full bracket is drawn read-only. "Create" writes the bracket, its
   seeds and positions, and the matches for every fixed position. It starts unpublished.

### Editor

The editor draws the same bracket component as the public page, with admin controls on it.

- **Seeds panel.** The seed list with each team's source ("#3 overall", "Pool B #1", "Winner of
  Play-in P1"). "Refresh from standings" and drag-to-reorder work until the seeds are locked.
  **Lock seeds** is one click with a confirm. Games being assigned to a bracket match also lock
  them, since a running bracket can't be reseeded.
- **Position popover** (click a position): its code and label; both slots' sources; the match
  link and its scheduled times (editing the existing `game1/2_scheduled_start_time`); games per
  match; and two actions for an undecided or disputed position:
  - **Add tiebreak leg** creates a one-game match as leg 2, in the same round, next match number.
  - **Decide winner** records `decided_team_id` with a required reason, shown on the public
    bracket as "Advanced by decision: reason".
- **Conflicts banner** listing positions whose match teams disagree with the bracket, each with
  a link and a "replace teams" action that is offered only once the match's games are removed.
- **Custom editing** (any bracket, but the main tool for custom ones): add a position to a
  section and column, set each slot's source from dropdowns (seed N, winner of, loser of, bye),
  set a reset condition, delete a position with no games. Validation runs on every change: no
  cycles, every position reachable, no team source used twice, exactly one final position. A
  bracket that fails validation can be saved as a draft but not published.
- **Publish / unpublish**, **Regenerate** (while no games are played), **Delete bracket**.

### What step 4 built

- `/admin/competitions/[slug]/brackets` (linked from the competition's admin page) lists the
  brackets with round, format, size, status and visibility.
- `/brackets/new` is the wizard on one page: name, round (or a new Finals round), format, size,
  grand final or third place, games per match, then seeds by standings (whole competition or one
  round), pool winners first (SM5 only for now) or by hand. Seeds are editable (pick a team,
  which swaps it with its old seed, or move up/down) and the bracket redraws live below.
- `/brackets/[bracketId]` is the editor: publish switch, delete (refused while any match has
  games), a conflicts banner, the bracket, the seeds (save, refresh from standings, lock and
  unlock), and a table of matches with "Decide winner" (team and required reason), "Clear
  decision" and "Add tiebreak" (only on a level match).
- Seeds lock themselves the first time a sync finds games played.
- Round pages tag bracket matches with their code and swap "Edit Teams"/delete for a link to
  the bracket; the match page explains that the bracket sets its teams.
- Queries: `queries/competition-bracket-admin.ts`. Actions: `brackets/actions.ts`, all returning
  `{ ok, error }`.

Not built yet from this section: drag to reorder seeds (up/down buttons instead), the position
popover (a table instead), per-pool crossover and play-in seeding, regenerate, "replace teams"
on a conflict, and the schedule table (times are edited on each match page, as before).

### What step 5 built

- **Templates** (`bracket-templates.ts`, tested): `pagePlayoff()` labels its matches Qualifying,
  Elimination and Preliminary Final; `stepladder(n)` places each step's loser just below the
  seed that entered next; `playIn(entrants, slotsOut)` keeps the first rounds of a single-elim
  bracket in the `play_in` section. `slotsOut` is a power of two at most half the entrants.
  Every entrant plays, since a team due a bye belongs in the main bracket.
- **A play-in has one final per team it sends on.** `validateBracket()` allows that only when
  every position is `play_in`, and the resolver gives a play-in no champion or placements.
  A play-in is stored with format `single_elim`.
- **Feeding a bracket.** The wizard's Play-in format picks an unlocked bracket and the seeds its
  winners take: by default its lowest seeds, top match's winner first. `createBracket()` with
  `feeds` turns those seeds into `bracket_winner` seeds and syncs. The fed bracket's old teams
  leave those seeds' first matches. Its editor shows them as "Winner of Play-in P1-1". Saving
  or refreshing seeds leaves them in place, and locking doesn't wait for them.
- **Custom editing.** The editor's Layout card is a table of every position: code, section,
  column, row, label, each slot's source, reset condition, loser placement and games per match.
  It is checked with `validateBracket()` as you type (`@lfstats/db/lib/bracket` is pure, so the
  client imports it). `replaceBracketPositions()` saves it in one go, only while no match has a
  game. It keeps the ids of surviving positions, so matches and play-in seeds pointing at them
  stay. It refuses to remove a position that fills another bracket's seed. The sync then creates
  and deletes matches as needed. Saving sets the bracket's format to `custom`. New matches are
  numbered at the end of the round.
- There is no separate Custom template in the wizard: start from the nearest template and edit
  the layout. Regenerate is still not built.

### Scheduling

A bracket's matches are scheduled like any others. The editor adds one convenience: a
"Schedule" table of every fixed match in play order with both games' start times, editable
inline, and a "fill from" helper that takes a start time and a slot length (40 minutes in
internationals_2026) and fills the rest. `match_number` follows the schedule order when the
helper is used.

---

## Public UI

### Finals tab

`/standings?tab=finals` shows each published bracket in `sort_order` (admins also see unpublished
ones, marked), then the match cards by round as today. A competition with no native bracket shows
the Challonge embed as today, and one with neither shows only the match cards (it used to show an
empty "Bracket not configured" card). `FinalsBrackets.tsx` makes that choice for both the SM5 and
Laserball tabs, from `getCompetitionBracketViews()` (`queries/competition-bracket-view.ts`).

### The bracket component

`apps/web/src/components/competitions/Bracket.tsx`, a client component (for hover) fed plain data
from `getCompetitionBracketViews()`. It draws positions as cards in columns with SVG connector
lines, laid out by `section`, `column` and `row`:

- Play-in on the far left, the winners bracket on top, the losers bracket below it, the grand
  final to the right, the third-place match under the final. The reset is drawn beside the
  grand final only once it is needed (the losers-bracket team won the grand final); the admin
  editor and wizard preview (`showUnplayedReset`) always draw it.
- **Placement within a band:** the column with the most matches is spaced evenly. Earlier
  columns, thinned by byes, sit beside the match they feed; later columns sit level with their
  feeders. Lines follow winners only; a loser dropping into the losers bracket is named on the
  card it drops into ("Loser of W2-3"), as Challonge does.
- **Position card:** the code (linking to the match card below), both teams with seed, logo and
  short name, and each team's score: the match total for SM5 (game points plus match bonus, the
  4–2 Challonge showed), goals for Laserball. The winner is bold and the loser muted. Unknown
  teams read "Winner of W1-2" / "Loser of W2-1"; a bye reads "Bye". A played tiebreak leg's score
  follows in brackets. An admin decision shows an "Admin" marker with its reason on hover.
- **Status:** "In progress" (or "Tied", or "Tiebreak") while a match has games, the scheduled
  time while waiting, "Not needed" (faded) for an unplayed reset where it is drawn, and a red "Conflict" with a
  count in the bracket's title.
- **Hover a team** to highlight its matches and the lines it advanced along.
- **Final standings** above the bracket once it is complete (`BracketView.complete`: a champion
  and no position waiting, ready, in progress or in conflict): 1st, 2nd and 3rd as gold, silver
  and bronze medal tiles (Phosphor `MedalIcon`) with logos, then everyone else in smaller text.
  The order is `BracketView.finalOrder` (`rankPlacements()`): placements best first, teams
  sharing one (two 5th) ordered by bracket seed, so every team gets its own rank. Nothing shows
  before the bracket is complete. The public API and `lfstats_competition` report the same order.
- **Small screens:** the bracket scrolls sideways inside its card.

Not built yet: sticky column headings while scrolling, a list-by-round toggle for phones, scores
linking to their games.

Match cards elsewhere (team page, game page labels) gain the position label:
**Finals · Winners Final · Game 2 · Team A vs Team B**.

### API and MCP

- `GET /api/competitions/[slug]/brackets` — every published bracket with its resolved positions,
  teams by slug and positions by code (`getCompetitionBracketsApi`). Documented in
  [API.md](API.md#get-apicompetitionsslugbrackets).
- `lfstats_competition` (MCP and `GET /api/query/v1/competitions/{slug}`) returns `brackets` with
  each published bracket's status, champion and placements, and its instructions now say to answer
  "who won" from them when present, falling back to the finals games otherwise.

### Notifications

A `bracket_matchup` kind for followers when a position's teams become known ("Winners Final: Ice
v Fire, 3:40 pm"), queued by `syncBracket` through the existing outbox. Only a published bracket
in an active competition sends one. See [Notifications_Spec.md](Notifications_Spec.md#bracket_matchup-a-bracket-matchs-teams-are-known).

---

## Effect on what exists

| Area                 | Change                                                                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standings            | None. Bracket matches are in finals rounds, which standings already leave out                                                                                               |
| Match points / cards | None, beyond the position label. `games_per_match = 1` changes when a one-game match counts as decided, for bracket matches only                                            |
| Auto-assignment      | None. It sees matches whose teams are filled in by the sync                                                                                                                 |
| Admin match pages    | A position tag and a link to the editor. Editing a bracket match's teams by hand is refused, with a pointer to the editor                                                   |
| Deleting a team      | Refused while it is seeded in a bracket                                                                                                                                     |
| `challonge_link`     | Kept for past events. The form hides it once a native bracket exists                                                                                                        |
| Reingest             | Match assignments are already restored on reingest. Bracket tables reference `competition_team` and `competition_match`, never a game team, so nothing new needs preserving |

---

## Build order

Each step ships on its own.

1. **Schema and engine.** Migration, `resolveBracket`, the single and double elim generators,
   and their tests, including the real-bracket fixtures.
2. **Sync.** `syncBracket` hooked into every result path, with tests for reset creation and
   removal, byes, conflicts and play-in chaining.
3. **Public bracket, read-only.** The component and the Finals tab, with the Challonge fallback.
   Brackets can be created with a script at this point, so the renderer can be tried on a real
   event.
4. **Admin wizard and editor.** Seeding, lock, publish, tiebreak legs, decisions, schedule table.
5. **Custom and extra templates.** Custom editing, Page, stepladder, play-in brackets.
6. **Outward.** The API route, MCP placements, the `bracket_matchup` notification.

---

## Decisions

- **Two-match grand finals mean a reset, played only if needed** (2026-12-21). The second grand
  final is played only when the losers-bracket team wins the first. There is no format where both
  are always played and decided on combined score, so `grand_final` has no such option, and
  `reset` is the default for double elimination.
- **A drawn finals match is always an admin decision** (2026-12-21). A draw needs equal combined
  totals across the match, which is rare enough that no automatic rule is worth having. The
  bracket stops at that match, and an admin either adds a tiebreak leg or records who advances,
  with a reason.
- **No multi-match series in the first build** (2026-12-21). A position is one match, plus a
  one-game tiebreak leg an admin adds after a draw. Best-of-N and aggregate series (Brisbane 2019
  Season 2) are left for later; `bracket_leg` already allows more legs, so adding them needs no
  schema change, only a series rule on the position and a resolver that reads it.
- **Pool winners first is a seeding rule** (2026-12-21). Besides plain standings order, a bracket
  can seed every pool winner ahead of every other team. See [Seeding](#seeding).
- **Past events keep their Challonge embeds** (2026-12-21). Native brackets are for new events.
  Converting the old ones is wanted eventually and is logged under [TODO](#todo).
- **Trios and duos stay out of scope** (2026-12-21), fixed-partner finals included. Their
  finals keep using plain finals matches, as Loveland Duos 2023 did.

---

## TODO

### Convert past brackets to native ones

Logged 2026-12-21. Wanted eventually; not part of the first build.

The 16 competitions in [What the existing data asks for](#what-the-existing-data-asks-for) still
embed Challonge, and 20 more have finals with no bracket at all. Their finals matches are already
in the database, so a script (`packages/db/src/scripts/backfill-brackets.ts`) can, per
competition:

1. generate the template that fits (format and size from the Challonge table above);
2. seed it from the pre-finals standings, and check the seeds against the first matches each team
   played, since byes mean the top seeds start later;
3. attach each existing finals match to the position whose resolved pairing it matches, in play
   order, setting `bracket_position_id` and `bracket_leg`;
4. report any match it could not place, and leave that competition unconverted.

Run it with `--dry-run` first, then publish each bracket after a look. Detroit 2018,
internationals 2014 and Brisbane 2019 Season 2 fit no template and need the custom editor (and,
for Brisbane, series support). The empty reset slots (WCT 2022, ECT 2025, Syracuse Shindig 2022)
are deleted, not attached. Once a competition is converted, its `challonge_link` is cleared so
the native bracket shows.
