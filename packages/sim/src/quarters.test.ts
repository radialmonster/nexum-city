import { describe, expect, it } from 'vitest';
import { MS_PER_HOUR, MS_PER_MINUTE, balance, toAtoms } from './balance.js';
import { buildCost, buildDurationMs } from './construction.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { hashState } from './hash.js';
import { checkInvariants } from './invariants.js';
import { validateOrder } from './orders.js';
import { buildingLevel, recruitSuppliesAt } from './production.js';
import { siegeDefence } from './siege.js';
import { step } from './step.js';
import type { GameState, Input } from './types.js';

const home = 'd2_1';
const actorId = 'p1';
const construct: Input = {
  actorId,
  order: { type: 'build', districtId: home, building: 'quarters' },
};
const recruit: Input = { actorId, order: { type: 'recruit', districtId: home } };

function district(state: GameState, id = home) {
  const d = state.districts[id];
  if (!d) throw new Error(`missing district ${id}`);
  return d;
}

function player(state: GameState) {
  const p = state.players[actorId];
  if (!p) throw new Error('missing recruiting player');
  return p;
}

function stock(state: GameState, parts: number, supplies: number): void {
  const homeDistrict = district(state);
  homeDistrict.warehouse = {
    parts: toAtoms(parts),
    power: 0,
    data: 0,
    supplies: toAtoms(supplies),
  };
  homeDistrict.warehouseValue = {
    parts: toAtoms(parts) * 1800,
    power: 0,
    data: 0,
    supplies: toAtoms(supplies) * 1000,
  };
}

function assertDone(state: GameState, when: number, level: number): GameState {
  const built = step(state, [], when);
  expect(built.events.find((e) => e.kind === 'build.done')).toMatchObject({
    actors: [actorId],
    districts: [home],
    data: { building: 'quarters', level },
  });
  expect(buildingLevel(district(built.state), 'quarters')).toBe(level);
  return built.state;
}

