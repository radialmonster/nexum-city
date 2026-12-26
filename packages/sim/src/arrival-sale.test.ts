import { describe, expect, it } from 'vitest';
import { MS_PER_HOUR, balance, toAtoms } from './balance.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { hashState } from './hash.js';
import { checkInvariants } from './invariants.js';
import { civicBid } from './market.js';
import { validateOrder } from './orders.js';
import { shortestRoute } from './routing.js';
import { step } from './step.js';
import type { GameState, Input, Movement, Order, SimEvent } from './types.js';

const actor = 'p1';
const home = 'd2_1';
const hub = 'hubW';
const highLimit = balance.market.maxPrice;
const sellOnArrival = { good: 'parts', minPrice: highLimit } as const;

function player(state: GameState) {
  const p = state.players[actor];
  if (!p) throw new Error('missing hauling player');
  return p;
}

function setup() {
  const state = scenario();
  const p = player(state);
  p.stash[hub] = { parts: toAtoms(17), power: toAtoms(2), data: 0, supplies: 0 };
  p.stashValue[hub] = { parts: toAtoms(17) * 1100, power: toAtoms(2) * 1500, data: 0, supplies: 0 };
  return state;
}

function haul(state: GameState, changes: Partial<Extract<Order, { type: 'haul' }>> = {}) {
  const [crew] = crewsOf(state, actor);
  if (!crew) throw new Error('missing hauling crew');
  const order: Extract<Order, { type: 'haul' }> = {
    type: 'haul',
    crewIds: [crew],
    carrierId: vanOf(state, actor),
    to: hub,
    cargo: { parts: 10, power: 2 },
    ...changes,
  };
  return { actorId: actor, order };
}

function legit(state: GameState, change: Partial<Extract<Order, { type: 'haul' }>> = {}) {
  return haul(state, { sellOnArrival, ...change });
}

function movements(state: GameState, kind: Movement['kind']) {
  const movement = Object.values(state.movements).find((m) => m.kind === kind && m.owner === actor);
  if (!movement) throw new Error(`missing ${kind} movement`);
  return movement;
}

function launch(state: GameState, order: Input = legit(state)) {
  const sent = step(state, [order], state.nowMs).state;
  return { sent, movement: movements(sent, 'haul') };
}

function book(state: GameState) {
  const selected = state.markets[hub]?.parts;
  if (!selected) throw new Error('missing parts book');
  return selected;
}

const arrival = (events: SimEvent[]) =>
  events.find((e) => e.kind === 'arrived' && e.actors.includes(actor));

function ambushed(): GameState {
  const state = setup();
  const route = shortestRoute(state.graph, home, hub);
  const [a, b] = route?.route ?? [];
  if (!a || !b) throw new Error('missing starting street');
  for (const crew of Object.values(state.crews)) crew.strength = crew.owner === 'p2' ? 500 : 1;
  const first = step(
    state,
    [
      {
        actorId: 'p2',
        order: {
          type: 'raid',
          carrierId: vanOf(state, 'p2'),
          crewIds: crewsOf(state, 'p2'),
          a,
          b,
          hours: 8,
        },
      },
    ],
    state.nowMs,
  ).state;
  const road = Object.values(first.movements).find((m) => m.kind === 'raid');
  if (!road) throw new Error('missing en-route raiders');
  const ready = step(first, [], road.arriveMs).state;
  expect(Object.values(ready.movements).some((m) => m.kind === 'ambush')).toBe(true);
  return ready;
}

