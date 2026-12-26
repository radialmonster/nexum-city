import {
  BOTS,
  GOODS,
  priorityBuild,
  buildingSupplyReturn,
  buildingSupplyDeparture,
  namedMerchant,
  namedRaider,
  namedHunter,
  garrisonTurtle,
  reserveReturnPower,
  toUnits,
  validateOrder,
  viewFor,
} from '@nexum/sim';
import type { BotKind, ConstructionFocus, Order } from '@nexum/sim';
import { placeOrderRequestSchema } from '@nexum/contracts';
import type { Engine } from '../engine.js';
import type { BotRow, Store, StoredEvent } from '../store.js';
import {
  PERSONAS,
  ROLE,
  ROSTER,
  hunterProfileFor,
  merchantProfileFor,
  pickPersona,
  raiderProfileFor,
  usesGarrison,
} from './personalities.js';
import { checkinGapMs } from './schedule.js';
import { stateFromView } from './view.js';

const HOUR_MS = 3_600_000;
const ARRIVAL_INTERVAL_MS = 12 * HOUR_MS;
/** Most orders one check-in may send; a bot is a person at a phone, not a script loop. */
const MAX_ORDERS_PER_CHECKIN = 24;
const SUPPLY_CURSOR_KEY = 'bot_supply_arrival_seq';

function constructionFocus(bot: BotRow): ConstructionFocus | undefined {
  if (bot.kind === 'turtle') return usesGarrison(bot.kind, bot.name) ? 'garrison' : bot.kind;
  if (bot.kind === 'hunter') {
    const profile = hunterProfileFor(bot.kind, bot.name);
    return profile === 'escort' ? undefined : profile === 'lookout' ? 'lookout' : 'hunter';
  }
  return merchantProfileFor(bot.kind, bot.name) === 'bulk' ? 'garage' : undefined;
}

export interface BotConfig {
  readonly enabled: boolean;
  /** Target number of bots while the city is empty. */
  readonly count: number;
  /** Fewest bots kept active however many humans have joined. */
  readonly min: number;
  /** Load-test mode: keep all incumbents and add one each 12 game hours, to this cap. */
  readonly arrivalCap?: number | undefined;
}

export interface BotStats {
  checkins: number;
  submitted: number;
  accepted: number;
  rejected: number;
}

export interface BotRunnerOptions {
  readonly engine: Engine;
  readonly store: Store;
  readonly now: () => number;
  readonly seed: number;
  readonly config: BotConfig;
  readonly log?: ((entry: Record<string, unknown>) => void) | undefined;
}

/**
 * Bots are real players in the live game: each has a sim player (made by `Engine.createPlayer`
 * like a human's) and a row in the `bots` table instead of an account. They play like async
 * humans: a few check-ins a day at seeded, jittered times, and at each one they decide from their
 * fogged `viewFor` and send orders through `Engine.acceptOrder`, the same path as `POST /orders`
 * (contract schema, `validateOrder`, the durable input log). They never act on every tick.
 *
 * Retirement (decision): when humans join, the roster shrinks toward `min` one bot per game hour.
 * A retired bot stops acting but keeps its districts, crews and score as a dormant crew that
 * players can raid; handing them to neutral would need a sim change and would erase score
 * history. Its schedule row stays, so the roster is auditable.
 */
export class BotRunner {
  readonly stats: BotStats = { checkins: 0, submitted: 0, accepted: 0, rejected: 0 };
  private lastReconcileMs: number | undefined;
  private readonly o: BotRunnerOptions;
  private arrivals: StoredEvent[];
  private supplyCursor: number;

  constructor(options: BotRunnerOptions) {
    this.o = options;
    const saved = Number(options.store.getMeta(SUPPLY_CURSOR_KEY) ?? 0);
    this.supplyCursor = Number.isSafeInteger(saved) && saved > 0 ? saved : 0;
    this.arrivals = options.store.botSupplyArrivalsAfter(
      this.supplyCursor,
      options.engine.current.season.startMs,
    );
    options.engine.onTick(({ events }) => {
      for (const stored of events) {
        if (
          stored.seq > this.supplyCursor &&
          stored.event.kind === 'arrived' &&
          stored.event.data['botSupplyTrip'] === true
        )
          this.arrivals.push(stored);
      }
    });
  }

