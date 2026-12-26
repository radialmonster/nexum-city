import { MS_PER_HOUR, balance, toAtoms, toUnits } from './balance.js';
import { buildCost } from './construction.js';
import { estimateClear, pickClearCrews, visibleAmbush } from './clear.js';
import { sightOf, strengthRange, towerReach, type SeenAmbushView } from './fog.js';
import {
  buildingLevel,
  mainGood,
  productionPerHour,
  recruitSuppliesAt,
  totalGoods,
  warehouseCapacity,
} from './production.js';
import { civicAsk, civicBid } from './market.js';
import { depositFor, referenceValue } from './contracts.js';
import { shortestRoute, shortestRouteAvoiding, travelMs } from './routing.js';
import { validateOrder } from './orders.js';
import { fuelFor, fuelUnitsFor } from './fuel.js';
import { isPlayerProtected } from './raid.js';
import { isProtected } from './siege.js';
import { carrierPrice, wearOf } from './wear.js';
import {
  GOODS,
  type BuildingType,
  type Crew,
  type District,
  type GameState,
  type Good,
  type Goods,
  type Id,
  type Movement,
  type CargoRequest,
  type Order,
} from './types.js';

/**
 * Scripted players for the fast-forward harness. A bot is a pure function of the state and its
 * own id: it proposes orders, and the harness keeps only those `validateOrder` accepts. Bots read
 * the raw state (they are test fixtures, not clients), so they never see anything a player could
 * not act on. They are deliberately simple: they exist to exercise the rules, not to play well.
 */
export type BotKind = 'raider' | 'turtle' | 'merchant' | 'hunter';

export type Bot = (state: GameState, me: Id) => Order[];

const mine = (s: GameState, me: Id): District[] =>
  Object.values(s.districts)
    .filter((d) => d.owner === me)
    .sort((a, b) => (a.id < b.id ? -1 : 1));

const idleCrews = (s: GameState, at: Id, me: Id): Crew[] =>
  (s.districts[at]?.garrison ?? [])
    .map((id) => s.crews[id])
    .filter((c): c is Crew => !!c && c.owner === me && c.readyAtMs <= s.nowMs);

function carrierAt(s: GameState, at: Id, me: Id, kind: 'van' | 'runner' | 'mule'): Id | null {
  const found = Object.values(s.carriers)
    .filter((c) => c.owner === me && c.kind === kind && 'at' in c.loc && c.loc.at === at)
    .sort((a, b) => (a.id < b.id ? -1 : 1))[0];
  return found?.id ?? null;
}

const vanAt = (s: GameState, at: Id, me: Id): Id | null => carrierAt(s, at, me, 'van');

/**
 * What a bot may still spend this check-in. Orders in one batch are each checked against the
 * same snapshot, so a bot keeps its own running tally and only proposes what it can afford
 * (an unaffordable order is rejected, which is wasted noise for a real player and the server).
 */
interface Budget {
  credits: number;
  warehouse: Record<Id, Goods>;
}

function budgetFor(s: GameState, me: Id): Budget {
  const warehouse: Record<Id, Goods> = {};
  for (const d of mine(s, me)) warehouse[d.id] = { ...d.warehouse };
  return { credits: s.players[me]?.credits ?? 0, warehouse };
}

function spend(budget: Budget, at: Id, cost: Partial<Goods>): boolean {
  const w = budget.warehouse[at];
  if (!w) return false;
  for (const g of GOODS) if (w[g] < (cost[g] ?? 0)) return false;
  for (const g of GOODS) w[g] -= cost[g] ?? 0;
  return true;
}

/**
 * A bot with a Watchtower keeps its hauls off streets where it can see an ambush (the tower is what
 * lets it see that far). It holds the order and tries again next check-in; an ambush only lasts a
 * few hours. Reads only its own sight, so it is as fog-honest as a player.
 */
function avoidAmbushes(s: GameState, me: Id, orders: Order[]): Order[] {
  if (!mine(s, me).some((d) => buildingLevel(d, 'watchtower') > 0)) return orders;
  const sight = sightOf(s, me);
  const key = (a: Id, b: Id): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const hot = new Set<string>();
  for (const m of Object.values(s.movements)) {
    const r = m.raid;
    if (m.kind === 'ambush' && r && m.owner !== me && (sight.has(r.a) || sight.has(r.b))) {
      hot.add(key(r.a, r.b));
    }
  }
  if (hot.size === 0) return orders;
  return orders.filter((o) => {
    if (o.type !== 'haul' || !o.carrierId || o.avoidAmbushes) return true;
    const loc = s.carriers[o.carrierId]?.loc;
    const route = loc && 'at' in loc ? shortestRoute(s.graph, loc.at, o.to) : null;
    if (!route) return true;
    return !route.route.some((n, i) => i > 0 && hot.has(key(route.route[i - 1] as Id, n)));
  });
}

type BuildList = BuildingType[] | ((d: District, index: number) => BuildingType[]);

const wantedAt = (d: District, index: number, list: BuildList): BuildingType[] =>
  (typeof list === 'function' ? list(d, index) : list).filter(
    (b) => !d.buildings.some((x) => x.type === b),
  );

const canBuildAt = (d: District): boolean => !d.construction && d.buildings.length < d.slots;

/**
 * What a bot is saving up goods for: the first building on its list that some district has room
 * for but cannot pay yet, and the goods it is short of. The bot shops for the shortfall (a player
 * would do the same: buy at the hub, haul it home), so building is not left to the odd district
 * that happens to make the right goods.
 */
interface Want {
  district: District;
  building: BuildingType;
  /** Goods still missing, in atoms; a zero entry means that good is covered. */
  short: Goods;
}

function nextWant(s: GameState, me: Id, list: BuildList): Want | null {
  for (const [index, d] of mine(s, me).entries()) {
    if (!canBuildAt(d)) continue;
    const building = wantedAt(d, index, list)[0];
    if (!building) continue;
    const cost = buildCost(building, 1);
    const short = { parts: 0, power: 0, data: 0, supplies: 0 };
    for (const g of GOODS) short[g] = Math.max(0, cost[g] - d.warehouse[g]);
    if (!GOODS.some((g) => short[g] > 0)) continue;
    return { district: d, building, short };
  }
  return null;
}

/** The goods a bot holds on to instead of selling back: what its next building needs. */
const keepGoods = (want: Want | null): Set<Good> =>
  new Set(
    GOODS.filter((g) => g === 'supplies' || g === 'power' || (want ? want.short[g] > 0 : false)),
  );

/** Power (units) a bot keeps in its home warehouse to fuel its carriers (sim-spec, "Fuel"). */
const TRIP_FUEL = fuelUnitsFor('van', 12_000);
const FUEL_RESERVE = Math.ceil(4 * TRIP_FUEL);
/** A bot skips a contract whose round-trip fuel would eat more than this share of the pay. */
const CONTRACT_FUEL_PERCENT = 35;
/** Fuel is bought a few trips at a time. */
const FUEL_BUY = Math.max(1, Math.ceil(10 * TRIP_FUEL));

/** Units of room in the district that is building, minus the goods it still has to receive. */
const roomFor = (want: Want): number =>
  Math.floor(toUnits(warehouseCapacity(want.district) - totalGoods(want.district.warehouse)));

/** The district that is building has no room for what it still needs: sell a surplus to make some. */
const needsRoom = (want: Want | null): boolean =>
  !!want &&
  roomFor(want) <
    Math.min(VAN_CARGO, Math.ceil(toUnits(GOODS.reduce((n, g) => n + want.short[g], 0)))) +
      ROOM_SLACK;

/** Growth every bot shares: recruit when it can pay, and put up one building per district. */
function economy(
  s: GameState,
  me: Id,
  budget: Budget,
  maxCrews: number,
  buildings: BuildList,
): Order[] {
  const orders: Order[] = [];
  const crews = Object.values(s.crews).filter((c) => c.owner === me).length;
  const districts = mine(s, me);
  const home = districts[0];
  const recruitCredits = toAtoms(balance.recruit.credits);
  if (
    home &&
    crews < maxCrews &&
    budget.credits >= recruitCredits &&
    spend(budget, home.id, { supplies: toAtoms(recruitSuppliesAt(home)) })
  ) {
    budget.credits -= recruitCredits;
    orders.push({ type: 'recruit', districtId: home.id });
  }
  for (const [index, d] of districts.entries()) {
    // One build at a time per district, and never into a full set of slots.
    if (!canBuildAt(d)) continue;
    // The first building on the list that the district can pay for goes up (list order is priority).
    const pick = wantedAt(d, index, buildings).find((b) => spend(budget, d.id, buildCost(b, 1)));
    if (pick) orders.push({ type: 'build', districtId: d.id, building: pick });
  }
  return orders;
}

const length = (s: GameState, from: Id, to: Id): number =>
  shortestRoute(s.graph, from, to)?.lengthM ?? Infinity;

/**
 * Settles the nearest open plot when a district has spare supplies and an idle crew. One settler
 * at a time (a trip in flight or a crew waiting out the timer counts), so supplies are never
 * over-committed. Reads only what a player's view carries: own crews, carriers, movements and
 * warehouses, and neutral plots that are visible or remembered.
 */
function settleOrders(
  s: GameState,
  me: Id,
  budget: Budget,
  reserve: number,
  maxSettlers: number,
): Order[] {
  const settlersOnTheWay = Object.values(s.movements).filter(
    (m) => m.owner === me && m.kind === 'settle',
  ).length;
  const settlersWaiting = Object.values(s.crews).filter((c) => {
    if (c.owner !== me || !('at' in c.loc)) return false;
    const here = s.districts[c.loc.at];
    return !!here && here.kind !== 'hub' && here.owner === 'neutral';
  }).length;
  if (settlersOnTheWay + settlersWaiting >= maxSettlers) return [];
  const cost = toAtoms(balance.settle.supplies);
  for (const base of mine(s, me)) {
    const spare = (budget.warehouse[base.id]?.supplies ?? 0) - toAtoms(reserve);
    if (spare < cost) continue;
    const crew = idleCrews(s, base.id, me)[0];
    if (!crew) continue;
    const target = Object.values(s.districts)
      .filter((d) => d.kind !== 'hub' && d.owner === 'neutral' && d.frontier === 'open')
      .map((d) => ({ d, len: length(s, base.id, d.id) }))
      .filter((x) => Number.isFinite(x.len))
      .sort((x, y) => x.len - y.len || (x.d.id < y.d.id ? -1 : 1))[0];
    if (!target) return [];
    if (!spend(budget, base.id, { supplies: cost })) return [];
    return [
      { type: 'settle', carrierId: vanAt(s, base.id, me), crewIds: [crew.id], target: target.d.id },
    ];
  }
  return [];
}

/** Supplies a bot keeps back when it settles. */
const SETTLE_RESERVE = 20;
const BUY_MARGIN = 10;
/** Units of warehouse room a bot leaves free when it shops for a building. */
const ROOM_SLACK = 4;

/** What a van carries (balance.carriers.van.cargo), so a haul is never over capacity. */
const VAN_CARGO = balance.carriers.van.cargo;

