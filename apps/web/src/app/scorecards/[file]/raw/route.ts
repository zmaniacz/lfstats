// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { notFound } from "next/navigation";
import { isScorecardFile, scorecardExists, signScorecardUrl } from "@/lib/scorecards";

/**
 * Redirects to a freshly signed S3 URL. Backs the viewer's "Open PDF" button, whose link would
 * otherwise stop working once the page had been open for longer than a signature lasts.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!isScorecardFile(file) || !(await scorecardExists(file))) notFound();

  return new Response(null, {
    status: 302,
    headers: { Location: await signScorecardUrl(file), "Cache-Control": "no-store" },
  });
}
