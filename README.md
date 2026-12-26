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

```sh
npm install
npm run dev            # game server on :8080 and the Vite dev server on :5173 (proxies /api)
docker compose up --build   # the production image on http://localhost:8080 (set APP_PORT to change it)
```

Game data (SQLite database and backups) lives in `DATA_DIR`, a Docker volume under compose. Set `COOKIE_SECURE=true` behind HTTPS and `TRUST_PROXY=true` behind a reverse proxy. The UI kit gallery is at `/kit`. `npm run check` runs lint, format, typecheck, tests and build.

## Licence

Copyright © 2026 radialmonster. All rights reserved. The source is visible for reference, but no licence to use, copy or redistribute it is granted.
