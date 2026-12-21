// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use server";

import {
  API_KEY_SCOPES,
  createApiKey,
  getCenterById,
  revokeApiKey,
  revokeOAuthGrant,
  type ApiKeyScope,
} from "@lfstats/db";
import { refresh, revalidatePath } from "next/cache";
import type { RevokeGrantResult } from "@/components/account/OAuthGrantsTable";
import { requireSuperAdmin } from "@/lib/auth-guards";

// API keys grant access across every center (a `tdf:write` key is bound to one
// center, but issuing it is just as privileged), so every action below is
// superAdmin-only. These checks are the real boundary: a Server Action is an
// independently invocable POST endpoint, reachable whether or not the caller
// can render the page that normally triggers it.

/**
 * Reports validation failure instead of throwing: a thrown server action is
 * redacted to a bare digest in production, so the dialog would close with no
 * key and no explanation.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CreateApiKeyResult = { ok: true; plaintext: string } | { ok: false; error: string };

export async function createApiKeyAction(formData: FormData): Promise<CreateApiKeyResult> {
  const session = await requireSuperAdmin();

  const name = ((formData.get("name") as string) || "").trim();
  if (!name) return { ok: false, error: "Name is required" };

  const requested = formData.getAll("scopes");
  const scopes = API_KEY_SCOPES.filter((s) => requested.includes(s)) as ApiKeyScope[];
  if (scopes.length === 0) return { ok: false, error: "Select at least one permission" };

  // A TDF upload key is only ever valid for one center; other scopes ignore it, so
  // a center is stored only alongside tdf:write.
  let centerId: string | null = null;
  if (scopes.includes("tdf:write")) {
    const requestedCenter = ((formData.get("centerId") as string) || "").trim();
    if (!requestedCenter) return { ok: false, error: "Choose the center this key uploads for" };
    // Checked first: Postgres rejects a malformed uuid with an error, not an empty result.
    const found = UUID_RE.test(requestedCenter) ? await getCenterById(requestedCenter) : null;
    if (!found) return { ok: false, error: "That center no longer exists." };
    centerId = found.id;
  }

  const { plaintext } = await createApiKey(name, session.user.id, scopes, centerId);
  revalidatePath("/admin/api-keys");
  refresh();
  return { ok: true, plaintext };
}

export async function revokeApiKeyAction(id: string): Promise<void> {
  await requireSuperAdmin();
  await revokeApiKey(id);
  revalidatePath("/admin/api-keys");
  refresh();
}

/** Revokes any user's OAuth grant (a whole token family). */
export async function revokeOAuthGrantAction(familyId: string): Promise<RevokeGrantResult> {
  await requireSuperAdmin();
  const revoked = await revokeOAuthGrant(familyId);
  revalidatePath("/admin/api-keys");
  refresh();
  return revoked ? { ok: true } : { ok: false, error: "That grant was already revoked." };
}
