# game

The I/O around the pure simulation (`packages/sim`): clock, SQLite, accounts, HTTP API and live
updates. The in-memory sim state is authoritative; the database exists so a restart loses nothing.

## Persistence

SQLite via `node:sqlite` (`DatabaseSync`) at `DATA_DIR/nexum.db`, WAL mode, `synchronous=FULL`.
Numbered migrations live in `migrations.ts` and are recorded in `schema_migrations`; add a new entry,
never edit an applied one.

| Table                    | Purpose                                                                    |
| ------------------------ | -------------------------------------------------------------------------- |
| `meta`                   | key/value (world seed, counters)                                           |
| `snapshots`              | JSON state snapshot plus the `last_seq` of the inputs it already has       |
| `inputs`                 | append-only order log `{seq, at_ms, actor_id, order_json}`                 |
| `events`, `event_actors` | sim events (unique by sim id) and the per-player index for the feed        |
| `accounts`, `sessions`   | scrypt password hashes; session tokens stored as SHA-256 hashes            |
| `bots`                   | bot roster: personality, crew name, next check-in, retired time            |
| `seasons`                | one frozen row per finished season: standings, names, stats (hall of fame) |

Boot loads the latest snapshot and replays accepted inputs through the last recorded order.
With active bots, the server then advances to each scheduled visit, roster wave and movement
arrival through the earlier of the current time and the saved season's end. Bots issue orders
through the normal validation path. If the season and its break have ended, the server archives
the standings and starts one new city at boot. Human players receive new homes there. A snapshot is written every `SNAPSHOT_MS` (5 min) and on shutdown. Orders
are appended (and fsynced) before they are acknowledged. Registration adds the player and writes a
snapshot in the same transaction, because `addPlayer` is not an input and cannot be replayed.
Events are inserted with `INSERT OR IGNORE`, so replay never duplicates them.
Nightly `VACUUM INTO` backups go to `DATA_DIR/backups/`, keeping the last 7 (`BACKUP_HOUR_UTC`,
`BACKUP_KEEP`).

## API (`/api`, JSON, request and response shapes in `@nexum/contracts`)

`POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /me` (the sim's fogged `viewFor`), `GET /standings`, `POST /orders`,
`GET /eta?from=&to=&carrier=`, `GET /feed?since=&after=&limit=`, `GET /stream` (SSE: `hello`, `tick`,
`game`, `heartbeat` every 25 s; `Last-Event-ID` replays missed events; poll `/feed` as the fallback).
Errors are `{ok:false, error, ...}` with a typed code (the sim's order codes plus the API codes).

## Config

`TICK_MS` (2000), `SNAPSHOT_MS`, `WORLD_SEED`, `COOKIE_SECURE` (set true behind HTTPS),
`TRUST_PROXY` (honour `X-Forwarded-For` for rate limits), `BACKUP_HOUR_UTC`, `BACKUP_KEEP`,
`BOTS_ENABLED` (true), `BOT_COUNT` (6) and `BOT_MIN` (2); see Bots. `SEASON_DAYS` (7), `SEASON_BREAK_HOURS` (0) and
`TICK_LOG_MINUTES` (15, 0 turns the summary off); see Seasons and Ops.

## Local test clock

See the [PowerShell runbook](../../../../README.md#run-locally) for development, saved playtests, health checks and shutdown. Startup catches up to the wall clock when it is ahead. A development save already in the future resumes from its saved game time. The configured speed applies while the server runs.

Start the server with `DEV_SEED=true`, a separate `DATA_DIR`, and a free `PORT` to test on a copy of a running save. The test server listens on `127.0.0.1`. After signing in, the game shows **+15 min**, **+1 hour**, and **+6 hours** above the map. **Next timer** can jump right to your next construction, arrival, settlement, crew readiness, ambush expiry or contract deadline when an exact time is known. Each jump processes orders, season transitions, and scheduled bot check-ins. The clock is saved with the test world, and a jump past the season end starts the next season in that copy.

Set `DEV_BOT_ARRIVAL_CAP=16` to keep the first `BOT_COUNT` crews and add one bot every 12 game hours until 16 are active or the finale closes registration. This only applies with `DEV_SEED=true` and does not retire bots when a player joins. The schedule follows the season start. Catch-up processes missed waves at their scheduled times. Use a fresh test world to watch them arrive one by one.

Use `DEV_CLOCK_RATE=48` with a dedicated test save to let the local clock run at 48 game seconds per wall second. A seven-day season takes about 3½ real hours and the 12-game-hour bot arrivals are about 15 real minutes apart. The banner shows the rate. Default is 1× and this setting has no effect with `DEV_SEED=false`.

After building the workspaces, `node scripts/local-season-report.mjs PATH_TO_NEXUM.DB` reads a local SQLite save without changing it. It reports the latest snapshot's standings and bot orders and outcomes, including time to first expansion and activity by game day. To capture the completed-season details before the next season clears the event log, set a nonzero `SEASON_BREAK_HOURS` and use `--watch-minutes=220` on a new 48× seven-day run. Redirect stdout to keep the JSON report. Human account names and credentials are not read.

`node scripts/real-time-playtest.mjs 96 42` runs a full season in a disposable save with the real tick loop. It does not call the clock-advance endpoint. Two scripted accounts join midseason and play ordinary visible orders at 12- or 24-game-hour visits. They can accept a starter and send a later stash pickup. The test prints those receipts, the frozen winner, holdings, script visits and rejected orders, then cleans up the temporary server and database. At 96×, allow about 105 wall minutes. Add `--through-rollover` to allow another 15 minutes at 96× and verify both accounts have new plots while still signed in. This measures technical behavior and two sample routines, not human retention or faction balance.

## Bots (`bots/`)

Bots are real sim players with no login: a row in the `bots` table (migration 2: kind, crew name,
motto, faction role, `next_checkin_ms`, `retired_ms`) instead of an `accounts` row. `BotRunner`
runs after every tick:

- **Orders.** At a check-in a bot gets `viewFor(state, botId)`, so it sees only what a player sees.
  `bots/view.ts` turns that view into a fogged `GameState` lookalike, because the sim's `BOTS`
  functions take a `GameState`. The orders go through the contract schema and `Engine.acceptOrder`
  (the `POST /orders` path), so they are validated and written to the inputs log and survive a
  restart. Bots budget their orders from their player view. The server still validates each order as state changes, and rejections are counted in `stats.rejected` and logged at debug level.
- **Schedule.** `bots/schedule.ts`: about 5 hours between raider and hunter visits, 6 between merchant visits and 8 between turtle visits. The gap is seeded from the world seed, player id and visit number with a 0.6x to 1.4x
  jitter. The next visit is stored in `bots.next_checkin_ms`, so restarts keep the rhythm.
- **Personalities.** Raider, Turtle, Merchant and Hunter (`bots/personalities.ts`) have crew names, mottos and faction colors. Some named crews use distinct strategies within their role. Six bots start by default (two raiders, two turtles, one merchant and one hunter), and each wave adds the least represented role, breaking ties in roster order.
- **Retirement.** Each human account lowers the target by one, down to `BOT_MIN`. At most one bot
  retires per game hour, from the most common personality, lowest score first. A retired bot stops
  acting but keeps its districts, crews and score as a dormant crew that players can raid.
- **Known gap.** The view adapter fills only the fields the current sim bots read (districts,
  crews, carriers, movements, public books' reference price and depth, stash, graph). A new sim
  bot that reads other fields (for example other players' credits) sees empty values there.
- **Supply handoffs.** An outbound bot construction haul carries an internal marker in its
  ordinary durable order. On boot the runner loads any unhandled arrivals, including arrivals
  replayed during catch-up. The cursor is written before starting the follow-up to avoid
  duplicating market orders, and actors still need their own ready crew, usable van and market
  stock. A crash partway through the separate market orders does not retry that batch. Any
  goods actually purchased remain in the bot's normal stash.

## Arrival events

`player.joined` (with `reason: 'new'`) and `frontier.opened` are public. `Engine.tick` and
`createPlayer` give them an audience of every player, so `event_actors` rows, the feed and the SSE
hub deliver them to everyone (the audience list itself is never sent). Joins carry `crew`,
`district` and `side` (east, west, north, south or centre) so the client can write "New crew
kestrel_9 founded Kestrel Yard on the east frontier". The sim keeps the frontier stocked on
`addPlayer`.

## Seasons (`seasons.ts`)

A season is `SEASON_DAYS` long (default 7) with a 48 h finale. Registration closes in the finale
(`season_finale`) and during the break (`season_over`). When the clock passes the end the engine freezes
at `endMs` and refuses orders and joins (`season_over`). `SeasonManager.check()`, run after every tick,
then:

1. archives the final standings once into `seasons` (`INSERT OR IGNORE`, so it is idempotent),
2. after `SEASON_BREAK_HOURS` (default 0) starts the next season in one transaction: clears the world
   tables, a new seed from `seasonSeed(WORLD_SEED, n)`, every account re-added to the new world, bots
   recreated per the config, and a fresh snapshot.

Accounts, sessions and the `seasons` archive carry over. An account that finds no free plot gets a
`pending:<id>` player id and no crew. All state needed to resume is in the database, so a restart in
the middle of a break carries on. `GET /api/seasons` lists the archive (the client's "Hall of fame").

Live subscriptions close when the active city changes, before the first update for the new city is delivered. The client reconnects using the same login, which may now correspond to a different crew ID. It clears old orders, selections and activity together. The game client includes its `seasonStartMs` when submitting an order and the server returns `409 season_changed` if a new city has opened in the meantime. Older local scripts that only pass `order` can still use the endpoint.

## Snapshot versions and old inputs

Two numbers are stored with every snapshot:

- `SNAPSHOT_VERSION` is the JSON shape. `upgradeSnapshot` walks the `UPGRADES` chain, so an old
  snapshot still loads. Add a step whenever `GameState` gains or changes a field.
- `RULES_VERSION` is the sim's behaviour. Bump it whenever the same inputs would play out differently. History: 1 settle and trade score, 2 raids and escorts (task 71), 3 contracts board (73a) and the Runner carrier (74; the carrier order and its evasion draw changed play but nothing was deployed, so it stayed at 3), and the newcomer rush and street jobs (77a) also stayed at 3 because nothing was deployed under 3 that must replay; the raid balance fix (crew mend, kit supplies, bot changes) stayed at 3 for the same reason, and the Watchtower and Garage (75: carrier wear, tower sight, `raid.spotted`) also stayed at 3; their only new state is an optional carrier `wear` (missing means 0), so `SNAPSHOT_VERSION` needs no upgrade step. the first-session frontier fix (plots surveyed in 5 minutes while a player is in their rush, rush kit of 30 supplies) also stayed at 3 for the same reason, with no snapshot change. `SNAPSHOT_VERSION` 3 adds the player's `rushUntilMs`, `jobs` and `jobNextMs` and `counters.job`. Bot building and the Hunter bot (76) changed only what bots order, so `RULES_VERSION` stays 3 with no snapshot change. Break it up (78: `ambush.clear`, the `clear` movement and its events) also stays at 3 with no snapshot change (a movement with an optional `clear` field; the fogged ambush strength is view-only). Economy stages 1 and 2 (79, 80: cost basis, regional prices, the `trades` table) also stay at 3: nothing deployed must replay. `SNAPSHOT_VERSION` 4 adds the cost-basis value records (the upgrade fills them from the hub reference) and the sim `heat` and per-book `baseCents` and `why`. Migration 4 creates the `trades` table, written on each `trade.filled` and cleared at season reset; it serves `GET /api/market/history`. Economy stages 3 and 4 and the credit sink (81, 82: shortages, fuel, the daily levy and upkeep) also stay at 3: nothing deployed must replay. `SNAPSHOT_VERSION` 5 adds `shortages` (empty), `sink` (all zero), `why.shortage` (0) on each book, and queues the `shortage.check` and `upkeep.day` ticks.

Policy: **inputs are only replayed on a snapshot written under the same rules version.** If the stored
rules version differs (or is missing, as in rows from before versioning), the old state is loaded and
shape-upgraded only to archive its standings (reason `rules_change`), and a new season starts at once.
A state too old to archive is logged and skipped. We never replay old inputs under new rules.

## Ops

- `GET /api/health`: `ok`, uptime, `tickLagMs`, snapshot age, player and account counts, season
  number and phase, `tickErrors`. No secrets or names. Returns 503 if the tick lag passes
  `max(30 s, 10 ticks)`.
- Logs are one JSON object per line on stdout. A `tick summary` line every `TICK_LOG_MINUTES`; an
  `error` line (`tick failed`) for any exception in the tick loop, which carries on afterwards.
- `npm run backup` writes `DATA_DIR/backups/nexum-manual-<time>.db`. In Docker:
  `docker compose exec app node apps/server/dist/backup-cli.js`.
- Compose: `restart: unless-stopped`, a healthcheck on `/api/health`, json-file logs capped at 5 x 10 MB,
  `mem_limit: 256m` (about 22 MiB used with a small world).

### Season rollover load check

After `npm run typecheck`, run `node scripts/season-rollover-load.mjs` from the project root. It runs seeds 7, 11 and 42 by default. Use `node scripts/season-rollover-load.mjs --seasons=2 7` for a shorter run. Each seed gets a temporary SQLite database, a seven-day season, a six-hour break, half-hour simulated ticks, and bot waves from six to ten. It registers ten new accounts per season over the real in-process Hono API and keeps each original login cookie through every rotation. It does not open a listen socket or touch a configured save.

The check asserts one archive per completed season, finale and break refusals, an exact frozen-state hash after one mid-break reopen, correct account remapping, and old SSE streams reaching EOF without any new-city messages. It exercises stale and current season-stamped orders against the same legal command, then reads back the accepted change on the new map. Each seed prints a JSON summary with account, archive and peak-player counts and tick, bot and invariant errors. The three-seed default run completed nine rotations, reached 40 players per seed, and verified 27 each of stream closures, stale-draft refusals, and fresh commands. All three mid-break hashes matched, with no tick, bot or invariant errors.

### Restore

Stop the app, replace `DATA_DIR/nexum.db` with a backup file (delete `nexum.db-wal` and
`nexum.db-shm` next to it), and start the app. It boots from the latest snapshot in that file.

## Known gaps

Registration is closed during the finale and the break. A rules-version change ends the running season immediately. The first boot of this version archives and resets a legacy database.

SSE has no per-process connection cap. Start-district choice is
simply the neutral district farthest from owned ones.
