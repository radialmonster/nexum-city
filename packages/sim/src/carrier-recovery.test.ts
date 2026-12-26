import { describe, expect, it } from 'vitest';
import { MS_PER_MINUTE, toAtoms } from './balance.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { fuelFor } from './fuel.js';
import { hashState } from './hash.js';
import { checkInvariants } from './invariants.js';
import { validateOrder } from './orders.js';
import { shortestRoute, travelMs } from './routing.js';
import { step } from './step.js';
import type { GameState, Input, Movement, SimEvent } from './types.js';

const actor = 'p1';
const home = 'd2_1';
const refuge = 'd3_1';
const rival = 'd0_0';

function district(state: GameState, id: string) {
  const d = state.districts[id];
  if (!d) throw new Error(`missing district ${id}`);
  return d;
}

function van(state: GameState) {
  const v = state.carriers[vanOf(state, actor)];
  if (!v) throw new Error('missing van');
  return v;
}

function pickCrew(state: GameState, index = 0) {
  const crewId = crewsOf(state, actor)[index];
  const crew = crewId ? state.crews[crewId] : undefined;
  if (!crew) throw new Error('missing crew');
  return crew;
}

function recover(state: GameState, crewId = pickCrew(state).id, carrierId = van(state).id): Input {
  return { actorId: actor, order: { type: 'carrier.recover', crewId, carrierId } };
}

function outbound(state: GameState, input = recover(state)) {
  const dispatched = step(state, [input], state.nowMs);
  const movement = Object.values(dispatched.state.movements).find(
    (m) => m.recoveryCarrierId && !m.recoveryReturn && m.recalledAtMs === undefined,
  );
  if (!movement) throw new Error('missing pickup walk');
  return { ...dispatched, movement };
}

function inbound(state: GameState) {
  const movement = Object.values(state.movements).find((m) => m.recoveryReturn);
  if (!movement) throw new Error('missing pickup return');
  return movement;
}

const report = (events: SimEvent[], m: Movement) =>
  events.find((e) => e.kind === 'arrived' && e.data['movementId'] === m.id);

function park(at = rival): GameState {
  const state = scenario();
  van(state).loc = { at };
  return state;
}

function afterLostClaim() {
  const state = scenario();
  const primary = 'd1_0';
  district(state, primary).frontier = 'open';
  for (const loc of [home, rival]) district(state, loc).warehouse.supplies = toAtoms(60);
  const sent = step(
    state,
    [actor, 'p2'].map((actorId): Input => ({
      actorId,
      order: {
        type: 'settle',
        carrierId: vanOf(state, actorId),
        crewIds: [crewsOf(state, actorId)[0] ?? ''],
        target: primary,
      },
    })),
    state.nowMs,
  ).state;
  const losing = Object.values(sent.movements).find((m) => m.owner === actor);
  if (!losing) throw new Error('missing losing settlement');
  const lost = step(sent, [], losing.arriveMs);
  expect(lost.events.find((e) => e.kind === 'settle.failed')?.data).toMatchObject({
    owner: actor,
    reason: 'taken',
  });
  expect(van(lost.state).loc).toEqual({ at: primary });
  return { state: lost.state, primary };
}

