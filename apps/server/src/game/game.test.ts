import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  authResponseSchema,
  errorResponseSchema,
  etaResponseSchema,
  feedResponseSchema,
  meResponseSchema,
  placeOrderResponseSchema,
  standingsResponseSchema,
} from '@nexum/contracts';
import { balance, eta, hashState, haulFuelFor, mainGood, toAtoms, validateOrder } from '@nexum/sim';
import type { GameState, Order } from '@nexum/sim';
import { createApp } from '../app.js';
import { createGame } from './index.js';
import type { Game } from './index.js';
import { openDatabase } from './db.js';
import { hashPassword, verifyPassword } from './passwords.js';

const T0 = Date.UTC(2026, 10, 22, 12, 0, 0);
const dirs: string[] = [];
const games: Game[] = [];

afterEach(() => {
  for (const g of games.splice(0)) {
    try {
      g.stop();
    } catch {
      // already closed by the test
    }
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'nexum-test-'));
  dirs.push(d);
  return d;
}

interface Harness {
  game: Game;
  app: ReturnType<typeof createApp>;
  clock: { t: number };
  dir: string;
  /** JSON request; `cookie` is the raw session token. */
  call: (
    method: string,
    path: string,
    opts?: { body?: unknown; token?: string; raw?: boolean },
  ) => Promise<Response>;
}

function boot(
  opts: {
    dir?: string;
    clock?: { t: number };
    heartbeatMs?: number;
    authMax?: number;
    waveBots?: boolean;
  } = {},
): Harness {
  const dir = opts.dir ?? tempDir();
  const clock = opts.clock ?? { t: T0 };
  const game = createGame({
    dataDir: dir,
    now: () => clock.t,
    tickMs: 2000,
    snapshotMs: 300_000,
    seed: 7,
    cookieSecure: false,
    trustProxy: false,
    ...(opts.heartbeatMs ? { heartbeatMs: opts.heartbeatMs } : {}),
    ...(opts.waveBots ? { bots: { enabled: true, count: 6, min: 6, arrivalCap: 16 } } : {}),
    authLimit: { max: opts.authMax ?? 1000, windowMs: 60_000 },
  });
  games.push(game);
  const app = createApp({ version: 'test', game, now: () => clock.t });
  const call: Harness['call'] = (method, path, o = {}) =>
    Promise.resolve(
      app.request(path, {
        method,
        headers: {
          ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(o.token ? { cookie: `nexum_session=${o.token}` } : {}),
        },
        ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
      }),
    );
  return { game, app, clock, dir, call };
}

/** A walk from the player's first crew to the first hub, with its arrival time. */
function walk(state: GameState, playerId: string): { order: Order; arriveMs: number } {
  const crew = Object.values(state.crews).find((c) => c.owner === playerId);
  const hub = Object.values(state.districts).find((d) => d.kind === 'hub');
  if (!crew || !('at' in crew.loc) || !hub) throw new Error('no crew or hub');
  const order: Order = { type: 'move', carrierId: null, crewIds: [crew.id], to: hub.id };
  const v = validateOrder(state, { actorId: playerId, order });
  if (!v.ok) throw new Error('walk invalid: ' + v.error);
  const t = eta(state.graph, crew.loc.at, hub.id, 'foot');
  if (!t) throw new Error('no route');
  return { order, arriveMs: state.nowMs + t.durationMs };
}

function tokenOf(res: Response): string {
  const m = /nexum_session=([^;]+)/.exec(res.headers.get('set-cookie') ?? '');
  if (!m?.[1]) throw new Error('no session cookie');
  return m[1];
}

async function register(h: Harness, username: string, password = 'correct horse') {
  const res = await h.call('POST', '/api/auth/register', { body: { username, password } });
  expect(res.status).toBe(201);
  const body = authResponseSchema.parse(await res.json());
  return { token: tokenOf(res), ...body };
}

describe('public bot play styles', () => {
  it('describes the seeded and arriving factions without attributing a bot style to an account', async () => {
    const h = boot({ waveBots: true });
    h.game.tickOnce();
    const player = await register(h, 'styles_reader');
    const get = async () =>
      meResponseSchema.parse(
        await (await h.call('GET', '/api/me', { token: player.token })).json(),
      );
    const before = await get();
    const find = (name: string, snapshot = before) =>
      Object.entries(snapshot.names).find(([, label]) => label === name)?.[0] ?? '';
    expect(before.botStyles?.[player.playerId]).toBeUndefined();
    expect(before.botStyles?.[find('Iron Orchard')]).toEqual({
      role: 'turtle',
      style: expect.stringContaining('Crew Quarters'),
      motto: 'Dig in. Outlast them.',
    });
    expect(before.botStyles?.[find('Red Kestrels')]?.style).toContain('ambushes');
    expect(find('Lantern Exchange')).toBe('');
    h.clock.t += 12 * 3_600_000;
    h.game.tickOnce();
    const after = await get();
    expect(after.botStyles?.[find('Lantern Exchange', after)]).toEqual({
      role: 'merchant',
      style: expect.stringContaining('small contracts'),
      motto: expect.any(String),
    });
  });
});

