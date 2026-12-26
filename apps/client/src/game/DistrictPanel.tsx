import type { ContractView, DistrictView, PlayerView } from '@nexum/contracts';
import {
  balance,
  buildingLevel,
  bulwarkDefenceBonus,
  recruitSuppliesAt,
  toUnits,
  type BuildingType,
} from '@nexum/sim';
import { useId, useState } from 'react';
import { Bar, Button, Chip, Gauge, Panel, StanceSwitch, Tag, type Tone } from '../ui';
import { cx } from '../ui/util';
import {
  carrierLabel,
  carrierKindLabel,
  buildingLabel,
  carriersAt,
  crewLabel,
  crewsAt,
  fromKitStance,
  GOOD_KEYS,
  ownDistricts,
  isOwn,
  warehouseGood,
  NEARLY_FULL,
  nearby,
  productionPerHour,
  storageFill,
  toKitStance,
  warehouseCapacity,
  type OwnDistrict,
} from './derive';
import { costOf, nearestHub, taxNotice } from './economy';
import { credits } from './market';
import { crewName, empireSummary, formatEta, streetEnds, type CrewNames } from './derive';
import { ambushesAt, clearUnderway } from './clearAmbush';
import { formatUnits } from './feed';
import { FleetShop, type BuyCarrier } from './FleetShop';
import { JobsPanel } from './JobsPanel';
import { kitName } from './kitName';
import { planRelief } from './relief';
import { currentScoutIntel, fortifications } from './scoutIntel';
import { MyContracts } from './MyContracts';
import type { JobOffer } from './streetJobs';
import { fullInMs, surplusHaulDraft } from './surplus';
import type { OrderDraft } from './store';
import { maxLevelFor } from './wear';
import { WearMeter } from './WearMeter';
import styles from './DistrictPanel.module.css';

export const GOOD_TONE: Readonly<Record<(typeof GOOD_KEYS)[number], Tone>> = {
  parts: 'accentAlt',
  power: 'warn',
  data: 'special',
  supplies: 'ok',
};

