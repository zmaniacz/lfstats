// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type {
  BracketAdminResult,
  BracketView,
  BracketViewPosition,
  BracketViewSide,
  SeedSuggestionResult,
} from "@lfstats/db";
import { Bracket } from "@/components/competitions/Bracket";
import { SeedList } from "@/components/admin/brackets/SeedList";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

type Act = () => Promise<BracketAdminResult>;

/**
 * The bracket editor (Brackets_Spec.md, "Editor"): the bracket as the public sees it, then its
 * seeds, its positions with decisions and tiebreaks, and publish / delete.
 */
export function BracketEditor({
  view,
  competitionSlug,
  roundId,
  seeds: savedSeeds,
  fixedSeeds,
  seedsLocked,
  played,
  decided,
  teams,
  actions,
}: {
  view: BracketView;
  competitionSlug: string;
  roundId: string;
  seeds: (string | null)[];
  /** Seeds (by index) filled by a play-in: their label. */
  fixedSeeds: Record<number, string>;
  seedsLocked: boolean;
  played: boolean;
  /** A position has an admin decision. */
  decided: boolean;
  teams: { id: string; name: string }[];
  actions: {
    setSeeds: (seeds: (string | null)[]) => Promise<BracketAdminResult>;
    suggestSeeds: () => Promise<SeedSuggestionResult>;
    lockSeeds: Act;
    unlockSeeds: Act;
    setPublished: (published: boolean) => Promise<BracketAdminResult>;
    decide: (
      positionId: string,
      teamId: string | null,
      reason: string | null,
    ) => Promise<BracketAdminResult>;
    addTiebreak: (positionId: string) => Promise<BracketAdminResult>;
    deleteBracket: Act;
  };
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  /** Runs an action, showing its error; true when it worked. */
  async function run(act: Act): Promise<boolean> {
    setPending(true);
    setError(null);
    try {
      const r = await act();
      if (!r.ok) setError(r.error);
      return r.ok;
    } finally {
      setPending(false);
    }
  }

  const matchHref = (matchId: string) =>
    `/admin/competitions/${competitionSlug}/rounds/${roundId}/matches/${matchId}`;
  const conflicts = view.positions.filter((p) => p.status === "conflict");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-4">
        <Field orientation="horizontal" className="w-auto">
          <Switch
            id="published"
            checked={view.published}
            disabled={pending}
            onCheckedChange={(v) => run(() => actions.setPublished(v))}
          />
          <FieldLabel htmlFor="published">Published on the Finals tab</FieldLabel>
        </Field>
        <Button asChild variant="outline" size="sm">
          <Link href={`/standings?competition=${competitionSlug}&tab=finals`}>
            View public page
          </Link>
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="destructive" size="sm" className="ml-auto" disabled={pending}>
              Delete bracket
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {view.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                Its matches go with it, and any seeds it fills in another bracket become empty. This
                is refused while any match has games.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={async () => {
                  if (await run(actions.deleteBracket)) {
                    router.push(`/admin/competitions/${competitionSlug}/brackets`);
                  }
                }}
              >
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertTitle>That didn&apos;t work</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {conflicts.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>
            {conflicts.length} match{conflicts.length === 1 ? " disagrees" : "es disagree"} with the
            bracket
          </AlertTitle>
          <AlertDescription>
            <p>
              These matches have games, but an earlier result changed after they were played, so
              their teams are no longer the ones the bracket sends there. Remove their games to let
              the bracket fill them again, or restore the earlier result.
            </p>
            <ul className="mt-1 list-disc pl-5">
              {conflicts.map((p) => (
                <li key={p.id}>
                  {p.matchId ? (
                    <Link href={matchHref(p.matchId)} className="underline">
                      {p.code} · {p.label}
                    </Link>
                  ) : (
                    `${p.code} · ${p.label}`
                  )}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <Bracket bracket={view} competitionSlug={competitionSlug} showTitle showUnplayedReset />

      <SeedsCard
        // A save, or another admin's, replaces the list being edited.
        key={savedSeeds.join("|")}
        savedSeeds={savedSeeds}
        fixed={fixedSeeds}
        teams={teams}
        locked={seedsLocked}
        played={played}
        decided={decided}
        pending={pending}
        run={run}
        actions={actions}
      />

      <Card>
        <CardHeader>
          <CardTitle>Matches</CardTitle>
          <CardDescription>
            Games are assigned to these matches on their match pages, as for any other match. Decide
            a winner only when a match can&apos;t settle it; a tiebreak adds a one-game match after
            a level one.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Match</TableHead>
                <TableHead>Teams</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.positions
                .filter((p) => p.matchId || p.status !== "not_needed")
                .sort((a, b) => (a.matchNumber ?? 1e9) - (b.matchNumber ?? 1e9))
                .map((p) => (
                  <PositionRow
                    key={p.id}
                    position={p}
                    view={view}
                    matchHref={matchHref}
                    pending={pending}
                    error={error}
                    run={run}
                    actions={actions}
                  />
                ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function SeedsCard({
  savedSeeds,
  fixed,
  teams,
  locked,
  played,
  decided,
  pending,
  run,
  actions,
}: {
  savedSeeds: (string | null)[];
  fixed: Record<number, string>;
  teams: { id: string; name: string }[];
  locked: boolean;
  played: boolean;
  /** A match has been decided by hand, which pins its teams until the decision is cleared. */
  decided: boolean;
  pending: boolean;
  run: (act: Act) => Promise<boolean>;
  actions: {
    setSeeds: (seeds: (string | null)[]) => Promise<BracketAdminResult>;
    suggestSeeds: () => Promise<SeedSuggestionResult>;
    lockSeeds: Act;
    unlockSeeds: Act;
  };
}) {
  const [seeds, setSeeds] = useState(savedSeeds);
  const [sources, setSources] = useState<Record<string, string>>({});
  const [warnings, setWarnings] = useState<string[]>([]);
  const dirty = seeds.some((s, i) => s !== savedSeeds[i]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Seeds
          {locked && <Badge variant="secondary">Locked</Badge>}
        </CardTitle>
        <CardDescription>
          {locked
            ? played
              ? "Locked: games have been played."
              : "Locked. Unlock to change them; they lock again on their own once a game is assigned."
            : decided
              ? "A match has been decided by hand. Clear the decision to change the seeds."
              : "Change a seed, then save. The first matches update straight away."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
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
        <SeedList
          seeds={seeds}
          sources={sources}
          teams={teams}
          fixed={fixed}
          onChange={setSeeds}
          disabled={locked || decided || pending}
        />
        <div className="flex flex-wrap gap-2">
          {!locked && (
            <>
              <Button
                size="sm"
                disabled={!dirty || decided || pending}
                // Play-in seeds aren't picked, so they go back as empty.
                onClick={() =>
                  run(() => actions.setSeeds(seeds.map((s, i) => (fixed[i] ? null : s))))
                }
              >
                Save seeds
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={decided || pending}
                onClick={async () => {
                  const r = await actions.suggestSeeds();
                  if (!r.ok) return;
                  // Teams fill the picked seeds in order; play-in seeds keep their place.
                  const queue = r.seeds.map((s) => s.teamId);
                  setSeeds(savedSeeds.map((s, i) => (fixed[i] ? s : (queue.shift() ?? null))));
                  setSources(Object.fromEntries(r.seeds.map((s) => [s.teamId, s.source])));
                  setWarnings(r.warnings);
                }}
              >
                Refresh from standings
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={dirty || pending}
                onClick={() => run(actions.lockSeeds)}
              >
                Lock seeds
              </Button>
            </>
          )}
          {locked && !played && (
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => run(actions.unlockSeeds)}
            >
              Unlock seeds
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

const STATUS: Record<BracketViewPosition["status"], string> = {
  waiting: "Waiting",
  ready: "Ready",
  in_progress: "In progress",
  decided: "Decided",
  walkover: "Bye",
  not_needed: "Not needed",
  conflict: "Conflict",
};

function sideName(side: BracketViewSide, view: BracketView): string {
  if (side.kind === "bye") return "Bye";
  if (side.kind === "pending") return side.description;
  return view.teams[side.teamId]?.name ?? "Unknown team";
}

function PositionRow({
  position: p,
  view,
  matchHref,
  pending,
  error,
  run,
  actions,
}: {
  position: BracketViewPosition;
  view: BracketView;
  matchHref: (matchId: string) => string;
  pending: boolean;
  error: string | null;
  run: (act: Act) => Promise<boolean>;
  actions: {
    decide: (
      positionId: string,
      teamId: string | null,
      reason: string | null,
    ) => Promise<BracketAdminResult>;
    addTiebreak: (positionId: string) => Promise<BracketAdminResult>;
  };
}) {
  const bothKnown = p.side1.kind === "team" && p.side2.kind === "team";
  return (
    <TableRow>
      <TableCell>
        <div className="font-medium">
          {p.code}
          {p.matchNumber !== null && (
            <span className="text-muted-foreground"> · Match {p.matchNumber}</span>
          )}
        </div>
        <div className="text-xs text-muted-foreground">{p.label}</div>
      </TableCell>
      {/* Long "Winner of …" names wrap, so the actions column stays inside the card. */}
      <TableCell className="whitespace-normal">
        <div className={p.side1.kind === "team" && p.side1.won ? "font-semibold" : undefined}>
          {sideName(p.side1, view)}
        </div>
        <div className={p.side2.kind === "team" && p.side2.won ? "font-semibold" : undefined}>
          {sideName(p.side2, view)}
        </div>
      </TableCell>
      <TableCell className="whitespace-normal">
        {p.drawn ? "Tied" : STATUS[p.status]}
        {p.decidedByAdmin && (
          <div className="text-xs text-muted-foreground">By decision: {p.decidedReason}</div>
        )}
        {p.legs.length > 1 && (
          <div className="text-xs text-muted-foreground">{p.legs.length - 1} tiebreak</div>
        )}
      </TableCell>
      <TableCell>
        <div className="flex justify-end gap-2">
          {/* The match links come last, so they line up down the column. */}
          {p.drawn && (
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => run(() => actions.addTiebreak(p.id))}
            >
              Add tiebreak
            </Button>
          )}
          {p.decidedByAdmin ? (
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => run(() => actions.decide(p.id, null, null))}
            >
              Clear decision
            </Button>
          ) : (
            bothKnown && (
              <DecideDialog
                position={p}
                view={view}
                pending={pending}
                error={error}
                run={run}
                decide={actions.decide}
              />
            )
          )}
          {p.legs.map((l) => (
            <Button key={l.matchId} asChild variant="outline" size="sm">
              <Link href={matchHref(l.matchId)}>{l.leg > 1 ? "Tiebreak" : "Open match"}</Link>
            </Button>
          ))}
        </div>
      </TableCell>
    </TableRow>
  );
}

function DecideDialog({
  position: p,
  view,
  pending,
  error,
  run,
  decide,
}: {
  position: BracketViewPosition;
  view: BracketView;
  pending: boolean;
  error: string | null;
  run: (act: Act) => Promise<boolean>;
  decide: (
    positionId: string,
    teamId: string | null,
    reason: string | null,
  ) => Promise<BracketAdminResult>;
}) {
  const [open, setOpen] = useState(false);
  const [teamId, setTeamId] = useState("");
  const [reason, setReason] = useState("");
  const options = [p.side1, p.side2].filter(
    (s): s is Extract<BracketViewSide, { kind: "team" }> => s.kind === "team",
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost" disabled={pending}>
          Decide winner
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Decide {p.code} · {p.label}
          </DialogTitle>
          <DialogDescription>
            The team you pick advances whatever the match result says. The reason is shown on the
            public bracket.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel>Advances</FieldLabel>
            <ToggleGroup type="single" variant="outline" value={teamId} onValueChange={setTeamId}>
              {options.map((s) => (
                <ToggleGroupItem key={s.teamId} value={s.teamId}>
                  {view.teams[s.teamId]?.name ?? "Unknown team"}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
          <Field>
            <FieldLabel htmlFor={`reason-${p.id}`}>Reason</FieldLabel>
            <Textarea
              id={`reason-${p.id}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Both games tied; decided by coin toss."
            />
          </Field>
        </FieldGroup>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button
            disabled={!teamId || !reason.trim() || pending}
            onClick={async () => {
              if (await run(() => decide(p.id, teamId, reason))) setOpen(false);
            }}
          >
            Record decision
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
