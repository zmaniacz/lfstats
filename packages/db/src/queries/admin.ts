// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { db } from "../client";
import {
  center,
  competition,
  competitionBracket,
  competitionBracketSeed,
  game,
  gameTag,
  gameTagAssignment,
} from "../schema";
import { eq, and, ne, gte, lte, desc, asc, sql, inArray } from "drizzle-orm";
import { slugify, resolveUniqueSlug } from "../lib/slug";
import { syncBracketsForGame } from "./competition-bracket";

// ---------------------------------------------------------------------------
// Competition types
// ---------------------------------------------------------------------------

export type CompetitionState = "preshow" | "upcoming" | "active" | "completed";

/** Which game a competition is for — see schema.ts `competitionGameTypeEnum`. Fixed at creation. */
export type CompetitionGameType = "sm5" | "lb";

/** How a competition is scored. Orthogonal to `type` — see schema.ts `competitionFormatEnum`. */
export type CompetitionFormat = "team" | "solo" | "none" | "trios" | "duos";

/**
 * Whether a competition is built out of rounds and matches. `team`, `trios` and `duos` are — `solo`
 * ranks individual scorecards and `none` is an unscored collection of games — so anything that
 * reads `competition_round` / `competition_match` / `competition_team`, or offers the
 * pool/finals/mercenary toggles, must gate on this rather than comparing against a single
 * format value.
 */
export function hasMatchStructure(format: CompetitionFormat): boolean {
  return format === "team" || format === "trios" || format === "duos";
}

/**
 * How many competition teams share each side of a match: two trios in `trios`, three duos in
 * `duos`, one team otherwise. A side is always one sm5_game_team; the extra teams sit in the
 * match's partner slots (`team1_partner_id`, then `team1_partner2_id`).
 */
export function teamsPerSide(format: CompetitionFormat): 1 | 2 | 3 {
  return format === "duos" ? 3 : format === "trios" ? 2 : 1;
}

/** Whether a side is several smaller teams (trios, duos) rather than one team. */
export function isPartnerFormat(format: CompetitionFormat): boolean {
  return teamsPerSide(format) > 1;
}

/**
 * What kind of event a competition is, for browsing. Orthogonal to both `type` and
 * `format` — see schema.ts `competitionCategoryEnum`.
 */
export type CompetitionCategory = "internationals" | "tournament" | "league";

export type CompetitionListItem = {
  id: string;
  name: string;
  slug: string;
  type: "competitive" | "social";
  gameType: CompetitionGameType;
  format: CompetitionFormat;
  category: CompetitionCategory;
  state: CompetitionState;
  startDate: string;
  endDate: string | null;
  hostCenterId: string | null;
  hostCenterName: string | null;
  gameCount: number;
};

export type CompetitionDetail = {
  id: string;
  name: string;
  slug: string;
  type: "competitive" | "social";
  gameType: CompetitionGameType;
  format: CompetitionFormat;
  category: CompetitionCategory;
  state: CompetitionState;
  startDate: string;
  endDate: string | null;
  description: string | null;
  challongeLink: string | null;
  challongeBracketHeight: number | null;
  hostCenterId: string | null;
  createdAt: Date;
};

// ---------------------------------------------------------------------------
// Competition CRUD
// ---------------------------------------------------------------------------

export type UploadCompetitionOption = {
  id: string;
  name: string;
  slug: string;
  hostCenterId: string | null;
};

export async function getActiveCompetitionsForUpload(
  hostCenterIds?: string[],
): Promise<UploadCompetitionOption[]> {
  const conditions = [eq(competition.state, "active")];
  if (hostCenterIds) conditions.push(inArray(competition.hostCenterId, hostCenterIds));

  return db
    .select({
      id: competition.id,
      name: competition.name,
      slug: competition.slug,
      hostCenterId: competition.hostCenterId,
    })
    .from(competition)
    .where(and(...conditions))
    .orderBy(asc(competition.name));
}