/** What a Runner carries: a job this small goes by Runner when one is idle (fast, but one seat). */
const RUNNER_CARGO = balance.carriers.runner.cargo;

/**
 * A bot with credits to spare and no Runner buys one at its first district.
 * Runners are for small urgent jobs, so this is only done by bots that take contracts.
 */
function runnerOrders(s: GameState, me: Id, budget: Budget, spareCredits: number): Order[] {
  const owned = Object.values(s.carriers).filter((c) => c.owner === me && c.kind === 'runner');
  if (owned.length > 0) return [];
  const cost = toAtoms(balance.runner.credits);
  if (budget.credits < cost + toAtoms(spareCredits)) return [];
  const base = mine(s, me)[0];
  if (!base) return [];
  budget.credits -= cost;
  return [{ type: 'carrier.buy', districtId: base.id, kind: 'runner' }];
}

/** A merchant escorts hauls of at least this many units. */
const ESCORT_FROM_UNITS = 30;

/** Credits a bot keeps in hand after buying a Runner. */
const MERCHANT_RUNNER_SPARE = 500;
const TURTLE_RUNNER_SPARE = 700;
const LANTERN_RUNNER_SPARE = 250;
const GILT_OPERATING_RESERVE = 600;
const SPECIAL_BUILD_CASH_RESERVE = 200;

/** A weaker rival's district is picked over a neutral plot unless it is this much farther. */
const WEAK_RIVAL_DISCOUNT = 0.5;

/** The raider sets an ambush on every this-many-th hour of the season, so it is not constant. */
const AMBUSH_EVERY_HOURS = 1;
const AMBUSH_HOURS = 6;
/**
 * A raider only sets an ambush with its two strongest idle crews and when they total at least
 * this much (a full pair is 20): a beaten crew rests until it has healed instead of marching
 * out again to lose more (see sim-spec, "Raid balance after task 77").
 */
const AMBUSH_MIN_STRENGTH = 16;
/**
 * A newcomer whose protection ended less than this long ago is probed: the raider's ambush picks
 * that newcomer's street to the hub before any other, so a new player meets the raiding game
 * within about a day (sim-spec, "Bots and protection").
 */
const PROBE_WINDOW_HOURS = 24;
/** Leave one normal check-in for walked crews to arrive, then return to expansion. */
const KESTREL_AMBUSH_SETUP_HOURS = 8;
const KESTREL_AMBUSH_WINDOW_HOURS = 15;

export type RaiderProfile = 'territorial' | 'opportunist';

interface RaiderTactics {
  readonly profile: RaiderProfile;
  /** Publicly visible crew counts. No rival garrison details or hidden sightings. */
  readonly visibleDefenders: ReadonlyMap<Id, number>;
}

/**
 * A street edge on a rival's way to its nearest hub (the last street into the hub, where hauls
 * from that district are most likely to pass). Bots guess; they do not watch convoys. That is
 * intentional: bots stay fog-honest and never read enemy convoys they could not see.
 */
export function ambushOrders(
  s: GameState,
  me: Id,
  profile?: RaiderProfile,
  mayRegroup = false,
): Order[] {
  if (Math.floor(s.nowMs / MS_PER_HOUR) % AMBUSH_EVERY_HOURS !== 0) return [];
  // Protected players may not set ambushes (validateOrder refuses them).
  if (isPlayerProtected(s, me)) return [];
  if (
    Object.values(s.movements).some(
      (m) => m.owner === me && ['raid', 'ambush', 'return'].includes(m.kind),
    )
  ) {
    return [];
  }
  // Rival Watchtowers that are in view cover the streets around them: an ambush there would be
  // seen at once, so the raider looks elsewhere.
  const sight = sightOf(s, me);
  const shadow = towerReach(s, (d) => d.owner !== me && sight.has(d.id));
  const holdings = mine(s, me);
  if (profile === 'opportunist' && holdings.length < 2) return [];
  const territory = new Set(holdings.map((d) => d.id));
  for (const base of holdings) {
    const crews = idleCrews(s, base.id, me).sort(
      (x, y) => y.strength - x.strength || (x.id < y.id ? -1 : 1),
    );
    const van = vanAt(s, base.id, me);
    if (!van || (crews.length < 2 && !mayRegroup)) continue;
    const full =
      crews.length >= 2 &&
      (crews[0] as Crew).strength + (crews[1] as Crew).strength >= AMBUSH_MIN_STRENGTH;
    if (!full && !mayRegroup) continue;
    const edges: { a: Id; b: Id; len: number; hot: boolean; short: boolean; fresh: boolean }[] = [];
    for (const d of Object.values(s.districts)) {
      if (d.kind === 'hub' || d.owner === me || d.owner === 'neutral') continue;
      // Protected players' convoys cannot be struck, and that flag is public, so skip them.
      if (isProtected(d, s.nowMs)) continue;
      const hub = nearestHubTo(s, d.id);
      const route = hub && shortestRoute(s.graph, d.id, hub.id);
      if (!route || route.route.length < 2) continue;
      const a = route.route[route.route.length - 2] as Id;
      const b = route.route[route.route.length - 1] as Id;
      // The board is public and shows who took what: a rival with a job open at this hub has a
      // load on the way, so that street is the better bet.
      const hot = Object.values(s.contracts).some(
        (c) => c.status === 'taken' && c.hub === hub.id && c.taker === d.owner,
      );
      // A shortage at the hub means traders are racing there with loads (sim-spec, "Shortages").
      const short = s.shortages.some((x) => x.hub === hub.id);
      // Protection ended within the probe window: the owner is still a newcomer.
      const over = d.protectedUntilMs === undefined ? -1 : s.nowMs - d.protectedUntilMs;
      const fresh = over >= 0 && over <= PROBE_WINDOW_HOURS * MS_PER_HOUR;
      edges.push({
        a,
        b,
        len: Math.min(length(s, base.id, a), length(s, base.id, b)),
        hot,
        short,
        fresh,
      });
    }
    const edge = edges
      .filter((e) => {
        if (!Number.isFinite(e.len) || shadow.has(e.a) || shadow.has(e.b)) return false;
        if (profile === 'territorial') return territory.has(e.a) || territory.has(e.b);
        if (profile === 'opportunist') return e.hot || e.short;
        return true;
      })
      .sort(
        (x, y) =>
          (profile === undefined ? Number(y.fresh) - Number(x.fresh) : 0) ||
          Number(y.hot) - Number(x.hot) ||
          Number(y.short) - Number(x.short) ||
          x.len - y.len ||
          (x.a < y.a ? -1 : 1),
      )[0];
    if (!edge) continue;
    if (!full) {
      const regroup = regroupForAmbush(s, me, base, holdings, crews);
      if (regroup.length) return regroup;
      continue;
    }
    return [
      {
        type: 'raid',
        carrierId: van,
        crewIds: crews.slice(0, 2).map((c) => c.id),
        a: edge.a,
        b: edge.b,
        hours: AMBUSH_HOURS,
      },
    ];
  }
  return [];
}

/** Bring ready crews to the parked raid van after a siege has split the squad between districts. */
function regroupForAmbush(
  s: GameState,
  me: Id,
  base: District,
  holdings: readonly District[],
  ready: readonly Crew[],
): Order[] {
  if (
    Object.values(s.movements).some((m) => m.owner === me && m.kind === 'move' && m.to === base.id)
  ) {
    return [];
  }
  const strongEnough = Math.ceil(AMBUSH_MIN_STRENGTH / 2);
  const missing = 2 - ready.filter((crew) => crew.strength >= strongEnough).length;
  const nearby = holdings
    .filter((district) => district.id !== base.id)
    .map((district) => ({ district, distance: length(s, district.id, base.id) }))
    .filter(({ distance }) => Number.isFinite(distance))
    .sort((a, b) => a.distance - b.distance || (a.district.id < b.district.id ? -1 : 1));
  const reinforcements = nearby
    .flatMap(({ district }) => idleCrews(s, district.id, me))
    .filter((crew) => crew.strength >= strongEnough)
    .slice(0, missing);
  if (reinforcements.length < missing) return [];
  const orders: Order[] = reinforcements.map((crew) => ({
    type: 'move',
    carrierId: null,
    crewIds: [crew.id],
    to: base.id,
  }));
  return orders.every((order) => validateOrder(s, { actorId: me, order }).ok) ? orders : [];
}

/**
 * A raider fixes its crews faster (Garage) and sees ambushes coming (Watchtower) at home; the
 * outer districts only get a Workshop. It shops only with credits to spare.
 */
const RAIDER_BUILDINGS = (_d: District, index: number): BuildingType[] =>
  index === 0 ? ['watchtower', 'garage', 'workshop'] : ['workshop'];

const TERRITORIAL_BUILDINGS = (_d: District, index: number): BuildingType[] =>
  index === 0 ? ['watchtower', 'walls', 'garage', 'workshop'] : ['walls', 'workshop'];

function border(s: GameState, me: Id, target: Id): { friendly: number; hostile: number } {
  let friendly = 0;
  let hostile = 0;
  for (const { a, b } of s.graph.edges) {
    const next = a === target ? b : b === target ? a : null;
    const d = next === null ? undefined : s.districts[next];
    if (!d || d.kind === 'hub') continue;
    if (d.owner === me) friendly++;
    else if (d.owner !== 'neutral') hostile++;
  }
  return { friendly, hostile };
}

interface SiegeTarget {
  d: District;
  len: number;
  from: Id;
  strength: number;
  order: Extract<Order, { type: 'siege' }>;
}

/** Extra travel and siege time Wolves will spend to take a more defensible connection. */
const WOLF_FRONTIER_ALLOWANCE_HOURS = 6;

function estimatedSiegeHours(s: GameState, target: SiegeTarget, tactics: RaiderTactics): number {
  const { d, len, strength, order } = target;
  const knownDefenders = tactics.visibleDefenders.get(d.id);
  const defence =
    d.owner === 'neutral'
      ? balance.siege.neutralGuard
      : balance.siege.militia + (knownDefenders ?? 2) * balance.recruit.startStrength;
  const van = order.carrierId;
  const travel = travelMs(len, van ? 'van' : 'foot', van ? s.carriers[van]?.wear : 0);
  return travel / MS_PER_HOUR + balance.siege.baseHoursToFill * (1 + defence / strength);
}

function pickNamedSiege(
  s: GameState,
  me: Id,
  targets: SiegeTarget[],
  tactics: RaiderTactics,
): SiegeTarget | undefined {
  const compareIds = (a: SiegeTarget, b: SiegeTarget): number => {
    if (a.d.id !== b.d.id) return a.d.id < b.d.id ? -1 : 1;
    if (a.from === b.from) return 0;
    return a.from < b.from ? -1 : 1;
  };
  const bySpeed = targets
    .map((target) => ({ ...target, eta: estimatedSiegeHours(s, target, tactics) }))
    .sort((a, b) => a.eta - b.eta || compareIds(a, b));
  const fastest = bySpeed[0];
  if (tactics.profile === 'territorial' && fastest) {
    return bySpeed
      .filter(({ eta }) => eta <= fastest.eta + WOLF_FRONTIER_ALLOWANCE_HOURS)
      .map((target) => ({ ...target, ...border(s, me, target.d.id) }))
      .sort(
        (a, b) =>
          Number(b.friendly > 0 && b.d.owner === 'neutral') -
            Number(a.friendly > 0 && a.d.owner === 'neutral') ||
          Number(b.friendly > 0) - Number(a.friendly > 0) ||
          b.friendly - b.hostile - (a.friendly - a.hostile) ||
          a.eta - b.eta ||
          compareIds(a, b),
      )[0];
  }

  return fastest;
}

