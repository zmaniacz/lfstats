// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { cn } from "@/lib/utils";
import {
  FILTER_PARAMS,
  filterParams,
  type FilterGameType,
  type ViewFilters,
} from "@/lib/filter-state";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

// Toggles a page between SM5 and Laserball, keeping the scope, center and dates. A competition
// belongs to one game type, so a specific one is dropped and the page opens on the other game
// type's newest event.
export function GameTypeToggle({ filters }: { filters: ViewFilters }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const active = filters.gameType;

  function href(gameType: FilterGameType) {
    const params = new URLSearchParams(searchParams.toString());
    for (const name of FILTER_PARAMS) params.delete(name);
    // Reset pagination when switching game type.
    params.delete("page");
    for (const [name, value] of filterParams({ ...filters, gameType })) params.set(name, value);
    if (gameType !== active && filters.competition) params.delete("competition");
    return `${pathname}?${params.toString()}`;
  }

  const base =
    "px-3 py-1 text-sm font-medium rounded-sm transition-colors focus-visible:outline-none";
  const activeCls = "bg-primary text-primary-foreground";
  const inactiveCls = "text-muted-foreground hover:text-foreground";

  return (
    <div className="inline-flex items-center rounded-md border p-0.5">
      <Link href={href("sm5")} className={cn(base, active === "sm5" ? activeCls : inactiveCls)}>
        SM5
      </Link>
      <Link href={href("lb")} className={cn(base, active === "lb" ? activeCls : inactiveCls)}>
        Laserball
      </Link>
    </div>
  );
}
