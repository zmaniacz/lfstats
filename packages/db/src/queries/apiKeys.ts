// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "../client";
import { apiKey, apiRequestLog, authUser, center, type ApiKeyScope } from "../schema";

// All API-key crypto lives in this file so hashing exists in exactly one place.
// Callers pass plaintext in and never see a hash.

const KEY_PREFIX = "lfs_";
const PREFIX_DISPLAY_LENGTH = 8;

export type ApiKeyRow = typeof apiKey.$inferSelect;

export type ApiKeyListing = {
  id: string;
  name: string;
  keyPrefix: string;
  createdAt: Date;
  createdByEmail: string | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  scopes: ApiKeyScope[];
  centerName: string | null;
};

export type AuthenticatedApiKey = {
  id: string;
  name: string;
  scopes: ApiKeyScope[];
  rateLimitPerMinute: number | null;
  rateLimitPerDay: number | null;
  /** The center a `tdf:write` key uploads for; null on keys without that scope. */
  centerId: string | null;
  /** That center's `{country}-{site}` code, as on TDF line 0. */
  centerSlug: string | null;
};

const centerSlugSql = sql<string>`concat(${center.countryCode}::text, '-', ${center.siteCode}::text)`;

function hashKey(plaintext: string): string {
  return createHash("sha256").update(plaintext).digest("hex");
}

/**
 * Generates a new key, stores only its hash and display prefix, and returns the
 * plaintext exactly once. There is no way to recover the plaintext afterwards.
 */
export async function createApiKey(
  name: string,
  createdByUserId: string,
  scopes: ApiKeyScope[],
  centerId: string | null = null,
): Promise<{ id: string; plaintext: string }> {
  const plaintext = KEY_PREFIX + randomBytes(32).toString("base64url");
  const [row] = await db
    .insert(apiKey)
    .values({
      name,
      keyHash: hashKey(plaintext),
      keyPrefix: plaintext.slice(0, PREFIX_DISPLAY_LENGTH),
      createdByUserId,
      scopes,
      centerId,
    })
    .returning({ id: apiKey.id });

  return { id: row!.id, plaintext };
}

/**
 * Resolves a plaintext key to its row, rejecting revoked keys. Touches
 * lastUsedAt so an unused key can be identified before revoking it.
 *
 * Does not check scopes — the caller knows which scope its route needs and
 * must check `scopes` itself.
 */
export async function authenticateApiKey(plaintext: string): Promise<AuthenticatedApiKey | null> {
  const [row] = await db
    .select({
      id: apiKey.id,
      name: apiKey.name,
      scopes: apiKey.scopes,
      rateLimitPerMinute: apiKey.rateLimitPerMinute,
      rateLimitPerDay: apiKey.rateLimitPerDay,
      centerId: apiKey.centerId,
      centerSlug: sql<
        string | null
      >`case when ${center.id} is null then null else ${centerSlugSql} end`,
    })
    .from(apiKey)
    .leftJoin(center, eq(center.id, apiKey.centerId))
    .where(and(eq(apiKey.keyHash, hashKey(plaintext)), isNull(apiKey.revokedAt)));

  if (!row) return null;

  await db.update(apiKey).set({ lastUsedAt: new Date() }).where(eq(apiKey.id, row.id));
  return row;
}

export async function listApiKeys(): Promise<ApiKeyListing[]> {
  return db
    .select({
      id: apiKey.id,
      name: apiKey.name,
      keyPrefix: apiKey.keyPrefix,
      createdAt: apiKey.createdAt,
      createdByEmail: authUser.email,
      lastUsedAt: apiKey.lastUsedAt,
      revokedAt: apiKey.revokedAt,
      scopes: apiKey.scopes,
      centerName: center.name,
    })
    .from(apiKey)
    .leftJoin(authUser, eq(authUser.id, apiKey.createdByUserId))
    .leftJoin(center, eq(center.id, apiKey.centerId))
    .orderBy(desc(apiKey.createdAt));
}

export async function revokeApiKey(id: string): Promise<void> {
  await db.update(apiKey).set({ revokedAt: new Date() }).where(eq(apiKey.id, id));
}

/** Who made a logged request: an API key, or a user through an OAuth client. */
export type ApiRequestPrincipal = { apiKeyId: string } | { userId: string; oauthClientId: string };

export type ApiRequestLogEntry = ApiRequestPrincipal & {
  endpoint: string;
  status: number;
  durationMs: number;
  rowCount?: number | null;
  errorCode?: string | null;
};

export async function logApiRequest(entry: ApiRequestLogEntry): Promise<void> {
  await db.insert(apiRequestLog).values({
    apiKeyId: "apiKeyId" in entry ? entry.apiKeyId : null,
    userId: "userId" in entry ? entry.userId : null,
    oauthClientId: "oauthClientId" in entry ? entry.oauthClientId : null,
    endpoint: entry.endpoint,
    status: entry.status,
    durationMs: entry.durationMs,
    rowCount: entry.rowCount ?? null,
    errorCode: entry.errorCode ?? null,
  });
}