function raiderTurn(s: GameState, me: Id, tactics?: RaiderTactics): Order[] {
  const budget = budgetFor(s, me);
  const buildings = tactics?.profile === 'territorial' ? TERRITORIAL_BUILDINGS : RAIDER_BUILDINGS;
  const orders = economy(s, me, budget, 6, buildings);
  const want = nextWant(s, me, buildings);
  // Raiding comes first, and the raiders' one van is their raiding engine: every errand that
  // takes it away (shopping runs, staging, fetching) cost more raids than the buildings were
  // worth in the harness (see "Bot building" in the sim spec). So a raider builds from what its
  // districts make and sells the rest.
  const errands = (): Order[] => [
    ...sellStash(s, me, keepGoods(want)),
    // Out of fuel: fetch the power bought at the hub (only when the van is not out raiding).
    ...fetchOrders(s, me, new Set<Good>(['power'])),
  ];
  // One campaign at a time.
  const campaigning =
    Object.values(s.sieges).some((g) => g.attacker === me) ||
    Object.values(s.movements).some((m) => m.owner === me && m.kind === 'siege');
  if (campaigning) {
    return [
      ...orders,
      ...ambushOrders(s, me, tactics?.profile, tactics?.profile === 'opportunist'),
      ...errands(),
    ];
  }
  if (tactics?.profile === 'opportunist') {
    const hoursIntoDay = ((s.nowMs - s.season.startMs) / MS_PER_HOUR) % 24;
    if (hoursIntoDay < KESTREL_AMBUSH_WINDOW_HOURS) {
      const opportunities = ambushOrders(
        s,
        me,
        tactics.profile,
        hoursIntoDay < KESTREL_AMBUSH_SETUP_HOURS,
      ).filter((order) => validateOrder(s, { actorId: me, order }).ok);
      if (opportunities.length) return [...orders, ...opportunities, ...errands()];
    }
  }
  const namedTargets: SiegeTarget[] = [];
  for (const base of mine(s, me)) {
    const crews = idleCrews(s, base.id, me);
    if (crews.length === 0) continue;
    const van = vanAt(s, base.id, me);
    const selected = crews.slice(0, van ? 2 : 1);
    const squad = selected.map((c) => c.id);
    const targets = Object.values(s.districts)
      .filter(
        (d) =>
          d.kind !== 'hub' &&
          d.owner !== me &&
          d.frontier !== 'surveying' &&
          (!tactics || !s.sieges[d.id]) &&
          !(d.protectedUntilMs && d.protectedUntilMs > s.nowMs),
      )
      .map((d) => {
        const len = length(s, base.id, d.id);
        // A rival who scores less than me is the softer target: it counts as closer.
        const rival = d.owner !== 'neutral' ? s.players[d.owner] : undefined;
        const weak = !!rival && rival.score < (s.players[me]?.score ?? 0);
        return { d, len, cost: weak ? len * WEAK_RIVAL_DISCOUNT : len };
      })
      .filter((t) => Number.isFinite(t.len));
    if (tactics) {
      for (const { d, len } of targets) {
        const order: Extract<Order, { type: 'siege' }> = {
          type: 'siege',
          carrierId: van,
          crewIds: squad,
          target: d.id,
        };
        if (!validateOrder(s, { actorId: me, order }).ok) continue;
        const strength = Math.max(
          1,
          selected.reduce((sum, crew) => sum + crew.strength, 0),
        );
        namedTargets.push({ d, len, from: base.id, order, strength });
      }
      continue;
    }
    const target = targets.sort((a, b) => a.cost - b.cost || (a.d.id < b.d.id ? -1 : 1))[0];
    if (!target) continue;
    orders.push({ type: 'siege', carrierId: van, crewIds: squad, target: target.d.id });
    return [...orders, ...errands()];
  }
  const named = tactics ? pickNamedSiege(s, me, namedTargets, tactics) : undefined;
  if (named) return [...orders, named.order, ...errands()];
  return [
    ...orders,
    ...(tactics?.profile === 'opportunist' ? ambushOrders(s, me, tactics.profile) : []),
    ...errands(),
  ];
}

/** Sends its crews at the nearest district it does not own (neutral plots first on ties). */
export const raider: Bot = (s, me) => raiderTurn(s, me);

/**
 * Crews waiting at a hub carry what was bought there home (the goods the next building needs go
 * to that district, the rest to the home warehouse), or just walk home when nothing is left.
 */
type KnownAmbushes = readonly (readonly [Id, Id])[];

interface MerchantFleet {
  readonly returnVehicle: 'mule' | 'runner';
  readonly ambushes: KnownAmbushes;
  /** Gilt holds off on optional purchases until its first Mule is affordable. */
  readonly savingForMule?: boolean;
}

function avoidsKnownAmbush(s: GameState, from: Id, to: Id, ambushes: KnownAmbushes): boolean {
  const path = shortestRoute(s.graph, from, to);
  return (
    !!path &&
    !path.route.some((next, index) => {
      const before = path.route[index - 1];
      return ambushes.some(
        ([a, b]) => (a === before && b === next) || (a === next && b === before),
      );
    })
  );
}

function bringHome(s: GameState, me: Id, want: Want | null, fleet?: MerchantFleet): Order[] {
  const keep = keepGoods(want);
  const orders: Order[] = [];
  const player = s.players[me];
  if (!player) return orders;
  const assigned = new Set<Id>();
  // The van waits at the hub: send the crew home once the hub stash is sold out.
  for (const crew of Object.values(s.crews)) {
    if (crew.owner !== me || !('at' in crew.loc) || crew.readyAtMs > s.nowMs) continue;
    const here = s.districts[crew.loc.at];
    const home = mine(s, me)[0];
    if (here?.kind === 'hub' && home) {
      const preferred = fleet ? carrierAt(s, here.id, me, fleet.returnVehicle) : null;
      const van = vanAt(s, here.id, me);
      const ride = preferred && !assigned.has(preferred) ? preferred : van;
      const kind = ride && ride === preferred && fleet ? fleet.returnVehicle : 'van';
      if (fleet && ride && assigned.has(ride)) continue;
      const stash = player.stash[here.id];
      // What was bought here (the goods the next building needs first, then supplies), one van-load.
      const cargo: Partial<Goods> = {};
      let room = balance.carriers[kind].cargo;
      const priority = [...GOODS].sort(
        (x, y) => Number(want?.short[y] ? 1 : 0) - Number(want?.short[x] ? 1 : 0),
      );
      // The van needs its fuel for the way home: power that is not in a warehouse stays behind.
      const inWarehouses = mine(s, me).reduce((n, d) => n + toUnits(d.warehouse.power), 0);
      const tripFuel =
        Math.ceil(
          fuelUnitsFor(
            kind,
            Math.max(length(s, here.id, home.id), want ? length(s, here.id, want.district.id) : 0),
          ),
        ) + 1;
      const fuelHere = Math.max(0, tripFuel - Math.floor(inWarehouses));
      for (const g of priority) {
        const qty = Math.min(
          room,
          Math.floor(toUnits(stash?.[g] ?? 0)) - (g === 'power' ? fuelHere : 0),
        );
        if (!keep.has(g) || qty < 1) continue;
        cargo[g] = qty;
        room -= qty;
      }
      const forBuilding = !!want && GOODS.some((g) => want.short[g] > 0 && (cargo[g] ?? 0) > 0);
      // Carry the goods bought here back: to the district that is building, else the warehouse.
      const to = forBuilding && want ? want.district.id : home.id;
      const order: Order =
        ride && Object.keys(cargo).length > 0
          ? { type: 'haul', carrierId: ride, crewIds: [crew.id], to, cargo }
          : { type: 'move', carrierId: ride, crewIds: [crew.id], to: home.id };
      if (fleet && !avoidsKnownAmbush(s, here.id, order.to, fleet.ambushes)) continue;
      if (fleet && ride) assigned.add(ride);
      orders.push(order);
    }
  }
  return orders;
}

/**
 * Keeps a base in supplies the way a player would: when a settlement is wanted but the home
 * warehouse is short, a van-load is bought from the civic traders at the nearest hub (spending
 * from `budget`), and the crews waiting at a hub bring it home (`bringHome`).
 */
function resupply(
  s: GameState,
  me: Id,
  budget: Budget,
  want: Want | null,
  reserve = SETTLE_RESERVE,
  fleet?: MerchantFleet,
): Order[] {
  const keep = keepGoods(want);
  const orders: Order[] = bringHome(s, me, want, fleet);
  const player = s.players[me];
  if (!player) return orders;
  // Short on supplies for the next settlement: buy a van-load from the civic traders.
  const home = mine(s, me)[0];
  const hasStash = Object.values(player.stash).some((st) =>
    GOODS.some(
      (g) => keep.has(g) && toUnits(st[g]) >= (g === 'power' ? Math.max(1, FUEL_RESERVE) : 1),
    ),
  );
  const inFlight = Object.values(s.movements).some((m) => m.owner === me && m.kind === 'haul');
  const wantsPlot = Object.values(s.districts).some(
    (d) => d.kind !== 'hub' && d.owner === 'neutral' && d.frontier === 'open',
  );
  if (home && wantsPlot && !hasStash && !inFlight && !fleet?.savingForMule) {
    const have = toUnits(budget.warehouse[home.id]?.supplies ?? 0);
    const hub = cheapestHubFor(s, home.id, 'supplies');
    const book = hub ? s.markets[hub.id]?.supplies : undefined;
    if (hub && book && have < balance.settle.supplies + 30) {
      // Buy a little over the target: crew upkeep eats supplies while the van is on the road.
      const need = Math.ceil(balance.settle.supplies + reserve + BUY_MARGIN - have);
      const price = civicAsk(book);
      const spare = toUnits(budget.credits) - fuelCredits(s, home.id, hub.id);
      const affordable = Math.floor((Math.max(0, spare) * 100) / price);
      const qty = Math.min(VAN_CARGO, Math.floor(book.askDepth), need, affordable);
      if (qty >= 1 && budget.credits >= toAtoms((price * qty) / 100)) {
        budget.credits -= toAtoms((price * qty) / 100);
        orders.push({
          type: 'market.place',
          hub: hub.id,
          side: 'buy',
          good: 'supplies',
          price,
          qty,
        });
      }
    }
  }
  return orders;
}

/**
 * Sends an idle crew and van from home to the hub holding goods it bought, so the next
 * check-in can haul them home (a move, exactly what a player would order).
 */
