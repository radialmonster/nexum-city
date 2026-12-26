import { describe, expect, it } from 'vitest';
import { MS_PER_HOUR, balance, toAtoms } from './balance.js';
import {
  breachBonusPercent,
  bulwarkDefenceBonus,
  crewKitPrice,
  quoteCrewKit,
} from './crew-kits.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { observe, viewFor } from './fog.js';
import { hashState } from './hash.js';
import { validateOrder } from './orders.js';
import { progressAt, siegeDefence } from './siege.js';
import { step } from './step.js';
import type { CrewKit, GameState, Input } from './types.js';

const homeId = 'd2_1';
const rivalId = 'd0_0';
const breach1 = { pattern: 'breach', tier: 1 } as const;
const breach2 = { pattern: 'breach', tier: 2 } as const;
const bulwark1 = { pattern: 'bulwark', tier: 1 } as const;
const bulwark2 = { pattern: 'bulwark', tier: 2 } as const;

function setup() {
  const state = scenario();
  const home = state.districts[homeId];
  const rival = state.districts[rivalId];
  const player = state.players['p1'];
  const [crewId, secondId] = crewsOf(state, 'p1');
  const [otherId] = crewsOf(state, 'p2');
  if (!home || !rival || !player || !crewId || !secondId || !otherId) {
    throw new Error('scenario assets missing');
  }
  const first = state.crews[crewId];
  const second = state.crews[secondId];
  const other = state.crews[otherId];
  if (!first || !second || !other) throw new Error('scenario crews missing');
  home.buildings = [{ type: 'workshop', level: 2 }];
  player.credits = toAtoms(1_500);
  return { state, home, rival, player, first, second, other };
}

function equip(kit: CrewKit, crewId: string, districtId = homeId): Input {
  return { actorId: 'p1', order: { type: 'crew.equip', districtId, crewId, ...kit } };
}

const rejected = (error: string) => ({ ok: false, error });

function arriveSiege(state: GameState, actorId: string, target: string) {
  const ordered = step(
    state,
    [
      {
        actorId,
        order: {
          type: 'siege',
          carrierId: vanOf(state, actorId),
          crewIds: crewsOf(state, actorId),
          target,
        },
      },
    ],
    state.nowMs + 1,
  ).state;
  const travel = Object.values(ordered.movements).find((m) => m.kind === 'siege');
  if (!travel) throw new Error('expected an en-route siege');
  const arrived = step(ordered, [], travel.arriveMs).state;
  const siege = arrived.sieges[target];
  if (!siege || siege.rate.mode !== 'up') throw new Error('expected an active siege');
  return { state: arrived, siege, rate: siege.rate, travelMs: travel.arriveMs - travel.departMs };
}

