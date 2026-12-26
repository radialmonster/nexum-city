import { describe, expect, it } from 'vitest';
import { MS_PER_HOUR, toAtoms } from './balance.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { fuelFor } from './fuel.js';
import { hashState } from './hash.js';
import { checkInvariants } from './invariants.js';
import { validateOrder } from './orders.js';
import { shortestRoute } from './routing.js';
import { step } from './step.js';
import type { GameState, Input, Movement, Order, SimEvent } from './types.js';

const defender = 'p1';
const attacker = 'p2';
const origin = 'd2_1';
const target = 'd3_1';

function district(state: GameState, id: string) {
  const d = state.districts[id];
  if (!d) throw new Error(`missing district ${id}`);
  return d;
}

function setup() {
  const state = scenario();
  // Neither of the defender's districts generates power during the incoming march.
  district(state, target).kind = 'docks';
  return state;
}

function ownCrew(state: GameState, index = 0) {
  const crew = crewsOf(state, defender)[index];
  if (!crew) throw new Error('missing defender crew');
  return crew;
}

function reserve(
  state: GameState,
  changes: Partial<Extract<Order, { type: 'reserve.plan' }>> = {},
): Input {
  return {
    actorId: defender,
    order: {
      type: 'reserve.plan',
      target,
      crewId: ownCrew(state),
      carrierId: vanOf(state, defender),
      ...changes,
    },
  };
}

function siege(state: GameState, destination = target, index = 0, foot = false): Input {
  const crew = crewsOf(state, attacker)[index];
  if (!crew) throw new Error('missing attacking crew');
  return {
    actorId: attacker,
    order: {
      type: 'siege',
      target: destination,
      carrierId: foot ? null : vanOf(state, attacker),
      crewIds: [crew],
    },
  };
}

function moving(state: GameState, owner: string, kind: Movement['kind'], to: string) {
  const m = Object.values(state.movements).find(
    (movement) => movement.owner === owner && movement.kind === kind && movement.to === to,
  );
  if (!m) throw new Error(`missing ${kind} movement to ${to}`);
  return m;
}

function prepare(state: GameState) {
  const armed = step(state, [reserve(state)], state.nowMs);
  const early = step(armed.state, [siege(armed.state)], armed.state.nowMs);
  const march = moving(early.state, attacker, 'siege', target);
  return { armed, early, march };
}

const result = (events: SimEvent[]) =>
  events.filter((e) => e.kind === 'reserve.sent' || e.kind === 'reserve.missed');

function putPower(state: GameState, id: string, atoms: number) {
  const d = district(state, id);
  d.warehouse.power = atoms;
  d.warehouseValue.power = atoms * 1400;
}