export async function getCompetitions(): Promise<CompetitionListItem[]> {
  const rows = await db
    .select({
      id: competition.id,
      name: competition.name,
      slug: competition.slug,
      type: competition.type,
      gameType: competition.gameType,
      format: competition.format,
      category: competition.category,
      state: competition.state,
      startDate: competition.startDate,
      endDate: competition.endDate,
      hostCenterId: competition.hostCenterId,
      hostCenterName: center.name,
      gameCount: sql<number>`count(${game.id})::int`,
    })
    .from(competition)
    .leftJoin(center, eq(competition.hostCenterId, center.id))
    .leftJoin(game, eq(game.competitionId, competition.id))
    .groupBy(competition.id, center.name)
    .orderBy(desc(competition.startDate));

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    slug: r.slug,
    type: r.type,
    gameType: r.gameType,
    format: r.format,
    category: r.category,
    state: r.state,
    startDate: r.startDate,
    endDate: r.endDate,
    hostCenterId: r.hostCenterId,
    hostCenterName: r.hostCenterName,
    gameCount: r.gameCount,
  }));
}

export async function getCompetitionsByState(
  states: CompetitionState[],
  options?: { limit?: number; order?: "asc" | "desc"; gameType?: CompetitionGameType },
): Promise<CompetitionListItem[]> {
  const order = options?.order ?? "asc";

  const query = db
    .select({
      id: competition.id,
      name: competition.name,
      slug: competition.slug,
      type: competition.type,
      gameType: competition.gameType,
      format: competition.format,
      category: competition.category,
      state: competition.state,
      startDate: competition.startDate,
      endDate: competition.endDate,
      hostCenterId: competition.hostCenterId,
      hostCenterName: center.name,
      gameCount: sql<number>`count(${game.id})::int`,
    })
    .from(competition)
    .leftJoin(center, eq(competition.hostCenterId, center.id))
    .leftJoin(game, eq(game.competitionId, competition.id))
    .where(
      and(
        inArray(competition.state, states),
        options?.gameType ? eq(competition.gameType, options.gameType) : undefined,
      ),
    )
    .groupBy(competition.id, center.name)
    .orderBy(order === "asc" ? asc(competition.startDate) : desc(competition.startDate))
    .$dynamic();

  const rows = options?.limit ? await query.limit(options.limit) : await query;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    slug: r.slug,
    type: r.type,
    gameType: r.gameType,
    format: r.format,
    category: r.category,
    state: r.state,
    startDate: r.startDate,
    endDate: r.endDate,
    hostCenterId: r.hostCenterId,
    hostCenterName: r.hostCenterName,
    gameCount: r.gameCount,
  }));
}

export async function getCompetitionById(id: string): Promise<CompetitionDetail | null> {
  const [row] = await db
    .select({
      id: competition.id,
      name: competition.name,
      slug: competition.slug,
      type: competition.type,
      gameType: competition.gameType,
      format: competition.format,
      category: competition.category,
      state: competition.state,
      startDate: competition.startDate,
      endDate: competition.endDate,
      description: competition.description,
      challongeLink: competition.challongeLink,
      challongeBracketHeight: competition.challongeBracketHeight,
      hostCenterId: competition.hostCenterId,
      createdAt: competition.createdAt,
    })
    .from(competition)
    .where(eq(competition.id, id));

  return row ?? null;
}

export async function getCompetitionBySlug(slug: string): Promise<CompetitionDetail | null> {
  const [row] = await db
    .select({
      id: competition.id,
      name: competition.name,
      slug: competition.slug,
      type: competition.type,
      gameType: competition.gameType,
      format: competition.format,
      category: competition.category,
      state: competition.state,
      startDate: competition.startDate,
      endDate: competition.endDate,
      description: competition.description,
      challongeLink: competition.challongeLink,
      challongeBracketHeight: competition.challongeBracketHeight,
      hostCenterId: competition.hostCenterId,
      createdAt: competition.createdAt,
    })
    .from(competition)
    .where(eq(competition.slug, slug));

  return row ?? null;
}

