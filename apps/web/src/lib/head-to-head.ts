// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { HeadToHeadGameFilter, HeadToHeadRelationship } from "@lfstats/db";

/** Every SM5 position category, as the head-to-head toggles use them. */
export const H2H_POSITIONS = [1, 2, 3, 4, 5] as const;

const RELATIONSHIPS = new Set<HeadToHeadRelationship>(["opponent", "team", "all"]);

/**
 * Query params carrying the head-to-head tab's filters to the games page:
 * `rel` (default "opponent"), and `pos` / `tpos` as comma lists, omitted when every
 * position is selected.
 */
export type HeadToHeadSearchParams = { rel?: string; pos?: string; tpos?: string };

function parsePositions(raw: string | undefined): number[] {
  if (!raw) return [...H2H_POSITIONS];
  const picked = raw
    .split(",")
    .map(Number)
    .filter((n) => (H2H_POSITIONS as readonly number[]).includes(n));
  return picked.length > 0 ? [...new Set(picked)].sort((a, b) => a - b) : [...H2H_POSITIONS];
}

export function parseHeadToHeadFilter(sp: HeadToHeadSearchParams): Required<HeadToHeadGameFilter> {
  const rel = sp.rel as HeadToHeadRelationship | undefined;
  return {
    relationship: rel && RELATIONSHIPS.has(rel) ? rel : "opponent",
    mainPositions: parsePositions(sp.pos),
    targetPositions: parsePositions(sp.tpos),
  };
}

/** The `rel`/`pos`/`tpos` params for a filter, omitting defaults. */
export function headToHeadParams(filter: Required<HeadToHeadGameFilter>): Record<string, string> {
  const out: Record<string, string> = {};
  if (filter.relationship !== "opponent") out.rel = filter.relationship;
  if (filter.mainPositions.length < H2H_POSITIONS.length) out.pos = filter.mainPositions.join(",");
  if (filter.targetPositions.length < H2H_POSITIONS.length) {
    out.tpos = filter.targetPositions.join(",");
  }
  return out;
}
