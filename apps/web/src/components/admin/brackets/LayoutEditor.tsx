// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  validateBracket,
  type BracketPosition,
  type BracketSection,
  type SlotSource,
} from "@lfstats/db/lib/bracket";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type Result = { ok: true } | { ok: false; error: string };

const SECTIONS: { value: BracketSection; label: string }[] = [
  { value: "play_in", label: "Play-in" },
  { value: "winners", label: "Winners" },
  { value: "losers", label: "Losers" },
  { value: "grand_final", label: "Grand final" },
  { value: "third_place", label: "Third place" },
  { value: "placement", label: "Placement" },
];

const NO_RESET = "always";
const DEFAULT_GAMES = "default";

/** A slot source as a Select value: "seed:3", "winner:<id>", "loser:<id>" or "bye". */
function encode(s: SlotSource): string {
  switch (s.kind) {
    case "seed":
      return `seed:${s.seed}`;
    case "winner":
    case "loser":
      return `${s.kind}:${s.positionId}`;
    case "bye":
      return "bye";
  }
}

function decode(v: string): SlotSource {
  const [kind, rest] = [v.slice(0, v.indexOf(":")), v.slice(v.indexOf(":") + 1)];
  if (kind === "seed") return { kind: "seed", seed: Number(rest) };
  if (kind === "winner" || kind === "loser") return { kind, positionId: rest };
  return { kind: "bye" };
}

/** Replaces references to a removed position with byes. */
function dropReferences(positions: BracketPosition[], id: string): BracketPosition[] {
  const fix = (s: SlotSource): SlotSource =>
    (s.kind === "winner" || s.kind === "loser") && s.positionId === id ? { kind: "bye" } : s;
  return positions.map((p) => ({
    ...p,
    slot1: fix(p.slot1),
    slot2: fix(p.slot2),
    ...(p.conditionPositionId === id ? { condition: "always", conditionPositionId: null } : {}),
  }));
}

/**
 * Custom editing (Brackets_Spec.md, "The bracket editor"): every position as a table row, with
 * where each slot's team comes from. Checked as you type; saved in one go, which is only allowed
 * while no match in the bracket has a game. Saving makes the bracket a custom one.
 */
