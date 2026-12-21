// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use server";

import { refresh, revalidatePath } from "next/cache";
import {
  addBracketTiebreakLeg,
  createBracket,
  createCompetitionRound,
  decideBracketPosition,
  deleteBracket,
  doubleElimination,
  pagePlayoff,
  playIn,
  stepladder,
  getCompetitionById,
  getCompetitionRounds,
  lockBracketSeeds,
  previewBracketView,
  setBracketPublished,
  replaceBracketPositions,
  setBracketSeeds,
  singleElimination,
  suggestBracketSeeds,
  unlockBracketSeeds,
  validateBracket,
  type BracketAdminResult,
  type BracketPosition,
  type BracketView,
  type SeedSuggestionResult,
} from "@lfstats/db";
import { auth } from "@/auth";

// Who may manage brackets: the same as the rounds pages (Brackets_Spec.md, "Admin UI").
async function requireAdmin() {
  const session = await auth();
  const roles = session?.user?.roles ?? [];
  if (!roles.some((r) => r.role === "superAdmin" || r.role === "admin"))
    throw new Error("Forbidden");
}

async function revalidateBrackets(competitionId: string, bracketId?: string): Promise<void> {
  const comp = await getCompetitionById(competitionId);
  if (!comp) return;
  revalidatePath(`/admin/competitions/${comp.slug}/brackets`);
  if (bracketId) revalidatePath(`/admin/competitions/${comp.slug}/brackets/${bracketId}`);
  revalidatePath("/standings");
}

// ---------------------------------------------------------------------------
// New bracket wizard
// ---------------------------------------------------------------------------

export type BracketTemplateFormat =
  "single_elim" | "double_elim" | "page" | "stepladder" | "play_in";

export interface BracketTemplateInput {
  format: BracketTemplateFormat;
  size: number;
  grandFinal: "reset" | "single";
  thirdPlace: boolean;
  /** Play-in: how many winners it sends on. */
  slotsOut: number;
}

function buildTemplate(t: BracketTemplateInput): BracketPosition[] | string {
  if (!Number.isInteger(t.size) || t.size < 2 || t.size > 64) {
    return "A bracket needs between 2 and 64 teams.";
  }
  switch (t.format) {
    case "double_elim":
      if (t.size < 3) return "Double elimination needs at least 3 teams.";
      return doubleElimination(t.size, { grandFinal: t.grandFinal });
    case "single_elim":
      return singleElimination(t.size, { thirdPlace: t.thirdPlace && t.size >= 4 });
    case "page":
      if (t.size !== 4) return "A Page playoff is for 4 teams.";
      return pagePlayoff();
    case "stepladder":
      if (t.size < 3) return "A stepladder needs at least 3 teams.";
      return stepladder(t.size);
    case "play_in":
      if (![1, 2, 4, 8, 16].includes(t.slotsOut)) return "Slots out must be 1, 2, 4, 8 or 16.";
      if (t.size < 2 * t.slotsOut) {
        return `A play-in sending on ${t.slotsOut} needs at least ${2 * t.slotsOut} teams.`;
      }
      return playIn(t.size, t.slotsOut);
  }
}

/** The stored format: a play-in is the first rounds of a single-elimination bracket. */
function storedFormat(
  f: BracketTemplateFormat,
): "single_elim" | "double_elim" | "page" | "stepladder" {
  return f === "play_in" ? "single_elim" : f;
}

export async function suggestSeedsAction(
  competitionId: string,
  rule: "standings" | "pool_winners_first" | "manual",
  roundId: string | null,
): Promise<SeedSuggestionResult> {
  await requireAdmin();
  return suggestBracketSeeds({ competitionId, rule, roundId });
}

export async function previewBracketAction(
  competitionId: string,
  name: string,
  template: BracketTemplateInput,
  seedTeamIds: (string | null)[],
): Promise<{ ok: true; view: BracketView } | { ok: false; error: string }> {
  await requireAdmin();
  const positions = buildTemplate(template);
  if (typeof positions === "string") return { ok: false, error: positions };
  return {
    ok: true,
    view: await previewBracketView({ competitionId, name, positions, seedTeamIds }),
  };
}