function fetchOrders(s: GameState, me: Id, keep: Set<Good>): Order[] {
  const player = s.players[me];
  const home = mine(s, me)[0];
  if (!player || !home) return [];
  const inFlight = Object.values(s.movements).some((m) => m.owner === me);
  if (inFlight) return [];
  const hub = Object.entries(player.stash).find(([, st]) =>
    GOODS.some(
      (g) => keep.has(g) && toUnits(st[g]) >= (g === 'power' ? Math.max(1, FUEL_RESERVE) : 1),
    ),
  )?.[0];
  if (!hub) return [];
  // Any own district that has a van and a crew standing by can go (the kit's van is not always at home).
  for (const base of mine(s, me)) {
    const crew = idleCrews(s, base.id, me)[0];
    const van = vanAt(s, base.id, me);
    if (crew && van) return [{ type: 'move', carrierId: van, crewIds: [crew.id], to: hub }];
  }
  return [];
}

/** Sells whatever sits in the hub stash to the civic traders, except goods the bot is keeping. */
function sellStash(s: GameState, me: Id, keep: Set<Good>): Order[] {
  const orders: Order[] = [];
  const player = s.players[me];
  if (!player) return orders;
  for (const [hub, stash] of Object.entries(player.stash)) {
    for (const good of GOODS) {
      // Goods bought here for settling or building are not for sale.
      // (Power is kept only up to a trip's worth of fuel; the rest is sold.)
      if (keep.has(good) && good !== 'power') continue;
      const qty = Math.floor(toUnits(stash[good])) - (keep.has(good) ? FUEL_BUY : 0);
      const book = s.markets[hub]?.[good];
      if (qty >= 1 && book) {
        orders.push({ type: 'market.place', hub, side: 'sell', good, price: civicBid(book), qty });
      }
    }
  }
  return orders;
}

/**
 * Moves what the next building needs from another own warehouse (docks districts pile up parts)
 * to the district that is building, one van and one crew, one trip at a time. Own stores only.
 */
function stageGoods(s: GameState, me: Id, want: Want | null): Order[] {
  if (!want || Object.values(s.movements).some((m) => m.owner === me && m.kind === 'haul')) {
    return [];
  }
  const goods = GOODS.filter((g) => want.short[g] > 0);
  for (const base of mine(s, me)) {
    if (base.id === want.district.id) continue;
    const cargo: Partial<Goods> = {};
    let room = VAN_CARGO;
    for (const g of goods) {
      const qty = Math.min(
        room,
        Math.floor(toUnits(base.warehouse[g])),
        Math.ceil(toUnits(want.short[g])),
      );
      if (qty < 1) continue;
      cargo[g] = qty;
      room -= qty;
    }
    const crew = idleCrews(s, base.id, me)[0];
    const van = vanAt(s, base.id, me);
    if (Object.keys(cargo).length === 0 || !crew || !van) continue;
    return [{ type: 'haul', carrierId: van, crewIds: [crew.id], to: want.district.id, cargo }];
  }
  return [];
}

/**
 * Buys one good the next building is short of at the nearest hub (the civic ask), when the bot can
 * pay it and still keep `reserve` credits. The goods wait in the hub stash for a van to fetch.
 */
function shopOrders(
  s: GameState,
  me: Id,
  budget: Budget,
  want: Want | null,
  reserve: number,
): Order[] {
  const player = s.players[me];
  const home = mine(s, me)[0];
  if (!want || !player || !home) return [];
  // Goods already waiting at a hub for the next building: fetch those before buying more.
  if (
    Object.values(player.stash).some((st) =>
      GOODS.some((g) => want.short[g] > 0 && toUnits(st[g]) >= 1),
    )
  ) {
    return [];
  }
  if (!nearestHubTo(s, home.id)) return [];
  // A full warehouse turns goods away at the door: only buy what fits (keeping a little slack
  // for what the district makes while the van is on the road).
  const free = roomFor(want);
  for (const good of GOODS) {
    const short = Math.ceil(toUnits(want.short[good]));
    const hub = cheapestHubFor(s, home.id, good);
    const book = hub && s.markets[hub.id]?.[good];
    if (short < 1 || !hub || !book) continue;
    // Another own warehouse that can hand the goods over is free (see stageGoods).
    if (mine(s, me).some((b) => b.id !== want.district.id && toUnits(b.warehouse[good]) >= short)) {
      continue;
    }
    const price = civicAsk(book);
    const room = toUnits(budget.credits) - reserve - fuelCredits(s, home.id, hub.id);
    const qty = Math.min(
      VAN_CARGO,
      short,
      free - ROOM_SLACK,
      Math.floor(book.askDepth),
      Math.floor((room * 100) / price),
    );
    if (qty < 1) continue;
    budget.credits -= toAtoms((price * qty) / 100);
    return [{ type: 'market.place', hub: hub.id, side: 'buy', good, price, qty }];
  }
  return [];
}

/** Hauls the biggest spare pile from a home warehouse to the nearest hub. */
function haulToHub(
  s: GameState,
  me: Id,
  keep: Set<Good>,
  escort = false,
  ambushes?: KnownAmbushes,
  valuableEscort = false,
): Order[] {
  const orders: Order[] = [];
  for (const base of mine(s, me)) {
    const idle = idleCrews(s, base.id, me);
    const crew = idle[0];
    const van = vanAt(s, base.id, me);
    if (!crew || !van) continue;
    let best: { good: Good; qty: number } | null = null;
    for (const good of GOODS) {
      // Keep supplies for recruiting, and whatever the next building still needs.
      if (good !== 'supplies' && good !== 'power' && keep.has(good)) continue;
      // Power above a couple of trips' fuel is surplus (sim-spec, "Fuel").
      const spare =
        Math.floor(toUnits(base.warehouse[good])) -
        (good === 'supplies' ? balance.settle.supplies + 25 : 0) -
        (good === 'power' ? 2 * FUEL_RESERVE : 0);
      if (spare >= 10 && (!best || spare > best.qty)) best = { good, qty: spare };
    }
    if (!best) continue;
    // Delivered profit: each hub's civic bid less the transport charge for the street distance
    // (the same rate that sets the regional base), so a farther hub that pays more wins.
    const good = best.good;
    const rate = balance.market.regional.transportPercentPerKm;
    const net = (d: District): number => {
      const book = s.markets[d.id]?.[good];
      const bid = book ? civicBid(book) : 0;
      return bid - Math.floor((bid * rate * length(s, base.id, d.id)) / 100_000);
    };
    // Sell low when the warehouse is nearly full or the bot is starved of cash: the nearest hub
    // takes the goods now, rather than a longer trip to the best-paying one.
    const crowded = totalGoods(base.warehouse) >= 0.85 * warehouseCapacity(base);
    const short = starved(s, me, SETTLE_RESERVE);
    const availableHubs = (): District[] =>
      Object.values(s.districts).filter(
        (d) => d.kind === 'hub' && (!ambushes || avoidsKnownAmbush(s, base.id, d.id, ambushes)),
      );
    const hub =
      crowded || short
        ? ambushes
          ? availableHubs().sort((a, b) => length(s, base.id, a.id) - length(s, base.id, b.id))[0]
          : nearestHubTo(s, base.id)
        : availableHubs().sort((a, b) => net(b) - net(a) || a.id.localeCompare(b.id))[0];
    if (!hub) continue;
    const qty = Math.min(best.qty, 40);
    // A valuable load gets a second crew riding along as escort (the van has two seats).
    const guards = escort ? haulCrew(s, hub.id, best.good, qty, idle, valuableEscort) : [crew.id];
    orders.push({
      type: 'haul',
      carrierId: van,
      crewIds: guards,
      to: hub.id,
      cargo: { [best.good]: qty },
    });
    break;
  }
  return orders;
}

/** The Mule is worth dispatching when a safe route can move more than a Van load. */
function bulkHaul(
  s: GameState,
  me: Id,
  budget: Budget,
  keep: Set<Good>,
  ambushes: KnownAmbushes,
  taken: readonly Order[],
): Order[] {
  const busy = new Set(taken.flatMap((order) => ('crewIds' in order ? order.crewIds : [])));
  const capacity = balance.carriers.mule.cargo;
  const power = Object.values(budget.warehouse).reduce((n, stock) => n + toUnits(stock.power), 0);
  let best: { order: Order; value: number } | undefined;
  for (const base of mine(s, me)) {
    const mule = carrierAt(s, base.id, me, 'mule');
    const crew = idleCrews(s, base.id, me).find((candidate) => !busy.has(candidate.id));
    if (!mule || !crew) continue;
    for (const good of GOODS) {
      if (good !== 'supplies' && good !== 'power' && keep.has(good)) continue;
      const reserve =
        good === 'power'
          ? 2 * FUEL_RESERVE
          : good === 'supplies'
            ? balance.settle.supplies + 25
            : 0;
      const stock = toUnits(budget.warehouse[base.id]?.[good] ?? 0);
      const qty = Math.min(capacity, Math.floor(stock) - reserve);
      if (qty <= VAN_CARGO) continue;
      for (const [hub, books] of Object.entries(s.markets)) {
        const book = books[good];
        if (book.bidDepth <= 0 || !avoidsKnownAmbush(s, base.id, hub, ambushes)) continue;
        const fuel = 2 * fuelUnitsFor('mule', length(s, base.id, hub));
        if (power - (good === 'power' ? qty : 0) < fuel) continue;
        const unitPrice = civicBid(book) / 100;
        const fuelPrice = civicAsk(books.power) / 100;
        const value = Math.min(qty, book.bidDepth) * unitPrice - fuel * fuelPrice;
        if (value <= (best?.value ?? 0)) continue;
        const order: Order = {
          type: 'haul',
          carrierId: mule,
          crewIds: [crew.id],
          to: hub,
          cargo: { [good]: qty },
        };
        if (validateOrder(s, { actorId: me, order }).ok) best = { order, value };
      }
    }
  }
  return best ? [best.order] : [];
}

/** Settling is wanted but the home warehouse is short of supplies and the credits cannot cover them. */
function starved(s: GameState, me: Id, reserve: number): boolean {
  const home = mine(s, me)[0];
  const hub = home && nearestHubTo(s, home.id);
  const book = hub && s.markets[hub.id]?.supplies;
  if (!home || !book) return false;
  const need = Math.ceil(balance.settle.supplies + reserve - toUnits(home.warehouse.supplies));
  if (need <= 0) return false;
  return (s.players[me]?.credits ?? 0) < toAtoms((civicAsk(book) * need) / 100);
}

/**
 * The hub where a good costs least delivered to the `from` district: the civic ask plus the
 * transport charge for the street distance (the rate that builds the regional base), ties to the
 * nearer hub.
 */
function cheapestHubFor(s: GameState, from: Id, good: Good): District | undefined {
  const rate = balance.market.regional.transportPercentPerKm;
  const cost = (d: District): number => {
    const book = s.markets[d.id]?.[good];
    const ask = book ? civicAsk(book) : Number.MAX_SAFE_INTEGER;
    return ask + Math.floor((ask * rate * length(s, from, d.id)) / 100_000);
  };
  return Object.values(s.districts)
    .filter((d) => d.kind === 'hub')
    .sort((x, y) => cost(x) - cost(y) || length(s, from, x.id) - length(s, from, y.id))[0];
}

