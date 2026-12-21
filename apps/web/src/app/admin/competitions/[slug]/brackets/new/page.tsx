// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import {
  getBracketRounds,
  getCompetitionBySlug,
  getCompetitionTeams,
  getSeedingRounds,
  listCompetitionBrackets,
} from "@lfstats/db";
import { NewBracketWizard } from "@/components/admin/brackets/NewBracketWizard";
import { createBracketAction, previewBracketAction, suggestSeedsAction } from "../actions";

export const metadata: Metadata = { title: "Admin: New Bracket" };

export default async function NewBracketPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const comp = await getCompetitionBySlug(slug);
  if (!comp) notFound();
  const [teams, bracketRounds, seedingRounds, brackets] = await Promise.all([
    getCompetitionTeams(comp.id),
    getBracketRounds(comp.id),
    getSeedingRounds(comp.id),
    listCompetitionBrackets(comp.id),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href={`/admin/competitions/${comp.slug}/brackets`}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← {comp.name} brackets
        </Link>
        <h2 className="mt-1 text-xl font-semibold">New bracket</h2>
      </div>
      {comp.format !== "team" ? (
        <p className="text-sm text-muted-foreground">Brackets are for team competitions only.</p>
      ) : teams.length < 2 ? (
        <p className="text-sm text-muted-foreground">Add at least two teams first.</p>
      ) : (
        <NewBracketWizard
          competitionSlug={comp.slug}
          teams={teams.map((t) => ({ id: t.id, name: t.name }))}
          bracketRounds={bracketRounds}
          seedingRounds={seedingRounds}
          // A play-in feeds a main bracket, never another play-in.
          feedTargets={brackets
            .filter((b) => !b.isPlayIn)
            .map((b) => ({
              id: b.id,
              name: b.name,
              size: b.size,
              locked: b.status !== "draft",
              seedTeamIds: b.seedTeamIds,
            }))}
          suggestSeeds={suggestSeedsAction.bind(null, comp.id)}
          preview={previewBracketAction.bind(null, comp.id)}
          create={createBracketAction.bind(null, comp.id)}
        />
      )}
    </div>
  );
}