export function LayoutEditor({
  positions: saved,
  seedCount,
  played,
  save,
}: {
  positions: BracketPosition[];
  seedCount: number;
  played: boolean;
  save: (positions: BracketPosition[]) => Promise<Result>;
}) {
  const [positions, setPositions] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [nextId, setNextId] = useState(1);

  const problems = validateBracket(positions, seedCount);
  const dirty = JSON.stringify(positions) !== JSON.stringify(saved);

  const update = (id: string, change: Partial<BracketPosition>) =>
    setPositions((list) => list.map((p) => (p.id === id ? { ...p, ...change } : p)));

  function add() {
    const id = `new-${nextId}`;
    setNextId((n) => n + 1);
    const column =
      Math.max(0, ...positions.filter((p) => p.section === "winners").map((p) => p.column)) + 1;
    setPositions((list) => [
      ...list,
      {
        id,
        code: `W${column}-1`,
        section: "winners",
        column,
        row: 1,
        label: null,
        slot1: { kind: "bye" },
        slot2: { kind: "bye" },
        condition: "always",
        conditionPositionId: null,
        loserPlacement: null,
        gamesPerMatch: null,
        decidedTeamId: null,
        decidedReason: null,
      },
    ]);
  }

  async function handleSave() {
    setPending(true);
    setError(null);
    try {
      const r = await save(positions);
      if (!r.ok) setError(r.error);
    } finally {
      setPending(false);
    }
  }

  const sourceOptions = (self: string) => [
    ...Array.from({ length: seedCount }, (_, i) => ({
      value: `seed:${i + 1}`,
      label: `Seed ${i + 1}`,
    })),
    ...positions
      .filter((p) => p.id !== self)
      .flatMap((p) => [
        { value: `winner:${p.id}`, label: `Winner of ${p.code}` },
        { value: `loser:${p.id}`, label: `Loser of ${p.code}` },
      ]),
    { value: "bye", label: "Bye" },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Layout</CardTitle>
        <CardDescription>
          {played
            ? "A match in this bracket has games, so its layout is fixed."
            : "Where each match's teams come from. Column and row place a match in the drawing; a loser placement is where a team knocked out there finishes."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Code</TableHead>
              <TableHead>Section</TableHead>
              <TableHead>Col</TableHead>
              <TableHead>Row</TableHead>
              <TableHead>Label</TableHead>
              <TableHead>Slot 1</TableHead>
              <TableHead>Slot 2</TableHead>
              <TableHead>Played if</TableHead>
              <TableHead>Loser finishes</TableHead>
              <TableHead>Games</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {positions.map((p) => (
              <TableRow key={p.id}>
                <TableCell>
                  <Input
                    value={p.code}
                    onChange={(e) => update(p.id, { code: e.target.value.trim() })}
                    disabled={played}
                    className="w-20"
                    aria-label="Code"
                  />
                </TableCell>
                <TableCell>
                  <Select
                    value={p.section}
                    onValueChange={(v) => update(p.id, { section: v as BracketSection })}
                    disabled={played}
                  >
                    <SelectTrigger className="w-32" aria-label={`${p.code} section`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {SECTIONS.map((s) => (
                          <SelectItem key={s.value} value={s.value}>
                            {s.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell>
                  <NumberInput
                    value={p.column}
                    onChange={(n) => n !== null && n >= 1 && update(p.id, { column: n })}
                    disabled={played}
                    label={`${p.code} column`}
                  />
                </TableCell>
                <TableCell>
                  <NumberInput
                    value={p.row}
                    onChange={(n) => n !== null && n >= 1 && update(p.id, { row: n })}
                    disabled={played}
                    label={`${p.code} row`}
                  />
                </TableCell>
                <TableCell>
                  <Input
                    value={p.label ?? ""}
                    placeholder="Default"
                    onChange={(e) => update(p.id, { label: e.target.value || null })}
                    disabled={played}
                    className="w-36"
                    aria-label={`${p.code} label`}
                  />
                </TableCell>
                {(["slot1", "slot2"] as const).map((slot) => (
                  <TableCell key={slot}>
                    <Select
                      value={encode(p[slot])}
                      onValueChange={(v) => update(p.id, { [slot]: decode(v) })}
                      disabled={played}
                    >
                      <SelectTrigger className="w-40" aria-label={`${p.code} ${slot}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {sourceOptions(p.id).map((o) => (
                            <SelectItem key={o.value} value={o.value}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </TableCell>
                ))}
                <TableCell>
                  <Select
                    value={p.condition === "reset" ? (p.conditionPositionId ?? NO_RESET) : NO_RESET}
                    onValueChange={(v) =>
                      update(
                        p.id,
                        v === NO_RESET
                          ? { condition: "always", conditionPositionId: null }
                          : { condition: "reset", conditionPositionId: v },
                      )
                    }
                    disabled={played}
                  >
                    <SelectTrigger className="w-40" aria-label={`${p.code} condition`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value={NO_RESET}>Always</SelectItem>
                        {positions
                          .filter((o) => o.id !== p.id)
                          .map((o) => (
                            <SelectItem key={o.id} value={o.id}>
                              {`Reset of ${o.code}`}
                            </SelectItem>
                          ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell>
                  <NumberInput
                    value={p.loserPlacement}
                    onChange={(n) =>
                      update(p.id, { loserPlacement: n !== null && n >= 1 ? n : null })
                    }
                    disabled={played}
                    label={`${p.code} loser placement`}
                    placeholder="—"
                  />
                </TableCell>
                <TableCell>
                  <Select
                    value={p.gamesPerMatch === null ? DEFAULT_GAMES : String(p.gamesPerMatch)}
                    onValueChange={(v) =>
                      update(p.id, { gamesPerMatch: v === DEFAULT_GAMES ? null : Number(v) })
                    }
                    disabled={played}
                  >
                    <SelectTrigger className="w-28" aria-label={`${p.code} games per match`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value={DEFAULT_GAMES}>Bracket&apos;s</SelectItem>
                        <SelectItem value="2">2</SelectItem>
                        <SelectItem value="1">1</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={played}
                    onClick={() =>
                      setPositions((list) =>
                        dropReferences(
                          list.filter((o) => o.id !== p.id),
                          p.id,
                        ),
                      )
                    }
                    aria-label={`Remove ${p.code}`}
                  >
                    <Trash2 />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {!played && dirty && problems.length > 0 && (
          <Alert variant="destructive">
            <AlertTitle>Not saved until fixed</AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-4">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </CardContent>
      {!played && (
        <CardFooter className="flex gap-2">
          <Button type="button" variant="outline" onClick={add}>
            <Plus data-icon="inline-start" />
            Add match
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => setPositions(saved)}
            disabled={!dirty || pending}
          >
            Undo changes
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={!dirty || problems.length > 0 || pending}
          >
            {pending ? "Saving…" : "Save layout"}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

function NumberInput({
  value,
  onChange,
  disabled,
  label,
  placeholder,
}: {
  value: number | null;
  onChange: (n: number | null) => void;
  disabled: boolean;
  label: string;
  placeholder?: string;
}) {
  // What's typed, while it's being typed: the box can be emptied to type a new number even
  // where empty isn't a valid value. Leaving the box shows the saved value again.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      type="number"
      min={1}
      value={draft ?? value ?? ""}
      placeholder={placeholder}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Math.floor(Number(e.target.value));
        onChange(e.target.value === "" || !Number.isFinite(n) ? null : n);
      }}
      onBlur={() => setDraft(null)}
      disabled={disabled}
      className="w-16"
      aria-label={label}
    />
  );
}