function nearestHubTo(s: GameState, from: Id): District | undefined {
  return Object.values(s.districts)
    .filter((d) => d.kind === 'hub')
    .sort((x, y) => length(s, from, x.id) - length(s, from, y.id))[0];
}

interface ContractPlan {
  /** Largest contract (units) the bot will take. */
  maxQty: number;
  /** Only take a job whose trip fits in this share of its window, in percent. */
  tripPercent: number;
  /** How to rank open contracts: by unit price, total payout, or quick suitable trips. */
  prefer: 'pay' | 'near' | 'runner' | 'total';
  escort: boolean;
  /** Named merchants check restrictions before shadowing another viable job. */
  validateTake?: boolean;
  ambushes?: KnownAmbushes;
}

/** Patrol escorts smaller loads only when the public trading value makes the extra crew worthwhile. */
function haulCrew(
  s: GameState,
  hub: Id,
  good: Good,
  qty: number,
  idle: readonly Crew[],
  valuable: boolean,
): Id[] {
  const value = valuable && qty >= 15 && referenceValue(s, hub, good, qty) >= toAtoms(120);
  return idle.slice(0, qty >= ESCORT_FROM_UNITS || value ? 2 : 1).map((crew) => crew.id);
}

const spareUnits = (base: District, good: Good): number =>
  Math.floor(toUnits(base.warehouse[good])) -
  (good === 'supplies' ? balance.settle.supplies + 25 : 0);

/**
 * The contract side of a bot's turn, through the normal order path. Hauls the goods for a
 * contract it holds (partial loads count, so a raided or short load is topped up next time), or,
 * when it holds none, takes the best open one it can fill from a home warehouse in time. Reads
 * only the public board and its own stores. Returns no orders when the bot has nothing to do,
 * so the caller can fall back to its usual hauling (a take order also keeps the crew free for
 * the haul next check-in).
 */
export function contractOrders(s: GameState, me: Id, budget: Budget, plan: ContractPlan): Order[] {
  const held = Object.values(s.contracts)
    .filter((c) => c.taker === me)
    .sort((a, b) => a.dueMs - b.dueMs || (a.id < b.id ? -1 : 1));
  const sending = new Set(
    Object.values(s.movements)
      .filter((m) => m.owner === me && m.contractId)
      .map((m) => m.contractId),
  );
  for (const c of held) {
    if (sending.has(c.id)) continue;
    const missing = Math.ceil(c.qty - toUnits(c.delivered));
    for (const base of mine(s, me)) {
      const idle = idleCrews(s, base.id, me);
      const runner = carrierAt(s, base.id, me, 'runner');
      const van = vanAt(s, base.id, me);
      const small = Math.min(missing, spareUnits(base, c.good)) <= RUNNER_CARGO;
      const ride = runner && small ? runner : van;
      const qty = Math.min(
        missing,
        ride === runner ? RUNNER_CARGO : VAN_CARGO,
        spareUnits(base, c.good),
      );
      if (!idle[0] || !ride || qty < 1) continue;
      if (!Number.isFinite(length(s, base.id, c.hub))) continue;
      if (plan.ambushes && !avoidsKnownAmbush(s, base.id, c.hub, plan.ambushes)) continue;
      const guards =
        ride !== runner && plan.escort
          ? haulCrew(s, c.hub, c.good, qty, idle, plan.prefer === 'total')
          : [idle[0].id];
      return [
        {
          type: 'haul',
          carrierId: ride,
          crewIds: guards,
          to: c.hub,
          cargo: { [c.good]: qty },
          contractId: c.id,
        },
      ];
    }
  }
  if (held.length > 0) return [];
  let best: { id: Id; score: number } | null = null;
  for (const c of Object.values(s.contracts)) {
    if (c.status !== 'open' || c.poster === me || c.qty > plan.maxQty) continue;
    if (budget.credits < depositFor(c.reward)) continue;
    if (
      plan.validateTake &&
      !validateOrder(s, {
        actorId: me,
        order: { type: 'contract.take', contractId: c.id },
      }).ok
    )
      continue;
    for (const base of mine(s, me)) {
      const runner = carrierAt(s, base.id, me, 'runner');
      const byRunner = !!runner && c.qty <= RUNNER_CARGO;
      if (idleCrews(s, base.id, me).length === 0 || !(byRunner || vanAt(s, base.id, me))) continue;
      if (spareUnits(base, c.good) < c.qty) continue;
      const len = length(s, base.id, c.hub);
      if (!Number.isFinite(len)) continue;
      if (plan.ambushes && !avoidsKnownAmbush(s, base.id, c.hub, plan.ambushes)) continue;
      const tripMs = travelMs(len, byRunner ? 'runner' : 'van');
      if (tripMs * 100 > c.hours * MS_PER_HOUR * plan.tripPercent) continue;
      // The van's power for the round trip should leave most of the pay (a runner burns little).
      const fuelCost =
        2 *
        fuelUnitsFor(byRunner ? 'runner' : 'van', len) *
        (balance.market.baseRefCents.power / 100);
      if (fuelCost * 100 > c.reward * CONTRACT_FUEL_PERCENT) continue;
      // The courier merchant prefers a one-Runner load, then the quickest viable run.
      const score =
        plan.prefer === 'total'
          ? c.reward
          : plan.prefer === 'runner'
            ? -tripMs - (c.qty > RUNNER_CARGO ? MS_PER_HOUR * 6 : 0)
            : plan.prefer === 'near'
              ? -len
              : c.reward / c.qty;
      if (!best || score > best.score) best = { id: c.id, score };
    }
  }
  return best ? [{ type: 'contract.take', contractId: best.id }] : [];
}

/**
 * A merchant who needs supplies posts a job for them at the nearest hub instead of buying from
 * the civic ask (it pays a little over the reference price, so takers earn a fair premium).
 */
function postSupplyContract(s: GameState, me: Id, budget: Budget): Order[] {
  const home = mine(s, me)[0];
  const hub = home && nearestHubTo(s, home.id);
  if (!home || !hub) return [];
  if (Object.values(s.contracts).some((c) => c.poster === me)) return [];
  if (toUnits(home.warehouse.supplies) >= balance.settle.supplies + SETTLE_RESERVE) return [];
  const wantsPlot = Object.values(s.districts).some(
    (d) => d.kind !== 'hub' && d.owner === 'neutral' && d.frontier === 'open',
  );
  if (
    !wantsPlot ||
    Object.values(s.players[me]?.stash ?? {}).some((g) => toUnits(g.supplies) >= 1)
  ) {
    return [];
  }
  const qty = 20;
  const reward = Math.ceil(toUnits(referenceValue(s, hub.id, 'supplies', qty)) * 1.1);
  // Only when flush: the escrow is idle money, and a merchant short of cash should not lock it up.
  if (budget.credits < toAtoms(reward) * 4) return [];
  budget.credits -= toAtoms(reward);
  return [{ type: 'contract.post', hub: hub.id, good: 'supplies', qty, reward, hours: 12 }];
}

/**
 * Walls first, then a Watchtower (it sees ambushes coming), a Workshop and a Depot at home; the
 * outer districts get walls, a tower and a workshop.
 */
const TURTLE_BUILDINGS = (_d: District, index: number): BuildingType[] =>
  index === 0 ? ['workshop', 'walls', 'watchtower', 'depot'] : ['walls', 'watchtower', 'workshop'];
const TURTLE_SHOP_RESERVE = 120;
const GARRISON_ROSTER = 3;
const GARRISON_SUPPLIES_RESERVE = 10;
/**
 * Credits a merchant keeps back before it shops for buildings. Low (it was 400) since the nightly
 * city tax was removed: idle credits no longer drain away, so the merchant spends them on walls
 * and workshops instead of sitting on them (sim-spec, "Levy removed: retune").
 */
const MERCHANT_SHOP_RESERVE = 50;
const HUNTER_SHOP_RESERVE = 400;
const LOOKOUT_TOWER_RESERVE = 200;

const holdOrders = (s: GameState, me: Id): Order[] =>
  mine(s, me)
    .filter((d) => d.stance !== 'hold')
    .map((d) => ({ type: 'stance', districtId: d.id, stance: 'hold' }));

/** Iron Orchard uses its completed Quarters to keep a small local detachment. */
function garrisonRecruit(s: GameState, me: Id, budget: Budget): Order[] {
  const cost = toAtoms(balance.recruit.credits);
  if (budget.credits < cost + toAtoms(TURTLE_SHOP_RESERVE)) return [];
  if (Object.values(s.crews).filter((crew) => crew.owner === me).length >= GARRISON_ROSTER)
    return [];
  for (const district of mine(s, me)) {
    if (buildingLevel(district, 'quarters') === 0) continue;
    const supplies = toAtoms(recruitSuppliesAt(district));
    if (
      (budget.warehouse[district.id]?.supplies ?? 0) <
      supplies + toAtoms(GARRISON_SUPPLIES_RESERVE)
    )
      continue;
    const order = { type: 'recruit', districtId: district.id } as const;
    if (!validateOrder(s, { actorId: me, order }).ok) continue;
    if (!spend(budget, district.id, { supplies })) continue;
    budget.credits -= cost;
    return [order];
  }
  return [];
}

/** Never attacks: recruits, walls and workshops everywhere, and keeps every district on hold. */
function turtleTurn(s: GameState, me: Id, garrison = false): Order[] {
  const budget = budgetFor(s, me);
  // Reserve the regular economy turn for settlement logistics while supplies are short.
  const home = mine(s, me)[0];
  const saving =
    !!home &&
    toUnits(home.warehouse.supplies) < balance.settle.supplies + SETTLE_RESERVE &&
    Object.values(s.districts).some(
      (d) => d.kind !== 'hub' && d.owner === 'neutral' && d.frontier === 'open',
    );
  const jobs = contractOrders(s, me, budget, {
    maxQty: 20,
    tripPercent: 50,
    prefer: 'near',
    escort: false,
  });
  const want = nextWant(s, me, TURTLE_BUILDINGS);
  const keep = keepGoods(want);
  const recruit = garrison ? garrisonRecruit(s, me, budget) : [];
  const plan = [
    ...recruit,
    ...(saving ? [] : economy(s, me, budget, recruit.length ? 0 : 6, TURTLE_BUILDINGS)),
    ...(saving ? [] : stageGoods(s, me, want)),
    ...settleOrders(s, me, budget, SETTLE_RESERVE, 1),
    ...jobs,
    ...runnerOrders(s, me, budget, TURTLE_RUNNER_SPARE),
    ...(jobs.length > 0 ? [] : fetchOrders(s, me, keep)),
    ...sellStash(s, me, keep),
    // Out of supplies and credits: sell a pile of what the district makes, as a player would.
    ...(jobs.length === 0 && (starved(s, me, SETTLE_RESERVE) || needsRoom(want))
      ? haulToHub(s, me, keep)
      : []),
    ...resupply(s, me, budget, want, SETTLE_RESERVE),
    ...(saving ? [] : shopOrders(s, me, budget, want, TURTLE_SHOP_RESERVE)),
    ...holdOrders(s, me),
  ];
  return avoidAmbushes(s, me, plan);
}

