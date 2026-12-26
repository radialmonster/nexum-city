import { describe, expect, it } from 'vitest';
import { balance, toAtoms } from './balance.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { fuelFor } from './fuel.js';
import { hashState } from './hash.js';
import { validateOrder } from './orders.js';
import { shortestRoute } from './routing.js';
import { step } from './step.js';
import type { GameState, Order, SimEvent } from './types.js';

const home = 'd2_1';
const hub = 'hubW';
const owner = 'p1';
type Fetch = Extract<Order, { type: 'haul.fetch' }>;

function need<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error('Missing collection fixture');
  return value;
}

function setup() {
  const state = scenario();
  const district = need(state.districts[home]);
  district.kind = 'residential';
  district.warehouse = { parts: toAtoms(40), data: 0, supplies: toAtoms(60), power: toAtoms(20) };
  district.warehouseValue.power = toAtoms(20) * 1300;
  const p = need(state.players[owner]);
  p.stash[hub] = { parts: 0, power: 0, data: toAtoms(14.25), supplies: 0 };
  p.stashValue[hub] = { parts: 0, power: 0, data: toAtoms(14.25) * 1200, supplies: 0 };
  const order: Fetch = {
    type: 'haul.fetch',
    hub,
    crewId: need(crewsOf(state, owner)[0]),
    carrierId: vanOf(state, owner),
    good: 'data',
    qty: 10,
  };
  return { state, district, order };
}

function movement(state: GameState) {
  return need(Object.values(state.movements).find((m) => m.owner === owner));
}

function dispatch(state: GameState, order: Fetch) {
  return step(state, [{ actorId: owner, order }], state.nowMs).state;
}

const report = (events: SimEvent[]) =>
  events.find((e) => e.kind === 'arrived')?.data['hubCollection'];

