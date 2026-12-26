import { balance, toAtoms, toUnits } from './balance.js';
import { placeArrivalSale } from './arrival-sale.js';
import { emit, schedule, unschedule, type Ctx } from './ctx.js';
import { deliverToContract } from './contracts.js';
import { finishJob } from './jobs.js';
import { take, valueAtNode } from './cost.js';
import { addFuelCost } from './fuel.js';
import { deposit, emptyGoods, makeRoomForDelivery, valueStoreAt } from './production.js';
import { wearCarrier, wearOf } from './wear.js';
import { resolveClear } from './clear.js';
import { beginAmbush, scheduleStrikes } from './raid.js';
import { shortestRoute, travelMs, type Route } from './routing.js';
import { revealScoutTarget } from './scouting.js';
import { beginSettle, eligibleSettleFallback } from './settle.js';
import { joinSiege, nearestOwned, onCrewArrived, onCrewLeft } from './siege.js';
import type { System } from './systems.js';
import {
  GOODS,
  type Carrier,
  type ClearInfo,
  type Crew,
  type Good,
  type Goods,
  type HubCollection,
  type Id,
  type JobOffer,
  type Movement,
  type MovementKind,
  type RaidInfo,
  type RecoveryReturn,
  type SellOnArrival,
  type SettlementFallback,
} from './types.js';

/** Puts a crew at a node. It joins the garrison when the node is its owner's district. */
export function placeCrew(ctx: Ctx, crew: Crew, nodeId: Id): void {
  crew.loc = { at: nodeId };
  const d = ctx.state.districts[nodeId];
  if (d && d.owner === crew.owner && !d.garrison.includes(crew.id)) d.garrison.push(crew.id);
  onCrewArrived(ctx, nodeId);
}

function leaveGarrison(ctx: Ctx, crew: Crew): void {
  if (!('at' in crew.loc)) return;
  const d = ctx.state.districts[crew.loc.at];
  if (d) d.garrison = d.garrison.filter((id) => id !== crew.id);
}

export interface MovementSpec {
  owner: Id;
  kind: MovementKind;
  carrier: Carrier | null;
  crews: Crew[];
  cargo: Goods;
  /** The cost basis that travels with the cargo; defaults to the reference value at the start. */
  value?: Goods;
  /** Power atoms burned as fuel at departure. */
  fuel?: number;
  route: Route;
  durationMs: number;
  /** Raids only. */
  raid?: RaidInfo;
  /** Clears only. */
  clear?: ClearInfo;
  /** Hauls only: the contract this haul delivers to. */
  contractId?: Id;
  returnHome?: true;
  sellOnArrival?: SellOnArrival;
  avoidAmbushes?: true;
  makeRoom?: Good;
  hubCollection?: HubCollection;
  botSupplyTrip?: true;
  collectionFuelValue?: number;
  emptyReturn?: true;
  settlementFallback?: SettlementFallback;
  fallbackLeg?: true;
  recoveryCarrierId?: Id;
  recoveryReturn?: RecoveryReturn;
  /** Street jobs only: the errand being run. */
  job?: JobOffer;
}

