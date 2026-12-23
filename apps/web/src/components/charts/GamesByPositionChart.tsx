// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { formatPct } from "@/lib/format";
import { POSITIONS } from "@/lib/positions";
import { Pie, PieChart } from "recharts";

export type GamesByPositionItem = {
  position: number;
  games: number;
};

type Props = {
  data: GamesByPositionItem[];
};

// Same position colors as PlayerStatLineChart, so a position reads the same across the page.
const POSITION_COLORS: Readonly<Record<number, string>> = {
  1: "var(--position-commander)",
  2: "var(--position-heavy)",
  3: "var(--position-scout)",
  4: "var(--position-ammo)",
  5: "var(--position-medic)",
};

export function GamesByPositionChart({ data }: Props) {
  const total = data.reduce((sum, d) => sum + d.games, 0);
  if (total === 0) {
    return <p className="text-sm text-muted-foreground">No game data available.</p>;
  }

  const slices = data.map((d) => {
    const color = POSITION_COLORS[d.position] ?? "var(--muted-foreground)";
    return {
      name: `pos${d.position}`,
      label: POSITIONS[d.position]?.label ?? `Position ${d.position}`,
      games: d.games,
      color,
      fill: color,
    };
  });
  const chartConfig: ChartConfig = Object.fromEntries(
    slices.map((s) => [s.name, { label: s.label, color: s.color }]),
  );
  // The gap between slices would draw as a stray radius line on a full circle.
  const hasGap = slices.filter((s) => s.games > 0).length > 1;

  return (
    <div className="@container">
      <div className="flex flex-col items-center gap-4 @md:h-80 @md:flex-row @md:gap-6">
        <ChartContainer
          config={chartConfig}
          className="aspect-auto h-44 w-full @md:h-full @md:w-auto @md:flex-1"
        >
          <PieChart>
            <Pie
              data={slices}
              dataKey="games"
              nameKey="name"
              outerRadius="95%"
              startAngle={90}
              endAngle={-270}
              stroke="var(--card)"
              strokeWidth={hasGap ? 2 : 0}
              isAnimationActive={false}
            />
            <ChartTooltip content={<ChartTooltipContent hideLabel nameKey="name" />} />
          </PieChart>
        </ChartContainer>
        <table className="text-sm">
          <thead className="sr-only">
            <tr>
              <th scope="col">Position</th>
              <th scope="col">Games</th>
              <th scope="col">Share</th>
            </tr>
          </thead>
          <tbody>
            {slices.map((s) => (
              <tr key={s.name}>
                <th scope="row" className="py-1 pr-4 text-left font-normal">
                  <span className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="size-2.5 shrink-0 rounded-xs"
                      style={{ backgroundColor: s.color }}
                    />
                    {s.label}
                  </span>
                </th>
                <td className="py-1 pr-4 text-right font-medium tabular-nums">
                  {s.games.toLocaleString()}
                </td>
                <td className="py-1 text-right text-muted-foreground tabular-nums">
                  {formatPct(s.games / total)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
