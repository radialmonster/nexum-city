import type { PlayerView } from '@nexum/contracts';
import { MS_PER_HOUR } from '@nexum/sim';
import { useRef, useState } from 'react';
import { Button, Panel } from '../ui';
import { carrierLabel, crewLabel, longSpan } from './derive';
import { powerText } from './economy';
import { kitName } from './kitName';
import { standbyOptions } from './standbyOptions';
import styles from './CrewRoster.module.css';

export function StandbyRelief({
  view,
  nowMs,
  targetId,
  onPlan,
  onCancel,
  onClose,
}: {
  readonly view: PlayerView;
  readonly nowMs: number;
  readonly targetId: string;
  readonly onPlan: (crewId: string, carrierId: string | null) => Promise<boolean>;
  readonly onCancel: () => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const plan = view.self.reserve;
  const [crewPick, setCrewPick] = useState(plan?.target === targetId ? plan.crewId : '');
  const [vehiclePick, setVehiclePick] = useState<string | undefined>(
    plan?.target === targetId ? (plan.carrierId ?? '') : undefined,
  );
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const { choices, unavailable } = standbyOptions(view, nowMs, targetId);
  const current = crewPick ? choices.find((option) => option.crew.id === crewPick) : choices[0];
  const trip =
    vehiclePick === undefined
      ? current?.travel[0]
      : current?.travel.find((option) => (option.id ?? '') === vehiclePick);
  const ready = current && trip && !unavailable;
  const title = view.districts[targetId]?.name ?? 'District';
  const handle = async (action: () => Promise<boolean>, close: boolean) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      if ((await action()) && close) onClose();
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  return (
    <Panel title="Standby relief" tag={title} className={styles['panel']}>
      <div className={styles['stack']}>
        {plan && (
          <p className={styles['empty']}>
            <b>Current standby:</b> {crewLabel(view, plan.crewId)} from{' '}
            {view.districts[plan.from]?.name ?? 'its station'} to{' '}
            {view.districts[plan.target]?.name ?? 'its target'}.
          </p>
        )}
        <p className={styles['empty']}>
          Prepare one response to a siege here. The crew stays at its station and can take other
          orders until a siege begins. Then it travels normally if still available.
        </p>
        {unavailable ? (
          <p role="status">{unavailable}</p>
        ) : (
          <>
            <label className={styles['pick']}>
              <span>RELIEF CREW</span>
              <select
                value={current?.crew.id ?? crewPick}
                disabled={busy}
                onChange={(event) => {
                  setCrewPick(event.target.value);
                  setVehiclePick(undefined);
                }}
              >
                {!current && (
                  <option value={crewPick} disabled>
                    Crew no longer available here
                  </option>
                )}
                {choices.map(({ crew, origin }) => (
                  <option key={crew.id} value={crew.id}>
                    {crewLabel(view, crew.id)} · {origin.name} · strength {crew.strength}
                    {crew.kit ? ` · ${kitName(crew.kit)}` : ''}
                  </option>
                ))}
              </select>
            </label>
            {current && (
              <label className={styles['pick']}>
                <span>RELIEF CARRIER</span>
                <select
                  value={trip?.id ?? vehiclePick ?? ''}
                  disabled={busy}
                  onChange={(event) => setVehiclePick(event.target.value)}
                >
                  {!trip && (
                    <option value={vehiclePick} disabled>
                      Carrier no longer available here
                    </option>
                  )}
                  {current.travel.map(({ id, etaMs }) => (
                    <option key={id ?? 'foot'} value={id ?? ''}>
                      {id ? carrierLabel(view, id) : 'On foot'} · {longSpan(etaMs)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {trip && (
              <dl className={styles['quote']}>
                <dt>Travel after siege starts</dt>
                <dd>{longSpan(trip.etaMs)}</dd>
                <dt>Pay now</dt>
                <dd>Nothing</dd>
                <dt>Fuel at departure</dt>
                <dd>{powerText(trip.fuel.units)} power</dd>
              </dl>
            )}
            {trip && !trip.fuel.enough && (
              <p role="status">
                Power is short right now. If it is still short when needed, the crew will not leave.
              </p>
            )}
            {trip && trip.etaMs >= 6 * MS_PER_HOUR && (
              <p role="status">
                Relief this far away can arrive after the district falls. A closer station or faster
                carrier can help.
              </p>
            )}
            <p className={styles['empty']}>
              The plan is used up even if the crew, carrier, station, or fuel is unavailable.
              Preparing another response replaces this one.
            </p>
          </>
        )}
        <div className={styles['actions']}>
          {plan && (
            <Button disabled={busy} onClick={() => void handle(onCancel, false)}>
              Cancel standby
            </Button>
          )}
          <Button disabled={busy} onClick={onClose}>
            Close
          </Button>
          <Button
            variant="primary"
            disabled={busy || !ready}
            onClick={() =>
              current && trip
                ? void handle(() => onPlan(current.crew.id, trip.id), true)
                : undefined
            }
          >
            {plan ? 'Replace standby' : 'Set standby'}
          </Button>
        </div>
      </div>
    </Panel>
  );
}
