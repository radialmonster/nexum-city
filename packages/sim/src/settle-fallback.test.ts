import { describe, expect, it } from 'vitest';
import { MS_PER_HOUR, MS_PER_MINUTE, balance, toAtoms } from './balance.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { fuelFor } from './fuel.js';
import { hashState } from './hash.js';
import { checkInvariants } from './invariants.js';
import { validateOrder } from './orders.js';
import { shortestRoute, travelMs } from './routing.js';
import { step } from './step.js';
import type { GameState, Input, SimEvent } from './types.js';

const first = 'd1_0';
const alternate = 'd1_1';
const home = 'd2_1';
const racer = 'p1';
const winner = 'p2';

function district(state: GameState, id: string) {
  const result = state.districts[id];
  if (!result) throw new Error(`missing district ${id}`);
  return result;
}

function setup() {
  const state = scenario();
  for (const id of [first, alternate]) district(state, id).frontier = 'open';
  for (const id of [home, 'd0_0']) {
    const d = district(state, id);
    d.warehouse = { parts: 0, power: toAtoms(15), data: 0, supplies: toAtoms(90) };
    d.warehouseValue = {
      parts: 0,
      power: toAtoms(15) * 1500,
      data: 0,
      supplies: toAtoms(90) * 1000,
    };
  }
  return state;
}

function settle(state: GameState, actorId: string, target = first, fallbackTarget?: string): Input {
  const [crew] = crewsOf(state, actorId);
  if (!crew) throw new Error('missing settling crew');
  return {
    actorId,
    order: {
      type: 'settle',
      target,
      carrierId: vanOf(state, actorId),
      crewIds: [crew],
      ...(fallbackTarget === undefined ? {} : { fallbackTarget }),
    },
  };
}

function movement(state: GameState, owner = racer) {
  const result = Object.values(state.movements).find(
    (m) => m.owner === owner && m.kind === 'settle',
  );
  if (!result) throw new Error(`missing settlement dispatch for ${owner}`);
  return result;
}

function startRace(state: GameState, withFallback = true) {
  const inputs = [
    settle(state, racer, first, withFallback ? alternate : undefined),
    settle(state, winner),
  ];
  const dispatch = step(state, inputs, state.nowMs);
  const sent = dispatch.state;
  const main = movement(sent);
  const ahead = movement(sent, winner);
  expect(main.departMs).toBe(ahead.departMs);
  expect(ahead.arriveMs).toBeLessThan(main.arriveMs);
  return { inputs, sent, main, ahead, dispatchEvents: dispatch.events };
}

const report = (events: SimEvent[], owner = racer) =>
  events.find((e) => e.kind === 'arrived' && e.actors.includes(owner));