describe('crew kit purchases', () => {
  it('validates ownership, location, readiness, garrison and Workshop level', () => {
    const { state, home, player, first, other } = setup();
    const order = equip(breach1, first.id);
    expect(validateOrder(state, equip(breach1, 'missing'))).toEqual(rejected('unknown_crew'));
    expect(validateOrder(state, equip(breach1, first.id, 'missing'))).toEqual(
      rejected('unknown_district'),
    );
    expect(validateOrder(state, equip(breach1, other.id))).toEqual(rejected('not_owner'));
    expect(validateOrder(state, equip(breach1, first.id, rivalId))).toEqual(rejected('not_owner'));
    expect(validateOrder(state, equip(breach1, first.id, 'hubW'))).toEqual(rejected('not_owner'));
    first.loc = { movement: 'on-the-road' };
    expect(validateOrder(state, order)).toEqual(rejected('crew_busy'));
    first.loc = { at: 'd3_1' };
    expect(validateOrder(state, order)).toEqual(rejected('crew_not_garrisoned'));
    first.loc = { at: home.id };
    first.readyAtMs = state.nowMs + 1;
    expect(validateOrder(state, order)).toEqual(rejected('crew_not_ready'));
    first.readyAtMs = state.nowMs;
    const garrison = home.garrison;
    home.garrison = [];
    expect(validateOrder(state, order)).toEqual(rejected('crew_not_garrisoned'));
    home.garrison = garrison;
    home.buildings = [];
    expect(validateOrder(state, order)).toEqual(rejected('workshop_level_required'));
    home.buildings = [{ type: 'workshop', level: 1 }];
    player.credits = toAtoms(crewKitPrice(breach1)) - 1;
    expect(validateOrder(state, order)).toEqual(rejected('insufficient_credits'));
    player.credits += 1;
    expect(validateOrder(state, order)).toEqual({ ok: true });
  });

  it('agrees between a player-view quote and the charged price, and locks the choice', () => {
    const { state, player, first } = setup();
    const getQuote = (s: GameState, kit: CrewKit) => {
      const view = viewFor(s, player.id);
      const district = view.districts[homeId];
      if (district?.relation !== 'own') throw new Error('home is not owned');
      return quoteCrewKit(
        {
          playerId: view.playerId,
          credits: view.self.credits,
          nowMs: view.nowMs,
          crew: view.crews[first.id],
          district,
          besieged: district.siege !== null,
        },
        kit,
      );
    };
    expect(getQuote(state, breach2)).toEqual(rejected('kit_tier_sequence'));
    expect(getQuote(state, breach1)).toEqual({ ok: true, credits: 300 });
    const firstSale = step(state, [equip(breach1, first.id)], state.nowMs);
    expect(first.kit).toBeUndefined();
    expect(firstSale.state.crews[first.id]?.kit).toEqual(breach1);
    expect(firstSale.state.crews[first.id]?.strength).toBe(first.strength);
    expect(firstSale.state.players[player.id]?.credits).toBe(player.credits - toAtoms(300));
    const event = firstSale.events.find((e) => e.kind === 'crew.equipped');
    expect(event).toMatchObject({
      actors: [player.id],
      districts: [homeId],
      data: { crewId: first.id, ...breach1, credits: 300 },
    });

    const after = firstSale.state;
    expect(getQuote(after, bulwark1)).toEqual(rejected('kit_pattern_locked'));
    expect(getQuote(after, breach1)).toEqual(rejected('kit_tier_sequence'));
    const lowWorkshop = clone(after);
    const district = lowWorkshop.districts[homeId];
    if (!district) throw new Error('home district missing');
    district.buildings = [{ type: 'workshop', level: 1 }];
    expect(getQuote(lowWorkshop, breach2)).toEqual(rejected('workshop_level_required'));
    expect(getQuote(after, breach2)).toEqual({ ok: true, credits: 300 });
    const upgrade = step(after, [equip(breach2, first.id)], after.nowMs);
    expect(upgrade.state.crews[first.id]?.kit).toEqual(breach2);
    expect(upgrade.state.players[player.id]?.credits).toBe(player.credits - toAtoms(600));
    const tooLate = step(upgrade.state, [equip(breach1, first.id)], upgrade.state.nowMs);
    expect(tooLate.events).toEqual([
      expect.objectContaining({
        kind: 'order.rejected',
        data: { order: 'crew.equip', error: 'kit_tier_sequence' },
      }),
    ]);
    expect(tooLate.state.crews[first.id]?.kit).toEqual(breach2);
    expect(tooLate.state.players[player.id]?.credits).toBe(player.credits - toAtoms(600));
  });

  it('rejects a formerly eligible purchase once the district is under siege', () => {
    const { state, first, player } = setup();
    const order = equip(bulwark1, first.id);
    expect(validateOrder(state, order)).toEqual({ ok: true });
    const invaded = arriveSiege(state, 'p2', homeId).state;
    const result = step(invaded, [order], invaded.nowMs);
    expect(result.events.map((e) => e.data['error'])).toEqual(['district_besieged']);
    expect(result.state.crews[first.id]?.kit).toBeUndefined();
    expect(result.state.players[player.id]?.credits).toBe(invaded.players[player.id]?.credits);
  });

  it('shows the kit to its owner but does not reveal it to rivals with current sight', () => {
    const { state, first, player } = setup();
    const equipped = step(state, [equip(bulwark1, first.id)], state.nowMs).state;
    equipped.reveals[`p2|${homeId}`] = equipped.nowMs + MS_PER_HOUR;
    observe({ state: equipped, events: [] });
    expect(viewFor(equipped, player.id).crews[first.id]?.kit).toEqual(bulwark1);
    const rivalView = viewFor(equipped, 'p2');
    expect(rivalView.districts[homeId]?.relation).toBe('visible');
    expect(rivalView.crews[first.id]).toBeUndefined();
    expect(JSON.stringify(rivalView)).not.toContain('bulwark');
  });
});

