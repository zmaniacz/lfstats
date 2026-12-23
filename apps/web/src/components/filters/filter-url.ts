// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import {
  applyMemoryPatch,
  FILTER_MEMORY_COOKIE,
  parseFilterMemory,
  type FilterMemory,
  type FilterMemoryPatch,
} from "@/lib/filter-state";
import { MVP_MODEL_COOKIE } from "@/lib/mvp-model-params";

/** Client-side read of the remembered last hub view. */
export function readFilterMemoryCookie(): FilterMemory {
  const match = document.cookie.match(new RegExp(`(?:^|; )${FILTER_MEMORY_COOKIE}=([^;]*)`));
  if (!match) return parseFilterMemory(null);
  try {
    return parseFilterMemory(decodeURIComponent(match[1]!));
  } catch {
    return parseFilterMemory(null);
  }
}

/** Records a hub view (1y). Only <RememberFilters> should call this. */
export function rememberFilters(patch: FilterMemoryPatch): void {
  const value = JSON.stringify(applyMemoryPatch(readFilterMemoryCookie(), patch));
  document.cookie = `${FILTER_MEMORY_COOKIE}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`;
}

/**
 * Remembers the selected MVP model (1y), or forgets the choice when `version` is null — the
 * default model is never stored, so a cleared cookie always means the official figures.
 */
export function writeMvpModelCookie(version: string | null): void {
  document.cookie =
    version === null
      ? `${MVP_MODEL_COOKIE}=; path=/; max-age=0; samesite=lax`
      : `${MVP_MODEL_COOKIE}=${encodeURIComponent(version)}; path=/; max-age=31536000; samesite=lax`;
}