/** Moves units out of their location and into a new movement. Units are never in two places. */
export function startMovement(ctx: Ctx, spec: MovementSpec): Movement {
  const { state } = ctx;
  state.counters.movement += 1;
  const id = `m${state.counters.movement}`;
  const from = spec.route.route[0] as Id;
  const to = spec.route.route[spec.route.route.length - 1] as Id;
  const movement: Movement = {
    id,
    owner: spec.owner,
    kind: spec.kind,
    carrierId: spec.carrier?.id ?? null,
    carrierKind: spec.carrier?.kind ?? 'foot',
    crewIds: spec.crews.map((c) => c.id),
    cargo: spec.cargo,
    value: spec.value ?? valueAtNode(state, from, spec.cargo),
    route: spec.route.route,
    lengthM: spec.route.lengthM,
    from,
    to,
    departMs: state.nowMs,
    arriveMs: state.nowMs + spec.durationMs,
  };
  if (spec.fuel) movement.fuel = spec.fuel;
  if (spec.raid) movement.raid = spec.raid;
  if (spec.clear) movement.clear = spec.clear;
  if (spec.contractId) movement.contractId = spec.contractId;
  if (spec.returnHome) movement.returnHome = true;
  if (spec.sellOnArrival) movement.sellOnArrival = { ...spec.sellOnArrival };
  if (spec.avoidAmbushes) movement.avoidAmbushes = true;
  if (spec.makeRoom !== undefined) movement.makeRoom = spec.makeRoom;
  if (spec.hubCollection) movement.hubCollection = { ...spec.hubCollection };
  if (spec.botSupplyTrip) movement.botSupplyTrip = true;
  if (spec.collectionFuelValue) movement.collectionFuelValue = spec.collectionFuelValue;
  if (spec.emptyReturn) movement.emptyReturn = true;
  if (spec.settlementFallback) movement.settlementFallback = spec.settlementFallback;
  if (spec.fallbackLeg) movement.fallbackLeg = true;
  if (spec.recoveryCarrierId) movement.recoveryCarrierId = spec.recoveryCarrierId;
  if (spec.recoveryReturn) movement.recoveryReturn = spec.recoveryReturn;
  if (spec.job) movement.job = { ...spec.job };
  if (spec.kind === 'haul' || spec.kind === 'settle')
    movement.sent = GOODS.reduce((n, g) => n + spec.cargo[g], 0);
  for (const crew of spec.crews) {
    const node = 'at' in crew.loc ? crew.loc.at : null;
    leaveGarrison(ctx, crew);
    crew.loc = { movement: id };
    if (node !== null) onCrewLeft(ctx, node, crew.id);
  }
  if (spec.carrier) spec.carrier.loc = { movement: id };
  state.movements[id] = movement;
  schedule(ctx, movement.arriveMs, { kind: 'arrive', movementId: id });
  scheduleStrikes(ctx, movement);
  return movement;
}

/** Turns a movement around: it returns to where it started, taking as long as it has travelled. */
export function recallMovement(ctx: Ctx, movement: Movement): void {
  const { state } = ctx;
  const elapsed = state.nowMs - movement.departMs;
  const total = movement.arriveMs - movement.departMs;
  unschedule(state, (e) => e.kind === 'arrive' && e.movementId === movement.id);
  movement.recalledAtMs = state.nowMs;
  movement.recallFraction = total <= 0 ? 1 : Math.min(1, elapsed / total);
  movement.to = movement.from;
  movement.arriveMs = state.nowMs + Math.max(1, elapsed);
  schedule(ctx, movement.arriveMs, { kind: 'arrive', movementId: movement.id });
  scheduleStrikes(ctx, movement);
}

/** Reuse the outbound streets, with the carrier's wear after the loaded trip has finished. */
function startEmptyReturn(ctx: Ctx, m: Movement, carrier: Carrier | undefined): boolean {
  const home = ctx.state.districts[m.from];
  if (!home || home.owner !== m.owner || home.kind === 'hub') return false;
  startMovement(ctx, {
    owner: m.owner,
    kind: 'move',
    carrier: carrier ?? null,
    crews: m.crewIds.flatMap((id) => ctx.state.crews[id] ?? []),
    cargo: emptyGoods(),
    route: { route: [...m.route].reverse(), lengthM: m.lengthM },
    durationMs: travelMs(m.lengthM, m.carrierKind, carrier ? wearOf(carrier) : 0),
    emptyReturn: true,
    ...(m.avoidAmbushes ? { avoidAmbushes: true } : {}),
  });
  return true;
}

interface CollectionArrival {
  status: 'collected' | 'empty' | 'origin_lost';
  good: Good;
  qty: number;
  wanted: number;
  home: Id;
}

