import type { PlayerView } from '@nexum/contracts';
import { bulwarkDefenceBonus } from '@nexum/sim';
import { crewsAt, isOwn } from './derive';
import { quickestDeparture } from './dispatch';
import type { OrderDraft } from './store';

export interface ReliefOption {
  readonly draft: OrderDraft;
  readonly durationMs: number;
  readonly arrivalStrength: number;
}

/** Draft the fastest available relief move from a safe station. The player still confirms. */
export function planRelief(view: PlayerView, targetId: string, nowMs: number): ReliefOption | null {
  const target = view.districts[targetId];
  if (!isOwn(target) || !target.siege) return null;
  let best: ReliefOption | null = null;
  for (const source of Object.values(view.districts)) {
    if (source.id === targetId || (!isOwn(source) && source.relation !== 'hub')) continue;
    if (isOwn(source) && source.siege) continue;
    const crews = crewsAt(view, source.id).filter((crew) => crew.readyAtMs <= nowMs);
    if (crews.length === 0) continue;
    const trip = quickestDeparture(view, source.id, targetId);
    if (!trip) continue;
    const unit = crews
      .map((crew) => ({
        crew,
        strength: crew.strength + bulwarkDefenceBonus([crew], target.stance === 'hold'),
      }))
      .sort((a, b) => b.strength - a.strength || a.crew.id.localeCompare(b.crew.id))[0];
    if (!unit) continue;
    if (
      best &&
      (best.durationMs < trip.durationMs ||
        (best.durationMs === trip.durationMs && best.arrivalStrength >= unit.strength))
    )
      continue;
    best = {
      draft: {
        kind: 'move',
        districtId: targetId,
        from: source.id,
        initialCrewId: unit.crew.id,
        initialCarrierId: trip.carrierId,
      },
      durationMs: trip.durationMs,
      arrivalStrength: unit.strength,
    };
  }
  return best;
}
