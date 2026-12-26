/** Serializable simulation state, orders and events. Everything here is JSON-safe. */

export type Id = string;
export type Owner = Id | 'neutral';

export const GOODS = ['parts', 'power', 'data', 'supplies'] as const;
export type Good = (typeof GOODS)[number];
/** Goods counts in atoms (see `ATOMS_PER_UNIT`). */
export type Goods = Record<Good, number>;

export interface SellOnArrival {
  good: Good;
  /** Minimum sale price in centi-credits per whole unit. */
  minPrice: number;
}

export interface HubCollection {
  good: Good;
  /** Maximum whole units to collect from the owner's stash on arrival. */
  qty: number;
  makeRoom?: Good;
}

export type AutoSaleReport = SellOnArrival & { qty: number } & (
    | { status: 'placed'; orderId: Id; remaining: number }
    | { status: 'skipped'; reason: 'no_whole_goods' | 'market_unavailable' | OrderError }
  );

export const DISTRICT_KINDS = [
  'docks',
  'grid',
  'archive',
  'farms',
  'stacks',
  'residential',
  'hub',
] as const;
export type DistrictKind = (typeof DISTRICT_KINDS)[number];

export const BUILDING_TYPES = [
  'workshop',
  'depot',
  'walls',
  'watchtower',
  'garage',
  'quarters',
] as const;
export type BuildingType = (typeof BUILDING_TYPES)[number];

export const PURCHASABLE_CARRIER_KINDS = [
  'runner',
  'lockbox',
  'mule',
  'crewbus',
  'lookout',
] as const;
export type PurchasableCarrierKind = (typeof PURCHASABLE_CARRIER_KINDS)[number];
export const CARRIER_KINDS = ['foot', 'van', 'hauler', ...PURCHASABLE_CARRIER_KINDS] as const;
export type CarrierKind = (typeof CARRIER_KINDS)[number];

export type Stance = 'hold' | 'pullback';
export interface ScoutIntel {
  wallsLevel: number;
  stance: Stance;
  untilMs: number;
}
export type FrontierState = 'open' | 'surveying' | 'built';

export type RngState = [number, number, number, number];

export interface Pos {
  x: number;
  y: number;
}

export interface GraphNode {
  id: Id;
  type: 'district' | 'junction';
  pos: Pos;
}

export interface Edge {
  a: Id;
  b: Id;
  /** Street length in metres. */
  lengthM: number;
}

export interface Graph {
  nodes: Record<Id, GraphNode>;
  edges: Edge[];
}

export interface Building {
  type: BuildingType;
  level: number;
}

export interface Construction {
  building: BuildingType;
  /** The level this job will bring the building to. */
  level: number;
  completesAtMs: number;
}

export interface District {
  id: Id;
  name: string;
  kind: DistrictKind;
  pos: Pos;
  owner: Owner;
  /** Crews of the owner currently stationed here. */
  garrison: Id[];
  stance: Stance;
  buildings: Building[];
  slots: number;
  /** Goods in atoms. Capacity is derived: `warehouseCapacity`. */
  warehouse: Goods;
  /** Cost basis of `warehouse`: per good, atoms times centi-credits per unit (see `cost.ts`). */
  warehouseValue: Goods;
  /** The hub this district is priced against (street-nearest; refreshed hourly). */
  nearHub?: Id;
  protectedUntilMs?: number;
  frontier: FrontierState;
  /** Set while a settler holds this open plot and the settle timer runs (task 54). */
  settling?: Settling;
  construction: Construction | null;
  /** True while output is being lost to a full warehouse. */
  overflowing: boolean;
  /** Atoms lost since the overflow began. */
  wasted: number;
}

/** A settler's claim on an open plot: when `completesAtMs` passes unbroken, the plot becomes theirs. */
export interface Settling {
  owner: Id;
  crewIds: Id[];
  startedMs: number;
  completesAtMs: number;
}

/** One standby reserve, held in place until the first hostile siege starts at its target. */
export interface ReservePlan {
  from: Id;
  target: Id;
  crewId: Id;
  carrierId: Id | null;
}

