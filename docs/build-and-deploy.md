# lfstats Web App — Build & Deploy Reference

This document describes the architecture, configuration, and deployment process for the web app in this monorepo. It exists so that the mental model can be recovered without re-deriving it. Project-specific facts (package names, image names, domain) are concrete; host-specific facts (user names, paths) are abstract.

**The repo's main workflows are below.** This document covers the first in depth; the others are summarised under [Other Workflows](#other-workflows).

| Workflow             | Triggers on                                                                              | What it does                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `build-web.yml`      | push to `main` touching `apps/web/**`, `packages/db/**`, the lockfile, or itself         | Builds the Docker image, pushes to GHCR, deploys via self-hosted runner. **The subject of this document.** |
| `deploy-chomper.yml` | push to `main` touching `apps/chomper/template.yaml` or itself; also `workflow_dispatch` | Deploys the Chomper AWS stack (queue, alarms) and points the S3 notification at the queue.                 |
| `build-chomper.yml`  | push to `main` touching `apps/chomper/**`, `packages/db/**`, the lockfile, or itself     | Builds the Chomper worker image and, once enabled, deploys it via the self-hosted runner.                  |
| `typecheck.yml`      | push to `main` **and every pull request**                                                | Runs `pnpm typecheck` across the monorepo. The only workflow that gates PRs.                               |

Note that `packages/db/**` triggers **all** of these deploys — a schema change ships to the web app and the worker independently, and they are not sequenced relative to each other.

---

## Overview

The web app is built in **GitHub Actions** on a GitHub-hosted runner, pushed as a Docker image to **GitHub Container Registry (GHCR)**, and deployed by a **self-hosted runner** on the production host. The container talks to **Postgres** on the same host as the web container.

Push to `main` → build runs in CI → deploy runs on the production host → live within a couple of minutes.

---

## Architecture

Three runtimes are involved:

- **GitHub-hosted runner** — Ubuntu container for CI. Builds the Docker image. No exposure to the production network. Triggered by push to `main` that affects the web app or its dependencies.
- **Self-hosted runner** — runs on the production host as a dedicated non-root user under systemd. Picks up the deploy job after the build job succeeds. Authenticates to GHCR with the workflow's short-lived `GITHUB_TOKEN`, pulls the new image, restarts the container, logs out.
- **Production host** — runs the web container, the Postgres container, the Chomper worker container, a cloudflared container, and the runner. cloudflared holds an outbound Cloudflare Tunnel that serves `lfstats.com` and `www.lfstats.com`, forwarding them to the web container over the `lfstats` Docker network. Cloudflare terminates TLS at its edge, so the host accepts no inbound connections from the internet. The web container also publishes port 3000 to the host.

---

## Repository Layout

```
.
├── apps/
│   ├── chomper/                  # TDF ingestion worker
│   │   ├── Dockerfile            # the worker image
│   │   ├── template.yaml         # CloudFormation — queue, alarms
│   │   └── README.md             # worker setup, cutover, secrets, manual deploy
│   └── web/                      # the Next.js app
│       ├── Dockerfile
│       ├── next.config.ts
│       └── src/
│           ├── auth.ts
│           └── app/
│               └── layout.tsx    # root force-dynamic lives here
├── packages/
│   └── db/                       # shared Drizzle schema + queries
│       └── src/
│           ├── client.ts         # lazy DB handle (db proxy, getDb, initDb)
│           ├── schema.ts
│           └── index.ts          # barrel — re-exports public API
├── .dockerignore                 # at the monorepo root (build context root)
├── .gitattributes                # pins the working tree to LF on all platforms
├── .github/workflows/
│   ├── build-web.yml             # build + deploy the web app (this document)
│   ├── deploy-chomper.yml        # deploy the Chomper AWS stack via SAM
│   ├── build-chomper.yml         # build + deploy the Chomper worker image
│   └── typecheck.yml             # pnpm typecheck on push to main and every PR
├── pnpm-workspace.yaml
└── turbo.json
```

---

## Deploy Flow

When you push to `main` with changes under `apps/web/**`, `packages/db/**`, `pnpm-lock.yaml`, or the workflow file itself:

1. **Build job** (GitHub-hosted Ubuntu):
   - Checks out the repo (full monorepo, since the Dockerfile builds with the repo root as its context).
   - Logs in to GHCR with `GITHUB_TOKEN` (read+write on packages).
   - Builds `apps/web/Dockerfile`, runs `pnpm turbo build --filter=web` inside the builder stage.
   - Pushes `ghcr.io/zmaniacz/lfstats-web:latest` and a SHA tag.

