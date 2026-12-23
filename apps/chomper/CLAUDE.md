# apps/chomper — TDF Ingestion

Parses TDF files, simulates the game, and inserts the result. Read
[docs/chomper-design.md](../../docs/chomper-design.md) before changing parsing, simulation or
ingest; it also covers the CLIs and the test suite.

## Conventions

- **No inline SQL and no Drizzle calls here.** Queries are named exports in
  `packages/db/src/queries/chomper.ts`.
- **Shared types live in `src/types.ts`**, and Laserball's in `src/laserball/types.ts`. A type used
  by only one module can stay in that module.
- **Use Drizzle's inferred types** (`typeof table.$inferInsert` / `$inferSelect`), not hand-written
  insert or select types.
- **Bulk insert with the array form** for high-volume tables. Never loop single inserts.
- **Prefer `unknown` to `any`**, and narrow explicitly when parsing raw TDF fields.
- **Use discriminated unions** for fields like `deactivationCause` rather than bare strings.

## Checks

- `pnpm --filter chomper typecheck`
- `pnpm --filter chomper test` — runs the corpus tests described in chomper-design.md