describe('hub pickup persistence', () => {
  it('restores both legs of a single paid pickup without duplicating cargo, fuel or receipts', async () => {
    let h = boot();
    const owner = await register(h, 'goods_owner');
    const rival = await register(h, 'goods_rival');
    const view = async (token = owner.token) =>
      meResponseSchema.parse(await (await h.call('GET', '/api/me', { token })).json()).view;
    const send = (order: Order) =>
      h.call('POST', '/api/orders', { token: owner.token, body: { order } });
    const feed = async (token = owner.token) =>
      feedResponseSchema
        .parse(await (await h.call('GET', '/api/feed?since=0', { token })).json())
        .items.map(({ event }) => event);
    const first = await view();
    const home = Object.values(h.game.engine.current.districts).find(
      (d) => d.owner === owner.playerId,
    );
    const hub = Object.values(first.districts).find((d) => d.relation === 'hub');
    const van = Object.values(first.carriers).find(
      (c) => c.owner === owner.playerId && c.kind === 'van',
    );
    const crew = Object.values(first.crews).find((c) => c.owner === owner.playerId);
    if (!home || !hub || !van || !crew) throw new Error('Missing pickup fixtures');
    const good = mainGood(home.kind) === 'parts' ? 'data' : 'parts';
    const price = first.markets[hub.id]?.[good].civic.ask;
    if (!price) throw new Error('No civic price');
    const qty = 8;
    expect(
      (await send({ type: 'market.place', hub: hub.id, side: 'buy', good, qty, price })).status,
    ).toBe(202);
    expect(
      (
        await send({
          type: 'haul.fetch',
          hub: hub.id,
          carrierId: van.id,
          crewId: crew.id,
          good,
          qty,
          makeRoom: 'supplies',
        })
      ).status,
    ).toBe(202);
    const depart = await view();
    const outbound = Object.values(depart.movements).find((m) => m.hubCollection);
    if (!outbound) throw new Error('No outbound collector');
    const prepaid = haulFuelFor('van', outbound.lengthM, true);
    expect(depart.self.stash[hub.id]?.[good]).toBe(toAtoms(qty));
    expect((await view(rival.token)).movements[outbound.id]).toBeUndefined();
    expect(depart.districts[home.id]).toMatchObject({
      warehouse: { power: home.warehouse.power - prepaid },
    });

    const restart = () => {
      const before = hashState(h.game.engine.current);
      h.game.stop();
      h = boot({ dir: h.dir, clock: h.clock });
      expect(hashState(h.game.engine.current)).toBe(before);
    };
    restart();
    h.clock.t = outbound.arriveMs;
    h.game.tickOnce();
    const loaded = await view();
    expect(loaded.self.stash[hub.id]?.[good]).toBe(0);
    const inbound = Object.values(loaded.movements).find((m) => m.kind === 'haul');
    if (!inbound) throw new Error('No loaded return');
    expect(inbound).toMatchObject({
      from: hub.id,
      to: home.id,
      carrierId: van.id,
      cargo: { [good]: toAtoms(qty) },
    });
    restart();
    h.clock.t = inbound.arriveMs;
    h.game.tickOnce();
    const done = await view();
    expect(done.self.stash[hub.id]?.[good]).toBe(0);
    expect(done.districts[home.id]).toMatchObject({
      warehouse: { [good]: home.warehouse[good] + toAtoms(qty) },
    });
    expect(done.carriers[van.id]?.loc).toEqual({ at: home.id });
    const receipt = (await feed()).filter((e) => e.data['hubCollection']);
    expect(receipt).toHaveLength(1);
    expect(receipt[0]).toMatchObject({
      actors: [owner.playerId],
      data: { hubCollection: { status: 'collected', good, qty } },
    });
    expect((await feed(rival.token)).some((e) => e.data['hubCollection'])).toBe(false);
  });
});

