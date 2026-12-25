// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { useState } from "react";
import type { DiscordWebhookOwner, DiscordWebhookStatus } from "@lfstats/db";
import { toast } from "sonner";
import {
  removeDiscordWebhookAction,
  saveDiscordWebhookAction,
  testDiscordWebhookAction,
  type DiscordWebhookActionResult,
} from "@/app/admin/discord-webhook-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

type Props = {
  owner: DiscordWebhookOwner;
  /** Null when no webhook is saved. The URL is a secret, so it is never sent here. */
  status: DiscordWebhookStatus | null;
  description: string;
};

export function DiscordWebhookCard({ owner, status, description }: Props) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  async function run(
    action: () => Promise<DiscordWebhookActionResult>,
    success: string,
  ): Promise<void> {
    setError(null);
    setIsPending(true);
    try {
      const result = await action();
      if (result.ok) {
        setUrl("");
        toast.success(success);
      } else setError(result.error);
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setIsPending(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Discord</CardTitle>
        <CardDescription>{description}</CardDescription>
        <CardAction>
          <Badge variant={status ? "default" : "outline"}>
            {status ? "Connected" : "Not set up"}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {status?.lastError && !error && (
          <Alert variant="destructive">
            <AlertTitle>The last post failed</AlertTitle>
            <AlertDescription>{status.lastError}</AlertDescription>
          </Alert>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => saveDiscordWebhookAction(owner, url), "Discord webhook saved");
          }}
        >
          <FieldGroup>
            <Field data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor="discord-webhook-url">
                {status ? "Replace webhook URL" : "Webhook URL"}
              </FieldLabel>
              <Input
                id="discord-webhook-url"
                type="url"
                autoComplete="off"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://discord.com/api/webhooks/…"
                aria-invalid={error ? true : undefined}
              />
              <FieldDescription>
                In Discord: Edit Channel → Integrations → Webhooks → New Webhook → Copy Webhook URL.
                {status && " The saved URL is a secret, so it isn't shown."}
              </FieldDescription>
              {error && <FieldError>{error}</FieldError>}
            </Field>
            <Field orientation="horizontal">
              <Button type="submit" disabled={isPending}>
                Save
              </Button>
              {status && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isPending}
                    onClick={() =>
                      void run(() => testDiscordWebhookAction(owner), "Test message posted")
                    }
                  >
                    Send a test
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={isPending}
                    onClick={() =>
                      void run(() => removeDiscordWebhookAction(owner), "Discord webhook removed")
                    }
                  >
                    Remove
                  </Button>
                </>
              )}
            </Field>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