  /** The test schedule follows season time. Otherwise each human replaces one bot. */
  target(): number {
    const { count, min, arrivalCap } = this.o.config;
    if (arrivalCap !== undefined && arrivalCap > count) {
      const season = this.o.engine.current.season;
      const elapsed = Math.max(0, this.o.now() - season.startMs);
      return Math.min(arrivalCap, count + Math.floor(elapsed / ARRIVAL_INTERVAL_MS));
    }
    const humans = this.o.store.countAccounts();
    return Math.max(Math.min(min, count), Math.min(count, count - humans));
  }

  /** Include the precise roster wave boundary when advancing across downtime. */
  nextArrivalMs(): number | undefined {
    const cap = this.o.config.arrivalCap;
    if (!cap || this.target() >= cap) return undefined;
    const season = this.o.engine.current.season;
    const wave = Math.floor((this.o.now() - season.startMs) / ARRIVAL_INTERVAL_MS) + 1;
    const at = season.startMs + wave * ARRIVAL_INTERVAL_MS;
    return at < season.finaleStartMs ? at : undefined;
  }

  active(): BotRow[] {
    return this.o.store.allBots().filter((b) => b.retiredMs === null);
  }

  /**
   * Brings the roster to the target: spawns every missing bot, but retires at most one bot per
   * game hour so the city does not change under people's feet. Returns what changed.
   */
  reconcile(): { spawned: string[]; retired: string[] } {
    const { engine, store, now } = this.o;
    const spawned: string[] = [];
    const retired: string[] = [];
    const nowMs = now();
    const want = this.target();
    let active = this.active();
    const used = new Set(store.allBots().map((b) => b.name));

    while (active.length < want) {
      const kind = this.nextKind(active);
      const persona = pickPersona(kind, used);
      const index = store.allBots().length;
      const created = engine.createPlayer((playerId) => {
        store.insertBot({
          playerId,
          kind,
          name: persona.name,
          motto: persona.motto,
          role: ROLE[kind],
          createdMs: nowMs,
          nextCheckinMs: nowMs + checkinGapMs(this.o.seed, playerId, kind, 0),
        });
      }, persona.name);
      if (!created.ok) break; // the city is full or in its finale: no more bots
      used.add(persona.name);
      spawned.push(created.playerId);
      this.o.log?.({ level: 'info', msg: 'bot joined', bot: created.playerId, kind, index });
      active = this.active();
    }

    const due = this.lastReconcileMs === undefined || nowMs - this.lastReconcileMs >= HOUR_MS;
    if (
      active.length > want &&
      due &&
      !(this.o.config.arrivalCap && this.o.config.arrivalCap > this.o.config.count)
    ) {
      const victim = this.pickRetiree(active);
      if (victim) {
        store.retireBot(victim.playerId, nowMs);
        retired.push(victim.playerId);
        this.o.log?.({ level: 'info', msg: 'bot retired', bot: victim.playerId });
      }
    }
    if (spawned.length > 0 || retired.length > 0 || due) this.lastReconcileMs = nowMs;
    return { spawned, retired };
  }

  /** The personality the roster is shortest of, following `ROSTER` order on ties. */
  private nextKind(active: readonly BotRow[]): BotKind {
    const have = new Map<BotKind, number>();
    for (const b of active) have.set(b.kind, (have.get(b.kind) ?? 0) + 1);
    let best: BotKind = ROSTER[0] ?? 'raider';
    let bestN = Infinity;
    for (const kind of ROSTER) {
      const n = have.get(kind) ?? 0;
      if (n < bestN) {
        best = kind;
        bestN = n;
      }
    }
    return best;
  }

