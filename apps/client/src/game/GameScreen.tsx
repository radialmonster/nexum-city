import { useEffect, useMemo, useState } from 'react';
import type { ContractView, GoodName } from '@nexum/contracts';
import { balance, toUnits } from '@nexum/sim';
import { readyContractDeparture, starterHookCopy, unitsToSend } from './contracts';
import type { PlayerView as SimView } from '@nexum/sim';
import { Tabs } from '../ui';
import { api } from './api';
import { MapScreen } from '../map/MapScreen';
import { BattleReport } from './BattleReport';
import { buildDossier } from './rivalDossier';
import { buildReport } from './report';
import { buildRaidReport } from './raidReport';
import { RaidReport } from './RaidReportCard';
import { goodsText } from './feed';
import { ClearCard } from './ClearCard';
import { CrewKits } from './CrewKits';
import { CrewRoster } from './CrewRoster';
import { FleetRoster } from './FleetRoster';
import { FleetRecovery } from './FleetRecovery';
import { StandbyRelief } from './StandbyRelief';
import { CityRankings } from './CityRankings';
import { FieldGuide } from './FieldGuide';
import { Dossier } from './Dossier';
import { MarketPanel } from './MarketPanel';
import { DistrictPanel } from './DistrictPanel';
import { ACTIVITY_TITLE, FeedPanel, type ActivityScope } from './FeedPanel';
import { GameDialog } from './GameDialog';
import { AccountPanel, activeAlerts, AlertsPanel } from './CommandPanels';
import styles from './GameScreen.module.css';
import { OrderCard } from './OrderCard';
import { useCompact, useSession, useWallClock } from './sessionContext';
import { gameNow, useGame, useStore, type OrderDraft } from './store';
import { ORDERS_TITLE, Timeline } from './Timeline';
import { RushBanner } from './RushBanner';
import { TopBar } from './TopBar';
import { TestClock, useLocalTestClock } from './TestClock';
import { nextOwnTimer } from './testClockDue';
import type { JobOffer } from './streetJobs';
import { homeHint } from '../map/home';
import { finaleClock, isOwn, nearestOpenPlot, ownDistricts, readyNodes } from './derive';
import { nearestHub } from './economy';
import { SeasonEnd } from './SeasonEnd';
import { FIRST_STEPS_TITLE, FirstSteps } from './FirstSteps';
import { loadFirstSteps, mergeSteps, saveFirstSteps, type FirstStepsState } from './stepsStore';

type Drawer = 'map' | 'feed' | 'orders' | 'district';
type ExpandablePanel = 'activity' | 'district' | 'orders' | 'steps';

/** The playing field: top bar, feed, map, district panel and an empty slot for the timeline. */
/** Hourly price history for the price board (a stable function, so the trends load once). */
const loadHistory = (hub: string, good: GoodName) => api.history(hub, good);

