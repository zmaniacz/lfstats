// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use server";

import {
  deleteDiscordWebhook,
  discordTestMessage,
  getCenterById,
  getCompetitionById,
  getDiscordWebhook,
  normalizeDiscordWebhookUrl,
  postDiscordWebhook,
  recordDiscordResult,
  setDiscordWebhook,
  type DiscordWebhookOwner,
} from "@lfstats/db";
import { refresh } from "next/cache";
import { auth } from "@/auth";
import { canManageCenter } from "@/lib/auth-guards";

export type DiscordWebhookActionResult = { ok: true } | { ok: false; error: string };

/** Throws unless the caller manages the center, or the competition's host center. */
async function requireOwnerAccess(owner: DiscordWebhookOwner): Promise<{ name: string }> {
  const session = await auth();
  const row =
    owner.type === "center"
      ? await getCenterById(owner.id).then((c) => c && { name: c.name, centerId: c.id })
      : await getCompetitionById(owner.id).then(
          (c) => c && { name: c.name, centerId: c.hostCenterId },
        );
  if (!row || !canManageCenter(session?.user?.roles, row.centerId)) throw new Error("Forbidden");
  return { name: row.name };
}

export async function saveDiscordWebhookAction(
  owner: DiscordWebhookOwner,
  input: string,
): Promise<DiscordWebhookActionResult> {
  await requireOwnerAccess(owner);
  const url = normalizeDiscordWebhookUrl(input);
  if (!url) {
    return {
      ok: false,
      error: "That isn't a Discord webhook URL. It starts with https://discord.com/api/webhooks/.",
    };
  }
  await setDiscordWebhook(owner, url);
  refresh();
  return { ok: true };
}

export async function removeDiscordWebhookAction(
  owner: DiscordWebhookOwner,
): Promise<DiscordWebhookActionResult> {
  await requireOwnerAccess(owner);
  await deleteDiscordWebhook(owner);
  refresh();
  return { ok: true };
}

export async function testDiscordWebhookAction(
  owner: DiscordWebhookOwner,
): Promise<DiscordWebhookActionResult> {
  const { name } = await requireOwnerAccess(owner);
  const webhook = await getDiscordWebhook(owner);
  if (!webhook) return { ok: false, error: "No webhook is saved." };

  const siteUrl = process.env.LFSTATS_SITE_URL ?? "https://lfstats.com";
  const result = await postDiscordWebhook(webhook.url, discordTestMessage(siteUrl, name));
  await recordDiscordResult(webhook, result);
  refresh();
  return result;
}
