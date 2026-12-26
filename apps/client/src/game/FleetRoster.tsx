import type { PlayerView } from '@nexum/contracts';
import { balance, buildingLevel } from '@nexum/sim';
import { Button, Panel } from '../ui';
import { carrierLabel, isOwn, longSpan } from './derive';
import { WearMeter } from './WearMeter';
import { pendingPickup } from './recoveryQuote';
import styles from './CrewRoster.module.css';

type Carrier = PlayerView['carriers'][string];

function station(view: PlayerView, carrier: Carrier, nowMs: number) {
  if ('movement' in carrier.loc) {
    const move = view.movements[carrier.loc.movement];
    if (!move || move.owner !== view.playerId || move.carrierId !== carrier.id)
      return { label: 'In transit', detail: 'Destination unavailable' };
    const place = view.districts[move.recalledAtMs === undefined ? move.to : move.from];
    const remaining = move.arriveMs - nowMs;
    return {
      label:
        move.kind === 'ambush'
          ? 'Lying in ambush'
          : move.recoveryReturn === 'vehicle'
            ? 'Driving back from pickup'
            : 'In transit',
      place,
      detail: place
        ? `${move.kind === 'ambush' ? 'Near' : 'Toward'} ${place.name}`
        : 'Destination unavailable',
      extra:
        remaining > 0
          ? `${move.kind === 'ambush' ? 'Ends in' : 'ETA'} ${longSpan(remaining)}`
          : 'Awaiting update',
    };
  }
  const location = carrier.loc.at;
  const place = view.districts[location];
  const crewHere = Object.values(view.crews).some(
    (crew) => crew.owner === view.playerId && 'at' in crew.loc && crew.loc.at === location,
  );
  const garage = isOwn(place) ? buildingLevel(place, 'garage') : 0;
  const pickup = pendingPickup(view, carrier.id);
  return {
    label: pickup
      ? 'Pickup crew en route'
      : crewHere || !place
        ? 'Parked'
        : 'Parked without a crew',
    place,
    detail: place ? `At ${place.name}` : 'Location unavailable',
    extra:
      pickup && pickup.arriveMs > nowMs
        ? `Pickup in ${longSpan(pickup.arriveMs - nowMs)}`
        : garage > 0
          ? `Garage Lv ${String(garage)} here`
          : undefined,
  };
}

export function FleetRoster({
  view,
  nowMs,
  onFly,
  onRecover,
  onCrews,
  onClose,
}: {
  readonly view: PlayerView;
  readonly nowMs: number;
  readonly onFly: (districtId: string) => void;
  readonly onRecover?: ((carrierId: string) => void) | undefined;
  readonly onCrews: () => void;
  readonly onClose: () => void;
}) {
  const carriers = Object.values(view.carriers)
    .filter(({ owner }) => owner === view.playerId)
    .map((carrier) => ({ carrier, name: carrierLabel(view, carrier.id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Panel title="Your fleet" tag={String(carriers.length)} className={styles['panel']}>
      <div className={styles['stack']}>
        {carriers.length === 0 ? (
          <p className={styles['empty']}>No carriers in your fleet.</p>
        ) : (
          <ul className={styles['list']} aria-label="Fleet roster">
            {carriers.map(({ carrier, name }) => {
              const { label, detail, extra, place } = station(view, carrier, nowMs);
              const spec = balance.carriers[carrier.kind];
              return (
                <li key={carrier.id} className={styles['row']}>
                  <div className={styles['details']}>
                    <div className={styles['heading']}>
                      <strong>{name}</strong>
                      <small>
                        {spec.seats} {spec.seats === 1 ? 'seat' : 'seats'} · {spec.cargo} cargo
                      </small>
                    </div>
                    <div className={styles['place']}>
                      <b>{label}</b>
                      <span>{detail}</span>
                      {extra && <small>{extra}</small>}
                    </div>
                    <WearMeter wear={carrier.wear} label={name} />
                  </div>
                  <div className={styles['row-actions']}>
                    {place && (
                      <Button
                        className={styles['locate']}
                        aria-label={`Show ${place.name} on the map for ${name}`}
                        onClick={() => onFly(place.id)}
                      >
                        Show on map
                      </Button>
                    )}
                    {onRecover && place && label === 'Parked without a crew' && (
                      <Button
                        className={styles['locate']}
                        aria-label={`Plan pickup for ${name}`}
                        onClick={() => onRecover(carrier.id)}
                      >
                        Plan pickup
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <div className={styles['actions']}>
          <Button onClick={onCrews}>Your crews</Button>
          <Button onClick={onClose}>Close</Button>
        </div>
      </div>
    </Panel>
  );
}