  /** Retire from the most common personality, its lowest-scoring bot. */
  private pickRetiree(active: readonly BotRow[]): BotRow | undefined {
    const counts = new Map<BotKind, number>();
    for (const b of active) counts.set(b.kind, (counts.get(b.kind) ?? 0) + 1);
    const top = Math.max(...counts.values());
    const players = this.o.engine.current.players;
    return active
      .filter((b) => counts.get(b.kind) === top)
      .sort(
        (a, b) =>
          (players[a.playerId]?.score ?? 0) - (players[b.playerId]?.score ?? 0) ||
          (a.playerId < b.playerId ? -1 : 1),
      )[0];
  }

  /** Reconciles the roster, then lets every bot whose check-in time has come act once. */
  run(): void {
    const { engine, store, now } = this.o;
    if (engine.seasonOver) return; // the season is frozen; the next one re-staffs the roster
    this.reconcile();
    this.finishSupplyRuns();
    const nowMs = now();
    for (const bot of this.active()) {
      if (bot.nextCheckinMs > nowMs) continue;
      try {
        this.checkIn(bot);
      } catch (err) {
        this.o.log?.({
          level: 'error',
          msg: 'bot check-in failed',
          bot: bot.playerId,
          err: String(err),
        });
      }
      // Next visit counts from the scheduled time, so the rhythm is the same however late the
      // server was; after a long outage the bot simply comes back one gap from now.
      const checkins = bot.checkins + 1;
      const gap = checkinGapMs(this.o.seed, bot.playerId, bot.kind, checkins);
      store.setBotCheckin(
        bot.playerId,
        Math.max(bot.nextCheckinMs + gap, nowMs + gap / 2),
        checkins,
      );
    }
    void engine;
  }

  private finishSupplyRuns(): void {
    if (this.arrivals.length === 0) return;
    const arrivals = this.arrivals.splice(0);
    const active = this.active();
    for (const { event, seq } of arrivals.sort((a, b) => a.seq - b.seq)) {
      if (seq <= this.supplyCursor) continue;
      // Persist before the follow-up sequence. Never duplicate market orders when a process
      // stops during a handoff. Any already bought goods remain in the ordinary hub stash.
      this.o.store.setMeta(SUPPLY_CURSOR_KEY, String(seq));
      this.supplyCursor = seq;
      const bot = active.find((b) => b.playerId === event.actors[0]);
      const hub = event.districts[0];
      const ids = event.data['crewIds'];
      const focus = bot && constructionFocus(bot);
      if (!bot || !focus || !hub || !Array.isArray(ids)) {
        continue;
      }
      if (event.at < this.o.engine.current.season.startMs) continue;
      const view = viewFor(this.o.engine.current, bot.playerId);
      const crews = ids.filter((id): id is string => typeof id === 'string');
      const orders = buildingSupplyReturn(
        stateFromView(view),
        bot.playerId,
        focus,
        hub,
        crews,
        focus === 'garage' || focus === 'lookout'
          ? view.ambushes.filter((a) => a.owner !== bot.playerId).map((a) => a.edge)
          : undefined,
      );
      const trip = orders.pop();
      if (trip?.type === 'move') {
        this.submitOrders(bot, [...orders, trip]);
        continue;
      }
      if (trip?.type !== 'haul') continue;
      this.submitOrders(bot, orders);
      // A limit order can fill partially. Send back only goods actually in the bot's stash.
      const state = this.o.engine.current;
      const stash = state.players[bot.playerId]?.stash[hub];
      const cargo: typeof trip.cargo = {};
      for (const good of GOODS) {
        const qty = Math.min(trip.cargo[good] ?? 0, Math.floor(toUnits(stash?.[good] ?? 0)));
        if (qty > 0) cargo[good] = qty;
      }
      const order: Order = Object.keys(cargo).length
        ? { ...trip, cargo }
        : { type: 'move', carrierId: trip.carrierId, crewIds: trip.crewIds, to: trip.to };
      if (validateOrder(state, { actorId: bot.playerId, order }).ok)
        this.submitOrders(bot, [order]);
    }
  }