2. **Deploy job** (self-hosted runner, gated to push-to-main):
   - Logs in to GHCR with `GITHUB_TOKEN` (read-only on packages).
   - `docker compose pull web` in the deploy directory.
   - `docker compose up -d web --remove-orphans` recreates the container with the new image.
   - `docker logout ghcr.io` so no persistent credential lives on the host.

The deploy job has no checkout step and no build steps — it only does the three docker commands. This minimizes what the self-hosted runner ever executes.

---

## Configuration Files

### `apps/web/next.config.ts` — phase-gated standalone config

A function form that returns the full standalone config only during `PHASE_PRODUCTION_BUILD`, and an empty object otherwise. The full config includes `output: "standalone"`, `outputFileTracingRoot` set to the monorepo root, and a matching `turbopack.root`. All three are required for the standalone Docker image to correctly include workspace packages — but they break the dev server in Next 16 + pnpm monorepo + Turbopack (worker-spawn loop, never compiles). Phase-gating gives build what it needs and leaves dev untouched.

### `apps/web/Dockerfile` — multi-stage build

- **Base stage**: Node 24 Alpine with corepack-activated pnpm pinned to the version in the root `package.json`'s `packageManager` field.
- **Builder stage**: copies the whole monorepo (build context is the repo root, set by `context: .` in the workflow), runs `pnpm install --frozen-lockfile`, then `pnpm turbo build --filter=web`. Turbo handles workspace topological order, so `packages/db` is built first if needed.
- **Build-time variables**: `NEXT_PUBLIC_AWS_REGION` and `NEXT_PUBLIC_IMAGES_BUCKET` arrive as `ARG`s
  (from the `build-web` workflow's `build-args`, sourced from the repository **variables** of the
  same names) and are set as `ENV` in the builder stage before `next build`. Next inlines
  `NEXT_PUBLIC_*` into the browser bundle at build time, and `.env*` never enters the build
  context, so without them every team logo rendered by a client component
  points at `<bucket>.s3.undefined.amazonaws.com`. `next.config.ts` refuses a production build
  that lacks either one, and derives the `images.remotePatterns` hostname from them. The URL
  builder is `packages/db/src/lib/images.ts`; the logo upload action uses the same bucket.
  Changing either value means a rebuild, not a container restart.
- **Player pictures** do not use that bucket. They live in a private one named by the runtime
  variable `PLAYER_PICTURES_BUCKET` (in the host's `.env`, same region and credentials as the
  web app's other S3 access: `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on
  `player-pictures/*`). The bucket must keep Block Public Access on and needs a CORS rule
  allowing `PUT` from the site origin, because admins upload straight from the browser. Without
  the variable, pictures are simply unavailable: uploads are refused and no URL is returned.
  `pnpm --filter web pictures:migrate` moved the pictures that were uploaded to the public bucket
  before this split (`apps/web/scripts/migrate-player-pictures.mts`).
