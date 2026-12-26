import { describe, expect, it } from 'vitest';
import { MS_PER_HOUR, balance, toAtoms } from './balance.js';
import { contractWindowMs, depositFor } from './contracts.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { haulFuelFor } from './fuel.js';
import { hashState } from './hash.js';
import { checkInvariants } from './invariants.js';
import { validateOrder } from './orders.js';
import { shortestRoute, shortestRouteAvoiding, travelMs } from './routing.js';
import { step } from './step.js';
import type { Contract, GameState, Input, Order } from './types.js';
import { addPlayer, createWorld } from './world.js';

const taker = 'p1';
const poster = 'p2';
const usualHub = 'hubW';

function home(state: GameState, actorId: string = taker) {
  const d = Object.values(state.districts).find(
    (found) => found.kind !== 'hub' && found.owner === actorId,
  );
  if (!d) throw new Error('missing origin');
  return d;
}

function player(state: GameState, actorId: string = taker) {
  const p = state.players[actorId];
  if (!p) throw new Error('missing contract player');
  return p;
}

function normal(qty = 10, reward = 300) {
  const state = scenario();
  player(state, poster).credits = toAtoms(5000);
  const posted = step(
    state,
    [
      {
        actorId: poster,
        order: { type: 'contract.post', hub: usualHub, good: 'parts', qty, reward, hours: 12 },
      },
    ],
    state.nowMs,
  ).state;
  const c = Object.values(posted.contracts).find((found) => found.poster === poster);
  if (!c) throw new Error('missing posted contract');
  return { state: posted, contract: c };
}

type Haul = Extract<Order, { type: 'haul' }>;

function combined(
  state: GameState,
  c: Contract,
  changes: Partial<Haul> = {},
  actorId = taker,
): Input {
  const [crewId] = crewsOf(state, actorId);
  if (!crewId) throw new Error('missing delivering crew');
  return {
    actorId,
    order: {
      type: 'haul',
      carrierId: vanOf(state, actorId),
      crewIds: [crewId],
      to: c.hub,
      cargo: { [c.good]: c.qty },
      contractId: c.id,
      acceptContract: true,
      ...changes,
    },
  };
}

function rejectedUnchanged(state: GameState, input: Input, contractId: string, reason: string) {
  const result = step(state, [input], state.nowMs);
  expect(result.events.find((e) => e.kind === 'order.rejected')?.data['error']).toBe(reason);
  expect(result.events.some((e) => e.kind === 'contract.taken')).toBe(false);
  expect(result.state.contracts[contractId]).toEqual(state.contracts[contractId]);
  expect(result.state.movements).toEqual(state.movements);
  expect(result.state.crews).toEqual(state.crews);
  expect(result.state.carriers).toEqual(state.carriers);
  expect(player(result.state, input.actorId).credits).toBe(player(state, input.actorId).credits);
  expect(home(result.state, input.actorId).warehouse).toEqual(home(state, input.actorId).warehouse);
}

function launch(state: GameState, input: Input) {
  const accepted = step(state, [input], state.nowMs);
  const haul = Object.values(accepted.state.movements).find(
    (m) => m.owner === input.actorId && m.kind === 'haul',
  );
  if (!haul) throw new Error('missing accepted contract haul');
  return { ...accepted, haul };
}