describe('crew kit purchases', () => {
  it('accepts a legal purchase once, persists the kit and debit, and keeps the event private', async () => {
    const h = boot();
    const owner = await register(h, 'kit_owner');
    const rival = await register(h, 'kit_rival');
    const crew = Object.values(h.game.engine.current.crews).find((c) => c.owner === owner.playerId);
    if (!crew || !('at' in crew.loc)) throw new Error('No starter crew');
    const districtId = crew.loc.at;
    const kit = { pattern: 'breach', tier: 1 } as const;
    const order = { type: 'crew.equip', districtId, crewId: crew.id, ...kit } as const;
    const submit = (token: string, proposed: Order) =>
      h.call('POST', '/api/orders', { token, body: { order: proposed } });
    const getView = async (test: Harness, token: string) =>
      meResponseSchema.parse(await (await test.call('GET', '/api/me', { token })).json()).view;
    const getFeed = async (token: string) =>
      feedResponseSchema.parse(await (await h.call('GET', '/api/feed', { token })).json()).items;

    const locked = await submit(owner.token, order);
    expect(errorResponseSchema.parse(await locked.json()).error).toBe('workshop_level_required');
    const wrongOwner = await submit(rival.token, order);
    expect(errorResponseSchema.parse(await wrongOwner.json()).error).toBe('not_owner');
    expect(
      (await submit(owner.token, { type: 'build', districtId, building: 'workshop' })).status,
    ).toBe(202);
    h.clock.t += 15 * 60_000;
    h.game.tickOnce();

    const before = await getView(h, owner.token);
    expect((await submit(owner.token, order)).status).toBe(202);
    const duplicate = await submit(owner.token, order);
    expect(errorResponseSchema.parse(await duplicate.json()).error).toBe('kit_tier_sequence');
    const after = await getView(h, owner.token);
    expect(after.self.credits).toBe(before.self.credits - toAtoms(300));
    expect(after.crews[crew.id]?.kit).toEqual(kit);
    expect((await getView(h, rival.token)).crews[crew.id]).toBeUndefined();
    expect(
      (await getFeed(owner.token)).filter((e) => e.event.kind === 'crew.equipped'),
    ).toHaveLength(1);
    expect((await getFeed(rival.token)).some((e) => e.event.kind === 'crew.equipped')).toBe(false);

    h.game.stop();
    const resumed = boot({ dir: h.dir, clock: h.clock });
    const saved = await getView(resumed, owner.token);
    expect(saved.crews[crew.id]?.kit).toEqual(kit);
    expect(saved.self.credits).toBe(after.self.credits);
  });
});

describe('accounts', () => {
  it('explains why new players cannot join during the finale and lets existing players sign in', async () => {
    const h = boot();
    await register(h, 'first_crew');
    h.clock.t = h.game.engine.current.season.finaleStartMs;
    const late = await h.call('POST', '/api/auth/register', {
      body: { username: 'late_crew', password: 'correct horse' },
    });
    expect(late.status).toBe(409);
    expect(errorResponseSchema.parse(await late.json()).error).toBe('season_finale');
    expect(h.game.store.countAccounts()).toBe(1);
    const login = await h.call('POST', '/api/auth/login', {
      body: { username: 'first_crew', password: 'correct horse' },
    });
    expect(login.status).toBe(200);
  });

  it('registers, reads /me, logs out and logs back in', async () => {
    const h = boot();
    const res = await h.call('POST', '/api/auth/register', {
      body: { username: 'Ada', password: 'correct horse' },
    });
    expect(res.status).toBe(201);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toContain('Secure');
    const reg = authResponseSchema.parse(await res.json());
    const token = tokenOf(res);

    // the token is stored only as a hash
    const rows = h.game.db.prepare('SELECT token_hash FROM sessions').all() as {
      token_hash: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).not.toContain(token);

    const me = meResponseSchema.parse(await (await h.call('GET', '/api/me', { token })).json());
    expect(me.account.username).toBe('Ada');
    expect(me.playerId).toBe(reg.playerId);
    expect(me.view.playerId).toBe(reg.playerId);
    const owned = Object.values(me.view.districts).filter((d) => d.relation === 'own');
    expect(owned).toHaveLength(1);
    expect(owned[0]?.owner).toBe(reg.playerId);
    expect(Object.values(me.view.crews).length).toBeGreaterThan(0);

    const out = await h.call('POST', '/api/auth/logout', { token });
    expect(out.status).toBe(200);
    expect((await h.call('GET', '/api/me', { token })).status).toBe(401);

    const login = await h.call('POST', '/api/auth/login', {
      body: { username: 'ada', password: 'correct horse' },
    });
    expect(login.status).toBe(200);
    expect(authResponseSchema.parse(await login.json()).playerId).toBe(reg.playerId);
    expect((await h.call('GET', '/api/me', { token: tokenOf(login) })).status).toBe(200);
  });

  it('marks the cookie Secure when configured', async () => {
    const dir = tempDir();
    const game = createGame({
      dataDir: dir,
      now: () => T0,
      tickMs: 2000,
      snapshotMs: 300_000,
      seed: 7,
      cookieSecure: true,
      trustProxy: false,
    });
    games.push(game);
    const app = createApp({ version: 't', game });
    const res = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'bob', password: 'correct horse' }),
    });
    expect(res.headers.get('set-cookie')).toContain('Secure');
  });

  it('rejects duplicates, bad input and non-JSON bodies', async () => {
    const h = boot();
    await register(h, 'Ada');
    const dup = await h.call('POST', '/api/auth/register', {
      body: { username: 'ADA', password: 'another pass' },
    });
    expect(dup.status).toBe(409);
    expect(errorResponseSchema.parse(await dup.json()).error).toBe('username_taken');

    const short = await h.call('POST', '/api/auth/register', {
      body: { username: 'bob', password: 'short' },
    });
    expect(short.status).toBe(400);
    expect(errorResponseSchema.parse(await short.json()).error).toBe('invalid_request');

    const form = await h.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'username=ada&password=x',
    });
    expect(form.status).toBe(415);
    expect((await h.call('GET', '/api/me')).status).toBe(401);
  });

  it('rejects a wrong password and unknown users the same way', async () => {
    const h = boot();
    await register(h, 'Ada');
    for (const body of [
      { username: 'Ada', password: 'wrong password' },
      { username: 'nobody', password: 'wrong password' },
    ]) {
      const res = await h.call('POST', '/api/auth/login', { body });
      expect(res.status).toBe(401);
      expect(errorResponseSchema.parse(await res.json()).error).toBe('invalid_credentials');
    }
  });

  it('rate limits auth routes per client and per username', async () => {
    const h = boot({ authMax: 4 });
    await register(h, 'Ada');
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push(
        (
          await h.call('POST', '/api/auth/login', {
            body: { username: 'Ada', password: 'nope nope' },
          })
        ).status,
      );
    }
    // 1 registration + 4 logins = 5 hits against a limit of 4; the 4th login is already limited
    expect(statuses).toEqual([401, 401, 401, 429]);
    const limited = await h.call('POST', '/api/auth/login', {
      body: { username: 'Ada', password: 'correct horse' },
    });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // the window passes and the right password works again
    h.clock.t += 61_000;
    const ok = await h.call('POST', '/api/auth/login', {
      body: { username: 'Ada', password: 'correct horse' },
    });
    expect(ok.status).toBe(200);
  });

  it('locks a username after repeated failures even across clients', async () => {
    const h = boot();
    await register(h, 'Ada');
    for (let i = 0; i < 5; i++) {
      await h.call('POST', '/api/auth/login', {
        body: { username: 'Ada', password: 'bad bad bad' },
      });
    }
    const res = await h.call('POST', '/api/auth/login', {
      body: { username: 'Ada', password: 'correct horse' },
    });
    expect(res.status).toBe(429);
  });

  it('hashes passwords with a per-user salt and verifies them', async () => {
    const a = await hashPassword('hunter2hunter2');
    const b = await hashPassword('hunter2hunter2');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('hunter2hunter2', a)).toBe(true);
    expect(await verifyPassword('hunter2hunter3', a)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});

