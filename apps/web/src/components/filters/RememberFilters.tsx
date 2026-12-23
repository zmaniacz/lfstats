// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { useEffect } from "react";
import type { FilterMemoryPatch } from "@/lib/filter-state";
import { rememberFilters } from "./filter-url";

/**
 * Mount on every hub page: viewing it is what the sidebar remembers. Detail pages (player,
 * center, team, game) must not mount it.
 *
 * `canonicalQuery` spells out a view that a bare URL took from the memory. It replaces the bare
 * URL, so refreshing, going back or sharing shows the same thing whatever is remembered by then.
 */
export function RememberFilters({
  patch,
  canonicalQuery,
}: {
  patch: FilterMemoryPatch;
  canonicalQuery?: string | null;
}) {
  const { gameType, scope, center, competition } = patch;

  useEffect(() => {
    rememberFilters({ gameType, scope, center, competition });
  }, [gameType, scope, center, competition]);

  useEffect(() => {
    if (!canonicalQuery) return;
    const params = new URLSearchParams(window.location.search);
    for (const [key, value] of new URLSearchParams(canonicalQuery)) params.set(key, value);
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }, [canonicalQuery]);

  return null;
}
