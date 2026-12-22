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
import type {
  BracketTemplateFormat,
  BracketTemplateInput,
} from "@/app/admin/competitions/[slug]/brackets/actions";

const FORMAT_HELP: Record<BracketTemplateFormat, string> = {
  double_elim: "Two losses and you're out. Byes go to the top seeds.",
  single_elim: "One loss and you're out. Byes go to the top seeds.",
  page: "Four teams. 1 v 2's winner goes to the grand final and its loser gets a second chance; 3 v 4's loser is out.",
  stepladder: "The two lowest seeds play; each winner meets the next seed up, until seed 1.",
  play_in: "A small bracket whose winners take seeds in another bracket.",
};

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
  feeds: { bracketId: string; seeds: number[] } | null;
};

/** An existing bracket a play-in can feed. */
type FeedTarget = {
  id: string;
  name: string;
  size: number;
  locked: boolean;
  /** The team in each seed, seed 1 first. */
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
  feedTargets,
  suggestSeeds,
  preview,
  create,
}: {
  competitionSlug: string;
  teams: { id: string; name: string }[];
  bracketRounds: { id: string; name: string }[];
  seedingRounds: { id: string; name: string; hasPools: boolean }[];
  feedTargets: FeedTarget[];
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
  const [format, setFormat] = useState<BracketTemplateFormat>("double_elim");
  const [slotsOut, setSlotsOut] = useState(1);
  const openTargets = feedTargets.filter((b) => !b.locked);
  const [feedBracketId, setFeedBracketId] = useState(openTargets[0]?.id ?? "");
  // Which seeds of the fed bracket the play-in's winners take: by default its lowest seeds.
  const feedTarget = openTargets.find((b) => b.id === feedBracketId) ?? null;
  const defaultFeedSeeds = feedTarget
    ? Array.from({ length: slotsOut }, (_, i) => feedTarget.size - slotsOut + 1 + i).filter(
        (n) => n >= 1,
      )
    : [];
  const [feedEdit, setFeedEdit] = useState<{ key: string; seeds: number[] } | null>(null);
  const feedKey = `${feedBracketId}|${slotsOut}`;
  const feedSeeds = feedEdit?.key === feedKey ? feedEdit.seeds : defaultFeedSeeds;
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
    () => ({ format, size: format === "page" ? 4 : size, grandFinal, thirdPlace, slotsOut }),
    [format, size, grandFinal, thirdPlace, slotsOut],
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

  // A play-in can't take a team the bracket it feeds keeps (the seeds it takes over are freed).
  // Kept as a string so the memo below only reruns when the set really changes.
  // Built from state and props alone so the React Compiler can keep the memo below.
  const fedTeamsKey = useMemo(() => {
    if (format !== "play_in") return "";
    const target = feedTargets.find((b) => b.id === feedBracketId && !b.locked);
    if (!target) return "";
    const freed =
      feedEdit?.key === `${feedBracketId}|${slotsOut}`
        ? feedEdit.seeds
        : Array.from({ length: slotsOut }, (_, i) => target.size - slotsOut + 1 + i);
    return keptTeamsKey(target.seedTeamIds, freed);
  }, [format, feedTargets, feedBracketId, feedEdit, slotsOut]);

  // The seeds follow the suggestion until edited; a new suggestion or size starts again.
  const suggestedSeeds = useMemo(() => {
    const fedTeams = new Set(fedTeamsKey.split(","));
    const pool = suggested.filter((s) => !fedTeams.has(s.teamId));
    return Array.from({ length: template.size }, (_, i) =>
      rule === "manual" ? null : (pool[i]?.teamId ?? null),
    );
  }, [suggested, template.size, rule, fedTeamsKey]);
  const [edited, setEdited] = useState<{
    from: (string | null)[];
    seeds: (string | null)[];
  } | null>(null);
  const seeds = edited && edited.from === suggestedSeeds ? edited.seeds : suggestedSeeds;
  const setSeeds = (next: (string | null)[]) => setEdited({ from: suggestedSeeds, seeds: next });

  // The preview redraws shortly after anything changes.
  useEffect(() => {
    if (seeds.length !== template.size) return;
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
  }, [name, template, seeds, preview]);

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
        feeds:
          format === "play_in" && feedTarget
            ? { bracketId: feedTarget.id, seeds: feedSeeds }
            : null,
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
                <ToggleGroupItem value="page">Page playoff</ToggleGroupItem>
                <ToggleGroupItem value="stepladder">Stepladder</ToggleGroupItem>
                <ToggleGroupItem value="play_in">Play-in</ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>{FORMAT_HELP[format]}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="bracket-size">Teams</FieldLabel>
              <Input
                id="bracket-size"
                type="number"
                min={format === "double_elim" || format === "stepladder" ? 3 : 2}
                max={Math.min(64, teams.length)}
                value={template.size}
                disabled={format === "page"}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value));
                  if (Number.isFinite(n)) setSize(Math.max(2, Math.min(64, teams.length, n)));
                }}
                className="max-w-24"
              />
            </Field>
            {format === "play_in" && (
              <>
                <Field>
                  <FieldLabel>Teams sent on</FieldLabel>
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    value={String(slotsOut)}
                    onValueChange={(v) => v && setSlotsOut(Number(v))}
                  >
                    {[1, 2, 4, 8].map((n) => (
                      <ToggleGroupItem key={n} value={String(n)} disabled={2 * n > template.size}>
                        {n}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </Field>
                {openTargets.length === 0 ? (
                  <FieldDescription>
                    Create the bracket it feeds first. A play-in takes over some of that
                    bracket&apos;s seeds, so its seeds must not be locked.
                  </FieldDescription>
                ) : (
                  <Field>
                    <FieldLabel>Winners become</FieldLabel>
                    <div className="flex flex-wrap items-center gap-2">
                      {feedSeeds.map((seed, i) => (
                        <Select
                          key={i}
                          value={String(seed)}
                          onValueChange={(v) => {
                            const next = [...feedSeeds];
                            next[i] = Number(v);
                            setFeedEdit({ key: feedKey, seeds: next });
                          }}
                        >
                          <SelectTrigger className="w-28" aria-label={`Winner ${i + 1} seed`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              {Array.from({ length: feedTarget?.size ?? 0 }, (_, n) => (
                                <SelectItem key={n + 1} value={String(n + 1)}>
                                  Seed {n + 1}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      ))}
                      <span className="text-sm text-muted-foreground">of</span>
                      <Select value={feedBracketId} onValueChange={setFeedBracketId}>
                        <SelectTrigger className="w-48">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {openTargets.map((b) => (
                              <SelectItem key={b.id} value={b.id}>
                                {b.name}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </div>
                    <FieldDescription>
                      In row order: the top match&apos;s winner takes the first seed. Whoever holds
                      those seeds now is replaced.
                    </FieldDescription>
                  </Field>
                )}
              </>
            )}
            {format === "page" ||
            format === "stepladder" ||
            format === "play_in" ? null : format === "double_elim" ? (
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

      {view && (
        <Bracket bracket={view} competitionSlug={competitionSlug} showTitle showUnplayedReset />
      )}

      {error && (
        <Alert variant="destructive">
          <AlertTitle>Can&apos;t create the bracket</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div>
        <Button
          onClick={handleCreate}
          disabled={
            creating ||
            seeds.length !== template.size ||
            (format === "play_in" && feedTarget === null)
          }
        >
          {creating ? "Creating…" : "Create bracket"}
        </Button>
        <p className="mt-2 text-sm text-muted-foreground">
          It starts unpublished: only admins see it until you publish it.
        </p>
      </div>
    </div>
  );
}

/** The teams a fed bracket keeps once a play-in takes over `freed` seeds, as a stable key. */
function keptTeamsKey(seedTeamIds: (string | null)[], freed: number[]): string {
  return seedTeamIds
    .filter((t, i): t is string => t !== null && !freed.includes(i + 1))
    .toSorted()
    .join(",");
}
