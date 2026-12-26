import { describe, expect, it } from 'vitest';
import { balance, MS_PER_HOUR, toAtoms } from './balance.js';
import {
  ambushOrders,
  BOTS,
  namedHunter,
  namedMerchant,
  namedRaider,
  priorityBuild,
} from './bots.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { step } from './step.js';
import { validateOrder } from './orders.js';
import type { Contract } from './types.js';

describe('named raiders', () => {
  it('prefers a safer adjoining neutral block for Wolves and a quick capture for Kestrels', () => {
    const s = scenario();
    s.graph.edges = [
      { a: 'd2_1', b: 'd2_0', lengthM: 500 },
      { a: 'd2_1', b: 'd1_1', lengthM: 900 },
      { a: 'd2_0', b: 'd0_0', lengthM: 500 },
    ];
    const emptyRival = new Map([['d0_0', 0]]);
    const wolf = namedRaider(s, 'p1', 'territorial', emptyRival);
    const kestrel = namedRaider(s, 'p1', 'opportunist', emptyRival);
    expect(wolf.find((order) => order.type === 'siege')?.target).toBe('d1_1');
    expect(kestrel.find((order) => order.type === 'siege')?.target).toBe('d0_0');
    expect(namedRaider(s, 'p1', 'territorial', emptyRival)).toEqual(wolf);
    expect(namedRaider(s, 'p1', 'opportunist', emptyRival)).toEqual(kestrel);

    // A public headcount can make a neutral defender the quicker bet.
    expect(
      namedRaider(s, 'p1', 'opportunist', new Map([['d0_0', 3]])).find(
        (order) => order.type === 'siege',
      )?.target,
    ).toBe('d2_0');
  });

  it('will not send a lone Wolf to grind a neutral guard when a visible easy capture is close', () => {
    const s = scenario();
    s.graph.edges = [
      { a: 'd2_1', b: 'd2_0', lengthM: 500 },
      { a: 'd2_1', b: 'hubW', lengthM: 500 },
      { a: 'hubW', b: 'd0_0', lengthM: 1_000 },
    ];
    const restingId = s.districts['d2_1']?.garrison[1] ?? '';
    const resting = s.crews[restingId];
    if (!resting) throw new Error('Expected the second Wolf crew');
    const easyRival = new Map([['d0_0', 0]]);
    const target = (known: ReadonlyMap<string, number>): string | undefined =>
      namedRaider(s, 'p1', 'territorial', known).find((order) => order.type === 'siege')?.target;
    expect(target(easyRival)).toBe('d2_0');

    resting.readyAtMs = s.nowMs + MS_PER_HOUR;
    const active = s.crews[s.districts['d2_1']?.garrison[0] ?? ''];
    if (!active) throw new Error('Expected the active Wolf crew');
    active.strength = 8;
    expect(target(easyRival)).toBe('d0_0');
    expect(target(new Map())).toBe('d2_0');
  });

  it('keeps Wolves near their own streets and sends Kestrels after signaled traffic after expansion', () => {
    const s = scenario();
    const remote = s.districts['d0_1'];
    const secondHolding = s.districts['d3_1'];
    if (!remote || !secondHolding) throw new Error('Expected districts are missing');
    remote.owner = 'p2';
    s.graph.edges = [
      { a: 'd2_1', b: 'd3_1', lengthM: 500 },
      { a: 'd3_1', b: 'hubW', lengthM: 500 },
      { a: 'd3_1', b: 'd0_0', lengthM: 200 },
      { a: 'd2_1', b: 'd1_1', lengthM: 2_000 },
      { a: 'd1_1', b: 'hubE', lengthM: 500 },
      { a: 'd1_1', b: 'd0_1', lengthM: 200 },
    ];
    expect(ambushOrders(s, 'p1', 'opportunist')).toEqual([]);
    s.shortages.push({ hub: 'hubE', good: 'parts', startMs: s.nowMs, endMs: s.nowMs + 3600_000 });
    expect(ambushOrders(s, 'p1', 'territorial')).toMatchObject([
      { type: 'raid', a: 'd3_1', b: 'hubW' },
    ]);
    expect(ambushOrders(s, 'p1', 'opportunist')).toMatchObject([
      { type: 'raid', a: 'd1_1', b: 'hubE' },
    ]);

    secondHolding.owner = 'neutral';
    expect(ambushOrders(s, 'p1', 'opportunist')).toEqual([]);
    const early = namedRaider(s, 'p1', 'opportunist', new Map());
    expect(early.some((order) => order.type === 'siege')).toBe(true);
    expect(early.some((order) => order.type === 'raid')).toBe(false);

    secondHolding.owner = 'p1';
    const trafficWindow = namedRaider(s, 'p1', 'opportunist', new Map());
    expect(trafficWindow).toContainEqual(
      expect.objectContaining({ type: 'raid', a: 'd1_1', b: 'hubE' }),
    );
    expect(trafficWindow.some((order) => order.type === 'siege')).toBe(false);

    s.nowMs += 18 * 3600_000;
    s.shortages[0] = { hub: 'hubE', good: 'parts', startMs: s.nowMs, endMs: s.nowMs + 3600_000 };
    const expansionWindow = namedRaider(s, 'p1', 'opportunist', new Map());
    expect(expansionWindow.some((order) => order.type === 'siege')).toBe(true);
    expect(expansionWindow.some((order) => order.type === 'raid')).toBe(false);

    // A squad split by a siege can walk back to its van, and still act on the next visit.
    s.nowMs += 13 * 3600_000;
    const base = s.districts['d2_1'];
    const separated = base?.garrison.pop();
    const crew = separated ? s.crews[separated] : undefined;
    if (!base || !crew) throw new Error('Expected a crew at the raid van');
    secondHolding.garrison.push(crew.id);
    crew.loc = { at: secondHolding.id };
    s.shortages[0] = {
      hub: 'hubE',
      good: 'parts',
      startMs: s.nowMs,
      endMs: s.nowMs + 7 * 3600_000,
    };
    expect(namedRaider(s, 'p1', 'opportunist', new Map())).toContainEqual({
      type: 'move',
      carrierId: null,
      crewIds: [crew.id],
      to: base.id,
    });

    s.nowMs += 6 * 3600_000;
    secondHolding.garrison = secondHolding.garrison.filter((crewId) => crewId !== crew.id);
    base.garrison.push(crew.id);
    crew.loc = { at: base.id };
    expect(namedRaider(s, 'p1', 'opportunist', new Map())).toContainEqual(
      expect.objectContaining({ type: 'raid', a: 'd1_1', b: 'hubE' }),
    );
  });
});