- **Scorecard PDFs** have their own private bucket and IAM user. See
  [Scorecard PDFs](#scorecard-pdfs).
- **Runner stage**: fresh `node:24-alpine`, copies only the standalone bundle, `.next/static`, and `public/` from the builder. Runs as a non-root `nextjs` user. `ENV HOSTNAME=0.0.0.0` and `ENV PORT=3000` so the standalone server binds where the published port can reach it.

The runner stage doesn't inherit anything from the builder except the explicit `COPY`s, so build-time concerns (placeholder env vars, etc.) never leak into the final image.

### `.dockerignore` — monorepo root

Lives at the repo root, not under `apps/web/`, because the build context is the repo root. Excludes `node_modules`, `.next`, `.turbo`, `.git`, and `.env*` files.

### `packages/db/src/client.ts` — lazy DB handle

The same `client.ts` serves the web app, the Chomper worker and the scripts, all from `DATABASE_URL`. Three exports:

- **`db`** — a Proxy that builds the underlying drizzle instance on first property access from `process.env.DATABASE_URL`. Nothing runs at module import. The web app's query code uses this directly: `db.select(...)`, `db.transaction(...)`, etc.
- **`getDb()`** — synchronous function that returns the _concrete_ drizzle instance (not the Proxy). Required wherever a library type-inspects the database object — specifically the Auth.js Drizzle adapter, which fails with "Unsupported database type" if handed the Proxy because it isn't a real `PgDatabase`.
- **`initDb()`** — builds the shared singleton up front and fails fast if `DATABASE_URL` is unset. The Chomper worker and the scripts call `await initDb()` once at startup.

The shared singleton is held on `globalThis` so it survives HMR in dev.

### `packages/db/src/index.ts` — barrel

Must re-export `db`, `getDb`, and `initDb` alongside the query functions and schema. When adding a new public export to `client.ts`, the barrel must be updated or the import fails at the consumer (TS error + build error).

### `apps/web/src/auth.ts` — lazy NextAuth init

Uses the function form: `NextAuth(() => ({ ... }))`. The function isn't called at module import (only at request time), which means `DrizzleAdapter(getDb())` doesn't run during `next build`'s page-data collection. Combined with `getDb()` returning a real instance, this eliminates the need for a placeholder `DATABASE_URL` at build time.

The adapter is constructed per-request, which is cheap because `getDb()` returns the cached singleton after first call.

### `apps/web/src/app/layout.tsx` — root force-dynamic

```ts
export const dynamic = "force-dynamic";
```

Cascades to every page in the app. Without this, Next attempts to statically prerender data-driven pages at build, which hits the lazy DB proxy with no DATABASE_URL and throws. Since this is a live-data dashboard where every page reflects DB state, per-request rendering is the correct behavior anyway. Genuinely static pages can override with `export const dynamic = "force-static"` if added later.

### `.github/workflows/build-web.yml`

Two jobs:

- **`build`** — `runs-on: ubuntu-latest`. Standard buildx + login + metadata + build-push using the official Docker actions. Path filter limits triggers to changes in `apps/web/**`, `packages/db/**`, `pnpm-lock.yaml`, and the workflow itself.

- **`deploy`** — `runs-on: [self-hosted, lfstats-deploy]`, `needs: build`, gated by `if: github.event_name == 'push' && github.ref == 'refs/heads/main'`. Targets the self-hosted runner by its `lfstats-deploy` label, not just any self-hosted runner. The `if` guard ensures the deploy never runs for any event other than a maintainer push to main, regardless of how the workflow might be triggered.

### `docker-compose.yml` (on the deploy host, not in the repo)

```yaml
services:
  web:
    image: ghcr.io/zmaniacz/lfstats-web:latest
    restart: unless-stopped
    env_file:
      - .env
    environment:
      NODE_ENV: production
      DATABASE_URL: "postgres://lfstats:${DB_PASSWORD}@db:5432/lfstats_modern"
      AUTH_TRUST_HOST: "true"
      AUTH_URL: "https://lfstats.com"
    ports:
      - "3000:3000"
    logging:
      driver: journald
      options:
        tag: lfstats-web
    networks:
      - lfstats

  chomper:
    image: ghcr.io/zmaniacz/lfstats-chomper:latest
    restart: unless-stopped
    # Longer than the slowest ingest, so a deploy never kills a file mid-write.
    stop_grace_period: 150s
    environment:
      DATABASE_URL: "postgres://lfstats:${DB_PASSWORD}@db:5432/lfstats_modern"
      AWS_REGION: ${CHOMPER_AWS_REGION}
      AWS_ACCESS_KEY_ID: ${CHOMPER_AWS_ACCESS_KEY_ID}
      AWS_SECRET_ACCESS_KEY: ${CHOMPER_AWS_SECRET_ACCESS_KEY}
      CHOMPER_QUEUE_URL: ${CHOMPER_QUEUE_URL}
      INCOMING_BUCKET: ${INCOMING_BUCKET}
      ARCHIVE_BUCKET: ${ARCHIVE_BUCKET}
      ERROR_BUCKET: ${ERROR_BUCKET}
    logging:
      driver: journald
      options:
        tag: lfstats-chomper
    networks:
      - lfstats

networks:
  lfstats:
    external: true
```

The `journald` driver keeps logs when a deploy recreates the container, which Docker's default `json-file` driver does not, and journald caps their total size. Changing a service's logging driver recreates its container.

The `web` service pulls from `ghcr.io/zmaniacz/lfstats-web:latest`. Uses `env_file` to inject auth secrets verbatim and `environment` block to assemble `DATABASE_URL` via `${DB_PASSWORD}` interpolation from the local `.env`. The web and Postgres containers share an external Docker network (`lfstats`) so `DATABASE_URL` points directly to the `db` service name — no host NAT involved. Still publishes 3000 to the host, though the tunnel doesn't use it.

The `cloudflared` service runs the Cloudflare Tunnel and sits on the same `lfstats` network, so it reaches the web container by service name. It is not shown above. The tunnel serves `lfstats.com` and `www.lfstats.com`; a Cloudflare redirect rule sends `www.lfstats.com` to `lfstats.com` at the edge, before the tunnel.

The `chomper` service is the ingest worker. It publishes no ports and has no `env_file`, so it receives only its own AWS keys and never the web app's auth secrets. See [`apps/chomper/README.md`](../apps/chomper/README.md#the-worker).

Optional: `QUERY_DATABASE_URL` points the query API's analytics pool at a `SELECT`-only role
(created once with `packages/db/sql/query-readonly-role.sql`), e.g.
`postgres://lfstats_query:${QUERY_DB_PASSWORD}@db:5432/lfstats_modern`. Without it the pool uses
`DATABASE_URL` but still forces read-only transactions and a 5 s statement timeout. See
[Query_API_Spec.md](Query_API_Spec.md#limits-and-safety).

Auth-related env vars: `AUTH_TRUST_HOST=true` and explicit `AUTH_URL=https://lfstats.com` because Cloudflare terminates TLS and cloudflared forwards plain HTTP — Auth.js needs to trust the forwarded headers and know its real public URL.

### `.env` (on the deploy host, never committed)

Contains: `DB_PASSWORD`, `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `SCORECARDS_AWS_ACCESS_KEY_ID`, `SCORECARDS_AWS_SECRET_ACCESS_KEY`, and the worker's `CHOMPER_AWS_REGION`, `CHOMPER_AWS_ACCESS_KEY_ID`, `CHOMPER_AWS_SECRET_ACCESS_KEY`, `CHOMPER_QUEUE_URL`, `INCOMING_BUCKET`, `ARCHIVE_BUCKET` and `ERROR_BUCKET`. Mode 660, owned by the runner user with the admin user added to the runner's group.

### Scorecard PDFs

The printed scorecards of PDF-era games are in the `lfstats-scorecards` bucket (us-east-1, ~57 GB).
Scrapers were downloading it directly, so nothing links to S3 any more:

- `/scorecards/<file>.pdf` is the permanent, shareable URL. The page checks that the object exists,
  then embeds a signed S3 URL that lasts an hour. The bytes go from S3 to the browser.
- `/scorecards/<file>.pdf/raw` redirects to a freshly signed URL (the "Open PDF" button).
- Both are `noindex` and `no-store`, and `robots.txt` disallows `/scorecards/`. `no-store` matters:
  Cloudflare caches `.pdf` paths by default, so never add a cache rule that overrides it there.

Runtime variables, in the host's `.env`:

| Variable                           | Value                                      |
| ---------------------------------- | ------------------------------------------ |
| `SCORECARDS_AWS_ACCESS_KEY_ID`     | Required. Key of the dedicated IAM user    |
| `SCORECARDS_AWS_SECRET_ACCESS_KEY` | Required                                   |
| `SCORECARDS_BUCKET`                | Optional, defaults to `lfstats-scorecards` |
| `SCORECARDS_REGION`                | Optional, defaults to `us-east-1`          |

The IAM user needs only `s3:GetObject` on `arn:aws:s3:::lfstats-scorecards/*`. They are separate from
the web app's `AWS_*` variables, which belong to the uploads and pictures user. Without the two keys
every scorecard page is an error page, so set them before deploying the code that reads them.

Without `s3:ListBucket`, S3 answers 403 both for a missing PDF and for a bad key. The site shows
either as a 404 and logs a warning, so if _every_ scorecard is a 404, check the key.

Anyone can still walk the viewer's URLs, and each page view costs a PDF download. If that becomes a
problem, add a Cloudflare rate limiting rule on `/scorecards/*`: the site is already behind it.

---

## Scheduled Jobs

The rating recompute ([Player_Rating.md](Player_Rating.md)) rebuilds the rankings board
nightly. It cannot run in the web container: that image is a Next.js **standalone** build
containing only what Next traced for serving, so it has neither `packages/db/src/scripts/` nor
`tsx`. A second image exists for maintenance jobs of this kind.

### `packages/db/Dockerfile` — the jobs image

Published to `ghcr.io/zmaniacz/lfstats-jobs` by `.github/workflows/build-jobs.yml`. Mirrors the
install steps in `apps/web/Dockerfile` and stops before the Next build. Its default command is
the rating recompute; override the command to run any other script in the package.

That workflow **builds and pushes only** — it does not touch the deploy host. The cron entry
below pulls the image immediately before running it, which keeps CI independent of host-side
compose configuration. (An earlier version had the workflow pull onto the host; it failed on
every push until the `jobs` service existed in the host compose file, and coupled a green build
to manual host state for no real benefit.)

Scheduling is host cron rather than a GitHub scheduled workflow: scheduled workflows on public
repos are disabled automatically after 60 days without a commit, which would silently freeze the
rankings during a quiet spell.

### `docker-compose.yml` — additional service

```yaml
jobs:
  image: ghcr.io/zmaniacz/lfstats-jobs:latest
  restart: no
  profiles: ["jobs"]
  environment:
    NODE_ENV: production
    DATABASE_URL: "postgres://lfstats:${DB_PASSWORD}@db:5432/lfstats_modern"
  networks:
    - lfstats
```

`restart: no` and `profiles: ["jobs"]` together keep it out of `docker compose up -d` — it is a
one-shot container, and without the profile a bare `up` would try to start and then restart it.
No `env_file`: the job needs the database and nothing else, so the auth secrets are not passed.

### The schedule (on the deploy host)

Runs as **the runner user**, not a personal account. It already owns the deploy directory and is
in the `docker` group, so it needs no additional permissions — and a production job tied to a
named human silently dies when that account is renamed or removed. There is no separate "cron
user": cron runs each job as whoever owns the crontab, which is why the `/etc/cron.d` form below
is preferred — it names the user explicitly and lives in a file somebody can find, unlike a
per-user crontab buried in `/var/spool/cron`.

Confirm the runner's actual username first:

```bash
stat -c '%U %G' /opt/lfstats-web
```

Create the log directory owned by that user. The setgid bit plus group-read lets an admin in the
runner's group tail the log without sudo:

```bash
sudo mkdir -p /var/log/lfstats
sudo chown <runner-user>:<runner-group> /var/log/lfstats
sudo chmod 2750 /var/log/lfstats
```

`/etc/cron.d/lfstats-recalc-rating`, mode 644, owned by root, **not executable**. The filename
must contain no dots or cron ignores it:

```cron
# Rebuild the global player rankings nightly. ~22s including the bootstrap.
SHELL=/bin/sh
PATH=/usr/local/bin:/usr/bin:/bin
30 8 * * * <runner-user> /usr/bin/flock -n /tmp/lfstats-recalc-rating.lock sh -c 'cd /opt/lfstats-web && docker compose pull -q jobs && docker compose run --rm jobs' >> /var/log/lfstats/recalc-rating.log 2>&1
```

- **The sixth field is the user** — that is the difference from a `crontab -e` entry, and pasting
  one form into the other is the usual way this silently fails.
- **`PATH` is set explicitly** because cron's default is minimal and does not reliably include
  wherever `docker` lives.
- **The `pull` is part of the schedule, not CI.** `docker compose run` reuses a cached `:latest`
  and would otherwise keep running whatever image the host first downloaded, indefinitely. The
  pull is a no-op when nothing has changed.
- **08:30 UTC** is arbitrary but deliberately mid-morning UTC, which is overnight for the
  Australian and New Zealand centers that play the most games — it avoids recomputing while a
  session is still being ingested.
- **`flock -n`** makes a second run a no-op if one is somehow still going. The recompute is
  idempotent (it replaces the whole board in one transaction), so an overlap would be harmless,
  but a lock is cheaper than reasoning about it later.
- **Redirect to a log.** The script prints the window, game count, timing and top 15; with no
  redirect that goes to cron's mail and is effectively lost. Add logrotate if it matters.

Verify it end to end before trusting the schedule:

```bash
cd /opt/lfstats-web
docker compose run --rm jobs
```

It prints the window and the top 15, and refuses to publish rather than blanking the board if
the window is empty or nobody meets the games minimum.

---

## Other Workflows

### `.github/workflows/build-chomper.yml` — the ingestion worker

Same shape as `build-web.yml`: builds `apps/chomper/Dockerfile` to `ghcr.io/zmaniacz/lfstats-chomper`, then the self-hosted runner pulls it and restarts the `chomper` service. The deploy job only runs once the repository variable `CHOMPER_WORKER_DEPLOY` is `true`, because it would otherwise fail on every push until the service exists in the host's compose file. Setup and cutover are in [`apps/chomper/README.md`](../apps/chomper/README.md#the-worker).

### `.github/workflows/deploy-chomper.yml` — the Chomper AWS stack

A completely separate deployment path from the web app: **AWS, not the production host**, and no self-hosted runner. Everything runs on GitHub-hosted Ubuntu.

Triggered by a push to `main` touching `apps/chomper/template.yaml` or the workflow itself — plus `workflow_dispatch` for a manual redeploy. No code ships from here: the worker that drains the queue ships from `build-chomper.yml`. The job:

1. Configures AWS credentials from repository secrets.
2. Validates `apps/chomper/template.yaml` and deploys it with `aws cloudformation deploy`, stack name `lfstats-chomper`, with `CAPABILITY_IAM`.
3. **Re-applies the S3 bucket notification** — puts a `s3:ObjectCreated:*` notification on the incoming bucket, filtered to a `.tdf` suffix, pointing at the SQS queue. This is what actually wires uploads to chomper.

> Step 3 runs on **every** deploy, not just the first. The notification lives on the bucket rather than in the stack, so it would otherwise be lost or drift.

Deploy parameters and credentials come entirely from repository secrets: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `INCOMING_BUCKET`, `ERROR_EMAIL_ADDRESS`.

See [`apps/chomper/README.md`](../apps/chomper/README.md) for the worker's setup and IAM policy, and [chomper-design.md](chomper-design.md) for what it does with a file.

### `.github/workflows/typecheck.yml` — the PR gate

Runs `pnpm typecheck` (Turbo, across every package) on push to `main` and on **every pull request**, with no path filter.

This is the only workflow with a `pull_request` trigger, and therefore the only automated check standing between a PR and `main`. Nothing else gates a merge:

- **No lint job.** `pnpm lint` exists and Husky/lint-staged runs Prettier and ESLint on staged files locally, but CI never checks it — a `--no-verify` commit reaches `main` unlinted.
- **No test job.** The chomper test suite is run manually; see [chomper-design.md](chomper-design.md#test-suite).
- **The web build is post-merge.** `build-web.yml` only has a `push` trigger, so a change that breaks the Docker build passes PR review and fails after merging.

---

## Deploy Host Setup (First-Time)

### Runner user

1. Create a dedicated, non-root system user (e.g., `gh-runner`). Add it to the `docker` group for socket access.
2. As that user, download and unpack the GitHub Actions runner under its home directory.
3. Register the runner with the repo via `./config.sh --url ... --token ... --name lfstats-deploy --labels self-hosted,linux,x64,lfstats-deploy --unattended --replace`. The token comes from the repo's Settings → Actions → Runners → New self-hosted runner page and expires within an hour.
4. Install as a systemd service via the runner package's `./svc.sh install <runner-user>` (run as root). Then `./svc.sh start`. The generated unit has `Restart=always` baked in.

### Deploy directory

Located at `/opt/<app-name>/` (convention) or any path of your choosing. Permissions:

- Owner: runner user
- Group: runner user's primary group
- Directory mode: **2770** (rwx for owner and group, setgid bit so new files inherit the group)
- File modes: **660** for `docker-compose.yml` and `.env`

The setgid bit is non-obvious but important: without it, files created by the admin user in this directory get the admin user's primary group, and the runner loses read access to anything you add.

### Admin access for manual operations

Add the admin user to the runner's group:

```
sudo usermod -aG <runner-group> <admin-user>
```

Effective in new shells (or after `newgrp <runner-group>`). The admin user can now read/edit files in the deploy directory and run `docker compose` commands directly.

### GHCR auth

The deploy job authenticates to GHCR per-job using `GITHUB_TOKEN` and logs out at the end. No persistent credential needs to live on the host for the automated deploy.

However, the **first** manual `docker compose pull` (if you do one before the first automated deploy) needs the daemon to be logged in. As the admin user (or runner user): `echo $TOKEN | docker login ghcr.io -u zmaniacz --password-stdin`. After the first automated deploy runs successfully, subsequent pulls go through the workflow's per-job auth and the persistent login isn't needed.

### Repo security settings

Settings → Actions → General:

- **Fork pull request workflows from outside collaborators** → "Require approval for all outside collaborators" + first-time contributors approval. Closes the entire class of fork-PR-runs-on-your-runner attack regardless of future workflow changes.
- **Workflow permissions** → "Read repository contents and packages permissions" (restrictive default). Workflows raise specific permissions explicitly where needed.

---

## Manual Operations

### Pull and restart manually

As the admin user:

```
cd <deploy-dir>
docker compose pull web
docker compose up -d web
```

### View container logs

```
docker compose logs -f web
```

That shows the current container. For history from before the last deploy, read the journal:

```
journalctl -t lfstats-web --since "3 days ago"
```

The worker's tag is `lfstats-chomper`.

Retention follows the host's journald limits (`SystemMaxUse=` in `/etc/systemd/journald.conf`), and `journalctl --disk-usage` shows current use.

### View runner logs

```
sudo journalctl -u actions.runner.<owner>-<repo>.<runner-name>.service -f
```

### Edit env vars

Edit `.env` in the deploy directory. Then `docker compose up -d web` to recreate the container with the new env. Compose detects env changes and recreates automatically.

### Re-register the runner

If the runner needs to be re-registered (token rotation, replacement, etc.):

```
cd <runner-install-dir>
sudo ./svc.sh stop
sudo ./svc.sh uninstall
sudo -u <runner-user> ./config.sh remove --token <REMOVAL_TOKEN>
sudo -u <runner-user> ./config.sh --url ... --token <NEW_REG_TOKEN> --name lfstats-deploy --labels self-hosted,linux,x64,lfstats-deploy --unattended --replace
sudo ./svc.sh install <runner-user>
sudo ./svc.sh start
```

Removal and registration tokens come from the repo's Settings → Actions → Runners page.

---

## Key Design Decisions

This section documents _why_ the configuration is the way it is, so future changes don't undo constraints we've already hit.

### Why `next.config.ts` is phase-gated

`output: "standalone"`, `outputFileTracingRoot`, and `turbopack.root` together cause the dev server to enter a worker-spawn loop in Next 16 + pnpm + Turbopack monorepos. They're essential for the standalone Docker image to include workspace packages correctly, but harmful for `next dev`. Phase-gating applies them only at `PHASE_PRODUCTION_BUILD`.

### Why the DB client is lazy

Top-level `await` at module load caused `next build`'s page-data collection to fail (collection imports the module). Making `db` a Proxy defers connection setup to first property access. The dual `db` (Proxy for queries) / `getDb()` (real instance for type-inspecting libraries) / `initDb()` (async for Chomper's Secrets Manager path) export shape covers both consumers without forcing either to refactor.

### Why `force-dynamic` at the root layout (not per-page)

Almost every page in this app renders DB data. Per-page directives would mean adding the same line to every file. The root layout cascades the directive everywhere; static pages can opt back in individually if added later. Trades up-front Partial Prerendering optimization for one-line simplicity, which is the right call for a live-data dashboard.

### Why NextAuth uses lazy/function init

`DrizzleAdapter(db)` type-inspects the instance at construction. With the function form `NextAuth(() => ({ ... }))`, the config (and therefore the adapter) is built per-request at runtime, not at module import — so it doesn't run during build's page-data collection and doesn't need a placeholder `DATABASE_URL` at build.

### Why the Auth adapter uses `getDb()` not `db`

The Drizzle adapter determines the database dialect (Postgres vs MySQL vs SQLite) by inspecting the instance's type and constructor chain. The Proxy isn't a real `PgDatabase`, so detection falls through and the adapter throws "Unsupported database type (object)". `getDb()` returns the concrete instance the adapter can introspect.

### Why the deploy directory uses setgid 2770

The runner user owns the deploy directory so the systemd service can manage it without sudo. The admin user joins the runner's group for manual access. The setgid bit on the directory ensures any file created inside inherits the runner's group automatically — without it, files created by the admin user get the admin's primary group and the runner loses read access.

### Why the deploy job has no checkout step

Minimal attack surface. The deploy job runs on the self-hosted runner — the only code it ever executes is the three lines in the workflow file (`docker compose pull`, `up -d`, `docker logout`). No repo code is checked out, no third-party actions beyond `docker/login-action`, no build steps that could be influenced by repo content. Even if the workflow file were ever modified maliciously and merged to main, what runs on the host is bounded.

### Why the web and Postgres containers share a Docker network

The web and Postgres containers are on a shared external Docker network (`lfstats`), created once with `docker network create lfstats`. Both compose files declare it as `external: true`. The web container reaches Postgres via the `db` service name directly over this network.

The alternative — `host.docker.internal:host-gateway` — routes traffic through Docker's bridge network and Linux's `conntrack` NAT table. `conntrack` silently drops idle TCP connections, causing pooled DB connections to go dead. The next query hangs for the full TCP timeout (~30s) before the OS gives up. This manifested as intermittent 30s hangs where the DB write completed instantly but the button stayed in loading state, because Next.js's post-action router re-render was hanging on dead connections while re-fetching page data.

The direct Docker network has no NAT layer, so `conntrack` is not involved and idle connections stay valid. The `idle_timeout: 20` in `packages/db/src/client.ts` is retained as pool hygiene but is no longer load-bearing.

Note: postgres.js's `connection: { keepalives: 1, ... }` option does **not** work — postgres.js passes those as Postgres GUC parameters at connection time, and Postgres 18 rejects them with "unrecognized configuration parameter".

### Why the deploy job has an explicit `if:` guard

`if: github.event_name == 'push' && github.ref == 'refs/heads/main'` is defense in depth. The workflow's `on:` triggers already restrict execution, but the explicit `if` on the deploy job means even if a future trigger were added (or the workflow were dispatched via `workflow_dispatch` on a branch), the deploy step specifically only runs against a push to main — which only people with write access to the repo can perform.

---

## Common Build Errors

### "DATABASE_URL is not set" during page render

A page is being statically prerendered at build and querying the DB during render. The lazy proxy throws because there's no `DATABASE_URL` at build. Fix: confirm the root layout's `dynamic = "force-dynamic"` is in place; if the failing page is a special case (overrode the layout's directive), add `force-dynamic` to that page specifically.

### "Unsupported database type (object)" during page data collection

The Auth.js Drizzle adapter is receiving the Proxy `db` instead of the real instance. In the auth config, ensure it's `DrizzleAdapter(getDb(), { ... })` and that the import is `getDb`, not `db`.

### "Cannot find export X from @lfstats/db"

A new export was added to `packages/db/src/client.ts` (or another internal file) but the barrel (`packages/db/src/index.ts`) wasn't updated. Add the missing re-export to the barrel.

### Dev server spawns excessive node processes / never compiles

The phase guard in `next.config.ts` was bypassed and the standalone settings are being applied to dev. Verify the config function only returns the full settings object when `phase === PHASE_PRODUCTION_BUILD`.

### "Failed to collect configuration for /<route>"

A route module's top-level imports are triggering DB resolution. The lazy proxy should prevent this; if it's happening, check that `client.ts` hasn't been reverted to a top-level-await form.

### Build succeeds but the container fails at startup with auth callback errors

Either `AUTH_URL` doesn't match the actual public URL, or `AUTH_TRUST_HOST=true` is missing. The container sees `http://` requests on `:3000` with forwarded headers; without `trustHost`, Auth.js doesn't honor those headers and generates callback URLs against the internal address.

### Sign-in fails and the user lands on `/auth/error`

Auth.js sends every error it doesn't consider client-safe to this page as `error=Configuration`, so the query string doesn't identify the problem. Search the logs with `journalctl -t lfstats-web --since "3 days ago" | grep -A 3 '\[auth\]'`: `[auth][error]` gives the type and `[auth][cause]` the underlying reason (`lib/auth-logger.ts`).

`InvalidCheck: pkceCodeVerifier value could not be parsed` covers more than a corrupt cookie: Auth.js rewraps every failure in that message, so read `[auth][cause]`. `cookie was missing` usually means the sign-in started on a hostname other than `AUTH_URL`. Cookies are per-hostname and Google always returns to `AUTH_URL`, so the browser has no cookie to send. Keep the Cloudflare redirect rule that sends `www.lfstats.com` to `lfstats.com`. A sign-in left open for over 15 minutes, or a home-screen app or in-app browser that opens Google separately, can cause the same error.

---

## Adding New Features

### New data-driven page

Just write it under `apps/web/src/app/`. It inherits `force-dynamic` from the root layout, so DB queries at render time work against the real runtime environment. No additional configuration.

### New static page

Add `export const dynamic = "force-static"` to the page to opt back into static rendering, since the root layout otherwise forces dynamic.

### New workspace package

1. Add the package directory under `packages/`. It's picked up by the `apps/*` + `packages/*` workspace globs in `pnpm-workspace.yaml`.
2. Add its path to the `paths:` filter in `.github/workflows/build-web.yml` so changes to it trigger rebuilds.
3. If the package ships raw TypeScript (not pre-compiled), add it to `transpilePackages` in `next.config.ts`.
4. The Dockerfile's `pnpm turbo build --filter=web` automatically handles workspace dependencies — no Dockerfile change needed.

### New shared DB export

1. Add it to the appropriate file in `packages/db/src/`.
2. **Re-export it from `packages/db/src/index.ts`**. This is the step that's easy to forget and causes "cannot find export" errors at both build and in the IDE.

### New env var the app needs

1. Add it to `.env` on the deploy host. Mode 660.
2. Add it to the `environment` block in `docker-compose.yml` on the deploy host (with `${VAR}` interpolation if it should come from `.env`) or to the `env_file` list if it should be passed through verbatim.
3. `docker compose up -d web` to recreate the container with the new env.
4. No CI/build changes needed unless the build also requires the var (rare — most env vars are runtime-only since Next doesn't inline non-`NEXT_PUBLIC_` vars).
   A `NEXT_PUBLIC_*` var read by client code is the exception: it must be a repository variable,
   passed through `build-args` in `build-web.yml` and declared as `ARG`/`ENV` in
   `apps/web/Dockerfile` — setting it in the host `.env` does nothing for the browser bundle.

### New runner

Repeat the runner installation steps under a new labeled runner if you want job-level routing. The deploy job's `runs-on: [self-hosted, lfstats-deploy]` targets a specific label, so unrelated runners don't pick up the deploy.
