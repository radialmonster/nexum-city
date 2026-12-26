import type { PlayerView } from '@nexum/contracts';
import { balance, shortestRoute, toUnits, travelMs } from '@nexum/sim';
import {
  GOOD_KEYS,
  warehouseGood,
  carriersAt,
  crewsAt,
  productionPerHour,
  warehouseCapacity,
  type OwnDistrict,
} from './derive';
import { fuelCheck } from './economy';
import type { OrderDraft } from './store';

/** Hours until a warehouse that is filling hits its cap, or null when it is full, or nothing is made. */
export function fullInMs(d: OwnDistrict): number | null {
  const rate = productionPerHour(d);
  if (rate <= 0 || d.overflowing) return null;
  const held = GOOD_KEYS.reduce((n, g) => n + toUnits(d.warehouse[g]), 0);
  const room = warehouseCapacity(d) - held;
  if (room <= 0) return null;
  return Math.ceil((room / rate) * 3_600_000);
}

/** The hub nearest to `d` over reachable streets, or null when none is reachable. */
function nearestReachableHub(view: PlayerView, d: OwnDistrict) {
  return (
    Object.values(view.districts)
      .filter((h) => h.relation === 'hub')
      .flatMap((hub) => {
        const route = shortestRoute(view.graph, d.id, hub.id);
        return route ? [{ hub, lengthM: route.lengthM }] : [];
      })
      .sort((a, b) => a.lengthM - b.lengthM || a.hub.id.localeCompare(b.hub.id))[0] ?? null
  );
}

/**
 * A haul order prefilled to sell a full warehouse's surplus at the nearest hub: the good the plot
 * makes (or its biggest stock), as much as its best carrier here can take.
 */
export function surplusHaulDraft(
  view: PlayerView,
  d: OwnDistrict,
  nowMs = view.nowMs,
): OrderDraft | null {
  const destination = nearestReachableHub(view, d);
  if (!destination || !crewsAt(view, d.id).some((crew) => crew.readyAtMs <= nowMs)) return null;
  const made = warehouseGood(d.kind);
  const stock = (g: (typeof GOOD_KEYS)[number]) => Math.floor(toUnits(d.warehouse[g]));
  const good =
    made && stock(made) > 0
      ? made
      : [...GOOD_KEYS].sort((a, b) => stock(b) - stock(a)).find((g) => stock(g) > 0);
  if (!good) return null;
  const available = stock(good);
  const options = [null, ...carriersAt(view, d.id)]
    .flatMap((carrier) => {
      const kind = carrier?.kind ?? 'foot';
      if (balance.carriers[kind].locked) return [];
      let qty = Math.min(available, balance.carriers[kind].cargo);
      while (!fuelCheck(view, d.id, kind, destination.lengthM, good === 'power' ? qty : 0).enough) {
        if (good !== 'power' || qty <= 1) return [];
        qty -= 1;
      }
      return [
        {
          qty,
          carrierId: carrier?.id ?? null,
          durationMs: travelMs(destination.lengthM, kind, carrier?.wear ?? 0),
        },
      ];
    })
    .sort((a, b) => b.qty - a.qty || a.durationMs - b.durationMs);
  const best = options[0];
  if (!best || best.qty <= 0) return null;
  return {
    kind: 'haul',
    districtId: destination.hub.id,
    from: d.id,
    initialCarrierId: best.carrierId,
    cargo: { [good]: best.qty },
  };
}
