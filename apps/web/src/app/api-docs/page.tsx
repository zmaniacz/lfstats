// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2015 Russell Lewis

import type { Metadata } from "next";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import ReactMarkdown from "react-markdown";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";

export const metadata: Metadata = { title: "API Documentation" };

// docs/API.md is the single source of truth. The server's cwd is apps/web in both `next dev`
// and the standalone build (server.js chdirs to its own folder), and next.config.ts's
// outputFileTracingIncludes copies the file into the standalone output.
const API_DOC_PATH = join(process.cwd(), "../../docs/API.md");

export default async function ApiDocsPage() {
  const markdown = await readFile(API_DOC_PATH, "utf8");

  return (
    <div className="p-6">
      {/* rehype-slug produces GitHub-style heading ids, so the doc's #anchor links resolve. */}
      <article className="prose prose-sm dark:prose-invert max-w-4xl prose-headings:scroll-mt-20 prose-pre:bg-muted prose-pre:text-foreground prose-table:text-xs prose-code:before:content-none prose-code:after:content-none">
        <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSlug]}>
          {markdown}
        </ReactMarkdown>
      </article>
    </div>
  );
}
