// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { BracketView, SeedSuggestionResult } from "@lfstats/db";
import { Bracket } from "@/components/competitions/Bracket";
import { SeedList } from "@/components/admin/brackets/SeedList";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { BracketTemplateInput } from "@/app/admin/competitions/[slug]/brackets/actions";

type Rule = "standings" | "pool_winners_first" | "manual";
const WHOLE = "__whole";

type CreateInput = {
  name: string;
  roundId: string;
  template: BracketTemplateInput;
  gamesPerMatch: number;
  seedingRule: Rule;
  seedingRoundId: string | null;
  seedTeamIds: (string | null)[];
};

/**
 * The new-bracket wizard (Brackets_Spec.md, "New bracket wizard") on one page: round, format and
 * options, seeds from standings (editable), a live preview, then create.
 */
export function NewBracketWizard({
  competitionSlug,
  teams,
  bracketRounds,
  seedingRounds,
  suggestSeeds,
  preview,
  create,
}: {
  competitionSlug: string;
  teams: { id: string; name: string }[];
  bracketRounds: { id: string; name: string }[];
  seedingRounds: { id: string; name: string; hasPools: boolean }[];
  suggestSeeds: (rule: Rule, roundId: string | null) => Promise<SeedSuggestionResult>;
  preview: (
    name: string,
    template: BracketTemplateInput,
    seeds: (string | null)[],
  ) => Promise<{ ok: true; view: BracketView } | { ok: false; error: string }>;
  create: (
    input: CreateInput,
  ) => Promise<{ ok: true; bracketId: string } | { ok: false; error: string }>;
}) {
  const router = useRouter();
  const [name, setName] = useState("Championship");
  const [roundId, setRoundId] = useState(bracketRounds[0]?.id ?? "new");
  const [format, setFormat] = useState<"double_elim" | "single_elim">("double_elim");
  const [size, setSize] = useState(Math.min(8, Math.max(2, teams.length)));
  const [grandFinal, setGrandFinal] = useState<"reset" | "single">("reset");
  const [thirdPlace, setThirdPlace] = useState(false);
  const [gamesPerMatch, setGamesPerMatch] = useState(2);
  const [rule, setRule] = useState<Rule>("standings");
  const [seedingRoundId, setSeedingRoundId] = useState<string | null>(null);

  const [suggested, setSuggested] = useState<{ teamId: string; source: string }[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [view, setView] = useState<BracketView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const poolRounds = seedingRounds.filter((r) => r.hasPools);
  const template = useMemo<BracketTemplateInput>(
    () => ({ format, size, grandFinal, thirdPlace }),
    [format, size, grandFinal, thirdPlace],
  );

  // Seeds follow the seeding rule: fetched again whenever it changes.
  useEffect(() => {
    let live = true;
    suggestSeeds(rule, seedingRoundId).then((r) => {
      if (!live) return;
      if (!r.ok) {
        setError(r.error);
        setSuggested([]);
        setWarnings([]);
        return;
      }
      setError(null);
      setSuggested(r.seeds.map((s) => ({ teamId: s.teamId, source: s.source })));
      setWarnings(r.warnings);
    });
    return () => {
      live = false;
    };
  }, [rule, seedingRoundId, suggestSeeds]);

  // The seeds follow the suggestion until edited; a new suggestion or size starts again.
  const suggestedSeeds = useMemo(
    () =>
      Array.from({ length: size }, (_, i) =>
        rule === "manual" ? null : (suggested[i]?.teamId ?? null),
      ),
    [suggested, size, rule],
  );
  const [edited, setEdited] = useState<{
    from: (string | null)[];
    seeds: (string | null)[];
  } | null>(null);
  const seeds = edited && edited.from === suggestedSeeds ? edited.seeds : suggestedSeeds;
  const setSeeds = (next: (string | null)[]) => setEdited({ from: suggestedSeeds, seeds: next });

  // The preview redraws shortly after anything changes.
  useEffect(() => {
    if (seeds.length !== size) return;
    let live = true;
    const t = setTimeout(() => {
      preview(name, template, seeds).then((r) => {
        if (!live) return;
        if (r.ok) setView(r.view);
        else setView(null);
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [name, template, seeds, size, preview]);

  const sources = Object.fromEntries(suggested.map((s) => [s.teamId, s.source]));

  async function handleCreate() {
    setCreating(true);
    setError(null);
    try {
      const r = await create({
        name,
        roundId,
        template,
        gamesPerMatch,
        seedingRule: rule,
        seedingRoundId: rule === "manual" ? null : seedingRoundId,
        seedTeamIds: seeds,
      });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      router.push(`/admin/competitions/${competitionSlug}/brackets/${r.bracketId}`);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Format</CardTitle>
          <CardDescription>
            Byes go to the top seeds. Matches are created in the round you pick.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="bracket-name">Name</FieldLabel>
              <Input
                id="bracket-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="max-w-xs"
              />
            </Field>
            <Field>
              <FieldLabel>Round</FieldLabel>
              <Select value={roundId} onValueChange={setRoundId}>
                <SelectTrigger className="max-w-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {bracketRounds.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.name}
                      </SelectItem>
                    ))}
                    <SelectItem value="new">Create a Finals round</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel>Format</FieldLabel>
              <ToggleGroup
                type="single"
                variant="outline"
                value={format}
                onValueChange={(v) => v && setFormat(v as typeof format)}
              >
                <ToggleGroupItem value="double_elim">Double elimination</ToggleGroupItem>
                <ToggleGroupItem value="single_elim">Single elimination</ToggleGroupItem>
              </ToggleGroup>
            </Field>
            <Field>
              <FieldLabel htmlFor="bracket-size">Teams</FieldLabel>
              <Input
                id="bracket-size"
                type="number"
                min={format === "double_elim" ? 3 : 2}
                max={Math.min(64, teams.length)}
                value={size}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value));
                  if (Number.isFinite(n)) setSize(Math.max(2, Math.min(64, teams.length, n)));
                }}
                className="w-24"
              />
            </Field>
            {format === "double_elim" ? (
              <Field>
                <FieldLabel>Grand final</FieldLabel>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  value={grandFinal}
                  onValueChange={(v) => v && setGrandFinal(v as typeof grandFinal)}
                >
                  <ToggleGroupItem value="reset">Reset if needed</ToggleGroupItem>
                  <ToggleGroupItem value="single">One match</ToggleGroupItem>
                </ToggleGroup>
                <FieldDescription>
                  With a reset, the losers-bracket team must beat the winners-bracket team twice.
                </FieldDescription>
              </Field>
            ) : (
              <Field orientation="horizontal">
                <Switch
                  id="third-place"
                  checked={thirdPlace}
                  onCheckedChange={setThirdPlace}
                  disabled={size < 4}
                />
                <FieldLabel htmlFor="third-place">Third-place match</FieldLabel>
              </Field>
            )}
            <Field>
              <FieldLabel>Games per match</FieldLabel>
              <ToggleGroup
                type="single"
                variant="outline"
                value={String(gamesPerMatch)}
                onValueChange={(v) => v && setGamesPerMatch(Number(v))}
              >
                <ToggleGroupItem value="2">2 (match total)</ToggleGroupItem>
                <ToggleGroupItem value="1">1</ToggleGroupItem>
              </ToggleGroup>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Seeds</CardTitle>
          <CardDescription>
            Filled from the standings. Pick a different team for any seed, or move it up or down;
            picking a team already seeded swaps the two.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <FieldGroup className="flex-row flex-wrap">
            <Field className="w-auto">
              <FieldLabel>Seed by</FieldLabel>
              <Select
                value={rule}
                onValueChange={(v) => {
                  const next = v as Rule;
                  setRule(next);
                  if (next === "pool_winners_first") setSeedingRoundId(poolRounds[0]?.id ?? null);
                }}
              >
                <SelectTrigger className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="standings">Standings</SelectItem>
                    {poolRounds.length > 0 && (
                      <SelectItem value="pool_winners_first">Pool winners first</SelectItem>
                    )}
                    <SelectItem value="manual">By hand</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            {rule !== "manual" && (
              <Field className="w-auto">
                <FieldLabel>From</FieldLabel>
                <Select
                  value={seedingRoundId ?? WHOLE}
                  onValueChange={(v) => setSeedingRoundId(v === WHOLE ? null : v)}
                >
                  <SelectTrigger className="w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {rule === "standings" && (
                        <SelectItem value={WHOLE}>The whole competition</SelectItem>
                      )}
                      {(rule === "standings" ? seedingRounds : poolRounds).map((r) => (
                        <SelectItem key={r.id} value={r.id}>
                          {r.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            )}
          </FieldGroup>
          {warnings.length > 0 && (
            <Alert>
              <AlertTitle>Check the seeds</AlertTitle>
              <AlertDescription>
                {warnings.map((w) => (
                  <p key={w}>{w}</p>
                ))}
              </AlertDescription>
            </Alert>
          )}
          <SeedList seeds={seeds} sources={sources} teams={teams} onChange={setSeeds} />
        </CardContent>
      </Card>

      {view && <Bracket bracket={view} competitionSlug={competitionSlug} showTitle />}

      {error && (
        <Alert variant="destructive">
          <AlertTitle>Can&apos;t create the bracket</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div>
        <Button onClick={handleCreate} disabled={creating || seeds.length !== size}>
          {creating ? "Creating…" : "Create bracket"}
        </Button>
        <p className="mt-2 text-sm text-muted-foreground">
          It starts unpublished: only admins see it until you publish it.
        </p>
      </div>
    </div>
  );
}
