import { describe, expect, it } from 'vitest';
import { ATOMS_PER_UNIT, balance, toAtoms } from './balance.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { fuelFor } from './fuel.js';
import { hashState } from './hash.js';
import { checkInvariants } from './invariants.js';
import { validateOrder } from './orders.js';
import { travelMs } from './routing.js';
import { step } from './step.js';
import type { GameState, Input, Order } from './types.js';

const home = 'd2_1';
const refuge = 'd3_1';
const target = 'd0_0';
const actor = 'p1';

function district(state: GameState, id = home) {
  const result = state.districts[id];
  if (!result) throw new Error(`missing district ${id}`);
  return result;
}

function player(state: GameState) {
  const result = state.players[actor];
  if (!result) throw new Error('missing buyer');
  return result;
}

function buy(districtId = home): Extract<Order, { type: 'carrier.buy' }> {
  return { type: 'carrier.buy', districtId, kind: 'crewbus' };
}

const reject = (error: string) => ({ ok: false, error });

function draft() {
  const state = scenario();
  district(state).buildings.push({ type: 'garage', level: 2 });
  district(state).warehouse.supplies = toAtoms(40);
  player(state).credits = toAtoms(2000);
  const inputs = [
    buy(),
    { type: 'recruit', districtId: home },
    { type: 'recruit', districtId: home },
  ] satisfies Order[];
  const equipping = step(
    state,
    inputs.map((order) => ({ actorId: actor, order })),
    state.nowMs,
  ).state;
  const bus = Object.values(equipping.carriers).find(
    (c) => c.owner === actor && c.kind === 'crewbus',
  );
  if (!bus) throw new Error('Crew Bus purchase did not go through');
  const allCrewIds = crewsOf(equipping, actor);
  expect(allCrewIds).toHaveLength(4);
  const now = Math.max(...Object.values(equipping.crews).map((c) => c.readyAtMs));
  const ready = step(equipping, [], now).state;
  return { equipping, ready, bus, allCrewIds, crewIds: allCrewIds.slice(0, 3) };
}

