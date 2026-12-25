// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

"use client";

import { isChristmasLightsSeason } from "@/lib/christmas-lights";
import { useSyncExternalStore } from "react";

// Drawn on a 160x36 grid, shown at 3/4 size so the bulbs fit in the pages' 24px top padding.
const TILE_WIDTH = 120;
const TILE_HEIGHT = 27;
// Enough tiles to span a 5120px-wide display; the container clips the rest.
const TILE_COUNT = 43;

// Literal colours: these are the colours of the bulbs, not part of the theme.
const BULBS = [
  { x: 20, y: 7, tilt: 8, lit: "#ff3b3b", unlit: "#8f1d1d", delay: "0s" },
  { x: 60, y: 12, tilt: 3, lit: "#2fd15a", unlit: "#17662d", delay: "-1.3s" },
  { x: 100, y: 12, tilt: -3, lit: "#ffc52e", unlit: "#8a6510", delay: "-0.6s" },
  { x: 140, y: 7, tilt: -8, lit: "#3d9bff", unlit: "#1c4a80", delay: "-1.9s" },
];

const BULB_PATH = "M-3 4 C-7 9 -5 16 0 19 C5 16 7 9 3 4 Z";

// Re-check when the tab is shown again, so one left open past midnight catches up.
function subscribe(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

/**
 * A string of lights hanging from the bottom edge of the site header, December 15–31. The date is
 * the visitor's own, so the server always renders nothing and the lights appear on hydration.
 */
export function ChristmasLights() {
  const inSeason = useSyncExternalStore(
    subscribe,
    () => isChristmasLightsSeason(new Date()),
    () => false,
  );
  if (!inSeason) return null;

  return (
    <div
      aria-hidden="true"
      data-christmas-lights
      className="pointer-events-none absolute inset-x-0 top-full flex overflow-hidden print:hidden"
    >
      {Array.from({ length: TILE_COUNT }, (_, tile) => (
        <svg
          key={tile}
          width={TILE_WIDTH}
          height={TILE_HEIGHT}
          viewBox="0 0 160 36"
          className="shrink-0"
        >
          <path d="M0 0 Q80 26 160 0" fill="none" stroke="#2f6b45" strokeWidth={2} />
          {BULBS.map((bulb) => (
            <g key={bulb.x} transform={`translate(${bulb.x} ${bulb.y}) rotate(${bulb.tilt})`}>
              <path d={BULB_PATH} fill={bulb.unlit} />
              <g
                className="animate-pulse motion-reduce:animate-none"
                style={{ animationDelay: bulb.delay, animationDuration: "2.6s" }}
              >
                <circle cy={11} r={11} fill={bulb.lit} opacity={0.2} />
                <path d={BULB_PATH} fill={bulb.lit} />
                <ellipse cx={-1.8} cy={9} rx={1} ry={2.5} fill="#fff" opacity={0.7} />
              </g>
              <rect x={-3} y={-1} width={6} height={6} rx={1} fill="#2f6b45" />
            </g>
          ))}
        </svg>
      ))}
    </div>
  );
}