async function resolveCompetitionSlug(name: string, excludeId?: string): Promise<string> {
  const base = slugify(name, "competition");
  return resolveUniqueSlug(base, async (candidate) => {
    const conditions = excludeId
      ? and(eq(competition.slug, candidate), ne(competition.id, excludeId))
      : eq(competition.slug, candidate);
    const [existing] = await db.select({ id: competition.id }).from(competition).where(conditions);
    return !!existing;
  });
}

export async function createCompetition(
  data: Omit<typeof competition.$inferInsert, "slug">,
): Promise<{ id: string; slug: string }> {
  const slug = await resolveCompetitionSlug(data.name);
  const [row] = await db
    .insert(competition)
    .values({ ...data, slug })
    .returning({ id: competition.id, slug: competition.slug });
  return row;
}

export async function updateCompetition(
  id: string,
  data: Partial<Omit<typeof competition.$inferInsert, "slug">>,
): Promise<void> {
  const slug = data.name !== undefined ? await resolveCompetitionSlug(data.name, id) : undefined;
  await db
    .update(competition)
    .set({ ...data, ...(slug !== undefined ? { slug } : {}) })
    .where(eq(competition.id, id));
}

export async function deleteCompetition(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    // Brackets first, seeds before positions: a bracket seeded from another bracket's position
    // would otherwise block the cascade, depending on the order Postgres runs it in.
    const brackets = tx
      .select({ id: competitionBracket.id })
      .from(competitionBracket)
      .where(eq(competitionBracket.competitionId, id));
    await tx
      .delete(competitionBracketSeed)
      .where(inArray(competitionBracketSeed.bracketId, brackets));
    await tx.delete(competitionBracket).where(eq(competitionBracket.competitionId, id));
    await tx.delete(competition).where(eq(competition.id, id));
  });
}

export async function bulkAssignGamesToCompetition(
  competitionId: string,
  centerId: string,
  dateFrom: string,
  dateTo: string,
): Promise<number> {
  const result = await db
    .update(game)
    .set({ competitionId })
    .where(
      and(
        // Only games of the competition's own type: a Laserball night in the same date range
        // must not land in an SM5 event, or vice versa.
        sameGameTypeAsCompetition(competitionId),
        eq(game.centerId, centerId),
        gte(game.startTime, new Date(dateFrom)),
        lte(game.startTime, new Date(`${dateTo}T23:59:59`)),
      ),
    )
    .returning({ id: game.id });

  return result.length;
}

// ---------------------------------------------------------------------------
// GameTag types
// ---------------------------------------------------------------------------

export type GameTagListItem = {
  id: string;
  centerId: string;
  name: string;
  color: string | null;
  description: string | null;
  archived: boolean;
  createdAt: Date;
};

// ---------------------------------------------------------------------------
// GameTag CRUD
// ---------------------------------------------------------------------------

export async function getTagsByCenter(
  centerId: string,
  includeArchived = false,
): Promise<GameTagListItem[]> {
  const conditions = [eq(gameTag.centerId, centerId)];
  if (!includeArchived) conditions.push(eq(gameTag.archived, false));

  const rows = await db
    .select()
    .from(gameTag)
    .where(and(...conditions))
    .orderBy(asc(gameTag.name));

  return rows;
}

export async function createTag(data: typeof gameTag.$inferInsert): Promise<string> {
  const [row] = await db.insert(gameTag).values(data).returning({ id: gameTag.id });
  return row.id;
}

export async function updateTag(
  id: string,
  data: Partial<typeof gameTag.$inferInsert>,
): Promise<void> {
  await db.update(gameTag).set(data).where(eq(gameTag.id, id));
}

export async function archiveTag(id: string): Promise<void> {
  await db.update(gameTag).set({ archived: true }).where(eq(gameTag.id, id));
}

export async function unarchiveTag(id: string): Promise<void> {
  await db.update(gameTag).set({ archived: false }).where(eq(gameTag.id, id));
}

export async function deleteTag(id: string): Promise<void> {
  await db.delete(gameTag).where(eq(gameTag.id, id));
}