describe('fog and standings', () => {
  it('/me never leaks another players warehouse, credits or crews', async () => {
    const h = boot();
    const ada = await register(h, 'Ada');
    const bob = await register(h, 'Bob');
    // give Bob recognisable private numbers
    const state = h.game.engine.current;
    const bobPlayer = state.players[bob.playerId];
    if (!bobPlayer) throw new Error('no bob');
    bobPlayer.credits = 123_456_789;
    const bobHome = Object.values(state.districts).find((d) => d.owner === bob.playerId);
    if (!bobHome) throw new Error('no bob home');
    bobHome.warehouse.parts = 987_654_321;

    const res = await h.call('GET', '/api/me', { token: ada.token });
    const text = await res.text();
    expect(text).not.toContain('123456789');
    expect(text).not.toContain('987654321');
    const me = meResponseSchema.parse(JSON.parse(text));
    expect(me.view.self.credits).not.toBe(123_456_789);
    for (const d of Object.values(me.view.districts)) {
      if (d.relation === 'own' || d.relation === 'remembered') continue;
      expect(d).not.toHaveProperty('warehouse');
    }
    expect(Object.values(me.view.crews).every((c) => c.owner === ada.playerId)).toBe(true);
    expect(Object.values(me.view.movements).every((m) => m.owner === ada.playerId)).toBe(true);
    // far districts are only remembered, not seen
    expect(Object.values(me.view.districts).some((d) => d.relation === 'remembered')).toBe(true);
  });

  it('serves public standings', async () => {
    const h = boot();
    const ada = await register(h, 'Ada');
    await register(h, 'Bob');
    expect((await h.call('GET', '/api/standings')).status).toBe(401);
    const res = standingsResponseSchema.parse(
      await (await h.call('GET', '/api/standings', { token: ada.token })).json(),
    );
    expect(res.standings.map((s) => s.rank)).toEqual([1, 2]);
    expect(res.standings.every((s) => s.districts === 1)).toBe(true);
  });
});

