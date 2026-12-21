# LFstats Documentation

Specifications and design docs for the LFstats monorepo. Start here.

## Which doc do I need?

| I want to…                                  | Read                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------ |
| Understand a raw `.tdf` game log            | [TDF_Spec.md](TDF_Spec.md)                                                     |
| Understand a Laserball `.tdf`               | [Laserball_TDF_Spec.md](Laserball_TDF_Spec.md) (a delta — read TDF_Spec first) |
| Look up a database table or column          | [Core_Schema.md](Core_Schema.md)                                               |
| Look up an SM5 per-player stat              | [Scorecard_Table_Spec.md](Scorecard_Table_Spec.md)                             |
| Look up a Laserball per-player stat         | [Laserball_Scorecard_Table_Spec.md](Laserball_Scorecard_Table_Spec.md)         |
| Work on tournaments, standings, or rosters  | [Competition_Structure.md](Competition_Structure.md)                           |
| Work on finals brackets                     | [Brackets_Spec.md](Brackets_Spec.md)                                           |
| See how legacy events were migrated         | [Legacy_Migration_TDF_Events.md](Legacy_Migration_TDF_Events.md)               |
| See how PDF-scorecard games were migrated   | [Legacy_Migration_PDF_Games.md](Legacy_Migration_PDF_Games.md)                 |
| See how PDF-era events were rebuilt         | [Legacy_Migration_PDF_Events.md](Legacy_Migration_PDF_Events.md)               |
| Change the global player ranking            | [Player_Rating.md](Player_Rating.md)                                           |
| Follow the MVP2027 formula review           | [MVP2027_Proposal.md](MVP2027_Proposal.md)                                     |
| Change how TDFs are parsed or simulated     | [chomper-design.md](chomper-design.md)                                         |
| Change Laserball ingestion specifically     | [chomper-design.md](chomper-design.md#laserball-pipeline-mission-type-28)      |
| Run or debug the ingestion tests            | [chomper-design.md](chomper-design.md#test-suite)                              |
| Add or change a public API route            | [API.md](API.md)                                                               |
| Work on the query API or MCP server         | [Query_API_Spec.md](Query_API_Spec.md)                                         |
| See how the MCP tools answer real questions | [Query_API_Eval.md](Query_API_Eval.md)                                         |
| Work on game highlights                     | [Highlights_Spec.md](Highlights_Spec.md)                                       |
| Work on push notifications                  | [Notifications_Spec.md](Notifications_Spec.md)                                 |
| Understand who can do what in the app       | [Role_Spec.md](Role_Spec.md)                                                   |
| Deploy the web app, or debug a build        | [build-and-deploy.md](build-and-deploy.md)                                     |
| Fix a game played under the wrong codename  | [Tools.md](Tools.md#fix-player--a-game-played-under-the-wrong-codename)        |

---

## By area

### File formats

- **[TDF_Spec.md](TDF_Spec.md)** — the raw game log format. All line types, all event codes,
  version-gated features, and the SM5 game rules the format encodes.
- **[Laserball_TDF_Spec.md](Laserball_TDF_Spec.md)** — Laserball's deltas to the above: mission
  type 28, its own line type 4 event codes, and no line type 7.

### Database schema

- **[Core_Schema.md](Core_Schema.md)** — SM5 core tables: identity, game structure, non-player
  entities, penalties, performance, MVP, and replay data. `game` is shared with Laserball and is
  specified here.
- **[Scorecard_Table_Spec.md](Scorecard_Table_Spec.md)** — every `sm5_scorecard` column, its source
  (line type 7 vs derived), and its position-specific null rules.
- **[Laserball_Scorecard_Table_Spec.md](Laserball_Scorecard_Table_Spec.md)** — every `lb_scorecard`
  column, with references to the PHP reference implementation.
- **[Competition_Structure.md](Competition_Structure.md)** — competition, team, roster, round,
  pool, and match tables; points derivation; mercenary rules.
- **[Brackets_Spec.md](Brackets_Spec.md)** — draft design for native finals brackets (single and
  double elim, resets, byes, play-ins, custom) replacing the Challonge embed.
- **[Legacy_Migration_TDF_Events.md](Legacy_Migration_TDF_Events.md)** — the completed migration
  of TDF-based competitive events from the legacy database: method, verification, and what was
  deliberately left different. Closed 2026-10-17; a historical reference.
- **[Legacy_Migration_PDF_Games.md](Legacy_Migration_PDF_Games.md)** — the pre-TDF games ingested
  from printed PDF scorecards: the `sm5_pdf_*` tables, synthetic `L-…` players, the timestamp
  rule, and every anomaly left as the data has it.
- **[Legacy_Migration_PDF_Events.md](Legacy_Migration_PDF_Events.md)** — the rebuild of the
  PDF-era competitive events around those games: method, verification against legacy points,
  co-play teams, and what was left for admins. Closed 2026-10-28.
- **[SM5-penalty-definitions.md](SM5-penalty-definitions.md)** — standard penalty types and their
  default score and MVP impact.
- **[MVP2027_Proposal.md](MVP2027_Proposal.md)** — draft proposal to the tournament committee for
  the next MVP formula: design goals, the current distribution by position, and what makes up
  each position's MVP today.

### Ingestion (chomper)

- **[chomper-design.md](chomper-design.md)** — the whole ingestion package in one place: the
  three-phase architecture (parse → simulate → insert), the SM5 state machine, consistency checks,
  MVP calculation, every CLI entry point, and the test suite. Two sections worth knowing by name:
  - [Laserball pipeline](chomper-design.md#laserball-pipeline-mission-type-28) — the mission-type-28
    path that shares this package: what is reused, what diverges, and how validation works without
    a line type 7.
  - [Test suite](chomper-design.md#test-suite) — running the corpus tests and reading
    `.debug.json` output.

### Application

- **[API.md](API.md)** — public API routes, response shapes, auth, and conventions for new routes.
- **[Query_API_Spec.md](Query_API_Spec.md)** — draft spec for the analytics query API and the MCP
  server built on it: shared scope object, metric registry, endpoints, limits.
- **[Query_API_Eval.md](Query_API_Eval.md)** — 30 real questions run through the MCP server, with
  checks, results and findings.
- **[Highlights_Spec.md](Highlights_Spec.md)** — automated game highlights: category
  rules, detectors, the `sm5_game_highlight` table, and replay deep links.
- **[Notifications_Spec.md](Notifications_Spec.md)** — mobile push notifications: admin alerts for
  unassigned games, following an event from the standings, the outbox and the dispatcher.
- **[Role_Spec.md](Role_Spec.md)** — the `superAdmin` / `admin` / `centerAdmin` / `uploader`
  hierarchy, center scoping, and the permission matrix.

### Operations

- **[Tools.md](Tools.md)** — how-to guides for the hand-run admin tools: `fix-player` for games
  played under the wrong codename (wrong login, swapped suits, or a member playing as a guest).
- **[build-and-deploy.md](build-and-deploy.md)** — the web app's Docker build, GHCR push, and
  self-hosted runner deploy, plus common build errors.
- **[../apps/chomper/README.md](../apps/chomper/README.md)** — chomper's worker setup, IAM
  policy, and AWS stack deployment.
- **[../scripts/google-drive-sync/README.md](../scripts/google-drive-sync/README.md)** — the Apps
  Script that syncs each site's Google Drive folder into the S3 incoming bucket. Explains the
  competition-slug-as-subfolder convention that populates `game.competition_id` at ingest.

---

## Conventions

- Table and column names in these docs use the **database** spelling (`sm5_scorecard`,
  `competition_match_game`), not the Drizzle camelCase export names.
- All timestamps are stored and documented as **center-local time**. There is no UTC conversion
  anywhere in the stack.
- Position-specific nullable columns follow one rule throughout: **null means the stat does not
  apply to that position**; `0` means it applies and the player recorded zero.
