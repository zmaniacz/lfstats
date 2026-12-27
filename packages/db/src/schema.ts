// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import {
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  pgView,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql, type SQL } from "drizzle-orm";
import type { HighlightCategory, HighlightDetails } from "./lib/highlights/detectors";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const gameOutcomeEnum = pgEnum("game_outcome", [
  "score",
  "elimination",
  "draw",
  "aborted",
  "forfeit",
  "replay",
]);

export const teamResultEnum = pgEnum("team_result", ["win", "loss", "draw"]);

// 'released' models are official formulas; 'development' models are candidates computed
// alongside them for comparison and never drive mvp_points, ratings or highlights.
export const mvpModelStatusEnum = pgEnum("mvp_model_status", ["released", "development"]);

export const destructionMethodEnum = pgEnum("destruction_method", ["shot", "missile", "awarded"]);

export const competitionTypeEnum = pgEnum("competition_type", ["competitive", "social"]);

/**
 * Which game a competition is for. Every game in it, and every stat page it feeds, is that
 * type: an `sm5` competition's matches are pairs of `competition_match_game` rows, an `lb`
 * (Laserball) competition's matches each point at one `lb_match` (its halves). Fixed at
 * creation. Laserball competitions are tournaments only, so `format` must be `team`.
 */
export const competitionGameTypeEnum = pgEnum("competition_game_type", ["sm5", "lb"]);

/**
 * How a competition is scored, orthogonal to `type`. A `team` competition runs matches
 * inside rounds and derives standings from team results; a `solo` competition has no
 * matches at all and ranks individual players on their own scorecards; a `none`
 * competition is not scored here at all — scoring is maintained by a third party and
 * LFstats is only the record of the scorecards, so it has no teams, rounds, matches or
 * enrolments and is simply a collection of games. A solo league is normally
 * `type = 'competitive', format = 'solo'`; a No Scoring event is still
 * `type = 'competitive'`, so its games feed the all-competitive aggregate like any other.
 */
export const competitionFormatEnum = pgEnum("competition_format", [
  "team",
  "solo",
  "none",
  "trios",
  "duos",
]);

/**
 * Which bucket a competition sits in when browsing (`/competitions`). Independent of both
 * `type` and `format` — it says what kind of *event* this is, not how it is scored:
 *
 * - `internationals` — the big annual world/continental championships (Internationals, ECT, WCT).
 * - `tournament` — every other tournament-style event: shindigs, random draws, invitationals.
 * - `league` — a local, site-run season that plays out over weeks, team or solo.
 *
 * Defaults to `tournament`, which is the safe bucket for a new event: it is the largest
 * group and never implies a claim about scale or recurrence.
 */
export const competitionCategoryEnum = pgEnum("competition_category", [
  "internationals",
  "tournament",
  "league",
]);

export const competitionRoundTypeEnum = pgEnum("competition_round_type", [
  "pool",
  "finals",
  "split-pool",
  "wildcard",
]);

export const competitionStateEnum = pgEnum("competition_state", [
  "preshow",
  "upcoming",
  "active",
  "completed",
]);

// Finals brackets: see docs/Brackets_Spec.md.
// The template a bracket was generated from. Nothing reads it after generation except the editor.
export const competitionBracketFormatEnum = pgEnum("competition_bracket_format", [
  "single_elim",
  "double_elim",
  "page",
  "stepladder",
  "custom",
]);

// Double elim: `reset` adds a second grand final, played only if the losers-bracket team wins the
// first. `none` for every other format.
export const competitionBracketGrandFinalEnum = pgEnum("competition_bracket_grand_final", [
  "single",
  "reset",
  "none",
]);

export const competitionBracketSeedingRuleEnum = pgEnum("competition_bracket_seeding_rule", [
  "standings",
  "pool_winners_first",
  "manual",
]);

export const competitionBracketSeedSourceEnum = pgEnum("competition_bracket_seed_source", [
  "team",
  "standings",
  "bracket_winner",
  "bracket_loser",
]);

export const competitionBracketSectionEnum = pgEnum("competition_bracket_section", [
  "play_in",
  "winners",
  "losers",
  "grand_final",
  "third_place",
  "placement",
]);

export const competitionBracketSlotSourceEnum = pgEnum("competition_bracket_slot_source", [
  "seed",
  "winner",
  "loser",
  "bye",
]);

export const competitionBracketConditionEnum = pgEnum("competition_bracket_condition", [
  "always",
  "reset",
]);

export const videoSourceEnum = pgEnum("video_source", ["admin", "api"]);

// ---------------------------------------------------------------------------
// Reference & Identity Tables
// ---------------------------------------------------------------------------

export const center = pgTable(
  "center",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryCode: integer("country_code").notNull(),
    siteCode: integer("site_code").notNull(),
    name: text("name").notNull().default("Unknown Center"),
    shortName: text("short_name"),
    city: text("city"),
    countryName: text("country_name"),
    timezone: text("timezone"),
  },
  (t) => [
    unique().on(t.countryCode, t.siteCode),
    // Trigram index for the query API's fuzzy name lookup (resolve). Needs pg_trgm.
    index("center_name_trgm_idx").using("gin", t.name.op("gin_trgm_ops")),
  ],
);

export const player = pgTable(
  "player",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    iplId: text("ipl_id").notNull().unique(),
    memberId: text("member_id"),
    currentCallsign: text("current_callsign").notNull(),
    firstSeenAt: timestamp("first_seen_at").notNull(),
  },
  (t) => [
    // Not unique: nothing guarantees it, and the query API treats a shared member id as
    // ambiguous rather than picking one.
    index("player_member_id_idx").on(t.memberId),
    index("player_current_callsign_trgm_idx").using("gin", t.currentCallsign.op("gin_trgm_ops")),
  ],
);

export const playerCallsignHistory = pgTable(
  "player_callsign_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => player.id),
    callsign: text("callsign").notNull(),
    firstSeenAt: timestamp("first_seen_at").notNull(),
    lastSeenAt: timestamp("last_seen_at").notNull(),
  },
  (t) => [
    unique().on(t.playerId, t.callsign),
    index("player_callsign_history_callsign_trgm_idx").using("gin", t.callsign.op("gin_trgm_ops")),
  ],
);

export const battlesuit = pgTable(
  "battlesuit",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centerId: uuid("center_id")
      .notNull()
      .references(() => center.id),
    name: text("name").notNull(),
    hardwareId: text("hardware_id"),
  },
  (t) => [unique().on(t.centerId, t.name)],
);

export const target = pgTable(
  "target",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centerId: uuid("center_id")
      .notNull()
      .references(() => center.id),
    hardwareId: text("hardware_id").notNull(),
    name: text("name").notNull(),
  },
  (t) => [unique().on(t.centerId, t.hardwareId)],
);

// ---------------------------------------------------------------------------
// SM5 MVP Model (defined before sm5Scorecard — sm5Scorecard holds the FK)
// ---------------------------------------------------------------------------

/**
 * Versioned parameters for the global player rating, mirroring `sm5_mvp_model`.
 * Every `player_rating` row records which version produced it, so a future
 * re-model cannot silently reinterpret published numbers.
 *
 * `parameters` holds the fitted model's configuration: the L2 strength, the
 * margin weighting, the social-game weight, the rolling window length, and the
 * games minimum.
 */
export const sm5RatingModel = pgTable("sm5_rating_model", {
  id: uuid("id").primaryKey().defaultRandom(),
  version: text("version").notNull().unique(),
  releasedAt: timestamp("released_at").notNull(),
  retiredAt: timestamp("retired_at"),
  description: text("description"),
  parameters: jsonb("parameters").notNull(),
});

/**
 * The published global ranking: one row per qualifying player per recompute.
 *
 * Rebuilt wholesale by `recalc-rating`, never updated incrementally. The rating
 * is a batch fit over every game in the window simultaneously, so one new game
 * shifts every player's number — there is no correct incremental update, and a
 * full replay is also what makes penalty edits, reingests and `exclude` flips
 * automatically correct.
 */
export const playerRating = pgTable(
  "player_rating",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => player.id, { onDelete: "cascade" }),
    ratingModelId: uuid("rating_model_id")
      .notNull()
      .references(() => sm5RatingModel.id),
    /** Bradley-Terry strength on the logit scale. Higher is better; ~0 is average. */
    rating: doublePrecision("rating").notNull(),
    /** Bootstrap standard error. Drives both the display grouping and rank ranges. */
    standardError: doublePrecision("standard_error"),
    /** 1-based position among qualifying players, ordered by rating. */
    rank: integer("rank").notNull(),
    /**
     * Display grouping ordinal within the leaderboard's ranked head. Consecutive
     * players share a value when the gap between them is smaller than the
     * measurement noise — i.e. when their ordering is not a real claim.
     */
    ratingGroup: integer("rating_group").notNull(),
    gamesPlayed: integer("games_played").notNull(),
    wins: integer("wins").notNull(),
    losses: integer("losses").notNull(),
    draws: integer("draws").notNull(),
    /** Inclusive lower bound of the rolling window these numbers cover. */
    windowStart: timestamp("window_start").notNull(),
    windowEnd: timestamp("window_end").notNull(),
    computedAt: timestamp("computed_at").notNull().defaultNow(),
  },
  (t) => [
    // One rating per player per model version — the recompute replaces in place.
    unique().on(t.playerId, t.ratingModelId),
    index("player_rating_rank_idx").on(t.rank),
  ],
);

export const sm5MvpModel = pgTable(
  "sm5_mvp_model",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    version: text("version").notNull().unique(),
    // For a development model this is the date the candidate was added, not a release.
    releasedAt: timestamp("released_at").notNull(),
    retiredAt: timestamp("retired_at"),
    description: text("description"),
    parameters: jsonb("parameters").notNull(),
    status: mvpModelStatusEnum("status").notNull().default("released"),
    // Exactly one model is the default: it alone writes sm5_scorecard.mvp_points /
    // mvp_model_id and drives everything official. Every non-retired model gets
    // sm5_scorecard_mvp breakdown rows.
    isDefault: boolean("is_default").notNull().default(false),
  },
  (t) => [
    uniqueIndex("sm5_mvp_model_single_default_idx")
      .on(t.isDefault)
      .where(sql`${t.isDefault}`),
  ],
);

// ---------------------------------------------------------------------------
// Game Organization Tables
// ---------------------------------------------------------------------------

