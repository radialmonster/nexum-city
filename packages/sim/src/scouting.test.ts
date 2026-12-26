import { describe, expect, it } from 'vitest';
import { MS_PER_HOUR, MS_PER_MINUTE, balance, toAtoms } from './balance.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { fuelFor } from './fuel.js';
import { hashState } from './hash.js';
import { checkInvariants } from './invariants.js';
import { validateOrder } from './orders.js';
import { step } from './step.js';
import type { GameState, Input, Order } from './types.js';
import { addPlayer } from './world.js';

const actor = 'p1';
const home = 'd2_1';
const target = 'd0_0';
const key = `${actor}|${target}`;

function district(state: GameState, id: string) {
  const d = state.districts[id];
  if (!d) throw new Error(`missing district ${id}`);
  return d;
}

function player(state: GameState, id = actor) {
  const p = state.players[id];
  if (!p) throw new Error(`missing player ${id}`);
  return p;
}

function lookout(state: GameState) {
  district(state, home).buildings.push({ type: 'garage', level: 2 });
  player(state).credits = toAtoms(1200);
  const stateWithCarrier = step(
    state,
    [{ actorId: actor, order: { type: 'carrier.buy', districtId: home, kind: 'lookout' } }],
    state.nowMs,
  ).state;
  const carrier = Object.values(stateWithCarrier.carriers).find((c) => c.kind === 'lookout');
  if (!carrier) throw new Error('missing purchased lookout');
  return { state: stateWithCarrier, carrier };
}

function scout(
  state: GameState,
  carrierId: string | null,
  crewId = crewsOf(state, actor)[0],
): Input {
  if (!crewId) throw new Error('missing scout crew');
  return { actorId: actor, order: { type: 'scout', target, crewId, carrierId } };
}

function launch(state: GameState, order: Input) {
  const { state: sent } = step(state, [order], state.nowMs);
  const movement = Object.values(sent.movements).find((m) => m.kind === 'scout');
  if (!movement) throw new Error('no scout movement');
  return { sent, movement };
}

function intel(state: GameState, node = target, viewer = actor) {
  const seen = viewFor(state, viewer).districts[node];
  return seen?.relation === 'visible' ? seen.scoutIntel : undefined;
}

