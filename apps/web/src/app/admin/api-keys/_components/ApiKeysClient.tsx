// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import type { ApiKeyListing, ApiKeyScope } from "@lfstats/db";

// Listed here rather than imported as a value: @lfstats/db is server-only.
const SCOPE_OPTIONS: { scope: ApiKeyScope; label: string; description: string }[] = [
  {
    scope: "video:write",
    label: "Manage videos",
    description: "Attach, update and remove game and POV video links (POST/DELETE /api/videos).",
  },
  {
    scope: "query:read",
    label: "Query stats",
    description: "Run analytics queries through the query API and MCP server.",
  },
  {
    scope: "picture:read",
    label: "Read player pictures",
    description:
      "Receive signed player picture links from competition stats. Trusted clients only.",
  },
  {
    scope: "tdf:write",
    label: "Upload TDFs",
    description:
      "Upload game files for one center (POST /api/uploads). Only files recorded there are accepted.",
  },
];

type Props = {
  keys: ApiKeyListing[];
  centers: { id: string; name: string; slug: string }[];
  createAction: (
    formData: FormData,
  ) => Promise<{ ok: true; plaintext: string } | { ok: false; error: string }>;
  revokeAction: (id: string) => Promise<void>;
};

export function ApiKeysClient({ keys, centers, createAction, revokeAction }: Props) {
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiKeyScope[]>([]);
  const [centerId, setCenterId] = useState("");
  const [isPending, setIsPending] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsCenter = scopes.includes("tdf:write");
  const canCreate = name.trim() !== "" && scopes.length > 0 && (!needsCenter || centerId !== "");

  async function handleCreate() {
    if (!canCreate) return;
    setIsPending(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.set("name", name.trim());
      for (const scope of scopes) formData.append("scopes", scope);
      if (needsCenter) formData.set("centerId", centerId);
      const result = await createAction(formData);
      if (!result.ok) {
        // Keep the dialog open so the reason stays visible.
        setError(result.error);
        return;
      }
      setCreateOpen(false);
      setName("");
      setScopes([]);
      setCenterId("");
      // Shown once — the plaintext is not recoverable after this dialog closes.
      setNewKey(result.plaintext);
    } finally {
      setIsPending(false);
    }
  }

  async function handleRevoke(id: string) {
    setIsPending(true);
    try {
      await revokeAction(id);
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold">API Keys</h2>
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          Create Key
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Keys let external tools post game and player POV video links, query stats through the query
        API, or upload TDFs. They work across every center, except that a TDF upload key is bound to
        the one center chosen when it is created. Issue them sparingly, grant only the permissions a
        tool needs, and revoke unused keys.
      </p>

      {keys.length === 0 ? (
        <p className="text-sm text-muted-foreground">No API keys yet.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Prefix</TableHead>
              <TableHead>Permissions</TableHead>
              <TableHead>Created by</TableHead>
              <TableHead>Created</TableHead>
              <TableHead>Last used</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {keys.map((k) => (
              <TableRow key={k.id} className={k.revokedAt ? "opacity-50" : undefined}>
                <TableCell className="font-medium">
                  {k.name}
                  {k.revokedAt && (
                    <Badge variant="destructive" className="ml-2 text-xs px-1 py-0">
                      Revoked
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="font-mono text-xs">{k.keyPrefix}…</TableCell>
                <TableCell className="space-x-1">
                  {k.scopes.map((scope) => (
                    <Badge key={scope} variant="secondary" className="font-mono text-xs">
                      {scope}
                    </Badge>
                  ))}
                  {k.centerName && (
                    <span className="text-xs text-muted-foreground">for {k.centerName}</span>
                  )}
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {k.createdByEmail ?? "—"}
                </TableCell>
                <TableCell className="text-sm">{formatDateTime(k.createdAt)}</TableCell>
                <TableCell className="text-sm">
                  {k.lastUsedAt ? formatDateTime(k.lastUsedAt) : "Never"}
                </TableCell>
                <TableCell className="text-right">
                  {!k.revokedAt && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isPending}
                      onClick={() => handleRevoke(k.id)}
                    >
                      Revoke
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (open) setError(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create API Key</DialogTitle>
            <DialogDescription>
              Name the tool this key is for, so it can be identified later.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. OBS Capture Tool"
              />
            </div>
            <div className="space-y-3">
              <Label>Permissions</Label>
              {SCOPE_OPTIONS.map((opt) => (
                <div key={opt.scope} className="flex items-start gap-3">
                  <Switch
                    id={`scope-${opt.scope}`}
                    checked={scopes.includes(opt.scope)}
                    onCheckedChange={(checked) =>
                      setScopes((prev) =>
                        checked ? [...prev, opt.scope] : prev.filter((s) => s !== opt.scope),
                      )
                    }
                  />
                  <div className="space-y-0.5">
                    <Label htmlFor={`scope-${opt.scope}`}>{opt.label}</Label>
                    <p className="text-xs text-muted-foreground">{opt.description}</p>
                  </div>
                </div>
              ))}
            </div>
            {needsCenter && (
              <div className="space-y-2">
                <Label htmlFor="center">Upload center</Label>
                <Select value={centerId} onValueChange={setCenterId}>
                  <SelectTrigger id="center" className="w-full">
                    <SelectValue placeholder="Choose a center" />
                  </SelectTrigger>
                  <SelectContent>
                    {centers.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name} ({c.slug})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  The key can upload only TDFs recorded at this center, and only for competitions it
                  hosts.
                </p>
              </div>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button onClick={handleCreate} disabled={isPending || !canCreate} className="w-full">
              {isPending ? "Creating…" : "Create Key"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={newKey !== null}
        onOpenChange={(open) => {
          if (!open) {
            setNewKey(null);
            setCopied(false);
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Copy your API key</DialogTitle>
            <DialogDescription>
              This is the only time the key will be shown. Store it somewhere safe before closing
              this dialog — it cannot be recovered afterwards.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <code className="block w-full break-all rounded-md border bg-muted p-3 font-mono text-sm">
              {newKey}
            </code>
            <Button
              variant="outline"
              className="w-full"
              onClick={async () => {
                if (newKey) await navigator.clipboard.writeText(newKey);
                setCopied(true);
              }}
            >
              {copied ? "Copied" : "Copy to clipboard"}
            </Button>
            <Button
              className="w-full"
              onClick={() => {
                setNewKey(null);
                setCopied(false);
              }}
            >
              Done
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
