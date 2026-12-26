import type { GoodName, OrderBody, PlayerView } from '@nexum/contracts';
import {
  balance,
  breachBonusPercent,
  buildCost,
  buildDurationMs,
  recruitSuppliesAt,
  shortestRouteAvoiding,
  MS_PER_HOUR,
  toUnits,
  travelMs,
  type BuildingType,
  type CarrierKind,
} from '@nexum/sim';
import { useEffect, useId, useMemo, useState } from 'react';
import { Bar, Button, Panel } from '../ui';
import {
  carrierLabel,
  buildingLabel,
  carriersAt,
  crewLabel,
  crewsAt,
  formatEta,
  formatHours,
  GOOD_KEYS,
  isOwn,
  readyNodes,
  rushed,
  seatsFor,
  warehouseCapacity,
} from './derive';
import { CarrierCompare } from './CarrierCompare';
import { settlementBackups, settlementDeparture } from './dispatch';
import { arrivalSaleQuote, HaulSaleFields, type ArrivalSaleDraft } from './HaulSaleFields';
import { contractSentence, lateWarning, offerWindow, takeBlocker } from './contracts';
import { costOf, expectedSale, fuelCheck, nearestHub, powerText, signedCredits } from './economy';
import { credits } from './market';
import { formatUnits } from './feed';
import { messageFor } from './messages';
import { kitName } from './kitName';
import { seenDefenders, siegeOdds } from './odds';
import { currentScoutIntel, fortifications } from './scoutIntel';
import { JOB_NAMES, jobDuration, jobMinutes, jobPay, jobRisk, jobSentence } from './streetJobs';
import { compareCarriers, suggestRunner } from './runner';
import { AMBUSH_ROUTE_WARNING, ambushesOnRoute } from './towers';
import { maxLevelFor, slowText, wearInfo, wornRoute } from './wear';
import type { OrderDraft } from './store';
import styles from './OrderCard.module.css';

const TITLES: Record<OrderDraft['kind'], string> = {
  move: 'Move crews',
  haul: 'Haul goods',
  siege: 'Start a siege',
  reinforce: 'Reinforce',
  scout: 'Send a scout',
  build: 'Build',
  settle: 'Settle a plot',
  raid: 'Set an ambush',
  job: 'Take a street job',
};

const CONFIRM: Record<OrderDraft['kind'], string> = {
  move: 'MOVE',
  haul: 'HAUL',
  siege: 'LAY SIEGE',
  reinforce: 'REINFORCE',
  scout: 'SCOUT',
  build: 'BUILD',
  settle: 'SETTLE',
  raid: 'SET AMBUSH',
  job: 'TAKE',
};

/** What the player has picked in the card. */
export interface Pick {
  readonly from: string | null;
  readonly crewIds: readonly string[];
  /** A carrier id, or null to go on foot. */
  readonly carrierId: string | null;
  readonly cargo: Readonly<Record<string, number>>;
  readonly returnHome?: boolean;
  readonly avoidAmbushes?: boolean;
  readonly makeRoom?: GoodName;
  readonly fallbackTarget?: string;
  readonly sellOnArrival?: { readonly good: (typeof GOOD_KEYS)[number]; readonly minPrice: number };
  readonly building: BuildingType;
  /** Raid: the street's two ends and how long the crews wait. */
  readonly street?: readonly [string, string] | null;
  readonly hours?: number;
}

/** Turns a draft and the picks into the order the server takes, or null while it is incomplete. */
export function buildOrder(draft: OrderDraft, pick: Pick): OrderBody | null {
  switch (draft.kind) {
    case 'build':
      return { type: 'build', districtId: draft.districtId, building: pick.building };
    case 'scout': {
      const crewId = pick.crewIds[0];
      return crewId
        ? { type: 'scout', crewId, carrierId: pick.carrierId, target: draft.districtId }
        : null;
    }
    case 'siege':
    case 'settle':
      return pick.crewIds.length > 0
        ? {
            type: draft.kind,
            carrierId: pick.carrierId,
            crewIds: [...pick.crewIds],
            target: draft.districtId,
            ...(draft.kind === 'settle' && pick.fallbackTarget
              ? { fallbackTarget: pick.fallbackTarget }
              : {}),
          }
        : null;
    case 'move':
    case 'reinforce':
      return pick.crewIds.length > 0
        ? {
            type: draft.kind,
            carrierId: pick.carrierId,
            crewIds: [...pick.crewIds],
            to: draft.districtId,
          }
        : null;
    case 'raid':
      return pick.crewIds.length > 0 && pick.street
        ? {
            type: 'raid',
            carrierId: pick.carrierId,
            crewIds: [...pick.crewIds],
            a: pick.street[0],
            b: pick.street[1],
            hours: pick.hours ?? 4,
          }
        : null;
    case 'job': {
      const crewId = pick.crewIds[0];
      return draft.jobId && crewId
        ? {
            type: 'job.take',
            jobId: draft.jobId,
            crewId,
            ...(pick.carrierId ? { carrierId: pick.carrierId } : {}),
          }
        : null;
    }
    case 'haul': {
      const cargo: Record<string, number> = {};
      for (const g of GOOD_KEYS) {
        const n = Math.floor(pick.cargo[g] ?? 0);
        if (n > 0) cargo[g] = n;
      }
      return pick.crewIds.length > 0 && Object.keys(cargo).length > 0
        ? {
            type: 'haul',
            carrierId: pick.carrierId,
            crewIds: [...pick.crewIds],
            to: draft.districtId,
            cargo,
            ...(pick.returnHome ? { returnHome: true } : {}),
            ...(pick.avoidAmbushes ? { avoidAmbushes: true } : {}),
            ...(pick.makeRoom ? { makeRoom: pick.makeRoom } : {}),
            ...(pick.sellOnArrival ? { sellOnArrival: pick.sellOnArrival } : {}),
            ...(draft.contractId ? { contractId: draft.contractId } : {}),
            ...(draft.acceptContract ? { acceptContract: true as const } : {}),
          }
        : null;
    }
  }
}

