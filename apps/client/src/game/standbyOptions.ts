import type { PlayerView } from '@nexum/contracts';
import { balance, shortestRoute, travelMs } from '@nexum/sim';
import { carriersAt, isOwn, ownCrews } from './derive';
import { fuelCheck } from './economy';

export function standbyOptions(view: PlayerView, nowMs: number, targetId: string) {
  const target = view.districts[targetId];
  if (!isOwn(target))
    return { choices: [], unavailable: 'You can prepare relief only for a district of yours.' };
  if (target.siege)
    return {
      choices: [],
      unavailable: 'This siege has already begun. Send relief from Alerts instead.',
    };
  const legs = new Map<string, ReturnType<typeof shortestRoute>>();
  const choices = ownCrews(view).flatMap((crew) => {
    if (!('at' in crew.loc) || crew.loc.at === targetId || crew.readyAtMs > nowMs) return [];
    const origin = view.districts[crew.loc.at];
    if (!isOwn(origin) || origin.siege) return [];
    if (!legs.has(origin.id)) legs.set(origin.id, shortestRoute(view.graph, origin.id, targetId));
    const leg = legs.get(origin.id);
    if (!leg) return [];
    const travel = [null, ...carriersAt(view, origin.id)]
      .flatMap((carrier) => {
        const kind = carrier?.kind ?? 'foot';
        if (balance.carriers[kind].locked) return [];
        const etaMs = travelMs(leg.lengthM, kind, carrier?.wear ?? 0);
        const fuel = fuelCheck(view, origin.id, kind, leg.lengthM, 0);
        return [{ id: carrier?.id ?? null, etaMs, fuel }];
      })
      .sort((a, b) => Number(b.fuel.enough) - Number(a.fuel.enough) || a.etaMs - b.etaMs);
    return [{ crew, origin, travel }];
  });
  choices.sort((a, b) => (a.travel[0]?.etaMs ?? Infinity) - (b.travel[0]?.etaMs ?? Infinity));
  return {
    choices,
    unavailable: !choices.length
      ? 'No ready crew can reach this district from another owned district that is not under siege.'
      : null,
  };
}