  /** One visit: look at the fogged view, decide, send each order the way a player would. */
  checkIn(bot: BotRow): void {
    const { engine } = this.o;
    engine.tick();
    if (!engine.current.players[bot.playerId]) return;
    const view = viewFor(engine.current, bot.playerId);
    const state = stateFromView(view);
    this.stats.checkins += 1;
    const focus = constructionFocus(bot);
    const trade = merchantProfileFor(bot.kind, bot.name);
    const ambushes =
      trade || focus === 'lookout'
        ? view.ambushes
            .filter((ambush) => ambush.owner !== bot.playerId)
            .map((ambush) => ambush.edge)
        : [];
    if (focus) {
      const build = priorityBuild(state, bot.playerId, focus);
      if (build && this.submitOrders(bot, [build]) > 0) return;
      // Limit detours for the first Garage or Quarters, leaving normal visits for ordinary plans.
      const needsQuarters =
        focus === 'garrison' &&
        !Object.values(view.districts).some(
          (district) =>
            district.relation === 'own' &&
            (district.buildings.some((building) => building.type === 'quarters') ||
              district.construction?.building === 'quarters'),
        );
      const supplyEvery = focus === 'garage' ? 2 : needsQuarters ? 3 : 1;
      const outbound =
        bot.checkins % supplyEvery === 0
          ? buildingSupplyDeparture(
              state,
              bot.playerId,
              focus,
              focus === 'garage' || focus === 'lookout' ? ambushes : undefined,
            )
          : null;
      if (outbound && this.submitOrders(bot, [outbound], true) > 0) return;
    }
    const profile = raiderProfileFor(bot.kind, bot.name);
    const visibleDefenders = profile
      ? new Map(
          Object.values(view.districts).flatMap((d) =>
            d.relation === 'visible' && d.owner !== 'neutral' && d.owner !== bot.playerId
              ? [[d.id, d.presence[d.owner] ?? 0] as const]
              : [],
          ),
        )
      : new Map();
    const hunt = hunterProfileFor(bot.kind, bot.name);
    const proposed = profile
      ? namedRaider(state, bot.playerId, profile, visibleDefenders)
      : trade
        ? namedMerchant(state, bot.playerId, trade, ambushes)
        : hunt
          ? namedHunter(state, bot.playerId, hunt, view.ambushes)
          : focus === 'garrison'
            ? garrisonTurtle(state, bot.playerId)
            : BOTS[bot.kind](state, bot.playerId);
    const orders = bot.kind === 'turtle' ? reserveReturnPower(state, proposed) : proposed;
    this.submitOrders(bot, orders.slice(0, MAX_ORDERS_PER_CHECKIN));
  }

  private submitOrders(bot: BotRow, proposed: readonly Order[], supplyTrip = false): number {
    const before = this.stats.accepted;
    for (const order of proposed) {
      this.stats.submitted += 1;
      if (!this.submit(bot, order, supplyTrip)) this.stats.rejected += 1;
      else this.stats.accepted += 1;
    }
    return this.stats.accepted - before;
  }

  private submit(bot: BotRow, order: Order, supplyTrip: boolean): boolean {
    // Same gate as POST /orders: the contract schema first, then the engine's validateOrder.
    const parsed = placeOrderRequestSchema.safeParse({ order });
    if (!parsed.success) {
      this.o.log?.({
        level: 'warn',
        msg: 'bot order failed schema',
        bot: bot.playerId,
        type: order.type,
      });
      return false;
    }
    // Provenance is attached only after the public schema. It is persisted with the same order
    // that starts the movement and cannot be set through the account API.
    const input: Order =
      supplyTrip && order.type === 'haul' ? { ...order, botSupplyTrip: true } : order;
    const result = this.o.engine.acceptOrder(bot.playerId, input);
    if (!result.ok) {
      this.o.log?.({
        level: 'debug',
        msg: 'bot order rejected',
        bot: bot.playerId,
        type: order.type,
        error: result.error,
      });
      return false;
    }
    return true;
  }
}

export { PERSONAS };
