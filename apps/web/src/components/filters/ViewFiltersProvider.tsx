// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { createContext, useContext } from "react";
import Link from "next/link";
import { buildFilterUrl, playerPath, type ViewFilters } from "@/lib/filter-state";

const ViewFiltersContext = createContext<ViewFilters | null>(null);

/**
 * Tells every PlayerLink and CenterLink below it what the page is showing, so clicking through
 * keeps that context. Wrap a page's content in it.
 */
export function ViewFiltersProvider({
  filters,
  children,
}: {
  filters: ViewFilters;
  children: React.ReactNode;
}) {
  return <ViewFiltersContext.Provider value={filters}>{children}</ViewFiltersContext.Provider>;
}

/** The filters of the surrounding page, or null where there is no context (rankings, …). */
export function useViewFilters(): ViewFilters | null {
  return useContext(ViewFiltersContext);
}

type LinkProps = Omit<React.ComponentProps<typeof Link>, "href">;

/** A link to a player's profile showing the games this page is about. */
export function PlayerLink({ iplId, ...props }: LinkProps & { iplId: string }) {
  const filters = useViewFilters();
  const path = playerPath(iplId);
  return <Link href={filters ? buildFilterUrl(path, filters) : path} {...props} />;
}

/** A link to a center's page showing the games this page is about, at that center. */
export function CenterLink({ slug, ...props }: LinkProps & { slug: string }) {
  const filters = useViewFilters();
  const path = `/centers/${slug}`;
  // The path already names the center.
  const href = filters ? buildFilterUrl(path, { ...filters, center: null }) : path;
  return <Link href={href} {...props} />;
}
