import { describe, expect, it } from 'vitest';
import { MS_PER_MINUTE, balance, toAtoms } from './balance.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { seenEnemyAmbushEdges, sightOf, viewFor } from './fog.js';
import { haulFuelFor } from './fuel.js';
import { hashState } from './hash.js';
import { checkInvariants } from './invariants.js';
import { validateOrder } from './orders.js';
import { shortestRoute, shortestRouteAvoiding, travelMs } from './routing.js';
import { step } from './step.js';
import type { GameState, Input, Movement, Order } from './types.js';

const home = 'd2_1';
const otherHome = 'd0_0';
const hub = 'hubW';

function district(state: GameState, id: string) {
  const d = state.districts[id];
  if (!d) throw new Error(`missing district ${id}`);
  return d;
}

function setup() {
  const state = scenario();
  for (const id of [home, otherHome]) {
    const d = district(state, id);
    d.warehouse.parts = toAtoms(30);
    d.warehouseValue.parts = toAtoms(30) * 1800;
  }
  return state;
}

function haul(
  state: GameState,
  changes: Partial<Extract<Order, { type: 'haul' }>> = {},
  actorId = 'p1',
): Input {
  const [crewId] = crewsOf(state, actorId);
  if (!crewId) throw new Error('missing hauling crew');
  return {
    actorId,
    order: {
      type: 'haul',
      carrierId: vanOf(state, actorId),
      crewIds: [crewId],
      to: hub,
      cargo: { parts: 10 },
      ...changes,
    },
  };
}

function started(state: GameState, input: Input) {
  const dispatch = step(state, [input], state.nowMs);
  const movement = Object.values(dispatch.state.movements).find(
    (m) => m.kind === 'haul' && m.owner === input.actorId,
  );
  if (!movement) throw new Error('missing haul movement');
  return { ...dispatch, movement };
}

function ambush(state: GameState, raider: string, [a, b]: readonly [string, string], hours = 8) {
  const crewId = crewsOf(state, raider).at(-1);
  if (!crewId) throw new Error('missing raider');
  const sent = step(
    state,
    [{ actorId: raider, order: { type: 'raid', carrierId: null, crewIds: [crewId], a, b, hours } }],
    state.nowMs,
  ).state;
  const launch = Object.values(sent.movements).find(
    (m) => m.owner === raider && (m.kind === 'raid' || m.kind === 'ambush'),
  );
  if (!launch) throw new Error('missing raid movement');
  const armed = launch.kind === 'ambush' ? sent : step(sent, [], launch.arriveMs).state;
  const active = armed.movements[launch.id];
  if (active?.kind !== 'ambush' || !active.raid) throw new Error('missing active ambush');
  return { armed, active };
}

function path(state: GameState, from = home, to = hub) {
  const route = shortestRoute(state.graph, from, to);
  if (!route) throw new Error('missing standard route');
  return route;
}

function firstStreet(route: string[]): [string, string] {
  const [a, b] = route;
  if (!a || !b) throw new Error('missing first street');
  return [a, b];
}

function touches(m: Movement, [a, b]: readonly [string, string]): boolean {
  return m.route.some(
    (part, i) => (part === a && m.route[i + 1] === b) || (part === b && m.route[i + 1] === a),
  );
}

