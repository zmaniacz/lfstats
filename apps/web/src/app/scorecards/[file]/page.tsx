// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import { CopyLinkButton } from "@/components/CopyLinkButton";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { formatDateTime, formatGameName } from "@/lib/format";
import { isScorecardFile, scorecardExists, signScorecardUrl } from "@/lib/scorecards";
import { getPdfGameByPdfId } from "@lfstats/db";
import { ExternalLink, FileText } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { userAgent } from "next/server";
import { cache } from "react";

// There is deliberately no loading.tsx here: it would start the response with a 200 before
// notFound() runs, and a missing scorecard has to be a real 404.

type Props = { params: Promise<{ file: string }> };

const getGame = cache((file: string) => getPdfGameByPdfId(file.replace(/\.pdf$/, "")));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { file } = await params;
  const robots = { index: false, follow: false };
  if (!isScorecardFile(file)) return { robots };
  const game = await getGame(file);
  return {
    title: game
      ? `Scorecard: ${formatGameName(game.description, game.startTime)} – ${game.centerName}`
      : file,
    robots,
  };
}

export default async function ScorecardPage({ params }: Props) {
  const { file } = await params;
  if (!isScorecardFile(file) || !(await scorecardExists(file))) notFound();

  const [game, signedUrl, requestHeaders] = await Promise.all([
    getGame(file),
    signScorecardUrl(file),
    headers(),
  ]);
  // Phone browsers don't render a PDF in an iframe (Android shows nothing, older iOS only the
  // first page), so they get a button instead.
  const deviceType = userAgent({ headers: requestHeaders }).device.type;
  const canEmbed = deviceType !== "mobile" && deviceType !== "tablet";
  const rawHref = `/scorecards/${file}/raw`;

  return (
    <div className="flex h-[calc(100svh-var(--header-height))] flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
        <div className="min-w-0">
          <h1 className="truncate text-sm font-bold">
            {game ? (
              <Link href={`/games/${game.slug}`} className="hover:underline">
                {formatGameName(game.description, game.startTime)}
              </Link>
            ) : (
              file
            )}
          </h1>
          {game && (
            <p className="truncate text-xs text-muted-foreground">
              {game.centerName} · {formatDateTime(game.startTime)}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <CopyLinkButton url={`https://lfstats.com/scorecards/${file}`} />
          <Button asChild variant="outline" size="sm">
            <a href={rawHref} target="_blank" rel="noopener">
              <ExternalLink data-icon="inline-start" />
              Open PDF
            </a>
          </Button>
        </div>
      </div>

      {canEmbed ? (
        <iframe src={signedUrl} title={`Scorecard ${file}`} className="w-full flex-1 border-0" />
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FileText />
            </EmptyMedia>
            <EmptyTitle>View this scorecard</EmptyTitle>
            <EmptyDescription>
              Phone and tablet browsers can&apos;t show a PDF inside a page.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild size="lg">
              <a href={rawHref} target="_blank" rel="noopener">
                <ExternalLink data-icon="inline-start" />
                Open PDF
              </a>
            </Button>
          </EmptyContent>
        </Empty>
      )}
    </div>
  );
}