export async function createBracketAction(
  competitionId: string,
  input: {
    name: string;
    /** "new" creates a Finals round after the competition's last round. */
    roundId: string;
    template: BracketTemplateInput;
    gamesPerMatch: number;
    seedingRule: "standings" | "pool_winners_first" | "manual";
    seedingRoundId: string | null;
    seedTeamIds: (string | null)[];
    /** A play-in: the bracket and seeds its winners fill. */
    feeds?: { bracketId: string; seeds: number[] } | null;
  },
): Promise<{ ok: true; bracketId: string } | { ok: false; error: string }> {
  await requireAdmin();
  const name = input.name.trim();
  if (!name) return { ok: false, error: "The bracket needs a name." };
  const positions = buildTemplate(input.template);
  if (typeof positions === "string") return { ok: false, error: positions };
  if (input.seedTeamIds.length !== input.template.size) {
    return { ok: false, error: "Every seed needs a row." };
  }
  const errors = validateBracket(positions, input.template.size);
  if (errors.length > 0) return { ok: false, error: errors.join("; ") };

  let roundId = input.roundId;
  if (roundId === "new") {
    const rounds = await getCompetitionRounds(competitionId);
    roundId = await createCompetitionRound({
      competitionId,
      name: "Finals",
      roundNumber: Math.max(0, ...rounds.map((r) => r.roundNumber)) + 1,
      type: "finals",
    });
  }

  const doubleElim = input.template.format === "double_elim";
  let result;
  try {
    result = await createBracket({
      competitionId,
      roundId,
      name,
      format: storedFormat(input.template.format),
      grandFinal: doubleElim ? input.template.grandFinal : "none",
      thirdPlace: !doubleElim && input.template.thirdPlace,
      gamesPerMatch: input.gamesPerMatch === 1 ? 1 : 2,
      seedingRule: input.seedingRule,
      seedingRoundId: input.seedingRoundId,
      positions,
      seedTeamIds: input.seedTeamIds,
      feeds: input.template.format === "play_in" ? (input.feeds ?? undefined) : undefined,
    });
  } catch (e) {
    // The bracket name is unique per competition.
    if (String((e as { cause?: unknown }).cause ?? e).includes("unique")) {
      return { ok: false, error: `This competition already has a bracket named ${name}.` };
    }
    throw e;
  }
  if (!result.ok) return result;
  await revalidateBrackets(competitionId, result.bracketId);
  return result;
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

async function done(
  competitionId: string,
  bracketId: string,
  result: BracketAdminResult,
): Promise<BracketAdminResult> {
  if (result.ok) {
    await revalidateBrackets(competitionId, bracketId);
    refresh();
  }
  return result;
}

export async function setSeedsAction(
  competitionId: string,
  bracketId: string,
  teamIds: (string | null)[],
): Promise<BracketAdminResult> {
  await requireAdmin();
  return done(competitionId, bracketId, await setBracketSeeds(bracketId, teamIds));
}

/** Custom editing: saves the whole layout. Only while no match has a game. */
export async function replacePositionsAction(
  competitionId: string,
  bracketId: string,
  positions: BracketPosition[],
): Promise<BracketAdminResult> {
  await requireAdmin();
  return done(competitionId, bracketId, await replaceBracketPositions(bracketId, positions));
}

export async function lockSeedsAction(
  competitionId: string,
  bracketId: string,
): Promise<BracketAdminResult> {
  await requireAdmin();
  return done(competitionId, bracketId, await lockBracketSeeds(bracketId));
}

export async function unlockSeedsAction(
  competitionId: string,
  bracketId: string,
): Promise<BracketAdminResult> {
  await requireAdmin();
  return done(competitionId, bracketId, await unlockBracketSeeds(bracketId));
}

export async function setPublishedAction(
  competitionId: string,
  bracketId: string,
  published: boolean,
): Promise<BracketAdminResult> {
  await requireAdmin();
  return done(competitionId, bracketId, await setBracketPublished(bracketId, published));
}

export async function decidePositionAction(
  competitionId: string,
  bracketId: string,
  positionId: string,
  teamId: string | null,
  reason: string | null,
): Promise<BracketAdminResult> {
  await requireAdmin();
  return done(competitionId, bracketId, await decideBracketPosition(positionId, teamId, reason));
}

export async function addTiebreakAction(
  competitionId: string,
  bracketId: string,
  positionId: string,
): Promise<BracketAdminResult> {
  await requireAdmin();
  return done(competitionId, bracketId, await addBracketTiebreakLeg(positionId));
}

/** For DeleteEntityButton, which passes the bracket id. */
export async function deleteBracketAction(
  competitionId: string,
  bracketId: string,
): Promise<BracketAdminResult> {
  await requireAdmin();
  const result = await deleteBracket(bracketId);
  if (result.ok) {
    await revalidateBrackets(competitionId);
    refresh();
  }
  return result;
}