export interface Player {
  id: Id;
  /** Credits in atoms. */
  credits: number;
  /** Goods the player holds at each hub, by hub id. */
  stash: Record<Id, Goods>;
  /** Cost basis of `stash`, per hub (see `cost.ts`). */
  stashValue: Record<Id, Goods>;
  /** Season score in district-milliseconds: 1 point = `MS_PER_HOUR` of one owned district. */
  score: number;
  /** Part of `score` that came from trade, in district-milliseconds. */
  tradeMs: number;
  /** Season day (0-based) the daily trade counter below belongs to. */
  tradeDay: number;
  /** Trade score earned on `tradeDay`, in district-milliseconds (capped per day). */
  tradeDayMs: number;
  /** Part of `score` that came from completed contracts, in district-milliseconds. */
  contractMs: number;
  /** Season day (0-based) the daily contract counter below belongs to. */
  contractDay: number;
  /** Contract score earned on `contractDay`, in district-milliseconds (capped per day). */
  contractDayMs: number;
  /** Newcomer rush: builds and settles run faster until this time (0 for none). */
  rushUntilMs: number;
  /** Street jobs on offer (at most `balance.jobs.cap`). */
  jobs: JobOffer[];
  /** When the next job offer arrives (0 while the list is full). */
  jobNextMs: number;
  reserve?: ReservePlan;
}

export type JobKind = 'courier' | 'salvage' | 'patrol';

/** A quick street errand on a player's personal list. */
export interface JobOffer {
  id: Id;
  kind: JobKind;
  /** Base duration in minutes (a carrier shortens it). */
  minutes: number;
  /** Courier only: the good and whole units to carry. */
  good?: Good;
  qty?: number;
  /** Credits paid, in atoms. */
  creditsAtoms: number;
  /** Salvage only: parts paid, in atoms. */
  partsAtoms?: number;
  /** Picks the hub or the street deterministically at take time. */
  pick: number;
}

export type UnitLocation = { at: Id } | { movement: Id };

export const CREW_KIT_PATTERNS = ['breach', 'bulwark'] as const;
export const CREW_KIT_TIERS = [1, 2] as const;
export type CrewKitPattern = (typeof CREW_KIT_PATTERNS)[number];
export type CrewKitTier = (typeof CREW_KIT_TIERS)[number];
export interface CrewKit {
  pattern: CrewKitPattern;
  tier: CrewKitTier;
}

export interface Crew {
  id: Id;
  owner: Id;
  strength: number;
  loc: UnitLocation;
  /** The crew cannot act before this time (recruiting). */
  readyAtMs: number;
  /** Permanent combat kit. Absent means none, including in existing saves. */
  kit?: CrewKit;
}

export interface Carrier {
  id: Id;
  owner: Id;
  kind: Exclude<CarrierKind, 'foot'>;
  loc: UnitLocation;
  /** Road wear, an integer 0 to 100. Absent means 0 (so older snapshots need no upgrade). See `wear.ts`. */
  wear?: number;
}

export type MovementKind =
  | 'move'
  | 'haul'
  | 'scout'
  | 'siege'
  | 'reinforce'
  | 'settle'
  /** Crews walking to a street edge to lie in wait (raids, M2). */
  | 'raid'
  /** A street job (salvage or patrol) in progress; couriers use a `haul` with a `job`. */
  | 'job'
  /** Crews walking to a street edge to break up an enemy ambush they can see (`ambush.clear`). */
  | 'clear'
  /** Crews lying in wait on a street edge. Persistent; the crews are inside it. */
  | 'ambush'
  /** Raiders walking home with the loot. */
  | 'return';

/** The bookkeeping of a raid, carried by its `raid`, `ambush` and `return` movements. */
export interface RaidInfo {
  /** The two ends of the ambushed street (sorted by id). */
  a: Id;
  b: Id;
  /** The end the raiders walk to and wait beside. */
  near: Id;
  /** Where the crews came from and walk back to. */
  home: Id;
  /** How long the ambush lasts once the crews arrive. */
  windowMs: number;
  /** When the ambush ends (0 until the crews have arrived). */
  untilMs: number;
  /** Convoys already hit by this ambush; each is hit at most once. */
  struck: Id[];
}

/** The bookkeeping of a `clear` movement: the ambush it is marching on and where it goes home to. */
export interface ClearInfo {
  /** The ambush movement being attacked (its id outlives the ambush: it turns into a `return`). */
  ambushId: Id;
  /** The two ends of the ambushed street (sorted by id). */
  a: Id;
  b: Id;
  /** The end the crews walk to. */
  near: Id;
  /** Where the crews came from and walk back to. */
  home: Id;
}

/** Server-only contingency route prevalidated at settlement dispatch. */
export interface SettlementFallback {
  target: Id;
  route: Id[];
  lengthM: number;
}

export type RecoveryReturn = 'vehicle' | 'foot';