export const competition = pgTable(
  "competition",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    type: competitionTypeEnum("type").notNull(),
    gameType: competitionGameTypeEnum("game_type").notNull().default("sm5"),
    format: competitionFormatEnum("format").notNull().default("team"),
    category: competitionCategoryEnum("category").notNull().default("tournament"),
    state: competitionStateEnum("state").notNull().default("active"),
    hostCenterId: uuid("host_center_id").references(() => center.id),
    startDate: date("start_date").notNull(),
    endDate: date("end_date"),
    description: text("description"),
    challongeLink: text("challonge_link"),
    challongeBracketHeight: integer("challonge_bracket_height"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("competition_name_trgm_idx").using("gin", t.name.op("gin_trgm_ops")),
    // Laserball has only the tournament (team) format for now.
    check("competition_lb_format_check", sql`${t.gameType} <> 'lb' or ${t.format} = 'team'`),
  ],
);

export const competitionTeam = pgTable(
  "competition_team",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competition.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    shortName: text("short_name"),
    hasLogo: boolean("has_logo").notNull().default(false),
    logoVersion: integer("logo_version").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [unique().on(t.competitionId, t.name), unique().on(t.competitionId, t.slug)],
);

export const competitionTeamPlayer = pgTable(
  "competition_team_player",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    competitionTeamId: uuid("competition_team_id")
      .notNull()
      .references(() => competitionTeam.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => player.id, { onDelete: "cascade" }),
    isMercenary: boolean("is_mercenary").notNull().default(false),
    hasProfilePicture: boolean("has_profile_picture").notNull().default(false),
    pictureVersion: integer("picture_version").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.competitionTeamId, t.playerId),
    index("competition_team_player_player_id_idx").on(t.playerId),
  ],
);

/**
 * A standings-point adjustment to one team, outside any match: a deduction for a referee
 * no-show, a sanction, a correction. Summed into the team's points on the whole-competition
 * standings (not the per-round views, since it belongs to no round). `points` is signed.
 * Numeric because a Laserball match is worth 1 point (a tie 0.5), so its adjustments come in
 * halves; SM5 adjustments are still refused unless whole.
 */
export const competitionTeamAdjustment = pgTable(
  "competition_team_adjustment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competition.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => competitionTeam.id, { onDelete: "cascade" }),
    points: numeric("points", { precision: 5, scale: 1, mode: "number" }).notNull(),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("competition_team_adjustment_competition_id_idx").on(t.competitionId),
    check("competition_team_adjustment_points_nonzero_check", sql`${t.points} <> 0`),
  ],
);

/**
 * Enrollment in a solo-format competition, and the player's handicap for it. Only enrolled
 * players appear in solo standings; the handicap is added to each of their counted games'
 * MVP when computing Total MVP, and may be negative. `playerId` is NOT NULL, so guest
 * scorecards (which carry a null `player_id`) can never be enrolled.
 */
export const competitionPlayer = pgTable(
  "competition_player",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competition.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => player.id, { onDelete: "cascade" }),
    handicap: integer("handicap").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.competitionId, t.playerId),
    index("competition_player_player_id_idx").on(t.playerId),
  ],
);

export const competitionRound = pgTable(
  "competition_round",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competition.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    roundNumber: integer("round_number").notNull(),
    type: competitionRoundTypeEnum("type").notNull(),
    // Scales every competition point earned in this round (game points and the
    // match bonus). 1 = normal scoring.
    multiplier: integer("multiplier").notNull().default(1),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [unique().on(t.competitionId, t.roundNumber)],
);

export const competitionPool = pgTable(
  "competition_pool",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roundId: uuid("round_id")
      .notNull()
      .references(() => competitionRound.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [unique().on(t.roundId, t.name)],
);

export const competitionRoundTeamPool = pgTable(
  "competition_round_team_pool",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roundId: uuid("round_id")
      .notNull()
      .references(() => competitionRound.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => competitionTeam.id, { onDelete: "cascade" }),
    poolId: uuid("pool_id")
      .notNull()
      .references(() => competitionPool.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.roundId, t.teamId),
    index("competition_round_team_pool_pool_id_idx").on(t.poolId),
  ],
);

export const competitionMatch = pgTable(
  "competition_match",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competition.id, { onDelete: "cascade" }),
    roundId: uuid("round_id")
      .notNull()
      .references(() => competitionRound.id, { onDelete: "cascade" }),
    poolId: uuid("pool_id").references(() => competitionPool.id, { onDelete: "set null" }),
    matchNumber: integer("match_number").notNull(),
    team1Id: uuid("team1_id").references(() => competitionTeam.id),
    team2Id: uuid("team2_id").references(() => competitionTeam.id),
    // Trios and duos only: the second team on each side. Null for every other format.
    team1PartnerId: uuid("team1_partner_id").references(() => competitionTeam.id),
    team2PartnerId: uuid("team2_partner_id").references(() => competitionTeam.id),
    // Duos only: the third duo on each side. Null for every other format.
    team1Partner2Id: uuid("team1_partner2_id").references(() => competitionTeam.id),
    team2Partner2Id: uuid("team2_partner2_id").references(() => competitionTeam.id),
    game1ScheduledStartTime: timestamp("game1_scheduled_start_time"),
    game2ScheduledStartTime: timestamp("game2_scheduled_start_time"),
    // The bracket position this match is played for, and which leg: 1 for the match itself,
    // 2 for an admin-added tiebreak. Null outside a bracket. SET NULL so deleting a bracket
    // never deletes a match that has games — see docs/Brackets_Spec.md.
    bracketPositionId: uuid("bracket_position_id"),
    bracketLeg: integer("bracket_leg"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.roundId, t.matchNumber),
    unique("competition_match_bracket_position_leg_unique").on(t.bracketPositionId, t.bracketLeg),
    // Named by hand: the generated name is over Postgres's 63-character limit.
    foreignKey({
      name: "competition_match_bracket_position_id_fk",
      columns: [t.bracketPositionId],
      foreignColumns: [competitionBracketPosition.id],
    }).onDelete("set null"),
    index("competition_match_competition_id_idx").on(t.competitionId),
    // No team may appear twice in one match. Null slots (unscheduled) are ignored.
    check(
      "competition_match_distinct_teams_check",
      // Pairwise so a null slot compares as unknown, which a CHECK treats as passing.
      sql`${t.team1Id} <> ${t.team2Id}
        and ${t.team1PartnerId} <> ${t.team1Id} and ${t.team1PartnerId} <> ${t.team2Id}
        and ${t.team2PartnerId} <> ${t.team1Id} and ${t.team2PartnerId} <> ${t.team2Id}
        and ${t.team1PartnerId} <> ${t.team2PartnerId}
        and ${t.team1Partner2Id} <> ${t.team1Id} and ${t.team1Partner2Id} <> ${t.team2Id}
        and ${t.team1Partner2Id} <> ${t.team1PartnerId} and ${t.team1Partner2Id} <> ${t.team2PartnerId}
        and ${t.team2Partner2Id} <> ${t.team1Id} and ${t.team2Partner2Id} <> ${t.team2Id}
        and ${t.team2Partner2Id} <> ${t.team1PartnerId} and ${t.team2Partner2Id} <> ${t.team2PartnerId}
        and ${t.team1Partner2Id} <> ${t.team2Partner2Id}`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Finals brackets (docs/Brackets_Spec.md)
// ---------------------------------------------------------------------------

export const competitionBracket = pgTable(
  "competition_bracket",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    competitionId: uuid("competition_id")
      .notNull()
      .references(() => competition.id, { onDelete: "cascade" }),
    // The round the bracket's matches are created in (a finals or wildcard round).
    roundId: uuid("round_id")
      .notNull()
      .references(() => competitionRound.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    format: competitionBracketFormatEnum("format").notNull(),
    size: integer("size").notNull(),
    grandFinal: competitionBracketGrandFinalEnum("grand_final").notNull().default("none"),
    thirdPlace: boolean("third_place").notNull().default(false),
    gamesPerMatch: integer("games_per_match").notNull().default(2),
    seedingRule: competitionBracketSeedingRuleEnum("seeding_rule").notNull().default("standings"),
    // The standings to seed from; null = the whole competition.
    seedingRoundId: uuid("seeding_round_id").references(() => competitionRound.id, {
      onDelete: "set null",
    }),
    seedsLockedAt: timestamp("seeds_locked_at"),
    published: boolean("published").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.competitionId, t.name),
    index("competition_bracket_round_id_idx").on(t.roundId),
    check("competition_bracket_size_check", sql`${t.size} >= 2`),
    check("competition_bracket_games_per_match_check", sql`${t.gamesPerMatch} in (1, 2)`),
  ],
);

