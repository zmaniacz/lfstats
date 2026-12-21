// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { NextResponse } from "next/server";
import { getCompetitionBracketsApi, getCompetitionBySlug } from "@lfstats/db";

/** A competition's published finals brackets (docs/API.md). */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const comp = await getCompetitionBySlug(slug);
  if (!comp) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json(await getCompetitionBracketsApi(comp.id));
}