describe('take and deliver a contract with one order', () => {
  it('takes a player contract, escrows the ordinary deposit, and pays the contract and deposit back upon delivery', () => {
    const { state, contract } = normal();
    const deposit = depositFor(contract.reward);
    const before = player(state).credits;
    const accepted = launch(state, combined(state, contract));
    const dueMs = state.nowMs + 12 * MS_PER_HOUR;
    expect(contractWindowMs(contract)).toBe(12 * MS_PER_HOUR);
    expect(accepted.haul).toMatchObject({ contractId: contract.id, cargo: { parts: toAtoms(10) } });
    expect(accepted.haul.departMs).toBe(state.nowMs);
    expect(accepted.state.contracts[contract.id]).toMatchObject({
      status: 'taken',
      taker,
      deposit,
      dueMs,
    });
    expect(player(accepted.state).credits).toBe(before - deposit);
    expect(home(state).warehouse.parts - home(accepted.state).warehouse.parts).toBe(toAtoms(10));
    expect(accepted.events.find((e) => e.kind === 'contract.taken')).toMatchObject({
      actors: [taker, poster],
      data: { contractId: contract.id, deposit: 30, dueMs },
    });
    const at = step(accepted.state, [], accepted.haul.arriveMs);
    expect(at.events.find((e) => e.kind === 'contract.done')?.data).toMatchObject({
      accepted: 10,
      paid: 300,
      depositReturned: 30,
    });
    expect(player(at.state).credits).toBe(before + contract.reward);
    expect(player(at.state, poster).stash[contract.hub]?.parts).toBe(toAtoms(10));
    expect(at.state.contracts[contract.id]).toBeUndefined();
    expect(checkInvariants(at.state)).toEqual([]);
  });

  it('uses the real starter reservation, custom window, and free deposit', () => {
    const seeded = addPlayer(createWorld(7), { id: taker, districtId: 'd2_1', protectedHours: 0 });
    const state = addPlayer(seeded, { id: poster, districtId: 'd0_0', protectedHours: 0 });
    const c = Object.values(state.contracts).find((candidate) => candidate.reservedFor === taker);
    if (!c?.windowMs) throw new Error('missing real starter contract');
    home(state).kind = 'docks';
    player(state).credits = 0;
    rejectedUnchanged(state, combined(state, c, {}, poster), c.id, 'reserved_contract');
    const sent = launch(state, combined(state, c));
    expect(sent.state.contracts[c.id]).toMatchObject({
      taker,
      deposit: 0,
      dueMs: state.nowMs + c.windowMs,
    });
    expect(player(sent.state).credits).toBe(0);
    expect(sent.haul.arriveMs).toBeLessThan(state.nowMs + c.windowMs);
    const done = step(sent.state, [], sent.haul.arriveMs);
    expect(done.events.find((e) => e.kind === 'contract.done')?.data).toMatchObject({
      accepted: c.qty,
      depositReturned: 0,
    });
    expect(player(done.state).credits).toBe(c.reward);
  });

  it('rejects a worn carrier that ties or exceeds the deadline and does not count the empty return against delivery time', () => {
    const { state, contract } = normal();
    const road = shortestRoute(state.graph, home(state).id, contract.hub);
    const van = state.carriers[vanOf(state, taker)];
    if (!road || !van) throw new Error('missing departure assets');
    van.wear = 63;
    const eta = travelMs(road.lengthM, 'van', van.wear);
    const good = combined(state, contract, { returnHome: true });
    for (const windowMs of [eta, eta - 1]) {
      contract.windowMs = windowMs;
      expect(validateOrder(state, good)).toEqual({ ok: false, error: 'contract_too_late' });
      rejectedUnchanged(state, good, contract.id, 'contract_too_late');
    }
    contract.windowMs = eta + 1;
    const sent = launch(state, good);
    expect(sent.haul.arriveMs - sent.haul.departMs).toBe(eta);
    const done = step(sent.state, [], sent.haul.arriveMs);
    expect(done.events.some((e) => e.kind === 'contract.done')).toBe(true);
    const back = Object.values(done.state.movements).find((m) => m.emptyReturn);
    expect(back?.arriveMs).toBeGreaterThan(sent.haul.arriveMs + 1);
  });

  it('leaves the contract open when exact cargo, fuel, deposit, units or an eligible hub are unavailable', () => {
    const { state, contract } = normal();
    const valid = combined(state, contract);
    if (valid.order.type !== 'haul') throw new Error('expected tagged haul');
    const missingId = { ...valid.order };
    delete missingId.contractId;
    rejectedUnchanged(state, { actorId: taker, order: missingId }, contract.id, 'unknown_contract');
    rejectedUnchanged(
      state,
      combined(state, contract, { contractId: 'missing' }),
      contract.id,
      'unknown_contract',
    );
    rejectedUnchanged(
      state,
      combined(state, contract, { to: 'hubE' }),
      contract.id,
      'invalid_target',
    );
    for (const cargo of [{ parts: 9 }, { parts: 11 }, { power: 10 }, { parts: 10, power: 1 }]) {
      rejectedUnchanged(state, combined(state, contract, { cargo }), contract.id, 'wrong_cargo');
    }
    rejectedUnchanged(
      state,
      combined(state, contract, { sellOnArrival: { good: 'parts', minPrice: 1 } }),
      contract.id,
      'auto_sale_unavailable',
    );
    const noStock = clone(state);
    home(noStock).warehouse.parts = toAtoms(10) - 1;
    rejectedUnchanged(noStock, valid, contract.id, 'insufficient_goods');
    const noFuel = clone(state);
    for (const d of Object.values(noFuel.districts)) if (d.owner === taker) d.warehouse.power = 0;
    rejectedUnchanged(noFuel, valid, contract.id, 'no_fuel');
    const noCash = clone(state);
    player(noCash).credits = depositFor(contract.reward) - 1;
    rejectedUnchanged(noCash, valid, contract.id, 'insufficient_credits');
    const out = step(
      state,
      [
        {
          actorId: taker,
          order: { type: 'move', crewIds: valid.order.crewIds, carrierId: null, to: 'd3_1' },
        },
      ],
      state.nowMs,
    ).state;
    rejectedUnchanged(out, valid, contract.id, 'crew_busy');
    const other = crewsOf(state, taker)[1];
    if (!other) throw new Error('missing second driver');
    const usedVan = step(
      state,
      [
        {
          actorId: taker,
          order: { type: 'move', crewIds: [other], carrierId: vanOf(state, taker), to: 'd3_1' },
        },
      ],
      state.nowMs,
    ).state;
    rejectedUnchanged(usedVan, valid, contract.id, 'carrier_busy');
    const big = normal(balance.carriers.van.cargo + 1, 600);
    rejectedUnchanged(
      big.state,
      combined(big.state, big.contract),
      big.contract.id,
      'over_capacity',
    );
  });

  it('applies the same maximum taken contracts as an ordinary acceptance', () => {
    const { state: original, contract } = normal();
    const state = addPlayer(original, { id: 'p3', districtId: 'd5_3', protectedHours: 0 });
    const show = (hub: string): Input => ({
      actorId: 'p3',
      order: { type: 'contract.post', hub, good: 'parts', qty: 10, reward: 250, hours: 12 },
    });
    const posted = step(state, [show('hubW'), show('hubE')], state.nowMs).state;
    const offers = Object.values(posted.contracts).filter((c) => c.poster === 'p3');
    expect(offers).toHaveLength(balance.contracts.maxTaken);
    const taken = step(
      posted,
      offers.map((c): Input => ({
        actorId: taker,
        order: { type: 'contract.take', contractId: c.id },
      })),
      posted.nowMs,
    ).state;
    rejectedUnchanged(taken, combined(taken, contract), contract.id, 'too_many_contracts');
  });

  it('allows the next simultaneous taker after a rejected plan but never accepts a taken contract again', () => {
    const { state: posted, contract } = normal();
    const state = addPlayer(posted, { id: 'p3', districtId: 'd5_3', protectedHours: 0 });
    home(state, 'p3').warehouse.parts = toAtoms(20);
    const badFirst = combined(state, contract, { cargo: { parts: 9 } });
    const goodSecond = combined(state, contract, {}, 'p3');
    const later = combined(state, contract);
    const result = step(state, [badFirst, goodSecond, later], state.nowMs);
    expect(result.state.contracts[contract.id]?.taker).toBe('p3');
    expect(result.events.filter((e) => e.kind === 'contract.taken')).toHaveLength(1);
    expect(
      result.events.filter((e) => e.kind === 'order.rejected').map((e) => e.data['error']),
    ).toEqual(['wrong_cargo', 'contract_taken']);
    expect(Object.values(result.state.movements).map((m) => m.owner)).toEqual(['p3']);
    expect(player(result.state).credits).toBe(player(state).credits);
    expect(home(result.state).warehouse).toEqual(home(state).warehouse);
  });

  it('composes with a longer spotted detour and a prepaid return, but still lets ordinary raids short a risky direct load', () => {
    const { state, contract } = normal();
    const from = home(state).id;
    const shortest = shortestRoute(state.graph, from, contract.hub);
    const [a, b] = shortest?.route ?? [];
    const raider = crewsOf(state, poster)[0];
    if (!shortest || !a || !b || !raider) throw new Error('missing raid geometry');
    const strong = state.crews[raider];
    if (!strong) throw new Error('missing raider');
    strong.strength = 500;
    const marching = step(
      state,
      [
        {
          actorId: poster,
          order: { type: 'raid', carrierId: null, crewIds: [raider], a, b, hours: 8 },
        },
      ],
      state.nowMs,
    ).state;
    const m = Object.values(marching.movements).find((m) => m.kind === 'raid');
    if (!m) throw new Error('no raid advance');
    const armed = step(marching, [], m.arriveMs).state;
    const book = armed.contracts[contract.id];
    if (!book) throw new Error('expired contract');
    const detour = shortestRouteAvoiding(
      armed.graph,
      from,
      book.hub,
      viewFor(armed, taker).ambushes.map((s) => s.edge),
    );
    if (!detour) throw new Error('missing known alternative');
    expect(detour.lengthM).toBeGreaterThan(shortest.lengthM);
    const safer = combined(armed, book, { avoidAmbushes: true, returnHome: true });
    book.windowMs = travelMs(shortest.lengthM, 'van') + 1;
    rejectedUnchanged(armed, safer, book.id, 'contract_too_late');
    book.windowMs = travelMs(detour.lengthM, 'van') + 1;
    const safe = launch(armed, safer);
    expect(safe.haul).toMatchObject({
      route: detour.route,
      fuel: haulFuelFor('van', detour.lengthM, true),
    });
    const delivered = step(safe.state, [], safe.haul.arriveMs);
    expect(delivered.events.some((e) => e.kind === 'contract.done')).toBe(true);
    expect(Object.values(delivered.state.movements).find((m) => m.emptyReturn)?.route).toEqual(
      [...detour.route].reverse(),
    );
    const risky = launch(armed, combined(armed, book));
    const short = step(risky.state, [], risky.haul.arriveMs);
    expect(short.events.some((e) => e.kind === 'raid.hit')).toBe(true);
    expect(short.events.some((e) => e.kind === 'contract.progress')).toBe(true);
    expect(short.state.contracts[book.id]?.status).toBe('taken');
    expect(short.events.some((e) => e.kind === 'contract.done')).toBe(false);
  });

  it('replays the combined order atomically and preserves ordinary take then partial-send behavior', () => {
    const { state, contract } = normal();
    const input = combined(state, contract);
    const accepted = launch(state, input);
    const end = accepted.haul.arriveMs + 1;
    const resumed = step(clone(accepted.state), [], end);
    const direct = step(state, [input], end);
    expect(hashState(resumed.state)).toBe(hashState(direct.state));
    expect([...accepted.events, ...resumed.events]).toEqual(direct.events);
    if (input.order.type !== 'haul') throw new Error('missing tagged haul');
    const order = { ...input.order, cargo: { parts: 5 } };
    delete order.acceptContract;
    rejectedUnchanged(state, { actorId: taker, order }, contract.id, 'not_taker');
    const taken = step(
      state,
      [{ actorId: taker, order: { type: 'contract.take', contractId: contract.id } }],
      state.nowMs,
    ).state;
    const old = launch(taken, { actorId: taker, order });
    expect(
      step(old.state, [], old.haul.arriveMs).events.some((e) => e.kind === 'contract.progress'),
    ).toBe(true);
  });
});
