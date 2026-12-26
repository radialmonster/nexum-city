import { describe, expect, it } from 'vitest';
import { toAtoms } from './balance.js';
import {
  priorityBuild,
  buildingSupplyReturn,
  buildingSupplyDeparture,
  garrisonTurtle,
  hunter,
  reserveReturnPower,
  turtle,
} from './bots.js';
import { crewsOf, scenario, vanOf } from './fixtures.js';
import { step } from './step.js';
import { validateOrder } from './orders.js';

describe('defensive bot construction', () => {
  it('budgets the engine quote from completed Quarters, not a hardcoded or pending discount', () => {
    const s = scenario();
    const base = s.districts['d2_1'];
    if (!base) throw new Error('Missing test district');
    base.warehouse.supplies = toAtoms(15);
    base.construction = { building: 'quarters', level: 1, completesAtMs: s.nowMs + 1 };
    const recruit = () => hunter(s, 'p1').find((order) => order.type === 'recruit');
    expect(recruit()).toBeUndefined();
    base.construction = null;
    base.buildings = [{ type: 'quarters', level: 1 }];
    const order = recruit();
    expect(order?.districtId).toBe(base.id);
    if (!order) throw new Error('Expected an affordable local recruit');
    expect(validateOrder(s, { actorId: 'p1', order }).ok).toBe(true);
    const next = step(s, [{ actorId: 'p1', order }], s.nowMs).state;
    expect(next.districts[base.id]?.warehouse.supplies).toBe(0);
  });

  it('prefers one set of Quarters and reinforces it only with supplies and cash held back', () => {
    const s = scenario();
    const base = s.districts['d2_1'];
    const player = s.players['p1'];
    if (!base || !player) throw new Error('Missing test district and account');
    base.warehouse = { parts: toAtoms(50), power: toAtoms(20), data: 0, supplies: toAtoms(25) };
    expect(priorityBuild(s, 'p1', 'turtle')?.building).toBe('walls');
    expect(priorityBuild(s, 'p1', 'garrison')?.building).toBe('quarters');
    base.buildings = [{ type: 'quarters', level: 1 }];
    expect(priorityBuild(s, 'p1', 'garrison')?.building).toBe('walls');

    const recruit = () => garrisonTurtle(s, 'p1').find((order) => order.type === 'recruit');
    player.credits = toAtoms(269);
    expect(recruit()).toBeUndefined();
    player.credits = toAtoms(270);
    base.warehouse.supplies = toAtoms(24);
    expect(recruit()).toBeUndefined();
    base.warehouse.supplies = toAtoms(25);
    const order = recruit();
    expect(order?.districtId).toBe(base.id);
    if (!order) throw new Error('Expected one reinforcing recruit');
    expect(turtle(s, 'p1').some((order) => order.type === 'recruit')).toBe(false);
    const next = step(s, [{ actorId: 'p1', order }], s.nowMs).state;
    expect(next.districts[base.id]?.garrison).toHaveLength(3);
    expect(next.districts[base.id]?.warehouse.supplies).toBe(toAtoms(10));
    expect(next.players['p1']?.credits).toBe(toAtoms(120));
    expect(garrisonTurtle(next, 'p1').some((order) => order.type === 'recruit')).toBe(false);
  });

  it('prefers walls for a turtle and a Watchtower for a hunter', () => {
    const s = scenario();
    const base = s.districts['d2_1'];
    if (!base) throw new Error('Missing test district');
    base.warehouse = { parts: toAtoms(50), power: toAtoms(10), data: 0, supplies: 0 };
    expect(priorityBuild(s, 'p1', 'turtle')).toMatchObject({
      districtId: base.id,
      building: 'walls',
    });
    expect(priorityBuild(s, 'p1', 'hunter')).toMatchObject({
      districtId: base.id,
      building: 'watchtower',
    });
  });

  it('only issues HOLD to change an existing stance', () => {
    const s = scenario();
    for (const bot of [turtle, hunter]) {
      expect(bot(s, 'p1').some((o) => o.type === 'stance')).toBe(false);
    }
    const base = s.districts['d2_1'];
    if (!base) throw new Error('Missing test district');
    base.stance = 'pullback';
    for (const bot of [turtle, hunter]) {
      expect(bot(s, 'p1')).toContainEqual({
        type: 'stance',
        districtId: 'd2_1',
        stance: 'hold',
      });
    }
  });

  it('exports surplus and skips purchases when the return van lacks fuel', () => {
    const s = scenario();
    const base = s.districts['d2_1'];
    if (!base) throw new Error('Missing test district');
    base.kind = 'archive';
    base.warehouse = { parts: toAtoms(30), power: toAtoms(20), data: toAtoms(60), supplies: 0 };
    const departure = buildingSupplyDeparture(s, 'p1', 'turtle');
    expect(departure?.cargo).toEqual({ data: 40 });
    if (!departure) throw new Error('Missing supply departure');
    const crewId = crewsOf(s, 'p1')[0];
    const crew = crewId ? s.crews[crewId] : undefined;
    const carrier = s.carriers[vanOf(s, 'p1')];
    if (!crew || !carrier) throw new Error('Missing crew or van');
    crew.loc = { at: departure.to };
    carrier.loc = { at: departure.to };
    for (const district of Object.values(s.districts)) district.warehouse.power = 0;
    expect(buildingSupplyReturn(s, 'p1', 'turtle', departure.to, [crew.id])).toEqual([]);
  });

  it('makes Garage room by staging several surpluses without moving its saved parts', () => {
    const s = scenario();
    const base = s.districts['d2_1'];
    if (!base) throw new Error('Expected the merchant base');
    base.kind = 'grid';
    base.warehouse = {
      parts: toAtoms(48),
      power: toAtoms(22),
      data: 0,
      supplies: toAtoms(50),
    };
    const departure = buildingSupplyDeparture(s, 'p1', 'garage');
    expect(departure?.cargo).toMatchObject({ power: 19, supplies: 20 });
    expect(departure?.cargo.parts).toBeUndefined();

    base.warehouse.parts = toAtoms(50);
    expect(priorityBuild(s, 'p1', 'garage')).toEqual({
      type: 'build',
      districtId: base.id,
      building: 'garage',
    });
    base.buildings.push({ type: 'garage', level: 1 });
    expect(buildingSupplyDeparture(s, 'p1', 'garage')).toBeNull();
  });

  it('keeps hub power earmarked for its return haul out of the sell orders', () => {
    const s = scenario();
    const hub = Object.values(s.districts).find((d) => d.kind === 'hub');
    const player = s.players['p1'];
    const van = s.carriers[vanOf(s, 'p1')];
    const crewId = crewsOf(s, 'p1')[0];
    const crew = crewId ? s.crews[crewId] : undefined;
    if (!hub || !player || !van || !crew) throw new Error('Missing supply trip fixtures');
    crew.loc = { at: hub.id };
    van.loc = { at: hub.id };
    player.stash[hub.id] = { parts: 0, power: toAtoms(20), data: 0, supplies: 0 };
    const orders = reserveReturnPower(s, turtle(s, player.id));
    expect(orders).toContainEqual(
      expect.objectContaining({ type: 'haul', cargo: { power: expect.any(Number) } }),
    );
    expect(orders).not.toContainEqual(
      expect.objectContaining({ type: 'market.place', hub: hub.id, side: 'sell', good: 'power' }),
    );
  });

  it('lets Gilt Line land urgent Garage parts against replenishing surplus but not its supplies reserve', () => {
    const s = scenario();
    const home = s.districts['d2_1'];
    const p = s.players['p1'];
    const van = s.carriers[vanOf(s, 'p1')];
    const crew = s.crews[crewsOf(s, 'p1')[0] ?? ''];
    if (!home || !p || !van || !crew) throw new Error('Missing supply fixture');
    const hub = 'hubW';
    home.kind = 'farms';
    home.warehouse = { parts: toAtoms(30), power: toAtoms(2), data: 0, supplies: toAtoms(88) };
    home.garrison = home.garrison.filter((id) => id !== crew.id);
    crew.loc = { at: hub };
    van.loc = { at: hub };
    p.stash[hub] = { parts: toAtoms(20), power: toAtoms(5), data: 0, supplies: 0 };
    const returnTrip = () =>
      buildingSupplyReturn(s, 'p1', 'garage', hub, [crew.id]).find((o) => o.type === 'haul');
    const trip = returnTrip();
    expect(trip).toMatchObject({ to: home.id, cargo: { parts: 20 }, makeRoom: 'supplies' });
    if (!trip) throw new Error('Missing return trip');
    const launched = step(s, [{ actorId: 'p1', order: trip }], s.nowMs).state;
    const movement = Object.values(launched.movements).find((m) => m.kind === 'haul');
    if (!movement) throw new Error('Missing accepted haul');
    const landed = step(launched, [], movement.arriveMs);
    expect(landed.state.districts[home.id]?.warehouse.parts).toBe(toAtoms(50));
    expect(landed.events.find((e) => e.kind === 'arrived')?.data.spaceMade).toEqual({
      good: 'supplies',
      qty: 20,
    });
    expect(priorityBuild(landed.state, 'p1', 'garage')?.building).toBe('garage');
    home.warehouse = {
      parts: toAtoms(30),
      power: toAtoms(2),
      data: toAtoms(58),
      supplies: toAtoms(30),
    };
    expect(returnTrip()).toBeUndefined();
  });
});
