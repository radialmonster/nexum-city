import type { PlayerView, PurchasableCarrierKind } from '@nexum/contracts';
import { balance, buildingLevel, toAtoms } from '@nexum/sim';
import type { OwnDistrict } from './derive';

export type SpecialistKind = Exclude<PurchasableCarrierKind, 'runner'>;

export const LOCKBOX_THEFT_REDUCTION = 100 - balance.lockboxStolenPercent;
export const MULE_FUEL_SAVING = Math.round(
  100 * (1 - balance.fuel.milliPerKm.mule / balance.fuel.milliPerKm.van),
);
export const CREW_BUS_FUEL_PREMIUM = Math.round(
  100 * (balance.fuel.milliPerKm.crewbus / balance.fuel.milliPerKm.van - 1),
);

export function specialistOffer(view: PlayerView, district: OwnDistrict, kind: SpecialistKind) {
  const { maxOwned, credits: price, garageLevel } = balance.carrierShop[kind];
  const owned = Object.values(view.carriers).filter(
    (carrier) => carrier.kind === kind && carrier.owner === view.playerId,
  ).length;
  const blocker =
    buildingLevel(district, 'garage') < garageLevel
      ? `Requires a completed Garage${garageLevel > 1 ? ` Lv ${String(garageLevel)}` : ''} in this district.`
      : owned >= maxOwned
        ? `Fleet limit reached (${String(owned)}/${String(maxOwned)}).`
        : view.self.credits < toAtoms(price)
          ? `Needs ${String(price)} credits.`
          : null;
  return { price, blocker };
}
