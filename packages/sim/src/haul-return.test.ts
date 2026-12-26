import { describe, expect, it } from 'vitest';
import { MS_PER_HOUR, balance, toAtoms } from './balance.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { fuelFor, fuelUnitsFor, haulFuelFor, haulFuelUnitsFor } from './fuel.js';
import { hashState } from './hash.js';
import { checkInvariants } from './invariants.js';
import { validateOrder } from './orders.js';
import { shortestRoute, travelMs } from './routing.js';
import { step } from './step.js';
import type { GameState, Input, Movement, Order } from './types.js';

const actorId = 'p1';
const homeId = 'd2_1';
const hubId = 'hubW';

function haul(state: GameState, edits: Partial<Extract<Order, { type: 'haul' }>> = {}): Input {
  const crew = crewsOf(state, actorId)[0];
  if (!crew) throw new Error('expected a crew');
  return {
    actorId,
    order: {
      type: 'haul',
      carrierId: vanOf(state, actorId),
      crewIds: [crew],
      to: hubId,
      cargo: { parts: 15 },
      returnHome: true,
      ...edits,
    },
  };
}

function movement(state: GameState, kind: Movement['kind']): Movement {
  const result = Object.values(state.movements).find((m) => m.owner === actorId && m.kind === kind);
  if (!result) throw new Error(`expected ${kind} movement`);
  return result;
}

function district(state: GameState, id: string) {
  const d = state.districts[id];
  if (!d) throw new Error(`expected district ${id}`);
  return d;
}

const power = (state: GameState): number =>
  Object.values(state.districts).reduce(
    (sum, d) => (d.owner === actorId ? sum + d.warehouse.power : sum),
    0,
  );

function dispatch(state: GameState, input = haul(state)) {
  const sent = step(state, [input], state.nowMs);
  return { state: sent.state, outbound: movement(sent.state, 'haul') };
}

function recall(state: GameState, halt: Movement) {
  const atMs = state.nowMs + Math.floor((halt.arriveMs - state.nowMs) / 4);
  const called = step(
    state,
    [{ actorId, atMs, order: { type: 'recall', movementId: halt.id } }],
    atMs,
  ).state;
  const recalled = movement(called, halt.kind);
  expect(recalled.recalledAtMs).toBe(atMs);
  return step(called, [], recalled.arriveMs);
}