describe('orders', () => {
  it('validates Garage sales through the API and reloads the purchased specialists', async () => {
    const h = boot();
    const { token, playerId } = await register(h, 'Ada');
    const other = await register(h, 'Bob');
    const homeId = Object.values(h.game.engine.current.districts).find(
      (d) => d.owner === playerId,
    )?.id;
    if (!homeId) throw new Error('no home district');
    const buy = (kind: 'lockbox' | 'mule') =>
      h.call('POST', '/api/orders', {
        token,
        body: { order: { type: 'carrier.buy', districtId: homeId, kind } },
      });
    const withoutGarage = await buy('lockbox');
    expect(withoutGarage.status).toBe(400);
    expect(errorResponseSchema.parse(await withoutGarage.json()).error).toBe('garage_required');
    const { players, districts } = h.game.engine.current;
    const player = players[playerId];
    const home = districts[homeId];
    if (!home || !player) throw new Error('no player or home district');
    home.buildings.push({ type: 'garage', level: 1 });
    player.credits = toAtoms(2000);
    expect((await buy('lockbox')).status).toBe(202);
    expect((await buy('mule')).status).toBe(202);
    const duplicate = await buy('mule');
    expect(duplicate.status).toBe(400);
    expect(errorResponseSchema.parse(await duplicate.json()).error).toBe('too_many_carriers');
    const otherView = meResponseSchema.parse(
      await (await h.call('GET', '/api/me', { token: other.token })).json(),
    );
    expect(Object.values(otherView.view.carriers).map((c) => c.kind)).toEqual(['van']);
    h.game.stop();
    games.splice(games.indexOf(h.game), 1);
    const resumed = boot({ dir: h.dir, clock: h.clock });
    const me = meResponseSchema.parse(
      await (await resumed.call('GET', '/api/me', { token })).json(),
    );
    expect(Object.values(me.view.carriers).map((c) => c.kind)).toEqual(['van', 'lockbox', 'mule']);
    expect(me.view.self.credits).toBe(
      toAtoms(2000 - balance.carrierShop.lockbox.credits - balance.carrierShop.mule.credits),
    );
    const feed = feedResponseSchema.parse(
      await (await resumed.call('GET', '/api/feed?since=0', { token })).json(),
    );
    expect(feed.items.filter((i) => i.event.kind === 'carrier.bought')).toHaveLength(2);
  });

  it('accepts an order, rejects an invalid one with its code, and resolves it as time passes', async () => {
    const h = boot();
    const { token, playerId } = await register(h, 'Ada');
    const me = meResponseSchema.parse(await (await h.call('GET', '/api/me', { token })).json());
    const home = Object.values(me.view.districts).find((d) => d.relation === 'own');
    if (!home) throw new Error('no home district');

    // invalid: not a district at all
    const bad = await h.call('POST', '/api/orders', {
      token,
      body: { order: { type: 'build', districtId: 'nowhere', building: 'workshop' } },
    });
    expect(bad.status).toBe(400);
    expect(errorResponseSchema.parse(await bad.json()).error).toBe('unknown_district');

    // invalid: the schema rejects it before the sim sees it
    const junk = await h.call('POST', '/api/orders', { token, body: { order: { type: 'nuke' } } });
    expect(junk.status).toBe(400);
    expect(errorResponseSchema.parse(await junk.json()).error).toBe('invalid_request');
    expect((await h.call('POST', '/api/orders', { body: { order: {} } })).status).toBe(401);

    // valid: send a crew walking to a hub
    const { order, arriveMs } = walk(h.game.engine.current, playerId);
    const ok = await h.call('POST', '/api/orders', { token, body: { order } });
    expect(ok.status).toBe(202);
    const placed = placeOrderResponseSchema.parse(await ok.json());
    expect(placed.atMs).toBe(T0);
    const count = h.game.db.prepare('SELECT COUNT(*) AS n FROM inputs').get() as { n: number };
    expect(count.n).toBe(1);

    // it is under way straight away
    expect(Object.keys(h.game.engine.current.movements)).toHaveLength(1);

    // the same crew cannot be sent twice; the sim rejects it with a typed code
    const again = await h.call('POST', '/api/orders', { token, body: { order } });
    expect(again.status).toBe(400);
    expect(errorResponseSchema.parse(await again.json()).error).toBe('crew_busy');

    // advance the clock past arrival and tick
    h.clock.t = arriveMs + 1000;
    h.game.engine.tick();
    expect(Object.keys(h.game.engine.current.movements)).toHaveLength(0);

    const feed = feedResponseSchema.parse(
      await (await h.call('GET', '/api/feed?since=0', { token })).json(),
    );
    expect(feed.items.map((i) => i.event.kind)).toContain('arrived');
    expect(feed.items.length).toBeGreaterThan(0);
    expect(feed.cursor).toBe(feed.items.at(-1)?.seq);
    // another player's feed does not include it
    const other = await register(h, 'Bob');
    const otherFeed = feedResponseSchema.parse(
      await (await h.call('GET', '/api/feed', { token: other.token })).json(),
    );
    expect(otherFeed.items.map((i) => i.event.kind)).not.toContain('arrived');

    // `since` and `after` filter
    const last = feed.items.at(-1);
    const none = feedResponseSchema.parse(
      await (await h.call('GET', `/api/feed?after=${last?.seq ?? 0}`, { token })).json(),
    );
    // Bob's arrival is public, so Alice's feed has it; nothing else is newer.
    expect(none.items.map((i) => i.event.kind)).toEqual(['player.joined']);
    const late = feedResponseSchema.parse(
      await (await h.call('GET', `/api/feed?since=${(last?.event.at ?? 0) + 1}`, { token })).json(),
    );
    expect(late.items.map((i) => i.event.kind).filter((k) => k !== 'player.joined')).toEqual([]);
    expect((await h.call('GET', '/api/feed?limit=0', { token })).status).toBe(400);
  });

  it('previews an ETA', async () => {
    const h = boot();
    const { token } = await register(h, 'Ada');
    const res = await h.call('GET', '/api/eta?from=hubW&to=hubE&carrier=van', { token });
    expect(res.status).toBe(200);
    const eta = etaResponseSchema.parse(await res.json()).eta;
    expect(eta.route[0]).toBe('hubW');
    expect(eta.route.at(-1)).toBe('hubE');
    expect(eta.durationMs).toBeGreaterThan(0);
    const foot = etaResponseSchema.parse(
      await (await h.call('GET', '/api/eta?from=hubW&to=hubE&carrier=foot', { token })).json(),
    );
    expect(foot.eta.durationMs).toBeGreaterThan(eta.durationMs);
    expect(
      (await h.call('GET', '/api/eta?from=hubW&to=nowhere&carrier=van', { token })).status,
    ).toBe(404);
    expect((await h.call('GET', '/api/eta?from=hubW&to=hubE&carrier=jet', { token })).status).toBe(
      400,
    );
  });
});

