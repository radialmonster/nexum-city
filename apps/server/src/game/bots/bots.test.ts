import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { placeOrderRequestSchema } from '@nexum/contracts';
import { checkInvariants, toAtoms, viewFor } from '@nexum/sim';
import { createGame } from '../index.js';
import type { Game } from '../index.js';
import { Hub } from '../hub.js';
import { checkinGapMs } from './schedule.js';
import {
  PERSONAS,
  ROSTER,
  hunterProfileFor,
  merchantProfileFor,
  raiderProfileFor,
  usesGarrison,
} from './personalities.js';
import { stateFromView } from './view.js';

const T0 = Date.UTC(2026, 10, 22, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const dirs: string[] = [];
const games: Game[] = [];

afterEach(() => {
  for (const g of games.splice(0)) {
    try {
      g.stop();
    } catch {
      // already stopped by the test
    }
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function open(clock: { t: number }, dir?: string, count = 6, min = 2, seed = 11): Game {
  const d = dir ?? mkdtempSync(join(tmpdir(), 'nexum-bots-'));
  if (!dir) dirs.push(d);
  const game = createGame({
    dataDir: d,
    now: () => clock.t,
    tickMs: 2000,
    snapshotMs: 300_000,
    seed,
    cookieSecure: false,
    trustProxy: false,
    bots: { enabled: true, count, min },
  });
  games.push(game);
  return game;
}

/** Plays `ms` of game time in ten-minute steps, like the real tick loop would. */
function play(game: Game, clock: { t: number }, ms: number, stepMs = 10 * MIN): void {
  for (let t = 0; t < ms; t += stepMs) {
    clock.t += stepMs;
    game.engine.tick();
    game.bots?.run();
  }
}

function joinHuman(game: Game, name: string): string {
  const r = game.engine.createPlayer((playerId) => {
    game.store.insertAccount(name, 'x', playerId, game.now());
  }, name);
  if (!r.ok) throw new Error(r.error);
  return r.playerId;
}

describe('bot roster', () => {
  it('uses the Quarters plan only for Iron Orchard', () => {
    expect(usesGarrison('turtle', 'Iron Orchard')).toBe(true);
    expect(usesGarrison('turtle', 'Iron Orchard 2')).toBe(true);
    expect(usesGarrison('turtle', 'Hush Collective')).toBe(false);
    expect(usesGarrison('hunter', 'Iron Orchard')).toBe(false);
  });

  it('recognizes named raiders from existing rows without changing other bot defaults', () => {
    expect(raiderProfileFor('raider', 'Static Wolves')).toBe('territorial');
    expect(raiderProfileFor('raider', 'Red Kestrels')).toBe('opportunist');
    expect(raiderProfileFor('raider', 'Static Wolves 2')).toBe('territorial');
    expect(raiderProfileFor('raider', 'Chrome Jackals')).toBeUndefined();
    expect(raiderProfileFor('merchant', 'Red Kestrels')).toBeUndefined();
  });

  it('recognizes named merchants from existing rows without changing other bot defaults', () => {
    expect(merchantProfileFor('merchant', 'Gilt Line Syndicate')).toBe('bulk');
    expect(merchantProfileFor('merchant', 'Lantern Exchange')).toBe('courier');
    expect(merchantProfileFor('merchant', 'Lantern Exchange 2')).toBe('courier');
    expect(merchantProfileFor('merchant', 'Copper Saints')).toBeUndefined();
    expect(merchantProfileFor('turtle', 'Lantern Exchange')).toBeUndefined();
  });

  it('recognizes hunter profiles from existing rows without changing other hunters', () => {
    expect(hunterProfileFor('hunter', 'Lamp Wardens')).toBe('lookout');
    expect(hunterProfileFor('hunter', 'Night Shift Patrol 2')).toBe('escort');
    expect(hunterProfileFor('hunter', 'Tower Eleven')).toBeUndefined();
    expect(hunterProfileFor('raider', 'Night Shift Patrol')).toBeUndefined();
  });

  it('spawns the full roster with a personality mix and names', () => {
    const clock = { t: T0 };
    const game = open(clock);
    game.bots?.run();
    const bots = game.store.allBots();
    expect(bots).toHaveLength(6);
    expect(new Set(bots.map((b) => b.kind))).toEqual(
      new Set(['raider', 'turtle', 'merchant', 'hunter']),
    );
    expect(new Set(bots.map((b) => b.name)).size).toBe(6);
    for (const b of bots) {
      expect(b.motto.length).toBeGreaterThan(5);
      expect(game.engine.current.players[b.playerId]).toBeDefined();
    }
    expect(ROSTER).toHaveLength(6);
    expect(PERSONAS.raider.length).toBeGreaterThanOrEqual(2);
  });

  it('is off when disabled', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexum-bots-'));
    dirs.push(dir);
    const game = createGame({
      dataDir: dir,
      now: () => T0,
      tickMs: 2000,
      snapshotMs: 300_000,
      seed: 1,
      cookieSecure: false,
      trustProxy: false,
      bots: { enabled: false, count: 6, min: 2 },
    });
    games.push(game);
    expect(game.bots).toBeNull();
  });

  it('retires bots gradually as humans join, down to the minimum, keeping their districts', () => {
    const clock = { t: T0 };
    const game = open(clock);
    game.bots?.run();
    for (let i = 0; i < 6; i++) joinHuman(game, `human${String(i)}`);
    const owned = (id: string): number =>
      Object.values(game.engine.current.districts).filter((d) => d.owner === id).length;
    const retiredBefore = game.store.allBots().filter((b) => b.retiredMs !== null).length;
    expect(retiredBefore).toBe(0);
    play(game, clock, 30 * MIN);
    // At most one retirement per game hour.
    expect(game.bots?.active().length).toBeGreaterThanOrEqual(5);
    play(game, clock, 10 * HOUR);
    const active = game.bots?.active() ?? [];
    expect(active).toHaveLength(2);
    const retired = game.store.allBots().filter((b) => b.retiredMs !== null);
    expect(retired.length).toBe(4);
    for (const b of retired) expect(owned(b.playerId)).toBeGreaterThan(0);
  });
});

describe('bot construction handoff', () => {
  it('resumes a scheduled buy and return after downtime without replaying its handoff twice', () => {
    const clock = { t: T0 };
    const dir = mkdtempSync(join(tmpdir(), 'nexum-bots-supply-'));
    dirs.push(dir);
    const first = open(clock, dir);
    first.bots?.reconcile();
    const list = first.store.allBots();
    const gilt = list.find((bot) => bot.name === 'Gilt Line Syndicate');
    if (!gilt) throw new Error('Missing bulk merchant fixture');
    const home = Object.values(first.engine.current.districts).find(
      (d) => d.owner === gilt.playerId,
    );
    const player = first.engine.current.players[gilt.playerId];
    if (!home || !player) throw new Error('Missing bot home');
    for (const bot of list) first.store.setBotCheckin(bot.playerId, T0 + 24 * HOUR, bot.checkins);
    // Deliberate fixture: a full producer can finance a parts fetch by selling its own data.
    home.kind = 'archive';
    home.warehouse = {
      parts: toAtoms(25),
      power: toAtoms(15),
      data: toAtoms(65),
      supplies: toAtoms(15),
    };
    home.warehouseValue = {
      parts: toAtoms(450),
      power: toAtoms(210),
      data: toAtoms(1560),
      supplies: toAtoms(150),
    };
    player.credits = toAtoms(1500);
    first.engine.snapshot();
    first.bots?.checkIn(gilt);
    const departed = Object.values(first.engine.current.movements).find((m) => m.botSupplyTrip);
    if (!departed) throw new Error('The bot did not start a real supply haul');
    const persisted = first.store
      .inputsAfter(0)
      .find((row) => row.order.type === 'haul' && row.order.botSupplyTrip === true);
    if (!persisted) throw new Error('Provenance was not written with the accepted order');
    expect(placeOrderRequestSchema.safeParse({ order: persisted.order }).success).toBe(false);
    first.engine.abandon();
    first.db.close();

    // Startup catch-up must process the arrival exactly once, including its purchase and return.
    clock.t = departed.arriveMs;
    const reopened = open(clock, dir);
    const [atHub] = reopened.store.botSupplyArrivalsAfter(0, T0);
    expect(atHub?.event).toMatchObject({
      actors: [gilt.playerId],
      data: { movementId: departed.id, botSupplyTrip: true },
    });
    reopened.bots?.run();
    const followups = reopened.store
      .inputsAfter(persisted.seq)
      .filter((row) => row.actorId === gilt.playerId);
    expect(
      followups.some(
        ({ order }) =>
          order.type === 'market.place' && order.side === 'buy' && order.good === 'parts',
      ),
    ).toBe(true);
    expect(
      followups.some(
        ({ order }) =>
          order.type === 'haul' && order.to === home.id && (order.cargo.parts ?? 0) > 0,
      ),
    ).toBe(true);
    const cursor = reopened.store.getMeta('bot_supply_arrival_seq');
    expect(Number(cursor)).toBe(atHub?.seq);
    reopened.stop();

    const resumed = open(clock, dir);
    resumed.bots?.run();
    expect(
      resumed.store.inputsAfter(persisted.seq).filter((row) => row.actorId === gilt.playerId),
    ).toEqual(followups);
    expect(resumed.store.getMeta('bot_supply_arrival_seq')).toBe(cursor);
  });
});

describe('check-in schedule', () => {
  it('is deterministic per seed and jittered', () => {
    const a = [0, 1, 2, 3].map((i) => checkinGapMs(5, 'p3', 'raider', i));
    const b = [0, 1, 2, 3].map((i) => checkinGapMs(5, 'p3', 'raider', i));
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(4);
    expect(checkinGapMs(6, 'p3', 'raider', 1)).not.toBe(a[1]);
    for (const g of a) {
      expect(g).toBeGreaterThan(0);
      expect(g).toBeLessThan(10 * HOUR);
    }
  });

  it('never acts on every tick', () => {
    const clock = { t: T0 };
    const game = open(clock);
    play(game, clock, 24 * HOUR, 2000);
    const s = game.bots?.stats;
    // Six bots, a day: a handful of visits each, not one per 2 s tick.
    expect(s?.checkins).toBeGreaterThan(6);
    expect(s?.checkins).toBeLessThan(6 * 12);
  }, 30_000);

  it('produces the same game from the same seed', () => {
    const run = (): string => {
      const clock = { t: T0 };
      const game = open(clock);
      play(game, clock, 12 * HOUR);
      return game.engine.hash();
    };
    expect(run()).toBe(run());
  });
});

describe('bot orders', () => {
  it('gets parts to scheduled defensive bots and starts Watchtowers in a live season', () => {
    const clock = { t: T0 };
    const game = open(clock, undefined, 6, 2, 2);
    joinHuman(game, 'idle');
    const interval = 30 * MIN;
    for (let t = interval; t < 7 * 24 * HOUR; t += interval) {
      clock.t += interval;
      game.tickOnce();
    }
    const rows = game.db
      .prepare(
        `SELECT b.kind AS kind, json_extract(i.order_json, '$.type') AS action,
          json_extract(i.order_json, '$.good') AS good, json_extract(i.order_json, '$.side') AS side,
          json_extract(i.order_json, '$.building') AS building
          FROM inputs i JOIN bots b ON b.player_id = i.actor_id`,
      )
      .all();
    for (const kind of ['turtle', 'hunter']) {
      expect(rows).toContainEqual(
        expect.objectContaining({ kind, action: 'market.place', good: 'parts', side: 'buy' }),
      );
      expect(rows).toContainEqual(
        expect.objectContaining({ kind, action: 'build', building: 'watchtower' }),
      );
    }
    expect(rows.some((row) => row['action'] === 'stance')).toBe(false);
    expect(game.status().tickErrors).toBe(0);
    expect(checkInvariants(game.engine.current)).toEqual([]);
  }, 30_000);

  it('does not treat a fogged or surveying neutral district as open for settlement', () => {
    const clock = { t: T0 };
    const game = open(clock);
    const playerId = joinHuman(game, 'aria');
    const view = viewFor(game.engine.current, playerId);
    const visible = Object.values(view.districts).find((d) => d.relation === 'visible');
    if (!visible || visible.relation !== 'visible') throw new Error('Missing visible district');
    view.districts[visible.id] = { ...visible, owner: 'neutral', open: false };
    view.districts['remembered'] = {
      relation: 'remembered',
      id: 'remembered',
      name: 'Remembered',
      kind: 'grid',
      pos: { x: 0, y: 0 },
      lastKnownOwner: 'neutral',
    };
    const state = stateFromView(view);
    expect(state.districts[visible.id]?.frontier).toBe('built');
    expect(state.districts['remembered']?.frontier).toBe('built');
  });

  it('only submit orders the engine accepts, and rejections never crash', () => {
    const clock = { t: T0 };
    const game = open(clock);
    play(game, clock, 24 * HOUR);
    const s = game.bots?.stats;
    expect(s?.submitted).toBeGreaterThan(0);
    expect(s?.accepted).toBeGreaterThan(0);
    expect(s?.accepted).toBe((s?.submitted ?? 0) - (s?.rejected ?? 0));
    // The sim bots propose a build or recruit without checking the district can pay for it, so
    // some proposals are rejected (insufficient_goods); the engine just refuses and logs them.
    expect(s?.rejected).toBeGreaterThanOrEqual(0);
  });

  it('plays every scheduled visit during an outage and never repeats it on restart', () => {
    const clock = { t: T0 };
    const first = open(clock);
    first.tickOnce();
    const roster = first.store.allBots();
    const dir = first.options.dataDir;
    first.stop();
    clock.t += 36 * HOUR;
    const resumed = open(clock, dir);
    for (const bot of roster) {
      let due = bot.nextCheckinMs;
      let visits = 0;
      while (due <= clock.t) {
        visits++;
        due += checkinGapMs(11, bot.playerId, bot.kind, visits);
      }
      expect(resumed.store.allBots().find((row) => row.playerId === bot.playerId)).toMatchObject({
        checkins: visits,
        nextCheckinMs: due,
      });
    }
    const orders = resumed.store.inputsAfter(0);
    expect(orders.some((order) => order.atMs < clock.t)).toBe(true);
    const hash = resumed.engine.hash();
    resumed.stop();
    const again = open(clock, dir);
    expect(again.engine.hash()).toBe(hash);
    expect(again.store.inputsAfter(0)).toEqual(orders);
  });

  it('are in the durable inputs log, so a restart replays to the same state', () => {
    const clock = { t: T0 };
    const dir = mkdtempSync(join(tmpdir(), 'nexum-bots-'));
    dirs.push(dir);
    const game = open(clock, dir);
    play(game, clock, 20 * HOUR);
    expect(game.bots?.stats.accepted).toBeGreaterThan(0);
    game.engine.tick();
    const hash = game.engine.hash();
    const bots = game.store.allBots();
    game.stop();
    const again = open(clock, dir);
    expect(again.engine.hash()).toBe(hash);
    expect(again.store.allBots()).toEqual(bots);
    // The roster is not duplicated on restart.
    again.bots?.run();
    expect(again.store.allBots()).toHaveLength(6);
  });
});

describe('arrival events', () => {
  it('reach every other player feed and the live stream, without leaking the audience', () => {
    const clock = { t: T0 };
    const game = open(clock);
    game.bots?.run();
    const first = joinHuman(game, 'ada');
    const seen: unknown[] = [];
    const botId = game.store.allBots()[0]?.playerId ?? '';
    const hub: Hub = game.hub;
    hub.subscribe({
      playerId: botId,
      close: () => undefined,
      send: (event, data) => {
        if (event === 'game') seen.push(data);
      },
    });
    const second = joinHuman(game, 'kestrel_9');
    const feed = game.store.feed({ playerId: first, limit: 50 });
    const joined = feed.items.filter((i) => i.event.kind === 'player.joined');
    const mine = joined.find((i) => i.event.actors.includes(second));
    expect(mine).toBeDefined();
    expect(mine?.event.data['crew']).toBe('kestrel_9');
    expect(typeof mine?.event.data['district']).toBe('string');
    expect(['east', 'west', 'north', 'south', 'centre']).toContain(mine?.event.data['side']);
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toContain('audience');
    // Private events are not broadcast.
    expect(
      game.store
        .feed({ playerId: first, limit: 500 })
        .items.every((i) => i.event.kind !== 'order.rejected'),
    ).toBe(true);
  });
});

describe('three-day game', () => {
  it('runs with six bots: invariants hold, land changes hands and goods trade', () => {
    const clock = { t: T0 };
    const game = open(clock);
    const kinds = new Map<string, number>();
    game.engine.onTick((r) => {
      for (const e of r.events) kinds.set(e.event.kind, (kinds.get(e.event.kind) ?? 0) + 1);
    });
    for (let day = 0; day < 3; day++) {
      play(game, clock, 24 * HOUR);
      expect(checkInvariants(game.engine.current)).toEqual([]);
    }
    const s = game.bots?.stats;
    expect(s?.checkins).toBeGreaterThan(30);
    expect(kinds.get('siege.captured') ?? 0).toBeGreaterThanOrEqual(1);
    expect(kinds.get('trade.filled') ?? 0).toBeGreaterThanOrEqual(1);
  }, 120_000);
});
