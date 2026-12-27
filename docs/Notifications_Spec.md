# Notifications Spec

**Status:** `unassigned_game` is live and has been received on desktop and mobile. `match_game` and
the Follow button are built. Listing a device's follows on `/notifications` is not built.

Notifications tell a phone that something happened at an event. Fans follow a competition and hear
about each game added to a match, with the updated match score. Admins hear when an uploaded
competition game is waiting to be assigned. Centers and competitions can also post their results to
a [Discord channel](#discord-webhooks).

Delivery is standard Web Push from an installable PWA. Everything runs on infrastructure that
already exists: Postgres holds the state and the chomper worker sends. There is no new service and
no vendor account. The `web-push` npm package is the only new dependency.

**In scope:** the two notification kinds below, SM5 and Laserball, Android and iOS.

**Out of scope for now:** email, SMS, Telegram, a native app, per-team or per-player
following, offline caching, and notifications for removed games. The schema should not prevent
per-team following later.

---

## Notification kinds

### `match_game`: a game was added to a match

**Audience:** every subscription following the competition. No account is needed.

**Fires when:** a game, forfeit or Laserball match is assigned to a `competition_match`, and the
competition's `state` is `active`.

| Case       | Title              | Body                                                                                   | Opens               |
| ---------- | ------------------ | -------------------------------------------------------------------------------------- | ------------------- |
| First game | `{Event}: {Round}` | `Game 1: Ice 41,200 def. Fire 38,100` / `Match: Ice 2–0 Fire`                          | Game page           |
| Final game | `{Event}: {Round}` | `Game 2: Fire 39,000 def. Ice 37,500` / `Match: Ice 4–2 Fire` / `Ice won the match`    | Game page           |
| Forfeit    | `{Event}: {Round}` | `Game 1: Fire forfeited to Ice` / `Match: Ice 2–0 Fire`                                | Standings           |
| Laserball  | `{Event}: {Round}` | `Half 1: Ice 3–2 Fire` / `Half 2: Ice 2–2 Fire` / `Match: Ice 5–4 Fire` / `Ice won...` | Laserball game page |

Team names and numbers above are illustrations. The rules are:

- **Match score** is match points earned in this match, including the round multiplier and, once
  both games are in, the match bonus. It comes from `getCompetitionMatchResults`, the same query as
  the match card (see [Points Calculation](Competition_Structure.md#points-calculation)). The
  dispatcher never derives points itself. A Laserball match score is its goals over every half.
- **The game winner comes from `result`,** never from comparing scores, because an eliminated team
  can outscore the winner.
- **Displayed game scores** include `elimination_bonus` and `penalty_score`, matching the match
  card.
- **Trios and duos** name the whole side, `A & B`, as forfeit games do.
- **The winner line** appears once `matchWinner` is decided, which takes two games. A drawn match
  reads `Match drawn`, and a tied Laserball match reads `Match tied`.
- **Laserball** sends one notification per match, because both halves are assigned together.

### `unassigned_game`: a competition game is waiting

**Audience:** subscriptions that opted in, whose user currently holds one of these roles:

| Role                 | Receives                                                    |
| -------------------- | ----------------------------------------------------------- |
| `superAdmin`/`admin` | Every competition                                           |
| `centerAdmin`        | Competitions whose `host_center_id` is one of their centers |
| `uploader`           | Nothing                                                     |

**Fires when:** `processFile` ingests a game with a non-null `competitionId`, the competition's
`state` is `active`, and `hasMatchStructure(format)` is true. Solo and no-scoring competitions have
nothing to assign games to.

Games due in the same 5-second dispatcher poll collapse into one notification per competition:
`{Event}: 3 games ready to assign`, opening `/admin/competitions/{slug}`. The count comes from
`getCompetitionUnassignedGamesForAdmin` at send time, because it also understands Laserball
assignment and excluded games. Nothing is sent if the count is zero.

A game moved into a competition by an admin does not fire this, because the admin already knows
about it. That covers `setGameCompetition` and `bulkAssignGamesToCompetition`.

A game that ingest [auto-assigns](Competition_Structure.md#auto-assignment) does not fire this
either; it fires `match_game` like any assignment, and `auto_assign_review` below if needed.

### `auto_assign_review`: an auto-assigned game has unrostered players

**Audience:** the `unassigned_game` audience, through the same opt-in. No separate preference:
these are the admins who would otherwise have placed the game by hand.

**Fires when:** ingest auto-assigns an SM5 game with at least one identified player on neither
side's roster. A fully rostered auto-assignment sends nothing beyond `match_game`.

Title `{Event}: auto-assigned`; body `{Round} · Match {n} · Game {n}`, then
`2 players not on a roster: X, Y` (at most five names, then `+N more`), then
`Roster them (as mercs if subs), then reassign the game.`; opens the game page. The list is read
at send time (`getAutoAssignReview`), so nothing is sent if the game was already unassigned or
everyone rostered.

### `bracket_matchup`: a bracket match's teams are known

**Audience:** the `match_game` audience: every subscription following the competition. No
separate preference.

**Fires when:** `syncBracket` fills in the second team of a match in a **published** bracket of an
**active** competition, so a result moving a team on, or a tiebreak match being added. A
bracket's first-round matches are filled before it is published, so they send nothing.

Title `{Event}: {Bracket}`; body `{Position label}: Ice v Fire, 3:40 pm`, with `tiebreak` after the
label for a tiebreak match and no time when game 1 is unscheduled; opens the standings Finals tab.
The text is read at send time (`getBracketMatchupInput`). Nothing is sent if the match has lost a
team since, or the bracket was unpublished. The time is formatted by the database (`to_char`),
because it is center-local wall clock. Each pairing in a match alerts once, so a result undone and
redone does not alert again.

---

## Architecture

```
web server action ─┐
  assign / forfeit │   insert (best-effort)
                   ├──────────────────────▶ notification_outbox ──▶ dispatcher ──▶ push services ──▶ phone
chomper processFile┘                                                (in the
  competition game                                                   worker)
```

The outbox keeps sending out of the request path and out of ingest. An admin clicking Assign never
waits on a push service, and rows simply wait if the worker is down.

**A notification never fails the operation that caused it.** Enqueueing catches and logs its own
errors, like `notifyNewGame`. This matters most in `processFile`, whose `catch` marks the job
failed and moves the TDF to the error bucket.

### Schema

All timestamps here are written and compared using the database clock (`now()`), never a JavaScript
`Date`, so the local-time convention cannot skew them.

**`push_subscription`**: one browser on one device.

| Column            | Type          | Notes                                                         |
| ----------------- | ------------- | ------------------------------------------------------------- |
| `id`              | uuid PK       |                                                               |
| `endpoint`        | text, unique  | Treat as a secret. Never log it.                              |
| `p256dh`          | text          | From the browser's subscription                               |
| `auth`            | text          | From the browser's subscription                               |
| `user_id`         | text FK, null | Auth user, set only by an admin opt-in. `on delete set null`. |
| `created_at`      | timestamp     |                                                               |
| `last_success_at` | timestamp     | Null until the first delivery                                 |

**`notification_preference`**: what a subscription wants.

| Column            | Type          | Notes                                                                                                                |
| ----------------- | ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `subscription_id` | uuid FK       | `on delete cascade`                                                                                                  |
| `kind`            | enum          | `unassigned_game` and `match_game`. The other kinds are for the outbox only.                                         |
| `competition_id`  | uuid FK, null | Required for `match_game`. Null for `unassigned_game`, whose scope comes from the user's roles. `on delete cascade`. |

Unique on all three columns, using `NULLS NOT DISTINCT`.

**`notification_outbox`**: one row per event, not per recipient.

| Column            | Type         | Notes                                                                                               |
| ----------------- | ------------ | --------------------------------------------------------------------------------------------------- |
| `id`              | uuid PK      |                                                                                                     |
| `kind`            | enum         |                                                                                                     |
| `competition_id`  | uuid FK      | Null for `test`, `discord_night`, or a `discord_game` outside any competition. `on delete cascade`. |
| `dedupe_key`      | text, unique | Insert uses `on conflict do nothing`, except `discord_night`                                        |
| `payload`         | jsonb        | Ids only. Text is built at send time.                                                               |
| `send_after`      | timestamp    | `now()`, or an hour later for `discord_night`                                                       |
| `sent_at`         | timestamp    | Set when claimed. Partial index on the null rows.                                                   |
| `skip_reason`     | text, null   | Why a claimed row sent nothing                                                                      |
| `recipient_count` | integer      |                                                                                                     |
| `failure_count`   | integer      |                                                                                                     |
| `created_at`      | timestamp    |                                                                                                     |

Dedupe keys:

| Event           | `dedupe_key`                                  |
| --------------- | --------------------------------------------- |
| SM5 game        | `match_game:{matchId}:{gameId}`               |
| Laserball match | `match_game:{competitionMatchId}:{lbMatchId}` |
| Unassigned game | `unassigned_game:{gameId}`                    |
| Auto-assigned   | `auto_assign_review:{gameId}`                 |
| Bracket matchup | `bracket_matchup:{matchId}:{teamId}:{teamId}` |
| Discord post    | `discord_game:{gameId}`                       |
| Nightly summary | `discord_night:{centerId}:{date}`             |

### Enqueue points

Hook the `packages/db` query functions, because each has more than one caller:

| Function                          | Callers                                                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| `assignGameToMatch`               | Match admin page, SM5 game page, legacy scripts                                           |
| `createForfeitGame`               | Match admin page                                                                          |
| `assignLbMatchToCompetitionMatch` | Match admin page, Laserball game page, and `linkAndAssignLbHalves`, which delegates to it |

The enqueue helper checks `state = 'active'` itself. The SM5 game page action does not check state,
and the legacy migration scripts call `assignGameToMatch`, so this check is what keeps them quiet.

For ingest, the enqueue is step 13 of `processFile`: `unassigned_game` when auto-assignment
doesn't place the game, `auto_assign_review` from `autoAssignGame` when it places one with
unrostered players. Only the worker calls `processFile`,
so bulk ingests and re-ingests never fire.

### Dispatcher

The dispatcher is a second async loop inside `apps/chomper/src/worker.ts`, polling every 5 seconds.
It must run beside the SQS loop, not inside it, because that loop blocks on a 20-second long poll
and on each file. It stops on the same shutdown signal.

For each due row (`sent_at is null and send_after <= now()`):

1. Claim it by setting `sent_at`. Delivery is at most once: a crash mid-send loses that row rather
   than notifying everyone twice.
2. Skip it, with a `skip_reason`, if any of these is true:
   - It is more than an hour old, so a worker outage does not produce stale alerts.
   - The competition is no longer `active`.
   - For `match_game`, the assignment no longer exists, so an undo before the next 5-second poll
     sends nothing.
3. Group due `unassigned_game` rows by competition into a single message.
4. Build the text from current data, so the score reflects the latest state.
5. Resolve recipients. For `unassigned_game`, join `user_roles` now, because the roles in a JWT are
   only set at sign-in.
6. Send with `web-push`, 10 at a time, with a 10-second timeout per request.
7. Delete expired subscriptions and record the counts.

| Response     | Action                                                                 |
| ------------ | ---------------------------------------------------------------------- |
| `2xx`        | Set `last_success_at`                                                  |
| `404`, `410` | Delete the subscription; its preferences cascade                       |
| `429`, `5xx` | Retry once after a short delay, then count as a failure                |
| `401`, `403` | Log an error: the VAPID configuration is wrong. Keep the subscription. |
| `413`        | Log an error: the payload is too large. Keep the subscription.         |

Push options: `TTL` of 1 hour for `match_game` and `bracket_matchup` and 6 hours for
`unassigned_game` and `auto_assign_review`, with `urgency` set to `high`.

The same loop deletes outbox rows older than 30 days.

### Message format

The push payload is JSON: `{ title, body, url, tag }`, under 3 KB.

`tag` is `unassigned:{competitionId}`, so a newer alert replaces the older one on the device. For
`match_game` it is `match:{matchId}:{gameId}`, or `match:{matchId}:{lbMatchId}` for Laserball, and
for `auto_assign_review` it is `auto-assign:{gameId}`. That
is one tag per game because a replacement can arrive silently, and each game should alert. A
`bracket_matchup` tag is `bracket:{matchId}`, so a corrected pairing replaces the old one.

---

## Discord webhooks

A center and a competition can each have one Discord webhook, set on its admin page by anyone who
manages it. The page has **Send a test**, and shows why the last post failed.

| Webhook                     | Posts                                                | When                                                             |
| --------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------- |
| Center                      | Every game at the center, in or out of a competition | At ingest (`discord_game`)                                       |
| Center                      | A summary of each social night                       | An hour after the last social game is uploaded (`discord_night`) |
| Competition with matches    | Each game or Laserball match assigned to a match     | On assignment, with the `match_game` push                        |
| Competition without matches | Every game in it                                     | At ingest (`discord_game`)                                       |

- **Competition webhooks post only while the competition is `active`,** like the pushes. With matches
  they wait for assignment, because only then are the teams known.
- **A center post uses the match layout** if ingest already auto-assigned the game.
- **A shared channel hears once.** If a center and its active competition use the same URL, only the
  competition's post is sent.
- **Not posted:** aborted games, and games over two days old at ingest, so a backlog doesn't flood a
  channel. The age limit doesn't apply to assigning a game to a match.

**Layout** (`packages/db/src/lib/discord.ts`). Each post is one card with a sidebar in the
winner's colour and a title that links to the game page (the standings for a forfeit). A game
outside a match is titled by its start time ("SM5 - Game @ 17:30"), then says who won. Social games
end with **Top Guns**: the three highest MVPs with position and team colour, or in Laserball the top
three goal scorers. A match game
is titled by what it did to the match: "X won Game 1 and is ahead by +1,234 points", then "X won the
match 4–2 by +4,200 points", which is the match points and the difference in total score. The
competition, round, match and game number go above it. Each side then shows its logo, its score and
colour in every game so far, and its match points (goals for Laserball). The card is built from
Discord's components, because an embed has room for only one logo.
Trios and duos name every team on the side, with the first one's logo.

**Nightly summary.** Each social game, SM5 or Laserball, queues its center's summary for an hour
after the upload, or puts back the one already waiting (`enqueueDiscordNight`).

- **It covers what the nightly pages show:** one calendar date's games outside a competition, read
  when it is sent. It links to `/nightly`, and to `/nightly-lb` if Laserball was played.
- **It names three players:** the highest single-game MVP, the highest average MVP and the most medic
  hits (all tied players, without guests, like the page). A Laserball-only night has just the link.
- **Play past midnight** makes a second date with its own summary. The first one waits until the
  center has been quiet for an hour too.
- **A game uploaded after the summary was sent** queues it again, so a long break in a night, or an
  afternoon and an evening session, gets two posts. The last one covers every game.

**`discord_webhook`** holds `center_id` or `competition_id` (exactly one, each unique), `url` and
`last_error`.

- **The URL is a secret.** Anyone holding it can post to the channel, so it is never logged or sent
  to a browser, and the query API's database role can't read the table.
- **Only Discord hosts are accepted** (`normalizeDiscordWebhookUrl`), so the worker can't be pointed
  at the LAN. A `thread_id` parameter is kept, for posting to a thread.
- **Names can't ping or format.** Mentions are disabled and Markdown is escaped.
- **`429` and `5xx` are retried once.** A timeout isn't, since the message may have arrived.

The dispatcher sends these, so it needs the VAPID keys even if nobody uses push.

---

## Web app

### PWA

- `apps/web/src/app/manifest.ts`: name, `display: "standalone"`, `start_url`, `scope`, icons.
- `apps/web/public/icons/`: placeholder icons, including an Apple touch icon. These need artwork.
- `apps/web/public/sw.js`: `push` calls `showNotification`, and `notificationclick` focuses or
  opens `url`. There is no caching and no offline behaviour.

Every push must show a notification. Browsers penalise silent pushes, and Safari can revoke the
subscription.

### Following an event

A **Follow** button sits in the `/standings` header, for competitions with
`hasMatchStructure(format)` whose `state` is `active` or `upcoming`. Fans don't sign in.

The button handles each state explicitly:

| State                    | Behaviour                                           |
| ------------------------ | --------------------------------------------------- |
| Push unsupported         | No button                                           |
| iOS, not installed       | Clicking shows the Share → Add to Home Screen steps |
| Permission not yet asked | Button. The prompt appears only after this click.   |
| Permission denied        | Clicking explains how to re-enable it               |
| Following                | Button shows Following; clicking unfollows          |

A subscription is deleted, and the browser unsubscribed, only when its last preference goes. An
admin who follows competitions can turn off the admin alert and keep the follows.

### Managing notifications

`/notifications` holds the **Unassigned games** toggle, which sets `push_subscription.user_id`, and
a **Send a test** button that queues a `test` row for this device. The toggle requires a session
and a role check on the server. For now the page redirects anyone without an eligible role, and it
is linked from the user menu.

A fan unfollows from the standings page. Two things are not built yet: opening this page to
everyone with a list of what the device follows, and a sync on each app open that re-sends the
current subscription, since browsers can rotate it without telling us. Until then, someone whose
subscription rotates sees Follow again and re-follows, or an admin turns the toggle off and on. The
old row is deleted when its endpoint returns `410`.

### Abuse and privacy

The follow action is anonymous and tells the worker where to send HTTP requests, so it is the main
security surface. A device proves ownership of a follow by sending its own endpoint, read from
`pushManager.getSubscription()`.

- **Allowlist endpoint hosts.** Require `https` and a known push service: `fcm.googleapis.com`,
  `*.push.apple.com`, `*.push.services.mozilla.com` and `*.notify.windows.com`. Without this the
  worker can be pointed at internal addresses on the LAN. `isAllowedPushEndpoint` does this.
- **Validate the keys.** `isValidPushKeys` rejects anything `web-push` couldn't encrypt to. Such a
  row would throw before any request, so it would never get the `410` that clears it.
- **Cap and rate-limit.** A device can follow 50 competitions, and an address can make 10 follow
  requests a minute and 100 a day. The limiter is in memory, so it resets when the app restarts.
- **Store no personal data for fans.** A subscription is an opaque endpoint and keys.

### Live updates in open tabs

Separately from Web Push, every open tab hears about new data while it is open. Fans need no
subscription and give no permission.

```
processFile (step 15) ──┐ pg_notify('lfstats_live')
dispatcher match_game ──┴──────────────▶ web: one LISTEN per process ──▶ /api/live (SSE) ──▶ tab
```

| Event        | Sent by                                                          | Tab does                            |
| ------------ | ---------------------------------------------------------------- | ----------------------------------- |
| `game`       | `processFile`, after auto-assignment, for every ingested game    | Refreshes the page                  |
| `match_game` | The dispatcher, as it builds a `match_game` push, before sending | Toast with the push's text, refresh |

- **The toast follows the push**, so it has the same skip rules and
  reads exactly like the notification. It is sent even when nobody follows the competition. It
  needs the dispatcher, so without VAPID keys there are refreshes but no toasts.
- **Refreshes are `router.refresh()`,** which keeps client state and scroll position. A tab
  refreshes at most once every 15 seconds, after a random delay of up to 3 seconds, and a hidden
  tab waits until it is shown.
- **Delivery is best-effort.** `publishLiveEvent` never throws, and a tab that is reconnecting
  misses the event. The stream sends a heartbeat every 25 seconds and asks the browser to retry
  after 10.
- `/api/live` is public: the events carry only ids and text the site already shows.

---

## Configuration

| Variable                                              | Where       | Notes                                                                      |
| ----------------------------------------------------- | ----------- | -------------------------------------------------------------------------- |
| `VAPID_PUBLIC_KEY`                                    | Web, worker | Passed to the client from a server component                               |
| `VAPID_PRIVATE_KEY`                                   | Worker      | Only the [worker](../apps/chomper/README.md#environment) reads it          |
| `VAPID_SUBJECT`                                       | Worker      | A `mailto:` or site URL contact                                            |
| `NEXT_PUBLIC_IMAGES_BUCKET`, `NEXT_PUBLIC_AWS_REGION` | Worker      | Team logos in Discord posts. Without them, posts have no logos.            |
| `LFSTATS_SITE_URL`                                    | Web, worker | Optional. The site Discord posts link to, `https://lfstats.com` by default |

Generate the pair once with `pnpm --filter chomper exec web-push generate-vapid-keys` and keep it.
Rotating it invalidates every subscription. Without keys the dispatcher stops at startup, the web
page says notifications aren't set up, and outbox rows wait.

Subscriptions belong to an origin, so they must be created on the canonical `https://lfstats.com`.
Subscriptions made on `modern.lfstats.com` would not carry over.

`packages/db` changes trigger all deploy workflows with no ordering between them. Apply the
migration, then set the VAPID keys: until both are in place the enqueue fails harmlessly and logs a
warning, and nothing is sent.

---

## iOS

Web Push only works on iOS from a site added to the Home Screen, so this is the main adoption risk.
There is no automatic install prompt, which is why the button walks users through it.

A Home Screen app is expected to have its own storage, separate from Safari. An admin may therefore
need to complete Google sign-in inside the installed app before the admin toggle appears. Phase 0
tests this. If sign-in fails there, the fallback is a one-time link, generated from a signed-in
Safari session, that attaches the installed app's subscription to the user.

Declarative Web Push is not needed: the service worker path covers older iOS versions as well. It
can be added later.

---

## Build order

1. **Phase 0, device checks.** Use **Send a test** on `/notifications`. Pass criteria:
   - A real iPhone installs the app and receives a push with the app closed.
   - A real Android phone receives one from the browser.
   - Google sign-in completes inside the installed iOS app, or the fallback is chosen.
2. **Phase 1, foundation.** Schema, migration, VAPID keys, icons, subscribe and unsubscribe, and the
   dispatcher with a test send.
3. **Phase 2, `unassigned_game`.** It ships first because the audience is small, you are in it, and
   it proves the path during a real event.
4. **Phase 3, `match_game`.** The message builder, enqueue hooks and the Follow button.

The message builders are pure functions, unit-tested like `match-points.ts`: elimination wins,
draws, forfeits, Laserball overtime and ties, and first versus final game.

---

## Open questions

- **Laserball overtime.** `addLbMatchOvertimeGame` can change a result after the match was assigned.
  V1 does not notify for it. Decide once Laserball notifications have been seen in use.
- **Corrections.** Removing a game after a notification went out sends nothing, and re-assigning
  the same game is suppressed by its dedupe key. A different game in that slot does notify. Decide
  whether events need an explicit "correction" message.
- **Web Push pricing.** The browser vendors' push services are believed to be free to senders, but
  this is not confirmed from their documentation. Check before Phase 1.