/** A group of units travelling together along a route. */
export interface Movement {
  id: Id;
  owner: Id;
  kind: MovementKind;
  /** `null` means on foot. */
  carrierId: Id | null;
  carrierKind: CarrierKind;
  crewIds: Id[];
  cargo: Goods;
  /** Cost basis of `cargo` (see `cost.ts`). */
  value: Goods;
  /** Power atoms burned as fuel at departure (0 for crews on foot). */
  fuel?: number;
  route: Id[];
  lengthM: number;
  from: Id;
  /** Where the movement is heading; becomes `from` after a recall. */
  to: Id;
  departMs: number;
  arriveMs: number;
  recalledAtMs?: number;
  /** Fraction of the route covered when it was recalled. */
  recallFraction?: number;
  /** Raids only: the ambush this movement belongs to. */
  raid?: RaidInfo;
  /** Clears only: the ambush this movement is marching on. */
  clear?: ClearInfo;
  /** Hauls only: the cargo it set out with, in atoms (for conservation checks and reports). */
  sent?: number;
  /** Hauls only: the contract this haul delivers to (contracts board, M2). */
  contractId?: Id;
  /** Hauls opting in at dispatch only: return once from the hub to the originating district. */
  returnHome?: true;
  /** An optional one-shot market listing funded only by the whole units this haul lands. */
  sellOnArrival?: SellOnArrival;
  /** The haul opted in to a route avoiding enemy ambushes spotted when it departed. */
  avoidAmbushes?: true;
  /** Inbound haul only. The selected other good can be discarded for the delivered cargo. */
  makeRoom?: Good;
  /** The empty outbound leg of a personal hub-stash pickup. */
  hubCollection?: HubCollection;
  /** Internal bot-only provenance. Not a public order option. */
  botSupplyTrip?: true;
  /** Prepaid fuel cost basis to add to any goods picked up at the hub. */
  collectionFuelValue?: number;
  /** The one-shot, prepaid, empty move back after a haul, with no further follow-up. */
  emptyReturn?: true;
  /** The one-shot prepaid fallback for a settlement's primary leg. */
  settlementFallback?: SettlementFallback;
  /** Redirected settlement leg. No further fallback or recall is possible. */
  fallbackLeg?: true;
  /** Vehicle sought by a pickup leg, retained internally on its return for the report. */
  recoveryCarrierId?: Id;
  /** The return of an attempted vehicle pickup. */
  recoveryReturn?: RecoveryReturn;
  /** Street jobs only: the errand being run. */
  job?: JobOffer;
}

export type QueuedEvent = { at: number; seq: number } & (
  | { kind: 'arrive'; movementId: Id }
  | { kind: 'build.done'; districtId: Id }
  | { kind: 'production.full'; districtId: Id }
  | { kind: 'siege.check'; districtId: Id }
  | { kind: 'score.tick' }
  | { kind: 'market.tick' }
  | { kind: 'shortage.check' }
  | { kind: 'upkeep.day' }
  | { kind: 'shortage.end'; hub: Id; good: Good }
  | { kind: 'frontier.survey'; districtId: Id }
  | { kind: 'settle.done'; districtId: Id }
  | { kind: 'raid.end'; movementId: Id }
  | { kind: 'raid.strike'; movementId: Id; targetId: Id }
  | { kind: 'contract.civic' }
  | { kind: 'contract.due'; contractId: Id }
  | { kind: 'job.refill'; playerId: Id }
  | { kind: 'rush.end'; playerId: Id }
  | { kind: 'crew.mend'; crewId: Id }
  | { kind: 'carrier.repair'; carrierId: Id }
);
export type QueuedKind = QueuedEvent['kind'];

/** How a siege bar moves between events. Inputs are small integers; see `siege.ts`. */
export type SiegeRate =
  | {
      mode: 'up';
      /** Attacking strength, scaled by 10000 so it compares directly with `d`. */
      a: number;
      /** Defence: (garrison + militia) x walls percent x stance percent. */
      d: number;
      /** Capture-rate percent (100, or 110 against the leader). */
      bonus: number;
    }
  | { mode: 'down' };

/** The single capture bar of a district. Progress is lazy: it is exact at `sinceMs` and the rate holds after. */
export interface Siege {
  districtId: Id;
  attacker: Id;
  /** Attacking crews present at the district. */
  crewIds: Id[];
  /** Bar progress in `PROGRESS_SCALE` units, valid at `sinceMs`. */
  progress: number;
  sinceMs: number;
  rate: SiegeRate;
  /** Highest 10% step already reported (0 to 9). */
  milestone: number;
  /** Next attrition round, or `null` while no attackers are present. */
  roundAtMs: number | null;
  startedMs: number;
  stats: { attackerStart: number; attackerLost: number; defenderLost: number; rounds: number };
}