describe('Crew Bus', () => {
  it('costs exactly 850 at a completed level 2 Garage with one purchase per player', () => {
    const state = scenario();
    const valid = (s: GameState, order = buy()) => validateOrder(s, { actorId: actor, order });
    expect(Object.values(state.carriers).some((c) => c.kind === 'crewbus')).toBe(false);
    player(state).credits = toAtoms(2000);
    const garage = district(state);
    expect(valid(state)).toEqual(reject('garage_required'));
    expect(valid(state, buy(target))).toEqual(reject('not_owner'));
    garage.buildings = [{ type: 'garage', level: 1 }];
    expect(valid(state)).toEqual(reject('garage_required'));
    garage.warehouse = { parts: toAtoms(100), power: 0, data: 0, supplies: 0 };
    garage.warehouseValue = { parts: 0, power: 0, data: 0, supplies: 0 };
    const building = step(
      state,
      [{ actorId: actor, order: { type: 'build', districtId: home, building: 'garage' } }],
      state.nowMs,
    ).state;
    const construction = district(building).construction;
    expect(construction).toMatchObject({ level: 2 });
    if (!construction) throw new Error('expected Garage upgrade in progress');
    expect(valid(building)).toEqual(reject('garage_required'));
    const ready = step(building, [], construction.completesAtMs).state;
    const affordable = clone(ready);
    player(affordable).credits = toAtoms(850) - 1;
    expect(valid(affordable)).toEqual(reject('insufficient_credits'));
    player(affordable).credits += 1;
    expect(valid(affordable)).toEqual({ ok: true });
    const result = step(ready, [{ actorId: actor, order: buy() }], ready.nowMs);
    expect(player(result.state).credits).toBe(player(ready).credits - toAtoms(850));
    const purchased = Object.values(result.state.carriers).find((c) => c.kind === 'crewbus');
    expect(purchased).toMatchObject({ owner: actor, loc: { at: home } });
    expect(result.events.find((e) => e.kind === 'carrier.bought')).toMatchObject({
      actors: [actor],
      districts: [home],
      data: { carrierId: purchased?.id, kind: 'crewbus', credits: 850 },
    });
    district(result.state, refuge).buildings = [{ type: 'garage', level: 2 }];
    expect(valid(result.state, buy(refuge))).toEqual(reject('too_many_carriers'));
    expect(checkInvariants(result.state)).toEqual([]);
  });

  it('deploys three ready crews in one siege, with the expected fuel and slower travel', () => {
    const { equipping, ready, bus, allCrewIds, crewIds } = draft();
    const deploy = (carrierId: string, crews = crewIds): Input => ({
      actorId: actor,
      order: { type: 'siege', carrierId, crewIds: crews, target },
    });
    const van = vanOf(ready, actor);
    expect(validateOrder(equipping, deploy(bus.id))).toEqual(reject('crew_not_ready'));
    expect(validateOrder(ready, deploy(van))).toEqual(reject('too_many_crews'));
    expect(validateOrder(ready, deploy(bus.id, allCrewIds))).toEqual(reject('too_many_crews'));
    const sent = step(ready, [deploy(bus.id)], ready.nowMs).state;
    const movement = Object.values(sent.movements).find((m) => m.kind === 'siege');
    if (!movement) throw new Error('expected siege deployment');
    expect(movement.carrierKind).toBe('crewbus');
    expect(movement.crewIds).toEqual(crewIds);
    expect(movement.arriveMs - movement.departMs).toBe(travelMs(movement.lengthM, 'crewbus'));
    expect(movement.arriveMs - movement.departMs).toBeGreaterThan(
      travelMs(movement.lengthM, 'van'),
    );
    const fuel = fuelFor('crewbus', movement.lengthM);
    expect(fuelFor('crewbus', 1000)).toBe(Math.ceil(0.08 * ATOMS_PER_UNIT));
    expect(district(ready).warehouse.power - district(sent).warehouse.power).toBe(fuel);
    const arrived = step(clone(sent), [], movement.arriveMs);
    expect(arrived.state.sieges[target]?.crewIds).toEqual(crewIds);
    expect(hashState(arrived.state)).toBe(hashState(step(sent, [], movement.arriveMs).state));
    expect(checkInvariants(arrived.state)).toEqual([]);
  });

  it('still enforces ownership, co-location, distinct crews, fuel and cargo capacity', () => {
    const { ready, bus, crewIds } = draft();
    const [first, second, third] = crewIds;
    const [foreign] = crewsOf(ready, 'p2');
    if (!first || !second || !third || !foreign) throw new Error('missing test crews');
    const move = (ids: string[] = crewIds): Input => ({
      actorId: actor,
      order: { type: 'move', carrierId: bus.id, crewIds: ids, to: refuge },
    });
    expect(validateOrder(ready, move([first, second, foreign]))).toEqual(reject('not_owner'));
    expect(validateOrder(ready, move([first, first, second]))).toEqual(reject('duplicate_unit'));
    const split = clone(ready);
    const splitCrew = split.crews[third];
    if (!splitCrew) throw new Error('missing third crew');
    splitCrew.loc = { at: refuge };
    expect(validateOrder(split, move())).toEqual(reject('not_colocated'));
    const dry = clone(ready);
    for (const d of Object.values(dry.districts)) if (d.owner === actor) d.warehouse.power = 0;
    expect(validateOrder(dry, move())).toEqual(reject('no_fuel'));
    const haul = (qty: number): Input => ({
      actorId: actor,
      order: { type: 'haul', carrierId: bus.id, crewIds, to: 'hubW', cargo: { parts: qty } },
    });
    expect(validateOrder(ready, haul(13))).toEqual(reject('over_capacity'));
    const sent = step(ready, [haul(12)], ready.nowMs).state;
    const outbound = Object.values(sent.movements).find((m) => m.kind === 'haul');
    if (!outbound) throw new Error('expected loaded Crew Bus');
    expect(outbound.cargo.parts).toBe(toAtoms(12));
    const parked = step(sent, [], outbound.arriveMs).state;
    expect(parked.carriers[bus.id]?.wear).toBe(balance.wear.perTrip);
    expect(player(parked).stash['hubW']?.parts).toBe(toAtoms(12));
  });
});