export const competitionBracketPosition = pgTable(
  "competition_bracket_position",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bracketId: uuid("bracket_id").notNull(),
    // Structural code: W2-1, L3-2, GF, GF2, 3P.
    code: text("code").notNull(),
    section: competitionBracketSectionEnum("section").notNull(),
    column: integer("column").notNull(),
    row: integer("row").notNull(),
    // Null = the default label from the section and column (defaultPositionLabel()).
    label: text("label"),
    slot1Source: competitionBracketSlotSourceEnum("slot1_source").notNull(),
    slot1Seed: integer("slot1_seed"),
    slot1PositionId: uuid("slot1_position_id"),
    slot2Source: competitionBracketSlotSourceEnum("slot2_source").notNull(),
    slot2Seed: integer("slot2_seed"),
    slot2PositionId: uuid("slot2_position_id"),
    condition: competitionBracketConditionEnum("condition").notNull().default("always"),
    conditionPositionId: uuid("condition_position_id"),
    // Final placement of this position's loser, when that loser is eliminated here.
    loserPlacement: integer("loser_placement"),
    // Overrides the bracket's games_per_match.
    gamesPerMatch: integer("games_per_match"),
    // An admin's decision on who advances, over the match result.
    decidedTeamId: uuid("decided_team_id"),
    decidedReason: text("decided_reason"),
    decidedBy: text("decided_by"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.bracketId, t.code),
    // FKs named by hand where the generated name is over Postgres's 63-character limit.
    foreignKey({
      name: "cbp_bracket_id_fk",
      columns: [t.bracketId],
      foreignColumns: [competitionBracket.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "cbp_decided_team_id_fk",
      columns: [t.decidedTeamId],
      foreignColumns: [competitionTeam.id],
      // Deleting the team undoes the decision; the reason is left behind, unread.
    }).onDelete("set null"),
    // Self-references. Default NO ACTION: a position another one feeds from can't be deleted
    // on its own, while deleting the whole bracket (one cascading statement) still works.
    foreignKey({
      name: "cbp_slot1_position_id_fk",
      columns: [t.slot1PositionId],
      foreignColumns: [t.id],
    }),
    foreignKey({
      name: "cbp_slot2_position_id_fk",
      columns: [t.slot2PositionId],
      foreignColumns: [t.id],
    }),
    foreignKey({
      name: "cbp_condition_position_id_fk",
      columns: [t.conditionPositionId],
      foreignColumns: [t.id],
    }),
    check(
      "cbp_slot1_source_check",
      sql`(${t.slot1Source} = 'seed') = (${t.slot1Seed} is not null)
        and (${t.slot1Source} in ('winner', 'loser')) = (${t.slot1PositionId} is not null)`,
    ),
    check(
      "cbp_slot2_source_check",
      sql`(${t.slot2Source} = 'seed') = (${t.slot2Seed} is not null)
        and (${t.slot2Source} in ('winner', 'loser')) = (${t.slot2PositionId} is not null)`,
    ),
    check(
      "cbp_condition_check",
      sql`(${t.condition} = 'reset') = (${t.conditionPositionId} is not null)`,
    ),
    check(
      "cbp_not_self_check",
      sql`${t.slot1PositionId} <> ${t.id} and ${t.slot2PositionId} <> ${t.id}
        and ${t.conditionPositionId} <> ${t.id}`,
    ),
    check(
      "cbp_decided_reason_check",
      sql`${t.decidedTeamId} is null or ${t.decidedReason} is not null`,
    ),
    check(
      "cbp_games_per_match_check",
      sql`${t.gamesPerMatch} is null or ${t.gamesPerMatch} in (1, 2)`,
    ),
  ],
);