export type Side = 'buy' | 'sell';

/** A resting player order. Price is in centi-credits per unit; quantity in whole units. */
export interface MarketOrder {
  id: Id;
  owner: Id;
  hub: Id;
  good: Good;
  side: Side;
  price: number;
  /** Units still open. The escrow for them is held by the order. */
  qty: number;
  /** Sell orders: cost basis of the escrowed goods (see `cost.ts`); 0 for buys. */
  value: number;
  /** Placement number; breaks price ties (earlier first). */
  seq: number;
}

/** One order book: one hub, one good. The civic traders are virtual and described by `refCents`. */
export interface Book {
  /** Bids, best (highest price) first, then oldest first. */
  bids: MarketOrder[];
  /** Asks, best (lowest price) first, then oldest first. */
  asks: MarketOrder[];
  /** Civic reference price in centi-credits; the civic bid and ask sit either side of it. */
  refCents: number;
  /** Units the civic traders will still buy / sell. Refilled hourly. */
  bidDepth: number;
  askDepth: number;
  /** Price of the latest fill, or `null`. */
  lastCents: number | null;
  /** The hub's own long-run price for this good (delivered cost, see `regional.ts`). */
  baseCents: number;
  /** Why the base is what it is: the parts that add up to `baseCents`. */
  why: BaseWhy;
}

/** The parts of a hub's base price for one good, in centi-credits per unit. */
export interface BaseWhy {
  /** The nearest producing district the cheapest supply comes from, or `null`. */
  from: Id | null;
  /** Street distance from that district to the hub, in metres. */
  distM: number;
  /** The good's global base price. */
  global: number;
  /** Added for the haul from `from`. */
  transport: number;
  /** Added because nearby neutral districts consume the good. */
  demand: number;
  /** Added for recent raids on the streets of that haul. */
  raid: number;
  /** Added while the hub is short of the good (see `shortage.ts`); 0 otherwise. */
  shortage: number;
}

/**
 * A delivery job on a hub's board (contracts board, M2). Only live contracts are kept: a contract
 * that is done, failed, expired or cancelled is removed and reported as an event.
 */
export interface Contract {
  id: Id;
  /** The hub the goods must be delivered to; it is also the board the contract sits on. */
  hub: Id;
  good: Good;
  /** Whole units wanted. */
  qty: number;
  /** Credits in atoms, paid pro rata as goods arrive. For a player poster they are held in escrow. */
  reward: number;
  /** Who posted it: a player, or `civic` (the city pays, and consumes the goods). */
  poster: Id | 'civic';
  /** Hours the taker has to deliver, counted from the moment of taking. */
  hours: number;
  postedMs: number;
  /** An offer nobody has taken lapses at this time. */
  offerEndsMs: number;
  status: 'open' | 'taken';
  taker: Id | null;
  takenMs: number;
  /** The delivery deadline (0 until taken). */
  dueMs: number;
  /** The taker's deposit in atoms, held until the contract ends. */
  deposit: number;
  /** Goods delivered so far in atoms. */
  delivered: number;
  /** Credits paid out so far in atoms. */
  paid: number;
  /** A newcomer's starter contract: only this player may take it, and it does not count toward the board caps. */
  reservedFor?: Id;
  /** Overrides `hours` as the delivery window, in ms (starter contracts only). */
  windowMs?: number;
  /** 2 on the one repeat offer of a failed or lapsed starter contract; absent on the first. */
  starterOffer?: number;
}

export interface Season {
  startMs: number;
  endMs: number;
  /** The last 48 hours begin here. */
  finaleStartMs: number;
  /** True once the finale has begun (updated hourly). New players cannot join. */
  finale: boolean;
  /** Strict score leader as of the last hourly tick, else `null`. */
  leaderId: Id | null;
  /** Players below the median score as of the last hourly tick. */
  belowMedian: Id[];
}

export interface WorldMeta {
  cols: number;
  rows: number;
  /** Rows at `y >= soundY` are water (the Sound bounds the south). */
  soundY: number;
}

export interface Counters {
  crew: number;
  carrier: number;
  movement: number;
  event: number;
  seq: number;
  /** Last market order number issued. */
  order: number;
  /** Last contract number issued. */
  contract: number;
  /** Last street job number issued. */
  job: number;
}