describe('one round trip to collect existing stock at a hub', () => {
  it('prepays both fuel legs, loads only at the hub, and offloads normally without a second order', () => {
    const { state, district, order } = setup();
    const input = { ...order, makeRoom: 'supplies' } as const;
    const sent = dispatch(state, input);
    const outbound = movement(sent);
    const route = need(shortestRoute(state.graph, home, hub));
    const fuel = fuelFor('van', route.lengthM) * 2;
    expect(outbound.kind).toBe('move');
    expect(need(sent.players[owner]).stash[hub]).toEqual(need(state.players[owner]).stash[hub]);
    expect(need(sent.districts[home]).warehouse.power).toBe(district.warehouse.power - fuel);
    expect(viewFor(sent, owner).movements[outbound.id]?.hubCollection).toEqual({
      good: 'data',
      qty: 10,
      makeRoom: 'supplies',
    });
    expect(viewFor(sent, 'p2').movements[outbound.id]).toBeUndefined();
    const atHub = step(sent, [], outbound.arriveMs);
    const inbound = movement(atHub.state);
    expect(report(atHub.events)).toEqual({
      status: 'collected',
      good: 'data',
      qty: 10,
      wanted: 10,
      home,
    });
    expect(inbound).toMatchObject({
      kind: 'haul',
      from: hub,
      to: home,
      carrierId: order.carrierId,
      crewIds: [order.crewId],
      cargo: { data: toAtoms(10) },
      makeRoom: 'supplies',
    });
    expect(inbound.route).toEqual([...outbound.route].reverse());
    expect(inbound.value.data).toBe(toAtoms(10) * 1200 + fuel * 1300);
    expect(atHub.state.players[owner]?.stash[hub]?.data).toBe(toAtoms(4.25));
    const finished = step(atHub.state, [], inbound.arriveMs);
    expect(finished.state.districts[home]?.warehouse.data).toBe(toAtoms(10));
    expect(finished.state.districts[home]?.warehouse.power).toBe(district.warehouse.power - fuel);
    expect(finished.state.crews[order.crewId]?.loc).toEqual({ at: home });
    expect(Object.values(finished.state.movements)).toHaveLength(0);
    expect(hashState(step(dispatch(state, input), [], inbound.arriveMs).state)).toBe(
      hashState(finished.state),
    );
    // An ordinary recall of the loaded leg brings the stock back to the hub, not to home.
    const recalled = step(
      atHub.state,
      [{ actorId: owner, order: { type: 'recall', movementId: inbound.id } }],
      inbound.arriveMs,
    );
    expect(recalled.state.players[owner]?.stash[hub]?.data).toBe(toAtoms(14.25));
    expect(recalled.state.districts[home]?.warehouse.data).toBe(0);
    expect(recalled.events.find((e) => e.kind === 'arrived')?.data['spaceMade']).toBeUndefined();
  });

  it('collects only whole stock left after another action, or returns empty when none is left', () => {
    const { state, order } = setup();
    const sent = dispatch(state, order);
    const outbound = movement(sent);
    for (const remove of [10, 14]) {
      const atHub = step(
        sent,
        [
          {
            actorId: owner,
            order: {
              type: 'market.place',
              hub,
              side: 'sell',
              good: 'data',
              qty: remove,
              price: balance.market.maxPrice,
            },
          },
        ],
        outbound.arriveMs,
      );
      const returned = movement(atHub.state);
      expect(report(atHub.events)).toMatchObject({
        status: remove === 14 ? 'empty' : 'collected',
        qty: 14 - remove,
      });
      expect(returned.kind).toBe(remove === 14 ? 'move' : 'haul');
      expect(returned.cargo.data).toBe(toAtoms(14 - remove));
      expect(atHub.state.players[owner]?.stash[hub]?.data).toBe(toAtoms(0.25));
    }
  });

  it('resolves two same-time collectors deterministically without reserving or duplicating stock', () => {
    const { state, order } = setup();
    const p = need(state.players[owner]);
    const stashed = need(p.stash[hub]);
    stashed.data = toAtoms(8.25);
    need(p.stashValue[hub]).data = stashed.data * 1200;
    const second = need(crewsOf(state, owner)[1]);
    const a = { ...order, carrierId: null, qty: 5, makeRoom: 'supplies' } as const;
    const b = { ...a, crewId: second };
    const sent = step(
      state,
      [
        { actorId: owner, order: a },
        { actorId: owner, order: b },
      ],
      state.nowMs,
    ).state;
    expect(Object.values(sent.movements)).toHaveLength(2);
    expect(sent.players[owner]?.stash[hub]?.data).toBe(toAtoms(8.25));
    const arrives = movement(sent).arriveMs;
    const final = step(sent, [], arrives + (arrives - sent.nowMs));
    const amounts = final.events.map((e) => e.data['hubCollection']).filter(Boolean);
    expect(amounts).toEqual([
      expect.objectContaining({ qty: 5 }),
      expect.objectContaining({ qty: 3 }),
    ]);
    expect(final.state.players[owner]?.stash[hub]?.data).toBe(toAtoms(0.25));
    expect(final.state.districts[home]?.warehouse.data).toBe(toAtoms(8));
    expect(Object.values(final.state.movements)).toHaveLength(0);
  });

  it('never collects on recall or following loss of the dispatch warehouse', () => {
    const { state, order } = setup();
    const sent = dispatch(state, order);
    const m = movement(sent);
    const recalled = step(
      sent,
      [{ actorId: owner, order: { type: 'recall', movementId: m.id } }],
      m.arriveMs,
    );
    expect(report(recalled.events)).toBeUndefined();
    expect(recalled.state.players[owner]?.stash[hub]?.data).toBe(toAtoms(14.25));
    const lost = clone(sent);
    need(lost.districts[home]).owner = 'p2';
    const finished = step(lost, [], m.arriveMs);
    expect(report(finished.events)).toMatchObject({ status: 'origin_lost', qty: 0 });
    expect(finished.state.players[owner]?.stash[hub]?.data).toBe(toAtoms(14.25));
    expect(finished.state.crews[order.crewId]?.loc).toEqual({ at: hub });
    expect(Object.values(finished.state.movements)).toHaveLength(0);
  });

  it('checks owned origin, stash, capacity, warehouse choice and both legs of fuel before accepting', () => {
    const { state, order } = setup();
    const bad = (edit: Partial<Fetch>, error: string) =>
      expect(validateOrder(state, { actorId: owner, order: { ...order, ...edit } })).toEqual({
        ok: false,
        error,
      });
    bad({ hub: 'd3_1' }, 'hub_collection_unavailable');
    bad({ carrierId: null }, 'over_capacity');
    bad({ qty: 15 }, 'insufficient_goods');
    bad({ makeRoom: 'data' }, 'delivery_space_unavailable');
    bad({ qty: 0 }, 'bad_quantity');
    const route = need(shortestRoute(state.graph, home, hub));
    need(state.districts[home]).warehouse.power = fuelFor('van', route.lengthM);
    need(state.districts['d3_1']).warehouse.power = 0;
    bad({}, 'no_fuel');
    expect(
      validateOrder(state, { actorId: owner, order: { ...order, carrierId: null, qty: 5 } }).ok,
    ).toBe(true);
  });
});