export interface DistrictPanelProps {
  readonly onExpand?: ((trigger: HTMLButtonElement) => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly view: PlayerView;
  readonly districtId: string | null;
  readonly names?: CrewNames | undefined;
  readonly nowMs: number;
  readonly onStance: (districtId: string, stance: 'hold' | 'pullback') => void;
  readonly onBuild: (districtId: string, building?: BuildingType) => void;
  readonly onRecruit?: ((districtId: string) => Promise<boolean>) | undefined;
  readonly onRelief?: ((draft: OrderDraft) => void) | undefined;
  readonly onStandby?: ((districtId: string) => void) | undefined;
  readonly onCrewKits?: ((districtId: string) => void) | undefined;
  readonly onCrewRoster?: (() => void) | undefined;
  readonly onFleetRoster?: (() => void) | undefined;
  /** Buys a carrier at this district. */
  readonly onBuyCarrier?: BuyCarrier | undefined;
  readonly onFly: (districtId: string) => void;
  /** Opens the market for a hub, optionally with a warehouse to haul purchases to. */
  readonly onMarket?: ((hubId: string, deliveryTo?: string) => void) | undefined;
  /** Opens the dossier of a rival. */
  readonly onRival?: ((playerId: string) => void) | undefined;
  /** Opens the haul card for a contract you took. */
  readonly onDeliver?: ((contract: ContractView) => void) | undefined;
  /** Opens a hub's contracts board. */
  readonly onBoard?: ((hubId: string) => void) | undefined;
  /** Opens the order card for a street job. */
  readonly onTakeJob?: ((job: JobOffer) => void) | undefined;
  /** Opens the Break it up card for a rival ambush you can see. */
  readonly onBreakUp?: ((ambushId: string) => void) | undefined;
  /** Opens a prefilled haul that sells a full warehouse's surplus at the nearest hub. */
  readonly onHaulSurplus?: ((draft: OrderDraft) => void) | undefined;
  /** Opens the settle card for an open frontier plot. */
  readonly onSettle?: ((districtId: string) => void) | undefined;
}

const relationLabel = (d: DistrictView, me: string): string => {
  if (d.relation === 'own') return 'YOURS';
  if (d.relation === 'hub') return 'HUB';
  if (d.relation === 'remembered') return 'REMEMBERED';
  return d.owner === '' || d.owner === 'neutral' ? 'FREE' : d.owner === me ? 'YOURS' : 'RIVAL';
};

/** The right column: the selected district, what is in it, and what you can do there. */
export function DistrictPanel({
  onExpand,
  onClose,
  view,
  names = {},
  districtId,
  nowMs,
  onStance,
  onBuild,
  onRecruit,
  onRelief,
  onStandby,
  onCrewKits,
  onCrewRoster,
  onFleetRoster,
  onBuyCarrier,
  onFly,
  onMarket,
  onRival,
  onDeliver,
  onBoard,
  onTakeJob,
  onBreakUp,
  onHaulSurplus,
  onSettle,
}: DistrictPanelProps) {
  const d = districtId ? view.districts[districtId] : undefined;
  if (!d)
    return (
      <Empire
        onExpand={onExpand}
        onClose={onClose}
        view={view}
        nowMs={nowMs}
        onFly={onFly}
        onDeliver={onDeliver}
        onBoard={onBoard}
        onTakeJob={onTakeJob}
        onCrewRoster={onCrewRoster}
        onFleetRoster={onFleetRoster}
        onMarket={onMarket}
      />
    );
  return (
    <Panel
      title={d.name}
      onExpand={onExpand}
      onClose={onClose}
      tag={`${d.kind.toUpperCase()} / ${relationLabel(d, view.playerId)}`}
      className={styles['panel']}
    >
      {isOwn(d) ? (
        <Own
          d={d}
          view={view}
          nowMs={nowMs}
          onStance={onStance}
          onBuild={onBuild}
          onRecruit={onRecruit}
          onRelief={onRelief}
          onStandby={onStandby}
          onCrewKits={onCrewKits}
          onCrewRoster={onCrewRoster}
          onFleetRoster={onFleetRoster}
          onBuyCarrier={onBuyCarrier}
          onTakeJob={onTakeJob}
          onHaulSurplus={onHaulSurplus}
          onMarket={onMarket}
        />
      ) : d.relation === 'remembered' ? (
        <p className={styles['empty']}>
          Last seen under{' '}
          {d.lastKnownOwner && onRival ? (
            <RivalLink id={d.lastKnownOwner} me={view.playerId} names={names} onRival={onRival} />
          ) : d.lastKnownOwner ? (
            crewName(names, d.lastKnownOwner)
          ) : (
            'nobody'
          )}
          . Send a scout to see it now.
        </p>
      ) : (
        <Seen
          d={d}
          me={view.playerId}
          nowMs={nowMs}
          names={names}
          onMarket={onMarket}
          onRival={onRival}
          onSettle={onSettle}
        />
      )}
      {onBreakUp && <Ambushes view={view} id={d.id} nowMs={nowMs} onBreakUp={onBreakUp} />}
      <Nearby view={view} id={d.id} onFly={onFly} />
    </Panel>
  );
}

function status(d: OwnDistrict, nowMs: number): { label: string; tone: Tone }[] {
  const out: { label: string; tone: Tone }[] = [];
  if (d.siege) out.push({ label: 'UNDER SIEGE', tone: 'danger' });
  if (d.protectedUntilMs !== undefined && d.protectedUntilMs > nowMs)
    out.push({ label: 'PROTECTED', tone: 'ok' });
  if (d.construction) out.push({ label: 'BUILDING', tone: 'accentAlt' });
  if (d.overflowing) out.push({ label: 'FULL', tone: 'warn' });
  else if (storageFill(d) >= NEARLY_FULL) out.push({ label: 'STORAGE NEARLY FULL', tone: 'warn' });
  if (d.frontier !== 'built') out.push({ label: d.frontier.toUpperCase(), tone: 'special' });
  if (out.length === 0) out.push({ label: 'QUIET', tone: 'accent' });
  return out;
}

function Own({
  d,
  view,
  nowMs,
  onStance,
  onBuild,
  onRecruit,
  onRelief,
  onStandby,
  onCrewKits,
  onCrewRoster,
  onFleetRoster,
  onBuyCarrier,
  onTakeJob,
  onHaulSurplus,
  onMarket,
}: Pick<
  DistrictPanelProps,
  | 'view'
  | 'nowMs'
  | 'onStance'
  | 'onBuild'
  | 'onRecruit'
  | 'onRelief'
  | 'onStandby'
  | 'onCrewKits'
  | 'onCrewRoster'
  | 'onFleetRoster'
  | 'onBuyCarrier'
  | 'onTakeJob'
  | 'onHaulSurplus'
  | 'onMarket'
> & {
  d: OwnDistrict;
}) {
  const crews = crewsAt(view, d.id);
  const garrisonKitBonus = bulwarkDefenceBonus(
    crews.filter((crew) => d.garrison.includes(crew.id)),
    d.stance === 'hold',
  );
  const carriers = carriersAt(view, d.id);
  const relief = onRelief && d.siege ? planRelief(view, d.id, nowMs) : null;
  const reserve = view.self.reserve;
  const reserveHere = reserve?.target === d.id;
  const standby =
    onStandby &&
    (reserveHere ||
      (!d.siege &&
        Object.values(view.districts).some((other) => isOwn(other) && other.id !== d.id)));
  const cap = warehouseCapacity(d);
  const rate = productionPerHour(d);
  const good = warehouseGood(d.kind);
  const maxed =
    d.buildings.length >= d.slots && d.buildings.every((b) => b.level >= maxLevelFor(b.type));
  const empty = Math.max(0, d.slots - d.buildings.length);
  const quarters = buildingLevel(d, 'quarters');
  const fullEta = fullInMs(d);
  const surplus =
    d.overflowing || storageFill(d) >= NEARLY_FULL ? surplusHaulDraft(view, d, nowMs) : null;
  const market = onMarket ? nearestHub(view, d.id) : null;
  return (
    <div className={styles['stack']}>
      <div className={styles['chips']}>
        {status(d, nowMs).map((s) => (
          <span key={s.label} className={styles['status']} data-tone={s.tone}>
            {s.label}
          </span>
        ))}
      </div>
      {onTakeJob && <JobsPanel view={view} nowMs={nowMs} onTake={onTakeJob} />}
      {d.siege && (
        <div className={styles['block']}>
          <span className={styles['cap']}>CAPTURE BAR</span>
          <Bar value={d.siege.progress} faction="raider" segmented label="Capture progress" />
          {onRelief &&
            (relief ? (
              <>
                <Button onClick={() => onRelief(relief.draft)}>SEND RELIEF</Button>
                <small className={styles['hint']}>
                  Fastest available crew arrives in about {formatEta(relief.durationMs)}. Review it
                  before sending.
                </small>
              </>
            ) : (
              <small className={styles['hint']}>
                No crew is ready to send from a safe station.
              </small>
            ))}
        </div>
      )}
      {standby && onStandby && (
        <div className={styles['block']}>
          <Button onClick={() => onStandby(d.id)}>
            {reserveHere ? 'Manage standby relief' : 'Prepare standby relief'}
          </Button>
          {reserveHere && reserve && (
            <small className={styles['hint']}>
              {crewLabel(view, reserve.crewId)} is assigned to respond from{' '}
              {view.districts[reserve.from]?.name ?? 'another district'} if a siege begins.
            </small>
          )}
        </div>
      )}
      <div className={styles['block']}>
        <span className={styles['cap']}>PRODUCTION</span>
        <span className={styles['line']}>
          {rate > 0 && good ? `${formatUnits(rate)} ${good} / hour` : 'Nothing made here'}
        </span>
      </div>
      <Gauge
        label="WAREHOUSE"
        capacity={cap}
        segments={GOOD_KEYS.map((g) => ({
          id: g,
          units: Math.floor(toUnits(d.warehouse[g])),
          tone: GOOD_TONE[g],
        }))}
      />
      {fullEta !== null && (
        <small className={styles['hint']} data-testid="full-eta">
          Warehouse full in {formatEta(fullEta)}.
        </small>
      )}
      {d.overflowing && rate > 0 && good && (
        <small className={styles['hint']} data-testid="full-loss">
          Full, losing {formatUnits(rate)} {good} an hour.
        </small>
      )}
      {surplus && onHaulSurplus && (
        <Button
          onClick={() => {
            onHaulSurplus(surplus);
          }}
        >
          HAUL SURPLUS TO A HUB
        </Button>
      )}
      {market && onMarket && (
        <Button onClick={() => onMarket(market, d.id)}>Open nearest market</Button>
      )}
      <div className={styles['goods']}>
        {GOOD_KEYS.map((g) => (
          <Chip key={g} label={g.toUpperCase()} value={formatUnits(toUnits(d.warehouse[g]))} />
        ))}
      </div>
      {GOOD_KEYS.some((g) => costOf(view, 'districts', d.id, g) !== null) && (
        <span className={styles['line']} data-testid="your-cost">
          Your cost per unit:{' '}
          {GOOD_KEYS.flatMap((g) => {
            const c = costOf(view, 'districts', d.id, g);
            return c === null ? [] : [`${g} ${credits(c)}`];
          }).join(', ')}
          .
        </span>
      )}
      <div className={styles['block']}>
        <span className={styles['cap']}>BUILDINGS</span>
        <ul className={styles['slots']}>
          {d.buildings.map((b) => (
            <li key={b.type} className={styles['slot']}>
              <span>{buildingLabel(b.type).toUpperCase()}</span>
              <b>LV {b.level}</b>
            </li>
          ))}
          {d.construction && (
            <li className={cx(styles['slot'], styles['building'])}>
              <span>{buildingLabel(d.construction.building).toUpperCase()}</span>
              <b>
                LV {d.construction.level} in{' '}
                {formatEta(Math.max(0, d.construction.completesAtMs - nowMs))}
              </b>
            </li>
          )}
          {Array.from({ length: Math.max(0, empty - (d.construction ? 1 : 0)) }, (_, i) => (
            <li key={i} className={cx(styles['slot'], styles['free'])}>
              <span>EMPTY SLOT</span>
            </li>
          ))}
        </ul>
        <Button
          variant="primary"
          disabled={d.construction !== null || maxed}
          onClick={() => {
            onBuild(d.id);
          }}
        >
          BUILD
        </Button>
      </div>
      <div className={styles['block']}>
        <span className={styles['cap']}>HERE</span>
        <span className={styles['line']}>
          {crews.length} crew{crews.length === 1 ? '' : 's'}
          {crews.length > 0 &&
            ` (strength ${String(crews.reduce((n, c) => n + c.strength, 0))})`} / {carriers.length}{' '}
          carrier{carriers.length === 1 ? '' : 's'}
          {carriers.length > 0 &&
            `: ${carriers.map((c) => carrierKindLabel(c.kind).toLowerCase()).join(', ')}`}
        </span>
        {crews.some((crew) => crew.kit) && (
          <ul className={styles['wear-list']} aria-label="Equipped crew kits">
            {crews.map(({ id, kit }) =>
              kit ? (
                <li key={id} className={styles['line']}>
                  {crewLabel(view, id)} · {kitName(kit)}
                </li>
              ) : null,
            )}
          </ul>
        )}
        {carriers.some((c) => (c.wear ?? 0) > 0) && (
          <ul className={styles['wear-list']} data-testid="carrier-wear">
            {carriers
              .filter((c) => (c.wear ?? 0) > 0)
              .map((c) => (
                <li key={c.id} className={styles['wear-row']}>
                  <span>{carrierLabel(view, c.id)}</span>
                  <WearMeter wear={c.wear} label={carrierLabel(view, c.id)} />
                </li>
              ))}
          </ul>
        )}
        {crews
          .filter((c) => c.strength < balance.recruit.startStrength)
          .map((c) => (
            <small key={c.id} className={styles['hint']} data-testid="crew-mend">
              {crewLabel(view, c.id)} is hurt: {c.strength}/{balance.recruit.startStrength}, mending
              +1 every {String(balance.raid.mendHours)} h while it rests.
            </small>
          ))}
        {onRecruit && (
          <RecruitCrew district={d} creditsHeld={view.self.credits} onRecruit={onRecruit} />
        )}
        {onRecruit &&
          !d.construction &&
          (quarters > 0 || empty > 0) &&
          quarters < maxLevelFor('quarters') && (
            <Button onClick={() => onBuild(d.id, 'quarters')}>
              {quarters > 0
                ? `Plan Crew Quarters Lv ${String(quarters + 1)}`
                : 'Plan Crew Quarters'}
            </Button>
          )}
        {onCrewRoster && <Button onClick={onCrewRoster}>Your crews</Button>}
        {onCrewKits && <Button onClick={() => onCrewKits(d.id)}>CREW KITS</Button>}
      </div>
      <FleetShop
        district={d}
        view={view}
        onBuy={onBuyCarrier}
        onPlanGarage={() => onBuild(d.id, 'garage')}
        onRoster={onFleetRoster}
      />
      <div className={styles['block']}>
        <span className={styles['cap']}>STANCE</span>
        <StanceSwitch
          value={toKitStance(d.stance)}
          onChange={(s) => {
            onStance(d.id, fromKitStance(s));
          }}
        />
        <small className={styles['hint']}>
          Pull back halves your defence here but loses fewer crews if it falls. It takes effect at
          once.
        </small>
        {garrisonKitBonus > 0 && (
          <small className={styles['hint']}>
            Bulwark kits add {garrisonKitBonus} garrison strength before walls.
          </small>
        )}
      </div>
    </div>
  );
}

function RecruitCrew({
  district,
  creditsHeld,
  onRecruit,
}: {
  district: OwnDistrict;
  creditsHeld: number;
  onRecruit: (districtId: string) => Promise<boolean>;
}) {
  const hintId = useId();
  const [busy, setBusy] = useState(false);
  const { credits: price, readyMinutes } = balance.recruit;
  const supplies = recruitSuppliesAt(district);
  const quarters = buildingLevel(district, 'quarters');
  const creditShort = Math.ceil(price - toUnits(creditsHeld));
  const supplyShort = Math.ceil(supplies - toUnits(district.warehouse.supplies));
  const canRecruit = creditShort <= 0 && supplyShort <= 0;

  const recruit = async () => {
    setBusy(true);
    try {
      await onRecruit(district.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        disabled={busy || !canRecruit}
        aria-describedby={hintId}
        onClick={() => void recruit()}
      >
        {busy ? 'RECRUITING…' : `RECRUIT CREW · ${String(price)} CR`}
      </Button>
      <small className={styles['hint']} id={hintId}>
        Uses {supplies} supplies from this district
        {quarters > 0 ? ` with Crew Quarters Lv ${String(quarters)}` : ''}. Defends here immediately
        {district.siege && ', and can take losses now'}. Usually ready to travel in {readyMinutes}{' '}
        min.
        {creditShort > 0 && ` Need ${String(creditShort)} more credits.`}
        {supplyShort > 0 && ` Need ${String(supplyShort)} more supplies here.`}
      </small>
    </>
  );
}

/** A rival's name that opens their dossier; your own id is plain text. */
function RivalLink({
  id,
  me,
  names,
  onRival,
}: {
  id: string;
  me: string;
  names: CrewNames;
  onRival: (playerId: string) => void;
}) {
  if (id === me) return <>you</>;
  return (
    <button
      type="button"
      className={styles['rival']}
      onClick={() => {
        onRival(id);
      }}
    >
      {crewName(names, id)}
    </button>
  );
}

function Seen({
  d,
  me,
  nowMs,
  names,
  onMarket,
  onRival,
  onSettle,
}: {
  names: CrewNames;
  d: Exclude<DistrictView, { relation: 'own' | 'remembered' }>;
  me: string;
  nowMs: number;
  onMarket: DistrictPanelProps['onMarket'];
  onRival: DistrictPanelProps['onRival'];
  onSettle: DistrictPanelProps['onSettle'];
}) {
  const presence = Object.entries(d.presence);
  const unclaimed = d.owner === '' || d.owner === 'neutral';
  const intel = currentScoutIntel(d, nowMs);
  return (
    <div className={styles['stack']}>
      <div className={styles['chips']}>
        <Tag faction={unclaimed ? 'neutral' : 'rival'}>
          {unclaimed ? (
            d.open ? (
              'OPEN PLOT'
            ) : (
              'UNCLAIMED'
            )
          ) : d.owner && onRival ? (
            <RivalLink id={d.owner} me={me} names={names} onRival={onRival} />
          ) : d.owner ? (
            crewName(names, d.owner)
          ) : (
            'NO OWNER'
          )}
        </Tag>
        {d.relation === 'hub' && onMarket && (
          <Button
            variant="primary"
            onClick={() => {
              onMarket(d.id);
            }}
          >
            OPEN MARKET
          </Button>
        )}
        {d.settling && (
          <span className={styles['status']} data-tone="special">
            {d.settling.owner === me ? 'YOU ARE SETTLING' : 'BEING SETTLED'}
          </span>
        )}
        {d.protected && (
          <span className={styles['status']} data-tone="ok">
            PROTECTED
          </span>
        )}
        {d.siege && (
          <span className={styles['status']} data-tone="danger">
            UNDER SIEGE
          </span>
        )}
      </div>
      {d.siege && (
        <div className={styles['block']}>
          <span className={styles['cap']}>CAPTURE BAR - {crewName(names, d.siege.attacker)}</span>
          <Bar value={d.siege.progress} faction="raider" segmented label="Capture progress" />
        </div>
      )}
      {intel && (
        <div className={styles['block']}>
          <span className={styles['cap']}>LIVE SCOUT INTEL</span>
          <span className={styles['line']}>{fortifications(intel)}</span>
          <small className={styles['hint']}>
            Visible for {formatEta(intel.untilMs - nowMs)} more.
          </small>
        </div>
      )}
      <div className={styles['block']}>
        <span className={styles['cap']}>SEEN HERE</span>
        {presence.length === 0 ? (
          <span className={styles['line']}>No crews in sight.</span>
        ) : (
          presence.map(([who, n]) => (
            <span key={who} className={styles['line']}>
              {crewName(names, who)}: {n} crew{n === 1 ? '' : 's'}
            </span>
          ))
        )}
        {d.open && !d.settling && (
          <small className={styles['hint']}>
            Open frontier. Send a crew to settle it for {balance.settle.supplies} supplies.
          </small>
        )}
        {d.open && !d.settling && onSettle && (
          <Button
            onClick={() => {
              onSettle(d.id);
            }}
          >
            SETTLE
          </Button>
        )}
        {!unclaimed && (
          <small className={styles['hint']}>
            {intel
              ? 'Warehouse and other buildings are hidden by fog.'
              : 'Warehouse and buildings are hidden by fog.'}
          </small>
        )}
      </div>
    </div>
  );
}

/** Rival ambushes you can see on a street that ends here, each with the Break it up button. */
function Ambushes({
  view,
  id,
  nowMs,
  onBreakUp,
}: {
  view: PlayerView;
  id: string;
  nowMs: number;
  onBreakUp: (ambushId: string) => void;
}) {
  const seen = ambushesAt(view, id, nowMs);
  if (seen.length === 0) return null;
  const name = (x: string): string => view.districts[x]?.name ?? x;
  return (
    <div className={styles['block']} data-testid="ambush-list">
      <span className={styles['cap']}>SPOTTED AMBUSHES</span>
      {seen.map((a) => (
        <div key={a.id} className={styles['ambush']}>
          <span className={styles['line']}>
            Between {streetEnds(name(a.edge[0]), name(a.edge[1]))}, ends in{' '}
            {formatEta(a.untilMs - nowMs)}
          </span>
          {clearUnderway(view, a.id) ? (
            <span className={styles['line']}>Your crew is on the way.</span>
          ) : (
            <Button
              variant="danger"
              onClick={() => {
                onBreakUp(a.id);
              }}
            >
              BREAK IT UP
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

function Nearby({
  view,
  id,
  onFly,
}: {
  view: PlayerView;
  id: string;
  onFly: (districtId: string) => void;
}) {
  const list = nearby(view, id);
  if (list.length === 0) return null;
  return (
    <div className={styles['block']}>
      <span className={styles['cap']}>NEARBY</span>
      <ul className={styles['nearby']}>
        {list.map((n) => (
          <li key={n.id}>
            <button
              type="button"
              className={styles['near']}
              onClick={() => {
                onFly(n.id);
              }}
            >
              <span>{n.name}</span>
              <small>{relationLabel(n, view.playerId)}</small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Nothing selected: what the whole empire adds up to, and a way to jump to each district. */
function Empire({
  onExpand,
  onClose,
  view,
  nowMs,
  onFly,
  onDeliver,
  onBoard,
  onTakeJob,
  onCrewRoster,
  onFleetRoster,
  onMarket,
}: Pick<
  DistrictPanelProps,
  | 'onExpand'
  | 'onClose'
  | 'view'
  | 'nowMs'
  | 'onFly'
  | 'onDeliver'
  | 'onBoard'
  | 'onTakeJob'
  | 'onCrewRoster'
  | 'onFleetRoster'
  | 'onMarket'
>) {
  const e = empireSummary(view);
  const own = ownDistricts(view);
  const firstWarehouse = own[0];
  const market = onMarket && firstWarehouse ? nearestHub(view, firstWarehouse.id) : null;
  const worn = Object.values(view.carriers).filter(
    (c) => c.owner === view.playerId && (c.wear ?? 0) > 0,
  );
  return (
    <Panel
      title="Your empire"
      tag="NONE SELECTED"
      className={styles['panel']}
      onExpand={onExpand}
      onClose={onClose}
    >
      <div className={styles['stack']}>
        <div className={styles['chips']}>
          <Chip label="DISTRICTS" value={String(e.districts)} />
          <Chip label="CREWS" value={String(e.crews)} />
          <Chip label="CARRIERS" value={String(e.carriers)} />
        </div>
        {onCrewRoster && <Button onClick={onCrewRoster}>Your crews</Button>}
        {onFleetRoster && <Button onClick={onFleetRoster}>Your fleet</Button>}
        {market && firstWarehouse && onMarket && (
          <Button onClick={() => onMarket(market, firstWarehouse.id)}>Open nearest market</Button>
        )}
        {worn.length > 0 && (
          <div className={styles['block']}>
            <span className={styles['cap']}>WORN CARRIERS</span>
            <ul className={styles['wear-list']} data-testid="empire-wear">
              {worn.map((c) => (
                <li key={c.id} className={styles['wear-row']}>
                  <span>{carrierLabel(view, c.id)}</span>
                  <WearMeter wear={c.wear} label={carrierLabel(view, c.id)} />
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className={styles['block']}>
          <span className={styles['cap']}>INCOME PER HOUR</span>
          {e.totalPerHour > 0 ? (
            GOOD_KEYS.filter((g) => e.perHour[g] > 0).map((g) => (
              <span key={g} className={styles['line']}>
                {formatUnits(e.perHour[g])} {g}
              </span>
            ))
          ) : (
            <span className={styles['line']}>Nothing made yet.</span>
          )}
        </div>
        <div className={styles['block']}>
          <span className={styles['cap']}>UPKEEP</span>
          <span className={styles['line']} data-testid="tax-notice">
            {taxNotice(view)}
          </span>
        </div>
        {e.besieged > 0 && (
          <span className={styles['status']} data-tone="danger">
            {e.besieged} UNDER SIEGE
          </span>
        )}
        {onTakeJob && <JobsPanel view={view} nowMs={nowMs} onTake={onTakeJob} />}
        {onDeliver && (
          <MyContracts view={view} nowMs={nowMs} onDeliver={onDeliver} onBoard={onBoard} />
        )}
        <div className={styles['block']}>
          <span className={styles['cap']}>YOUR DISTRICTS</span>
          {own.map((d) => (
            <Button
              key={d.id}
              onClick={() => {
                onFly(d.id);
              }}
            >
              {d.name}
            </Button>
          ))}
        </div>
        <small className={styles['hint']}>
          Pick a district on the map or in the feed for details.
        </small>
      </div>
    </Panel>
  );
}