describe('crew quarters', () => {
  it.each([
    [0, 20],
    [1, 15],
    [2, 10],
  ])(
    'level %d can recruit for exactly %d local supplies with unchanged readiness',
    (level, supplies) => {
      const state = scenario();
      const d = district(state);
      const originalDefence = siegeDefence(state, d);
      if (level > 0) d.buildings = [{ type: 'quarters', level }];
      const observed = viewFor(state, actorId).districts[home];
      if (observed?.relation !== 'own') throw new Error('missing owned district');
      expect(recruitSuppliesAt(observed)).toBe(supplies);
      expect(siegeDefence(state, d)).toBe(originalDefence);
      player(state).credits = toAtoms(150);
      stock(state, 0, supplies);
      const local = d.warehouse;
      local.supplies -= 1;
      district(state, 'd3_1').warehouse.supplies = toAtoms(40);
      expect(validateOrder(state, recruit)).toEqual({ ok: false, error: 'insufficient_goods' });
      local.supplies += 1;
      player(state).credits -= 1;
      expect(validateOrder(state, recruit)).toEqual({ ok: false, error: 'insufficient_credits' });
      player(state).credits += 1;
      expect(validateOrder(state, recruit)).toEqual({ ok: true });
      const crewIds = crewsOf(state, actorId);
      const hired = step(state, [recruit], state.nowMs).state;
      const newcomer = crewsOf(hired, actorId).find((id) => !crewIds.includes(id));
      if (!newcomer) throw new Error('missing recruit');
      expect(player(hired).credits).toBe(0);
      expect(district(hired).warehouse.supplies).toBe(0);
      expect(district(hired, 'd3_1').warehouse.supplies).toBe(toAtoms(40));
      expect(hired.crews[newcomer]).toMatchObject({
        loc: { at: home },
        strength: balance.recruit.startStrength,
        readyAtMs: state.nowMs + 30 * MS_PER_MINUTE,
      });
      expect(district(hired).garrison).toContain(newcomer);
      expect(checkInvariants(hired)).toEqual([]);
      state.season.belowMedian = [actorId];
      const catchUp = step(state, [recruit], state.nowMs).state;
      expect(catchUp.crews[newcomer]?.readyAtMs).toBe(state.nowMs + 22.5 * MS_PER_MINUTE);
    },
  );

  it('uses ordinary two-level construction and switches the recruiting quote only on completion', () => {
    const state = scenario();
    for (const level of [1, 2]) {
      expect(buildCost('quarters', level)).toEqual({
        parts: toAtoms(45 * level),
        supplies: toAtoms(10 * level),
        power: 0,
        data: 0,
      });
      expect(buildDurationMs('quarters', level)).toBe(3 * level * MS_PER_HOUR);
    }
    stock(state, 45, 25);
    expect(recruitSuppliesAt(district(state))).toBe(20);
    const underway = step(state, [construct], state.nowMs).state;
    const when = state.nowMs + 3 * MS_PER_HOUR;
    expect(district(underway).warehouse).toMatchObject({ parts: 0, supplies: toAtoms(15) });
    expect(district(underway).construction).toMatchObject({ level: 1, completesAtMs: when });
    const almost = step(underway, [], when - 1).state;
    expect(recruitSuppliesAt(district(almost))).toBe(20);
    expect(validateOrder(almost, recruit)).toEqual({ ok: false, error: 'insufficient_goods' });
    const first = assertDone(clone(underway), when, 1);
    expect(recruitSuppliesAt(district(first))).toBe(15);
    stock(first, 90, 30);
    const second = step(first, [construct], first.nowMs).state;
    expect(district(second).warehouse).toMatchObject({ parts: 0, supplies: toAtoms(10) });
    expect(recruitSuppliesAt(district(second))).toBe(15);
    expect(validateOrder(second, recruit)).toEqual({ ok: false, error: 'insufficient_goods' });
    const upgradeAt = first.nowMs + 6 * MS_PER_HOUR;
    const upgraded = assertDone(second, upgradeAt, 2);
    expect(recruitSuppliesAt(district(upgraded))).toBe(10);
    const exact = step(second, [{ ...recruit, atMs: upgradeAt }], upgradeAt).state;
    expect(exact.counters.crew).toBe(upgraded.counters.crew + 1);
    expect(district(exact).warehouse.supplies).toBe(0);
    expect(hashState(exact)).toBe(hashState(step(clone(upgraded), [recruit], upgradeAt).state));
  });

  it('applies the rush factor, construction slot and completed level cap normally', () => {
    const state = scenario();
    stock(state, 45, 15);
    player(state).rushUntilMs = state.nowMs + 24 * MS_PER_HOUR;
    const d = district(state);
    d.buildings = [
      { type: 'workshop', level: 1 },
      { type: 'walls', level: 1 },
      { type: 'depot', level: 1 },
    ];
    expect(validateOrder(state, construct)).toEqual({ ok: false, error: 'slot_unavailable' });
    d.buildings.pop();
    const building = step(state, [construct], state.nowMs).state;
    expect(district(building).construction?.completesAtMs).toBe(state.nowMs + 18 * MS_PER_MINUTE);
    expect(validateOrder(building, construct)).toEqual({ ok: false, error: 'already_building' });
    d.buildings.push({ type: 'quarters', level: 2 });
    expect(validateOrder(state, construct)).toEqual({ ok: false, error: 'max_level' });
  });

  it.each([
    [1, 0, 20],
    [2, 1, 15],
  ])('damages captured level %d Quarters to level %d', (level, left, supplyQuote) => {
    const state = scenario();
    const target = district(state, 'd0_0');
    district(state, 'd1_0').owner = 'p2';
    const baseline = siegeDefence(state, target);
    target.buildings.push({ type: 'quarters', level });
    expect(siegeDefence(state, target)).toBe(baseline);
    const crewIds = crewsOf(state, actorId);
    for (const id of crewIds) {
      const crew = state.crews[id];
      if (crew) crew.strength = 500;
    }
    const won = step(
      state,
      [
        {
          actorId,
          order: { type: 'siege', target: target.id, crewIds, carrierId: vanOf(state, actorId) },
        },
      ],
      state.nowMs + 8 * MS_PER_HOUR,
    );
    expect(won.events.find((e) => e.kind === 'siege.captured')?.data['report']).toMatchObject({
      districtId: target.id,
      buildingsDamaged: expect.arrayContaining([{ building: 'quarters', from: level, to: left }]),
    });
    const captured = district(won.state, target.id);
    expect(captured.owner).toBe(actorId);
    expect(buildingLevel(captured, 'quarters')).toBe(left);
    expect(recruitSuppliesAt(captured)).toBe(supplyQuote);
  });
});
