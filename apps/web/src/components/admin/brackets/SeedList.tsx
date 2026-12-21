// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const EMPTY = "__empty";

/**
 * An editable seed list: one row per seed, each a team picker with move up/down. Picking a
 * team already seeded elsewhere swaps the two, so a team is never seeded twice.
 */
export function SeedList({
  seeds,
  sources,
  teams,
  fixed,
  onChange,
  disabled = false,
}: {
  seeds: (string | null)[];
  /** Beside each seed: why the team is there ("#3 overall"). */
  sources?: Record<string, string>;
  teams: { id: string; name: string }[];
  /** Seeds (by index) filled from elsewhere, shown as text: "Winner of Play-in P1-1". */
  fixed?: Record<number, string>;
  onChange: (seeds: (string | null)[]) => void;
  disabled?: boolean;
}) {
  const pick = (i: number, teamId: string | null) => {
    const next = [...seeds];
    const other = teamId ? next.indexOf(teamId) : -1;
    if (other !== -1 && other !== i) next[other] = next[i] ?? null;
    next[i] = teamId;
    onChange(next);
  };
  const move = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= seeds.length || fixed?.[i] !== undefined || fixed?.[j] !== undefined) return;
    const next = [...seeds];
    [next[i], next[j]] = [next[j] ?? null, next[i] ?? null];
    onChange(next);
  };

  return (
    <ol className="flex flex-col gap-1.5">
      {seeds.map((teamId, i) => (
        <li key={i} className="flex items-center gap-2">
          <span className="w-6 text-right text-sm text-muted-foreground tabular-nums">{i + 1}</span>
          {fixed?.[i] !== undefined ? (
            <span className="flex h-9 w-64 items-center text-sm text-muted-foreground">
              {fixed[i]}
              {teamId ? ` · ${teams.find((t) => t.id === teamId)?.name ?? ""}` : ""}
            </span>
          ) : (
            <Select
              value={teamId ?? EMPTY}
              onValueChange={(v) => pick(i, v === EMPTY ? null : v)}
              disabled={disabled}
            >
              <SelectTrigger className="w-64" aria-label={`Seed ${i + 1}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={EMPTY}>Empty</SelectItem>
                  {teams.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => move(i, -1)}
            disabled={
              disabled || i === 0 || fixed?.[i] !== undefined || fixed?.[i - 1] !== undefined
            }
            aria-label={`Move seed ${i + 1} up`}
          >
            <ArrowUp />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => move(i, 1)}
            disabled={
              disabled ||
              i === seeds.length - 1 ||
              fixed?.[i] !== undefined ||
              fixed?.[i + 1] !== undefined
            }
            aria-label={`Move seed ${i + 1} down`}
          >
            <ArrowDown />
          </Button>
          {teamId && sources?.[teamId] && (
            <span className="text-xs text-muted-foreground">{sources[teamId]}</span>
          )}
        </li>
      ))}
    </ol>
  );
}