export async function mergeTag(sourceId: string, targetId: string): Promise<void> {
  await db.transaction(async (tx) => {
    // Get all game IDs assigned to source tag
    const sourceAssignments = await tx
      .select({ gameId: gameTagAssignment.gameId })
      .from(gameTagAssignment)
      .where(eq(gameTagAssignment.tagId, sourceId));

    if (sourceAssignments.length > 0) {
      const gameIds = sourceAssignments.map((a) => a.gameId);

      // Find which game IDs already have the target tag (to skip conflicts)
      const existingTargetAssignments = await tx
        .select({ gameId: gameTagAssignment.gameId })
        .from(gameTagAssignment)
        .where(
          and(eq(gameTagAssignment.tagId, targetId), inArray(gameTagAssignment.gameId, gameIds)),
        );

      const alreadyAssigned = new Set(existingTargetAssignments.map((a) => a.gameId));
      const gameIdsToMove = gameIds.filter((id) => !alreadyAssigned.has(id));

      if (gameIdsToMove.length > 0) {
        await tx
          .update(gameTagAssignment)
          .set({ tagId: targetId })
          .where(
            and(
              eq(gameTagAssignment.tagId, sourceId),
              inArray(gameTagAssignment.gameId, gameIdsToMove),
            ),
          );
      }
    }

    // Delete the source tag (cascade deletes any remaining assignments)
    await tx.delete(gameTag).where(eq(gameTag.id, sourceId));
  });
}

// ---------------------------------------------------------------------------
// GameTagAssignment
// ---------------------------------------------------------------------------

export async function assignTagToGame(
  gameId: string,
  tagId: string,
  assignedBy?: string,
): Promise<void> {
  await db.insert(gameTagAssignment).values({ gameId, tagId, assignedBy }).onConflictDoNothing();
}

export async function removeTagFromGame(gameId: string, tagId: string): Promise<void> {
  await db
    .delete(gameTagAssignment)
    .where(and(eq(gameTagAssignment.gameId, gameId), eq(gameTagAssignment.tagId, tagId)));
}

export async function getTagsForGame(gameId: string): Promise<GameTagListItem[]> {
  const rows = await db
    .select({
      id: gameTag.id,
      centerId: gameTag.centerId,
      name: gameTag.name,
      color: gameTag.color,
      description: gameTag.description,
      archived: gameTag.archived,
      createdAt: gameTag.createdAt,
    })
    .from(gameTag)
    .innerJoin(gameTagAssignment, eq(gameTagAssignment.tagId, gameTag.id))
    .where(eq(gameTagAssignment.gameId, gameId))
    .orderBy(asc(gameTag.name));

  return rows;
}

// ---------------------------------------------------------------------------
// Game exclude toggle
// ---------------------------------------------------------------------------

// An excluded game stops counting towards its match, so each of these re-syncs its bracket.

export async function setGameExcluded(id: string, exclude: boolean): Promise<void> {
  await db.update(game).set({ exclude }).where(eq(game.id, id));
  await syncBracketsForGame(id);
}

export async function markGameAsReplay(id: string): Promise<void> {
  await db.update(game).set({ outcome: "replay", exclude: true }).where(eq(game.id, id));
  await syncBracketsForGame(id);
}

export async function markGameAsAborted(id: string): Promise<void> {
  await db.update(game).set({ outcome: "aborted", exclude: true }).where(eq(game.id, id));
  await syncBracketsForGame(id);
}

export async function removeGameFromCompetition(gameId: string): Promise<void> {
  await db.update(game).set({ competitionId: null }).where(eq(game.id, gameId));
}

/**
 * Files a game into a competition. Does nothing when the game's type (`sm5` / `lb`) differs from
 * the competition's — callers only ever offer matching competitions, so a mismatch is a stale
 * form, not something to report.
 */
export async function setGameCompetition(gameId: string, competitionId: string): Promise<void> {
  await db
    .update(game)
    .set({ competitionId })
    .where(and(eq(game.id, gameId), sameGameTypeAsCompetition(competitionId)));
}

/** `game.type` (text: `sm5` / `lb`) matches the given competition's `game_type`. */
function sameGameTypeAsCompetition(competitionId: string) {
  return sql`${game.type} = (select ${competition.gameType}::text from ${competition} where ${competition.id} = ${competitionId})`;
}