export const turtle: Bot = (s, me) => turtleTurn(s, me);

/** Keep power planned for a turtle's return haul available while the live orders are dispatched. */
export function reserveReturnPower(s: GameState, orders: readonly Order[]): Order[] {
  const loadingPower = new Set<Id>();
  for (const order of orders) {
    if (order.type !== 'haul' || !order.cargo.power) continue;
    const crew = s.crews[order.crewIds[0] ?? ''];
    if (crew && 'at' in crew.loc) loadingPower.add(crew.loc.at);
  }
  // A hub sale would drain the power the van has already planned to load.
  return orders.filter(
    (order) =>
      order.type !== 'market.place' ||
      order.side !== 'sell' ||
      order.good !== 'power' ||
      !loadingPower.has(order.hub),
  );
}

/**
 * Carries its best stocked good to the nearest hub, sells whatever it holds there to the civic
 * traders, and buys supplies back when it is rich.
 */
export type MerchantProfile = 'bulk' | 'courier';

function muleOrders(s: GameState, me: Id, budget: Budget): Order[] {
  if (Object.values(s.carriers).some((c) => c.owner === me && c.kind === 'mule')) return [];
  for (const base of mine(s, me)) {
    if (buildingLevel(base, 'garage') < 1) continue;
    const price = carrierPrice('mule', base);
    if (budget.credits < toAtoms(price + GILT_OPERATING_RESERVE)) continue;
    const order: Order = { type: 'carrier.buy', districtId: base.id, kind: 'mule' };
    if (!validateOrder(s, { actorId: me, order }).ok) continue;
    budget.credits -= toAtoms(price);
    return [order];
  }
  return [];
}

function merchantTurn(
  s: GameState,
  me: Id,
  profile?: MerchantProfile,
  ambushes: KnownAmbushes = [],
): Order[] {
  const budget = budgetFor(s, me);
  const carriers = Object.values(s.carriers).filter((c) => c.owner === me).length;
  const bulk = profile === 'bulk';
  const courier = profile === 'courier';
  const preparingGarage = bulk && !mine(s, me).some((d) => buildingLevel(d, 'garage') > 0);
  // A Depot and a Garage (once it runs more than one carrier) at home; a Workshop elsewhere.
  const merchantBuildings = (_d: District, index: number): BuildingType[] =>
    index === 0
      ? bulk
        ? preparingGarage
          ? ['garage']
          : ['workshop', 'depot']
        : ['workshop', 'depot', ...(carriers >= 2 ? (['garage'] as const) : [])]
      : ['workshop', 'walls'];
  const want = nextWant(s, me, merchantBuildings);
  const keep = keepGoods(want);
  const orders = [
    ...economy(s, me, budget, 3, merchantBuildings),
    ...settleOrders(s, me, budget, SETTLE_RESERVE, 1),
    ...stageGoods(s, me, want),
  ];
  // Goods bought at a hub wait in the stash for a van: fetching them comes before the next job.
  const fetch = fetchOrders(s, me, keep);
  const mulePurchase = bulk ? muleOrders(s, me, budget) : [];
  const savingForMule =
    bulk &&
    !preparingGarage &&
    mulePurchase.length === 0 &&
    !Object.values(s.carriers).some((c) => c.owner === me && c.kind === 'mule');
  const heldContract = bulk && Object.values(s.contracts).some((c) => c.taker === me);
  const freight =
    bulk && fetch.length === 0 && !heldContract
      ? bulkHaul(s, me, budget, keep, ambushes, orders)
      : [];
  const jobs =
    fetch.length > 0 || freight.length > 0
      ? []
      : contractOrders(s, me, budget, {
          maxQty: VAN_CARGO,
          tripPercent: 60,
          prefer: courier ? 'runner' : 'pay',
          escort: true,
          validateTake: profile !== undefined,
        });
  orders.push(
    ...sellStash(s, me, keep),
    ...mulePurchase,
    ...jobs,
    ...(bulk
      ? []
      : runnerOrders(s, me, budget, courier ? LANTERN_RUNNER_SPARE : MERCHANT_RUNNER_SPARE)),
    ...fetch,
    ...freight,
    ...(jobs.length > 0 || fetch.length > 0 || freight.length > 0
      ? []
      : haulToHub(s, me, keep, true, bulk ? ambushes : undefined)),
    ...(savingForMule ? [] : postSupplyContract(s, me, budget)),
    ...resupply(
      s,
      me,
      budget,
      want,
      SETTLE_RESERVE,
      profile ? { returnVehicle: bulk ? 'mule' : 'runner', ambushes, savingForMule } : undefined,
    ),
    ...(savingForMule ? [] : shopOrders(s, me, budget, want, MERCHANT_SHOP_RESERVE)),
  );
  return bulk
    ? orders.filter((order) => {
        if (order.type !== 'move' && order.type !== 'haul') return true;
        const crew = s.crews[order.crewIds[0] ?? ''];
        return (
          !crew || !('at' in crew.loc) || avoidsKnownAmbush(s, crew.loc.at, order.to, ambushes)
        );
      })
    : orders;
}

export const merchant: Bot = (s, me) => merchantTurn(s, me);

const HUNTER_BUILDINGS = (_d: District, index: number): BuildingType[] =>
  index === 0 ? ['watchtower', 'workshop', 'garage'] : ['watchtower', 'workshop'];

export type ConstructionFocus = 'turtle' | 'hunter' | 'garage' | 'lookout' | 'garrison';

function hasQuarters(s: GameState, me: Id): boolean {
  return mine(s, me).some(
    (d) => buildingLevel(d, 'quarters') > 0 || d.construction?.building === 'quarters',
  );
}

function constructionTargets(s: GameState, me: Id, focus: ConstructionFocus): BuildingType[] {
  if (focus === 'turtle') return ['walls', 'watchtower'];
  if (focus === 'garrison') {
    return hasQuarters(s, me) ? ['walls', 'watchtower'] : ['quarters', 'walls', 'watchtower'];
  }
  if (focus === 'hunter' || focus === 'lookout') return ['watchtower'];
  const garageReady = mine(s, me).some(
    (d) => buildingLevel(d, 'garage') > 0 || d.construction?.building === 'garage',
  );
  return garageReady ? [] : ['garage'];
}

/** Score fresh sight along public roads, giving approaches to a hub extra weight. */
function lookoutCoverage(s: GameState, covered: ReadonlySet<Id>, base: Id, hops: number): number {
  const reached = new Set([base]);
  for (let hop = 0; hop < hops; hop++) {
    const before = new Set(reached);
    for (const { a, b } of s.graph.edges) {
      if (before.has(a)) reached.add(b);
      if (before.has(b)) reached.add(a);
    }
  }
  return s.graph.edges.reduce((score, { a, b }) => {
    if (covered.has(a) || covered.has(b) || !(reached.has(a) || reached.has(b))) return score;
    return score + (s.districts[a]?.kind === 'hub' || s.districts[b]?.kind === 'hub' ? 2 : 1);
  }, 0);
}

/** Faction priorities stay eligible while the regular plan is saving supplies. */
export function priorityBuild(
  s: GameState,
  me: Id,
  focus: ConstructionFocus,
): Extract<Order, { type: 'build' }> | null {
  const targets = constructionTargets(s, me, focus);
  if (focus === 'lookout') {
    const covered = towerReach(s, (d) => d.owner === me);
    return (
      mine(s, me)
        .flatMap((d) => {
          const level = buildingLevel(d, 'watchtower');
          const coverage = lookoutCoverage(s, covered, d.id, level + 2);
          const order = { type: 'build', districtId: d.id, building: 'watchtower' } as const;
          // Extend a staffed network only when it brings in appreciable new streets.
          if (level > 0 && coverage < 3) return [];
          if (!validateOrder(s, { actorId: me, order }).ok) return [];
          return [{ order, level, coverage }];
        })
        .sort((a, b) => a.level - b.level || b.coverage - a.coverage)[0]?.order ?? null
    );
  }
  for (const district of mine(s, me)) {
    if (!canBuildAt(district)) continue;
    for (const building of wantedAt(district, 0, targets)) {
      const order: Extract<Order, { type: 'build' }> = {
        type: 'build',
        districtId: district.id,
        building,
      };
      if (validateOrder(s, { actorId: me, order }).ok) return order;
    }
  }
  return null;
}

/** A van makes space in the warehouse, sells the surplus, and picks up building materials. */
export function buildingSupplyDeparture(
  s: GameState,
  me: Id,
  focus: ConstructionFocus,
  ambushes?: KnownAmbushes,
): Extract<Order, { type: 'haul' }> | null {
  const want = nextWant(s, me, constructionTargets(s, me, focus));
  if (!want || want.short.parts <= 0) return null;
  const base = want.district;
  const van = vanAt(s, base.id, me);
  const crew = idleCrews(s, base.id, me)[0];
  const output = mainGood(base.kind);
  const hub = ambushes
    ? Object.values(s.districts)
        .filter((d) => d.kind === 'hub' && avoidsKnownAmbush(s, base.id, d.id, ambushes))
        .sort((x, y) => length(s, base.id, x.id) - length(s, base.id, y.id))[0]
    : nearestHubTo(s, base.id);
  if (!van || !crew || !hub) return null;
  let cargo: CargoRequest;
  if (focus === 'garage' || want.building === 'quarters') {
    // Stage other stock at the hub as well when fresh local output would refill a partial load.
    // Parts stay put; supplies and fuel keep enough on hand for normal operations.
    let room = VAN_CARGO;
    cargo = {};
    const priorities = [
      ...new Set<Good>(
        output === 'power' || output === 'data' || output === 'supplies'
          ? [output, 'data', 'power', 'supplies']
          : ['data', 'power', 'supplies'],
      ),
    ];
    for (const good of priorities) {
      const reserve = good === 'power' ? FUEL_RESERVE : good === 'supplies' ? 30 : 0;
      const qty = Math.min(room, Math.floor(toUnits(base.warehouse[good])) - reserve);
      if (qty < 1) continue;
      cargo[good] = qty;
      room -= qty;
    }
    if (VAN_CARGO - room < 12) return null;
  } else {
    if (output === 'credits' || output === null || output === 'parts') return null;
    const book = s.markets[hub.id]?.[output];
    if (!book) return null;
    const held = toUnits(buildCost(want.building, 1)[output]);
    const holdFuel = output === 'power' ? FUEL_RESERVE : 0;
    const qty = Math.min(VAN_CARGO, Math.floor(toUnits(base.warehouse[output]) - held - holdFuel));
    if (qty < 12 || Math.floor(book.bidDepth) < 1) return null;
    cargo = { [output]: qty };
  }
  const order: Extract<Order, { type: 'haul' }> = {
    type: 'haul',
    carrierId: van,
    crewIds: [crew.id],
    to: hub.id,
    cargo,
  };
  return validateOrder(s, { actorId: me, order }).ok && avoidAmbushes(s, me, [order]).length
    ? order
    : null;
}