describe('named hunters', () => {
  it('builds the first Wardens tower where it adds more street coverage', () => {
    const s = scenario();
    const betterSite = s.districts['d3_1'];
    if (!betterSite) throw new Error('Expected the outlying district');
    betterSite.warehouse.parts = toAtoms(40);
    s.graph.edges = [
      { a: 'd2_1', b: 'd2_0', lengthM: 500 },
      { a: betterSite.id, b: 'd3_0', lengthM: 500 },
      { a: 'd3_0', b: 'hubE', lengthM: 500 },
      { a: 'd3_0', b: 'd0_0', lengthM: 500 },
    ];
    expect(priorityBuild(s, 'p1', 'hunter')?.districtId).toBe('d2_1');
    expect(priorityBuild(s, 'p1', 'lookout')).toMatchObject({
      type: 'build',
      districtId: betterSite.id,
      building: 'watchtower',
    });
  });

  it('keeps Wardens on a safe corridor and sends the patrol home with a valuable escorted load', () => {
    const s = scenario();
    const base = s.districts['d2_1'];
    if (!base) throw new Error('Expected a hunter warehouse');
    base.warehouse.data = toAtoms(20);
    s.graph.edges = [
      { a: base.id, b: 'hubW', lengthM: 500 },
      { a: base.id, b: 'hubE', lengthM: 800 },
    ];
    const ambush = {
      id: 'warning',
      owner: 'p2',
      edge: [base.id, 'hubW'] as [string, string],
      untilMs: s.nowMs + MS_PER_HOUR,
      strength: [30, 35] as [number, number],
    };
    for (const profile of ['lookout', 'escort'] as const) {
      const haul = namedHunter(s, 'p1', profile, [ambush]).find(
        (order) => order.type === 'haul' && order.to === 'hubE',
      );
      expect(haul).toMatchObject({ type: 'haul', to: 'hubE', cargo: { data: 20 } });
      if (!haul || haul.type !== 'haul') throw new Error('Expected safe haul');
      expect(validateOrder(s, { actorId: 'p1', order: haul }).ok).toBe(true);
      expect(haul.crewIds).toHaveLength(profile === 'escort' ? 2 : 1);
      expect(haul.returnHome === true).toBe(profile === 'escort');
    }
  });

  it('gives a live spotted ambush to a credible patrol, not to Wardens or to a weakened detachment', () => {
    const s = scenario();
    s.graph.edges = [
      { a: 'd2_1', b: 'd0_0', lengthM: 500 },
      { a: 'd0_0', b: 'hubW', lengthM: 500 },
    ];
    const [ambusher] = crewsOf(s, 'p2');
    if (!ambusher) throw new Error('Expected a rival crew');
    const dispatch = step(
      s,
      [
        {
          actorId: 'p2',
          order: {
            type: 'raid',
            carrierId: vanOf(s, 'p2'),
            crewIds: [ambusher],
            a: 'd0_0',
            b: 'hubW',
            hours: 6,
          },
        },
      ],
      s.nowMs + MS_PER_HOUR,
    ).state;
    const view = viewFor(dispatch, 'p1');
    expect(view.ambushes).toHaveLength(1);
    const order = namedHunter(dispatch, 'p1', 'escort', view.ambushes)[0];
    expect(order).toMatchObject({ type: 'ambush.clear', carrierId: vanOf(s, 'p1') });
    if (!order || order.type !== 'ambush.clear') throw new Error('Expected a patrol');
    expect(order.crewIds).toHaveLength(2);
    expect(validateOrder(dispatch, { actorId: 'p1', order }).ok).toBe(true);
    expect(namedHunter(dispatch, 'p1', 'lookout', view.ambushes)).not.toContainEqual(order);
    expect(namedHunter(dispatch, 'p1', 'escort', [])).not.toContainEqual(order);
    expect(
      namedHunter(
        dispatch,
        'p1',
        'escort',
        view.ambushes.map((ambush) => ({ ...ambush, untilMs: view.nowMs + 1 })),
      ),
    ).not.toContainEqual(order);
    for (const id of crewsOf(dispatch, 'p1')) {
      const crew = dispatch.crews[id];
      if (crew) crew.strength = 7;
    }
    expect(namedHunter(dispatch, 'p1', 'escort', view.ambushes)).not.toContainEqual(order);
  });

  it('detours Warden cargo by a short revealed bypass and rejects routes beyond fuel or deadlines', () => {
    const s = scenario();
    const base = s.districts['d2_1'];
    const empty = s.districts['d3_1'];
    if (!base || !empty) throw new Error('Expected the Warden warehouse');
    empty.owner = 'neutral';
    base.warehouse.parts = 0;
    base.warehouseValue.parts = 0;
    base.warehouse.data = toAtoms(35);
    s.contracts = {};
    s.graph.edges = [
      { a: base.id, b: 'hubW', lengthM: 1_200 },
      { a: base.id, b: 'd1_1', lengthM: 900 },
      { a: 'd1_1', b: 'hubW', lengthM: 900 },
      { a: 'd0_0', b: 'hubW', lengthM: 500 },
    ];
    const [ambusher] = crewsOf(s, 'p2');
    if (!ambusher) throw new Error('Expected a rival crew');
    const dispatch = step(
      s,
      [
        {
          actorId: 'p2',
          order: {
            type: 'raid',
            carrierId: vanOf(s, 'p2'),
            crewIds: [ambusher],
            a: base.id,
            b: 'hubW',
            hours: 6,
          },
        },
      ],
      s.nowMs + MS_PER_HOUR,
    ).state;
    const view = viewFor(dispatch, 'p1');
    expect(view.ambushes).toHaveLength(1);
    const detour = (state = dispatch) =>
      namedHunter(state, 'p1', 'lookout', view.ambushes).find(
        (order) => order.type === 'haul' && order.avoidAmbushes,
      );
    const order = detour();
    if (!order) throw new Error('Expected a short valuable detour');
    expect(order).toMatchObject({ type: 'haul', to: 'hubW', cargo: { data: 35 } });
    expect(validateOrder(dispatch, { actorId: 'p1', order }).ok).toBe(true);
    const sailing = step(dispatch, [{ actorId: 'p1', order }], dispatch.nowMs).state;
    const haul = Object.values(sailing.movements).find((m) => m.kind === 'haul');
    expect(haul?.route).toEqual([base.id, 'd1_1', 'hubW']);
    expect(haul?.lengthM).toBe(1_800);
    const alternative = clone(dispatch);
    const directToOtherHub = { a: base.id, b: 'hubE', lengthM: 4_000 };
    alternative.graph.edges.push(directToOtherHub);
    expect(detour(alternative)).toMatchObject({ to: 'hubW', avoidAmbushes: true });
    directToOtherHub.lengthM = 2_000;
    expect(detour(alternative)).toBeUndefined();
    expect(namedHunter(alternative, 'p1', 'lookout', view.ambushes)).toContainEqual(
      expect.objectContaining({ type: 'haul', to: 'hubE' }),
    );
    expect(
      namedHunter(dispatch, 'p1', 'lookout', []).some(
        (item) => item.type === 'haul' && item.avoidAmbushes,
      ),
    ).toBe(false);
    const dry = clone(dispatch);
    for (const district of Object.values(dry.districts)) district.warehouse.power = 0;
    expect(detour(dry)).toBeUndefined();
    const long = clone(dispatch);
    const extra = long.graph.edges[1];
    if (!extra) throw new Error('Expected a bypass road');
    extra.lengthM = 8_000;
    expect(detour(long)).toBeUndefined();

    const contract = {
      id: 'held',
      hub: 'hubW',
      good: 'data',
      qty: 20,
      reward: toAtoms(600),
      hours: 8,
      poster: 'civic',
      status: 'taken',
      postedMs: dispatch.nowMs,
      offerEndsMs: dispatch.nowMs,
      taker: 'p1',
      takenMs: dispatch.nowMs,
      dueMs: dispatch.nowMs + MS_PER_HOUR,
      deposit: 0,
      delivered: 0,
      paid: 0,
    } satisfies Contract;
    dispatch.contracts[contract.id] = contract;
    const delivery = detour();
    expect(delivery).toMatchObject({ contractId: contract.id, avoidAmbushes: true });
    if (!delivery) throw new Error('Expected the time-safe contract haul');
    const delivered = step(
      dispatch,
      [{ actorId: 'p1', order: delivery }],
      dispatch.nowMs + MS_PER_HOUR / 2,
    );
    expect(delivered.events).toContainEqual(
      expect.objectContaining({
        kind: 'contract.done',
        data: expect.objectContaining({ taker: 'p1' }),
      }),
    );
    contract.dueMs = dispatch.nowMs + MS_PER_HOUR / 4;
    expect(detour()).not.toMatchObject({ contractId: contract.id });
  });
});