export interface GameState {
  version: 1;
  seed: number;
  /** Game time in integer milliseconds. */
  nowMs: number;
  rng: RngState;
  counters: Counters;
  world: WorldMeta;
  graph: Graph;
  districts: Record<Id, District>;
  players: Record<Id, Player>;
  crews: Record<Id, Crew>;
  carriers: Record<Id, Carrier>;
  movements: Record<Id, Movement>;
  /** `${playerId}|${districtId}` to the time their scout or patrol sight ends. */
  reveals: Record<string, number>;
  /** `${playerId}|${districtId}` to the expiry of precise intelligence from an actual scout. */
  scoutReveals?: Record<string, number>;
  /** Capture bars by district id. */
  sieges: Record<Id, Siege>;
  season: Season;
  /** Order books by hub id, then good. */
  markets: Record<Id, Record<Good, Book>>;
  /** Recent raid activity per street (`a|b`, a < b): ambushes set and convoys hit; decays hourly. */
  heat: Record<string, number>;
  /** Live contracts by id (open offers and taken jobs). */
  contracts: Record<Id, Contract>;
  /** What each player last saw of each district's owner (fog memory). */
  memory: Record<Id, Record<Id, Owner>>;
  /** Hubs that are short of a good right now (see `shortage.ts`). */
  shortages: Shortage[];
  /** Credits that left the game, in atoms (see `sink.ts`). */
  sink: { feesAtoms: number; upkeepAtoms: number; levyAtoms: number };
  /** Pending scheduled events, sorted by (at, seq). */
  queue: QueuedEvent[];
}

/** A hub that is short of one good for a while: its price reference is up and the city bids deep. */
export interface Shortage {
  hub: Id;
  good: Good;
  startMs: number;
  endMs: number;
}

// ---------------------------------------------------------------- orders

export type CargoRequest = Partial<Record<Good, number>>;

export type Order =
  | { type: 'move'; carrierId: Id | null; crewIds: Id[]; to: Id }
  | {
      type: 'haul';
      carrierId: Id | null;
      crewIds: Id[];
      to: Id;
      cargo: CargoRequest;
      /** Deliver this haul to a contract you have taken (`to` must be its hub). */
      contractId?: Id;
      /** Take the open contract and depart with its exact cargo as a single order. */
      acceptContract?: true;
      /** For an owned district to hub haul, prepay one empty return trip on arrival. */
      returnHome?: boolean;
      /** Try to sell this cargo good once when an ordinary warehouse-to-hub haul lands. */
      sellOnArrival?: SellOnArrival;
      /** Plan around currently visible enemy ambush streets at dispatch. */
      avoidAmbushes?: boolean;
      makeRoom?: Good;
      /** Internal scheduling provenance for a named bot's outbound supply trip. */
      botSupplyTrip?: true;
    }
  | { type: 'build'; districtId: Id; building: BuildingType }
  | ({
      type: 'haul.fetch';
      hub: Id;
      crewId: Id;
      carrierId: Id | null;
      avoidAmbushes?: true;
    } & HubCollection)
  | { type: 'siege'; carrierId: Id | null; crewIds: Id[]; target: Id }
  | { type: 'reinforce'; carrierId: Id | null; crewIds: Id[]; to: Id }
  | { type: 'settle'; carrierId: Id | null; crewIds: Id[]; target: Id; fallbackTarget?: Id }
  | { type: 'raid'; carrierId: Id | null; crewIds: Id[]; a: Id; b: Id; hours: number }
  /**
   * Send crews to break up an enemy ambush you can see (in your `view.ambushes`). Without `crewIds`
   * the sim picks the strongest free crews at your nearest district, with an idle van there unless
   * `carrierId` says otherwise (`null` is on foot). See sim-spec, "Break it up".
   */
  | { type: 'ambush.clear'; ambushId: Id; crewIds?: Id[]; carrierId?: Id | null }
  | { type: 'scout'; crewId: Id; carrierId: Id | null; target: Id }
  | { type: 'stance'; districtId: Id; stance: Stance }
  | { type: 'recall'; movementId: Id }
  | { type: 'recruit'; districtId: Id }
  /** Buy or upgrade a crew's kit while it is ready and garrisoned at its Workshop. */
  | ({ type: 'crew.equip'; districtId: Id; crewId: Id } & CrewKit)
  /** Buy a carrier with credits at an owned district. Specialists require a Garage. */
  | { type: 'carrier.buy'; districtId: Id; kind: PurchasableCarrierKind }
  | { type: 'carrier.recover'; carrierId: Id; crewId: Id }
  | { type: 'reserve.plan'; target: Id; crewId: Id; carrierId: Id | null }
  | { type: 'reserve.cancel' }
  | { type: 'market.place'; hub: Id; side: Side; good: Good; price: number; qty: number }
  | { type: 'market.cancel'; orderId: Id }
  /** Post a delivery job at a hub, escrowing `reward` whole credits. */
  | { type: 'contract.post'; hub: Id; good: Good; qty: number; reward: number; hours: number }
  | { type: 'contract.take'; contractId: Id }
  /** Withdraw your own contract while nobody has taken it. */
  | { type: 'contract.cancel'; contractId: Id }
  /** Take a street job from your list with a crew (and perhaps a carrier). */
  | { type: 'job.take'; jobId: Id; crewId: Id; carrierId?: Id | null };

