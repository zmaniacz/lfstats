// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import Link from "next/link";
import { getCompetitionBySlug, listCompetitionBrackets, type BracketListItem } from "@lfstats/db";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

const getCompetition = cache(getCompetitionBySlug);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const comp = await getCompetition(slug);
  return { title: comp ? `Admin: ${comp.name} Brackets` : "Admin: Competition Not Found" };
}

const FORMAT_LABEL: Record<string, string> = {
  single_elim: "Single elimination",
  double_elim: "Double elimination",
  page: "Page playoff",
  stepladder: "Stepladder",
  custom: "Custom",
};

const STATUS_LABEL: Record<BracketListItem["status"], string> = {
  draft: "Draft",
  seeds_locked: "Seeds locked",
  in_progress: "In progress",
  complete: "Complete",
};

export default async function BracketsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const comp = await getCompetition(slug);
  if (!comp) notFound();
  const brackets = await listCompetitionBrackets(comp.id);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href={`/admin/competitions/${comp.slug}`}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← {comp.name}
        </Link>
        <h2 className="mt-1 text-xl font-semibold">Brackets</h2>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <CardTitle>Finals brackets</CardTitle>
            <CardDescription>
              Brackets advance teams through their matches as results come in. A competition with
              none shows its Challonge link on the Finals tab instead.
            </CardDescription>
          </div>
          <Button asChild size="sm">
            <Link href={`/admin/competitions/${comp.slug}/brackets/new`}>New bracket</Link>
          </Button>
        </CardHeader>
        <CardContent>
          {brackets.length === 0 ? (
            <p className="text-sm text-muted-foreground">No brackets yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Round</TableHead>
                  <TableHead>Format</TableHead>
                  <TableHead className="text-right">Teams</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Visibility</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {brackets.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell>
                      <Link
                        href={`/admin/competitions/${comp.slug}/brackets/${b.id}`}
                        className="font-medium hover:underline"
                      >
                        {b.name}
                      </Link>
                    </TableCell>
                    <TableCell>{b.roundName}</TableCell>
                    <TableCell>
                      {b.isPlayIn ? "Play-in" : (FORMAT_LABEL[b.format] ?? b.format)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{b.size}</TableCell>
                    <TableCell>
                      {STATUS_LABEL[b.status]}
                      {b.championTeamName && (
                        <span className="text-muted-foreground"> · {b.championTeamName}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={b.published ? "default" : "outline"}>
                        {b.published ? "Published" : "Unpublished"}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
