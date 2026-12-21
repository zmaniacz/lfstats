// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { NextResponse } from "next/server";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getCompetitionBySlug, logApiRequest } from "@lfstats/db";
import { readTdfCentre, requireTdfWriteKey, validTdfFileName } from "@/lib/tdf-upload";

// POST /api/uploads — upload TDFs with a `tdf:write` API key, which is bound to one
// center. The files go to the same incoming bucket as the /upload page, so chomper
// ingests them exactly as it would a browser upload. See docs/API.md.

// proxy.ts runs on every route and buffers request bodies only up to 10 MB, cutting
// the rest off. Refuse anything near that up front instead of failing to parse a
// truncated body. A TDF is typically well under 1 MB.
const MAX_REQUEST_BYTES = 9 * 1024 * 1024;
const MAX_FILES = 20;

const ENDPOINT = "/api/uploads";

function getS3Client() {
  return new S3Client({
    region: process.env.AWS_REGION!,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
    },
  });
}

export async function POST(request: Request) {
  const started = Date.now();
  const auth = await requireTdfWriteKey(request);
  if (!auth.ok) return auth.response;
  const { key } = auth;

  let fileCount = 0;
  const respond = async (status: number, body: unknown) => {
    // An audit row is worth having, but never worth failing an upload over.
    await logApiRequest({
      apiKeyId: key.id,
      endpoint: ENDPOINT,
      status,
      durationMs: Date.now() - started,
      rowCount: fileCount,
    }).catch((err) => console.error("[api/uploads] request log failed:", err));
    return NextResponse.json(body, { status });
  };
  const fail = (status: number, error: string) => respond(status, { error });

  const bucket = process.env.INCOMING_BUCKET;
  if (!bucket) return fail(500, "Uploads are not configured on this server");

  const length = Number(request.headers.get("content-length"));
  if (!Number.isFinite(length) || length <= 0) {
    return fail(411, "Content-Length is required");
  }
  if (length > MAX_REQUEST_BYTES) {
    return fail(413, `Request is over ${MAX_REQUEST_BYTES / 1024 / 1024} MB; upload in batches`);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail(400, "Body must be multipart/form-data with one or more `file` fields");
  }

  const files = form.getAll("file").filter((f): f is File => f instanceof File);
  fileCount = files.length;
  if (files.length === 0) return fail(400, "At least one `file` field is required");
  if (files.length > MAX_FILES) return fail(400, `At most ${MAX_FILES} files per request`);

  const competitionField = form.get("competition");
  const competitionSlug =
    typeof competitionField === "string" && competitionField.trim()
      ? competitionField.trim()
      : null;

  // Same rules as the /upload page: the competition must be active and hosted by
  // the center the uploader acts for.
  let prefix = "";
  if (competitionSlug) {
    const competition = await getCompetitionBySlug(competitionSlug);
    if (!competition) return fail(404, `Competition "${competitionSlug}" not found`);
    if (competition.state !== "active") {
      return fail(409, `Competition "${competitionSlug}" is not currently active`);
    }
    if (competition.hostCenterId !== key.centerId) {
      return fail(403, `This API key cannot upload for competition "${competitionSlug}"`);
    }
    prefix = `${competitionSlug}/`;
  }

  // Validate every file before storing any, so a bad batch leaves nothing behind.
  const accepted: { filename: string; s3Key: string; bytes: Uint8Array }[] = [];
  const seen = new Set<string>();
  const problems: { filename: string; error: string }[] = [];
  for (const file of files) {
    const filename = validTdfFileName(file.name);
    if (!filename) {
      problems.push({ filename: file.name, error: "Not a plain .tdf file name" });
      continue;
    }
    if (seen.has(filename)) {
      problems.push({ filename, error: "Sent more than once in this request" });
      continue;
    }
    seen.add(filename);

    const bytes = new Uint8Array(await file.arrayBuffer());
    const centre = readTdfCentre(bytes);
    if (!centre) {
      problems.push({ filename, error: "Not a TDF (expected UTF-16 LE with a line 0 header)" });
      continue;
    }
    // The key's center is the whole of its authority: a TDF from elsewhere would
    // be ingested as that other center's game.
    if (centre !== key.centerSlug) {
      problems.push({
        filename,
        error: `Recorded at center ${centre}; this API key uploads for ${key.centerSlug}`,
      });
      continue;
    }
    accepted.push({ filename, s3Key: `${prefix}${filename}`, bytes });
  }

  if (problems.length > 0) {
    return respond(400, { error: "No files were uploaded", files: problems });
  }

  const s3 = getS3Client();
  const results = await Promise.allSettled(
    accepted.map((f) =>
      s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: f.s3Key,
          Body: f.bytes,
          ContentType: "application/octet-stream",
        }),
      ),
    ),
  );

  const uploads = accepted.map((f, i) => {
    const result = results[i]!;
    if (result.status === "rejected") {
      console.error(`[api/uploads] S3 put failed for ${f.s3Key}:`, result.reason);
    }
    return {
      filename: f.filename,
      key: f.s3Key,
      uploaded: result.status === "fulfilled",
    };
  });

  // Re-sending a stored file is harmless (same key, re-ingested), so on a partial
  // failure the caller can retry the whole batch or just the files marked false.
  if (uploads.some((u) => !u.uploaded)) {
    return respond(502, {
      error: "Some files were not stored; retry those with uploaded: false",
      competition: competitionSlug,
      uploads,
    });
  }
  return respond(201, { competition: competitionSlug, uploads });
}