describe('one-shot auto-return hauls', () => {
  it('precharges both legs from the existing pool after loading power cargo', () => {
    const state = scenario();
    const start = district(state, homeId);
    const backup = district(state, 'd3_1');
    const route = shortestRoute(state.graph, homeId, hubId);
    if (!route) throw new Error('expected a hub route');
    const eachWay = fuelFor('van', route.lengthM);
    const req = haul(state, { cargo: { power: 1 } });
    start.warehouse.power = toAtoms(1) + eachWay;
    backup.warehouse.power = eachWay - 1;
    expect(validateOrder(state, haul(state, { cargo: { power: 1 }, returnHome: false }))).toEqual({
      ok: true,
    });
    expect(validateOrder(state, req)).toEqual({ ok: false, error: 'no_fuel' });
    backup.warehouse.power += 1;
    start.warehouseValue.power = 0;
    backup.warehouseValue.power = 0;
    const { state: sent, outbound } = dispatch(state, req);
    expect(outbound.fuel).toBe(2 * eachWay);
    expect(outbound.returnHome).toBe(true);
    expect(outbound.cargo.power).toBe(toAtoms(1));
    expect(power(sent)).toBe(0);
    expect(sent.players[actorId]?.credits).toBe(state.players[actorId]?.credits);
    expect(haulFuelFor('van', route.lengthM, true)).toBe(outbound.fuel);
    expect(haulFuelUnitsFor('van', 201, true)).toBe(0.03);
    expect(haulFuelUnitsFor('van', 201, true)).toBeLessThan(2 * fuelUnitsFor('van', 201));
  });

  it('drops the cargo and schedules one empty, recallable move with updated wear and no second burn', () => {
    const state = scenario();
    const van = state.carriers[vanOf(state, actorId)];
    if (!van) throw new Error('expected a van');
    van.wear = balance.wear.slowFrom + 4;
    const { state: sent, outbound } = dispatch(state);
    const control = dispatch(state, haul(state, { returnHome: false }));
    const landed = step(sent, [], outbound.arriveMs);
    const back = movement(landed.state, 'move');
    expect(landed.state.movements[outbound.id]).toBeUndefined();
    expect(landed.state.players[actorId]?.stash[hubId]?.parts).toBe(toAtoms(15));
    expect(landed.events).toContainEqual(
      expect.objectContaining({
        kind: 'arrived',
        data: expect.objectContaining({ autoReturn: 'started', autoReturnTo: homeId }),
      }),
    );
    expect(back).toMatchObject({
      kind: 'move',
      emptyReturn: true,
      carrierId: van.id,
      crewIds: outbound.crewIds,
      cargo: { parts: 0, power: 0, data: 0, supplies: 0 },
      route: [...outbound.route].reverse(),
      from: hubId,
      to: homeId,
      departMs: outbound.arriveMs,
    });
    expect(back.returnHome).toBeUndefined();
    expect(back.fuel).toBeUndefined();
    expect(back.arriveMs - back.departMs).toBe(
      travelMs(back.lengthM, 'van', (van.wear ?? 0) + balance.wear.perTrip),
    );
    expect(back.arriveMs - back.departMs).toBeGreaterThan(outbound.arriveMs - outbound.departMs);
    expect(viewFor(landed.state, actorId).movements[back.id]?.emptyReturn).toBe(true);
    expect(
      landed.state.queue.filter((e) => e.kind === 'arrive' && e.movementId === back.id),
    ).toHaveLength(1);
    const end = step(landed.state, [], back.arriveMs + MS_PER_HOUR);
    expect(end.events.filter((e) => e.data['autoReturn'] === 'finished')).toHaveLength(1);
    expect(end.state.movements).toEqual({});
    expect(end.state.carriers[van.id]?.loc).toEqual({ at: homeId });
    expect(district(end.state, homeId).garrison).toContain(outbound.crewIds[0]);
    const controlEnd = step(control.state, [], end.state.nowMs).state;
    expect(power(controlEnd) - power(end.state)).toBe(fuelFor('van', outbound.lengthM));
    expect(end.state.players[actorId]?.stash[hubId]?.parts).toBe(toAtoms(15));
    expect(checkInvariants(end.state)).toEqual([]);
  });

  it('uses no fuel on a foot haul and still sends the crew back', () => {
    const state = scenario();
    for (const d of Object.values(state.districts)) d.warehouse.power = 0;
    const { state: sent, outbound } = dispatch(
      state,
      haul(state, { carrierId: null, cargo: { parts: 5 } }),
    );
    expect(outbound.fuel).toBeUndefined();
    const hub = step(sent, [], outbound.arriveMs);
    const back = movement(hub.state, 'move');
    expect(back.carrierKind).toBe('foot');
    expect(back.carrierId).toBeNull();
    expect(back.fuel).toBeUndefined();
    expect(hub.state.players[actorId]?.stash[hubId]?.parts).toBe(toAtoms(5));
    const end = step(hub.state, [], back.arriveMs);
    expect(end.state.crews[back.crewIds[0] ?? '']?.loc).toEqual({ at: homeId });
  });

  it('refuses routes other than an owned warehouse to a hub, without changing ordinary hauls', () => {
    const state = scenario();
    expect(validateOrder(state, haul(state, { to: 'd3_1' }))).toEqual({
      ok: false,
      error: 'return_home_unavailable',
    });
    expect(validateOrder(state, haul(state, { to: 'd3_1', returnHome: false }))).toEqual({
      ok: true,
    });
    const { state: sent, outbound } = dispatch(state, haul(state, { returnHome: false }));
    const hub = step(sent, [], outbound.arriveMs);
    expect(validateOrder(hub.state, haul(hub.state, { to: 'hubE' }))).toEqual({
      ok: false,
      error: 'return_home_unavailable',
    });
    expect(validateOrder(hub.state, haul(hub.state, { to: 'hubE', returnHome: false }))).toEqual({
      ok: true,
    });
  });

  it('can recall either leg without a refund or a second auto-return', () => {
    const state = scenario();
    const { state: sent, outbound } = dispatch(state);
    const outboundRecall = recall(sent, outbound);
    expect(outboundRecall.state.movements).toEqual({});
    expect(outboundRecall.state.carriers[outbound.carrierId ?? '']?.loc).toEqual({ at: homeId });
    expect(district(outboundRecall.state, homeId).warehouse.power).toBe(
      district(sent, homeId).warehouse.power,
    );
    expect(outboundRecall.state.players[actorId]?.stash[hubId]?.parts ?? 0).toBe(0);
    const landed = step(sent, [], outbound.arriveMs);
    const inboundRecall = recall(landed.state, movement(landed.state, 'move'));
    expect(inboundRecall.state.movements).toEqual({});
    expect(inboundRecall.state.carriers[outbound.carrierId ?? '']?.loc).toEqual({ at: hubId });
    expect(district(inboundRecall.state, homeId).warehouse.power).toBe(
      district(sent, homeId).warehouse.power,
    );
    for (const result of [outboundRecall, inboundRecall]) {
      const arrival = result.events.find((e) => e.kind === 'arrived');
      expect(arrival?.data['recalled']).toBe(true);
      expect(arrival?.data['autoReturn']).toBeUndefined();
    }
  });

  it('skips return and parks safely at the hub if ownership changed on the way', () => {
    const state = scenario();
    const { state: sent, outbound } = dispatch(state);
    const lost = clone(sent);
    district(lost, homeId).owner = 'p2';
    const landed = step(lost, [], outbound.arriveMs);
    expect(landed.state.movements).toEqual({});
    expect(landed.state.players[actorId]?.stash[hubId]?.parts).toBe(toAtoms(15));
    expect(landed.state.carriers[outbound.carrierId ?? '']?.loc).toEqual({ at: hubId });
    expect(district(landed.state, homeId).warehouse.power).toBe(
      district(sent, homeId).warehouse.power,
    );
    expect(landed.events.find((e) => e.kind === 'arrived')?.data).toMatchObject({
      autoReturn: 'skipped',
      autoReturnTo: homeId,
      autoReturnReason: 'origin_lost',
    });
  });

  it('settles a contract before starting back and never settles it again', () => {
    const state = scenario();
    const reward = 300;
    const posted = step(
      state,
      [
        {
          actorId: 'p2',
          order: { type: 'contract.post', hub: hubId, good: 'parts', qty: 15, reward, hours: 12 },
        },
      ],
      state.nowMs,
    );
    const contractId = Object.keys(posted.state.contracts)[0];
    if (!contractId) throw new Error('expected contract');
    const taken = step(
      posted.state,
      [{ actorId, order: { type: 'contract.take', contractId } }],
      posted.state.nowMs,
    ).state;
    const contract = taken.contracts[contractId];
    if (!contract) throw new Error('expected taken contract');
    const { state: sent, outbound } = dispatch(taken, haul(taken, { contractId }));
    const landed = step(sent, [], outbound.arriveMs);
    const events = landed.events.map((e) => e.kind);
    expect(events).toContain('contract.done');
    expect(events.indexOf('contract.done')).toBeLessThan(events.indexOf('arrived'));
    expect(landed.state.contracts[contractId]).toBeUndefined();
    expect(landed.state.players[actorId]?.credits).toBe(
      (taken.players[actorId]?.credits ?? 0) + toAtoms(reward) + contract.deposit,
    );
    expect(landed.state.players['p2']?.stash[hubId]?.parts).toBe(toAtoms(15));
    expect(landed.state.players[actorId]?.stash[hubId]?.parts ?? 0).toBe(0);
    const back = movement(landed.state, 'move');
    expect(back.contractId).toBeUndefined();
    const end = step(landed.state, [], back.arriveMs);
    expect(
      end.events.some((e) => e.kind.startsWith('contract.') && e.data['contractId'] === contractId),
    ).toBe(false);
    expect(end.state.players['p2']?.stash[hubId]?.parts).toBe(toAtoms(15));
  });

  it('resumes old and new snapshots and produces the same sliced or single-jump replay', () => {
    const state = scenario();
    const input = haul(state);
    const sent = dispatch(state, input);
    const halfway = step(clone(sent.state), [], sent.outbound.arriveMs);
    const back = movement(halfway.state, 'move');
    const resumed = step(clone(halfway.state), [], back.arriveMs);
    const direct = step(state, [input], back.arriveMs);
    expect(hashState(resumed.state)).toBe(hashState(direct.state));
    expect([...halfway.events, ...resumed.events]).toEqual(direct.events);

    const explicitFalse = dispatch(state, haul(state, { returnHome: false }));
    const legacy = haul(state);
    if (legacy.order.type !== 'haul') throw new Error('expected haul order');
    delete legacy.order.returnHome;
    const old = dispatch(state, legacy);
    expect(hashState(old.state)).toBe(hashState(explicitFalse.state));
    expect(old.outbound.returnHome).toBeUndefined();
    const oldResumed = step(clone(old.state), [], old.outbound.arriveMs + MS_PER_HOUR);
    expect(oldResumed.state.movements).toEqual({});
    expect(oldResumed.events.find((e) => e.kind === 'arrived')?.data['autoReturn']).toBeUndefined();
    expect(oldResumed.state.carriers[old.outbound.carrierId ?? '']?.loc).toEqual({ at: hubId });
  });
});