export const competitionBracketSeed = pgTable(
  "competition_bracket_seed",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bracketId: uuid("bracket_id")
      .notNull()
      .references(() => competitionBracket.id, { onDelete: "cascade" }),
    seed: integer("seed").notNull(),
    source: competitionBracketSeedSourceEnum("source").notNull(),
    // The seeded team. Null for a bracket_winner/bracket_loser seed (resolved from the other
    // bracket) and for a seed not filled in yet.
    // Deleting the team empties the seed, to be filled again.
    teamId: uuid("team_id").references(() => competitionTeam.id, { onDelete: "set null" }),
    // `standings`: which standings (round null = whole competition), which pool, which rank.
    standingsRoundId: uuid("standings_round_id"),
    standingsPoolId: uuid("standings_pool_id"),
    standingsRank: integer("standings_rank"),
    // `bracket_winner`/`bracket_loser`: a position in another bracket (a play-in).
    sourcePositionId: uuid("source_position_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.bracketId, t.seed),
    // FKs named by hand: the generated names are over Postgres's 63-character limit.
    foreignKey({
      name: "cbs_standings_round_id_fk",
      columns: [t.standingsRoundId],
      foreignColumns: [competitionRound.id],
    }).onDelete("set null"),
    foreignKey({
      name: "cbs_standings_pool_id_fk",
      columns: [t.standingsPoolId],
      foreignColumns: [competitionPool.id],
    }).onDelete("set null"),
    foreignKey({
      name: "cbs_source_position_id_fk",
      columns: [t.sourcePositionId],
      foreignColumns: [competitionBracketPosition.id],
    }),
    uniqueIndex("competition_bracket_seed_team_idx")
      .on(t.bracketId, t.teamId)
      .where(sql`${t.teamId} is not null`),
    check("competition_bracket_seed_positive_check", sql`${t.seed} >= 1`),
    check(
      "competition_bracket_seed_source_check",
      sql`(${t.source} = 'standings') = (${t.standingsRank} is not null)
        and (${t.source} in ('bracket_winner', 'bracket_loser')) = (${t.sourcePositionId} is not null)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Game Structure Tables
// ---------------------------------------------------------------------------

export const game = pgTable(
  "game",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centerId: uuid("center_id")
      .notNull()
      .references(() => center.id),
    competitionId: uuid("competition_id").references(() => competition.id, {
      onDelete: "set null",
    }),
    startTime: timestamp("start_time").notNull(),
    tdfFilename: text("tdf_filename").notNull(),
    outcome: gameOutcomeEnum("outcome").notNull(),
    scheduledDuration: integer("scheduled_duration").notNull(),
    actualDuration: integer("actual_duration").notNull(),
    type: text("type").notNull(),
    description: text("description"),
    exclude: boolean("exclude").notNull().default(false),
  },
  (t) => [
    unique().on(t.centerId, t.startTime),
    index("game_start_time_idx").on(t.startTime),
    index("game_competition_id_idx").on(t.competitionId),
  ],
);

export const sm5GameTeam = pgTable(
  "sm5_game_team",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    tdfTeamIndex: integer("tdf_team_index").notNull(),
    isNeutral: boolean("is_neutral").notNull(),
    name: text("name").notNull(),
    colourEnum: integer("colour_enum").notNull(),
    colourRgb: text("colour_rgb"),
    // Null for the Neutral team — concept does not apply
    score: integer("score"),
    eliminationBonus: integer("elimination_bonus"),
    // Live sum of non-rescinded sm5_game_penalty.score_value for this team,
    // maintained by recalculateGameResult() alongside `result`.
    penaltyScore: integer("penalty_score"),
    result: teamResultEnum("result"),
    eliminated: boolean("eliminated"),
  },
  (t) => [unique().on(t.gameId, t.tdfTeamIndex)],
);

export const competitionMatchGame = pgTable(
  "competition_match_game",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    matchId: uuid("match_id")
      .notNull()
      .references(() => competitionMatch.id, { onDelete: "cascade" }),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    gameNumber: integer("game_number").notNull(),
    // Each side points at the game team it played as: an sm5_game_team for a TDF game, an
    // sm5_pdf_game_team for a PDF-era legacy game. Exactly one pair is set (see the check);
    // write these, and read team1/team2GameTeamId.
    team1Sm5GameTeamId: uuid("team1_sm5_game_team_id"),
    team2Sm5GameTeamId: uuid("team2_sm5_game_team_id"),
    team1PdfGameTeamId: uuid("team1_pdf_game_team_id"),
    team2PdfGameTeamId: uuid("team2_pdf_game_team_id"),
    // Whichever game team the side played as, of either kind. Join to competition_game_side
    // for its score and result.
    team1GameTeamId: uuid("team1_game_team_id")
      .notNull()
      .generatedAlwaysAs(
        (): SQL =>
          sql`coalesce(${competitionMatchGame.team1Sm5GameTeamId}, ${competitionMatchGame.team1PdfGameTeamId})`,
      ),
    team2GameTeamId: uuid("team2_game_team_id")
      .notNull()
      .generatedAlwaysAs(
        (): SQL =>
          sql`coalesce(${competitionMatchGame.team2Sm5GameTeamId}, ${competitionMatchGame.team2PdfGameTeamId})`,
      ),
    // Who filled the slot: "auto" for ingest auto-assignment, else the admin's email. Null for
    // assignments made before the column existed. Free text, like lb_match.linked_by.
    assignedBy: text("assigned_by"),
  },
  (t) => [
    unique().on(t.matchId, t.gameNumber),
    unique().on(t.gameId),
    // Named explicitly: drizzle's default names run past Postgres's 63-character limit.
    foreignKey({
      name: "cmg_team1_sm5_game_team_id_fk",
      columns: [t.team1Sm5GameTeamId],
      foreignColumns: [sm5GameTeam.id],
    }),
    foreignKey({
      name: "cmg_team2_sm5_game_team_id_fk",
      columns: [t.team2Sm5GameTeamId],
      foreignColumns: [sm5GameTeam.id],
    }),
    foreignKey({
      name: "cmg_team1_pdf_game_team_id_fk",
      columns: [t.team1PdfGameTeamId],
      foreignColumns: [sm5PdfGameTeam.id],
    }),
    foreignKey({
      name: "cmg_team2_pdf_game_team_id_fk",
      columns: [t.team2PdfGameTeamId],
      foreignColumns: [sm5PdfGameTeam.id],
    }),
    check(
      "competition_match_game_one_side_kind_check",
      sql`(${t.team1Sm5GameTeamId} is not null and ${t.team2Sm5GameTeamId} is not null
           and ${t.team1PdfGameTeamId} is null and ${t.team2PdfGameTeamId} is null)
        or (${t.team1Sm5GameTeamId} is null and ${t.team2Sm5GameTeamId} is null
           and ${t.team1PdfGameTeamId} is not null and ${t.team2PdfGameTeamId} is not null)`,
    ),
  ],
);

/**
 * Every game team a competition match game can point at, TDF and PDF-era alike, with just
 * what match points need. Join on competition_match_game.team1/team2_game_team_id.
 */
export const competitionGameSide = pgView("competition_game_side", {
  id: uuid("id").notNull(),
  gameId: uuid("game_id").notNull(),
  score: integer("score"),
  eliminationBonus: integer("elimination_bonus"),
  penaltyScore: integer("penalty_score"),
  result: teamResultEnum("result"),
  eliminated: boolean("eliminated"),
  colourEnum: integer("colour_enum").notNull(),
}).as(sql`
  select id, game_id, score, elimination_bonus, penalty_score, result, eliminated, colour_enum
  from sm5_game_team
  union all
  select id, game_id, score, elimination_bonus, penalty_score, result, eliminated, colour_enum
  from sm5_pdf_game_team
`);

/**
 * Every scorecard a competition team's games can hold, TDF and PDF-era alike: just enough to
 * say who played for which game team. `player_id` is null for TDF guests.
 */
export const competitionScorecard = pgView("competition_scorecard", {
  id: uuid("id").notNull(),
  gameId: uuid("game_id").notNull(),
  teamId: uuid("team_id").notNull(),
  playerId: uuid("player_id"),
  isMercenary: boolean("is_mercenary").notNull(),
}).as(sql`
  select id, game_id, team_id, player_id, is_mercenary from sm5_scorecard
  union all
  select id, game_id, team_id, player_id, is_mercenary from sm5_pdf_scorecard
`);

// ---------------------------------------------------------------------------
// Non-Player Entity Tables
// ---------------------------------------------------------------------------

export const sm5GameTarget = pgTable(
  "sm5_game_target",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    targetId: uuid("target_id")
      .notNull()
      .references(() => target.id),
    gameTeamId: uuid("game_team_id").references(() => sm5GameTeam.id, {
      onDelete: "cascade",
    }),
    type: text("type").notNull(),
  },
  (t) => [
    unique().on(t.gameId, t.targetId),
    index("sm5_game_target_game_team_id_idx").on(t.gameTeamId),
  ],
);

export const gameReferee = pgTable(
  "game_referee",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    // Either player_id+ipl_id (iplId login) or hardware_id — not both
    playerId: uuid("player_id").references(() => player.id),
    iplId: text("ipl_id"),
    callsign: text("callsign").notNull(),
    battlesuitId: uuid("battlesuit_id").references(() => battlesuit.id),
    hardwareId: text("hardware_id"),
  },
  (t) => [index("game_referee_game_id_idx").on(t.gameId)],
);

// ---------------------------------------------------------------------------
// SM5 Player Performance Tables
// ---------------------------------------------------------------------------

export const sm5Scorecard = pgTable(
  "sm5_scorecard",
  {
    id: uuid("id").primaryKey().defaultRandom(),

    // Identity & Context
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    playerId: uuid("player_id").references(() => player.id),
    teamId: uuid("team_id")
      .notNull()
      .references(() => sm5GameTeam.id, { onDelete: "cascade" }),
    battlesuitId: uuid("battlesuit_id").references(() => battlesuit.id),
    iplId: text("ipl_id"),
    callsign: text("callsign").notNull(),
    position: integer("position").notNull(),
    eliminated: boolean("eliminated").notNull(),
    endTime: timestamp("end_time").notNull(),
    isMercenary: boolean("is_mercenary").notNull().default(false),

    // Shot Stats
    shotsFired: integer("shots_fired").notNull(),
    shotsHit: integer("shots_hit").notNull(),
    shotsHitOpponent: integer("shots_hit_opponent").notNull(),
    shotsHitTeam: integer("shots_hit_team").notNull(),
    shotsHitOpponent3hit: integer("shots_hit_opponent_3hit").notNull(),
    shotsHitOpponentMedic: integer("shots_hit_opponent_medic").notNull(),
    shotsHitTeamMedic: integer("shots_hit_team_medic").notNull(),
    timesHit: integer("times_hit").notNull(),
    timesReset: integer("times_reset").notNull().default(0),

    // Missile Stats
    missileHits: integer("missile_hits").notNull(),
    missilesHitOpponent: integer("missiles_hit_opponent").notNull(),
    missilesHitTeam: integer("missiles_hit_team").notNull(),
    missilesHitOpponentMedic: integer("missiles_hit_opponent_medic").notNull(),
    missilesHitTeamMedic: integer("missiles_hit_team_medic").notNull(),
    timesHitByMissile: integer("times_hit_by_missile").notNull(),
    timesResetByMissile: integer("times_reset_by_missile").notNull().default(0),
    medicHits: integer("medic_hits").notNull().default(0),
    teamMedicHits: integer("team_medic_hits").notNull().default(0),

    // Nuke Stats — Commander only; null for all other positions
    nukesActivated: integer("nukes_activated"),
    nukesDetonated: integer("nukes_detonated"),
    nukesHitMedic: integer("nukes_hit_medic"),
    livesRemovedByNuke: integer("lives_removed_by_nuke"),
    totalNukeActivationTime: integer("total_nuke_activation_time"),
    averageNukeActivationTime: integer("average_nuke_activation_time"),

    // Nuke Cancel Stats — all positions
    nukesCanceled: integer("nukes_canceled").notNull(),
    teamNukesCanceled: integer("team_nukes_canceled").notNull(),

    // Nuke-cancelled-by-nuke stats — Commander only
    nukesCanceledByNuke: integer("nukes_canceled_by_nuke"),
    ownNukesCanceledByNuke: integer("own_nukes_canceled_by_nuke"),

    // Special Ability Stats — position-specific, null where not applicable
    rapidFire: integer("rapid_fire"), // Scout only
    totalRapidTime: integer("total_rapid_time"), // Scout only
    averageRapidTime: integer("average_rapid_time"), // Scout only
    shotsFiredDuringRapid: integer("shots_fired_during_rapid"), // Scout only
    shotsHitDuringRapid: integer("shots_hit_during_rapid"), // Scout only
    shotsHitOpponentDuringRapid: integer("shots_hit_opponent_during_rapid"), // Scout only
    shotsHitTeamDuringRapid: integer("shots_hit_team_during_rapid"), // Scout only
    accuracyDuringRapid: doublePrecision("accuracy_during_rapid"), // Scout only
    ammoBoost: integer("ammo_boost"), // Ammo Carrier only
    lifeBoost: integer("life_boost"), // Medic only
    // Teammates reached by this player's boosts, summed over every boost: a teammate counts
    // once per boost whose state row shows their shots (ammo) / lives (life) went up.
    ammoBoostRecipients: integer("ammo_boost_recipients"), // Ammo Carrier only
    lifeBoostRecipients: integer("life_boost_recipients"), // Medic only

    // Support Stats — Ammo Carrier and Medic only; null for all other positions
    resuppliesGiven: integer("resupplies_given"),
    doubleResuppliesGiven: integer("double_resupplies_given"),
    // Received stats apply to all positions
    resuppliesReceivedAmmo: integer("resupplies_received_ammo").notNull(),
    resuppliesReceivedLives: integer("resupplies_received_lives").notNull(),
    emergencyResuppliesReceivedAmmo: integer("emergency_resupplies_received_ammo")
      .notNull()
      .default(0),
    emergencyResuppliesReceivedLives: integer("emergency_resupplies_received_lives")
      .notNull()
      .default(0),
    doubleResuppliesReceived: integer("double_resupplies_received").notNull(),

    // Combat Outcomes
    deactivatedOpponent: integer("deactivated_opponent").notNull(),
    deactivatedTeam: integer("deactivated_team").notNull(),
    eliminatedOpponent: integer("eliminated_opponent").notNull(),
    eliminatedTeam: integer("eliminated_team").notNull(),
    eliminatedOpponentMedic: integer("eliminated_opponent_medic").notNull(),
    eliminatedTeamMedic: integer("eliminated_team_medic").notNull(),
    assists: integer("assists").notNull(),
    resetOpponent: integer("reset_opponent").notNull(),
    resetTeam: integer("reset_team").notNull(),
    missileResetOpponent: integer("missile_reset_opponent").notNull(),
    missileResetTeam: integer("missile_reset_team").notNull(),

    // SP Tracking — null for Heavy Weapons only
    spEarned: integer("sp_earned"),
    spSpent: integer("sp_spent"),

    // Targets
    targetsDestroyed: integer("targets_destroyed").notNull(),

    // Penalties
    penalties: integer("penalties").notNull(),

    // End State
    livesLeft: integer("lives_left").notNull(),
    shotsLeft: integer("shots_left").notNull(),

    // Uptime & Downtime (ms; the three always sum to game time for this player)
    uptime: integer("uptime").notNull(),
    resupplyDowntime: integer("resupply_downtime").notNull(),
    otherDowntime: integer("other_downtime").notNull(),

    // Derived Performance
    score: integer("score").notNull(),
    accuracy: doublePrecision("accuracy").notNull(),
    hitDiff: doublePrecision("hit_diff").notNull(),
    mvpPoints: doublePrecision("mvp_points").notNull(),
    mvpModelId: uuid("mvp_model_id")
      .notNull()
      .references(() => sm5MvpModel.id),
  },
  (t) => [
    index("sm5_scorecard_game_id_idx").on(t.gameId),
    index("sm5_scorecard_team_id_idx").on(t.teamId),
    index("sm5_scorecard_player_id_idx").on(t.playerId),
    index("sm5_scorecard_ipl_id_idx").on(t.iplId),
  ],
);

export const sm5GameTargetDestruction = pgTable(
  "sm5_game_target_destruction",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameTargetId: uuid("game_target_id").notNull(),
    scorecardId: uuid("scorecard_id").notNull(),
    method: destructionMethodEnum("method").notNull(),
    time: integer("time").notNull(),
  },
  (t) => [
    foreignKey({
      name: "sm5_gtd_game_target_id_fk",
      columns: [t.gameTargetId],
      foreignColumns: [sm5GameTarget.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "sm5_gtd_scorecard_id_fk",
      columns: [t.scorecardId],
      foreignColumns: [sm5Scorecard.id],
    }).onDelete("cascade"),
    index("sm5_gtd_game_target_id_idx").on(t.gameTargetId),
    index("sm5_gtd_scorecard_id_idx").on(t.scorecardId),
  ],
);

export const sm5GamePenalty = pgTable(
  "sm5_game_penalty",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    // set null so gameReferee cascade-delete doesn't conflict with gameId cascade-delete ordering
    refereeId: uuid("referee_id").references(() => gameReferee.id, {
      onDelete: "set null",
    }),
    scorecardId: uuid("scorecard_id")
      .notNull()
      .references(() => sm5Scorecard.id, { onDelete: "cascade" }),
    scoreValue: integer("score_value").notNull(),
    description: text("description").notNull(),
    time: integer("time"),
    type: text("type").notNull().default("Common Foul"),
    mvpValue: doublePrecision("mvp_value").notNull().default(0),
    inGame: boolean("in_game").notNull().default(true),
    rescinded: boolean("rescinded").notNull().default(false),
  },
  (t) => [
    index("sm5_game_penalty_scorecard_id_idx").on(t.scorecardId),
    index("sm5_game_penalty_game_id_idx").on(t.gameId),
    index("sm5_game_penalty_referee_id_idx").on(t.refereeId),
  ],
);

export const sm5GameTeamPenalty = pgTable(
  "sm5_game_team_penalty",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    gameTeamId: uuid("game_team_id")
      .notNull()
      .references(() => sm5GameTeam.id, { onDelete: "cascade" }),
    // set null so gameReferee cascade-delete doesn't conflict with gameId cascade-delete ordering
    refereeId: uuid("referee_id").references(() => gameReferee.id, {
      onDelete: "set null",
    }),
    scoreValue: integer("score_value").notNull(),
    description: text("description").notNull(),
    time: integer("time"),
    type: text("type").notNull().default("Common Foul"),
    inGame: boolean("in_game").notNull().default(true),
    rescinded: boolean("rescinded").notNull().default(false),
  },
  (t) => [
    index("sm5_game_team_penalty_game_team_id_idx").on(t.gameTeamId),
    index("sm5_game_team_penalty_game_id_idx").on(t.gameId),
    index("sm5_game_team_penalty_referee_id_idx").on(t.refereeId),
  ],
);

export const sm5GamePlayerInteraction = pgTable(
  "sm5_game_player_interaction",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    scorecardId: uuid("scorecard_id")
      .notNull()
      .references(() => sm5Scorecard.id, { onDelete: "cascade" }),
    targetScorecardId: uuid("target_scorecard_id").notNull(),
    shotsHit: integer("shots_hit").notNull(),
    shotDeactivations: integer("shot_deactivations").notNull(),
    missileHits: integer("missile_hits").notNull(),
    resets: integer("resets").notNull().default(0),
    missileResets: integer("missile_resets").notNull().default(0),
  },
  (t) => [
    unique("sm5_game_player_interaction_unique").on(t.gameId, t.scorecardId, t.targetScorecardId),
    foreignKey({
      name: "sm5_gpi_tgt_scorecard_id_fk",
      columns: [t.targetScorecardId],
      foreignColumns: [sm5Scorecard.id],
    }).onDelete("cascade"),
    index("sm5_gpi_scorecard_id_idx").on(t.scorecardId),
    index("sm5_gpi_target_scorecard_id_idx").on(t.targetScorecardId),
  ],
);

// ---------------------------------------------------------------------------
// SM5 MVP Scoring Tables
// ---------------------------------------------------------------------------

export const sm5ScorecardMvp = pgTable(
  "sm5_scorecard_mvp",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scorecardId: uuid("scorecard_id")
      .notNull()
      .references(() => sm5Scorecard.id, { onDelete: "cascade" }),
    mvpModelId: uuid("mvp_model_id")
      .notNull()
      .references(() => sm5MvpModel.id),
    component: text("component").notNull(),
    inputValue: doublePrecision("input_value").notNull(),
    points: doublePrecision("points").notNull(),
  },
  (t) => [unique().on(t.scorecardId, t.mvpModelId, t.component)],
);

// ---------------------------------------------------------------------------
// SM5 Replay Data Tables
// ---------------------------------------------------------------------------

export const sm5GameEvent = pgTable(
  "sm5_game_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    time: integer("time").notNull(),
    eventType: text("event_type").notNull(),
    // Null for events with no actor (0100/0101).
    // actorScorecardId (player) and actorGameTargetId (non-player) are mutually exclusive.
    actorScorecardId: uuid("actor_scorecard_id").references(() => sm5Scorecard.id, {
      onDelete: "cascade",
    }),
    actorGameTargetId: uuid("actor_game_target_id").references(() => sm5GameTarget.id, {
      onDelete: "cascade",
    }),
    // target_scorecard_id and target_game_target_id are mutually exclusive
    targetScorecardId: uuid("target_scorecard_id").references(() => sm5Scorecard.id, {
      onDelete: "cascade",
    }),
    targetGameTargetId: uuid("target_game_target_id").references(() => sm5GameTarget.id, {
      onDelete: "cascade",
    }),
    description: text("description").notNull(),
  },
  (t) => [
    index("sm5_game_event_game_id_idx").on(t.gameId),
    index("sm5_game_event_actor_sc_idx").on(t.actorScorecardId),
    // Partial: these columns are mostly null (~72%, ~99.98%, ~97%), and the
    // ON DELETE CASCADE lookups only ever probe for a non-null value.
    index("sm5_game_event_target_sc_idx")
      .on(t.targetScorecardId)
      .where(sql`${t.targetScorecardId} is not null`),
    index("sm5_game_event_actor_gt_idx")
      .on(t.actorGameTargetId)
      .where(sql`${t.actorGameTargetId} is not null`),
    index("sm5_game_event_target_gt_idx")
      .on(t.targetGameTargetId)
      .where(sql`${t.targetGameTargetId} is not null`),
  ],
);

// ---------------------------------------------------------------------------
// Chomper Job Tracking
// ---------------------------------------------------------------------------

export const chomperJob = pgTable(
  "chomper_job",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    s3Key: text("s3_key").notNull(),
    status: text("status").notNull(), // 'processing' | 'completed' | 'failed' | 'rejected' | 'skipped'
    lambdaRequestId: text("lambda_request_id"),
    gameId: uuid("game_id").references(() => game.id, { onDelete: "cascade" }),
    skipReason: text("skip_reason"),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    completedAt: timestamp("completed_at"),
    archived: boolean("archived").notNull().default(false),
  },
  (t) => [
    index("chomper_job_game_id_idx").on(t.gameId),
    index("chomper_job_status_idx").on(t.status),
  ],
);

export const sm5GamePlayerState = pgTable(
  "sm5_game_player_state",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    eventId: uuid("event_id")
      .notNull()
      .references(() => sm5GameEvent.id, { onDelete: "cascade" }),
    scorecardId: uuid("scorecard_id")
      .notNull()
      .references(() => sm5Scorecard.id, { onDelete: "cascade" }),
    time: integer("time").notNull(),
    score: integer("score").notNull(),
    lives: integer("lives").notNull(),
    shots: integer("shots").notNull(),
    missiles: integer("missiles").notNull(),
    sp: integer("sp").notNull(),
    hitPoints: integer("hit_points").notNull(),
    state: integer("state").notNull(),
    isRapidFire: boolean("is_rapid_fire").notNull(),
    isNuking: boolean("is_nuking").notNull(),
    isEliminated: boolean("is_eliminated").notNull().default(false),
    // Live running values for replay scoreboard — Scorecard columns are authoritative
    accuracy: doublePrecision("accuracy").notNull(),
    hitDiff: doublePrecision("hit_diff").notNull(),
  },
  (t) => [
    unique().on(t.eventId, t.scorecardId),
    // Primary read pattern: reconstruct player state at time T
    index("sm5_game_player_state_sc_time_idx").on(t.gameId, t.scorecardId, t.time),
    // Serves the ON DELETE CASCADE from sm5_scorecard; reads all lead with game_id.
    index("sm5_game_player_state_scorecard_id_idx").on(t.scorecardId),
  ],
);

// Step-tracker activity (TDF line type 10), one row per hardware step report.
// Reports arrive roughly every 1.3s while a player is moving and not at all
// while idle, so the timeline has gaps by design. `total` is the running sum
// of `delta` per scorecard, re-accumulated at ingest so it stays continuous
// across mid-game vest restarts. Only files that carry line type 10 have rows.
export const sm5GamePlayerStep = pgTable(
  "sm5_game_player_step",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    scorecardId: uuid("scorecard_id")
      .notNull()
      .references(() => sm5Scorecard.id, { onDelete: "cascade" }),
    time: integer("time").notNull(), // ms since mission start
    delta: smallint("delta").notNull(),
    total: integer("total").notNull(),
  },
  (t) => [index("sm5_game_player_step_sc_time_idx").on(t.gameId, t.scorecardId, t.time)],
);

// Exceptional moments found by the detectors in lib/highlights, rebuilt from the replay rows
// above. Purely derived: see docs/Highlights_Spec.md. No FK to sm5_game_team or sm5_game_event,
// whose uuids do not survive a reingest, which is why comeback stores tdf_team_index.
export const sm5GameHighlight = pgTable(
  "sm5_game_highlight",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    category: text("category").$type<HighlightCategory>().notNull(),
    detectorVersion: integer("detector_version").notNull(),
    time: integer("time").notNull(), // ms since mission start; the moment to seek to
    windowStart: integer("window_start").notNull(),
    windowEnd: integer("window_end").notNull(),
    primaryScorecardId: uuid("primary_scorecard_id").references(() => sm5Scorecard.id, {
      onDelete: "cascade",
    }),
    secondaryScorecardId: uuid("secondary_scorecard_id").references(() => sm5Scorecard.id, {
      onDelete: "cascade",
    }),
    tdfTeamIndex: integer("tdf_team_index"),
    magnitude: doublePrecision("magnitude").notNull(),
    details: jsonb("details").$type<HighlightDetails>().notNull(),
  },
  (t) => [
    index("sm5_game_highlight_game_id_idx").on(t.gameId),
    index("sm5_game_highlight_category_magnitude_idx").on(t.category, t.magnitude),
    // Partial: these exist only to serve the ON DELETE CASCADE from sm5_scorecard.
    index("sm5_game_highlight_primary_sc_idx")
      .on(t.primaryScorecardId)
      .where(sql`${t.primaryScorecardId} is not null`),
    index("sm5_game_highlight_secondary_sc_idx")
      .on(t.secondaryScorecardId)
      .where(sql`${t.secondaryScorecardId} is not null`),
  ],
);

// ---------------------------------------------------------------------------
// Laserball Tables
//
// Laserball is a separate game mode (mission type 28). It reuses the shared
// identity tables (center, player, battlesuit, player_callsign_history) and the
// `game` table (game.type = "lb", game.outcome = "score" | "draw" | "aborted").
// All laserball-specific data lives in the lb_-prefixed tables below.
//
// Stat definitions and computation are a port of the European reference
// implementation (demo_files/laserball-code/process_logs.php). See
// docs/chomper-design.md and docs/Laserball_Scorecard_Table_Spec.md.
// Laserball has no roles/positions, so every stat applies to every player and
// is stored notNull (no null-vs-zero ambiguity).
// ---------------------------------------------------------------------------

export const lbGameTeam = pgTable(
  "lb_game_team",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    tdfTeamIndex: integer("tdf_team_index").notNull(),
    isNeutral: boolean("is_neutral").notNull(),
    name: text("name").notNull(),
    colourEnum: integer("colour_enum").notNull(),
    colourRgb: text("colour_rgb"),
    // Null for the Neutral team — concept does not apply
    score: integer("score"),
    result: teamResultEnum("result"),
  },
  (t) => [unique().on(t.gameId, t.tdfTeamIndex)],
);

export const lbScorecard = pgTable(
  "lb_scorecard",
  {
    id: uuid("id").primaryKey().defaultRandom(),

    // Identity & Context
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    playerId: uuid("player_id").references(() => player.id),
    teamId: uuid("team_id")
      .notNull()
      .references(() => lbGameTeam.id, { onDelete: "cascade" }),
    battlesuitId: uuid("battlesuit_id").references(() => battlesuit.id),
    iplId: text("ipl_id"),
    callsign: text("callsign").notNull(),
    // ms relative to mission start; first-to-last action span (process_logs.php:641)
    timePlayedMs: integer("time_played_ms").notNull(),
    // ms of last-seen action relative to mission start
    endTime: integer("end_time").notNull(),

    // Offensive (process_logs.php:667-668)
    goals: integer("goals").notNull(),
    bigGoals: integer("big_goals").notNull(),
    futileAttacks: integer("futile_attacks").notNull(),
    badAttacksFc: integer("bad_attacks_fc").notNull(),
    futileAttacksGoal: integer("futile_attacks_goal").notNull(),
    assists1: integer("assists1").notNull(),
    assists2: integer("assists2").notNull(),
    clearAssists1: integer("clear_assists1").notNull(),
    clearAssists2: integer("clear_assists2").notNull(),
    passesDone: integer("passes_done").notNull(),
    passesReceived: integer("passes_received").notNull(),
    passOverOpponent: integer("pass_over_opponent").notNull(),
    turnoverPass: integer("turnover_pass").notNull(),

    // Clearing / possession (process_logs.php:669)
    clearsDone: integer("clears_done").notNull(),
    clearsReceived: integer("clears_received").notNull(),
    clutchSaves: integer("clutch_saves").notNull(),
    failedClearsCalc: integer("failed_clears_calc").notNull(),
    failedClearsRaw: integer("failed_clears_raw").notNull(),
    inactiveClearPenalty: integer("inactive_clear_penalty").notNull(),
    noClearGoal: integer("no_clear_goal").notNull(),
    noClearBlocks: integer("no_clear_blocks").notNull(),
    defenseScore: integer("defense_score").notNull(),

    // Defensive / blocking (process_logs.php:670)
    stealsDone: integer("steals_done").notNull(),
    stealsReceived: integer("steals_received").notNull(),
    blocksDone: integer("blocks_done").notNull(),
    blocksReceived: integer("blocks_received").notNull(),
    blocksWithBall: integer("blocks_with_ball").notNull(),
    blocksBeforeGoal: integer("blocks_before_goal").notNull(),
    resetBlocksDone: integer("reset_blocks_done").notNull(),
    resetBlocksReceived: integer("reset_blocks_received").notNull(),
    blockSerieMax: integer("block_serie_max").notNull(),
    bigMid: integer("big_mid").notNull(),
    resetPoint: integer("reset_point").notNull(),

    // Possession / misc (process_logs.php:671)
    possessionTimeMs: integer("possession_time_ms").notNull(),
    misses: integer("misses").notNull(),
    targetResetSelf: integer("target_reset_self").notNull(),
    targetResetPlayer: integer("target_reset_player").notNull(),
    startRoundBall: integer("start_round_ball").notNull(),
    startRoundLoss: integer("start_round_loss").notNull(),
    ballTimeout: integer("ball_timeout").notNull(),

    // State counts (process_logs.php:672)
    state0: integer("state0").notNull(),
    state2: integer("state2").notNull(),
    state3: integer("state3").notNull(),

    // Derived from competition_team_player.is_mercenary when the game's lb_match is assigned
    // to a competition match, exactly as sm5_scorecard.is_mercenary. Admin-owned: a reingest
    // must restore it.
    isMercenary: boolean("is_mercenary").notNull().default(false),
  },
  (t) => [
    index("lb_scorecard_game_id_idx").on(t.gameId),
    index("lb_scorecard_team_id_idx").on(t.teamId),
    index("lb_scorecard_player_id_idx").on(t.playerId),
    index("lb_scorecard_battlesuit_id_idx").on(t.battlesuitId),
    index("lb_scorecard_ipl_id_idx").on(t.iplId),
  ],
);

// ---------------------------------------------------------------------------
// Laserball Match (side-swap first/second half linking)
//
// A Laserball "Match" is two games (halves) played by the same two teams with
// sides swapped between them. The TDF format has zero cross-file linkage —
// team `index` is documented as game-scoped only, and name/colour are
// center-configured display strings, not stable identity — so this link is a
// pure out-of-band admin action performed from an already-ingested game's
// detail page.
//
// In a Laserball competition, a `competition_match` is played as one lb_match:
// `competition_match_id` points at the slot it fills. Side 1 is always the
// slot's team 1 — assigning swaps the halves' sides first if they were linked
// the other way round. The lb_match row itself survives a reingest (only its
// lb_match_game rows are rebuilt), so this link needs no preservation.
// ---------------------------------------------------------------------------

export const lbMatch = pgTable("lb_match", {
  id: uuid("id").primaryKey().defaultRandom(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  // Free-text audit breadcrumb (session.user.email), not a FK.
  linkedBy: text("linked_by"),
  competitionMatchId: uuid("competition_match_id")
    .unique()
    .references(() => competitionMatch.id, { onDelete: "set null" }),
});

export const lbMatchGame = pgTable(
  "lb_match_game",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    matchId: uuid("match_id")
      .notNull()
      .references(() => lbMatch.id, { onDelete: "cascade" }),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    // 1 = first half played, 2 = second (post side-swap) half.
    half: integer("half").notNull(),
    // Which lb_game_team row *in this game* is match "Side 1" / "Side 2".
    // Side identity is match-scoped only — there is no persistent lb team
    // identity table (colour/name are just center display strings). Side 1
    // in half 1 and Side 1 in half 2 are asserted by the admin, at link
    // time, to be "the same real-world team" — they will normally carry a
    // *different* tdfTeamIndex/colourEnum in each half (that's the swap).
    side1GameTeamId: uuid("side1_game_team_id")
      .notNull()
      .references(() => lbGameTeam.id),
    side2GameTeamId: uuid("side2_game_team_id")
      .notNull()
      .references(() => lbGameTeam.id),
  },
  (t) => [
    unique().on(t.matchId, t.half),
    unique().on(t.gameId),
    index("lb_match_game_match_id_idx").on(t.matchId),
  ],
);

export const lbGamePlayerInteraction = pgTable(
  "lb_game_player_interaction",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    scorecardId: uuid("scorecard_id")
      .notNull()
      .references(() => lbScorecard.id, { onDelete: "cascade" }),
    targetScorecardId: uuid("target_scorecard_id").notNull(),
    steals: integer("steals").notNull(),
    blocks: integer("blocks").notNull(),
    passes: integer("passes").notNull(),
  },
  (t) => [
    unique("lb_game_player_interaction_unique").on(t.gameId, t.scorecardId, t.targetScorecardId),
    foreignKey({
      name: "lb_gpi_tgt_scorecard_id_fk",
      columns: [t.targetScorecardId],
      foreignColumns: [lbScorecard.id],
    }).onDelete("cascade"),
    index("lb_gpi_scorecard_id_idx").on(t.scorecardId),
    index("lb_gpi_target_scorecard_id_idx").on(t.targetScorecardId),
  ],
);

// ---------------------------------------------------------------------------
// Laserball Replay Data Tables
// ---------------------------------------------------------------------------

export const lbGameEvent = pgTable(
  "lb_game_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    time: integer("time").notNull(),
    eventType: text("event_type").notNull(),
    // Null for events with no actor/target (e.g. round start/end)
    actorScorecardId: uuid("actor_scorecard_id").references(() => lbScorecard.id, {
      onDelete: "cascade",
    }),
    targetScorecardId: uuid("target_scorecard_id").references(() => lbScorecard.id, {
      onDelete: "cascade",
    }),
    description: text("description").notNull(),
  },
  (t) => [
    index("lb_game_event_game_id_idx").on(t.gameId),
    index("lb_game_event_actor_sc_idx").on(t.actorScorecardId),
    index("lb_game_event_target_sc_idx").on(t.targetScorecardId),
  ],
);

export const lbGamePlayerState = pgTable(
  "lb_game_player_state",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    eventId: uuid("event_id")
      .notNull()
      .references(() => lbGameEvent.id, { onDelete: "cascade" }),
    scorecardId: uuid("scorecard_id")
      .notNull()
      .references(() => lbScorecard.id, { onDelete: "cascade" }),
    time: integer("time").notNull(),
    // Running goals scored by this player up to this event
    score: integer("score").notNull(),
    // Player state: 0 = active, 2 = down/resettable, 3 = down
    state: integer("state").notNull(),
    hasBall: boolean("has_ball").notNull(),
    isActive: boolean("is_active").notNull(),
    // Running stat tallies for replay
    assists: integer("assists").notNull().default(0),
    stealsDone: integer("steals_done").notNull().default(0),
    stealsReceived: integer("steals_received").notNull().default(0),
    blocksDone: integer("blocks_done").notNull().default(0),
    blocksReceived: integer("blocks_received").notNull().default(0),
    clearsDone: integer("clears_done").notNull().default(0),
    clearsReceived: integer("clears_received").notNull().default(0),
    passesDone: integer("passes_done").notNull().default(0),
    passesReceived: integer("passes_received").notNull().default(0),
    possessionTimeMs: integer("possession_time_ms").notNull().default(0),
  },
  (t) => [
    unique().on(t.eventId, t.scorecardId),
    index("lb_game_player_state_sc_time_idx").on(t.gameId, t.scorecardId, t.time),
    index("lb_game_player_state_scorecard_id_idx").on(t.scorecardId),
  ],
);

// ---------------------------------------------------------------------------
// SM5 PDF-era Tables
//
// Legacy games ingested from printed PDF scorecards before TDF files were kept
// (2012–2020). They hold end-of-game state only: no events, so no replay, uptime,
// assists, resets or modern MVP. They reuse `game` (game.type = "sm5_pdf",
// tdf_filename = "") and the identity tables, and keep everything else in the
// sm5_pdf_-prefixed tables below so no `sm5_*` reader can mistake them for TDF
// data. Every side is red or green — the PDFs carried nothing finer.
//
// Players: every scorecard has a player. Legacy players with no IPL id get a
// synthetic `player.ipl_id` of the form `L-<legacy player id>` (see
// lib/synthetic-ipl-id.ts); `legacy_player_map` records the mapping.
//
// Migrated by scripts/migrate-legacy-pdf-games.ts. See
// docs/Legacy_Migration_PDF_Games.md.
// ---------------------------------------------------------------------------

export const sm5PdfGame = pgTable("sm5_pdf_game", {
  gameId: uuid("game_id")
    .primaryKey()
    .references(() => game.id, { onDelete: "cascade" }),
  legacyGameId: integer("legacy_game_id").notNull().unique(),
  pdfId: text("pdf_id"),
  gameName: text("game_name"),
  // Staged for the later competition migration; unused until then.
  legacyEventId: integer("legacy_event_id"),
  legacyMatchId: integer("legacy_match_id"),
  legacyType: text("legacy_type").notNull(),
  leagueRound: smallint("league_round"),
  leagueMatch: smallint("league_match"),
  leagueGame: smallint("league_game"),
  legacyWinner: text("legacy_winner"),
});

export const sm5PdfGameTeam = pgTable(
  "sm5_pdf_game_team",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    side: text("side").$type<"red" | "green">().notNull(),
    name: text("name").notNull(),
    colourEnum: integer("colour_enum").notNull(),
    // Penalty-free, as the scorecards sum to it.
    score: integer("score").notNull(),
    eliminationBonus: integer("elimination_bonus").notNull(),
    // Live sum of non-rescinded player and team penalty score_value.
    penaltyScore: integer("penalty_score").notNull(),
    result: teamResultEnum("result"),
    eliminated: boolean("eliminated").notNull(),
  },
  (t) => [
    unique().on(t.gameId, t.side),
    check("sm5_pdf_game_team_side_check", sql`${t.side} in ('red', 'green')`),
  ],
);

export const sm5PdfScorecard = pgTable(
  "sm5_pdf_scorecard",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => sm5PdfGameTeam.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => player.id),
    legacyScorecardId: integer("legacy_scorecard_id").notNull().unique(),
    callsign: text("callsign").notNull(),
    position: integer("position").notNull(),
    isSub: boolean("is_sub").notNull(),
    // Stamped from competition_team_player when the game is assigned to a match, as on
    // sm5_scorecard.
    isMercenary: boolean("is_mercenary").notNull().default(false),
    // Derived from lives_left = 0; the PDFs record no elimination time.
    eliminated: boolean("eliminated").notNull(),
    // Seconds alive, when the PDF recorded it.
    survived: integer("survived"),

    shotsFired: integer("shots_fired").notNull(),
    shotsHit: integer("shots_hit").notNull(),
    shotsHitOpponent: integer("shots_hit_opponent").notNull(),
    shotsHitTeam: integer("shots_hit_team").notNull(),
    shotsHitOpponent3hit: integer("shots_hit_opponent_3hit").notNull(),
    timesHit: integer("times_hit").notNull(),

    missileHits: integer("missile_hits").notNull(),
    missilesHitOpponent: integer("missiles_hit_opponent").notNull(),
    missilesHitTeam: integer("missiles_hit_team").notNull(),
    timesHitByMissile: integer("times_hit_by_missile").notNull(),

    // Legacy semantics kept under legacy names where modern has no exact twin.
    medicHits: integer("medic_hits").notNull(),
    ownMedicHits: integer("own_medic_hits").notNull(),
    nukesCanceled: integer("nukes_canceled").notNull(),
    teamNukesCanceled: integer("team_nukes_canceled").notNull(),
    resupplies: integer("resupplies").notNull(),
    elimOtherTeam: boolean("elim_other_team").notNull(),
    teamElim: boolean("team_elim").notNull(),

    // Commander only
    nukesActivated: integer("nukes_activated"),
    nukesDetonated: integer("nukes_detonated"),
    nukesHitMedic: integer("nukes_hit_medic"),
    // Scout only
    rapidFire: integer("rapid_fire"),
    // Ammo Carrier only
    ammoBoost: integer("ammo_boost"),
    // Medic only
    lifeBoost: integer("life_boost"),
    // Null for Heavy Weapons only
    spEarned: integer("sp_earned"),
    spSpent: integer("sp_spent"),

    targetsDestroyed: integer("targets_destroyed").notNull(),
    penalties: integer("penalties").notNull(),
    livesLeft: integer("lives_left").notNull(),
    shotsLeft: integer("shots_left").notNull(),

    // Penalty-free, as printed.
    score: integer("score").notNull(),
    maxScore: integer("max_score"),
    rank: integer("rank").notNull(),
    accuracy: doublePrecision("accuracy").notNull(),
    hitDiff: doublePrecision("hit_diff").notNull(),

    // The legacy site's MVP. Never mixed into modern MVP stats.
    legacyMvpPoints: doublePrecision("legacy_mvp_points").notNull(),
    legacyMvpDetails: jsonb("legacy_mvp_details"),
  },
  (t) => [
    index("sm5_pdf_scorecard_game_id_idx").on(t.gameId),
    index("sm5_pdf_scorecard_team_id_idx").on(t.teamId),
    index("sm5_pdf_scorecard_player_id_idx").on(t.playerId),
  ],
);

export const sm5PdfGamePlayerInteraction = pgTable(
  "sm5_pdf_game_player_interaction",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    scorecardId: uuid("scorecard_id").notNull(),
    targetScorecardId: uuid("target_scorecard_id").notNull(),
    shotsHit: integer("shots_hit").notNull(),
    missileHits: integer("missile_hits").notNull(),
  },
  (t) => [
    unique("sm5_pdf_gpi_unique").on(t.gameId, t.scorecardId, t.targetScorecardId),
    // Named explicitly: the generated name exceeds Postgres's 63-character limit.
    foreignKey({
      name: "sm5_pdf_gpi_scorecard_id_fk",
      columns: [t.scorecardId],
      foreignColumns: [sm5PdfScorecard.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "sm5_pdf_gpi_tgt_scorecard_id_fk",
      columns: [t.targetScorecardId],
      foreignColumns: [sm5PdfScorecard.id],
    }).onDelete("cascade"),
    index("sm5_pdf_gpi_scorecard_id_idx").on(t.scorecardId),
    index("sm5_pdf_gpi_target_scorecard_id_idx").on(t.targetScorecardId),
  ],
);

export const sm5PdfGamePenalty = pgTable(
  "sm5_pdf_game_penalty",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    scorecardId: uuid("scorecard_id")
      .notNull()
      .references(() => sm5PdfScorecard.id, { onDelete: "cascade" }),
    scoreValue: integer("score_value").notNull(),
    description: text("description").notNull(),
    type: text("type").notNull().default("Common Foul"),
    mvpValue: doublePrecision("mvp_value").notNull().default(0),
    inGame: boolean("in_game").notNull().default(true),
    rescinded: boolean("rescinded").notNull().default(false),
  },
  (t) => [
    index("sm5_pdf_game_penalty_scorecard_id_idx").on(t.scorecardId),
    index("sm5_pdf_game_penalty_game_id_idx").on(t.gameId),
  ],
);

export const sm5PdfGameTeamPenalty = pgTable(
  "sm5_pdf_game_team_penalty",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    gameTeamId: uuid("game_team_id")
      .notNull()
      .references(() => sm5PdfGameTeam.id, { onDelete: "cascade" }),
    scoreValue: integer("score_value").notNull(),
    description: text("description").notNull(),
    type: text("type").notNull().default("Common Foul"),
    rescinded: boolean("rescinded").notNull().default(false),
  },
  (t) => [
    index("sm5_pdf_game_team_penalty_game_team_id_idx").on(t.gameTeamId),
    index("sm5_pdf_game_team_penalty_game_id_idx").on(t.gameId),
  ],
);

/**
 * Legacy `players.id` → modern `player`. `synthetic` marks the rows created with an
 * `L-…` IPL id because legacy had none — the hook for a later merge into a real player.
 * One legacy id can map to more than one modern player only where a legacy player was
 * split (`legacy_variant` > 0), e.g. two people merged under one legacy id.
 */
export const legacyPlayerMap = pgTable(
  "legacy_player_map",
  {
    legacyPlayerId: integer("legacy_player_id").notNull(),
    legacyVariant: integer("legacy_variant").notNull().default(0),
    playerId: uuid("player_id")
      .notNull()
      .references(() => player.id),
    synthetic: boolean("synthetic").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.legacyPlayerId, t.legacyVariant] }),
    index("legacy_player_map_player_id_idx").on(t.playerId),
  ],
);

// ---------------------------------------------------------------------------
// Auth Tables (NextAuth.js v5 / Auth.js + custom RBAC)
// ---------------------------------------------------------------------------

export const userRoleEnum = pgEnum("user_role", ["admin", "centerAdmin", "uploader", "superAdmin"]);

export const authUser = pgTable("auth_user", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text("name"),
  email: text("email").notNull().unique(),
  emailVerified: timestamp("email_verified", { mode: "date" }),
  image: text("image"),
});

export const authAccount = pgTable(
  "auth_account",
  {
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.providerAccountId] }),
    index("auth_account_user_id_idx").on(t.userId),
  ],
);

export const authSession = pgTable("auth_session", {
  sessionToken: text("session_token").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => authUser.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { mode: "date" }).notNull(),
});

export const authVerificationToken = pgTable(
  "auth_verification_token",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { mode: "date" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

export const userRole = pgTable(
  "user_roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    role: userRoleEnum("role").notNull(),
    centerId: uuid("center_id").references(() => center.id, {
      onDelete: "cascade",
    }),
  },
  (t) => [unique().on(t.userId, t.role, t.centerId)],
);

// ---------------------------------------------------------------------------
// Game Tagging (center-scoped)
// ---------------------------------------------------------------------------

export const gameTag = pgTable(
  "game_tag",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centerId: uuid("center_id")
      .notNull()
      .references(() => center.id),
    name: text("name").notNull(),
    color: text("color"),
    description: text("description"),
    archived: boolean("archived").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [unique().on(t.centerId, t.name)],
);

export const gameTagAssignment = pgTable(
  "game_tag_assignment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => gameTag.id, { onDelete: "cascade" }),
    assignedBy: text("assigned_by"),
    assignedAt: timestamp("assigned_at").notNull().defaultNow(),
  },
  (t) => [unique().on(t.gameId, t.tagId), index("game_tag_assignment_tag_id_idx").on(t.tagId)],
);

// ---------------------------------------------------------------------------
// User Favorites (auth-user scoped, not player-scoped)
// ---------------------------------------------------------------------------

export const userFavoriteGame = pgTable(
  "user_favorite_game",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    note: text("note"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [unique().on(t.userId, t.gameId)],
);

export const userFavoritePlayer = pgTable(
  "user_favorite_player",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => player.id, { onDelete: "cascade" }),
    note: text("note"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [unique().on(t.userId, t.playerId)],
);

// ---------------------------------------------------------------------------
// API Access (service credentials for external tools)
// ---------------------------------------------------------------------------

/**
 * What an API key may do. A key holds a set of these; each route checks for the one it
 * needs, so a video-upload key cannot run analytics queries and a query key cannot post
 * videos. See docs/Query_API_Spec.md.
 */
export const API_KEY_SCOPES = ["video:write", "query:read", "picture:read", "tdf:write"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

// Keys are global, except for `tdf:write`: a key holding it must name `centerId`, and may
// upload only TDFs recorded at that center (and for competitions it hosts).
export const apiKey = pgTable("api_key", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  // SHA-256 hex digest. The plaintext key is shown once at creation and never stored.
  keyHash: text("key_hash").notNull().unique(),
  // First 8 chars of the plaintext, so a key is identifiable in the admin list.
  keyPrefix: text("key_prefix").notNull(),
  createdByUserId: text("created_by_user_id")
    .notNull()
    .references(() => authUser.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  revokedAt: timestamp("revoked_at"),
  lastUsedAt: timestamp("last_used_at"),
  // Existing keys predate scopes and were all video-upload keys, hence the default.
  scopes: text("scopes").array().$type<ApiKeyScope[]>().notNull().default(["video:write"]),
  // Per-key overrides of the query API rate limits; null = the server default.
  rateLimitPerMinute: integer("rate_limit_per_minute"),
  rateLimitPerDay: integer("rate_limit_per_day"),
  // The one center a `tdf:write` key may upload for. Null on keys without that scope.
  centerId: uuid("center_id").references(() => center.id),
});

/**
 * One row per query API request, so a misbehaving client can be identified and its key
 * revoked. Written after the response is computed, never on the request's critical path.
 *
 * A request is made either with an API key (`api_key_id`) or with an OAuth access token
 * on /mcp (`user_id` + `oauth_client_id`).
 */
export const apiRequestLog = pgTable(
  "api_request_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    apiKeyId: uuid("api_key_id").references(() => apiKey.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => authUser.id, { onDelete: "cascade" }),
    oauthClientId: uuid("oauth_client_id").references(() => oauthClient.id, {
      onDelete: "set null",
    }),
    endpoint: text("endpoint").notNull(),
    status: integer("status").notNull(),
    durationMs: integer("duration_ms").notNull(),
    rowCount: integer("row_count"),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("api_request_log_key_created_idx").on(t.apiKeyId, t.createdAt),
    index("api_request_log_user_created_idx").on(t.userId, t.createdAt),
    check(
      "api_request_log_principal_check",
      sql`${t.apiKeyId} IS NOT NULL OR ${t.userId} IS NOT NULL`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// OAuth 2.1 for the MCP server (docs/Query_API_Spec.md "OAuth")
//
// LFstats is its own authorization server: users authenticate with the site's existing
// Google sign-in, and MCP clients get LFstats-issued tokens. Every token, code and client
// secret is stored as a SHA-256 hash only (see queries/oauth.ts).
// ---------------------------------------------------------------------------

/** A client registered through Dynamic Client Registration (RFC 7591). */
export const oauthClient = pgTable("oauth_client", {
  // The client_id handed to the client.
  id: uuid("id").primaryKey().defaultRandom(),
  clientName: text("client_name"),
  clientUri: text("client_uri"),
  // Exact-match list; a redirect_uri not in it is refused without redirecting.
  redirectUris: text("redirect_uris").array().notNull(),
  // "none" (public client, PKCE only), "client_secret_post" or "client_secret_basic".
  tokenEndpointAuthMethod: text("token_endpoint_auth_method").notNull(),
  clientSecretHash: text("client_secret_hash"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** A single-use authorization code. Deleted when redeemed. */
export const oauthAuthorizationCode = pgTable(
  "oauth_authorization_code",
  {
    codeHash: text("code_hash").primaryKey(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => oauthClient.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    // PKCE S256 challenge.
    codeChallenge: text("code_challenge").notNull(),
    scopes: text("scopes").array().$type<ApiKeyScope[]>().notNull(),
    // RFC 8707 resource indicator the resulting token is bound to (the /mcp URL).
    resource: text("resource").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (t) => [index("oauth_authorization_code_expires_idx").on(t.expiresAt)],
);

/**
 * An access token and its refresh token. Refreshing rotates both: the old row is revoked
 * and a new one is issued in the same family. Presenting an already-rotated refresh token
 * means it leaked, so the whole family is revoked.
 */
export const oauthToken = pgTable(
  "oauth_token",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    familyId: uuid("family_id").notNull(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => oauthClient.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    accessTokenHash: text("access_token_hash").notNull().unique(),
    refreshTokenHash: text("refresh_token_hash").notNull().unique(),
    scopes: text("scopes").array().$type<ApiKeyScope[]>().notNull(),
    resource: text("resource").notNull(),
    accessExpiresAt: timestamp("access_expires_at").notNull(),
    refreshExpiresAt: timestamp("refresh_expires_at").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    revokedAt: timestamp("revoked_at"),
    lastUsedAt: timestamp("last_used_at"),
  },
  (t) => [
    index("oauth_token_family_idx").on(t.familyId),
    index("oauth_token_user_idx").on(t.userId),
  ],
);

// ---------------------------------------------------------------------------
// Game Videos (YouTube links, game-level or player POV)
// ---------------------------------------------------------------------------

export const gameVideo = pgTable(
  "game_video",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => game.id, { onDelete: "cascade" }),
    // null = game-level video (scoreboard / arena cam), set = that player's POV
    playerId: uuid("player_id").references(() => player.id, { onDelete: "cascade" }),
    youtubeVideoId: text("youtube_video_id").notNull(),
    youtubeUrl: text("youtube_url").notNull(),
    // Offset into the video where playback begins, parsed from the submitted
    // URL's t/start param. Centers often publish one multi-hour recording
    // covering a whole night, so the offset is what makes the link useful.
    // Deliberately NOT part of the unique constraint below: a corrected offset
    // for an already-linked video must update that row, not add a second one.
    startSeconds: integer("start_seconds"),
    // Offset into the video where the game clock actually hits 0:00. Measured
    // from the video's start, exactly like startSeconds — not relative to it —
    // so adjusting how much pre-game footage a link opens on never invalidates
    // this value. It is >= startSeconds whenever both are set, the gap being
    // deliberate preroll (team huddle, intro, countdown). This is the anchor a
    // replay engine syncs against: videoPosition = gameStartOffset + gameClock.
    gameStartOffset: integer("game_start_offset"),
    label: text("label"),
    source: videoSourceEnum("source").notNull(),
    createdByUserId: text("created_by_user_id").references(() => authUser.id),
    createdByApiKeyId: uuid("created_by_api_key_id").references(() => apiKey.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    // nullsNotDistinct is required: Postgres treats NULLs as distinct in unique
    // indexes by default, so game-level videos (player_id IS NULL) would not
    // dedupe and the API's idempotent re-POST would insert duplicates.
    unique().on(t.gameId, t.playerId, t.youtubeVideoId).nullsNotDistinct(),
    index("game_video_game_id_idx").on(t.gameId),
    index("game_video_player_id_idx").on(t.playerId),
  ],
);

// ---------------------------------------------------------------------------
// Push Notifications (docs/Notifications_Spec.md)
// ---------------------------------------------------------------------------

export const notificationKindEnum = pgEnum("notification_kind", [
  "unassigned_game",
  "test",
  "match_game",
  "auto_assign_review",
  "bracket_matchup",
  "discord_game",
  "discord_night",
]);

/** One browser on one device. The endpoint is a bearer secret: never log it. */
export const pushSubscription = pgTable("push_subscription", {
  id: uuid("id").primaryKey().defaultRandom(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userId: text("user_id").references(() => authUser.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  lastSuccessAt: timestamp("last_success_at"),
});

export const notificationPreference = pgTable(
  "notification_preference",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => pushSubscription.id, { onDelete: "cascade" }),
    kind: notificationKindEnum("kind").notNull(),
    // Required for match_game. Null for unassigned_game, whose scope comes from the user's roles.
    competitionId: uuid("competition_id").references(() => competition.id, { onDelete: "cascade" }),
  },
  (t) => [unique().on(t.subscriptionId, t.kind, t.competitionId).nullsNotDistinct()],
);

/**
 * One row per event, not per recipient. The chomper worker drains it. Compare send_after and
 * sent_at in SQL against now(), so the JavaScript clock never meets these local timestamps.
 */
export const notificationOutbox = pgTable(
  "notification_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: notificationKindEnum("kind").notNull(),
    // Null for a test send, a discord_night, and a discord_game outside any competition.
    competitionId: uuid("competition_id").references(() => competition.id, { onDelete: "cascade" }),
    dedupeKey: text("dedupe_key").notNull().unique(),
    // Ids only: the message text is built at send time.
    payload: jsonb("payload")
      .$type<{
        gameId?: string;
        subscriptionId?: string;
        matchId?: string;
        lbMatchId?: string;
        forfeit?: boolean;
        centerId?: string;
        date?: string;
      }>()
      .notNull(),
    sendAfter: timestamp("send_after").notNull().defaultNow(),
    sentAt: timestamp("sent_at"),
    skipReason: text("skip_reason"),
    recipientCount: integer("recipient_count"),
    failureCount: integer("failure_count"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("notification_outbox_due_idx")
      .on(t.sendAfter)
      .where(sql`${t.sentAt} is null`),
  ],
);

/**
 * A Discord webhook owned by one center or one competition. The URL is a bearer secret (anyone
 * holding it can post to the channel): never log it or send it to a browser. It has its own table
 * so that no query on center or competition can return it by accident.
 */
export const discordWebhook = pgTable(
  "discord_webhook",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centerId: uuid("center_id")
      .unique()
      .references(() => center.id, { onDelete: "cascade" }),
    competitionId: uuid("competition_id")
      .unique()
      .references(() => competition.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    // Why the latest post failed, for the admin page. Null once a post succeeds.
    lastError: text("last_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("discord_webhook_owner_check", sql`num_nonnulls(${t.centerId}, ${t.competitionId}) = 1`),
  ],
);
