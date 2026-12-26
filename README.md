# Nexum City

An asynchronous cyberpunk city-war strategy game for the browser. Players check in a few times a day, catch up on what happened while they were away, and issue orders that play out over minutes and hours:

- move crews;
- haul goods across the city;
- trade on hub markets;
- build up districts;
- lay siege to rivals.

The city grows as new players arrive.

**Status:** playable locally. The first seven-day season loop, bots, contracts, and hub economy are implemented. Hosted deployment is deferred while local development and playtesting continue.

- Design: [`docs/design/rewrite-design.md`](docs/design/rewrite-design.md)
- Visual mockup: [`docs/design/rewrite-mockup.html`](docs/design/rewrite-mockup.html). Download it and open it in a browser.
- Plan and progress: [`docs/rewrite/plan.md`](docs/rewrite/plan.md) and [`docs/rewrite/tracker.md`](docs/rewrite/tracker.md)
- Decisions: [`docs/decisions/`](docs/decisions/)

## Stack

- **Language:** TypeScript throughout.
- **Server:** one Node process with SQLite, which serves the client, the API and the game tick.
- **Client:** React for the HUD and PixiJS for the map, both styled from a single theme token package.
- **Hosting:** self-hosted with Docker Compose.

## Run locally

Start with the [session handoff](docs/rewrite/tracker.md#session-handoff) for the last playtest and the [server guide](apps/server/src/game/README.md#local-test-clock) for bot arrivals and clock controls.

Use Node.js 22.22.2 or later. Run these commands from the repository root in a fresh PowerShell terminal. Install dependencies on a new checkout or after the lockfile changes.

```powershell
npm.cmd ci
npm.cmd run build
```

### Develop with live reload

```powershell
npm.cmd run dev
```

Open [the Vite client](http://localhost:5173/) or the [UI kit](http://localhost:5173/kit). Vite forwards API requests to the game server on port 8080. The default workspace save is in `apps/server/data`. For separate terminals, run `npm.cmd run dev:server` in one and `npm.cmd run dev:client` in the other. Use the same `PORT` in both terminals if you change it.

### Resume the saved local playtest

The previous playtest used port **8090** and a sibling directory named `nexum-final-local-playtest`. Accounts and seasons belong to the database. Opening a different save can show a new city or require a different login. Use the same browser profile and origin as the previous visit to reuse its session.

To inspect the latest snapshot while the server is stopped, run `node scripts/local-season-report.mjs ../nexum-final-local-playtest/nexum.db`.

**Starting the server advances the simulation.** After a long break the season may roll over. With the server stopped, the following commands check the save and copy its database and any SQLite sidecars into a dated backup. Run the whole block from the repository root after building.

```powershell
$playtest = (Resolve-Path -LiteralPath '../nexum-final-local-playtest' -ErrorAction Stop).Path
if (!(Test-Path -LiteralPath (Join-Path $playtest 'nexum.db') -PathType Leaf)) {
    throw 'Expected playtest save is missing. Check the data directory.'
}
$backup = Join-Path $playtest ('backups/before-resume-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $backup -ErrorAction Stop | Out-Null
Get-ChildItem -LiteralPath $playtest -File -Filter 'nexum.db*' -ErrorAction Stop |
    Copy-Item -Destination $backup -ErrorAction Stop
$env:DATA_DIR = $playtest
$env:CLIENT_DIR = (Resolve-Path -LiteralPath 'apps/client/dist' -ErrorAction Stop).Path
$env:PORT = '8090'
$env:DEV_SEED = 'true'
$env:DEV_CLOCK_RATE = '1'
$env:DEV_BOT_ARRIVAL_CAP = '16'
node apps/server/dist/main.js
```

Open [the local playtest](http://local-city.localhost:8090/). This single process serves the built UI, API and simulation. The example uses the current build, normal speed, manual time jumps and one bot arrival every 12 game hours up to 16. Rebuild after source changes. For a disposable test, use a fresh terminal and a separate, empty `DATA_DIR` on a free port. Each running game server needs its own save directory.

### Verify and stop

In a second PowerShell terminal, set the port to 8090 for the playtest or 8080 for development.

```powershell
$gamePort = 8090
Invoke-RestMethod "http://localhost:$gamePort/api/health"
```

Check that `ok` is true and `tickErrors` is zero. Press **Ctrl+C** in each launch terminal and wait for shutdown. The game server takes a final snapshot and closes SQLite. Close the terminal to clear its playtest settings. Use this command to check for remaining listeners.

```powershell
Get-NetTCPConnection -State Listen | Where-Object LocalPort -in 5173,8080,8090
```

For verification, `npm.cmd run check` runs lint, formatting checks, type checking, tests and the production build. Docker Compose is an alternative local setup with its own data volume. Run `docker compose up --build` on a free port (default 8080, configurable with `APP_PORT`) and `docker compose down` to stop it.

## Licence

Copyright © 2026 radialmonster. All rights reserved. The source is visible for reference, but no licence to use, copy or redistribute it is granted.
