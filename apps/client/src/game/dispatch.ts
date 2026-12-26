import type { PlayerView } from '@nexum/contracts';
import { balance, shortestRoute, toAtoms, travelMs } from '@nexum/sim';
import { carriersAt, isOwn } from './derive';
import { fuelCheck } from './economy';

export interface Departure {
  readonly from: string;
  readonly carrierId: string | null;
  readonly durationMs: number;
}

/** A short list of distinct open plots already reachable from the primary claim. */
export function settlementBackups(view: PlayerView, primaryId: string) {
  return Object.values(view.districts)
    .flatMap((district) => {
      if (
        district.id === primaryId ||
        district.relation !== 'visible' ||
        district.owner !== 'neutral' ||
        !district.open ||
        district.settling
      )
        return [];
      const route = shortestRoute(view.graph, primaryId, district.id);
      return route ? [{ district, lengthM: route.lengthM }] : [];
    })
    .sort((a, b) => a.lengthM - b.lengthM || a.district.id.localeCompare(b.district.id));
}

/** Fastest currently fueled dispatch for one crew and no optional cargo. */
export function quickestDeparture(view: PlayerView, from: string, to: string): Departure | null {
  const route = shortestRoute(view.graph, from, to);
  if (!route || from === to) return null;
  let best: Departure | null = null;
  for (const carrier of [null, ...carriersAt(view, from)]) {
    const kind = carrier?.kind ?? 'foot';
    if (balance.carriers[kind].locked || !fuelCheck(view, from, kind, route.lengthM, 0).enough)
      continue;
    const durationMs = travelMs(route.lengthM, kind, carrier?.wear ?? 0);
    if (!best || durationMs < best.durationMs)
      best = { from, carrierId: carrier?.id ?? null, durationMs };
  }
  return best;
}

/** A new claim starts from an owned warehouse with its supplies and an idle crew. */
export function settlementDeparture(
  view: PlayerView,
  origins: readonly string[],
  to: string,
  preferred?: string,
): Departure | null {
  const fromNodes = preferred && origins.includes(preferred) ? [preferred] : origins;
  let best: Departure | null = null;
  for (const from of fromNodes) {
    const source = view.districts[from];
    if (
      !isOwn(source) ||
      (source.siege && from !== preferred) ||
      source.warehouse.supplies < toAtoms(balance.settle.supplies)
    )
      continue;
    const trip = quickestDeparture(view, from, to);
    if (trip && (!best || trip.durationMs < best.durationMs)) best = trip;
  }
  return best;
}