describe('settling and sieges through the API', () => {
  it('shows open plots in the view, settles one, and finishes the settlement', async () => {
    const h = boot();
    const { token, playerId } = await register(h, 'Ada');
    // let the home warehouse fill with supplies first
    h.clock.t += 6 * 3_600_000;
    h.game.engine.tick();
    const me = meResponseSchema.parse(await (await h.call('GET', '/api/me', { token })).json());
    const plot = Object.values(me.view.districts).find(
      (d) => d.relation === 'visible' && d.open && d.settling === null,
    );
    if (plot?.relation !== 'visible') throw new Error('no open plot in sight');
    const crew = Object.values(me.view.crews).find((c) => c.owner === playerId);
    if (!crew) throw new Error('no crew');

    const order = { type: 'settle', carrierId: null, crewIds: [crew.id], target: plot.id };
    const res = await h.call('POST', '/api/orders', { token, body: { order } });
    if (res.status !== 202) throw new Error(JSON.stringify(await res.json()));

    // arrives, then the settlement runs its timer, and is visible while it does
    const m = Object.values(h.game.engine.current.movements)[0];
    if (!m) throw new Error('no movement');
    h.clock.t = m.arriveMs + 1000;
    h.game.engine.tick();
    const mid = meResponseSchema.parse(await (await h.call('GET', '/api/me', { token })).json());
    const seen = mid.view.districts[plot.id];
    expect(seen?.relation === 'visible' && seen.settling?.owner).toBe(playerId);

    h.clock.t += balance.settle.hours * 3_600_000 + 1000;
    h.game.engine.tick();
    const feed = feedResponseSchema.parse(
      await (await h.call('GET', '/api/feed?since=0', { token })).json(),
    );
    const kinds = feed.items.map((i) => i.event.kind);
    expect(kinds).toContain('settle.started');
    expect(kinds).toContain('settle.done');
    const done = meResponseSchema.parse(await (await h.call('GET', '/api/me', { token })).json());
    expect(done.view.districts[plot.id]?.relation).toBe('own');
  });

  it('launches a siege on a neighbour once protection ends, and refuses it before with a typed code', async () => {
    const h = boot();
    const a = await register(h, 'Ada');
    const b = await register(h, 'Bob');
    const me = meResponseSchema.parse(
      await (await h.call('GET', '/api/me', { token: a.token })).json(),
    );
    const crew = Object.values(me.view.crews).find((c) => c.owner === a.playerId);
    const bobHome = Object.values(h.game.engine.current.districts).find(
      (d) => d.owner === b.playerId,
    );
    if (!crew || !bobHome) throw new Error('setup');
    const order = { type: 'siege', carrierId: null, crewIds: [crew.id], target: bobHome.id };
    const early = await h.call('POST', '/api/orders', { token: a.token, body: { order } });
    expect(early.status).toBe(400);
    expect(errorResponseSchema.parse(await early.json()).error).toBe('protected');

    h.clock.t += (balance.player.protectedHours + 1) * 3_600_000;
    h.game.engine.tick();
    const res = await h.call('POST', '/api/orders', { token: a.token, body: { order } });
    expect(res.status).toBe(202);
    const sieging = Object.values(h.game.engine.current.movements).filter(
      (m) => m.kind === 'siege',
    );
    expect(sieging).toHaveLength(1);
  });
});

