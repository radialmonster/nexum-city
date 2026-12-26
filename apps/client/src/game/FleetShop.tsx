import { useId, useRef, useState } from 'react';
import {
  PURCHASABLE_CARRIER_KINDS,
  type PlayerView,
  type PurchasableCarrierKind,
} from '@nexum/contracts';
import { balance, buildingLevel } from '@nexum/sim';
import { Button } from '../ui';
import { carrierKindLabel, type OwnDistrict } from './derive';
import {
  CREW_BUS_FUEL_PREMIUM,
  LOCKBOX_THEFT_REDUCTION,
  MULE_FUEL_SAVING,
  specialistOffer,
} from './fleet';
import { buyRunnerBlocker, RUNNER_PITCH } from './runner';
import { runnerCreditsAt } from './wear';
import styles from './FleetShop.module.css';

const pitches = {
  runner: RUNNER_PITCH,
  lockbox: `Protects valuable loads. A successful raid steals ${String(LOCKBOX_THEFT_REDUCTION)}% less cargo. The rest can still suffer damage.`,
  mule: `For bulk freight on safer routes. Uses ${String(MULE_FUEL_SAVING)}% less power per kilometre than a Van, but has lower toughness.`,
  crewbus: `Fits three crews in one trip, useful for relief and sieges. Slow and low on cargo. Uses ${String(CREW_BUS_FUEL_PREMIUM)}% more power per kilometre than a Van.`,
  lookout: `Keeps scout intel live for ${String(balance.scout.lookoutRevealHours)} hours instead of ${String(balance.scout.revealHours)}. Light, fast and not built to carry freight.`,
} satisfies Record<PurchasableCarrierKind, string>;

export type BuyCarrier = (districtId: string, kind: PurchasableCarrierKind) => Promise<boolean>;

export function FleetShop({
  district,
  view,
  onBuy,
  onPlanGarage,
  onRoster,
}: {
  district: OwnDistrict;
  view: PlayerView;
  onBuy?: BuyCarrier | undefined;
  onPlanGarage?: (() => void) | undefined;
  onRoster?: (() => void) | undefined;
}) {
  const id = useId();
  const pending = useRef(new Set<PurchasableCarrierKind>());
  const [buying, setBuying] = useState<readonly PurchasableCarrierKind[]>([]);
  const garage = buildingLevel(district, 'garage');
  const nextGarage = garage < balance.buildings.specs.garage.maxLevel ? garage + 1 : null;
  const garageBlocked =
    district.construction !== null || (garage === 0 && district.buildings.length >= district.slots);
  const buy = async (kind: PurchasableCarrierKind) => {
    if (!onBuy || pending.current.has(kind)) return;
    pending.current.add(kind);
    setBuying([...pending.current]);
    try {
      await onBuy(district.id, kind);
    } finally {
      pending.current.delete(kind);
      setBuying([...pending.current]);
    }
  };
  return (
    <section className={styles['shop']} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className={styles['title']}>
        FLEET SHOP
      </h3>
      {onRoster && (
        <div className={styles['offer']}>
          <Button onClick={onRoster}>Your fleet</Button>
        </div>
      )}
      {onPlanGarage && nextGarage !== null && (
        <div className={styles['offer']}>
          <Button disabled={garageBlocked} onClick={onPlanGarage}>
            {garage === 0 ? 'Plan a Garage' : `Plan Garage Lv ${String(nextGarage)}`}
          </Button>
          {garageBlocked && (
            <small className={styles['pitch']}>
              {district.construction
                ? 'This district is already building something.'
                : 'A new Garage needs a free building slot.'}
            </small>
          )}
        </div>
      )}
      {PURCHASABLE_CARRIER_KINDS.map((kind) => {
        const { price, blocker } =
          kind === 'runner'
            ? { price: runnerCreditsAt(district), blocker: buyRunnerBlocker(view, district.id) }
            : specialistOffer(view, district, kind);
        const disabled = onBuy ? blocker : 'Not available here.';
        const busy = buying.includes(kind);
        const statsId = `${id}-${kind}-stats`;
        const pitchId = `${id}-${kind}-pitch`;
        const spec = balance.carriers[kind];
        return (
          <div key={kind} className={styles['offer']}>
            <Button
              disabled={busy || disabled !== null}
              aria-describedby={`${statsId} ${pitchId}`}
              onClick={() => void buy(kind)}
            >
              {busy
                ? `BUYING ${carrierKindLabel(kind).toUpperCase()}…`
                : `BUY ${carrierKindLabel(kind).toUpperCase()} - ${String(price)} CR`}
            </Button>
            <small id={statsId} className={styles['stats']}>
              {spec.speed} m/min · {spec.cargo} cargo · {spec.toughness} toughness · {spec.seats}{' '}
              crew seat{spec.seats !== 1 ? 's' : ''}
            </small>
            <small id={pitchId} className={styles['pitch']} data-testid={`${kind}-pitch`}>
              {pitches[kind]}
              {disabled ? ` ${disabled}` : ''}
            </small>
          </div>
        );
      })}
    </section>
  );
}
