// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { NextResponse } from "next/server";
import { authenticateApiKey, type AuthenticatedApiKey } from "@lfstats/db";

// Shared by POST /api/uploads and GET /api/uploads/status: both take a `tdf:write`
// API key, which is bound to one center.

export type TdfWriteKey = AuthenticatedApiKey & { centerId: string; centerSlug: string };

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function errorResponse(status: number, error: string) {
  return { ok: false as const, response: NextResponse.json({ error }, { status }) };
}

/** The key on success, or the 401/403 response to return as-is. */
export async function requireTdfWriteKey(
  request: Request,
): Promise<{ ok: true; key: TdfWriteKey } | { ok: false; response: NextResponse }> {
  const token = bearerToken(request);
  if (!token) return errorResponse(401, "Missing API key");

  const key = await authenticateApiKey(token);
  if (!key) return errorResponse(401, "Invalid or revoked API key");
  if (!key.scopes.includes("tdf:write")) {
    return errorResponse(403, "This API key does not have the tdf:write permission");
  }
  // Creation requires a center for tdf:write, so this only catches a key edited by
  // hand or a center deleted since. Refuse rather than fall back to "any center".
  if (!key.centerId || !key.centerSlug) {
    return errorResponse(403, "This API key is not bound to a center");
  }
  return { ok: true, key: { ...key, centerId: key.centerId, centerSlug: key.centerSlug } };
}

/**
 * The `centre` field of TDF line 0 (`{country}-{site}`), or null if the bytes
 * don't start like a TDF. TDFs are UTF-16 LE, normally with a BOM (optional, as
 * in chomper's parser); line 0 is `0 <tab> file-version <tab> program-version
 * <tab> centre`, usually after its `;0/info` schema comment line.
 */
export function readTdfCentre(bytes: Uint8Array): string | null {
  const start = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe ? 2 : 0;
  // Line 0 comes first, after at most its schema comment; 2 KiB is plenty and
  // avoids decoding the whole file. Even, so no UTF-16 code unit is split.
  const head = new TextDecoder("utf-16le").decode(
    bytes.subarray(start, Math.min(bytes.length, start + 2048)),
  );
  const line = head.split(/\r?\n/).find((l) => !l.startsWith(";"));
  const fields = (line ?? "").split("\t");
  if (fields[0] !== "0" || fields.length < 4) return null;
  const centre = fields[3]!.trim();
  return /^\d+-\d+$/.test(centre) ? centre : null;
}

/**
 * The plain file name, or null if it isn't one. The S3 key is `[competition/]name`
 * and chomper reads the part before the first `/` as the competition, so a name
 * carrying its own path would be filed under the wrong competition.
 */
export function validTdfFileName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed || /[/\\]/.test(trimmed) || trimmed.startsWith(".")) return null;
  if (!trimmed.toLowerCase().endsWith(".tdf")) return null;
  return trimmed;
}
