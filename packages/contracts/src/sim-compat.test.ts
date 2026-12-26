import {
  ORDER_ERRORS,
  BUILDING_TYPES as SIM_BUILDING_TYPES,
  addPlayer,
  createWorld,
  quoteCrewKit,
  recruitSuppliesAt,
  standings,
  step,
  toAtoms,
  viewFor,
} from '@nexum/sim';
import type {
  AutoSaleReport as SimAutoSaleReport,
  GameState,
  Movement,
  Order,
  PlayerView as SimPlayerView,
  SimEvent,
  SimEventKind,
  Standing as SimStanding,
} from '@nexum/sim';
import { describe, expect, it } from 'vitest';
import {
  BUILDING_TYPES,
  SIM_EVENT_KINDS,
  autoSaleReportSchema,
  movementSchema,
  orderSchema,
  playerViewSchema,
  scoutIntelSchema,
  simEventSchema,
  standingSchema,
} from './index.js';
import type { OrderBody } from './index.js';

// Compile-time: everything the sim produces or accepts is a valid contract shape. The reverse
// direction for orders (a parsed body being a sim `Order`) cannot be assignment-checked because
// zod types optional keys as `?: T | undefined`, so the server casts after parsing; the runtime
// tests below cover it.
const toBody = (o: Order): OrderBody => o;
const toEvent = (e: SimEvent): ReturnType<typeof simEventSchema.parse> => e;
const toMovement = (m: Movement): ReturnType<typeof movementSchema.parse> => m;
const toView = (v: SimPlayerView): ReturnType<typeof playerViewSchema.parse> => v;
const toStanding = (s: SimStanding): ReturnType<typeof standingSchema.parse> => s;
const toAutoSaleReport = (r: SimAutoSaleReport): ReturnType<typeof autoSaleReportSchema.parse> => r;
void [toBody, toEvent, toMovement, toView, toStanding, toAutoSaleReport];

// Compile-time: the event-kind lists agree in both directions (a kind missing on either side
// makes one of these fail to compile).
type ContractKind = (typeof SIM_EVENT_KINDS)[number];
const simKindsCovered: SimEventKind extends ContractKind ? true : never = true;
const contractKindsExist: ContractKind extends SimEventKind ? true : never = true;
void [simKindsCovered, contractKindsExist];

