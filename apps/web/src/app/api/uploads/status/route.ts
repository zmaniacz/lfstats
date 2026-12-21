// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { NextResponse } from "next/server";
import { getChomperJobsByS3Keys, getGameSlugById } from "@lfstats/db";
import { requireTdfWriteKey } from "@/lib/tdf-upload";

// GET /api/uploads/status?key=<s3 key>[&key=…] — ingest status of files sent to
// POST /api/uploads, by the `key` values that route returned. Mirrors the job
// table on the /upload page: it sees jobs started in the last hour, and a key
// with no job yet is "pending" (queued, or not picked up by chomper yet).

const MAX_KEYS = 50;

export async function GET(request: Request) {
  const auth = await requireTdfWriteKey(request);
  if (!auth.ok) return auth.response;

  const keys = [...new Set(new URL(request.url).searchParams.getAll("key").filter(Boolean))];
  if (keys.length === 0) {
    return NextResponse.json({ error: "At least one key parameter is required" }, { status: 400 });
  }
  if (keys.length > MAX_KEYS) {
    return NextResponse.json({ error: `At most ${MAX_KEYS} keys per request` }, { status: 400 });
  }

  // Ordered oldest first, so the last row per key is its latest attempt.
  const jobs = await getChomperJobsByS3Keys(keys);
  const latest = new Map(jobs.map((j) => [j.s3Key, j]));

  const data = await Promise.all(
    keys.map(async (key) => {
      const job = latest.get(key);
      if (!job) {
        return {
          key,
          status: "pending",
          game_slug: null,
          reason: null,
          started_at: null,
          completed_at: null,
        };
      }
      return {
        key,
        // processing | completed | failed | rejected | skipped
        status: job.status,
        game_slug: job.gameId ? await getGameSlugById(job.gameId) : null,
        reason: job.skipReason ?? job.errorMessage ?? null,
        started_at: job.startedAt,
        completed_at: job.completedAt,
      };
    }),
  );

  return NextResponse.json({ data });
}
