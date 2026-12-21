// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { getCompetitionBracketViews } from "@lfstats/db";
import { Bracket } from "@/components/competitions/Bracket";
import { ChallongeBracketCard } from "@/components/competitions/ChallongeBracketCard";

/**
 * The top of a Finals tab: the competition's native brackets, or its Challonge embed when it
 * has none (every event before native brackets). Admins also see unpublished brackets.
 * Shared by the SM5 and Laserball Finals tabs.
 */
export async function FinalsBrackets({
  competitionId,
  competitionSlug,
  isAdmin,
  challongeLink,
  challongeBracketHeight,
}: {
  competitionId: string;
  competitionSlug: string;
  isAdmin: boolean;
  challongeLink: string | null;
  challongeBracketHeight: number | null;
}) {
  const brackets = await getCompetitionBracketViews(competitionId, {
    includeUnpublished: isAdmin,
  });
  if (brackets.length === 0) {
    return challongeLink ? (
      <ChallongeBracketCard
        challongeLink={challongeLink}
        challongeBracketHeight={challongeBracketHeight}
      />
    ) : null;
  }
  return (
    <>
      {brackets.map((b) => (
        <Bracket
          key={b.id}
          bracket={b}
          competitionSlug={competitionSlug}
          showTitle={brackets.length > 1}
        />
      ))}
    </>
  );
}