describe('offline standby reserve', () => {
  it('stays in the origin garrison until an actual new siege starts and then uses the normal reinforce route and pooled power', () => {
    const state = setup();
    const crewId = ownCrew(state);
    const carrierId = vanOf(state, defender);
    const road = shortestRoute(state.graph, origin, target);
    if (!road) throw new Error('missing reserve route');
    const needed = fuelFor('van', road.lengthM);
    putPower(state, origin, needed - 5);
    putPower(state, target, 5);
    const { armed, early, march } = prepare(state);
    const plan = { from: origin, target, crewId, carrierId };
    expect(armed.events).toContainEqual(
      expect.objectContaining({
        kind: 'reserve.planned',
        actors: [defender],
        districts: [target],
        data: plan,
      }),
    );
    expect(armed.state.players[defender]?.reserve).toEqual(plan);
    expect(armed.state.movements).toEqual({});
    expect(district(armed.state, origin).warehouse).toEqual(district(state, origin).warehouse);
    expect(district(armed.state, target).warehouse).toEqual(district(state, target).warehouse);
    expect(armed.state.crews[crewId]?.loc).toEqual({ at: origin });
    expect(district(early.state, origin).garrison).toContain(crewId);
    expect(result(early.events)).toEqual([]);
    expect(viewFor(early.state, defender).self.reserve).toEqual(plan);
    expect(viewFor(early.state, attacker).self.reserve).toBeUndefined();
    const ahead = step(early.state, [], march.arriveMs - 1);
    expect(result(ahead.events)).toEqual([]);
    expect(ahead.state.sieges[target]).toBeUndefined();
    expect(district(ahead.state, origin).garrison).toContain(crewId);
    expect(district(ahead.state, origin).warehouse.power).toBe(needed - 5);
    expect(district(ahead.state, target).warehouse.power).toBe(5);

    const launched = step(ahead.state, [], march.arriveMs);
    expect(launched.events.some((e) => e.kind === 'siege.started')).toBe(true);
    const force = moving(launched.state, defender, 'reinforce', target);
    expect(result(launched.events)).toEqual([
      expect.objectContaining({
        kind: 'reserve.sent',
        at: march.arriveMs,
        actors: [defender],
        districts: [target],
        data: { ...plan, movementId: force.id, arriveMs: force.arriveMs },
      }),
    ]);
    expect(force).toMatchObject({
      from: origin,
      to: target,
      carrierId,
      crewIds: [crewId],
      fuel: needed,
      route: road.route,
    });
    expect(viewFor(launched.state, defender).self.reserve).toBeUndefined();
    expect(viewFor(launched.state, attacker).movements[force.id]).toBeUndefined();
    expect(district(launched.state, origin).garrison).not.toContain(crewId);
    expect(district(launched.state, origin).warehouse.power).toBe(0);
    expect(district(launched.state, target).warehouse.power).toBe(0);

    const comparable = clone(ahead.state);
    const p = comparable.players[defender];
    if (!p) throw new Error('missing defender');
    delete p.reserve;
    const manual = step(
      comparable,
      [
        {
          actorId: defender,
          atMs: march.arriveMs,
          order: { type: 'reinforce', to: target, crewIds: [crewId], carrierId },
        },
      ],
      march.arriveMs,
    );
    expect(moving(manual.state, defender, 'reinforce', target)).toEqual(force);
    const arrival = step(launched.state, [], force.arriveMs);
    expect(district(arrival.state, target).garrison).toContain(crewId);
    expect(checkInvariants(arrival.state)).toEqual([]);
  });

  it('can arm without fuel and consumes the plan with a private missed receipt if still dry at the trigger', () => {
    const state = setup();
    putPower(state, origin, 0);
    putPower(state, target, 0);
    expect(validateOrder(state, reserve(state))).toEqual({ ok: true });
    const { early, march } = prepare(state);
    const attacked = step(early.state, [], march.arriveMs);
    expect(result(attacked.events)).toEqual([
      expect.objectContaining({
        kind: 'reserve.missed',
        actors: [defender],
        districts: [target],
        data: expect.objectContaining({ reason: 'no_fuel', target, from: origin }),
      }),
    ]);
    expect(attacked.state.players[defender]?.reserve).toBeUndefined();
    expect(district(attacked.state, origin).garrison).toContain(ownCrew(state));
    expect(Object.values(attacked.state.movements).some((m) => m.kind === 'reinforce')).toBe(false);
    putPower(attacked.state, origin, toAtoms(20));
    const lateFuel = step(attacked.state, [], attacked.state.nowMs + MS_PER_HOUR);
    expect(result(lateFuel.events)).toEqual([]);
  });

  it.each(['crew_busy', 'carrier_busy'])(
    'lets the selected resources be ordered normally, and misses with %s at the siege',
    (reason) => {
      const state = setup();
      const { early, march } = prepare(state);
      const crew = ownCrew(state, reason === 'crew_busy' ? 0 : 1);
      const marchOut: Input = {
        actorId: defender,
        atMs: march.arriveMs - 1,
        order: {
          type: 'move',
          carrierId: reason === 'crew_busy' ? null : vanOf(state, defender),
          crewIds: [crew],
          to: target,
        },
      };
      const moved = step(early.state, [marchOut], march.arriveMs);
      expect(
        Object.values(moved.state.movements).some((m) => m.owner === defender && m.kind === 'move'),
      ).toBe(true);
      expect(result(moved.events)).toEqual([
        expect.objectContaining({
          kind: 'reserve.missed',
          actors: [defender],
          data: expect.objectContaining({ reason }),
        }),
      ]);
      expect(moved.state.players[defender]?.reserve).toBeUndefined();
    },
  );

  it('does not empty a besieged origin even when the protected target later comes under a new attack', () => {
    const state = setup();
    const armed = step(state, [reserve(state)], state.nowMs).state;
    const sent = step(
      armed,
      [siege(armed, origin), siege(armed, target, 1, true)],
      armed.nowMs,
    ).state;
    const near = moving(sent, attacker, 'siege', origin);
    const far = moving(sent, attacker, 'siege', target);
    expect(near.arriveMs).toBeLessThan(far.arriveMs);
    const first = step(sent, [], near.arriveMs);
    expect(first.state.sieges[origin]?.attacker).toBe(attacker);
    expect(first.state.players[defender]?.reserve?.target).toBe(target);
    expect(result(first.events)).toEqual([]);
    const second = step(first.state, [], far.arriveMs);
    expect(result(second.events)).toEqual([
      expect.objectContaining({
        kind: 'reserve.missed',
        actors: [defender],
        data: expect.objectContaining({ reason: 'district_besieged' }),
      }),
    ]);
    expect(district(second.state, origin).garrison).toContain(ownCrew(state));
  });

  it('checks valid replacements and cancels once without leaving a delayed dispatch', () => {
    const state = setup();
    const initial = step(state, [reserve(state)], state.nowMs).state;
    const invalid = step(initial, [reserve(initial, { target: origin })], initial.nowMs);
    expect(invalid.events.find((e) => e.kind === 'order.rejected')?.data['error']).toBe(
      'invalid_target',
    );
    expect(invalid.state.players[defender]?.reserve).toEqual(initial.players[defender]?.reserve);
    const replacement = { from: origin, target, crewId: ownCrew(state, 1), carrierId: null };
    const renewed = step(
      invalid.state,
      [reserve(invalid.state, { crewId: replacement.crewId, carrierId: null })],
      invalid.state.nowMs,
    );
    expect(renewed.events.find((e) => e.kind === 'reserve.planned')).toMatchObject({
      actors: [defender],
      data: replacement,
    });
    const cancel: Input = { actorId: defender, order: { type: 'reserve.cancel' } };
    const withdrawn = step(renewed.state, [cancel], renewed.state.nowMs);
    expect(withdrawn.events.find((e) => e.kind === 'reserve.cancelled')).toMatchObject({
      actors: [defender],
      data: replacement,
    });
    expect(withdrawn.state.players[defender]?.reserve).toBeUndefined();
    expect(validateOrder(withdrawn.state, cancel)).toEqual({ ok: false, error: 'no_reserve' });
    const attack = step(withdrawn.state, [siege(withdrawn.state)], withdrawn.state.nowMs).state;
    const arriving = moving(attack, attacker, 'siege', target);
    expect(result(step(attack, [], arriving.arriveMs).events)).toEqual([]);
  });

  it('does not rearm or fire on rounds and a second siege arrival into the same capture bar', () => {
    const state = setup();
    const armed = step(state, [reserve(state, { carrierId: null })], state.nowMs).state;
    const both = step(armed, [siege(armed), siege(armed, target, 1, true)], armed.nowMs).state;
    const due = Object.values(both.movements)
      .filter((m) => m.kind === 'siege')
      .map((m) => m.arriveMs)
      .sort((a, b) => a - b);
    const [first, later] = due;
    if (first === undefined || later === undefined) throw new Error('missing two attackers');
    const started = step(both, [], first);
    expect(result(started.events)).toHaveLength(1);
    expect(
      validateOrder(
        started.state,
        reserve(started.state, { crewId: ownCrew(state, 1), carrierId: null }),
      ),
    ).toEqual({ ok: false, error: 'district_besieged' });
    const continuation = step(started.state, [], later);
    expect(result(continuation.events)).toEqual([]);
    expect(continuation.events.some((e) => e.kind === 'siege.started')).toBe(false);
    expect(continuation.events.some((e) => e.kind === 'combat.round')).toBe(true);
    expect(continuation.state.sieges[target]?.crewIds).toHaveLength(2);
  });

  it('replays persisted plans and siege starts exactly, while old worlds have no reserve behavior', () => {
    const state = setup();
    const inputs = [reserve(state), siege(state)];
    const striding = step(state, inputs, state.nowMs);
    const march = moving(striding.state, attacker, 'siege', target);
    expect(clone(striding.state).players[defender]?.reserve).toEqual(
      striding.state.players[defender]?.reserve,
    );
    const now = step(clone(striding.state), [], march.arriveMs);
    const end = moving(now.state, defender, 'reinforce', target).arriveMs + 1;
    const resumed = step(clone(now.state), [], end);
    const direct = step(state, inputs, end);
    expect(hashState(resumed.state)).toBe(hashState(direct.state));
    expect([...striding.events, ...now.events, ...resumed.events]).toEqual(direct.events);
    const old = step(clone(state), [siege(state)], end);
    expect(old.events.some((e) => e.kind.startsWith('reserve.'))).toBe(false);
    expect(old.state.players[defender]).not.toHaveProperty('reserve');
    expect(Object.values(old.state.movements).some((m) => m.kind === 'reinforce')).toBe(false);
  });
});
