// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { useRouter } from "next/navigation";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  ALL_GAMES,
  ALL_VALUE,
  buildFilterUrl,
  changeScope,
  isScope,
  type ViewFilters,
} from "@/lib/filter-state";
import { EntityCombobox } from "./EntityCombobox";
import { centerGroups, competitionGroups } from "./entity-options";
import { readFilterMemoryCookie } from "./filter-url";

type Option = { slug: string; name: string; gameCount?: number };
// A competition says which game it is for, so a mixed list (standings) can label Laserball ones;
// its state and start date group the picker into Active / Upcoming / past years.
type CompetitionOption = Option & {
  gameType?: "sm5" | "lb";
  state?: "preshow" | "upcoming" | "active" | "completed";
  startDate?: string;
};

export type FilterBarMode = "generic" | "competition-only" | "social-only" | "center-detail";

export function FilterBar({
  basePath,
  mode = "generic",
  filters,
  centers,
  competitions,
  extras,
  children,
}: {
  basePath: string;
  mode?: FilterBarMode;
  /** The view being shown; its center or competition may be null on a page with nothing to show. */
  filters: ViewFilters;
  centers: Option[];
  competitions: CompetitionOption[];
  /** Page-specific params (e.g. pool/finals/mercs) to carry across changes. */
  extras?: Record<string, string | null | undefined>;
  /** Page-specific controls rendered inline next to the selectors. */
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const { scope } = filters;

  // Changing a filter only navigates. If the page is one the sidebar reopens, its
  // <RememberFilters> records the view it lands on.
  function navigate(next: ViewFilters) {
    router.push(buildFilterUrl(basePath, next, extras));
  }

  function handleScope(value: string) {
    if (!isScope(value)) return;
    const next = changeScope(filters, value, readFilterMemoryCookie(), competitions, centers);
    // A center's own page has no center filter to restore.
    navigate(mode === "center-detail" ? { ...next, center: null } : next);
  }

  function handleCenter(value: string) {
    navigate({ ...filters, center: value === ALL_VALUE ? null : value });
  }

  function handleCompetition(value: string) {
    // The picker can list both game types (standings), so take it from the one picked.
    const gameType = competitions.find((c) => c.slug === value)?.gameType ?? filters.gameType;
    const competition = value === ALL_VALUE ? null : value;
    navigate({ ...ALL_GAMES, gameType, scope: "competition", competition });
  }

  function handleDateFrom(e: React.ChangeEvent<HTMLInputElement>) {
    navigate({ ...filters, dateFrom: e.target.value || null });
  }

  function handleDateTo(e: React.ChangeEvent<HTMLInputElement>) {
    navigate({ ...filters, dateTo: e.target.value || null });
  }

  const showScopeToggle = mode === "generic" || mode === "center-detail";
  const showCenterSelect =
    mode === "social-only" || (mode === "generic" && scope !== "competition");
  const mixedGameTypes = new Set(competitions.map((c) => c.gameType)).size > 1;
  const showCompetitionSelect = scope === "competition" || mode === "competition-only";
  const showDateRange = (mode === "generic" || mode === "center-detail") && scope !== "competition";
  const allowAllOption = mode === "generic" || mode === "center-detail";

  return (
    <div className="flex items-center gap-2 flex-wrap">
      {showScopeToggle && (
        <ToggleGroup
          type="single"
          value={scope}
          onValueChange={handleScope}
          variant="outline"
          size="sm"
        >
          <ToggleGroupItem value="social">Social</ToggleGroupItem>
          <ToggleGroupItem value="competition">Competition</ToggleGroupItem>
          <ToggleGroupItem value="all">All</ToggleGroupItem>
        </ToggleGroup>
      )}

      {showCenterSelect && (
        <EntityCombobox
          groups={centerGroups(centers, {
            all: allowAllOption ? { value: ALL_VALUE, label: "All Centers" } : null,
          })}
          value={filters.center ?? (allowAllOption ? ALL_VALUE : null)}
          onValueChange={handleCenter}
          placeholder="Search centers…"
          emptyText="No centers found"
          aria-label="Center"
          className="w-full sm:w-[240px]"
        />
      )}

      {showCompetitionSelect && (
        <EntityCombobox
          groups={competitionGroups(competitions, {
            all: allowAllOption ? { value: ALL_VALUE, label: "All Competitions" } : null,
            // Only a list mixing both game types (standings) needs to say which is which.
            labelLaserball: mixedGameTypes,
          })}
          value={filters.competition ?? (allowAllOption ? ALL_VALUE : null)}
          onValueChange={handleCompetition}
          placeholder="Search competitions…"
          emptyText="No competitions found"
          aria-label="Competition"
          className="w-full sm:w-72"
        />
      )}

      {showDateRange && (
        <div className="flex items-center gap-2">
          <Input
            type="date"
            value={filters.dateFrom ?? ""}
            onChange={handleDateFrom}
            max={filters.dateTo ?? undefined}
            className="w-36"
            aria-label="From date"
          />
          <span className="text-muted-foreground text-xs">to</span>
          <Input
            type="date"
            value={filters.dateTo ?? ""}
            onChange={handleDateTo}
            min={filters.dateFrom ?? undefined}
            className="w-36"
            aria-label="To date"
          />
        </div>
      )}

      {children}
    </div>
  );
}