describe('one-shot sale on arrival', () => {
  it('validates the haul route, contract exclusion, cargo good, and integer limit bounds at dispatch', () => {
    const state = setup();
    const status = (edits: Partial<Extract<Order, { type: 'haul' }>>) =>
      validateOrder(state, legit(state, edits));
    for (const edits of [{ to: 'd3_1' }, { contractId: 'k1' }, { cargo: { power: 3 } }]) {
      expect(status(edits)).toEqual({ ok: false, error: 'auto_sale_unavailable' });
    }
    for (const minPrice of [0, 1.4, highLimit + 1]) {
      expect(status({ sellOnArrival: { good: 'parts', minPrice } })).toEqual({
        ok: false,
        error: 'bad_price',
      });
    }
    expect(status({ sellOnArrival: { good: 'parts', minPrice: 1 } })).toEqual({ ok: true });
    expect(status({})).toEqual({ ok: true });
    const { sent, movement } = launch(state, haul(state));
    const arrived = step(sent, [], movement.arriveMs).state;
    expect(validateOrder(arrived, legit(arrived, { to: 'hubE' }))).toEqual({
      ok: false,
      error: 'auto_sale_unavailable',
    });
  });

  it('crosses only real bid depth and rests any leftover at the limit, with exact manual cost accounting', () => {
    const state = setup();
    const instruction = legit(state, { sellOnArrival: { good: 'parts', minPrice: 1 } });
    const auto = launch(state, instruction);
    const vanilla = launch(state, haul(state));
    const at = auto.movement.arriveMs;
    const earlyAuto = step(auto.sent, [], at - 1).state;
    const earlyManual = step(vanilla.sent, [], at - 1).state;
    book(earlyAuto).bidDepth = 3;
    book(earlyManual).bidDepth = 3;
    const restingBid = civicBid(book(earlyAuto));
    const automatic = step(earlyAuto, [], at);
    const drop = step(earlyManual, [], at);
    const manual = step(
      drop.state,
      [
        {
          actorId: actor,
          order: { type: 'market.place', hub, side: 'sell', good: 'parts', price: 1, qty: 10 },
        },
      ],
      at,
    );
    const ask = book(automatic.state).asks[0];
    expect(ask).toMatchObject({ owner: actor, qty: 7, price: 1 });
    expect(automatic.events.find((e) => e.kind === 'trade.filled')?.data).toMatchObject({
      price: restingBid,
      qty: 3,
      seller: actor,
    });
    expect(arrival(automatic.events)).toMatchObject({
      actors: [actor],
      data: {
        autoSale: {
          status: 'placed',
          good: 'parts',
          minPrice: 1,
          qty: 10,
          orderId: ask?.id,
          remaining: 7,
        },
      },
    });
    expect(hashState(automatic.state)).toBe(hashState(manual.state));
    expect(player(automatic.state).stash[hub]).toMatchObject({
      parts: toAtoms(17),
      power: toAtoms(4),
    });
    expect(checkInvariants(automatic.state)).toEqual([]);
  });

  it('honors a higher limit without a fill and leaves other goods or pre-existing stash alone', () => {
    const state = setup();
    const { sent, movement } = launch(state);
    expect(viewFor(sent, actor).movements[movement.id]?.sellOnArrival).toEqual(sellOnArrival);
    expect(viewFor(sent, 'p2').movements[movement.id]).toBeUndefined();
    const done = step(sent, [], movement.arriveMs);
    expect(done.events.some((e) => e.kind === 'trade.filled')).toBe(false);
    const ask = book(done.state).asks[0];
    expect(ask).toMatchObject({ price: highLimit, qty: 10 });
    expect(arrival(done.events)?.data['autoSale']).toEqual({
      status: 'placed',
      good: 'parts',
      minPrice: highLimit,
      qty: 10,
      orderId: ask?.id,
      remaining: 10,
    });
    expect(player(done.state).stash[hub]).toMatchObject({ parts: toAtoms(17), power: toAtoms(4) });
    expect(player(done.state).credits).toBe(player(sent).credits);
  });

  it('reports a fully filled order with zero remaining and no open ask', () => {
    const start = setup();
    const { sent, movement } = launch(
      start,
      legit(start, { sellOnArrival: { good: 'parts', minPrice: 1 } }),
    );
    const done = step(sent, [], movement.arriveMs);
    expect(arrival(done.events)?.data['autoSale']).toMatchObject({
      status: 'placed',
      qty: 10,
      remaining: 0,
    });
    expect(book(done.state).asks).toEqual([]);
    expect(done.events.find((e) => e.kind === 'trade.filled')?.data).toMatchObject({
      seller: actor,
      qty: 10,
    });
  });

  it('lists only whole surviving raid-short cargo and never tops it up from stash', () => {
    const state = ambushed();
    for (const qty of [10, 1]) {
      const { sent, movement } = launch(state, legit(state, { cargo: { parts: qty } }));
      const done = step(sent, [], movement.arriveMs);
      const raid = done.events.find((e) => e.kind === 'raid.hit');
      expect(raid).toBeDefined();
      const report = arrival(done.events)?.data;
      const landed = typeof report?.['cargo'] === 'number' ? report['cargo'] : 0;
      expect(landed).toBeCloseTo(qty * 0.51, 6);
      expect(player(done.state).stash[hub]?.parts).toBe(toAtoms(17 + landed - Math.floor(landed)));
      if (qty === 1) {
        expect(report?.['autoSale']).toMatchObject({
          status: 'skipped',
          reason: 'no_whole_goods',
          qty: 0,
        });
        expect(book(done.state).asks).toEqual([]);
      } else {
        expect(report?.['autoSale']).toMatchObject({ status: 'placed', qty: 5, remaining: 5 });
        expect(book(done.state).asks[0]?.qty).toBe(5);
      }
      expect(checkInvariants(done.state)).toEqual([]);
    }
  });

  it('skips a missing book and deposits goods instead of throwing', () => {
    const { sent, movement } = launch(setup());
    const market = sent.markets[hub];
    if (!market) throw new Error('missing hub');
    Reflect.deleteProperty(market, 'parts');
    const done = step(sent, [], movement.arriveMs);
    expect(arrival(done.events)?.data['autoSale']).toMatchObject({
      status: 'skipped',
      reason: 'market_unavailable',
      qty: 10,
    });
    expect(player(done.state).stash[hub]?.parts).toBe(toAtoms(27));
  });

  it('leaves goods at the cap and still goes home, without retrying when a slot frees', () => {
    const state = setup();
    const fillSlots: Input[] = Array.from({ length: balance.market.maxOrdersPerPlayer }, () => ({
      actorId: actor,
      order: { type: 'market.place', hub, side: 'buy', good: 'parts', price: 1, qty: 1 },
    }));
    const full = step(state, fillSlots, state.nowMs).state;
    const { sent, movement } = launch(full, legit(full, { returnHome: true }));
    const landed = step(sent, [], movement.arriveMs);
    expect(arrival(landed.events)?.data).toMatchObject({
      autoSale: { status: 'skipped', reason: 'too_many_orders', qty: 10 },
      autoReturn: 'started',
    });
    expect(player(landed.state).stash[hub]?.parts).toBe(toAtoms(27));
    const back = movements(landed.state, 'move');
    expect(back.emptyReturn).toBe(true);
    expect(back.sellOnArrival).toBeUndefined();
    const existing = book(landed.state).bids[0];
    if (!existing) throw new Error('expected a slot to free');
    const retryWindow = step(
      landed.state,
      [{ actorId: actor, order: { type: 'market.cancel', orderId: existing.id } }],
      back.arriveMs + MS_PER_HOUR,
    );
    expect(book(retryWindow.state).asks).toEqual([]);
    expect(book(retryWindow.state).bids).toHaveLength(balance.market.maxOrdersPerPlayer - 1);
    expect(player(retryWindow.state).stash[hub]?.parts).toBe(toAtoms(27));
    expect(retryWindow.state.carriers[movement.carrierId ?? '']?.loc).toEqual({ at: home });
  });

  it('does not sell or send a follow-up on recall', () => {
    const start = setup();
    const { sent, movement } = launch(start, legit(start, { returnHome: true }));
    const halfway = sent.nowMs + Math.floor((movement.arriveMs - sent.nowMs) / 4);
    const recalled = step(
      sent,
      [{ actorId: actor, atMs: halfway, order: { type: 'recall', movementId: movement.id } }],
      movement.arriveMs,
    );
    expect(arrival(recalled.events)?.data).toMatchObject({ recalled: true });
    expect(arrival(recalled.events)?.data).not.toHaveProperty('autoSale');
    expect(arrival(recalled.events)?.data).not.toHaveProperty('autoReturn');
    expect(player(recalled.state).stash[hub]?.parts).toBe(toAtoms(17));
    expect(book(recalled.state).asks).toEqual([]);
  });

  it('handles successful sale and return together with exact replay across saved states', () => {
    const state = setup();
    const order = legit(state, { returnHome: true });
    const { sent, movement } = launch(state, order);
    expect(clone(sent).movements[movement.id]?.sellOnArrival).toEqual(sellOnArrival);
    const landed = step(clone(sent), [], movement.arriveMs);
    expect(arrival(landed.events)?.data).toMatchObject({
      autoSale: { status: 'placed', remaining: 10 },
      autoReturn: 'started',
    });
    const back = movements(landed.state, 'move');
    const resumed = step(clone(landed.state), [], back.arriveMs);
    const direct = step(state, [order], back.arriveMs);
    expect(hashState(resumed.state)).toBe(hashState(direct.state));
    expect([...landed.events, ...resumed.events]).toEqual(direct.events);
    expect(book(resumed.state).asks).toHaveLength(1);
    expect(arrival(resumed.events)?.data).not.toHaveProperty('autoSale');
  });
});