describe('kit behaviour in siege', () => {
  it('applies only the strongest Breach bonus against a walled rival and does not change travel or round loss', () => {
    const { state, first, second, rival } = setup();
    rival.buildings.push({ type: 'walls', level: 1 });
    const plain = arriveSiege(state, 'p1', rival.id);
    first.kit = breach1;
    expect(arriveSiege(state, 'p1', rival.id).rate.bonus).toBe(plain.rate.bonus + 12);
    second.kit = breach2;
    const equipped = arriveSiege(state, 'p1', rival.id);
    expect(breachBonusPercent([first, second], true)).toBe(20);
    expect(equipped.rate).toEqual({ ...plain.rate, bonus: plain.rate.bonus + 20 });
    expect(equipped.travelMs).toBe(plain.travelMs);
    expect(progressAt(equipped.siege, equipped.siege.sinceMs + 60_000)).toBeGreaterThan(
      progressAt(plain.siege, plain.siege.sinceMs + 60_000),
    );
    const round = (x: typeof plain) => {
      const r = step(x.state, [], x.siege.roundAtMs ?? x.state.nowMs);
      return r.events.find((e) => e.kind === 'combat.round')?.data;
    };
    expect(round(equipped)).toBeDefined();
    expect(round(equipped)).toEqual(round(plain));
    rival.buildings = [];
    expect(arriveSiege(state, 'p1', rival.id).rate.bonus).toBe(plain.rate.bonus);
    rival.owner = 'neutral';
    rival.garrison = [];
    rival.buildings.push({ type: 'walls', level: 1 });
    expect(arriveSiege(state, 'p1', rival.id).rate.bonus).toBe(100);
  });

  it('adds friendly Bulwark defence only on Hold, before the wall multiplier', () => {
    const { state, home, first, second, other } = setup();
    home.buildings.push({ type: 'walls', level: 1 });
    const wallFactor = (100 + balance.siege.wallsPercentPerLevel) / 100;
    const plain = siegeDefence(state, home);
    first.kit = bulwark1;
    second.kit = bulwark2;
    expect(bulwarkDefenceBonus([first, second], true)).toBe(10);
    expect(siegeDefence(state, home)).toBeCloseTo(plain + 10 * wallFactor);
    expect(arriveSiege(state, 'p2', homeId).rate.d / 10_000).toBeCloseTo(plain + 10 * wallFactor);
    home.stance = 'pullback';
    expect(siegeDefence(state, home)).toBeCloseTo((plain * balance.siege.pullbackPercent) / 100);
    home.stance = 'hold';
    home.garrison = home.garrison.filter((id) => id !== second.id);
    expect(siegeDefence(state, home)).toBeCloseTo(plain + (4 - second.strength) * wallFactor);
    home.garrison.push(other.id);
    const beforeForeignKit = siegeDefence(state, home);
    other.kit = bulwark2;
    expect(siegeDefence(state, home)).toBeCloseTo(beforeForeignKit);
  });

  it('replays a purchase and subsequent siege identically when time is sliced', () => {
    const { state, first, rival } = setup();
    rival.buildings.push({ type: 'walls', level: 1 });
    const inputs: Input[] = [
      equip(breach1, first.id),
      equip(breach2, first.id),
      {
        actorId: 'p1',
        order: {
          type: 'siege',
          carrierId: vanOf(state, 'p1'),
          crewIds: crewsOf(state, 'p1'),
          target: rivalId,
        },
      },
    ];
    const end = state.nowMs + 5 * MS_PER_HOUR;
    const direct = step(state, inputs, end);
    const firstHour = step(state, inputs, state.nowMs + MS_PER_HOUR);
    const rest = step(firstHour.state, [], end);
    expect(hashState(rest.state)).toBe(hashState(direct.state));
    expect([...firstHour.events, ...rest.events]).toEqual(direct.events);
  });
});
