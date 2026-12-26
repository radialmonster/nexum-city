// Run after npm run typecheck: node scripts/season-rollover-load.mjs [--seasons=2|3] [seed ...]
// All requests run in-process against Hono and a disposable SQLite database.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { checkInvariants } from '@nexum/sim';
import { createApp } from '../apps/server/dist/app.js';
import { createGame } from '../apps/server/dist/game/index.js';

const HOUR = 3_600_000;
const STEP = HOUR / 2;
const BREAK = 6 * HOUR;
const START = Date.UTC(2026, 10, 22, 23);
const JOIN_HOURS = [1, 8, 16, 26, 38, 50, 62, 74, 86, 99];
const PASSWORD = 'disposable-rollover-test';

function request(app, path, { body, cookie } = {}) {
  return app.request(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function json(app, path, options, status, error) {
  const response = await request(app, path, options);
  const data = await response.json();
  assert.equal(
    response.status,
    status,
    path + ' returned ' + String(data.error ?? response.status),
  );
  if (error) assert.equal(data.error, error, path);
  return { data, response };
}

async function identity(app, account, startMs) {
  const { data } = await json(app, '/api/me', account, 200);
  assert.deepEqual(data.account, { id: account.id, username: account.username });
  assert.equal(data.playerId, data.view.playerId);
  assert.equal(data.view.season.startMs, startMs);
  return data;
}

async function smallOrder(app, account, me, seasonStartMs, status = 202, error) {
  const district = Object.values(me.view.districts).find((d) => d.relation === 'own');
  assert.ok(district, account.username + ' must own a district');
  const stance = district.stance === 'hold' ? 'pullback' : 'hold';
  await json(
    app,
    '/api/orders',
    {
      cookie: account.cookie,
      body: { seasonStartMs, order: { type: 'stance', districtId: district.id, stance } },
    },
    status,
    error,
  );
  if (status === 202) {
    const after = await identity(app, account, me.view.season.startMs);
    assert.equal(after.view.districts[district.id].stance, stance);
  }
}

async function within(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out waiting for ' + label)), 5_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Drain the actual SSE response body, keeping only timestamps and the authenticated hello. */
async function openStream(app, account, active) {
  const response = await request(app, '/api/stream', account);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const stream = { reader, maxTimeMs: null, hello: null, messages: 0 };
  let greet;
  const greeted = new Promise((resolveHello) => (greet = resolveHello));
  stream.done = (async () => {
    let pending = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += value;
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop() ?? '';
      for (const frame of frames) {
        const event = /^event: *(.*)$/m.exec(frame)?.[1];
        const raw = /^data: *(.*)$/m.exec(frame)?.[1];
        if (!event || !raw) continue;
        const data = JSON.parse(raw);
        stream.messages++;
        const at = data.nowMs ?? data.event?.at;
        if (typeof at === 'number') stream.maxTimeMs = Math.max(stream.maxTimeMs ?? 0, at);
        if (event === 'hello') {
          stream.hello = data;
          greet();
        }
      }
    }
  })();
  // Rethrow when the stream is checked, without an unhandled rejection while advancing the city.
  void stream.done.catch(() => undefined);
  active.add(stream);
  await within(Promise.race([greeted, stream.done]), 'stream hello');
  assert.ok(stream.hello);
  return stream;
}

async function run(seed, seasons) {
  const temp = resolve(tmpdir());
  const dataDir = mkdtempSync(join(temp, 'nexum-rollover-test-'));
  assert.equal(dirname(resolve(dataDir)), temp);
  let now = START;
  let game;
  let app;
  let peakPlayers = 0;
  let peakBots = 0;
  let tickErrors = 0;
  let invariantErrors = 0;
  let botErrors = 0;
  const archivedLogs = [];
  const accounts = [];
  const active = new Set();
  const summary = { seed, seasons: [], reopenMatched: false };

  function boot() {
    game = createGame({
      dataDir,
      seed,
      now: () => now,
      tickMs: 2_000,
      snapshotMs: HOUR,
      seasonDays: 7,
      seasonBreakHours: BREAK / HOUR,
      cookieSecure: false,
      trustProxy: false,
      tickLogMinutes: 0,
      bots: { enabled: true, count: 6, min: 6, arrivalCap: 10 },
      log: (entry) => {
        if (entry.msg === 'season archived') archivedLogs.push(entry.season);
        if (entry.msg === 'bot check-in failed') botErrors++;
      },
    });
    app = createApp({ game, now: () => now, version: 'season-rollover-load' });
  }

  function tick(at) {
    assert.ok(at >= now);
    now = at;
    game.tickOnce();
    peakPlayers = Math.max(peakPlayers, game.status().players);
    peakBots = Math.max(peakBots, game.bots.active().length);
  }

  function auditWorld() {
    const problems = checkInvariants(game.engine.current);
    invariantErrors += problems.length;
    assert.deepEqual(problems, []);
  }

  async function closeObserved(streams, nextStartMs) {
    assert.equal(game.hub.size, 0, 'old subscriptions before opening any new room');
    for (const stream of streams) {
      await within(stream.done, 'old stream EOF');
      assert.ok(stream.maxTimeMs < nextStartMs, 'old stream saw a new-world timestamp');
      active.delete(stream);
    }
  }

  try {
    boot();
    tick(START);
    for (let number = 1; number <= seasons; number++) {
      const { startMs, endMs, finaleStartMs } = game.seasons.current();
      assert.equal(game.seasons.number(), number);
      assert.equal(endMs - startMs, 7 * 24 * HOUR);
      const joins = [];
      for (let at = startMs + STEP; at <= endMs; at += STEP) {
        tick(at);
        const hour = (at - startMs) / HOUR;
        if (JOIN_HOURS.includes(hour)) {
          const username = 'rollover-' + number + '-' + joins.length;
          const { data, response } = await json(
            app,
            '/api/auth/register',
            { body: { username, password: PASSWORD } },
            201,
          );
          const cookie = response.headers.get('set-cookie')?.split(';')[0];
          assert.match(cookie ?? '', /^nexum_session=/);
          const account = { id: data.account.id, username, cookie };
          assert.equal((await identity(app, account, startMs)).playerId, data.playerId);
          joins.push(account);
          accounts.push(account);
        }
        if (at === finaleStartMs) {
          assert.equal(game.status().season.phase, 'finale');
          await json(
            app,
            '/api/auth/register',
            { body: { username: 'late-finale-' + number, password: PASSWORD } },
            409,
            'season_finale',
          );
          const me = await identity(app, accounts[0], startMs);
          await smallOrder(app, accounts[0], me, startMs);
        }
        if (hour % 24 === 0) auditWorld();
      }
      assert.equal(joins.length, 10);
      assert.equal(game.status().season.phase, 'break');
      assert.equal(game.engine.current.nowMs, endMs);
      assert.equal(game.seasons.current().nextStartMs, endMs + BREAK);
      assert.equal(game.store.countAccounts(), accounts.length);
      const oldIds = new Map();
      for (const account of accounts) {
        oldIds.set(account.id, (await identity(app, account, startMs)).playerId);
      }
      const { data: hall } = await json(app, '/api/seasons', accounts[0], 200);
      assert.equal(hall.current.over, true);
      assert.equal(hall.current.number, number);
      assert.deepEqual(
        hall.seasons.map((season) => season.number),
        Array.from({ length: number }, (_, i) => number - i),
      );
      const frozen = hall.seasons[0];
      assert.equal(frozen.reason, 'ended');
      assert.equal(frozen.startMs, startMs);
      assert.equal(frozen.endMs, endMs);
      for (const account of accounts)
        assert.equal(frozen.names[oldIds.get(account.id)], account.username);

      await json(
        app,
        '/api/auth/register',
        { body: { username: 'late-break-' + number, password: PASSWORD } },
        503,
        'season_over',
      );
      await smallOrder(
        app,
        accounts[0],
        await identity(app, accounts[0], startMs),
        startMs,
        400,
        'season_over',
      );
      const frozenHash = game.engine.hash();
      tick(endMs + BREAK / 2);
      assert.equal(game.engine.hash(), frozenHash);
      assert.equal(game.store.listSeasons().length, number);
      if (number === 1) {
        tickErrors += game.status().tickErrors;
        game.stop();
        boot();
        assert.equal(game.engine.hash(), frozenHash);
        assert.equal(game.status().season.phase, 'break');
        assert.equal(game.store.listSeasons().length, number);
        auditWorld();
        summary.reopenMatched = true;
      }

      // Include a long-lived session and two recently joined accounts whose room IDs can be reused.
      const listeners = [accounts[0], ...joins.slice(-2)];
      const staleStreams = [];
      for (const account of listeners) {
        const stream = await openStream(app, account, active);
        assert.equal(stream.hello.playerId, oldIds.get(account.id));
        staleStreams.push(stream);
      }
      assert.equal(game.hub.size, listeners.length);
      const nextStartMs = endMs + BREAK;
      tick(nextStartMs);
      await closeObserved(staleStreams, nextStartMs);
      assert.equal(game.seasons.number(), number + 1);
      assert.equal(game.seasons.current().startMs, nextStartMs);
      assert.equal(game.store.listSeasons().length, number);
      assert.equal(game.store.countAccounts(), accounts.length);
      assert.equal(game.bots.active().length, 6, 'new season restarts the bot waves');
      auditWorld();

      const newIds = new Set();
      let remapped = 0;
      for (const account of accounts) {
        const me = await identity(app, account, nextStartMs);
        assert.ok(Object.values(me.view.crews).some((crew) => crew.owner === me.playerId));
        assert.ok(Object.values(me.view.districts).some((d) => d.relation === 'own'));
        newIds.add(me.playerId);
        remapped += Number(oldIds.get(account.id) !== me.playerId);
      }
      assert.equal(newIds.size, accounts.length);
      assert.ok(remapped > 0, 'exercise recycled room IDs');
      for (const account of listeners) {
        const me = await identity(app, account, nextStartMs);
        const { data: login } = await json(
          app,
          '/api/auth/login',
          { body: { username: account.username, password: PASSWORD } },
          200,
        );
        assert.deepEqual(login.account, { id: account.id, username: account.username });
        assert.equal(login.playerId, me.playerId);
        await smallOrder(app, account, me, startMs, 409, 'season_changed');
        await smallOrder(app, account, me, nextStartMs);
        const fresh = await openStream(app, account, active);
        assert.equal(fresh.hello.playerId, me.playerId);
        assert.equal(fresh.hello.nowMs, nextStartMs);
        await within(fresh.reader.cancel(), 'fresh stream cancellation');
        await within(fresh.done, 'fresh stream EOF');
        active.delete(fresh);
      }
      summary.seasons.push({
        number,
        added: joins.length,
        accounts: accounts.length,
        archivedPlayers: frozen.stats.players,
        remapped,
        oldStreamsClosed: staleStreams.length,
        staleDraftsRejected: listeners.length,
        freshCommandsAccepted: listeners.length,
      });
    }
    tickErrors += game.status().tickErrors;
    assert.deepEqual(
      archivedLogs,
      Array.from({ length: seasons }, (_, i) => i + 1),
    );
    assert.equal(tickErrors, 0);
    assert.equal(botErrors, 0);
    return {
      ...summary,
      peakPlayers,
      peakBots,
      archiveCount: archivedLogs.length,
      tickErrors,
      botErrors,
      invariantErrors,
    };
  } finally {
    game?.stop();
    await Promise.allSettled([...active].map((stream) => stream.reader.cancel()));
    rmSync(dataDir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const flag = args.find((arg) => arg.startsWith('--seasons='));
const seasons = Number(flag?.split('=')[1] ?? 3);
assert.ok(seasons === 2 || seasons === 3, 'Use --seasons=2 or --seasons=3');
const seeds = args.filter((arg) => arg !== flag).map(Number);
assert.ok(seeds.every(Number.isSafeInteger), 'Seeds must be integers');
for (const seed of seeds.length ? seeds : [7, 11, 42]) {
  try {
    console.log(JSON.stringify(await run(seed, seasons)));
  } catch (error) {
    throw new Error('Rollover load test failed for seed ' + seed, { cause: error });
  }
}