describe('Lookout purchase and scouting', () => {
  it('sells one Lookout for 700 credits only at a completed level 2 Garage', () => {
    const state = scenario();
    expect(Object.values(state.carriers).some((c) => c.kind === 'lookout')).toBe(false);
    const buyer = player(state);
    buyer.credits = toAtoms(2000);
    const d = district(state, home);
    d.buildings = [{ type: 'garage', level: 1 }];
    const buy = (districtId: string): Order => ({
      type: 'carrier.buy',
      districtId,
      kind: 'lookout',
    });
    const bid = { actorId: actor, order: buy(home) };
    expect(validateOrder(state, bid)).toEqual({ ok: false, error: 'garage_required' });
    d.buildings = [{ type: 'garage', level: 2 }];
    const purchase = step(state, [bid], state.nowMs);
    expect(player(purchase.state).credits).toBe(buyer.credits - toAtoms(700));
    expect(purchase.events.find((e) => e.kind === 'carrier.bought')).toMatchObject({
      actors: [actor],
      data: { kind: 'lookout', credits: 700 },
    });
    district(purchase.state, 'd3_1').buildings = [{ type: 'garage', level: 2 }];
    expect(validateOrder(purchase.state, { actorId: actor, order: buy('d3_1') })).toEqual({
      ok: false,
      error: 'too_many_carriers',
    });
    expect(balance.carriers.lookout).toMatchObject({
      speed: 110,
      seats: 1,
      cargo: 8,
      toughness: 4,
    });
    expect(fuelFor('lookout', 1000)).toBe(toAtoms(0.035));
  });

  it('reports current fortifications for 4 hours on a normal scout and 12 hours in a Lookout', () => {
    const { state, carrier } = lookout(scenario());
    const observed = district(state, target);
    observed.buildings.push({ type: 'walls', level: 2 });
    observed.stance = 'pullback';
    for (const [carrierId, hours] of [
      [null, 4],
      [vanOf(state, actor), 4],
      [carrier.id, 12],
    ] as const) {
      const { sent, movement } = launch(state, scout(state, carrierId));
      expect(intel(sent)).toBeUndefined();
      const done = step(sent, [], movement.arriveMs);
      const untilMs = movement.arriveMs + hours * MS_PER_HOUR;
      const expected = { wallsLevel: 2, stance: 'pullback', untilMs };
      const report = done.events.find((e) => e.kind === 'arrived');
      expect(report).toMatchObject({
        actors: [actor],
        at: movement.arriveMs,
        data: { scoutIntel: expected },
      });
      expect(viewFor(done.state, actor).reveals[target]).toBe(untilMs);
      expect(intel(done.state)).toEqual(expected);

      const changed = clone(done.state);
      district(changed, target).buildings = [];
      district(changed, target).stance = 'hold';
      expect(intel(step(changed, [], untilMs - 1).state)).toEqual({
        wallsLevel: 0,
        stance: 'hold',
        untilMs,
      });
      const expired = step(changed, [], untilMs).state;
      expect(viewFor(expired, actor).districts[target]?.relation).toBe('visible');
      expect(intel(expired)).toBeUndefined();
      // The event that the returning player reads retains the facts at arrival, not today's facts.
      expect(report?.data['scoutIntel']).toEqual(expected);
    }
  });

  it('keeps each duration at its maximum, without stacking or shortening an active window', () => {
    const { state, carrier } = lookout(scenario());
    const [first, second] = crewsOf(state, actor);
    if (!first || !second) throw new Error('missing two scouts');
    const normal = scout(state, vanOf(state, actor), second);
    const sent = launch(state, scout(state, carrier.id, first));
    const early = step(sent.sent, [], sent.movement.arriveMs).state;
    const expiry = sent.movement.arriveMs + 12 * MS_PER_HOUR;
    expect(intel(early)?.untilMs).toBe(expiry);
    const normalSent = launch(early, normal);
    const afterNormal = step(normalSent.sent, [], normalSent.movement.arriveMs);
    expect(intel(afterNormal.state)?.untilMs).toBe(expiry);
    expect(afterNormal.events.find((e) => e.kind === 'arrived')?.data['scoutIntel']).toMatchObject({
      untilMs: expiry,
    });

    const beforeLookout = launch(state, normal);
    const firstArrival = step(beforeLookout.sent, [], beforeLookout.movement.arriveMs).state;
    const later = launch(firstArrival, scout(firstArrival, carrier.id, first));
    const laterArrival = step(later.sent, [], later.movement.arriveMs).state;
    expect(intel(laterArrival)?.untilMs).toBe(later.movement.arriveMs + 12 * MS_PER_HOUR);
  });

  it('does not copy intel to other districts, players, ordinary sight or old reveal records', () => {
    const state = addPlayer(scenario(), { id: 'p3', districtId: 'd5_3', protectedHours: 0 });
    const neighbourId = state.graph.edges
      .flatMap((edge) => (edge.a === target ? [edge.b] : edge.b === target ? [edge.a] : []))
      .find((id) => district(state, id).kind !== 'hub');
    if (!neighbourId) throw new Error('missing target neighbour');
    district(state, neighbourId).buildings.push({ type: 'walls', level: 3 });
    district(state, target).buildings.push({ type: 'walls', level: 2 });
    district(state, target).warehouse.parts = toAtoms(987);
    state.reveals[`p3|${target}`] = state.nowMs + 12 * MS_PER_HOUR;
    state.reveals[key] = state.nowMs + 5 * MS_PER_HOUR;
    expect(viewFor(state, actor).districts[target]?.relation).toBe('visible');
    expect(intel(state)).toBeUndefined();

    const { sent, movement } = launch(state, scout(state, vanOf(state, actor)));
    const done = step(sent, [], movement.arriveMs).state;
    const view = viewFor(done, actor);
    const seen = view.districts[target];
    if (seen?.relation !== 'visible') throw new Error('target should be a visible rival');
    expect(seen.scoutIntel).toMatchObject({ wallsLevel: 2, stance: 'hold' });
    expect(seen.scoutIntel?.untilMs).toBe(movement.arriveMs + 4 * MS_PER_HOUR);
    expect(seen).not.toHaveProperty('warehouse');
    expect(seen).not.toHaveProperty('garrison');
    expect(seen).not.toHaveProperty('buildings');
    expect(Object.values(view.crews).every((crew) => crew.owner === actor)).toBe(true);
    expect(view.districts[neighbourId]?.relation).toBe('visible');
    expect(intel(done, neighbourId)).toBeUndefined();
    expect(viewFor(done, 'p3').districts[target]?.relation).toBe('visible');
    expect(intel(done, target, 'p3')).toBeUndefined();
  });

  it('patrols still grant street sight but no exact fortification intel', () => {
    const state = scenario();
    const [crew] = crewsOf(state, actor);
    if (!crew) throw new Error('missing patrol crew');
    player(state).jobs = [
      { id: 'test-patrol', kind: 'patrol', minutes: 4, creditsAtoms: 0, pick: 0 },
    ];
    const done = step(
      state,
      [{ actorId: actor, order: { type: 'job.take', jobId: 'test-patrol', crewId: crew } }],
      state.nowMs + 4 * MS_PER_MINUTE,
    );
    expect(done.events.find((e) => e.kind === 'job.done')?.data['job']).toBe('patrol');
    expect(Object.keys(viewFor(done.state, actor).reveals).length).toBeGreaterThan(0);
    expect(done.state.scoutReveals).toBeUndefined();
    expect(Object.values(viewFor(done.state, actor).districts).some((d) => 'scoutIntel' in d)).toBe(
      false,
    );
  });

  it('recalls before arrival without intel, but completes first at the same timestamp', () => {
    const { state, carrier } = lookout(scenario());
    const { sent, movement } = launch(state, scout(state, carrier.id));
    const recall: Input = { actorId: actor, order: { type: 'recall', movementId: movement.id } };
    const recalled = step(
      sent,
      [{ ...recall, atMs: movement.arriveMs - 1 }],
      movement.arriveMs + MS_PER_HOUR * 3,
    );
    expect(recalled.events.find((e) => e.kind === 'arrived')?.data).toMatchObject({
      recalled: true,
    });
    expect(recalled.events.find((e) => e.kind === 'arrived')?.data['scoutIntel']).toBeUndefined();
    expect(recalled.state.scoutReveals).toBeUndefined();
    const simultaneous = step(sent, [{ ...recall, atMs: movement.arriveMs }], movement.arriveMs);
    expect(intel(simultaneous.state)?.untilMs).toBe(movement.arriveMs + 12 * MS_PER_HOUR);
    expect(simultaneous.events.find((e) => e.kind === 'order.rejected')?.data['error']).toBe(
      'unknown_movement',
    );
  });

  it('resumes older snapshots without scout provenance and replays the new movement exactly', () => {
    const { state, carrier } = lookout(scenario());
    const input = scout(state, carrier.id);
    const { sent, movement } = launch(state, input);
    expect(sent.scoutReveals).toBeUndefined();
    const after = movement.arriveMs + 13 * MS_PER_HOUR;
    const resumed = step(clone(sent), [], after);
    const direct = step(state, [input], after);
    expect(hashState(resumed.state)).toBe(hashState(direct.state));
    expect(resumed.events).toEqual(direct.events);
    expect(intel(resumed.state)).toBeUndefined();
    expect(checkInvariants(resumed.state)).toEqual([]);
  });
});