/** One handoff at the public hub. Personal stock is read exactly once, at actual arrival. */
function collectFromHub(
  ctx: Ctx,
  m: Movement,
  carrier: Carrier | undefined,
  plan: HubCollection,
): CollectionArrival {
  const home = ctx.state.districts[m.from];
  const base = { good: plan.good, wanted: plan.qty, home: m.from };
  if (!home || home.kind === 'hub' || home.owner !== m.owner) {
    return { ...base, status: 'origin_lost', qty: 0 };
  }
  const hub = m.to;
  const stash = ctx.state.players[m.owner]?.stash[hub];
  const qty = Math.min(plan.qty, Math.floor(toUnits(stash?.[plan.good] ?? 0)));
  const cargo = emptyGoods();
  cargo[plan.good] = toAtoms(qty);
  const stashValue = qty > 0 ? valueStoreAt(ctx, m.owner, hub) : null;
  const value = stash && stashValue ? take(stash, stashValue, cargo) : emptyGoods();
  if (qty > 0 && m.collectionFuelValue) addFuelCost(value, cargo, m.collectionFuelValue);
  startMovement(ctx, {
    owner: m.owner,
    kind: qty > 0 ? 'haul' : 'move',
    carrier: carrier ?? null,
    crews: m.crewIds.flatMap((id) => ctx.state.crews[id] ?? []),
    cargo,
    value,
    route: { route: [...m.route].reverse(), lengthM: m.lengthM },
    durationMs: travelMs(m.lengthM, m.carrierKind, carrier ? wearOf(carrier) : 0),
    ...(m.avoidAmbushes ? { avoidAmbushes: true } : {}),
    ...(plan.makeRoom && qty > 0 ? { makeRoom: plan.makeRoom } : {}),
    ...(qty === 0 ? { emptyReturn: true } : {}),
  });
  return { ...base, status: qty > 0 ? 'collected' : 'empty', qty };
}

interface RecoveryArrival {
  recovery: 'picked_up' | 'missed' | 'origin_lost' | 'finished';
  recoveryTo?: Id;
}

/** Starts a recovery return directly so the crew does not park or join a garrison at handoff. */
function finishRecoveryLeg(ctx: Ctx, m: Movement): RecoveryArrival | null {
  const carrierId = m.recoveryCarrierId;
  if (!carrierId || m.recalledAtMs !== undefined) return null;
  if (m.recoveryReturn) return { recovery: 'finished', recoveryTo: m.to };
  const { state } = ctx;
  const origin = state.districts[m.from];
  const homeOwned = origin?.owner === m.owner && origin.kind !== 'hub';
  const parked = state.carriers[carrierId];
  const carrier =
    homeOwned && parked?.owner === m.owner && 'at' in parked.loc && parked.loc.at === m.to
      ? parked
      : null;
  const recovery = homeOwned ? (carrier ? 'picked_up' : 'missed') : 'origin_lost';
  const to = homeOwned ? m.from : nearestOwned(ctx, m.owner, m.to, m.to)?.id;
  const route = homeOwned
    ? { route: [...m.route].reverse(), lengthM: m.lengthM }
    : to
      ? shortestRoute(state.graph, m.to, to)
      : null;
  if (!route || !to) return { recovery };
  const crews = m.crewIds.flatMap((id) => state.crews[id] ?? []);
  if (crews.length === 0) return { recovery: 'missed' };
  startMovement(ctx, {
    owner: m.owner,
    kind: 'move',
    carrier,
    crews,
    cargo: emptyGoods(),
    route,
    durationMs: travelMs(route.lengthM, carrier?.kind ?? 'foot', carrier ? wearOf(carrier) : 0),
    recoveryCarrierId: carrierId,
    recoveryReturn: carrier ? 'vehicle' : 'foot',
  });
  return { recovery, recoveryTo: to };
}

