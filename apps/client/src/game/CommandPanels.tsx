import type { ContractView, PlayerView } from '@nexum/contracts';
import { MS_PER_HOUR } from '@nexum/sim';
import { Button, Panel } from '../ui';
import { crewName, formatEta, ownDistricts, streetEnds, type CrewNames } from './derive';
import { myTaken, unitsToSend } from './contracts';
import { planRelief } from './relief';
import type { OrderDraft } from './store';
import styles from './CommandPanels.module.css';

export interface CityAlert {
  readonly kind: 'siege' | 'ambush' | 'contract';
  readonly id: string;
  readonly districtId: string;
  readonly title: string;
  readonly detail: string;
  readonly contract?: ContractView;
}

export function activeAlerts(view: PlayerView, nowMs: number, names: CrewNames): CityAlert[] {
  const sieges = ownDistricts(view).flatMap((district) =>
    district.siege
      ? [
          {
            id: `siege-${district.id}`,
            kind: 'siege' as const,
            districtId: district.id,
            title: `${district.name} under siege`,
            detail: `${crewName(names, district.siege.attacker)}. ${String(Math.floor(district.siege.progress * 100))}% captured.`,
          },
        ]
      : [],
  );
  const ambushes = view.ambushes.flatMap((ambush) => {
    if (ambush.owner === view.playerId || ambush.untilMs <= nowMs) return [];
    const [a, b] = ambush.edge;
    const origin = view.districts[a] ?? view.districts[b];
    if (!origin) return [];
    const street = streetEnds(view.districts[a]?.name ?? a, view.districts[b]?.name ?? b);
    return [
      {
        id: `ambush-${ambush.id}`,
        kind: 'ambush' as const,
        districtId: origin.id,
        title: `Ambush between ${street}`,
        detail: `Spotted on a street you can see. ${String(Math.ceil((ambush.untilMs - nowMs) / 60_000))} min left.`,
      },
    ];
  });
  const deadlines = myTaken(view).flatMap((contract) => {
    const until = contract.dueMs - nowMs;
    const units = unitsToSend(view, contract);
    if (until <= 0 || until > 4 * MS_PER_HOUR || units <= 0) return [];
    const name = view.districts[contract.hub]?.name ?? 'the hub';
    return [
      {
        id: `contract-${contract.id}`,
        kind: 'contract' as const,
        districtId: contract.hub,
        contract,
        title: `Delivery due at ${name}`,
        detail: `${String(units)} ${contract.good} still need a ride that arrives in the next ${formatEta(until)}.`,
      },
    ];
  });
  return [...sieges, ...ambushes, ...deadlines];
}

export function AlertsPanel({
  alerts,
  view,
  nowMs,
  onFly,
  onDraft,
  onDeliver,
  onStandby,
  onClose,
}: {
  alerts: ReturnType<typeof activeAlerts>;
  view: PlayerView;
  nowMs: number;
  onFly: (districtId: string) => void;
  onDraft: (draft: OrderDraft) => void;
  onDeliver: (contract: ContractView) => void;
  onStandby?: ((districtId: string) => void) | undefined;
  onClose: () => void;
}) {
  const standby = view.self.reserve;
  return (
    <Panel title="Alerts" className={styles['panel']}>
      <div className={styles['stack']}>
        {alerts.length > 0 ? (
          <ul className={styles['list']}>
            {alerts.map((alert) => {
              const relief =
                alert.kind === 'siege' ? planRelief(view, alert.districtId, nowMs) : null;
              const readyContract = alert.contract;
              return (
                <li key={alert.id} className={styles['stack']}>
                  <strong>{alert.title}</strong>
                  <small>{alert.detail}</small>
                  <Button
                    onClick={() => onFly(alert.districtId)}
                    aria-label={`Show ${alert.title} on the map`}
                  >
                    Show on map
                  </Button>
                  {relief && (
                    <Button variant="primary" onClick={() => onDraft(relief.draft)}>
                      Send relief
                    </Button>
                  )}
                  {readyContract && (
                    <Button variant="primary" onClick={() => onDeliver(readyContract)}>
                      Plan delivery
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p>
            No active sieges on your districts, spotted ambushes or deliveries needing a trip soon.
          </p>
        )}
        {standby && onStandby && (
          <section className={styles['stack']} aria-label="Prepared defense">
            <strong>
              Standby relief for {view.districts[standby.target]?.name ?? 'your district'}
            </strong>
            <small>Armed for one siege if the crew and travel are still available.</small>
            <Button onClick={() => onStandby(standby.target)}>Manage standby relief</Button>
          </section>
        )}
        <Button onClick={onClose}>Close</Button>
      </div>
    </Panel>
  );
}

export function AccountPanel({
  username,
  onCrewRoster,
  onFleetRoster,
  onGuide,
  onLogout,
  onClose,
}: {
  username: string;
  onCrewRoster?: (() => void) | undefined;
  onFleetRoster?: (() => void) | undefined;
  onGuide?: (() => void) | undefined;
  onLogout: () => void;
  onClose: () => void;
}) {
  return (
    <Panel title={username} className={styles['panel']}>
      <div className={styles['stack']}>
        <a className={styles['history']} href="/hall">
          Hall of Fame
        </a>
        {onCrewRoster && <Button onClick={onCrewRoster}>Your crews</Button>}
        {onFleetRoster && <Button onClick={onFleetRoster}>Your fleet</Button>}
        {onGuide && <Button onClick={onGuide}>Field guide</Button>}
        <Button onClick={onLogout}>Sign out</Button>
        <Button onClick={onClose}>Close</Button>
      </div>
    </Panel>
  );
}