export interface OrderCardProps {
  readonly view: PlayerView;
  readonly draft: OrderDraft;
  readonly nowMs: number;
  readonly onConfirm: (order: OrderBody) => Promise<boolean>;
  readonly onClose: () => void;
  /** The route to draw on the map while the card is open. */
  readonly onRoute: (route: readonly string[] | null) => void;
  /** Opens the power market at the nearest hub, for a trip that has no fuel. */
  readonly onBuyPower?: ((hub: string, from: string) => void) | undefined;
}

export function carrierKindOf(view: PlayerView, id: string | null): CarrierKind | 'foot' {
  return id === null ? 'foot' : (view.carriers[id]?.kind ?? 'foot');
}

/** The confirm card for an order opened from the map's radial menu. */
export function OrderCard({
  view,
  draft,
  nowMs,
  onConfirm,
  onClose,
  onRoute,
  onBuyPower,
}: OrderCardProps) {
  const target = view.districts[draft.districtId];
  const contract = draft.contractId ? view.contracts[draft.contractId] : undefined;
  const accepting = draft.kind === 'haul' && draft.acceptContract === true;
  const offerBlocker = accepting && contract ? takeBlocker(view, contract) : null;
  const job = draft.jobId ? view.self.jobs.find((j) => j.id === draft.jobId) : undefined;
  const nodes = useMemo(() => {
    if (draft.kind === 'build') return [];
    return readyNodes(view, nowMs).filter((node) => {
      const local = view.districts[node];
      if (draft.kind === 'job') return isOwn(local);
      if (draft.kind !== 'raid' && node === draft.districtId) return false;
      if (draft.kind === 'settle') return isOwn(local);
      if (draft.kind === 'haul') return isOwn(local) || local?.relation === 'hub';
      return true;
    });
  }, [view, nowMs, draft]);
  const [settlerPlan] = useState(() =>
    draft.kind === 'settle' ? settlementDeparture(view, nodes, draft.districtId, draft.from) : null,
  );
  // A contract delivery that fits a Runner and is short on time starts with the Runner picked.
  const suggestion = useMemo(
    () =>
      draft.kind === 'haul'
        ? suggestRunner(
            view,
            draft.contractId,
            nodes.filter((n) => crewsAt(view, n).some((c) => c.readyAtMs <= nowMs)),
            nowMs,
          )
        : null,
    // only the first look matters: the pick is the player's after that
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [from, setFrom] = useState<string | null>(
    suggestion || settlerPlan
      ? (suggestion?.from ?? settlerPlan?.from ?? null)
      : draft.from && nodes.includes(draft.from)
        ? draft.from
        : (nodes[0] ?? null),
  );
  const [picked, setPicked] = useState<readonly string[] | null>(null);
  const [carrierId, setCarrierId] = useState<string | null>(
    draft.initialCarrierId !== undefined
      ? draft.initialCarrierId
      : settlerPlan
        ? settlerPlan.carrierId
        : (suggestion?.carrierId ??
          // a contract has a deadline and a crew on foot is slow: start from the quickest carrier here
          (draft.kind === 'haul' && draft.contractId && from
            ? (carriersAt(view, from)
                .filter((c) => !balance.carriers[c.kind].locked)
                .sort((x, y) => balance.carriers[y.kind].speed - balance.carriers[x.kind].speed)[0]
                ?.id ?? null)
            : null)),
  );
  const [cargo, setCargo] = useState<Record<string, number>>({ ...draft.cargo });
  const [wantsReturn, setWantsReturn] = useState(false);
  const [avoidAmbushes, setAvoidAmbushes] = useState(false);
  const [selectedRoomGood, setRoomGood] = useState<GoodName | ''>('');
  const [saleDraft, setSaleDraft] = useState<ArrivalSaleDraft | null>(null);
  const [backupPlot, setBackupPlot] = useState('');
  const [building, setBuilding] = useState<Pick['building']>(draft.initialBuilding ?? 'workshop');
  const [busy, setBusy] = useState(false);
  const [streetIdx, setStreetIdx] = useState(0);
  const [hours, setHours] = useState(4);

  const source = from && nodes.includes(from) ? from : (nodes[0] ?? null);
  const sourceDistrict = source ? view.districts[source] : undefined;
  const hubDest = target?.relation === 'hub' ? target.id : null;
  const canReturn = draft.kind === 'haul' && isOwn(sourceDistrict) && hubDest !== null;
  const returnHome = canReturn && wantsReturn;
  const saleHub = canReturn && !draft.contractId ? hubDest : null;
  const saleQuote = saleHub && saleDraft ? arrivalSaleQuote(saleDraft, cargo) : null;
  const crews = source ? crewsAt(view, source).filter((c) => c.readyAtMs <= nowMs) : [];
  const carriers = source
    ? carriersAt(view, source).filter((c) => !balance.carriers[c.kind].locked)
    : [];
  const selectedCarrierMissing = carrierId !== null && !carriers.some((c) => c.id === carrierId);
  // Until the player picks, the first ready crew is chosen so a new player can confirm at once.
  const initialCrew = crews.find((crew) => crew.id === draft.initialCrewId) ?? crews[0];
  const crewIds = picked ?? (initialCrew ? [initialCrew.id] : []);
  // The first crew drives. Adding an escort earlier in the roster must keep that driver.
  const chosenCrews = crewIds.flatMap((id) => crews.find((crew) => crew.id === id) ?? []);
  const breachBonus = draft.kind === 'siege' ? breachBonusPercent(chosenCrews, true) : 0;
  const kind = carrierKindOf(view, carrierId);
  const carrierWear = wearInfo({ wear: carrierId ? view.carriers[carrierId]?.wear : 0 });
  const seats = seatsFor(kind);
  const maxCrews = draft.kind === 'scout' || draft.kind === 'job' ? 1 : seats;
  const tooMany = chosenCrews.length > maxCrews;
  const crewPickerId = useId();
  const isHaul = draft.kind === 'haul';
  const nextEscort =
    isHaul && chosenCrews.length > 0 && chosenCrews.length < seats
      ? crews.find((c) => !crewIds.includes(c.id))
      : undefined;

  // Raid: the streets that leave the chosen plot.
  const streets = useMemo(
    () =>
      draft.kind === 'raid'
        ? view.graph.edges
            .filter((e) => e.a === draft.districtId || e.b === draft.districtId)
            .map((e) => ({
              a: e.a,
              b: e.b,
              other: e.a === draft.districtId ? e.b : e.a,
              lengthM: e.lengthM,
            }))
        : [],
    [view.graph, draft],
  );
  const street = streets[Math.min(streetIdx, streets.length - 1)] ?? null;
  const streetA = street?.a ?? null;
  const streetB = street?.b ?? null;
  const streetEnds: readonly [string, string] | null =
    streetA !== null && streetB !== null ? [streetA, streetB] : null;

  const fastestRoute = useMemo(() => {
    if (!source || draft.kind === 'build' || draft.kind === 'job') return null;
    if (draft.kind === 'raid') {
      // The crews walk to the nearer end of the street (ties: the smaller id), as the sim does.
      if (streetA === null || streetB === null) return null;
      const ends = [streetA, streetB].sort();
      let best: ReturnType<typeof wornRoute> = null;
      for (const end of ends) {
        const leg = wornRoute(view, source, end, kind, carrierWear.wear);
        if (leg && (!best || leg.durationMs < best.durationMs)) best = leg;
      }
      if (!best) return null;
      const near = best.route[best.route.length - 1];
      const far = ends.find((e) => e !== near);
      return { ...best, route: far ? [...best.route, far] : best.route };
    }
    return wornRoute(view, source, draft.districtId, kind, carrierWear.wear);
  }, [view, source, draft, kind, streetA, streetB, carrierWear.wear]);
  const fastestAmbush = useMemo(
    () =>
      draft.kind === 'haul' && fastestRoute
        ? ambushesOnRoute(view, fastestRoute.route, nowMs).length > 0
        : false,
    [view, draft.kind, fastestRoute, nowMs],
  );
  const cautiousRoute = useMemo(() => {
    if (!source || !fastestRoute || draft.kind !== 'haul' || !fastestAmbush) return fastestRoute;
    const streets = view.ambushes
      .filter((a) => a.owner !== view.playerId && a.untilMs > nowMs)
      .map((a) => a.edge);
    const alt = shortestRouteAvoiding(view.graph, source, draft.districtId, streets);
    return alt ? { ...alt, durationMs: travelMs(alt.lengthM, kind, carrierWear.wear) } : null;
  }, [
    source,
    fastestRoute,
    draft.kind,
    draft.districtId,
    fastestAmbush,
    view,
    nowMs,
    kind,
    carrierWear.wear,
  ]);
  const route = avoidAmbushes ? cautiousRoute : fastestRoute;
  const knownAmbush = !avoidAmbushes && fastestAmbush;
  const addedTime =
    cautiousRoute && fastestRoute ? cautiousRoute.durationMs - fastestRoute.durationMs : 0;
  const backups = useMemo(
    () => (draft.kind === 'settle' ? settlementBackups(view, draft.districtId) : []),
    [view, draft.kind, draft.districtId],
  );
  const backup = backups.find(({ district }) => district.id === backupPlot);
  const storageTarget = draft.kind === 'haul' && !draft.contractId && isOwn(target) ? target : null;
  const spaceOptions = GOOD_KEYS.filter((good) => Math.floor(cargo[good] ?? 0) <= 0);
  const makeRoom =
    storageTarget && selectedRoomGood && spaceOptions.includes(selectedRoomGood)
      ? selectedRoomGood
      : null;
  const cargoTotal = GOOD_KEYS.reduce((n, g) => n + Math.floor(cargo[g] ?? 0), 0);
  const spaceNow = storageTarget
    ? Math.max(
        0,
        warehouseCapacity(storageTarget) -
          GOOD_KEYS.reduce((n, g) => n + toUnits(storageTarget.warehouse[g]), 0),
      )
    : 0;

  useEffect(() => {
    onRoute(route ? route.route : null);
    return () => {
      onRoute(null);
    };
  }, [route, onRoute]);

  const pick: Pick = {
    from: source,
    crewIds: chosenCrews.map((crew) => crew.id),
    carrierId,
    cargo,
    returnHome,
    avoidAmbushes,
    ...(makeRoom ? { makeRoom } : {}),
    ...(backup ? { fallbackTarget: backup.district.id } : {}),
    ...(saleQuote && 'plan' in saleQuote ? { sellOnArrival: saleQuote.plan } : {}),
    building,
    street: streetEnds,
    hours,
  };
  const order = buildOrder(draft, pick);

  const own = target && isOwn(target) ? target : null;
  const besiegedSource = isOwn(sourceDistrict) && sourceDistrict.siege ? sourceDistrict : null;
  const departingDefenders =
    besiegedSource?.garrison.filter((id) => chosenCrews.some((crew) => crew.id === id)).length ?? 0;
  const remainingDefenders = (besiegedSource?.garrison.length ?? 0) - departingDefenders;
  const defenseWarning =
    besiegedSource && departingDefenders > 0
      ? remainingDefenders === 0
        ? `${besiegedSource.name} is under siege. This leaves only the district militia to defend it.`
        : `${besiegedSource.name} is under siege. Only ${String(remainingDefenders)} garrison crew${remainingDefenders === 1 ? '' : 's'} will remain.`
      : null;
  const stock =
    sourceDistrict && isOwn(sourceDistrict)
      ? sourceDistrict.warehouse
      : sourceDistrict?.relation === 'hub'
        ? (view.self.stash[sourceDistrict.id] ?? null)
        : null;
  const carry = balance.carriers[kind].cargo;

  const fuel =
    route && source && draft.kind !== 'build' && draft.kind !== 'job'
      ? fuelCheck(view, source, kind, route.lengthM, Math.floor(cargo['power'] ?? 0), {
          emptyReturn: returnHome,
          contingencyM: backup?.lengthM ?? 0,
        })
      : null;
  const noFuel = fuel !== null && !fuel.enough;
  const powerMarket = noFuel && source && onBuyPower ? nearestHub(view, source) : null;
  const nextLegWear = Math.min(
    balance.wear.max,
    carrierWear.wear + (carrierId ? balance.wear.perTrip : 0),
  );
  const backIn =
    returnHome && route ? route.durationMs + travelMs(route.lengthM, kind, nextLegWear) : null;
  const sale =
    draft.kind === 'haul' && fuel && hubDest
      ? expectedSale(view, hubDest, cargo, fuel.units)
      : null;
  let blocker: string | null = null;
  if (draft.kind === 'build') {
    const level = (own?.buildings.find((b) => b.type === building)?.level ?? 0) + 1;
    const cost = buildCost(building, level);
    if (!own) blocker = 'You can only build in your own districts.';
    else if (level > maxLevelFor(building)) blocker = 'That building is at its top level.';
    else if (own.construction) blocker = 'Something is already being built here.';
    else if (own.buildings.length >= own.slots && !own.buildings.some((b) => b.type === building))
      blocker = 'No free slot. Upgrade a building you have.';
    else if (GOOD_KEYS.some((g) => own.warehouse[g] < cost[g])) {
      const short = GOOD_KEYS.filter((g) => own.warehouse[g] < cost[g]).map(
        (g) => `${formatUnits(Math.ceil(toUnits(cost[g] - own.warehouse[g])))} ${g}`,
      );
      blocker = `This warehouse is short ${short.join(' and ')}. Buy it at a hub market or haul it in.`;
    }
  } else if (nodes.length === 0) {
    blocker = 'No crew is ready to go. Crews rest for a while after an order.';
  } else if (chosenCrews.length === 0) {
    blocker = 'Pick at least one crew.';
  } else if (selectedCarrierMissing) {
    blocker = 'The selected carrier is no longer available here. Choose another or go on foot.';
  } else if (tooMany) {
    blocker = `That carrier seats ${String(seats)}. Pick fewer crews or a bigger carrier.`;
  } else if (draft.kind === 'raid' && !street) {
    blocker = 'This plot has no street to wait on.';
  } else if (draft.kind === 'job') {
    if (!job) blocker = 'That job is gone. Pick another from the list.';
    else if (
      job.kind === 'courier' &&
      job.good &&
      stock &&
      toUnits(stock[job.good]) < (job.qty ?? 0)
    )
      blocker = `This warehouse does not hold the ${formatUnits(job.qty ?? 0)} ${job.good} to carry. Pick another plot or another job.`;
  } else if (!route) {
    blocker =
      avoidAmbushes && fastestRoute
        ? messageFor('no_clear_route')
        : 'There is no street route there.';
  } else if (draft.kind === 'siege' && target && 'protected' in target && target.protected) {
    blocker = 'This district is still under newcomer protection.';
  } else if (draft.kind === 'settle') {
    const have = stock ? toUnits(stock.supplies) : 0;
    if (target?.relation !== 'visible' || !target.open || target.settling) {
      blocker = 'The primary plot is no longer open. Pick a different plot.';
    } else if (backupPlot && !backup) {
      blocker = 'The backup plot is no longer open. Choose a different backup or remove it.';
    } else if (have < balance.settle.supplies)
      blocker = `Settling takes ${String(balance.settle.supplies)} supplies from this warehouse, which holds ${formatUnits(have)}. Buy more at a hub market or haul them in.`;
  } else if (draft.kind === 'haul') {
    if (accepting && (!contract || contract.offerEndsMs <= nowMs))
      blocker = 'This offer is no longer open.';
    else if (accepting && contract?.status !== 'open')
      blocker = 'This offer was already taken. Open the contract again to see its current status.';
    else if (offerBlocker) blocker = offerBlocker;
    else if (accepting && contract && Math.floor(cargo[contract.good] ?? 0) !== contract.qty)
      blocker = `Accepting with dispatch requires exactly ${formatUnits(contract.qty)} ${contract.good} in this haul.`;
    else if (accepting && contract && route.durationMs >= offerWindow(contract))
      blocker =
        'This trip would be late. Pick a closer station or a faster carrier to accept and haul at once.';
    else if (cargoTotal === 0) blocker = 'Choose something to carry.';
    else if (cargoTotal > carry) blocker = `This carrier holds ${String(carry)} units.`;
    else if (contract && GOOD_KEYS.some((g) => g !== contract.good && (cargo[g] ?? 0) > 0))
      blocker = messageFor('wrong_cargo');
    else if (stock && GOOD_KEYS.some((g) => toUnits(stock[g]) < (cargo[g] ?? 0)))
      blocker = 'The source warehouse does not hold that much.';
    else if (saleQuote && 'error' in saleQuote) blocker = saleQuote.error;
  }
  if (blocker === null && noFuel) {
    blocker = `This ${returnHome ? 'round trip' : backup ? 'plan with a backup' : 'trip'} burns ${powerText(fuel.units)} power and your warehouses do not hold it. ${returnHome ? 'Buy power, turn off automatic return, or go on foot.' : backup ? 'Buy power, change the backup, or go on foot.' : 'Buy power first, or go on foot.'}`;
  }

  const fogged = draft.kind === 'siege' && target?.relation === 'remembered';
  const intel = draft.kind === 'siege' ? currentScoutIntel(target, nowMs) : null;
  const neutralTarget =
    !!target && 'owner' in target && (target.owner === 'neutral' || target.owner === '');
  const odds = (() => {
    if (draft.kind !== 'siege' || !target || target.relation === 'remembered') return null;
    const defenderCount = seenDefenders(target);
    const owner = 'owner' in target ? target.owner : '';
    const leader = view.standings.find((s) => s.rank === 1)?.playerId === owner;
    const neutral = owner === 'neutral' || owner === '';
    return siegeOdds({
      attackers: chosenCrews.map((c) => c.strength),
      defenderCount,
      leader,
      neutral,
      ...(intel
        ? {
            wallsLevel: intel.wallsLevel,
            pullback: intel.stance === 'pullback',
            breachBonus: intel.wallsLevel > 0 && !neutral ? breachBonus : 0,
          }
        : {}),
    });
  })();
  const settleDuration =
    draft.kind === 'settle'
      ? rushed(view, nowMs + (route?.durationMs ?? 0), balance.settle.hours * MS_PER_HOUR)
      : null;
  const captureDuration =
    odds && Number.isFinite(odds.hoursToCapture) ? odds.hoursToCapture * MS_PER_HOUR : null;
  const fieldDuration = captureDuration ?? settleDuration;
  const finishIn = route && fieldDuration !== null ? route.durationMs + fieldDuration : null;
  const backupEta =
    route && backup ? route.durationMs + travelMs(backup.lengthM, kind, nextLegWear) : null;
  const backupFinishIn =
    backupEta === null
      ? null
      : backupEta + rushed(view, nowMs + backupEta, balance.settle.hours * MS_PER_HOUR);

  const cargoCost = (g: (typeof GOOD_KEYS)[number]): number | null =>
    source
      ? costOf(view, sourceDistrict?.relation === 'own' ? 'districts' : 'stash', source, g)
      : null;

  const toggle = (id: string) => {
    setPicked(crewIds.includes(id) ? crewIds.filter((x) => x !== id) : [...crewIds, id]);
  };

  const confirm = async () => {
    if (!order || blocker) return;
    setBusy(true);
    try {
      if (await onConfirm(order)) onClose();
    } finally {
      setBusy(false);
    }
  };

  const level = (own?.buildings.find((b) => b.type === building)?.level ?? 0) + 1;
  const cost = buildCost(building, level);
  const buildRush = rushed(view, nowMs, 600_000) < 600_000;

  const carrierPicker = (
    <label className={styles['field']}>
      <span className={styles['cap']}>CARRIER</span>
      <select
        value={carrierId ?? ''}
        onChange={(e) => {
          setCarrierId(e.target.value === '' ? null : e.target.value);
        }}
      >
        {selectedCarrierMissing && (
          <option value={carrierId ?? ''} disabled>
            Carrier no longer available
          </option>
        )}
        <option value="">On foot (1 seat)</option>
        {carriers.map((c) => (
          <option key={c.id} value={c.id}>
            {carrierLabel(view, c.id)} ({seatsFor(c.kind)} seats)
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <Panel
      title={accepting ? 'Accept and deliver' : TITLES[draft.kind]}
      tag={(target?.name ?? draft.districtId).toUpperCase()}
      className={styles['card']}
    >
      <div className={styles['stack']}>
        {draft.kind === 'build' ? (
          <>
            <fieldset className={styles['field']}>
              <legend>BUILDING</legend>
              {BUILD_CHOICES.map((b) => (
                <label key={b} className={styles['opt']}>
                  <input
                    type="radio"
                    name="building"
                    checked={building === b}
                    onChange={() => {
                      setBuilding(b);
                    }}
                  />
                  <span>{buildingLabel(b).toUpperCase()}</span>
                  <small>{BUILDING_HELP[b]}</small>
                </label>
              ))}
            </fieldset>
            <p className={styles['line']}>
              Level {level} costs{' '}
              {GOOD_KEYS.filter((g) => cost[g] > 0)
                .map((g) => `${formatUnits(toUnits(cost[g]))} ${g}`)
                .join(', ')}{' '}
              from this warehouse, and takes{' '}
              {formatEta(rushed(view, nowMs, buildDurationMs(building, level)))}
              {buildRush ? ' (newcomer rush)' : ''}.
            </p>
          </>
        ) : (
          <>
            {nodes.length > 1 && (
              <label className={styles['field']}>
                <span className={styles['cap']}>FROM</span>
                <select
                  value={source ?? ''}
                  onChange={(e) => {
                    setFrom(e.target.value);
                    const trip =
                      draft.kind === 'settle'
                        ? settlementDeparture(
                            view,
                            [e.target.value],
                            draft.districtId,
                            e.target.value,
                          )
                        : null;
                    setCarrierId(trip?.carrierId ?? null);
                    setPicked(null);
                  }}
                >
                  {nodes.map((n) => (
                    <option key={n} value={n}>
                      {view.districts[n]?.name ?? n}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {source && nodes.length === 1 && (
              <p className={styles['line']}>From {view.districts[source]?.name ?? source}.</p>
            )}
            {draft.kind === 'move' && own && (
              <p className={styles['line']}>Arriving crews join this district's garrison.</p>
            )}
            {draft.kind === 'raid' && (
              <label className={styles['field']}>
                <span className={styles['cap']}>STREET</span>
                <select
                  value={Math.min(streetIdx, streets.length - 1)}
                  onChange={(e) => {
                    setStreetIdx(Number(e.target.value));
                  }}
                >
                  {streets.map((st, i) => (
                    <option key={`${st.a}-${st.b}`} value={i}>
                      To {view.districts[st.other]?.name ?? st.other} (
                      {String(Math.round(st.lengthM))} m)
                    </option>
                  ))}
                </select>
              </label>
            )}
            {isHaul && carrierPicker}
            <fieldset className={styles['field']}>
              <legend>{isHaul ? 'DRIVER & ESCORTS' : 'CREWS'}</legend>
              {crews.length === 0 && <small>No crews ready here.</small>}
              {crews.map((c) => {
                const seat = chosenCrews.findIndex(({ id }) => id === c.id);
                return (
                  <label key={c.id} className={styles['opt']}>
                    <input
                      id={`${crewPickerId}-${c.id}`}
                      type="checkbox"
                      checked={seat !== -1}
                      onChange={() => {
                        toggle(c.id);
                      }}
                    />
                    <span>{crewLabel(view, c.id)} </span>
                    <small>
                      {isHaul && seat >= 0 && (
                        <strong>{seat === 0 ? 'Driver' : 'Escort'} · </strong>
                      )}
                      strength {c.strength}
                      {c.kit ? ` / ${kitName(c.kit)}` : ''}
                    </small>
                  </label>
                );
              })}
              {isHaul && (
                <div className={styles['escorts']}>
                  <p className={styles['line']} aria-live="polite" data-testid="escort-hint">
                    {tooMany
                      ? 'Not enough seats for every selected crew. Choose a larger carrier or remove a crew.'
                      : chosenCrews.length > 1
                        ? `${String(chosenCrews.length - 1)} ${chosenCrews.length === 2 ? 'escort' : 'escorts'} selected. Escorts help defend the cargo if the haul is raided.`
                        : seats < 2
                          ? 'No escort. Choose a carrier with at least two seats to bring one.'
                          : chosenCrews.length === 0
                            ? 'Pick a driver first. Additional crews ride as escorts.'
                            : nextEscort
                              ? 'No escort selected. Pick another crew to help defend the cargo.'
                              : 'No other crews are ready at the departure district to escort this haul.'}
                  </p>
                  {nextEscort && (
                    <Button
                      onClick={() => {
                        document.getElementById(`${crewPickerId}-${nextEscort.id}`)?.focus();
                        toggle(nextEscort.id);
                      }}
                    >
                      Add escort: {crewLabel(view, nextEscort.id)}
                    </Button>
                  )}
                </div>
              )}
            </fieldset>
            <p className={styles['line']} data-testid="crew-count">
              {chosenCrews.length === 0
                ? 'No crew picked: tick one above.'
                : `${String(chosenCrews.length)} crew picked: ${chosenCrews.map((c) => crewLabel(view, c.id)).join(', ')}.`}
            </p>
            {!isHaul && carrierPicker}
            {draft.kind === 'haul' && source && (
              <CarrierCompare
                options={compareCarriers(
                  view,
                  source,
                  draft.districtId,
                  cargoTotal,
                  route?.lengthM ?? null,
                )}
                chosen={kind}
                suggestion={
                  !avoidAmbushes && carrierId === suggestion?.carrierId
                    ? (suggestion?.text ?? null)
                    : null
                }
              />
            )}
            {draft.kind === 'haul' && (
              <fieldset className={styles['field']}>
                <legend>
                  CARGO ({cargoTotal}/{carry})
                </legend>
                <div className={styles['cargo']}>
                  {GOOD_KEYS.map((g) => (
                    <label key={g}>
                      <span>{g.toUpperCase()}</span>
                      <input
                        type="number"
                        min={0}
                        max={carry}
                        value={cargo[g] ?? 0}
                        onChange={(e) => {
                          setCargo({
                            ...cargo,
                            [g]: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                          });
                        }}
                      />
                      {stock && <small>of {formatUnits(toUnits(stock[g]))}</small>}
                      {cargoCost(g) !== null && (
                        <small data-testid="cargo-cost">
                          your cost {credits(cargoCost(g) ?? 0)}
                        </small>
                      )}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {draft.kind === 'scout' && (
              <p className={styles['line']}>
                See this district’s walls and defensive stance for{' '}
                {kind === 'lookout' ? balance.scout.lookoutRevealHours : balance.scout.revealHours}{' '}
                hours after arrival.
              </p>
            )}
            {contract && (
              <p className={styles['line']} data-testid="contract-line">
                For contract: {contractSentence(view, contract)}
              </p>
            )}
            {accepting && contract && (
              <p className={styles['line']}>
                The offer is accepted only when this full haul can leave and is expected to arrive
                within {formatEta(offerWindow(contract))}. Planning does not take the offer or pay
                its deposit.
              </p>
            )}
            {draft.kind === 'haul' && (fastestAmbush || avoidAmbushes) && (
              <div className={styles['field']}>
                <label className={styles['opt']}>
                  <input
                    type="checkbox"
                    checked={avoidAmbushes}
                    disabled={!cautiousRoute && !avoidAmbushes}
                    onChange={(event) => setAvoidAmbushes(event.target.checked)}
                  />
                  <span>Avoid spotted ambush streets</span>
                </label>
                <p className={styles['line']}>
                  {!cautiousRoute
                    ? 'No detour is available. Wait, bring an escort, or risk the shortest route.'
                    : fastestAmbush
                      ? `${addedTime > 0 ? `Adds ${formatEta(addedTime)} each way at current speed. ` : 'A different route takes about the same time. '}This only avoids ambushes you can see now.`
                      : 'The shortest route has no spotted ambush right now.'}
                </p>
              </div>
            )}
            {canReturn && (
              <div className={styles['field']}>
                <label className={styles['opt']}>
                  <input
                    type="checkbox"
                    checked={returnHome}
                    onChange={(event) => setWantsReturn(event.target.checked)}
                  />
                  <span>Return empty after delivery</span>
                </label>
                {returnHome && (
                  <p className={styles['line']}>
                    {contract
                      ? 'Deliver the contract cargo and head straight back. Anything not delivered stays in the hub stash. '
                      : saleDraft
                        ? 'The sale listing is attempted at the hub before the crew returns. Other cargo stays there. '
                        : 'Cargo stays in the hub stash for you to sell or collect later. The crew heads back without another order. '}
                    {backIn !== null && (
                      <>Estimated back in {formatEta(backIn)}, including both legs. </>
                    )}
                    If you lose the starting district before the return begins, the crew stays at
                    the hub.
                    {fuel && fuel.units > 0 && ' Fuel is paid at dispatch and is not refunded.'}
                  </p>
                )}
              </div>
            )}
            {saleHub && (
              <HaulSaleFields
                view={view}
                hub={saleHub}
                cargo={cargo}
                draft={saleDraft}
                onChange={setSaleDraft}
              />
            )}
            {storageTarget && cargoTotal > 0 && (
              <div className={styles['field']}>
                <label className={styles['field']}>
                  <span className={styles['cap']}>If the destination warehouse is full</span>
                  <select
                    value={makeRoom ?? ''}
                    onChange={(event) =>
                      setRoomGood(GOOD_KEYS.find((g) => g === event.target.value) ?? '')
                    }
                  >
                    <option value="">Keep all existing stock</option>
                    {spaceOptions.map((good) => (
                      <option key={good} value={good}>
                        Make room with {good}
                      </option>
                    ))}
                  </select>
                </label>
                <p className={styles['line']}>
                  Room for {formatUnits(Math.floor(spaceNow))} whole units at {storageTarget.name}{' '}
                  now. Stock may change before arrival.{' '}
                  {makeRoom
                    ? `Discard only the ${makeRoom} needed to fit this cargo, up to ${formatUnits(cargoTotal)} units. No other stock is discarded.`
                    : 'Cargo that does not fit is lost. You can choose a stockpile to make room if needed.'}
                </p>
              </div>
            )}
            {fuel && fuel.units > 0 && (
              <p className={styles['line']} data-testid="fuel-line">
                {returnHome
                  ? 'Fuel for both legs: '
                  : backup
                    ? 'Fuel including backup: '
                    : 'Fuel: '}
                <b>{powerText(fuel.units)} power</b> from your warehouses.
              </p>
            )}
            {draft.kind === 'haul' && sale && hubDest && !saleQuote && (
              <p className={styles['line']} data-testid="sale-line">
                Sell at {view.districts[hubDest]?.name ?? hubDest}: about{' '}
                <b>{signedCredits(sale.netCents)} cr</b> after fuel.
              </p>
            )}
            {draft.kind === 'raid' && (
              <>
                <div className={styles['field']}>
                  <span className={styles['cap']}>WAIT</span>
                  <div className={styles['stepper']}>
                    <Button
                      aria-label="Wait one hour less"
                      disabled={hours <= 1}
                      onClick={() => {
                        setHours(Math.max(1, hours - 1));
                      }}
                    >
                      -
                    </Button>
                    <span data-testid="raid-hours">{String(hours)} h</span>
                    <Button
                      aria-label="Wait one hour more"
                      disabled={hours >= 8}
                      onClick={() => {
                        setHours(Math.min(8, hours + 1));
                      }}
                    >
                      +
                    </Button>
                  </div>
                </div>
                <p className={styles['line']} data-testid="raid-help">
                  Crews wait between the two plots and strike the first enemy haul that passes.
                  Raiders steal up to 40% of its cargo.
                </p>
              </>
            )}
            {job && (
              <div className={styles['field']} data-testid="job-card">
                <span className={styles['cap']}>{JOB_NAMES[job.kind].toUpperCase()}</span>
                <span className={styles['line']}>{jobSentence(job)}</span>
                <span className={styles['line']}>
                  Pays {jobPay(job)}. Takes{' '}
                  {carrierId ? `${String(jobMinutes(job, true))} min` : jobDuration(job)}.
                </span>
                <span className={styles['line']}>{jobRisk(job)}</span>
              </div>
            )}
            <p className={styles['line']} data-testid="eta">
              {draft.kind === 'job'
                ? 'The crew rests when the errand ends.'
                : route
                  ? draft.kind === 'raid' && route.lengthM < 1
                    ? 'Crews are in place at once.'
                    : `${avoidAmbushes && fastestAmbush ? 'Detour ETA' : 'ETA'} ${formatEta(route.durationMs)} over ${String(Math.round(route.lengthM))} m${slowText(carrierWear.slowPercent) ? ` (${slowText(carrierWear.slowPercent) ?? ''}, worn)` : ''}`
                  : 'No route'}
            </p>
            {draft.kind === 'haul' && contract && route && (
              <LateWarning text={lateWarning(contract, route.durationMs, nowMs)} />
            )}
            {knownAmbush && (
              <p className={styles['warn']} role="alert" data-testid="ambush-warning">
                {AMBUSH_ROUTE_WARNING}
              </p>
            )}
            {defenseWarning && (
              <p className={styles['warn']} role="alert" data-testid="garrison-warning">
                {defenseWarning}
              </p>
            )}
            {settleDuration !== null && (
              <p className={styles['line']} data-testid="settle-cost">
                Costs {balance.settle.supplies} supplies from this warehouse. The plot is yours{' '}
                {formatEta(settleDuration)} after the crew arrives, if it holds. Another crew can
                reach it first.
              </p>
            )}
            {draft.kind === 'settle' && (backups.length > 0 || backupPlot) && (
              <div className={styles['field']}>
                <label className={styles['field']}>
                  <span className={styles['cap']}>BACKUP PLOT</span>
                  <select
                    value={backupPlot}
                    onChange={(event) => setBackupPlot(event.target.value)}
                  >
                    <option value="">No backup plot</option>
                    {backupPlot && !backup && (
                      <option value={backupPlot} disabled>
                        No longer open
                      </option>
                    )}
                    {backups.map(({ district, lengthM }) => (
                      <option key={district.id} value={district.id}>
                        {district.name} (+{formatUnits(lengthM)} m)
                      </option>
                    ))}
                  </select>
                </label>
                {backupFinishIn !== null && (
                  <>
                    <p className={styles['line']}>
                      If someone reaches the first plot before you, the crew can carry the same
                      supplies to this backup. You can recall before a redirect.
                      {kind !== 'foot' &&
                        ' Fuel for both legs is paid now even if the backup is unused.'}
                    </p>
                    <p className={styles['line']}>
                      Estimated finish if redirected: {formatEta(backupFinishIn)}, including travel.
                    </p>
                    {nowMs + backupFinishIn >= view.season.endMs &&
                      finishIn !== null &&
                      nowMs + finishIn < view.season.endMs && (
                        <LateWarning text="The backup plot would not be secured before this season ends." />
                      )}
                  </>
                )}
              </div>
            )}
            {finishIn !== null && (
              <>
                <p className={styles['line']} data-testid="estimated-finish">
                  Estimated finish in {formatEta(finishIn)}, including travel.
                </p>
                {nowMs + finishIn >= view.season.endMs && (
                  <LateWarning text="At this pace, the season will end before the district is secured." />
                )}
              </>
            )}
            {fogged && (
              <div className={styles['field']}>
                <span className={styles['cap']}>ODDS</span>
                <span className={styles['line']}>Odds unknown: scout first.</span>
              </div>
            )}
            {breachBonus > 0 && (
              <p className={styles['line']}>
                {neutralTarget
                  ? 'Breach kits do not help against the neutral guard.'
                  : intel
                    ? intel.wallsLevel > 0
                      ? `Breach kit adds a ${String(breachBonus)}% base siege-speed bonus against these walls.`
                      : 'Breach kit is inactive here because there are no walls.'
                    : `Breach kit gives a ${String(breachBonus)}% base siege-speed bonus only against a walled rival.${odds ? ' Unscouted walls and the kit bonus are not included in the estimate.' : ''}`}
              </p>
            )}
            {odds && (
              <div className={styles['field']}>
                <span className={styles['cap']}>ODDS {odds.estimated ? '(ESTIMATE)' : ''}</span>
                {intel && (
                  <span className={styles['line']}>Live scout intel: {fortifications(intel)}</span>
                )}
                {Number.isFinite(odds.hoursToCapture) ? (
                  <>
                    <Bar value={odds.edge} faction="raider" label="Attacker edge" />
                    <span className={styles['line']}>
                      {Math.round(odds.edge * 100)}% edge. About {formatHours(odds.hoursToCapture)}{' '}
                      to capture if it holds.
                    </span>
                  </>
                ) : (
                  <span className={styles['line']}>Pick a crew to see the odds.</span>
                )}
              </div>
            )}
          </>
        )}
        {blocker && (
          <p className={styles['blocker']} role="alert" data-testid="blocker">
            {blocker}
          </p>
        )}
        {powerMarket && onBuyPower && source && (
          <div className={styles['actions']}>
            <Button
              variant="primary"
              onClick={() => {
                onBuyPower(powerMarket, source);
              }}
            >
              BUY POWER
            </Button>
          </div>
        )}
        <div className={styles['actions']}>
          <Button onClick={onClose}>CANCEL</Button>
          <Button
            variant={draft.kind === 'siege' || draft.kind === 'raid' ? 'danger' : 'primary'}
            disabled={busy || order === null || blocker !== null}
            onClick={() => {
              void confirm();
            }}
          >
            {accepting ? 'ACCEPT AND HAUL' : CONFIRM[draft.kind]}
          </Button>
        </div>
      </div>
    </Panel>
  );
}

function LateWarning({ text }: { readonly text: string | null }) {
  return text ? (
    <p className={styles['warn']} role="alert" data-testid="late-warning">
      {text}
    </p>
  ) : null;
}

/** What a player can build, in the order the card lists it. */
const BUILD_CHOICES = [
  'workshop',
  'depot',
  'walls',
  'watchtower',
  'garage',
  'quarters',
] as const satisfies readonly BuildingType[];

const BUILDING_HELP: Record<(typeof BUILD_CHOICES)[number], string> = {
  workshop: `+${String(balance.production.workshopBonusPercent)}% output per level`,
  depot: `+${String(balance.warehouse.depotBonusPerLevel)} storage per level`,
  walls: `+${String(balance.siege.wallsPercentPerLevel)}% defence per level`,
  watchtower: 'See 2 streets further and get warned when someone sets an ambush nearby.',
  garage: 'Repairs your carriers 4× faster; Runners bought here are cheaper.',
  quarters: `Recruits need ${String(balance.recruit.supplies - recruitSuppliesAt({ buildings: [{ type: 'quarters', level: 1 }] }))} fewer supplies per level here. Credits and training time stay the same.`,
};
