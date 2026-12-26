import type { DistrictView, ScoutIntel } from '@nexum/contracts';

export function currentScoutIntel(d: DistrictView | undefined, nowMs: number): ScoutIntel | null {
  if (d?.relation !== 'visible' || !d.scoutIntel || d.scoutIntel.untilMs <= nowMs) return null;
  return d.scoutIntel;
}

export function fortifications(intel: Pick<ScoutIntel, 'wallsLevel' | 'stance'>): string {
  const walls = intel.wallsLevel > 0 ? `Walls Lv ${String(intel.wallsLevel)}` : 'No walls';
  return `${walls} · ${intel.stance === 'hold' ? 'Hold' : 'Pull back'}`;
}
