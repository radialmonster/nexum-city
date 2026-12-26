import type { PlayerView } from '@nexum/contracts';
import { balance, buildingLevel } from '@nexum/sim';
import { Button, Panel } from '../ui';
import { isOwn, longSpan, ownCrews, streetEnds } from './derive';
import { kitName } from './kitName';
import styles from './CrewRoster.module.css';

type Crew = PlayerView['crews'][string];
type MovementKind = PlayerView['movements'][string]['kind'];

const movementStatus: Record<MovementKind, string> = {
  move: 'Moving',
  haul: 'Hauling',
  scout: 'Scouting',
  siege: 'Heading to siege',
  reinforce: 'Reinforcing',
  settle: 'Heading to settle',
  raid: 'Heading to set an ambush',
  ambush: 'Lying in ambush',
  clear: 'Heading to clear an ambush',
  return: 'Returning',
  job: 'On a street job',
};

function crewStatus(view: PlayerView, crew: Crew, nowMs: number) {
  if ('movement' in crew.loc) {
    const move = view.movements[crew.loc.movement];
    if (!move || move.owner !== view.playerId || !move.crewIds.includes(crew.id)) {
      return { status: 'In transit', place: 'Destination unavailable' };
    }
    if (move.kind === 'ambush') {
      const a = move.raid && view.districts[move.raid.a];
      const b = move.raid && view.districts[move.raid.b];
      const district =
        (move.raid && view.districts[move.raid.near]) ?? a ?? b ?? view.districts[move.to];
      const until = (move.raid?.untilMs ?? move.arriveMs) - nowMs;
      return {
        status: movementStatus.ambush,
        district,
        place:
          a && b
            ? `Between ${streetEnds(a.name, b.name)}`
            : district
              ? `Near ${district.name}`
              : 'Street unavailable',
        timing: until > 0 ? `Ends in ${longSpan(until)}` : 'End pending update',
      };
    }
    const recalled = move.recalledAtMs !== undefined;
    const district = view.districts[recalled ? move.from : move.to];
    const remaining = move.arriveMs - nowMs;
    return {
      status: recalled
        ? 'Returning after recall'
        : move.recoveryCarrierId
          ? 'Walking to pick up a carrier'
          : move.recoveryReturn === 'vehicle'
            ? 'Driving back from pickup'
            : move.recoveryReturn === 'foot'
              ? 'Walking back after pickup'
              : move.fallbackLeg
                ? 'Heading to backup plot'
                : move.emptyReturn
                  ? 'Returning empty'
                  : move.returnHome
                    ? 'Hauling, then returning'
                    : move.job
                      ? 'On a street job'
                      : movementStatus[move.kind],
      district,
      place: district ? `Toward ${district.name}` : 'Destination not on the map',
      timing:
        remaining > 0
          ? `${move.job ? 'Job ends in' : 'ETA'} ${longSpan(remaining)}`
          : 'Arrival pending update',
    };
  }

  const district = view.districts[crew.loc.at];
  let status = 'Stationed';
  if (crew.readyAtMs > nowMs) status = 'Recruiting';
  else if (isOwn(district) && district.garrison.includes(crew.id)) {
    status = district.siege ? 'Defending garrison' : 'Garrison';
  } else if (district?.relation === 'visible' && district.siege?.attacker === view.playerId) {
    // The wire view reports the siege at the district, not its individual participants.
    status = 'At your siege';
  } else if (district?.relation === 'visible' && district.settling?.owner === view.playerId) {
    status = 'At your settlement';
  } else if (crew.strength < balance.recruit.startStrength) {
    status = 'Resting';
  }
  return {
    status,
    district,
    place: district ? `At ${district.name}` : 'Location not on the map',
    timing: status === 'Recruiting' ? `Ready in ${longSpan(crew.readyAtMs - nowMs)}` : undefined,
  };
}

export function CrewRoster({
  view,
  nowMs,
  onFly,
  onFleet,
  onClose,
}: {
  readonly view: PlayerView;
  readonly nowMs: number;
  readonly onFly: (districtId: string) => void;
  readonly onFleet?: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const crews = ownCrews(view);
  return (
    <Panel title="Your crews" tag={String(crews.length)} className={styles['panel']}>
      <div className={styles['stack']}>
        {crews.length > 0 ? (
          <ul className={styles['list']} aria-label="Crew roster">
            {crews.map((crew, i) => {
              const label = `Crew ${String(i + 1)}`;
              const { status, district, place, timing } = crewStatus(view, crew, nowMs);
              const quarters =
                'at' in crew.loc && isOwn(district) ? buildingLevel(district, 'quarters') : 0;
              const standby = view.self.reserve?.crewId === crew.id ? view.self.reserve : null;
              const atStandbyStation = standby && 'at' in crew.loc && crew.loc.at === standby.from;
              return (
                <li key={crew.id} className={styles['row']}>
                  <div className={styles['details']}>
                    <div className={styles['heading']}>
                      <strong>{label}</strong>
                      <small>Strength {crew.strength}</small>
                      {crew.kit && <small>{kitName(crew.kit)}</small>}
                    </div>
                    <div className={styles['place']}>
                      <b>{status}</b>
                      <span>{place}</span>
                      {quarters > 0 && <small>Crew Quarters Lv {quarters} here</small>}
                      {standby && (
                        <small>
                          Standby for {view.districts[standby.target]?.name ?? 'another district'}
                          {!atStandbyStation && ' · away from assigned station'}
                        </small>
                      )}
                      {timing && <small>{timing}</small>}
                    </div>
                  </div>
                  {district && (
                    <Button
                      className={styles['locate']}
                      aria-label={`Show ${district.name} on the map for ${label}`}
                      onClick={() => onFly(district.id)}
                    >
                      Show on map
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={styles['empty']}>You do not have any crews yet.</p>
        )}
        <div className={styles['actions']}>
          {onFleet && <Button onClick={onFleet}>Your fleet</Button>}
          <Button onClick={onClose}>Close</Button>
        </div>
      </div>
    </Panel>
  );
}
