import type { PlayerView } from '@nexum/contracts';
import { shortestRoute, travelMs } from '@nexum/sim';
import { isOwn, ownCrews } from './derive';
import { fuelCheck } from './economy';

export function pendingPickup(view: PlayerView, carrierId: string) {
  return Object.values(view.movements).find(
    (move) =>
      move.owner === view.playerId &&
      move.recoveryCarrierId === carrierId &&
      move.recalledAtMs === undefined,
  );
}

/** A crew walks out and drives one empty carrier back. Every option uses the same road both ways. */
export function fleetRecovery(view: PlayerView, nowMs: number, carrierId: string) {
  const carrier = view.carriers[carrierId];
  if (
    !carrier ||
    carrier.owner !== view.playerId ||
    !('at' in carrier.loc) ||
    pendingPickup(view, carrierId)
  )
    return null;
  const at = carrier.loc.at;
  const place = view.districts[at];
  if (!place) return null;
  const routes = new Map<string, ReturnType<typeof shortestRoute>>();
  const plans = ownCrews(view).flatMap((crew) => {
    if (!('at' in crew.loc) || crew.loc.at === at || crew.readyAtMs > nowMs) return [];
    const origin = view.districts[crew.loc.at];
    if (!isOwn(origin) || origin.siege) return [];
    if (!routes.has(origin.id)) routes.set(origin.id, shortestRoute(view.graph, origin.id, at));
    const leg = routes.get(origin.id);
    if (!leg) return [];
    const footMs = travelMs(leg.lengthM, 'foot');
    const driveMs = travelMs(leg.lengthM, carrier.kind, carrier.wear ?? 0);
    const fuel = fuelCheck(view, origin.id, carrier.kind, leg.lengthM, 0);
    return [
      { crew, origin, fuel, footMs, driveMs, totalMs: footMs + driveMs, lengthM: leg.lengthM },
    ];
  });
  plans.sort((a, b) => Number(b.fuel.enough) - Number(a.fuel.enough) || a.totalMs - b.totalMs);
  return { carrier, place, plans };
}
