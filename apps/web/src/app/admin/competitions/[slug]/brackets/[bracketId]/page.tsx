// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import {
  getCompetitionBracketViews,
  getCompetitionBySlug,
  getBracketSeedRows,
  getCompetitionTeams,
  loadBracket,
} from "@lfstats/db";
import { BracketEditor } from "@/components/admin/brackets/BracketEditor";
import { LayoutEditor } from "@/components/admin/brackets/LayoutEditor";
import {
  addTiebreakAction,
  decidePositionAction,
  deleteBracketAction,
  lockSeedsAction,
  replacePositionsAction,
  setPublishedAction,
  setSeedsAction,
  suggestSeedsAction,
  unlockSeedsAction,
} from "../actions";

export const metadata: Metadata = { title: "Admin: Bracket" };

export default async function BracketEditorPage({
  params,
}: {
  params: Promise<{ slug: string; bracketId: string }>;
}) {
  const { slug, bracketId } = await params;
  const comp = await getCompetitionBySlug(slug);
  if (!comp) notFound();
  const [loaded, views, teams, seedRows] = await Promise.all([
    loadBracket(bracketId),
    getCompetitionBracketViews(comp.id, { includeUnpublished: true, bracketId }),
    getCompetitionTeams(comp.id),
    getBracketSeedRows(bracketId),
  ]);
  const view = views[0];
  if (!loaded || !view || loaded.bracket.competitionId !== comp.id) notFound();
  const { bracket } = loaded;
  const ids = [comp.id, bracketId] as const;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href={`/admin/competitions/${comp.slug}/brackets`}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← {comp.name} brackets
        </Link>
        <h2 className="mt-1 text-xl font-semibold">{bracket.name}</h2>
      </div>
      <BracketEditor
        view={view}
        competitionSlug={comp.slug}
        roundId={bracket.roundId}
        seeds={loaded.seedTeams}
        fixedSeeds={Object.fromEntries(
          seedRows.filter((r) => r.label).map((r) => [r.seed - 1, r.label!]),
        )}
        seedsLocked={bracket.seedsLockedAt !== null}
        played={loaded.legs.some((l) => l.gamesPlayed > 0)}
        decided={loaded.positions.some((p) => p.decidedTeamId !== null)}
        teams={teams.map((t) => ({ id: t.id, name: t.name }))}
        actions={{
          setSeeds: setSeedsAction.bind(null, ...ids),
          suggestSeeds: suggestSeedsAction.bind(
            null,
            comp.id,
            bracket.seedingRule,
            bracket.seedingRoundId,
          ),
          lockSeeds: lockSeedsAction.bind(null, ...ids),
          unlockSeeds: unlockSeedsAction.bind(null, ...ids),
          setPublished: setPublishedAction.bind(null, ...ids),
          decide: decidePositionAction.bind(null, ...ids),
          addTiebreak: addTiebreakAction.bind(null, ...ids),
          deleteBracket: deleteBracketAction.bind(null, ...ids),
        }}
      />
      <LayoutEditor
        // A save, or another admin's, replaces the layout being edited.
        key={loaded.positions.map((p) => `${p.id}:${p.code}`).join("|")}
        positions={loaded.positions}
        seedCount={bracket.size}
        played={loaded.legs.some((l) => l.gamesPlayed > 0)}
        save={replacePositionsAction.bind(null, ...ids)}
      />
    </div>
  );
}