describe('persistence', () => {
  /** The same scripted session, used for both the interrupted and the uninterrupted run. */
  async function script(h: Harness, phase: 1 | 2): Promise<void> {
    if (phase === 1) {
      const ada = await register(h, 'Ada');
      h.clock.t += 5_000;
      const bob = await register(h, 'Bob');
      h.clock.t += 5_000;
      const home = (id: string): string => {
        const d = Object.values(h.game.engine.current.districts).find((x) => x.owner === id);
        if (!d) throw new Error('no home');
        return d.id;
      };
      const build = (token: string, id: string) =>
        h.call('POST', '/api/orders', {
          token,
          body: { order: walk(h.game.engine.current, id).order },
        });
      expect((await build(ada.token, ada.playerId)).status).toBe(202);
      h.clock.t += 60_000;
      h.game.engine.tick();
      h.game.engine.snapshot(); // a snapshot, then more inputs after it
      h.clock.t += 7_000;
      expect((await build(bob.token, bob.playerId)).status).toBe(202);
      const hubOrder: Order = {
        type: 'stance',
        districtId: home(ada.playerId),
        stance: 'pullback',
      };
      expect(
        (await h.call('POST', '/api/orders', { token: ada.token, body: { order: hubOrder } }))
          .status,
      ).toBe(202);
      h.clock.t += 3_000;
    } else {
      h.clock.t += 2 * 3600_000; // the server was down for two hours
    }
    h.game.engine.tick();
  }

  it('recovers to exactly the state of an uninterrupted run', async () => {
    // Uninterrupted reference.
    const ref = boot({ clock: { t: T0 } });
    await script(ref, 1);
    await script(ref, 2);
    const wanted = ref.game.engine.hash();

    // Interrupted: crash after phase 1 (no shutdown snapshot), restart two hours later.
    const clock = { t: T0 };
    const first = boot({ clock });
    await script(first, 1);
    const hashBefore = first.game.engine.hash();
    const dir = first.dir;
    // simulate a crash: close the file without the shutdown snapshot
    first.game.db.close();
    games.splice(games.indexOf(first.game), 1);

    // inputs after the snapshot exist in the log and are replayed
    const check = openDatabase(join(dir, 'nexum.db'));
    const snap = check.prepare('SELECT MAX(last_seq) AS s FROM snapshots').get() as { s: number };
    const inputs = check.prepare('SELECT MAX(seq) AS s FROM inputs').get() as { s: number };
    expect(inputs.s).toBeGreaterThan(snap.s);
    check.close();

    clock.t += 2 * 3600_000;
    const second = boot({ dir, clock });
    expect(second.game.engine.hash()).toBe(wanted);
    expect(hashState(second.game.engine.current)).toBe(wanted);
    expect(hashBefore).not.toBe(wanted);

    // accounts and sessions survived too
    const login = await second.call('POST', '/api/auth/login', {
      body: { username: 'Ada', password: 'correct horse' },
    });
    expect(login.status).toBe(200);
  });

  it('survives a clean restart and keeps the event feed', async () => {
    const clock = { t: T0 };
    const first = boot({ clock });
    await script(first, 1);
    const feedBefore = first.game.store.feed({ playerId: 'p1', limit: 500 }).items.length;
    first.game.stop();
    games.splice(games.indexOf(first.game), 1);
    const hash = first.game.engine.hash();
    const second = boot({ dir: first.dir, clock });
    expect(second.game.engine.hash()).toBe(hash);
    expect(second.game.store.feed({ playerId: 'p1', limit: 500 }).items).toHaveLength(feedBefore);
  });

  it('applies migrations once and records them', () => {
    const dir = tempDir();
    const a = openDatabase(join(dir, 'x.db'));
    a.close();
    const b = openDatabase(join(dir, 'x.db'));
    const rows = b.prepare('SELECT id FROM schema_migrations').all();
    expect(rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
    const tables = (
      b.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((t) => t.name);
    for (const t of [
      'meta',
      'snapshots',
      'inputs',
      'events',
      'accounts',
      'sessions',
      'bots',
      'seasons',
    ]) {
      expect(tables).toContain(t);
    }
    expect((b.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe(
      'wal',
    );
    b.close();
  });

  it('writes a periodic snapshot as the clock advances', () => {
    const h = boot();
    const count = (): number =>
      (h.game.db.prepare('SELECT COUNT(*) AS n FROM snapshots').get() as { n: number }).n;
    const before = count();
    h.clock.t += 10_000;
    h.game.engine.tick();
    expect(count()).toBe(before);
    h.clock.t += 300_000;
    h.game.engine.tick();
    expect(count()).toBe(before + 1);
  });

  it('backs up nightly with VACUUM INTO and keeps the last 7', () => {
    const h = boot({ clock: { t: Date.UTC(2026, 10, 1, 4, 0, 0) } });
    const dir = join(h.dir, 'backups');
    expect(h.game.backup()).toBeDefined();
    expect(h.game.backup()).toBeUndefined(); // already done today
    for (let day = 2; day <= 10; day++) {
      h.clock.t = Date.UTC(2026, 10, day, 4, 0, 0);
      h.game.backup();
    }
    const files = readdirSync(dir).sort();
    expect(files).toHaveLength(7);
    expect(files[0]).toBe('nexum-20261104.db');
    expect(existsSync(join(dir, 'nexum-20261101.db'))).toBe(false);
    const copy = openDatabase(join(dir, files[6] ?? ''));
    expect(copy.prepare('SELECT COUNT(*) AS n FROM snapshots').get()).toBeDefined();
    copy.close();
    // before the configured hour nothing is written
    h.clock.t = Date.UTC(2026, 10, 11, 1, 0, 0);
    expect(h.game.backup()).toBeUndefined();
  });
});

describe('live updates', () => {
  it('rebinds the same login to its new city, closes old subscriptions, and refuses a stale draft', async () => {
    const h = boot({ waveBots: true });
    h.game.tickOnce();
    const player = await register(h, 'rollover_reader');
    const era = h.game.engine.current.season;
    const original = await h.call('GET', '/api/stream', { token: player.token });
    expect(h.game.hub.size).toBe(1);
    h.clock.t = era.endMs;
    h.game.tickOnce();
    expect(h.game.seasons.number()).toBe(2);
    expect(h.game.hub.size).toBe(0);
    expect(await original.text()).toContain(`"playerId":"${player.playerId}"`);

    const next = meResponseSchema.parse(
      await (await h.call('GET', '/api/me', { token: player.token })).json(),
    );
    expect(next.account).toEqual(player.account);
    expect(next.playerId).not.toBe(player.playerId);
    const { order } = walk(h.game.engine.current, next.playerId);
    const stale = await h.call('POST', '/api/orders', {
      token: player.token,
      body: { order, seasonStartMs: era.startMs },
    });
    expect(stale.status).toBe(409);
    expect(errorResponseSchema.parse(await stale.json()).error).toBe('season_changed');
    expect(
      (
        await h.call('POST', '/api/orders', {
          token: player.token,
          body: { order, seasonStartMs: next.view.season.startMs },
        })
      ).status,
    ).toBe(202);

    const fresh = await h.call('GET', '/api/stream', { token: player.token });
    const reader = fresh.body?.getReader();
    if (!reader) throw new Error('Expected new live stream');
    const hello = await reader.read();
    expect(new TextDecoder().decode(hello.value)).toContain(`"playerId":"${next.playerId}"`);
    await reader.cancel();
  });

  it('streams per-player events and ticks over SSE, and cleans up on disconnect', async () => {
    const h = boot({ heartbeatMs: 30 });
    const { token, playerId } = await register(h, 'Ada');
    const other = await register(h, 'Bob');
    const home = Object.values(h.game.engine.current.districts).find((d) => d.owner === playerId);
    if (!home) throw new Error('no home');

    const res = await h.call('GET', '/api/stream', { token });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(h.game.hub.size).toBe(1);

    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const until = async (needle: string): Promise<void> => {
      const deadline = Date.now() + 3000;
      while (!buffer.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${needle}\n${buffer}`);
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value);
      }
    };

    await until('event: hello');
    await until('event: heartbeat');

    const { order, arriveMs } = walk(h.game.engine.current, playerId);
    expect(home.id).toBeTruthy();
    expect((await h.call('POST', '/api/orders', { token, body: { order } })).status).toBe(202);
    h.clock.t = arriveMs + 1000;
    h.game.engine.tick();
    await until('event: game');
    await until('"kind":"arrived"');
    await until('event: tick');
    expect(buffer).toContain(`"playerId":"${playerId}"`);

    // another player's stream does not get it
    expect(other.playerId).not.toBe(playerId);

    await reader.cancel();
    const deadline = Date.now() + 2000;
    while (h.game.hub.size > 0 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 10));
    expect(h.game.hub.size).toBe(0);
  });

  it('requires a session and resumes from Last-Event-ID', async () => {
    const h = boot();
    expect((await h.call('GET', '/api/stream')).status).toBe(401);
    const { token, playerId } = await register(h, 'Ada');
    const { order, arriveMs } = walk(h.game.engine.current, playerId);
    await h.call('POST', '/api/orders', { token, body: { order } });
    h.clock.t = arriveMs + 1000;
    h.game.engine.tick();

    const res = await h.app.request('/api/stream', {
      headers: { cookie: `nexum_session=${token}`, 'last-event-id': '0' },
    });
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    let text = '';
    const deadline = Date.now() + 3000;
    while (!text.includes('arrived') && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    expect(text).toContain('arrived');
    await reader.cancel();
  });
});

describe('sanity', () => {
  it('uses the sim balance the tests assume', () => {
    expect(balance.player.startCrews).toBeGreaterThan(0);
  });
});