export function GameScreen() {
  const session = useSession();
  const store = useStore();
  const state = useGame((s) => s);
  const wall = useWallClock();
  const clockRate = useLocalTestClock();
  const compact = useCompact();
  const [chosenDrawer, setDrawer] = useState<Drawer>('map');
  const [activityScope, setActivityScope] = useState<ActivityScope>('all');
  const [panelTrigger, setPanelTrigger] = useState<HTMLButtonElement | null>(null);
  const [route, setRoute] = useState<readonly string[] | null>(null);
  const [fuelRoute, setFuelRoute] = useState<readonly string[] | null>(null);
  const [fuelTrip, setFuelTrip] = useState<OrderDraft | null>(null);
  const [panel, setPanel] = useState<
    | {
        kind: 'market';
        request: number;
        hub: string;
        good?: GoodName;
        tab?: 'contracts';
        fuelFrom?: string;
        deliveryTo?: string;
      }
    | { kind: 'report'; seq: number }
    | { kind: 'dossier'; playerId: string }
    | { kind: 'clear'; ambushId: string }
    | { kind: 'alerts' }
    | { kind: 'crew-kits'; districtId: string }
    | { kind: 'crew-roster' }
    | { kind: 'fleet-roster' }
    | { kind: 'fleet-recovery'; carrierId: string }
    | { kind: 'standby'; districtId: string }
    | { kind: 'rankings' }
    | { kind: 'guide' }
    | { kind: ExpandablePanel }
    | { kind: 'account' }
    | null
  >(null);
  const [steps, setSteps] = useState<FirstStepsState>(() => loadFirstSteps(state.view?.playerId));
  const [endSeen, setEndSeen] = useState<number | null>(null);
  const { view, account } = state;

  useEffect(() => {
    const on = () => {
      session.markSeen();
    };
    window.addEventListener('pagehide', on);
    return () => {
      window.removeEventListener('pagehide', on);
    };
  }, [session]);

  // Any way of landing on your own plot (click, jump list, fly, auto-select) completes step one.
  const selectedIsOwn = !!view && state.selected !== null && isOwn(view.districts[state.selected]);
  const ownCount = view ? Object.values(view.districts).filter(isOwn).length : 0;
  const tookContract =
    !!view && Object.values(view.contracts).some((c) => c.taker === view.playerId);
  const playerId = view?.playerId;
  // Steps are sticky and saved per player: a step seen done never goes back to TODO.
  const shown = useMemo(
    () =>
      mergeSteps(playerId ? mergeSteps(steps, loadFirstSteps(playerId)) : steps, {
        selectedHome: selectedIsOwn,
        settled: ownCount > 1,
        tookContract,
      }),
    [steps, playerId, selectedIsOwn, ownCount, tookContract],
  );
  useEffect(() => {
    if (playerId) saveFirstSteps(shown, playerId);
  }, [shown, playerId]);

  const updateSteps = (patch: Partial<FirstStepsState>) => {
    const next = { ...shown, ...patch };
    setSteps(next);
    saveFirstSteps(next, playerId);
  };

  // Raid hits that arrive while the screen is open flash on the map; older history does not.
  const [flashFrom] = useState(() => Math.max(0, ...state.feed.map((f) => f.seq)));
  const flashes = useMemo(
    () =>
      state.feed
        .filter(
          (f) =>
            (f.event.kind === 'raid.hit' || f.event.kind === 'raid.evaded') && f.seq > flashFrom,
        )
        .flatMap((f) => {
          const [a, b] = f.event.districts;
          if (!a || !b) return [];
          const mine = f.event.actors[0] === playerId;
          if (f.event.kind === 'raid.evaded') {
            return [
              {
                key: String(f.seq),
                a,
                b,
                text: mine ? 'Runner slipped past' : 'Your Runner slipped past',
                tone: mine ? ('warn' as const) : ('ok' as const),
              },
            ];
          }
          const lost = goodsText(f.event.data, 'stolen') ?? 'nothing';
          return [
            {
              key: String(f.seq),
              a,
              b,
              text: mine ? `Ambush hit: +${lost}` : `Raid hit: -${lost}`,
            },
          ];
        }),
    [state.feed, flashFrom, playerId],
  );
  const home = view ? ownDistricts(view)[0] : undefined;
  const openPlot = useMemo(
    () => (view && home ? nearestOpenPlot(view, home.id) : null),
    [view, home],
  );
  if (!view || !account) return null;
  const nowMs = gameNow(state, wall, clockRate ?? 1);
  const alerts = activeAlerts(view, nowMs, state.names);
  const select = (id: string | null) => {
    store.dispatch({ type: 'select', id });
  };
  const fly = (id: string) => {
    store.dispatch({ type: 'fly', id });
    setDrawer('map');
  };
  /** From inside the district panel: select and recentre, but stay on the panel (phone drawer). */
  const flyInPanel = (id: string) => {
    store.dispatch({ type: 'fly', id });
  };
  const inspectPlot = (id: string) => {
    flyInPanel(id);
    if (compact) setDrawer('district');
  };

  const firstHub =
    (home && nearestHub(view, home.id)) ??
    Object.values(view.districts).find((d) => d.relation === 'hub')?.id;
  const stock = home ? Math.floor(toUnits(home.warehouse.supplies)) : 0;
  const needed = balance.settle.supplies;
  const supplyHint = home
    ? ` ${home.name} has ${String(stock)} / ${String(needed)} supplies needed to settle.`
    : '';
  const starter = Object.values(view.contracts).find(
    (c) => c.reservedFor === view.playerId && c.taker === null,
  );
  const openMarket = (
    hub: string,
    good?: GoodName,
    tab?: 'contracts',
    fuelFrom = panel?.kind === 'market' ? panel.fuelFrom : undefined,
    deliveryTo = panel?.kind === 'market' ? panel.deliveryTo : undefined,
  ) => {
    if (!shown.openedMarket) updateSteps({ openedMarket: true });
    setPanel((current) => ({
      kind: 'market',
      request: current?.kind === 'market' ? current.request + 1 : 1,
      hub,
      ...(good ? { good } : {}),
      ...(tab ? { tab } : {}),
      ...(fuelFrom ? { fuelFrom } : {}),
      ...(deliveryTo ? { deliveryTo } : {}),
    }));
  };
  /** Open offers get a full dispatch quote. Taken contracts can still be sent in parts. */
  const deliver = (c: ContractView) => {
    closePanel();
    const departure = c.status === 'open' ? readyContractDeparture(view, c, nowMs) : null;
    store.dispatch({
      type: 'draft',
      draft: {
        kind: 'haul',
        districtId: c.hub,
        contractId: c.id,
        ...(c.status === 'open' ? { acceptContract: true } : {}),
        ...(departure ? { from: departure.from, initialCarrierId: departure.carrierId } : {}),
        cargo: { [c.good]: c.status === 'open' ? c.qty : unitsToSend(view, c) },
      },
    });
  };
  /** Opens the order card for a street job, starting from the selected own plot if it has a ready crew. */
  const takeJob = (job: JobOffer) => {
    closePanel();
    const sel = state.selected;
    const from =
      sel && readyNodes(view, nowMs).includes(sel) && isOwn(view.districts[sel])
        ? sel
        : readyNodes(view, nowMs).find((n) => isOwn(view.districts[n]));
    session.openDraft({
      kind: 'job',
      jobId: job.id,
      districtId: from ?? sel ?? Object.values(view.districts).find(isOwn)?.id ?? '',
      ...(from ? { from } : {}),
    });
  };
  const closePanel = () => {
    setPanelTrigger(null);
    setPanel(null);
  };
  const closeOrder = () => {
    session.openDraft(null);
    setRoute(null);
  };
  const report =
    panel?.kind === 'report' ? buildReport(state.feed, view, panel.seq, state.names) : null;
  const raidReport = panel?.kind === 'report' ? buildRaidReport(state.feed, view, panel.seq) : null;
  /** Panels render over the map, so on a phone they pull the map tab to the front. */
  const seasonEndOpen = finaleClock(view, nowMs).phase === 'over' && endSeen !== view.season.endMs;
  const active = seasonEndOpen
    ? 'season'
    : fuelTrip
      ? 'fuel-trip'
      : panel
        ? 'panel'
        : state.draft
          ? 'order'
          : null;
  const drawer: Drawer = active && compact ? 'map' : chosenDrawer;
  const closeSeason = () => setEndSeen(view.season.endMs);
  const closeFuelTrip = () => setFuelTrip(null);
  const closeDialog =
    active === 'season'
      ? closeSeason
      : active === 'fuel-trip'
        ? closeFuelTrip
        : active === 'panel'
          ? closePanel
          : closeOrder;
  const panelLabel =
    panel?.kind === 'activity'
      ? ACTIVITY_TITLE
      : panel?.kind === 'steps'
        ? FIRST_STEPS_TITLE
        : panel?.kind === 'orders'
          ? ORDERS_TITLE
          : panel?.kind === 'district'
            ? (state.selected && view.districts[state.selected]?.name) || 'Your empire'
            : panel?.kind === 'market'
              ? `Market at ${view.districts[panel.hub]?.name ?? panel.hub}`
              : panel?.kind === 'report'
                ? raidReport
                  ? 'Raid report'
                  : 'Battle report'
                : panel?.kind === 'dossier'
                  ? 'Rival dossier'
                  : panel?.kind === 'alerts'
                    ? 'Alerts'
                    : panel?.kind === 'account'
                      ? 'Account'
                      : panel?.kind === 'crew-kits'
                        ? 'Crew kits'
                        : panel?.kind === 'crew-roster'
                          ? 'Your crews'
                          : panel?.kind === 'fleet-roster'
                            ? 'Your fleet'
                            : panel?.kind === 'fleet-recovery'
                              ? 'Retrieve a carrier'
                              : panel?.kind === 'standby'
                                ? 'Standby relief'
                                : panel?.kind === 'rankings'
                                  ? 'City standings'
                                  : panel?.kind === 'guide'
                                    ? 'Field guide'
                                    : 'Break it up';
  const dialogLabel =
    active === 'season'
      ? 'Season over'
      : active === 'panel'
        ? panelLabel
        : active === 'fuel-trip'
          ? fuelTrip?.kind === 'move'
            ? 'Send a pickup crew'
            : 'Haul power'
          : 'Confirm order';
  const pageKey =
    active === 'panel' && panel
      ? `${panel.kind}.${panel.kind === 'market' ? panel.request : panel.kind === 'report' ? panel.seq : panel.kind === 'dossier' ? panel.playerId : panel.kind === 'clear' ? panel.ambushId : panel.kind === 'crew-kits' ? panel.districtId : ''}`
      : (active ?? '');

  const breakUp = (ambushId: string) => {
    setPanel({ kind: 'clear', ambushId });
  };
  const openCrewRoster = () => setPanel({ kind: 'crew-roster' });
  const openFleetRoster = () => setPanel({ kind: 'fleet-roster' });
  const openStandby = (districtId: string) => setPanel({ kind: 'standby', districtId });
  const openGuide = () => setPanel({ kind: 'guide' });
  const pickupOrigins =
    panel?.kind === 'market' && panel.fuelFrom && panel.fuelFrom !== panel.hub
      ? readyNodes(view, nowMs).filter((id) => id !== panel.hub)
      : [];
  const pickupOrigin =
    pickupOrigins.find((id) => panel?.kind === 'market' && id === panel.fuelFrom) ??
    pickupOrigins[0];
  const marketDestination =
    panel?.kind === 'market' && (panel.fuelFrom || panel.deliveryTo)
      ? view.districts[panel.fuelFrom ?? panel.deliveryTo ?? '']
      : home;
  const deliveryWarehouse = isOwn(marketDestination) ? marketDestination : null;

  const haulSurplus = (draft: OrderDraft) => {
    closePanel();
    store.dispatch({ type: 'draft', draft });
  };

  const panelControls = (kind: ExpandablePanel, expanded: boolean) =>
    expanded
      ? { onClose: closePanel }
      : {
          onExpand: (trigger: HTMLButtonElement) => {
            setPanelTrigger(trigger);
            setPanel({ kind });
          },
        };

  const activity = (expanded: boolean) => (
    <FeedPanel
      view={view}
      feed={state.feed}
      names={state.names}
      lastSeenMs={state.lastSeenMs}
      nowMs={nowMs}
      parentScroll={compact && !expanded}
      scope={activityScope}
      onScopeChange={setActivityScope}
      {...panelControls('activity', expanded)}
      onFly={(id) => {
        if (expanded) closePanel();
        fly(id);
      }}
      onReport={(seq) => {
        setPanel({ kind: 'report', seq });
      }}
      onBreakUp={breakUp}
      onHaulSurplus={haulSurplus}
      alternatePlot={openPlot?.id}
      onAlternatePlot={(id) => {
        if (expanded) closePanel();
        inspectPlot(id);
      }}
      onFleet={openFleetRoster}
      notices={state.charges}
    />
  );
  const openDistrictDraft = (draft: OrderDraft) => {
    if (panel?.kind === 'district') closePanel();
    session.openDraft(draft);
  };
  const district = (expanded: boolean) => (
    <DistrictPanel
      {...panelControls('district', expanded)}
      view={view}
      names={state.names}
      districtId={state.selected}
      nowMs={nowMs}
      onStance={(districtId, stance) => {
        void session.placeOrder({ type: 'stance', districtId, stance });
      }}
      onBuild={(districtId, initialBuilding) => {
        openDistrictDraft({
          kind: 'build',
          districtId,
          ...(initialBuilding ? { initialBuilding } : {}),
        });
      }}
      onRecruit={(districtId) => session.placeOrder({ type: 'recruit', districtId })}
      onRelief={openDistrictDraft}
      onStandby={openStandby}
      onCrewKits={(districtId) => setPanel({ kind: 'crew-kits', districtId })}
      onCrewRoster={openCrewRoster}
      onFleetRoster={openFleetRoster}
      onBuyCarrier={(districtId, kind) =>
        session.placeOrder({ type: 'carrier.buy', districtId, kind })
      }
      onFly={flyInPanel}
      onMarket={(hub, deliveryTo) => {
        openMarket(hub, undefined, undefined, undefined, deliveryTo);
      }}
      onDeliver={deliver}
      onTakeJob={takeJob}
      onBoard={(hub) => {
        openMarket(hub, undefined, 'contracts');
      }}
      onRival={(playerId) => {
        setPanel({ kind: 'dossier', playerId });
      }}
      onBreakUp={breakUp}
      onHaulSurplus={haulSurplus}
      onSettle={(districtId) => {
        openDistrictDraft({ kind: 'settle', districtId });
      }}
    />
  );

  const firstSteps = (expanded: boolean) => (
    <FirstSteps
      {...panelControls('steps', expanded)}
      onGuide={openGuide}
      steps={[
        {
          id: 'home',
          label: 'Select your district',
          hint: homeHint(home?.name ?? null),
          done: shown.selectedHome,
          ...(home
            ? {
                onGo: () => {
                  if (expanded) closePanel();
                  fly(home.id);
                },
              }
            : {}),
        },
        {
          id: 'settle',
          label: 'Settle a frontier plot',
          hint: openPlot
            ? `${openPlot.name} is open. Find it below, then choose SETTLE on its district card.${supplyHint}`
            : `No reachable open plot right now. Watch the city feed for new plots.${supplyHint}`,
          done: shown.settled,
          ...(openPlot
            ? {
                actionLabel: 'Find an open plot',
                onGo: () => {
                  if (expanded) closePanel();
                  inspectPlot(openPlot.id);
                },
              }
            : {}),
        },
        {
          id: 'market',
          label: 'Open a hub market',
          hint: 'Buy and sell goods. Purchases go into your stash at that hub.',
          done: shown.openedMarket,
          ...(firstHub
            ? {
                actionLabel: 'Open market',
                onGo: () => {
                  openMarket(firstHub);
                },
              }
            : {}),
        },
        {
          id: 'contract',
          label: 'Take a contract',
          hint: starter
            ? `A starter contract is reserved for you: open a hub market, pick CONTRACTS and take the one marked Reserved for you. ${starterHookCopy(view, starter) ?? ''}`.trim()
            : 'Open a hub market, pick the CONTRACTS tab and take a job.',
          done: shown.tookContract,
          ...((starter?.hub ?? firstHub)
            ? {
                actionLabel: 'Browse contracts',
                onGo: () => {
                  const hub = starter?.hub ?? firstHub;
                  if (hub) openMarket(hub, undefined, 'contracts');
                },
              }
            : {}),
        },
      ]}
      onDismiss={() => {
        if (expanded) closePanel();
        updateSteps({ dismissed: true });
      }}
    />
  );
  const orders = (expanded: boolean) => (
    <Timeline
      {...panelControls('orders', expanded)}
      view={view}
      feed={state.feed}
      nowMs={nowMs}
      onFly={(id) => {
        if (expanded) closePanel();
        fly(id);
      }}
      compact={compact}
      onRecall={(movementId) => {
        void session.placeOrder({ type: 'recall', movementId });
      }}
    />
  );

  return (
    <div className={styles['game']} data-compact={compact}>
      <TopBar
        view={view}
        names={state.names}
        nowMs={nowMs}
        username={account.username}
        alerts={alerts.length}
        link={state.link}
        compact={compact}
        onAlerts={() => setPanel({ kind: 'alerts' })}
        onMarket={
          firstHub
            ? (good) => {
                openMarket(
                  panel?.kind === 'market'
                    ? panel.hub
                    : state.selected && view.districts[state.selected]?.relation === 'hub'
                      ? state.selected
                      : firstHub,
                  good,
                );
              }
            : undefined
        }
        onAccount={() => setPanel({ kind: 'account' })}
        onStandings={() => setPanel({ kind: 'rankings' })}
      />
      <div className={styles['banner']}>
        <TestClock rate={clockRate} next={clockRate === null ? null : nextOwnTimer(view, nowMs)} />
        <RushBanner view={view} nowMs={nowMs} />
      </div>
      <div className={styles['feed']} hidden={compact && drawer !== 'feed'} inert={active !== null}>
        {!shown.dismissed && <div className={styles['steps']}>{firstSteps(false)}</div>}
        {activity(false)}
      </div>
      <div className={styles['map']} hidden={compact && drawer !== 'map'}>
        <MapScreen
          embed={{
            // The wire view and the sim view differ only in optional-property typing.
            view: view as unknown as SimView,
            selected: state.selected,
            onSelect: select,
            flyTo: state.flyTo,
            beaconId: !shown.selectedHome && home ? home.id : null,
            onOrder: (kind, districtId) => {
              session.openDraft({ kind, districtId });
            },
            route: active === 'order' ? route : active === 'fuel-trip' ? fuelRoute : null,
            flashes,
            // the radial gives way to an order card or any modal (market, report, dossier)
            menuHidden: active !== null,
            // phone: the radial shows on the map; DETAILS opens the district tab
            ...(compact
              ? {
                  onDetails: () => {
                    setDrawer('district');
                  },
                }
              : {}),
          }}
        />
        {active !== null && (
          <GameDialog
            returnFocusTo={panelTrigger}
            label={dialogLabel}
            page={pageKey}
            onClose={closeDialog}
            routePreview={
              !compact &&
              (active === 'fuel-trip' || (active === 'order' && state.draft?.kind !== 'build'))
            }
          >
            {active === 'season' && (
              <SeasonEnd view={view} names={state.names} onClose={closeSeason} />
            )}
            {active === 'panel' && panel && (
              <>
                {panel.kind === 'activity' && activity(true)}
                {panel.kind === 'district' && district(true)}
                {panel.kind === 'orders' && orders(true)}
                {panel.kind === 'steps' && firstSteps(true)}
                {panel.kind === 'alerts' && (
                  <AlertsPanel
                    alerts={alerts}
                    view={view}
                    nowMs={nowMs}
                    onClose={closePanel}
                    onDraft={(draft) => {
                      closePanel();
                      session.openDraft(draft);
                    }}
                    onDeliver={deliver}
                    onStandby={openStandby}
                    onFly={(id) => {
                      closePanel();
                      fly(id);
                    }}
                  />
                )}
                {panel.kind === 'account' && (
                  <AccountPanel
                    username={account.username}
                    onCrewRoster={openCrewRoster}
                    onFleetRoster={openFleetRoster}
                    onGuide={openGuide}
                    onClose={closePanel}
                    onLogout={() => void session.logout()}
                  />
                )}
                {panel.kind === 'rankings' && (
                  <CityRankings
                    playerId={view.playerId}
                    season={view.season}
                    onClose={closePanel}
                  />
                )}
                {panel.kind === 'guide' && <FieldGuide onClose={closePanel} />}
                {panel.kind === 'crew-roster' && (
                  <CrewRoster
                    view={view}
                    nowMs={nowMs}
                    onFleet={openFleetRoster}
                    onClose={closePanel}
                    onFly={(id) => {
                      closePanel();
                      fly(id);
                    }}
                  />
                )}
                {panel.kind === 'fleet-roster' && (
                  <FleetRoster
                    view={view}
                    nowMs={nowMs}
                    onCrews={openCrewRoster}
                    onRecover={(carrierId) => setPanel({ kind: 'fleet-recovery', carrierId })}
                    onClose={closePanel}
                    onFly={(id) => {
                      closePanel();
                      fly(id);
                    }}
                  />
                )}
                {panel.kind === 'fleet-recovery' && (
                  <FleetRecovery
                    view={view}
                    nowMs={nowMs}
                    carrierId={panel.carrierId}
                    key={panel.carrierId}
                    onBack={() =>
                      setPanel((current) =>
                        current?.kind === 'fleet-recovery' && current.carrierId === panel.carrierId
                          ? { kind: 'fleet-roster' }
                          : current,
                      )
                    }
                    onConfirm={(crewId) =>
                      session.placeOrder({
                        type: 'carrier.recover',
                        carrierId: panel.carrierId,
                        crewId,
                      })
                    }
                  />
                )}
                {panel.kind === 'standby' && (
                  <StandbyRelief
                    view={view}
                    nowMs={nowMs}
                    targetId={panel.districtId}
                    key={panel.districtId}
                    onPlan={(crewId, carrierId) =>
                      session.placeOrder({
                        type: 'reserve.plan',
                        target: panel.districtId,
                        crewId,
                        carrierId,
                      })
                    }
                    onCancel={() => session.placeOrder({ type: 'reserve.cancel' })}
                    onClose={() =>
                      setPanel((current) =>
                        current?.kind === 'standby' && current.districtId === panel.districtId
                          ? null
                          : current,
                      )
                    }
                  />
                )}
                {panel.kind === 'crew-kits' && (
                  <CrewKits
                    key={panel.districtId}
                    view={view}
                    districtId={panel.districtId}
                    nowMs={nowMs}
                    onClose={closePanel}
                    onBuildWorkshop={() => {
                      closePanel();
                      session.openDraft({ kind: 'build', districtId: panel.districtId });
                    }}
                    onEquip={(crewId, kit) =>
                      session.placeOrder({
                        type: 'crew.equip',
                        districtId: panel.districtId,
                        crewId,
                        ...kit,
                      })
                    }
                  />
                )}
                {panel.kind === 'market' && (
                  <MarketPanel
                    key={panel.request}
                    view={view}
                    feed={state.feed}
                    hub={panel.hub}
                    good={panel.good}
                    tab={panel.tab}
                    loadHistory={loadHistory}
                    onOpenHub={(hub, good) => openMarket(hub, good)}
                    returnToOrder={state.draft !== null}
                    fuelOrigin={panel.fuelFrom}
                    onSendPickupCrew={
                      pickupOrigin
                        ? () =>
                            setFuelTrip({ kind: 'move', districtId: panel.hub, from: pickupOrigin })
                        : undefined
                    }
                    names={state.names}
                    onContract={(order) => session.placeOrder(order)}
                    onDeliver={deliver}
                    deliveryWarehouse={deliveryWarehouse?.name}
                    collectionWarehouse={deliveryWarehouse?.id}
                    onFetchStock={panel.fuelFrom ? undefined : (order) => session.placeOrder(order)}
                    onPlace={(order) => session.placeOrder(order)}
                    onCancel={(orderId) => {
                      void session.placeOrder({ type: 'market.cancel', orderId });
                    }}
                    onClose={closePanel}
                    onHaulHome={
                      panel.fuelFrom === panel.hub || !deliveryWarehouse
                        ? undefined
                        : (hub) => {
                            const power = Math.min(
                              balance.carriers.foot.cargo,
                              Math.floor(toUnits(view.self.stash[hub]?.power ?? 0)),
                            );
                            const draft = {
                              kind: 'haul',
                              districtId: deliveryWarehouse.id,
                              from: hub,
                              ...(panel.fuelFrom && power > 0 ? { cargo: { power } } : {}),
                            } as const;
                            if (panel.fuelFrom && state.draft) {
                              setFuelTrip(draft);
                            } else {
                              closePanel();
                              store.dispatch({ type: 'draft', draft });
                            }
                          }
                    }
                  />
                )}
                {raidReport && (
                  <RaidReport
                    report={raidReport}
                    names={state.names}
                    me={view.playerId}
                    onFly={(id) => {
                      closePanel();
                      fly(id);
                    }}
                    onClose={closePanel}
                  />
                )}
                {report && (
                  <BattleReport
                    report={report}
                    names={state.names}
                    me={view.playerId}
                    nowMs={nowMs}
                    onRival={(playerId) => {
                      setPanel({ kind: 'dossier', playerId });
                    }}
                    onFly={(id) => {
                      closePanel();
                      fly(id);
                    }}
                    onClose={closePanel}
                  />
                )}
                {panel.kind === 'clear' && (
                  <ClearCard
                    view={view}
                    ambushId={panel.ambushId}
                    nowMs={nowMs}
                    onClose={closePanel}
                    onConfirm={(order) => session.placeOrder(order)}
                  />
                )}
                {panel.kind === 'dossier' && (
                  <Dossier
                    dossier={buildDossier(view, state.feed, panel.playerId, 8, state.names)}
                    botStyle={state.botStyles[panel.playerId]}
                    nowMs={nowMs}
                    onFly={(id) => {
                      closePanel();
                      fly(id);
                    }}
                    onClose={closePanel}
                  />
                )}
              </>
            )}
            {active === 'fuel-trip' && fuelTrip && (
              <OrderCard
                view={view}
                draft={fuelTrip}
                nowMs={nowMs}
                onRoute={setFuelRoute}
                onClose={closeFuelTrip}
                onConfirm={(order) => session.placeOrder(order)}
              />
            )}
            {state.draft && (
              <div className={styles['dialog-content']} hidden={active !== 'order'}>
                <OrderCard
                  key={`${state.draft.kind}.${state.draft.districtId}.${state.draft.contractId ?? ''}.${state.draft.jobId ?? ''}`}
                  view={view}
                  draft={state.draft}
                  nowMs={nowMs}
                  onRoute={setRoute}
                  onBuyPower={(hub, from) => openMarket(hub, 'power', undefined, from)}
                  onClose={closeOrder}
                  onConfirm={(order) => session.placeOrder(order)}
                />
              </div>
            )}
          </GameDialog>
        )}
      </div>
      <div
        className={styles['side']}
        hidden={compact && drawer !== 'district'}
        inert={active !== null}
      >
        {district(false)}
      </div>
      <div
        className={styles['timeline']}
        hidden={compact && drawer !== 'orders'}
        inert={active !== null}
      >
        {orders(false)}
      </div>
      {compact && (
        <Tabs
          className={styles['tabs']}
          label="Screen"
          value={drawer}
          onChange={(id) => {
            if (!active)
              setDrawer(id === 'feed' || id === 'orders' || id === 'district' ? id : 'map');
          }}
          tabs={[
            { id: 'feed', label: 'FEED' },
            { id: 'map', label: 'MAP' },
            { id: 'orders', label: 'ORDERS' },
            { id: 'district', label: 'DISTRICT' },
          ]}
        />
      )}
    </div>
  );
}