describe('contracts mirror the sim', () => {
  it('lists exactly the sim order errors', async () => {
    const { ORDER_ERROR_CODES } = await import('./orders.js');
    expect([...ORDER_ERROR_CODES]).toEqual([...ORDER_ERRORS]);
  });

  it('lists exactly the sim building types', () => {
    expect(BUILDING_TYPES).toEqual(SIM_BUILDING_TYPES);
  });

  it('accepts every order shape and rejects junk', () => {
    const orders: Order[] = [
      { type: 'move', carrierId: null, crewIds: ['c1'], to: 'd1_1' },
      { type: 'haul', carrierId: 'v1', crewIds: ['c1'], to: 'hubW', cargo: { parts: 5 } },
      {
        type: 'haul',
        carrierId: 'v1',
        crewIds: ['c1'],
        to: 'hubW',
        cargo: { parts: 5 },
        avoidAmbushes: true,
      },
      {
        type: 'haul',
        carrierId: 'v1',
        crewIds: ['c1'],
        to: 'hubW',
        cargo: { parts: 5 },
        returnHome: true,
      },
      { type: 'build', districtId: 'd0_0', building: 'workshop' },
      { type: 'build', districtId: 'd0_0', building: 'quarters' },
      { type: 'siege', carrierId: null, crewIds: ['c1', 'c2'], target: 'd1_0' },
      { type: 'reinforce', carrierId: 'v1', crewIds: ['c1'], to: 'd0_0' },
      { type: 'scout', crewId: 'c1', carrierId: null, target: 'd2_2' },
      { type: 'stance', districtId: 'd0_0', stance: 'pullback' },
      { type: 'recall', movementId: 'm1' },
      { type: 'recruit', districtId: 'd0_0' },
      { type: 'reserve.plan', target: 'd1_0', crewId: 'c1', carrierId: null },
      { type: 'reserve.cancel' },
      { type: 'settle', carrierId: 'v1', crewIds: ['c1'], target: 'd3_0' },
      { type: 'settle', carrierId: 'v1', crewIds: ['c1'], target: 'd3_0', fallbackTarget: 'd3_1' },
      { type: 'raid', carrierId: 'v1', crewIds: ['c1', 'c2'], a: 'n1', b: 'n2', hours: 6 },
      {
        type: 'haul',
        carrierId: 'v1',
        crewIds: ['c1'],
        to: 'hubW',
        cargo: { parts: 20 },
        contractId: 'k1',
      },
      {
        type: 'haul',
        carrierId: 'v1',
        crewIds: ['c1'],
        to: 'hubW',
        cargo: { parts: 20 },
        contractId: 'k1',
        acceptContract: true,
      },
      { type: 'contract.post', hub: 'hubW', good: 'parts', qty: 20, reward: 400, hours: 12 },
      { type: 'contract.take', contractId: 'k1' },
      { type: 'contract.cancel', contractId: 'k1' },
      { type: 'carrier.buy', districtId: 'd0_0', kind: 'runner' },
      { type: 'carrier.buy', districtId: 'd0_0', kind: 'lockbox' },
      { type: 'carrier.buy', districtId: 'd0_0', kind: 'mule' },
      { type: 'carrier.buy', districtId: 'd0_0', kind: 'crewbus' },
      { type: 'carrier.buy', districtId: 'd0_0', kind: 'lookout' },
      { type: 'carrier.recover', carrierId: 'v1', crewId: 'c1' },
      { type: 'crew.equip', districtId: 'd0_0', crewId: 'c1', pattern: 'breach', tier: 2 },
      { type: 'job.take', jobId: 'j1', crewId: 'c1' },
      { type: 'job.take', jobId: 'j2', crewId: 'c1', carrierId: 'v1' },
    ];
    for (const o of orders) expect(orderSchema.parse(o)).toEqual(o);
    expect(orderSchema.safeParse({ type: 'nuke', districtId: 'x' }).success).toBe(false);
    expect(
      orderSchema.safeParse({ type: 'carrier.buy', districtId: 'x', kind: 'van' }).success,
    ).toBe(false);
    expect(orderSchema.safeParse({ type: 'recruit', districtId: 'x', extra: 1 }).success).toBe(
      false,
    );
    expect(orderSchema.safeParse({ type: 'siege', carrierId: null, crewIds: [] }).success).toBe(
      false,
    );
    expect(
      orderSchema.safeParse({ type: 'move', carrierId: null, crewIds: [], to: '' }).success,
    ).toBe(false);
  });

  it('parses a real fogged view and the standings', () => {
    let state: GameState = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    state = addPlayer(state, { id: 'p2', districtId: 'd5_3' });
    const view = viewFor(state, 'p1');
    expect(playerViewSchema.parse(view)).toEqual(view);
    expect(Object.values(view.districts).some((d) => d.relation === 'remembered')).toBe(true);
    const board = standings(state);
    expect(board.map((s) => standingSchema.parse(s))).toEqual(board);
  });

  it('parses one-shot limit sale instructions, movement data and arrival reports', () => {
    const start = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    const crewId = start.districts['d0_0']?.garrison[0];
    if (!crewId) throw new Error('missing starter crew');
    const limit = { good: 'parts', minPrice: 100_000 } as const;
    const order: Order = {
      type: 'haul',
      carrierId: null,
      crewIds: [crewId],
      to: 'hubW',
      cargo: { parts: 5 },
      sellOnArrival: limit,
    };
    expect(orderSchema.parse(order)).toEqual(order);
    expect(
      orderSchema.safeParse({ ...order, sellOnArrival: { ...limit, minPrice: 10.5 } }).success,
    ).toBe(false);
    expect(
      orderSchema.safeParse({ ...order, sellOnArrival: { ...limit, good: 'gold' } }).success,
    ).toBe(false);
    const sent = step(start, [{ actorId: 'p1', order }], start.nowMs);
    const [haul] = Object.values(sent.state.movements);
    if (!haul) throw new Error('missing outbound haul');
    const owned = playerViewSchema.parse(viewFor(sent.state, 'p1')).movements[haul.id];
    expect(owned?.sellOnArrival).toEqual(limit);
    const arrived = step(sent.state, [], haul.arriveMs);
    const event = simEventSchema.parse(arrived.events.find((e) => e.kind === 'arrived'));
    expect(event.actors).toEqual(['p1']);
    expect(autoSaleReportSchema.parse(event.data['autoSale'])).toEqual({
      ...limit,
      status: 'placed',
      qty: 5,
      remaining: 5,
      orderId: 'o1',
    });
    expect(
      autoSaleReportSchema.parse({ ...limit, status: 'skipped', qty: 0, reason: 'no_whole_goods' }),
    ).toMatchObject({ status: 'skipped', qty: 0 });
  });

  it('parses true-only contract dispatch and applies normal events and tagged haul', () => {
    const start = addPlayer(createWorld(7), { id: 'p1', districtId: 'd2_1' });
    const c = Object.values(start.contracts).find((contract) => contract.reservedFor === 'p1');
    const v = Object.values(start.carriers).find((carrier) => carrier.owner === 'p1');
    const crewId = start.districts['d2_1']?.garrison[0];
    if (!c || !v || !crewId) throw new Error('missing starter resources');
    const order: Order = {
      type: 'haul',
      carrierId: v.id,
      crewIds: [crewId],
      to: c.hub,
      cargo: { [c.good]: c.qty },
      contractId: c.id,
      acceptContract: true,
    };
    expect(orderSchema.parse(order)).toEqual(order);
    expect(orderSchema.safeParse({ ...order, acceptContract: false }).success).toBe(false);
    expect(
      orderSchema.safeParse({
        type: 'move',
        carrierId: v.id,
        crewIds: [crewId],
        to: c.hub,
        acceptContract: true,
      }).success,
    ).toBe(false);
    const sent = step(start, [{ actorId: 'p1', order }], start.nowMs);
    const view = playerViewSchema.parse(viewFor(sent.state, 'p1'));
    expect(Object.values(view.movements)).toEqual([
      expect.objectContaining({ kind: 'haul', contractId: c.id }),
    ]);
    expect(
      simEventSchema.parse(sent.events.find((e) => e.kind === 'contract.taken')),
    ).toMatchObject({ actors: ['p1'], data: { contractId: c.id, deposit: 0 } });
  });

  it('round-trips the owner-only standby plan and its private dispatch report', () => {
    const seeded = addPlayer(createWorld(7), { id: 'p1', districtId: 'd2_1', protectedHours: 0 });
    const state = addPlayer(seeded, { id: 'p2', districtId: 'd0_0', protectedHours: 0 });
    const district = state.districts['d3_1'];
    const crewId = state.districts['d2_1']?.garrison[0];
    const hostileCrew = state.districts['d0_0']?.garrison[0];
    if (!district || !crewId || !hostileCrew) throw new Error('scenario reserve assets missing');
    district.owner = 'p1';
    const expected = { from: 'd2_1', target: district.id, crewId, carrierId: null };
    const order: Order = { type: 'reserve.plan', target: district.id, crewId, carrierId: null };
    expect(orderSchema.parse(order)).toEqual(order);
    const standby = step(state, [{ actorId: 'p1', order }], state.nowMs);
    expect(playerViewSchema.parse(viewFor(standby.state, 'p1')).self.reserve).toEqual(expected);
    expect(playerViewSchema.parse(viewFor(standby.state, 'p2')).self.reserve).toBeUndefined();
    const receipt = simEventSchema.parse(standby.events.find((e) => e.kind === 'reserve.planned'));
    expect(receipt).toMatchObject({ actors: ['p1'], districts: [district.id], data: expected });
    const marching = step(
      standby.state,
      [
        {
          actorId: 'p2',
          order: { type: 'siege', target: district.id, crewIds: [hostileCrew], carrierId: null },
        },
      ],
      standby.state.nowMs,
    ).state;
    const [m] = Object.values(marching.movements);
    if (!m) throw new Error('missing siege movement');
    const attacked = step(marching, [], m.arriveMs);
    const sent = simEventSchema.parse(attacked.events.find((e) => e.kind === 'reserve.sent'));
    expect(sent).toMatchObject({
      actors: ['p1'],
      districts: [district.id],
      data: expect.objectContaining(expected),
    });
    const view = playerViewSchema.parse(viewFor(attacked.state, 'p1'));
    expect(view.self.reserve).toBeUndefined();
    expect(Object.values(view.movements)).toEqual([
      expect.objectContaining({ kind: 'reinforce', to: district.id, crewIds: [crewId] }),
    ]);
  });

  it('preserves owner recovery markers and the private two-leg arrival events', () => {
    const seeded = addPlayer(createWorld(7), { id: 'p1', districtId: 'd2_1' });
    const state = addPlayer(seeded, { id: 'p2', districtId: 'd0_0' });
    const parked = Object.values(state.carriers).find((c) => c.owner === 'p1');
    const crewId = state.districts['d2_1']?.garrison[0];
    if (!parked || !crewId) throw new Error('scenario recovery assets missing');
    parked.loc = { at: 'd0_0' };
    const order: Order = { type: 'carrier.recover', carrierId: parked.id, crewId };
    expect(orderSchema.parse(order)).toEqual(order);
    const sent = step(state, [{ actorId: 'p1', order }], state.nowMs).state;
    const [walk] = Object.values(sent.movements);
    if (!walk) throw new Error('missing pickup movement');
    const view = playerViewSchema.parse(viewFor(sent, 'p1'));
    expect(view.movements[walk.id]).toMatchObject({ kind: 'move', recoveryCarrierId: parked.id });
    expect(playerViewSchema.parse(viewFor(sent, 'p2')).movements[walk.id]).toBeUndefined();
    const pickup = step(sent, [], walk.arriveMs);
    const at = playerViewSchema.parse(viewFor(pickup.state, 'p1'));
    expect(Object.values(at.movements)).toEqual([
      expect.objectContaining({ kind: 'move', recoveryReturn: 'vehicle', carrierId: parked.id }),
    ]);
    expect(Object.values(at.movements)[0]).not.toHaveProperty('recoveryCarrierId');
    const event = simEventSchema.parse(pickup.events.find((e) => e.kind === 'arrived'));
    expect(event).toMatchObject({
      actors: ['p1'],
      data: {
        recovery: 'picked_up',
        recoveryCarrierId: parked.id,
        recoveryTo: 'd2_1',
      },
    });
  });

  it('preserves the owner-only settlement fallback markers without the reserved route', () => {
    const initial = addPlayer(createWorld(7), { id: 'p1', districtId: 'd2_1' });
    const state = addPlayer(initial, { id: 'p2', districtId: 'd0_0' });
    for (const id of ['d1_0', 'd1_1']) {
      const target = state.districts[id];
      if (!target) throw new Error('missing frontier');
      target.frontier = 'open';
    }
    const settle = (actorId: string, at: string, fallbackTarget?: string) => {
      const d = state.districts[at];
      const crew = d?.garrison[0];
      if (!d || !crew) throw new Error('missing settling district');
      d.warehouse.supplies = toAtoms(60);
      const order: Order = {
        type: 'settle',
        carrierId: null,
        crewIds: [crew],
        target: 'd1_0',
        ...(fallbackTarget ? { fallbackTarget } : {}),
      };
      expect(orderSchema.parse(order)).toEqual(order);
      return { actorId, order };
    };
    const sent = step(
      state,
      [settle('p1', 'd2_1', 'd1_1'), settle('p2', 'd0_0')],
      state.nowMs,
    ).state;
    const main = Object.values(sent.movements).find((m) => m.owner === 'p1');
    if (!main) throw new Error('missing settlement movement');
    expect(main.settlementFallback).toMatchObject({ target: 'd1_1', route: ['d1_0', 'd1_1'] });
    const outbound = playerViewSchema.parse(viewFor(sent, 'p1')).movements[main.id];
    expect(outbound).toMatchObject({ fallbackTarget: 'd1_1' });
    expect(outbound).not.toHaveProperty('settlementFallback');
    const arrived = step(sent, [], main.arriveMs);
    const view = playerViewSchema.parse(viewFor(arrived.state, 'p1'));
    expect(Object.values(view.movements)).toEqual([
      expect.objectContaining({ kind: 'settle', from: 'd1_0', to: 'd1_1', fallbackLeg: true }),
    ]);
    const notice = simEventSchema.parse(
      arrived.events.find((e) => e.kind === 'arrived' && e.actors.includes('p1')),
    );
    expect(notice).toMatchObject({ actors: ['p1'], data: { settlementRedirect: 'd1_1' } });
  });

  it('keeps the optional detour intent on the owner hauling and returning', () => {
    const start = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    const crewId = start.districts['d0_0']?.garrison[0];
    if (!crewId) throw new Error('missing starter crew');
    const order: Order = {
      type: 'haul',
      carrierId: null,
      crewIds: [crewId],
      to: 'hubW',
      cargo: { parts: 5 },
      returnHome: true,
      avoidAmbushes: true,
    };
    expect(orderSchema.parse(order)).toEqual(order);
    expect(orderSchema.safeParse({ ...order, avoidAmbushes: 'true' }).success).toBe(false);
    const sent = step(start, [{ actorId: 'p1', order }], start.nowMs).state;
    const [haul] = Object.values(sent.movements);
    if (!haul) throw new Error('missing outbound haul');
    const owned = playerViewSchema.parse(viewFor(sent, 'p1')).movements[haul.id];
    expect(owned?.avoidAmbushes).toBe(true);
    expect(movementSchema.safeParse({ ...owned, avoidAmbushes: false }).success).toBe(false);
    const arrived = step(sent, [], haul.arriveMs);
    const view = playerViewSchema.parse(viewFor(arrived.state, 'p1'));
    expect(Object.values(view.movements)).toEqual([
      expect.objectContaining({ kind: 'move', emptyReturn: true, avoidAmbushes: true }),
    ]);
  });

  it('preserves true-only haul and empty-return markers on owned movements', () => {
    const start = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    const crewId = start.districts['d0_0']?.garrison[0];
    if (!crewId) throw new Error('missing starter crew');
    const order = {
      type: 'haul',
      carrierId: null,
      crewIds: [crewId],
      to: 'hubW',
      cargo: { parts: 5 },
    } as const;
    expect(orderSchema.parse({ ...order, returnHome: false })).toMatchObject({ returnHome: false });
    expect(orderSchema.safeParse({ ...order, returnHome: 'true' }).success).toBe(false);
    const sent = step(
      start,
      [{ actorId: 'p1', order: { ...order, crewIds: [crewId], returnHome: true } }],
      start.nowMs,
    );
    const [haul] = Object.values(sent.state.movements);
    if (!haul) throw new Error('missing outbound haul');
    const owned = playerViewSchema.parse(viewFor(sent.state, 'p1')).movements[haul.id];
    expect(owned?.returnHome).toBe(true);
    expect(movementSchema.safeParse({ ...owned, returnHome: false }).success).toBe(false);
    const arrived = step(sent.state, [], haul.arriveMs);
    const view = playerViewSchema.parse(viewFor(arrived.state, 'p1'));
    expect(Object.values(view.movements)).toEqual([
      expect.objectContaining({ kind: 'move', emptyReturn: true }),
    ]);
    const event = arrived.events.find((e) => e.kind === 'arrived');
    expect(simEventSchema.parse(event).data).toMatchObject({
      autoReturn: 'started',
      autoReturnTo: 'd0_0',
    });
  });

  it('round-trips Crew Quarters construction and exposes the completed recruit quote', () => {
    const start = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    const district = start.districts['d0_0'];
    if (!district) throw new Error('scenario district missing');
    district.warehouse.parts = toAtoms(45);
    district.warehouse.supplies = toAtoms(25);
    const order: Order = { type: 'build', districtId: district.id, building: 'quarters' };
    expect(orderSchema.parse(order)).toEqual(order);
    const begun = step(start, [{ actorId: 'p1', order }], start.nowMs);
    const owned = (s: GameState) => {
      const d = playerViewSchema.parse(viewFor(s, 'p1')).districts[district.id];
      if (d?.relation !== 'own') throw new Error('missing owned district');
      return d;
    };
    const pending = owned(begun.state);
    expect(pending.construction).toMatchObject({ building: 'quarters', level: 1 });
    expect(recruitSuppliesAt(pending)).toBe(20);
    if (!pending.construction) throw new Error('missing pending structure');
    const complete = step(begun.state, [], pending.construction.completesAtMs);
    expect(owned(complete.state).buildings).toContainEqual({ type: 'quarters', level: 1 });
    expect(recruitSuppliesAt(owned(complete.state))).toBe(15);
    const event = simEventSchema.parse(complete.events.find((e) => e.kind === 'build.done'));
    expect(event).toMatchObject({ actors: ['p1'], data: { building: 'quarters', level: 1 } });
  });

  it('validates kit patterns and tiers and preserves owned kits through the player-view schema', () => {
    const start = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    const district = start.districts['d0_0'];
    const player = start.players['p1'];
    const crewId = district?.garrison[0];
    if (!district || !player || !crewId) throw new Error('scenario assets missing');
    district.buildings = [{ type: 'workshop', level: 2 }];
    player.credits = toAtoms(1000);
    const order = {
      type: 'crew.equip',
      districtId: district.id,
      crewId,
      pattern: 'bulwark',
      tier: 1,
    } as const;
    expect(orderSchema.parse(order)).toEqual(order);
    for (const invalid of [{ tier: '1' }, { tier: 0 }, { tier: 3 }, { pattern: 'other' }]) {
      expect(orderSchema.safeParse({ ...order, ...invalid }).success).toBe(false);
    }
    const { state, events } = step(start, [{ actorId: player.id, order }], start.nowMs);
    const parsed = playerViewSchema.parse(viewFor(state, player.id));
    expect(parsed.crews[crewId]?.kit).toEqual({ pattern: 'bulwark', tier: 1 });
    const home = parsed.districts[district.id];
    if (home?.relation !== 'own') throw new Error('home is not owned');
    expect(
      quoteCrewKit(
        {
          playerId: parsed.playerId,
          credits: parsed.self.credits,
          nowMs: parsed.nowMs,
          crew: parsed.crews[crewId],
          district: home,
          besieged: home.siege !== null,
        },
        { pattern: 'bulwark', tier: 2 },
      ),
    ).toEqual({ ok: true, credits: 250 });
    const event = events.find((e) => e.kind === 'crew.equipped');
    expect(simEventSchema.parse(event)).toMatchObject({
      actors: [player.id],
      data: { crewId, pattern: 'bulwark', tier: 1, credits: 250 },
    });
  });

  it('parses purchased specialist carriers and their private purchase events', () => {
    const start = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    const district = start.districts['d0_0'];
    const player = start.players['p1'];
    if (!district || !player) throw new Error('scenario district or player missing');
    district.buildings.push({ type: 'garage', level: 2 });
    player.credits = toAtoms(3000);
    const { state, events } = step(
      start,
      (['lockbox', 'mule', 'crewbus', 'lookout'] as const).map((kind) => ({
        actorId: player.id,
        order: { type: 'carrier.buy', districtId: district.id, kind },
      })),
      start.nowMs + 1,
    );
    const view = playerViewSchema.parse(viewFor(state, player.id));
    expect(Object.values(view.carriers).map((c) => c.kind)).toEqual([
      'van',
      'lockbox',
      'mule',
      'crewbus',
      'lookout',
    ]);
    const purchases = events.filter((e) => e.kind === 'carrier.bought');
    expect(purchases).toHaveLength(4);
    for (const event of purchases) {
      expect(simEventSchema.parse(event)).toEqual(event);
      expect(event.actors).toEqual([player.id]);
    }
  });

  it('preserves exact scout intel in the live view and private arrival event', () => {
    const seeded = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    const state = addPlayer(seeded, { id: 'p2', districtId: 'd5_3' });
    const crewId = state.districts['d0_0']?.garrison[0];
    const target = state.districts['d5_3'];
    if (!crewId || !target) throw new Error('scenario assets missing');
    target.buildings.push({ type: 'walls', level: 2 });
    target.stance = 'pullback';
    const first = step(
      state,
      [{ actorId: 'p1', order: { type: 'scout', crewId, target: target.id, carrierId: null } }],
      state.nowMs,
    ).state;
    const [movement] = Object.values(first.movements);
    if (!movement) throw new Error('missing scout movement');
    const arrived = step(first, [], movement.arriveMs);
    const view = playerViewSchema.parse(viewFor(arrived.state, 'p1')).districts[target.id];
    if (view?.relation !== 'visible') throw new Error('missing scouting visibility');
    const event = simEventSchema.parse(arrived.events.find((e) => e.kind === 'arrived'));
    const report = scoutIntelSchema.parse(event.data['scoutIntel']);
    expect(event.actors).toEqual(['p1']);
    expect(report).toEqual(view.scoutIntel);
    expect(report).toMatchObject({ wallsLevel: 2, stance: 'pullback' });
    expect(scoutIntelSchema.safeParse({ ...report, garrison: ['c1'] }).success).toBe(false);
  });

  it('carries worn carriers, tower levels and the new event kinds', () => {
    let state: GameState = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    state = addPlayer(state, { id: 'p2', districtId: 'd5_3' });
    const van = Object.values(state.carriers).find((c) => c.owner === 'p1');
    if (!van) throw new Error('no van');
    van.wear = 55;
    const d = state.districts['d1_0'];
    if (d) d.buildings.push({ type: 'watchtower', level: 2 });
    const view = viewFor(state, 'p1');
    const parsed = playerViewSchema.parse(view);
    expect(parsed.carriers[van.id]?.wear).toBe(55);
    const seen = Object.values(parsed.districts).find((x) => x.id === 'd1_0');
    expect(seen && 'watchtower' in seen ? seen.watchtower : 0).toBe(2);
    // An unworn carrier needs no `wear`, and an older view without `watchtower` still parses.
    const plain = Object.values(parsed.carriers).find((c) => c.id !== van.id);
    expect(plain === undefined || plain.wear === undefined).toBe(true);
    for (const kind of ['carrier.worn', 'carrier.repaired', 'raid.spotted'] as const) {
      expect(SIM_EVENT_KINDS).toContain(kind);
    }
    expect(
      orderSchema.safeParse({ type: 'build', districtId: 'd0_0', building: 'garage' }).success,
    ).toBe(true);
    expect(
      orderSchema.safeParse({ type: 'build', districtId: 'd0_0', building: 'watchtower' }).success,
    ).toBe(true);
  });

  it('parses a newcomer view: rush, street jobs, the reserved starter contract and a job under way', () => {
    let state: GameState = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    const before = viewFor(state, 'p1');
    expect(before.self.jobs).toHaveLength(3);
    expect(before.self.rushUntilMs).toBeGreaterThan(0);
    expect(Object.values(before.contracts).some((c) => c.reservedFor === 'p1')).toBe(true);
    expect(playerViewSchema.parse(before)).toEqual(before);
    const job = before.self.jobs.find((j) => j.kind === 'salvage');
    const crew = Object.values(before.crews)[0];
    if (!job || !crew) throw new Error('no salvage job or crew');
    state = step(
      state,
      [{ actorId: 'p1', order: { type: 'job.take', jobId: job.id, crewId: crew.id } }],
      state.nowMs + 1,
    ).state;
    const during = viewFor(state, 'p1');
    expect(Object.values(during.movements).some((m) => m.kind === 'job')).toBe(true);
    expect(playerViewSchema.parse(during)).toEqual(during);
  });

  it('parses contracts on the board, hiding rivals progress', () => {
    let state: GameState = addPlayer(createWorld(1), { id: 'p1', districtId: 'd0_0' });
    state = addPlayer(state, { id: 'p2', districtId: 'd5_3' });
    const base = {
      hub: 'hubW',
      good: 'parts' as const,
      qty: 20,
      reward: 100,
      poster: 'p1',
      hours: 12,
      postedMs: 0,
      offerEndsMs: 1,
      takenMs: 0,
      dueMs: 0,
      deposit: 0,
      delivered: 0,
      paid: 0,
    };
    state.contracts['k1'] = { ...base, id: 'k1', status: 'open', taker: null };
    state.contracts['k2'] = { ...base, id: 'k2', status: 'taken', taker: 'p1', poster: 'civic' };
    const view = viewFor(state, 'p2');
    expect(playerViewSchema.parse(view)).toEqual(view);
    expect(view.contracts['k2']?.delivered).toBeNull();
    expect(viewFor(state, 'p1').contracts['k2']?.delivered).toBe(0);
  });
});
