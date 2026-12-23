// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { FilterContext } from "@/lib/filter-context";
import { filterParams } from "@/lib/filter-state";
import { RememberFilters } from "./RememberFilters";
import { ViewFiltersProvider } from "./ViewFiltersProvider";

/** Wraps a hub page: remembers its view for the sidebar and passes it to the page's links. */
export function HubFilters({
  ctx,
  children,
}: {
  ctx: Pick<FilterContext, "filters" | "remember" | "fromMemory">;
  children: React.ReactNode;
}) {
  return (
    <ViewFiltersProvider filters={ctx.filters}>
      <RememberFilters
        patch={ctx.remember}
        canonicalQuery={ctx.fromMemory ? filterParams(ctx.filters).toString() : null}
      />
      {children}
    </ViewFiltersProvider>
  );
}