/** Completes a construction supply run while the room made by an outbound haul is still free. */
export function buildingSupplyReturn(
  s: GameState,
  me: Id,
  focus: ConstructionFocus,
  hub: Id,
  crewIds: readonly Id[],
  ambushes?: KnownAmbushes,
): Order[] {
  const want = nextWant(s, me, constructionTargets(s, me, focus));
  if (!want) return [];
  if (ambushes && !avoidsKnownAmbush(s, hub, want.district.id, ambushes)) return [];
  const player = s.players[me];
  const van = vanAt(s, hub, me);
  const crew = crewIds.find((id) => {
    const c = s.crews[id];
    return c?.owner === me && 'at' in c.loc && c.loc.at === hub && c.readyAtMs <= s.nowMs;
  });
  const distance = length(s, hub, want.district.id);
  if (!player || !van || !crew || !Number.isFinite(distance)) return [];
  const fuel = fuelUnitsFor('van', distance);
  const pooled = mine(s, me).reduce((n, d) => n + toUnits(d.warehouse.power), 0);
  if (pooled < fuel) return [];
  const travelHours = travelMs(distance, 'van') / MS_PER_HOUR;
  const openRoom = Math.max(
    0,
    Math.min(
      VAN_CARGO,
      roomFor(want) - Math.ceil(travelHours * productionPerHour(want.district)) - ROOM_SLACK,
    ),
  );
  // Gilt Line can exchange its own replenishing surplus for garage parts. Preserve its local
  // operating reserve and allow for the entire fuel charge coming from this store.
  const output = mainGood(want.district.kind);
  const canDisplace =
    focus === 'garage' &&
    want.building === 'garage' &&
    (output === 'supplies' || output === 'data' || output === 'power') &&
    want.short[output] === 0;
  const spare = canDisplace
    ? Math.max(
        0,
        Math.floor(toUnits(want.district.warehouse[output])) -
          (output === 'supplies' ? 30 : output === 'power' ? FUEL_RESERVE + Math.ceil(fuel) : 0),
      )
    : 0;
  let room = Math.min(VAN_CARGO, openRoom + spare);
  if (room < 1 && focus !== 'garage') return [];

  const orders: Order[] = [];
  const keep = keepGoods(want);
  let credits = toUnits(player.credits);
  // Only count the city bids known to be available from this hub.
  for (const order of sellStash(s, me, keep)) {
    if (order.type !== 'market.place' || order.hub !== hub) continue;
    const book = s.markets[hub]?.[order.good];
    const qty = Math.min(order.qty, Math.floor(book?.bidDepth ?? 0));
    if (qty < 1) continue;
    orders.push({ ...order, qty });
    credits += (qty * order.price) / 100;
  }
  const cargo: CargoRequest = {};
  const reserve =
    focus === 'garage' || want.building === 'quarters' ? SPECIAL_BUILD_CASH_RESERVE : 20;
  for (const good of GOODS) {
    const need = Math.min(room, Math.ceil(toUnits(want.short[good])));
    if (need < 1) continue;
    const stash = Math.floor(toUnits(player.stash[hub]?.[good] ?? 0));
    const book = s.markets[hub]?.[good];
    const price = book ? civicAsk(book) : 0;
    const qty = price
      ? Math.min(
          need - Math.min(need, stash),
          Math.floor(book?.askDepth ?? 0),
          Math.max(0, Math.floor(((credits - reserve) * 100) / price)),
        )
      : 0;
    if (qty > 0) {
      orders.push({ type: 'market.place', hub, side: 'buy', good, price, qty });
      credits -= (price * qty) / 100;
    }
    const load = Math.min(need, stash + qty);
    if (load > 0) {
      cargo[good] = load;
      room -= load;
    }
  }
  if (Object.keys(cargo).length === 0) {
    return focus === 'garage' || focus === 'lookout' || want.building === 'quarters'
      ? [...orders, { type: 'move', carrierId: van, crewIds: [crew], to: want.district.id }]
      : [];
  }
  const displaced = canDisplace && GOODS.reduce((n, good) => n + (cargo[good] ?? 0), 0) > openRoom;
  return avoidAmbushes(s, me, [
    ...orders,
    {
      type: 'haul',
      carrierId: van,
      crewIds: [crew],
      to: want.district.id,
      cargo,
      ...(displaced ? { makeRoom: output } : {}),
    },
  ]);
}

export type HunterProfile = 'lookout' | 'escort';

/** A lookout's fallback is a short, valuable haul, not a replacement for an existing safe haul. */
function lookoutDetour(
  s: GameState,
  me: Id,
  budget: Budget,
  proposed: Order | undefined,
  busy: readonly Order[],
  ambushes: KnownAmbushes,
): Extract<Order, { type: 'haul' }> | null {
  if (proposed?.type !== 'haul' || !proposed.carrierId) return null;
  const crew = s.crews[proposed.crewIds[0] ?? ''];
  const carrier = s.carriers[proposed.carrierId];
  if (!crew || !('at' in crew.loc) || !carrier) return null;
  const from = crew.loc.at;
  const stock = budget.warehouse[from];
  if (!stock || s.districts[proposed.to]?.kind !== 'hub') return null;
  if (
    busy.some(
      (o) =>
        ('carrierId' in o && o.carrierId === carrier.id) ||
        ('crewIds' in o && o.crewIds?.some((id) => proposed.crewIds.includes(id))),
    )
  )
    return null;
  if (avoidsKnownAmbush(s, from, proposed.to, ambushes)) return null;
  const direct = shortestRoute(s.graph, from, proposed.to);
  const bypass = shortestRouteAvoiding(s.graph, from, proposed.to, ambushes);
  if (!direct || !bypass) return null;
  const directMs = travelMs(direct.lengthM, carrier.kind, wearOf(carrier));
  const bypassMs = travelMs(bypass.lengthM, carrier.kind, wearOf(carrier));
  if (bypassMs - directMs > Math.min(directMs, MS_PER_HOUR / 2)) return null;
  const fuel = fuelFor(carrier.kind, bypass.lengthM);
  const extraFuel = fuel - fuelFor(carrier.kind, direct.lengthM);
  if (extraFuel > toAtoms(1)) return null;
  if (GOODS.some((good) => stock[good] < toAtoms(proposed.cargo[good] ?? 0))) return null;
  const power = Object.values(budget.warehouse).reduce((total, goods) => total + goods.power, 0);
  if (power - toAtoms(proposed.cargo.power ?? 0) < fuel) return null;
  if (proposed.contractId) {
    const contract = s.contracts[proposed.contractId];
    if (
      contract?.status !== 'taken' ||
      contract.taker !== me ||
      s.nowMs + bypassMs >= contract.dueMs
    )
      return null;
  } else {
    const value = GOODS.reduce(
      (sum, good) => sum + referenceValue(s, proposed.to, good, proposed.cargo[good] ?? 0),
      0,
    );
    if (value < toAtoms(120)) return null;
  }
  const order = { ...proposed, avoidAmbushes: true };
  return validateOrder(s, { actorId: me, order }).ok ? order : null;
}

/** Keep a direct safe export unless the same load can reach its intended hub sooner by detour. */
function improvesSafeExport(
  s: GameState,
  bypass: Extract<Order, { type: 'haul' }>,
  ordinary: Order | undefined,
  ambushes: KnownAmbushes,
): boolean {
  if (!ordinary) return true;
  if (
    ordinary.type !== 'haul' ||
    ordinary.carrierId !== bypass.carrierId ||
    ordinary.crewIds[0] !== bypass.crewIds[0] ||
    GOODS.some((good) => ordinary.cargo[good] !== bypass.cargo[good])
  )
    return false;
  const carrier = s.carriers[bypass.carrierId ?? ''];
  const crew = s.crews[bypass.crewIds[0] ?? ''];
  if (!carrier || !crew || !('at' in crew.loc)) return false;
  const quicker = shortestRouteAvoiding(s.graph, crew.loc.at, bypass.to, ambushes);
  const straight = shortestRoute(s.graph, crew.loc.at, ordinary.to);
  if (!quicker || !straight) return false;
  const leg = (distance: number): number => travelMs(distance, carrier.kind, wearOf(carrier));
  return leg(straight.lengthM) - leg(quicker.lengthM) >= MS_PER_HOUR / 6;
}

/**
 * Watches the streets: a Watchtower in every district (raiders skip streets under a rival tower
 * they can see), escorted jobs with two crews in the van, and it holds hauls back while its own
 * sight shows an ambush on the route. It never starts a siege or ambush.
 */
function hunterTurn(
  s: GameState,
  me: Id,
  profile?: HunterProfile,
  ambushes?: KnownAmbushes,
): Order[] {
  const budget = budgetFor(s, me);
  const want = nextWant(s, me, HUNTER_BUILDINGS);
  const keep = keepGoods(want);
  const orders = [
    ...economy(s, me, budget, 6, HUNTER_BUILDINGS),
    ...settleOrders(s, me, budget, SETTLE_RESERVE, 1),
    ...stageGoods(s, me, want),
  ];
  const safe = (order: Order): boolean => {
    if (!ambushes || (order.type !== 'haul' && order.type !== 'move')) return true;
    if (order.type === 'haul' && order.avoidAmbushes) return true;
    const crew = s.crews[order.crewIds[0] ?? ''];
    return !!crew && 'at' in crew.loc && avoidsKnownAmbush(s, crew.loc.at, order.to, ambushes);
  };
  const fetch = fetchOrders(s, me, keep).filter(safe);
  const contractPlan: ContractPlan = {
    maxQty: VAN_CARGO,
    tripPercent: 60,
    prefer: profile === 'escort' ? 'total' : profile === 'lookout' ? 'near' : 'pay',
    escort: true,
    ...(ambushes ? { ambushes, validateTake: true } : {}),
  };
  const jobs = fetch.length > 0 ? [] : contractOrders(s, me, budget, contractPlan);
  const canDetour = profile === 'lookout' && ambushes?.length && fetch.length === 0;
  if (canDetour && jobs.length === 0) {
    const blocked = contractOrders(s, me, budget, { ...contractPlan, ambushes: [] })[0];
    if (blocked?.type === 'haul' && blocked.contractId) {
      const bypass = lookoutDetour(s, me, budget, blocked, orders, ambushes);
      if (bypass) jobs.push(bypass);
    }
  }
  const exports =
    jobs.length > 0 || fetch.length > 0
      ? []
      : haulToHub(s, me, keep, true, ambushes, profile === 'escort');
  if (canDetour && jobs.length === 0) {
    const blocked = haulToHub(s, me, keep, true)[0];
    const bypass = lookoutDetour(s, me, budget, blocked, orders, ambushes);
    if (bypass && improvesSafeExport(s, bypass, exports[0], ambushes))
      exports.splice(0, exports.length, bypass);
  }
  orders.push(
    ...sellStash(s, me, keep),
    ...jobs,
    ...runnerOrders(s, me, budget, MERCHANT_RUNNER_SPARE),
    ...fetch,
    ...exports,
    ...resupply(s, me, budget, want),
    ...shopOrders(
      s,
      me,
      budget,
      want,
      profile === 'lookout' && want?.building === 'watchtower'
        ? LOOKOUT_TOWER_RESERVE
        : HUNTER_SHOP_RESERVE,
    ),
    ...holdOrders(s, me),
  );
  return avoidAmbushes(s, me, orders.filter(safe)).map((order) => {
    if (profile !== 'escort' || order.type !== 'haul' || order.crewIds.length < 2) return order;
    const roundTrip = { ...order, returnHome: true };
    return validateOrder(s, { actorId: me, order: roundTrip }).ok ? roundTrip : order;
  });
}

