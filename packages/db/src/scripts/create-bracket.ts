// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

/**
 * Creates a native bracket from a template, until the admin wizard exists
 * (docs/Brackets_Spec.md, build step 4). Teams are given in seed order, by slug.
 *
 *   pnpm --filter @lfstats/db create-bracket --competition <slug> --round "Finals" \
 *     --format double_elim --teams ice,fire,storm,stone,wind [--grand-final reset|single] \
 *     [--third-place] [--name Championship] [--games-per-match 2] [--publish] [--dry-run]
 *
 * The round must already exist. Matches are added after the round's existing ones.
 */

import { parseArgs } from "node:util";
import { and, eq } from "drizzle-orm";
import { initDb } from "../client";
import { competition, competitionBracket, competitionRound, competitionTeam } from "../schema";
import { validateBracket } from "../lib/bracket";
import { doubleElimination, singleElimination } from "../lib/bracket-templates";
import { createBracket } from "../queries/competition-bracket";

const { values } = parseArgs({
  options: {
    competition: { type: "string" },
    round: { type: "string" },
    format: { type: "string" },
    teams: { type: "string" },
    "grand-final": { type: "string", default: "reset" },
    "third-place": { type: "boolean", default: false },
    name: { type: "string", default: "Championship" },
    "games-per-match": { type: "string", default: "2" },
    publish: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main() {
  const { competition: slug, round: roundName, format, teams } = values;
  if (!slug || !roundName || !format || !teams) {
    fail("Required: --competition, --round, --format (single_elim|double_elim), --teams");
  }
  if (format !== "single_elim" && format !== "double_elim") {
    fail(`--format must be single_elim or double_elim, not ${format}`);
  }
  const grandFinal = values["grand-final"];
  if (grandFinal !== "reset" && grandFinal !== "single") {
    fail(`--grand-final must be reset or single, not ${grandFinal}`);
  }
  const gamesPerMatch = Number(values["games-per-match"]);
  if (gamesPerMatch !== 1 && gamesPerMatch !== 2) fail("--games-per-match must be 1 or 2");

  const db = await initDb();
  const [comp] = await db
    .select({ id: competition.id, name: competition.name })
    .from(competition)
    .where(eq(competition.slug, slug));
  if (!comp) fail(`No competition ${slug}`);
  const [round] = await db
    .select({ id: competitionRound.id })
    .from(competitionRound)
    .where(and(eq(competitionRound.competitionId, comp.id), eq(competitionRound.name, roundName)));
  if (!round) fail(`${comp.name} has no round named "${roundName}"`);

  const teamRows = await db
    .select({ id: competitionTeam.id, slug: competitionTeam.slug })
    .from(competitionTeam)
    .where(eq(competitionTeam.competitionId, comp.id));
  const idOf = new Map(teamRows.map((t) => [t.slug, t.id]));
  const slugs = teams.split(",").map((s) => s.trim());
  const missing = slugs.filter((s) => !idOf.has(s));
  if (missing.length > 0) fail(`Unknown team slugs: ${missing.join(", ")}`);

  const positions =
    format === "double_elim"
      ? doubleElimination(slugs.length, { grandFinal })
      : singleElimination(slugs.length, { thirdPlace: values["third-place"] });
  const errors = validateBracket(positions, slugs.length);
  if (errors.length > 0) fail(errors.join("\n"));

  console.log(
    `${comp.name}: ${values.name}, ${format} for ${slugs.length} teams, ${positions.length} positions`,
  );
  slugs.forEach((s, i) => console.log(`  seed ${i + 1}: ${s}`));
  if (values["dry-run"]) {
    console.log("Dry run: nothing written.");
    process.exit(0);
  }

  const result = await createBracket({
    competitionId: comp.id,
    roundId: round.id,
    name: values.name,
    format,
    grandFinal: format === "double_elim" ? grandFinal : "none",
    thirdPlace: format === "single_elim" && values["third-place"],
    gamesPerMatch,
    seedingRule: "manual",
    positions,
    seedTeamIds: slugs.map((s) => idOf.get(s)!),
  });
  if (!result.ok) fail(result.error);
  if (values.publish) {
    await db
      .update(competitionBracket)
      .set({ published: true })
      .where(eq(competitionBracket.id, result.bracketId));
  }
  console.log(`Created bracket ${result.bracketId}${values.publish ? " (published)" : ""}.`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