describe('one-order carrier recovery', () => {
  it('retrieves the real Van from a failed settlement, with one exact fueled leg and normal wear-adjusted ETA', () => {
    const { state, primary } = afterLostClaim();
    van(state).wear = 44;
    const crew = pickCrew(state, 1);
    const car = van(state);
    const { state: sent, movement: walk } = outbound(state, recover(state, crew.id));
    const route = shortestRoute(state.graph, home, primary);
    if (!route) throw new Error('no route for the pickup');
    const fuel = fuelFor(car.kind, route.lengthM);
    expect(walk).toMatchObject({
      kind: 'move',
      carrierId: null,
      carrierKind: 'foot',
      recoveryCarrierId: car.id,
      crewIds: [crew.id],
      route: route.route,
      fuel,
    });
    expect(walk.arriveMs - walk.departMs).toBe(travelMs(route.lengthM, 'foot'));
    expect(district(state, home).warehouse.power - district(sent, home).warehouse.power).toBe(fuel);
    expect(district(sent, home).warehouse.supplies).toBe(district(state, home).warehouse.supplies);
    expect(sent.players[actor]?.credits).toBe(state.players[actor]?.credits);
    expect(van(sent).loc).toEqual({ at: primary });
    const visible = viewFor(sent, actor).movements[walk.id];
    expect(visible).toMatchObject({ recoveryCarrierId: car.id });
    expect(JSON.stringify(viewFor(sent, 'p2'))).not.toContain('recoveryCarrierId');
    const at = step(sent, [], walk.arriveMs);
    const back = inbound(at.state);
    expect(report(at.events, walk)).toMatchObject({
      actors: [actor],
      districts: [primary],
      data: { recovery: 'picked_up', recoveryCarrierId: car.id, recoveryTo: home },
    });
    expect(back).toMatchObject({
      kind: 'move',
      from: primary,
      to: home,
      carrierId: car.id,
      recoveryReturn: 'vehicle',
      crewIds: [crew.id],
      route: [...route.route].reverse(),
      cargo: { parts: 0, power: 0, data: 0, supplies: 0 },
    });
    expect(back.fuel).toBeUndefined();
    expect(back.arriveMs - back.departMs).toBe(
      travelMs(route.lengthM, 'van', van(at.state).wear ?? 0),
    );
    expect(van(at.state).loc).toEqual({ movement: back.id });
    expect(at.state.crews[crew.id]?.loc).toEqual({ movement: back.id });
    expect(district(at.state, primary).garrison).not.toContain(crew.id);
    expect(viewFor(at.state, actor).movements[back.id]).toMatchObject({
      recoveryReturn: 'vehicle',
    });
    expect(viewFor(at.state, actor).movements[back.id]).not.toHaveProperty('recoveryCarrierId');
    const end = step(at.state, [], back.arriveMs);
    expect(van(end.state).loc).toEqual({ at: home });
    expect(district(end.state, home).garrison).toContain(crew.id);
    expect(district(end.state, home).warehouse.power).toBe(district(sent, home).warehouse.power);
    expect(report(end.events, back)?.data).toMatchObject({
      recovery: 'finished',
      recoveryCarrierId: car.id,
      recoveryTo: home,
    });
    expect(checkInvariants(end.state)).toEqual([]);
  });

  it('validates ownership, readiness, distinct owned origin, routes, the pending lock and only one fuel leg', () => {
    const state = park();
    const crew = pickCrew(state);
    const car = van(state);
    const check = (s: GameState, i = recover(state)) => validateOrder(s, i);
    expect(check(state, recover(state, 'missing'))).toMatchObject({ error: 'unknown_crew' });
    expect(check(state, recover(state, crew.id, 'missing'))).toMatchObject({
      error: 'unknown_carrier',
    });
    expect(check(state, recover(state, crew.id, vanOf(state, 'p2')))).toMatchObject({
      error: 'not_owner',
    });
    expect(check(state, recover(state, crewsOf(state, 'p2')[0]))).toMatchObject({
      error: 'not_owner',
    });
    const copy = clone(state);
    pickCrew(copy).readyAtMs = state.nowMs + 1;
    expect(check(copy)).toMatchObject({ error: 'crew_not_ready' });
    pickCrew(copy).readyAtMs = state.nowMs;
    pickCrew(copy).loc = { at: 'hubW' };
    expect(check(copy)).toMatchObject({ error: 'invalid_target' });
    pickCrew(copy).loc = { at: home };
    van(copy).loc = { at: home };
    expect(check(copy)).toMatchObject({ error: 'invalid_target' });
    const blocked = clone(state);
    blocked.graph.edges = blocked.graph.edges.filter((e) => e.a !== rival && e.b !== rival);
    expect(check(blocked)).toMatchObject({ error: 'no_route' });
    const route = shortestRoute(state.graph, home, rival);
    if (!route) throw new Error('missing normal route');
    const needed = fuelFor('van', route.lengthM);
    district(state, home).warehouse.power = 5;
    district(state, home).warehouseValue.power = 0;
    district(state, refuge).warehouse.power = needed - 6;
    district(state, refuge).warehouseValue.power = 0;
    expect(check(state)).toMatchObject({ error: 'no_fuel' });
    district(state, refuge).warehouse.power += 1;
    expect(check(state)).toEqual({ ok: true });
    expect(viewFor(state, actor).reveals[rival]).toBeUndefined();
    const { state: sent, movement: walk } = outbound(state);
    expect(walk.fuel).toBe(needed);
    expect(district(sent, home).warehouse.power).toBe(0);
    expect(district(sent, refuge).warehouse.power).toBe(0);
    expect(check(sent, recover(sent, pickCrew(sent, 1).id, car.id))).toMatchObject({
      error: 'recovery_pending',
    });
    expect(check(sent)).toMatchObject({ error: 'crew_busy' });
    expect(sent.scoutReveals).toBeUndefined();
  });

  it('blocks dispatch from a district under an actual siege', () => {
    const state = park();
    const march = step(
      state,
      [
        {
          actorId: 'p2',
          order: {
            type: 'siege',
            carrierId: vanOf(state, 'p2'),
            crewIds: crewsOf(state, 'p2'),
            target: home,
          },
        },
      ],
      state.nowMs,
    ).state;
    const attack = Object.values(march.movements).find((m) => m.kind === 'siege');
    if (!attack) throw new Error('missing siege advance');
    const contested = step(march, [], attack.arriveMs).state;
    expect(validateOrder(contested, recover(contested))).toMatchObject({
      error: 'district_besieged',
    });
  });

  it('accepts a parked vehicle at a hub and does not let the old marker affect an ordinary move', () => {
    const state = park('hubW');
    const normal: Input = {
      actorId: actor,
      order: { type: 'move', carrierId: null, crewIds: [pickCrew(state).id], to: 'hubW' },
    };
    const ordinary = step(state, [normal], state.nowMs).state;
    const [m] = Object.values(ordinary.movements);
    if (!m) throw new Error('missing normal walk');
    expect(m.recoveryCarrierId).toBeUndefined();
    const at = step(clone(ordinary), [], m.arriveMs);
    expect(report(at.events, m)?.data).not.toHaveProperty('recovery');
    expect(van(at.state).loc).toEqual({ at: 'hubW' });
    const { state: sent, movement } = outbound(state);
    expect(
      step(sent, [], movement.arriveMs).events.find((e) => e.data['recovery'] === 'picked_up'),
    ).toBeDefined();
  });

  it('does not reserve the parked van from ordinary orders, and walks the crew home if the van is gone', () => {
    const state = park();
    const driver = pickCrew(state, 1);
    driver.loc = { at: rival };
    district(state, home).garrison = district(state, home).garrison.filter(
      (id) => id !== driver.id,
    );
    const { state: sent, movement: walk } = outbound(state);
    const depart: Input = {
      actorId: actor,
      order: { type: 'move', crewIds: [driver.id], carrierId: van(sent).id, to: refuge },
    };
    expect(validateOrder(sent, depart)).toEqual({ ok: true });
    const gone = step(sent, [depart], walk.arriveMs);
    expect(report(gone.events, walk)?.data).toMatchObject({
      recovery: 'missed',
      recoveryCarrierId: van(state).id,
      recoveryTo: home,
    });
    const back = inbound(gone.state);
    expect(back).toMatchObject({
      recoveryReturn: 'foot',
      carrierId: null,
      route: [...walk.route].reverse(),
      to: home,
    });
    expect(van(gone.state).loc).not.toEqual({ movement: back.id });
    expect(district(gone.state, rival).garrison).not.toContain(walk.crewIds[0]);
    expect(back.arriveMs - back.departMs).toBe(travelMs(walk.lengthM, 'foot'));
    const arrived = step(gone.state, [], back.arriveMs);
    expect(van(arrived.state).loc).toEqual({ at: refuge });
    expect(arrived.state.crews[walk.crewIds[0] ?? '']?.loc).toEqual({ at: home });
  });

  it('leaves the vehicle parked and walks to the nearest owned district after losing the origin', () => {
    const { state: sent, movement: walk } = outbound(park());
    const lost = clone(sent);
    district(lost, home).owner = 'p2';
    const other = pickCrew(lost, 1);
    other.loc = { at: refuge };
    district(lost, refuge).garrison.push(other.id);
    district(lost, home).garrison = [];
    const at = step(lost, [], walk.arriveMs);
    expect(report(at.events, walk)?.data).toMatchObject({
      recovery: 'origin_lost',
      recoveryCarrierId: van(sent).id,
      recoveryTo: refuge,
    });
    expect(van(at.state).loc).toEqual({ at: rival });
    expect(inbound(at.state)).toMatchObject({
      kind: 'move',
      to: refuge,
      recoveryReturn: 'foot',
      carrierId: null,
    });
    expect(inbound(at.state).route).toEqual(shortestRoute(lost.graph, rival, refuge)?.route);
    const noHome = clone(lost);
    district(noHome, refuge).owner = 'p2';
    const nowhere = step(noHome, [], walk.arriveMs);
    const reportNoHome = report(nowhere.events, walk)?.data;
    expect(reportNoHome).toMatchObject({ recovery: 'origin_lost' });
    expect(reportNoHome).not.toHaveProperty('recoveryTo');
    expect(van(nowhere.state).loc).toEqual({ at: rival });
    expect(nowhere.state.crews[walk.crewIds[0] ?? '']?.loc).toEqual({ at: rival });
    expect(district(nowhere.state, rival).garrison).not.toContain(walk.crewIds[0]);
  });

  it('allows recalls on either leg without pickup on the walk-out recall, refunds, or a restart', () => {
    const { state: sent, movement: walk } = outbound(park());
    const turnaround = (state: GameState, leg: Movement) => {
      const atMs = state.nowMs + MS_PER_MINUTE;
      return step(
        state,
        [{ actorId: actor, atMs, order: { type: 'recall', movementId: leg.id } }],
        atMs,
      ).state;
    };
    const called = turnaround(sent, walk);
    const okay = recover(called, pickCrew(called, 1).id);
    expect(validateOrder(called, okay)).toEqual({ ok: true });
    const backHome = step(called, [], called.nowMs + MS_PER_MINUTE);
    expect(report(backHome.events, walk)?.data).toMatchObject({
      recalled: true,
      recoveryCarrierId: van(sent).id,
    });
    expect(report(backHome.events, walk)?.data).not.toHaveProperty('recovery');
    expect(van(backHome.state).loc).toEqual({ at: rival });
    expect(district(backHome.state, home).warehouse.power).toBe(
      district(sent, home).warehouse.power,
    );
    const collected = step(sent, [], walk.arriveMs).state;
    const driving = inbound(collected);
    const returned = turnaround(collected, driving);
    const parkAgain = step(returned, [], returned.nowMs + MS_PER_MINUTE);
    expect(report(parkAgain.events, driving)?.data).toMatchObject({
      recalled: true,
      recoveryCarrierId: van(sent).id,
    });
    expect(report(parkAgain.events, driving)?.data).not.toHaveProperty('recovery');
    expect(van(parkAgain.state).loc).toEqual({ at: rival });
    expect(district(parkAgain.state, home).warehouse.power).toBe(
      district(sent, home).warehouse.power,
    );
    expect(Object.values(parkAgain.state.movements)).toEqual([]);
  });

  it('resumes JSON snapshots with both legs and matches the direct replay', () => {
    const state = park();
    const input = recover(state);
    const sent = outbound(state, input);
    const pickup = step(clone(sent.state), [], sent.movement.arriveMs);
    const end = inbound(pickup.state).arriveMs;
    const resumed = step(clone(pickup.state), [], end);
    const direct = step(state, [input], end);
    expect(hashState(resumed.state)).toBe(hashState(direct.state));
    expect([...sent.events, ...pickup.events, ...resumed.events]).toEqual(direct.events);
    expect(checkInvariants(resumed.state)).toEqual([]);
  });
});