describe('haul detours around visible ambushes', () => {
  it('uses the same public spots as the UI and prepays the longer chosen route for both legs', () => {
    const state = setup();
    const direct = path(state);
    const street = firstStreet(direct.route);
    const { armed } = ambush(state, 'p2', street);
    const view = viewFor(armed, 'p1');
    expect(view.ambushes).toHaveLength(1);
    const seenEdges = view.ambushes.map((a) => a.edge);
    const detour = shortestRouteAvoiding(armed.graph, home, hub, seenEdges);
    if (!detour) throw new Error('expected detour');
    expect(seenEnemyAmbushEdges(armed, 'p1')).toEqual(seenEdges);
    expect(shortestRouteAvoiding(armed.graph, home, hub, [[street[1], street[0]], street])).toEqual(
      detour,
    );
    expect(detour.lengthM).toBeGreaterThan(direct.lengthM);
    const needed = haulFuelFor('van', detour.lengthM, true);
    const backup = district(armed, 'd3_1');
    backup.warehouse.power = 0;
    backup.warehouseValue.power = 0;
    const source = district(armed, home);
    source.warehouse.power = needed - 1;
    source.warehouseValue.power = 0;
    const orders = {
      returnHome: true,
      sellOnArrival: { good: 'parts', minPrice: balance.market.maxPrice },
    } as const;
    const safe = haul(armed, { ...orders, avoidAmbushes: true });
    expect(validateOrder(armed, haul(armed, orders))).toEqual({ ok: true });
    expect(validateOrder(armed, safe)).toEqual({ ok: false, error: 'no_fuel' });
    source.warehouse.power += 1;
    const van = armed.carriers[vanOf(armed, 'p1')];
    if (!van) throw new Error('missing hauling van');
    van.wear = 44;
    const { state: sent, movement } = started(armed, safe);
    expect(movement).toMatchObject({ ...detour, avoidAmbushes: true, fuel: needed });
    expect(movement.arriveMs - movement.departMs).toBe(travelMs(detour.lengthM, 'van', 44));
    expect(touches(movement, street)).toBe(false);
    expect(district(sent, home).warehouse.power).toBe(0);
    expect(viewFor(sent, 'p1').movements[movement.id]).toMatchObject({ avoidAmbushes: true });
    expect(viewFor(sent, 'p2').movements[movement.id]).toBeUndefined();
    expect(JSON.stringify(viewFor(sent, 'p2').convoys)).not.toContain('avoidAmbushes');
    const arrived = step(sent, [], movement.arriveMs);
    const back = Object.values(arrived.state.movements).find((m) => m.emptyReturn);
    if (!back) throw new Error('missing prepaid detour return');
    expect(back).toMatchObject({
      avoidAmbushes: true,
      route: [...detour.route].reverse(),
      lengthM: detour.lengthM,
    });
    expect(back.fuel).toBeUndefined();
    expect(back.arriveMs - back.departMs).toBe(
      travelMs(detour.lengthM, 'van', 44 + balance.wear.perTrip),
    );
    const event = arrived.events.find((e) => e.kind === 'arrived' && e.actors.includes('p1'));
    expect(event).toMatchObject({ actors: ['p1'], data: { avoidAmbushes: true } });
    expect(event?.data['autoSale']).toMatchObject({ status: 'placed', qty: 10, remaining: 10 });
    expect(arrived.events.some((e) => e.kind === 'raid.hit')).toBe(false);
    const done = step(arrived.state, [], back.arriveMs);
    expect(
      done.events.find((e) => e.kind === 'arrived' && e.actors.includes('p1'))?.data,
    ).toMatchObject({ avoidAmbushes: true, autoReturn: 'finished' });
    expect(district(done.state, home).warehouse.power).toBe(0);
    expect(checkInvariants(done.state)).toEqual([]);
  });

  it('does not detour around an unseen enemy or give it away by rejecting dispatch', () => {
    const state = setup();
    const direct = path(state, otherHome, 'hubE');
    const visible = sightOf(state, 'p2');
    const hidden = direct.route.flatMap((a, i) => {
      const b = direct.route[i + 1];
      return b && !visible.has(a) && !visible.has(b) ? [[a, b] as const] : [];
    })[0];
    if (!hidden) throw new Error('missing hidden street on route');
    for (const crew of Object.values(state.crews)) crew.strength = crew.owner === 'p1' ? 500 : 1;
    const { armed, active } = ambush(state, 'p1', hidden);
    expect(viewFor(armed, 'p2').ambushes).toEqual([]);
    const pick = haul(armed, { to: 'hubE', avoidAmbushes: true }, 'p2');
    expect(validateOrder(armed, pick)).toEqual({ ok: true });
    const { state: sent, movement } = started(armed, pick);
    expect(movement.route).toEqual(direct.route);
    expect(
      sent.queue.some(
        (event) =>
          event.kind === 'raid.strike' &&
          event.movementId === active.id &&
          event.targetId === movement.id,
      ),
    ).toBe(true);
    const arrived = step(sent, [], movement.arriveMs);
    expect(arrived.events.some((e) => e.kind === 'raid.hit')).toBe(true);
  });

  it('ignores friendly ambushes and excludes expired enemy sightings at exact expiry', () => {
    const state = setup();
    const direct = path(state);
    const street = firstStreet(direct.route);
    const own = ambush(state, 'p1', street);
    expect(viewFor(own.armed, 'p1').ambushes).toEqual([]);
    expect(started(own.armed, haul(own.armed, { avoidAmbushes: true })).movement.route).toEqual(
      direct.route,
    );
    const enemy = ambush(state, 'p2', street, 1);
    const beforeExpiry = clone(enemy.armed);
    const expiring = beforeExpiry.movements[enemy.active.id]?.raid;
    if (!expiring) throw new Error('missing ambush metadata');
    expiring.untilMs = beforeExpiry.nowMs;
    expect(viewFor(beforeExpiry, 'p1').ambushes).toEqual([]);
    expect(
      started(beforeExpiry, haul(beforeExpiry, { avoidAmbushes: true })).movement.route,
    ).toEqual(direct.route);
  });

  it('distinguishes a disconnected road network from a normal route with no clear detour', () => {
    const state = setup();
    const direct = path(state);
    const street = firstStreet(direct.route);
    const { armed } = ambush(state, 'p2', street);
    armed.graph.edges = armed.graph.edges.filter((e) =>
      direct.route.some(
        (a, i) =>
          (e.a === a && e.b === direct.route[i + 1]) || (e.b === a && e.a === direct.route[i + 1]),
      ),
    );
    expect(validateOrder(armed, haul(armed))).toEqual({ ok: true });
    expect(validateOrder(armed, haul(armed, { avoidAmbushes: true }))).toEqual({
      ok: false,
      error: 'no_clear_route',
    });
    armed.graph.edges = armed.graph.edges.filter((e) => e.a !== home && e.b !== home);
    expect(validateOrder(armed, haul(armed, { avoidAmbushes: true }))).toEqual({
      ok: false,
      error: 'no_route',
    });
  });

  it('keeps a sealed route across expiry even if the two legs cross different sight windows', () => {
    const state = setup();
    const direct = path(state);
    const { armed, active } = ambush(state, 'p2', firstStreet(direct.route), 1);
    if (!active.raid) throw new Error('missing ambush expiry');
    const untilMs = active.raid.untilMs;
    const before = step(armed, [], untilMs - MS_PER_MINUTE).state;
    const order = haul(before, { avoidAmbushes: true, returnHome: true });
    const { state: sent, movement } = started(before, order);
    expect(movement.route).not.toEqual(direct.route);
    const expired = step(clone(sent), [], untilMs);
    expect(viewFor(expired.state, 'p1').ambushes).toEqual([]);
    expect(expired.state.movements[movement.id]?.route).toEqual(movement.route);
    const drop = step(expired.state, [], movement.arriveMs);
    const back = Object.values(drop.state.movements).find((m) => m.emptyReturn);
    if (!back) throw new Error('missing return movement');
    expect(back.route).toEqual([...movement.route].reverse());
    const resumed = step(clone(drop.state), [], back.arriveMs);
    const whole = step(before, [order], back.arriveMs);
    expect(hashState(resumed.state)).toBe(hashState(whole.state));
  });

  it('does not reroute when a second enemy ambush is set on the sealed detour after dispatch', () => {
    const state = setup();
    const { armed } = ambush(state, 'p2', firstStreet(path(state).route));
    const { state: sent, movement } = started(armed, haul(armed, { avoidAmbushes: true }));
    const a = movement.route.at(-2);
    const b = movement.route.at(-1);
    const crewId = crewsOf(sent, 'p2')[0];
    if (!a || !b || !crewId) throw new Error('missing last street or second raider');
    const raid = step(
      sent,
      [
        {
          actorId: 'p2',
          order: {
            type: 'raid',
            carrierId: vanOf(sent, 'p2'),
            crewIds: [crewId],
            a,
            b,
            hours: 8,
          },
        },
      ],
      sent.nowMs,
    ).state;
    const moving = Object.values(raid.movements).find((m) => m.kind === 'raid' && m.owner === 'p2');
    if (!moving) throw new Error('missing second ambush advance');
    const threat = step(raid, [], moving.arriveMs).state;
    expect(viewFor(threat, 'p1').ambushes.map((ambush) => ambush.id)).toContain(moving.id);
    expect(threat.movements[movement.id]?.route).toEqual(movement.route);
    expect(
      threat.queue.some(
        (event) =>
          event.kind === 'raid.strike' &&
          event.targetId === movement.id &&
          event.movementId === moving.id,
      ),
    ).toBe(true);
  });

  it('keeps old no-flag and false routes exactly alike and still delivers tagged contracts', () => {
    const state = setup();
    const known = ambush(state, 'p2', firstStreet(path(state).route));
    const normal = started(known.armed, haul(known.armed));
    const optedOut = started(known.armed, haul(known.armed, { avoidAmbushes: false }));
    expect(hashState(optedOut.state)).toBe(hashState(normal.state));
    expect(optedOut.movement).not.toHaveProperty('avoidAmbushes');
    expect(normal.movement.route).toEqual(path(state).route);
    const posted = step(
      known.armed,
      [
        {
          actorId: 'p2',
          order: { type: 'contract.post', hub, good: 'parts', qty: 10, reward: 300, hours: 12 },
        },
      ],
      known.armed.nowMs,
    ).state;
    const contractId = Object.values(posted.contracts).find((c) => c.poster === 'p2')?.id;
    if (!contractId) throw new Error('missing contract');
    const taken = step(
      posted,
      [{ actorId: 'p1', order: { type: 'contract.take', contractId } }],
      posted.nowMs,
    ).state;
    const safe = started(taken, haul(taken, { contractId, avoidAmbushes: true }));
    expect(safe.movement.route).not.toEqual(normal.movement.route);
    const delivery = step(safe.state, [], safe.movement.arriveMs);
    expect(delivery.events.find((e) => e.kind === 'contract.done')?.data).toMatchObject({
      contractId,
      accepted: 10,
    });
    expect(delivery.events.some((e) => e.kind === 'raid.hit')).toBe(false);
  });
});
