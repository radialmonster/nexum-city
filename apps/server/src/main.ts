import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createDevClock } from './game/devseed.js';
import { createGame } from './game/index.js';

const here = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

function log(entry: Record<string, unknown>): void {
  console.log(JSON.stringify(entry));
}

const config = loadConfig(process.env);
const pkg = JSON.parse(readFileSync(here('../package.json'), 'utf8')) as { version: string };

// src/ and dist/ both sit one level below apps/server, so this resolves to apps/client/dist.
const clientDir = config.clientDir ?? here('../../client/dist');

const devClock = config.devSeed ? createDevClock(Date.now, config.devClockRate) : undefined;
const game = createGame({
  now: devClock?.now,
  tickWallNow: Date.now,
  dataDir: config.dataDir,
  tickMs: config.tickMs,
  snapshotMs: config.snapshotMs,
  seed: config.worldSeed,
  seasonDays: config.seasonDays,
  seasonBreakHours: config.seasonBreakHours,
  tickLogMinutes: config.tickLogMinutes,
  cookieSecure: config.cookieSecure,
  trustProxy: config.trustProxy,
  backupHourUtc: config.backupHourUtc,
  backupKeep: config.backupKeep,
  bots: {
    enabled: config.botsEnabled,
    count: config.botCount,
    min: config.botMin,
    arrivalCap: config.devBotArrivalCap,
  },
  log: (entry) => log({ time: new Date().toISOString(), ...entry }),
});
// A saved test world may already be ahead of the wall clock after a previous jump.
if (devClock) devClock.advance(game.engine.current.nowMs - devClock.now());
game.start();

const app = createApp({
  clientDir,
  version: pkg.version,
  game,
  log,
  ...(devClock ? { dev: devClock } : {}),
});
const server = serve(
  { fetch: app.fetch, port: config.port, ...(devClock ? { hostname: '127.0.0.1' } : {}) },
  (info) => {
    log({
      time: new Date().toISOString(),
      level: 'info',
      msg: 'listening',
      port: info.port,
      dataDir: config.dataDir,
      clientDir,
    });
  },
);

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  log({ time: new Date().toISOString(), level: 'info', msg: 'shutting down', signal });
  // Stop ticking, write a final snapshot and close SQLite. This also ends open SSE streams.
  try {
    game.stop();
  } catch (err) {
    log({
      time: new Date().toISOString(),
      level: 'error',
      msg: 'game stop failed',
      err: String(err),
    });
  }
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close(() => process.exit(0));
  if ('closeIdleConnections' in server) server.closeIdleConnections();
  // Give streams a moment to finish, then drop whatever is left so close() can complete.
  setTimeout(() => {
    if ('closeAllConnections' in server) server.closeAllConnections();
  }, 1000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