export const travelSystem: System = {
  name: 'travel',
  handlers: {
    arrive: (ctx, ev) => {
      const { state } = ctx;
      const m = state.movements[ev.movementId];
      if (!m) return;
      if (m.kind === 'raid' && m.recalledAtMs === undefined) {
        beginAmbush(ctx, m);
        return;
      }
      if (m.kind === 'clear' && m.recalledAtMs === undefined) {
        resolveClear(ctx, m);
        return;
      }
      if (m.job) {
        finishJob(ctx, m);
        return;
      }
      const carrier = m.carrierId ? state.carriers[m.carrierId] : undefined;
      const recalled = m.recalledAtMs !== undefined;
      const settlementRedirect = eligibleSettleFallback(state, m);
      const recovery = finishRecoveryLeg(ctx, m);
      const recoveryHandoff =
        recovery?.recoveryTo !== undefined && recovery.recovery !== 'finished';
      if (!settlementRedirect && !recoveryHandoff) {
        for (const crewId of m.crewIds) {
          const crew = state.crews[crewId];
          if (crew) placeCrew(ctx, crew, m.to);
        }
        if (carrier) carrier.loc = { at: m.to };
      }
      if (carrier && !recalled && (m.kind === 'haul' || m.kind === 'settle')) {
        wearCarrier(ctx, carrier, balance.wear.perTrip);
      }
      // Settlers spend their supplies on arrival; a recalled trip brings them home.
      const spaceMade =
        m.kind === 'haul' && !recalled && !m.contractId && m.makeRoom !== undefined
          ? makeRoomForDelivery(ctx, m.owner, m.to, m.makeRoom, m.cargo)
          : 0;
      if (m.contractId && !recalled) deliverToContract(ctx, m);
      else if (!recoveryHandoff && (m.kind !== 'settle' || recalled))
        deposit(ctx, m.owner, m.to, m.cargo, m.value);
      const autoSale = placeArrivalSale(ctx, m);
      if (m.kind === 'settle' && !recalled) {
        const crews = m.crewIds.flatMap((id) => state.crews[id] ?? []);
        if (settlementRedirect) {
          startMovement(ctx, {
            owner: m.owner,
            kind: 'settle',
            carrier: carrier ?? null,
            crews,
            cargo: m.cargo,
            value: m.value,
            route: settlementRedirect,
            durationMs: travelMs(
              settlementRedirect.lengthM,
              m.carrierKind,
              carrier ? wearOf(carrier) : 0,
            ),
            fallbackLeg: true,
          });
        } else beginSettle(ctx, m, crews);
      }
      if (m.kind === 'siege' && !recalled) {
        const crews = m.crewIds.flatMap((id) => state.crews[id] ?? []);
        joinSiege(ctx, m.to, m.owner, crews);
      }
      const scoutIntel =
        m.kind === 'scout' && !recalled
          ? revealScoutTarget(state, m.owner, m.to, m.carrierKind)
          : null;
      Reflect.deleteProperty(state.movements, m.id);
      const collection =
        !recalled && m.hubCollection ? collectFromHub(ctx, m, carrier, m.hubCollection) : null;
      const autoReturn = recalled
        ? {}
        : m.returnHome
          ? startEmptyReturn(ctx, m, carrier)
            ? { autoReturn: 'started', autoReturnTo: m.from }
            : { autoReturn: 'skipped', autoReturnTo: m.from, autoReturnReason: 'origin_lost' }
          : m.emptyReturn
            ? { autoReturn: 'finished' }
            : {};
      emit(ctx, 'arrived', [m.owner], [m.to], {
        movementId: m.id,
        movement: m.kind,
        carrier: m.carrierKind,
        crewIds: m.crewIds,
        recalled,
        contractId: m.contractId ?? null,
        cargo: GOODS.reduce((n, g) => n + toUnits(m.cargo[g]), 0),
        sent: m.sent === undefined ? 0 : toUnits(m.sent),
        ...(scoutIntel ? { scoutIntel: { ...scoutIntel } } : {}),
        ...(autoSale ? { autoSale: { ...autoSale } } : {}),
        ...(collection ? { hubCollection: { ...collection } } : {}),
        ...(m.botSupplyTrip && !recalled ? { botSupplyTrip: true } : {}),
        ...(spaceMade > 0 && m.makeRoom !== undefined
          ? { spaceMade: { good: m.makeRoom, qty: toUnits(spaceMade) } }
          : {}),
        ...(m.avoidAmbushes ? { avoidAmbushes: true } : {}),
        ...(settlementRedirect ? { settlementRedirect: settlementRedirect.target } : {}),
        ...(m.recoveryCarrierId ? { recoveryCarrierId: m.recoveryCarrierId } : {}),
        ...(recovery ?? {}),
        ...autoReturn,
      });
    },
  },
};
