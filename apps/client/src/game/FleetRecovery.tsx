import type { PlayerView } from '@nexum/contracts';
import { useRef, useState } from 'react';
import { Button, Panel } from '../ui';
import { carrierLabel, crewLabel, longSpan } from './derive';
import { powerText } from './economy';
import { fleetRecovery } from './recoveryQuote';
import styles from './CrewRoster.module.css';

export function FleetRecovery({
  view,
  nowMs,
  carrierId,
  onConfirm,
  onBack,
}: {
  readonly view: PlayerView;
  readonly nowMs: number;
  readonly carrierId: string;
  readonly onConfirm: (crewId: string) => Promise<boolean>;
  readonly onBack: () => void;
}) {
  const [selection, setSelection] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const quote = fleetRecovery(view, nowMs, carrierId);
  const plan = selection ? quote?.plans.find(({ crew }) => crew.id === selection) : quote?.plans[0];
  const launch = async () => {
    if (!plan?.fuel.enough || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      if (await onConfirm(plan.crew.id)) onBack();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <Panel
      title="Retrieve a carrier"
      tag={carrierLabel(view, carrierId)}
      className={styles['panel']}
    >
      <div className={styles['stack']}>
        {quote && (
          <p className={styles['empty']}>
            One crew walks to {quote.place.name} and drives this carrier back empty. Only the drive
            burns fuel. No second order is needed.
          </p>
        )}
        {!quote ? (
          <p>The carrier is no longer available for pickup.</p>
        ) : quote.plans.length === 0 ? (
          <p>No ready crew can reach it from a district of yours that is not under siege.</p>
        ) : (
          <>
            <label className={styles['pick']}>
              <span>PICKUP CREW</span>
              <select
                value={plan?.crew.id ?? selection}
                disabled={busy}
                onChange={(event) => setSelection(event.target.value)}
              >
                {!plan && (
                  <option value={selection} disabled>
                    Crew no longer ready
                  </option>
                )}
                {quote.plans.map(({ crew, origin, totalMs, fuel }) => (
                  <option key={crew.id} value={crew.id}>
                    {crewLabel(view, crew.id)} · {origin.name} · {longSpan(totalMs)}
                    {fuel.enough ? '' : ' · short on power'}
                  </option>
                ))}
              </select>
            </label>
            {plan && (
              <dl className={styles['quote']}>
                <dt>Walk to pickup</dt>
                <dd>{longSpan(plan.footMs)}</dd>
                <dt>Drive back</dt>
                <dd>{longSpan(plan.driveMs)}</dd>
                <dt>Estimated total</dt>
                <dd>{longSpan(plan.totalMs)}</dd>
                <dt>Pay at dispatch</dt>
                <dd>{powerText(plan.fuel.units)} power</dd>
              </dl>
            )}
            {plan && !plan.fuel.enough && (
              <p role="status">Your warehouses do not have enough power for the drive back.</p>
            )}
            {plan?.fuel.enough && (
              <p className={styles['empty']}>
                If the vehicle moves or the dispatch district falls, the crew tries to return on
                foot. Fuel paid at dispatch is not refunded.
              </p>
            )}
          </>
        )}
        <div className={styles['actions']}>
          <Button onClick={onBack}>Back to fleet</Button>
          <Button
            variant="primary"
            disabled={busy || !plan?.fuel.enough}
            onClick={() => void launch()}
          >
            {busy ? 'Dispatching…' : 'Send pickup crew'}
          </Button>
        </div>
      </div>
    </Panel>
  );
}
