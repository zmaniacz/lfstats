// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { MetadataRoute } from "next";

// Cloudflare prepends its managed content-signals block to this in production.
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: "/scorecards/" } };
}