describe('named merchants', () => {
  it('chooses different contracts on the same board and takes small jobs by Runner', () => {
    const s = scenario();
    const base = s.districts['d2_1'];
    const player = s.players['p1'];
    if (!base || !player) throw new Error('Expected stocked district and merchant');
    base.warehouse.parts = toAtoms(50);
    s.graph.edges = [
      { a: base.id, b: 'hubW', lengthM: 800 },
      { a: base.id, b: 'hubE', lengthM: 2_000 },
    ];
    const posted: Contract = {
      id: 'quick',
      hub: 'hubW',
      good: 'parts',
      qty: 10,
      reward: toAtoms(500),
      hours: 8,
      poster: 'civic',
      status: 'open',
      postedMs: s.nowMs,
      offerEndsMs: s.nowMs + 4 * MS_PER_HOUR,
      taker: null,
      takenMs: 0,
      dueMs: 0,
      deposit: 0,
      delivered: 0,
      paid: 0,
    };
    s.contracts = {
      quick: posted,
      larger: { ...posted, id: 'larger', hub: 'hubE', qty: 30, reward: toAtoms(2_000) },
    };
    s.carriers['test-runner'] = {
      id: 'test-runner',
      owner: 'p1',
      kind: 'runner',
      loc: { at: base.id },
    };
    player.jobs = [
      { id: 'quick-job', kind: 'salvage', minutes: 10, creditsAtoms: toAtoms(15), pick: 0 },
    ];
    const priceFirst = { type: 'contract.take', contractId: 'larger' };
    expect(BOTS.merchant(s, 'p1')).toContainEqual(priceFirst);
    expect(namedMerchant(s, 'p1', 'bulk', [])).toContainEqual(priceFirst);
    const lantern = namedMerchant(s, 'p1', 'courier', []);
    expect(lantern).toContainEqual({ type: 'contract.take', contractId: 'quick' });
    expect(lantern).toContainEqual(
      expect.objectContaining({ type: 'job.take', jobId: 'quick-job', carrierId: 'test-runner' }),
    );
  });

  it('buys one Mule, makes a safe full load and brings the vehicle back from the hub', () => {
    const s = scenario();
    const base = s.districts['d2_1'];
    const player = s.players['p1'];
    if (!base || !player) throw new Error('Expected stocked district and merchant');
    player.credits = toAtoms(2_000);
    base.buildings = [
      { type: 'workshop', level: 1 },
      { type: 'depot', level: 1 },
    ];
    base.warehouse = { parts: 0, power: toAtoms(20), data: toAtoms(75), supplies: 0 };
    s.graph.edges = [
      { a: base.id, b: 'hubW', lengthM: 800 },
      { a: base.id, b: 'hubE', lengthM: 2_000 },
    ];
    const order = { type: 'carrier.buy', districtId: base.id, kind: 'mule' } as const;
    expect(namedMerchant(s, 'p1', 'bulk', [])).not.toContainEqual(order);
    base.buildings.push({ type: 'garage', level: 1 });
    player.credits = toAtoms(450);
    expect(namedMerchant(s, 'p1', 'bulk', [])).not.toContainEqual(order);
    player.credits = toAtoms(2_000);
    expect(namedMerchant(s, 'p1', 'bulk', [])).toContainEqual(order);
    const bought = step(s, [{ actorId: 'p1', order }], s.nowMs + 1).state;
    const mule = Object.values(bought.carriers).find(
      (ride) => ride.owner === 'p1' && ride.kind === 'mule',
    );
    if (!mule) throw new Error('Expected a valid purchase');
    const orders = namedMerchant(bought, 'p1', 'bulk', [[base.id, 'hubW']]);
    expect(orders).not.toContainEqual(order);
    const haul = orders.find(
      (candidate) => candidate.type === 'haul' && candidate.carrierId === mule.id,
    );
    expect(haul).toMatchObject({ to: 'hubE', cargo: { data: balance.carriers.mule.cargo } });
    if (!haul || haul.type !== 'haul') throw new Error('Expected a bulk delivery');
    expect(haul.crewIds).toHaveLength(1);
    expect(validateOrder(bought, { actorId: 'p1', order: haul }).ok).toBe(true);
    const small = clone(bought);
    const smaller = small.districts[base.id];
    if (!smaller) throw new Error('Expected the merchant base');
    smaller.warehouse.data = toAtoms(balance.carriers.van.cargo);
    expect(namedMerchant(small, 'p1', 'bulk', [[base.id, 'hubW']])).toContainEqual(
      expect.objectContaining({
        type: 'haul',
        carrierId: vanOf(small, 'p1'),
        to: 'hubE',
        cargo: { data: balance.carriers.van.cargo },
      }),
    );
    const returned = step(
      bought,
      [{ actorId: 'p1', order: haul }],
      bought.nowMs + MS_PER_HOUR,
    ).state;
    expect(namedMerchant(returned, 'p1', 'bulk', [])).toContainEqual(
      expect.objectContaining({ type: 'move', carrierId: mule.id, to: base.id }),
    );
  });
});