export const hunter: Bot = (s, me) => hunterTurn(s, me);

/**
 * One street job per check-in, taken last so every other plan keeps its crews. A bot takes the
 * first offer that the normal order check accepts, with the van when one is idle at the
 * same district, and never uses a crew or carrier another order of this turn already names.
 */
export function streetJobOrders(
  s: GameState,
  me: Id,
  taken: Order[],
  preferRunner = false,
): Order[] {
  const player = s.players[me];
  if (!player || player.jobs.length === 0) return [];
  const used = new Set<Id>();
  for (const o of taken) {
    if ('crewIds' in o) for (const id of o.crewIds) used.add(id);
    if ('carrierId' in o && o.carrierId) used.add(o.carrierId);
  }
  for (const base of mine(s, me)) {
    if (base.kind === 'hub') continue;
    const crew = idleCrews(s, base.id, me).find((c) => !used.has(c.id));
    if (!crew) continue;
    const van = vanAt(s, base.id, me);
    const carriers = van && !used.has(van) ? [van, null] : [null];
    const runner = preferRunner ? carrierAt(s, base.id, me, 'runner') : null;
    if (runner && !used.has(runner)) carriers.unshift(runner);
    for (const job of player.jobs) {
      for (const carrierId of carriers) {
        const order: Order = { type: 'job.take', jobId: job.id, crewId: crew.id, carrierId };
        if (validateOrder(s, { actorId: me, order }).ok) return [order];
      }
    }
  }
  return [];
}

/**
 * "Break it up": once per check-in a bot may send its free crews at an ambush it can see, when the
 * fogged estimate says it is likely to win. `nearOwn` limits it to ambushes on a street with an end
 * at one of its own districts (the Turtle defends its doorstep and does not go looking). Taken after
 * every other plan so it only uses crews nothing else wanted.
 */
export function clearOrders(s: GameState, me: Id, taken: Order[], nearOwn: boolean): Order[] {
  const used = new Set<Id>();
  for (const o of taken) {
    if ('crewIds' in o) for (const id of o.crewIds) used.add(id);
    if ('carrierId' in o && o.carrierId) used.add(o.carrierId);
  }
  const going = new Set(
    Object.values(s.movements)
      .filter((m) => m.kind === 'clear' && m.owner === me)
      .map((m) => m.clear?.ambushId),
  );
  const owned = new Set(mine(s, me).map((d) => d.id));
  for (const id of Object.keys(s.movements).sort()) {
    const m = s.movements[id] as Movement;
    const r = m.raid;
    if (going.has(id) || !r || !visibleAmbush(s, me, id)) continue;
    if (nearOwn && !owned.has(r.a) && !owned.has(r.b)) continue;
    const pick = pickClearCrews(s, me, r, used);
    if (!pick) continue;
    const range = strengthRange(m.crewIds.reduce((n, c) => n + (s.crews[c]?.strength ?? 0), 0));
    if (estimateClear(pick.strength, { strength: range }).label === 'risky') continue;
    const order: Order = {
      type: 'ambush.clear',
      ambushId: id,
      crewIds: pick.crewIds,
      carrierId: pick.carrierId,
    };
    if (validateOrder(s, { actorId: me, order }).ok) return [order];
  }
  return [];
}

/**
 * Keeps a bot in fuel: when the home warehouse runs low on power and none waits in a hub stash,
 * a load is bought at the nearest hub (fetched like any other shopping). Orders that would still
 * be refused for lack of fuel are dropped, so a bot never proposes a trip it cannot pay for.
 */
export function fuelOrders(s: GameState, me: Id, taken: Order[]): Order[] {
  const player = s.players[me];
  const home = mine(s, me)[0];
  if (!player || !home || FUEL_RESERVE === 0) return [];
  const pool = mine(s, me).reduce((n, d) => n + toUnits(d.warehouse.power), 0);
  if (pool >= FUEL_RESERVE) return [];
  if (Object.values(player.stash).some((st) => toUnits(st.power) >= 1)) return [];
  if (taken.some((o) => o.type === 'market.place' && o.good === 'power')) return [];
  const hub = cheapestHubFor(s, home.id, 'power');
  const book = hub && s.markets[hub.id]?.power;
  if (!hub || !book) return [];
  const price = civicAsk(book);
  // Buys a full load when it can, else whatever the credits stretch to (a broke bot still moves).
  const afford = Math.floor((toUnits(player.credits) * 100) / price);
  const qty = Math.min(FUEL_BUY, Math.floor(book.askDepth), afford);
  if (qty < 1) return [];
  return [{ type: 'market.place', hub: hub.id, side: 'buy', good: 'power', price, qty }];
}

/** Credits that keep a van's return trip from `hub` fuelled (a little over what it costs). */
function fuelCredits(s: GameState, homeId: Id, hubId: Id): number {
  const book = s.markets[hubId]?.power;
  if (!book) return 0;
  return (fuelUnitsFor('van', length(s, hubId, homeId)) + 1) * (civicAsk(book) / 100) + 5;
}

const withFuel =
  (bot: Bot): Bot =>
  (s, me) => {
    const orders = bot(s, me);
    const all = [...orders, ...fuelOrders(s, me, orders)];
    const out: Order[] = [];
    for (const o of all) {
      const r = validateOrder(s, { actorId: me, order: o, atMs: s.nowMs });
      if (r.ok || r.error !== 'no_fuel') out.push(o);
      else if (o.type === 'move' && o.carrierId !== null) {
        // Out of fuel everywhere: the crew walks (burning none).
        const foot: Order = { ...o, carrierId: null };
        if (validateOrder(s, { actorId: me, order: foot, atMs: s.nowMs }).ok) out.push(foot);
      } else if (o.type === 'haul' && o.carrierId !== null && !o.contractId) {
        // Carry what a crew on foot can (sim-spec, "Fuel"), a few units at a time.
        let room = balance.carriers.foot.cargo;
        const cargo: CargoRequest = {};
        for (const g of GOODS) {
          const qty = Math.min(room, o.cargo[g] ?? 0);
          if (qty >= 1) {
            cargo[g] = qty;
            room -= qty;
          }
        }
        const foot: Order = { ...o, carrierId: null, cargo };
        if (validateOrder(s, { actorId: me, order: foot, atMs: s.nowMs }).ok) out.push(foot);
      }
    }
    return out;
  };

const withJobs =
  (bot: Bot, clears?: 'any' | 'near'): Bot =>
  (s, me) => {
    const orders = bot(s, me);
    const jobs = streetJobOrders(s, me, orders);
    const all = [...orders, ...jobs];
    return clears ? [...all, ...clearOrders(s, me, all, clears === 'near')] : all;
  };

/** A patrol knows exactly the edge, expiry and estimated strength the player view reports. */
function patrolClear(
  s: GameState,
  me: Id,
  ambushes: readonly SeenAmbushView[],
): Extract<Order, { type: 'ambush.clear' }> | null {
  if (Object.values(s.movements).some((m) => m.owner === me && m.kind === 'clear')) return null;
  const holdings = mine(s, me);
  const power = holdings.reduce((total, d) => total + d.warehouse.power, 0);
  const candidates = holdings.flatMap((base) => {
    if (s.sieges[base.id]) return [];
    const van = vanAt(s, base.id, me);
    if (!van) return [];
    const crews = idleCrews(s, base.id, me)
      .filter((crew) => crew.strength >= 8)
      .sort((a, b) => b.strength - a.strength || a.id.localeCompare(b.id))
      .slice(0, 2);
    if (crews.length < 2) return [];
    const strength = crews.reduce((total, crew) => total + crew.strength, 0);
    return ambushes.flatMap((ambush) => {
      if (ambush.owner === me || estimateClear(strength, ambush).label === 'risky') return [];
      const distance = Math.min(...ambush.edge.map((end) => length(s, base.id, end)));
      if (!Number.isFinite(distance) || fuelFor('van', distance) > power) return [];
      const eta = travelMs(distance, 'van', s.carriers[van]?.wear);
      if (s.nowMs + eta >= ambush.untilMs) return [];
      const order: Extract<Order, { type: 'ambush.clear' }> = {
        type: 'ambush.clear',
        ambushId: ambush.id,
        crewIds: crews.map((crew) => crew.id),
        carrierId: van,
      };
      // The fogged state does not fabricate opposing movements. The live engine validates sight
      // and the ambush itself when the order is submitted.
      return [{ order, eta, baseId: base.id }];
    });
  });
  return (
    candidates.sort(
      (a, b) =>
        a.eta - b.eta ||
        a.baseId.localeCompare(b.baseId) ||
        a.order.ambushId.localeCompare(b.order.ambushId),
    )[0]?.order ?? null
  );
}

export const BOTS: Record<BotKind, Bot> = {
  raider: withFuel(withJobs(raider)),
  turtle: withFuel(withJobs(turtle, 'near')),
  merchant: withFuel(withJobs(merchant)),
  hunter: withFuel(withJobs(hunter, 'any')),
};

/** Named live raiders keep the same fuel and street-job handling as the baseline role. */
export function namedRaider(
  s: GameState,
  me: Id,
  profile: RaiderProfile,
  visibleDefenders: ReadonlyMap<Id, number>,
): Order[] {
  return withFuel(
    withJobs((state, actor) => raiderTurn(state, actor, { profile, visibleDefenders })),
  )(s, me);
}

/** Lookouts keep operations inside known safe corridors; patrols take credible clear opportunities. */
export function namedHunter(
  s: GameState,
  me: Id,
  profile: HunterProfile,
  visibleAmbushes: readonly SeenAmbushView[],
): Order[] {
  if (profile === 'escort') {
    const clear = patrolClear(s, me, visibleAmbushes);
    if (clear) return [clear];
  }
  const edges = (
    profile === 'lookout'
      ? visibleAmbushes.filter((ambush) => ambush.owner !== me && ambush.untilMs > s.nowMs)
      : visibleAmbushes
  ).map((ambush) => ambush.edge);
  return withFuel(withJobs((view, actor) => hunterTurn(view, actor, profile, edges)))(s, me);
}

/** Iron Orchard's local Quarters recruit shares the normal turtle economy and jobs. */
export const garrisonTurtle = withFuel(withJobs((s, me) => turtleTurn(s, me, true), 'near'));

/** Named merchants share the standard economy and normal order validation. */
export function namedMerchant(
  s: GameState,
  me: Id,
  profile: MerchantProfile,
  ambushes: KnownAmbushes,
): Order[] {
  return withFuel((state, actor) => {
    const orders = reserveReturnPower(state, merchantTurn(state, actor, profile, ambushes));
    return [...orders, ...streetJobOrders(state, actor, orders, profile === 'courier')];
  })(s, me);
}