export type OrderType = Order['type'];

export interface Input {
  actorId: Id;
  order: Order;
  /**
   * Game time to apply the order. Defaults to the state's current time; times
   * in the past are clamped to it. Inputs later than `toMs` are ignored by
   * that `step` call.
   */
  atMs?: number;
}

export const ORDER_ERRORS = [
  'unknown_actor',
  'unknown_crew',
  'unknown_carrier',
  'unknown_district',
  'unknown_movement',
  'not_owner',
  'crew_not_ready',
  'crew_busy',
  'carrier_busy',
  'carrier_locked',
  'not_colocated',
  'no_crew',
  'too_many_crews',
  'duplicate_unit',
  'invalid_target',
  'no_route',
  'empty_cargo',
  'bad_quantity',
  'over_capacity',
  'insufficient_goods',
  'insufficient_credits',
  'slot_unavailable',
  'max_level',
  'already_building',
  'already_recalled',
  'protected',
  'unknown_good',
  'bad_price',
  'unknown_order',
  'too_many_orders',
  'not_open_plot',
  'already_settling',
  'bad_edge',
  'bad_window',
  'too_many_raids',
  'protected_no_raid',
  'unknown_contract',
  'contract_taken',
  'contract_closed',
  'not_taker',
  'own_contract',
  'board_full',
  'too_many_contracts',
  'bad_reward',
  'wrong_cargo',
  'too_many_carriers',
  'garage_required',
  'crew_not_garrisoned',
  'district_besieged',
  'workshop_level_required',
  'kit_pattern_locked',
  'kit_tier_sequence',
  'unknown_job',
  'reserved_contract',
  'no_fuel',
  'return_home_unavailable',
  'delivery_space_unavailable',
  'hub_collection_unavailable',
  'auto_sale_unavailable',
  'invalid_fallback',
  'fallback_committed',
  'recovery_pending',
  'no_clear_route',
  'no_reserve',
  'contract_too_late',
] as const;
export type OrderError = (typeof ORDER_ERRORS)[number];

export type Validation = { ok: true } | { ok: false; error: OrderError };

// ---------------------------------------------------------------- events

export type SimEventKind =
  | 'arrived'
  | 'siege.started'
  | 'siege.progress'
  | 'siege.captured'
  | 'siege.broken'
  | 'combat.round'
  | 'production.wasted'
  | 'build.done'
  | 'trade.filled'
  | 'market.shortage'
  | 'market.shortage.ended'
  | 'player.joined'
  | 'frontier.opened'
  | 'settle.started'
  | 'settle.done'
  | 'settle.failed'
  | 'raid.set'
  | 'raid.hit'
  | 'raid.repelled'
  | 'raid.evaded'
  | 'carrier.bought'
  | 'crew.equipped'
  | 'reserve.planned'
  | 'reserve.cancelled'
  | 'reserve.sent'
  | 'reserve.missed'
  | 'carrier.worn'
  | 'carrier.repaired'
  | 'raid.spotted'
  | 'raid.ended'
  | 'ambush.cleared'
  | 'ambush.held'
  | 'ambush.gone'
  | 'contract.posted'
  | 'contract.taken'
  | 'contract.progress'
  | 'contract.done'
  | 'contract.failed'
  | 'contract.expired'
  | 'protection.ended'
  | 'job.done'
  | 'job.failed'
  | 'rush.ended'
  | 'score.tick'
  | 'order.rejected';

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface SimEvent {
  id: Id;
  at: number;
  kind: SimEventKind;
  actors: Id[];
  districts: Id[];
  data: Record<string, JsonValue>;
}

export interface StepResult {
  state: GameState;
  events: SimEvent[];
}