describe('settlement fallback frontier', () => {
  it('requires a distinct, open, reachable neutral plot that is not already settling', () => {
    const state = setup();
    const validate = (s: GameState, id: string) => validateOrder(s, settle(s, racer, first, id));
    const unavailable = { ok: false, error: 'invalid_fallback' };
    expect(validate(state, first)).toEqual(unavailable);
    expect(validate(state, home)).toEqual(unavailable);
    expect(validate(state, 'd2_0')).toEqual(unavailable);
    expect(validate(state, 'missing')).toEqual(unavailable);
    expect(validate(state, 'hubW')).toEqual(unavailable);
    const blocked = clone(state);
    district(blocked, alternate).settling = {
      owner: winner,
      crewIds: [],
      startedMs: state.nowMs,
      completesAtMs: state.nowMs + 1,
    };
    expect(validate(blocked, alternate)).toEqual(unavailable);
    const isolated = clone(state);
    isolated.graph.edges = isolated.graph.edges.filter(
      (e) => e.a !== alternate && e.b !== alternate,
    );
    expect(validate(isolated, alternate)).toEqual(unavailable);
    expect(validate(state, alternate)).toEqual({ ok: true });
  });

  it('pays the exact separately routed cost upfront from the existing power pool, loading only 60 supplies', () => {
    const state = setup();
    const homeRoute = shortestRoute(state.graph, home, first);
    const later = shortestRoute(state.graph, first, alternate);
    if (!homeRoute || !later) throw new Error('missing prepay routes');
    const quote = fuelFor('van', homeRoute.lengthM) + fuelFor('van', later.lengthM);
    const primary = fuelFor('van', homeRoute.lengthM);
    const origin = district(state, home);
    const backup = district(state, 'd3_1');
    origin.warehouse.power = primary;
    origin.warehouseValue.power = primary * 1500;
    backup.warehouse.power = quote - primary - 1;
    backup.warehouseValue.power = backup.warehouse.power * 1500;
    const flag = settle(state, racer, first, alternate);
    expect(validateOrder(state, flag)).toEqual({ ok: false, error: 'no_fuel' });
    expect(validateOrder(state, settle(state, racer))).toEqual({ ok: true });
    backup.warehouse.power += 1;
    backup.warehouseValue.power += 1500;
    const sent = step(state, [flag], state.nowMs).state;
    const trip = movement(sent);
    expect(trip.fuel).toBe(quote);
    expect(trip.cargo.supplies).toBe(toAtoms(60));
    expect(trip.value.supplies).toBe(toAtoms(60) * 1000 + quote * 1500);
    expect(district(sent, home).warehouse.supplies).toBe(toAtoms(30));
    expect(district(sent, home).warehouse.power).toBe(0);
    expect(district(sent, backup.id).warehouse.power).toBe(0);
    const landed = step(sent, [], trip.arriveMs);
    expect(district(landed.state, first).settling?.owner).toBe(racer);
    expect(district(landed.state, alternate).settling).toBeUndefined();
    expect(district(landed.state, home).warehouse.power).toBe(0);
    expect(report(landed.events)?.data['settlementRedirect']).toBeUndefined();
  });

  it('lets the earlier same-start settler win and redirects the other along the prepaid route exactly once', () => {
    const state = setup();
    const carrier = state.carriers[vanOf(state, racer)];
    if (!carrier) throw new Error('missing racer van');
    carrier.wear = 44;
    const { sent, main, ahead } = startRace(state);
    const fallbackRoute = shortestRoute(state.graph, first, alternate);
    expect(main.settlementFallback).toEqual({ target: alternate, ...fallbackRoute });
    const ownerView = viewFor(sent, racer).movements[main.id];
    expect(ownerView).toMatchObject({ to: first, fallbackTarget: alternate });
    expect(ownerView).not.toHaveProperty('settlementFallback');
    expect(JSON.stringify(viewFor(sent, winner))).not.toContain('fallbackTarget');

    const leader = step(sent, [], ahead.arriveMs);
    expect(district(leader.state, first).settling?.owner).toBe(winner);
    const second = step(leader.state, [], main.arriveMs);
    const redirect = movement(second.state);
    expect(report(second.events)).toMatchObject({
      actors: [racer],
      districts: [first],
      data: { settlementRedirect: alternate },
    });
    expect(second.events.some((e) => e.kind === 'settle.failed')).toBe(false);
    expect(second.state.movements[main.id]).toBeUndefined();
    expect(redirect).toMatchObject({
      from: first,
      to: alternate,
      fallbackLeg: true,
      route: fallbackRoute?.route,
      crewIds: main.crewIds,
      carrierId: main.carrierId,
      cargo: main.cargo,
      value: main.value,
    });
    expect(redirect.settlementFallback).toBeUndefined();
    expect(redirect.fuel).toBeUndefined();
    expect(redirect.arriveMs - redirect.departMs).toBe(
      travelMs(redirect.lengthM, 'van', 44 + balance.wear.perTrip),
    );
    expect(district(second.state, home).warehouse.power).toBe(district(sent, home).warehouse.power);
    expect(district(second.state, home).warehouse.supplies).toBe(toAtoms(30));
    expect(viewFor(second.state, racer).movements[redirect.id]).toMatchObject({
      fallbackLeg: true,
    });
    expect(
      validateOrder(second.state, {
        actorId: racer,
        order: { type: 'recall', movementId: redirect.id },
      }),
    ).toEqual({ ok: false, error: 'fallback_committed' });
    const claim = step(second.state, [], redirect.arriveMs);
    expect(district(claim.state, alternate).settling?.owner).toBe(racer);
    expect(report(claim.events)?.data['settlementRedirect']).toBeUndefined();
    const complete = step(claim.state, [], claim.state.nowMs + 11 * MS_PER_HOUR);
    expect(district(complete.state, first).owner).toBe(winner);
    expect(district(complete.state, alternate).owner).toBe(racer);
    expect(checkInvariants(complete.state)).toEqual([]);
  });

  it('uses the standard failure and refund when the fallback is lost, before or after redirect', () => {
    const pre = startRace(setup());
    const captured = clone(pre.sent);
    function takeAlt(state: GameState) {
      const plot = district(state, alternate);
      plot.owner = winner;
      plot.frontier = 'built';
    }
    takeAlt(captured);
    const atPrimary = step(captured, [], pre.main.arriveMs);
    expect(report(atPrimary.events)?.data['settlementRedirect']).toBeUndefined();
    expect(atPrimary.events.find((e) => e.kind === 'settle.failed')?.data).toMatchObject({
      owner: racer,
      reason: 'taken',
    });
    expect(district(atPrimary.state, home).warehouse.supplies).toBe(toAtoms(90));

    const atRedirect = step(pre.sent, [], pre.main.arriveMs).state;
    const second = movement(atRedirect);
    takeAlt(atRedirect);
    const atAlternate = step(atRedirect, [], second.arriveMs);
    expect(report(atAlternate.events)?.data['settlementRedirect']).toBeUndefined();
    expect(atAlternate.events.find((e) => e.kind === 'settle.failed')).toMatchObject({
      districts: [alternate],
      data: { owner: racer, reason: 'taken' },
    });
    expect(
      Object.values(atAlternate.state.movements).some(
        (m) => m.owner === racer && m.kind === 'settle',
      ),
    ).toBe(false);
    const refund = ['d2_1', 'd3_1'].reduce(
      (sum, id) => sum + district(atAlternate.state, id).warehouse.supplies,
      0,
    );
    expect(refund).toBe(toAtoms(90));
  });

  it('cannot redirect a short supply load and still honors recall on the primary leg', () => {
    const { sent, main } = startRace(setup());
    const short = clone(sent);
    movement(short).cargo.supplies -= toAtoms(4);
    const failed = step(short, [], main.arriveMs);
    expect(failed.events.find((e) => e.kind === 'settle.failed')?.data).toMatchObject({
      owner: racer,
      reason: 'raided',
    });
    expect(report(failed.events)?.data['settlementRedirect']).toBeUndefined();
    expect(district(failed.state, home).warehouse.supplies).toBe(toAtoms(86));
    const recalled = step(
      sent,
      [
        {
          actorId: racer,
          atMs: main.departMs + MS_PER_MINUTE,
          order: { type: 'recall', movementId: main.id },
        },
      ],
      main.arriveMs,
    );
    expect(report(recalled.events)?.data).toMatchObject({ recalled: true });
    expect(report(recalled.events)?.data['settlementRedirect']).toBeUndefined();
    expect(district(recalled.state, home).warehouse.supplies).toBe(toAtoms(90));
    expect(district(recalled.state, home).warehouse.power).toBe(
      district(sent, home).warehouse.power,
    );
  });

  it('never redirects a claim captured by a siege after the settlement started', () => {
    const state = setup();
    const planned = step(state, [settle(state, racer, first, alternate)], state.nowMs).state;
    const main = movement(planned);
    const holding = step(planned, [], main.arriveMs).state;
    expect(district(holding, first).settling?.owner).toBe(racer);
    const crews = crewsOf(holding, winner);
    for (const id of crews) {
      const crew = holding.crews[id];
      if (crew) crew.strength = 500;
    }
    const captured = step(
      holding,
      [
        {
          actorId: winner,
          order: {
            type: 'siege',
            target: first,
            crewIds: crews,
            carrierId: vanOf(holding, winner),
          },
        },
      ],
      holding.nowMs + 8 * MS_PER_HOUR,
    );
    expect(captured.events.find((e) => e.kind === 'settle.failed')?.data).toMatchObject({
      owner: racer,
      reason: 'captured',
    });
    expect(captured.events.some((e) => e.data['settlementRedirect'])).toBe(false);
    expect(district(captured.state, alternate).settling).toBeUndefined();
  });

  it('round-trips the fallback route and replay, and preserves old unflagged failed-race behavior', () => {
    const state = setup();
    const { inputs, sent, main, dispatchEvents } = startRace(state);
    const primary = step(clone(sent), [], main.arriveMs);
    const end = movement(primary.state).arriveMs + 11 * MS_PER_HOUR;
    const resumed = step(clone(primary.state), [], end);
    const direct = step(state, inputs, end);
    expect(hashState(resumed.state)).toBe(hashState(direct.state));
    expect([...dispatchEvents, ...primary.events, ...resumed.events]).toEqual(direct.events);

    const old = startRace(state, false);
    expect(movement(old.sent)).not.toHaveProperty('settlementFallback');
    expect(viewFor(old.sent, racer).movements[old.main.id]).not.toHaveProperty('fallbackTarget');
    const fallbackUnselected = step(clone(old.sent), [], old.main.arriveMs);
    expect(fallbackUnselected.events.find((e) => e.kind === 'settle.failed')?.data).toMatchObject({
      reason: 'taken',
    });
    expect(report(fallbackUnselected.events)?.data).not.toHaveProperty('settlementRedirect');
    expect(district(fallbackUnselected.state, home).warehouse.supplies).toBe(toAtoms(90));
  });
});
