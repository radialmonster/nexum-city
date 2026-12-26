import { MS_PER_HOUR, balance } from './balance.js';
import { buildingLevel } from './production.js';
import type { CarrierKind, District, GameState, Id, ScoutIntel } from './types.js';

function snapshot(district: District, untilMs: number): ScoutIntel {
  return { wallsLevel: buildingLevel(district, 'walls'), stance: district.stance, untilMs };
}

/** Live, exact fortifications for the viewer's actively scouted target only. */
export function scoutIntelFor(
  state: GameState,
  playerId: Id,
  district: District,
): ScoutIntel | null {
  const untilMs = state.scoutReveals?.[`${playerId}|${district.id}`];
  return district.kind !== 'hub' && untilMs !== undefined && untilMs > state.nowMs
    ? snapshot(district, untilMs)
    : null;
}

/** Grants sight and tracks actual scout provenance separately from sight granted by patrols. */
export function revealScoutTarget(
  state: GameState,
  playerId: Id,
  districtId: Id,
  carrier: CarrierKind,
): ScoutIntel | null {
  const district = state.districts[districtId];
  if (!district || district.kind === 'hub') return null;
  const hours =
    carrier === 'lookout' ? balance.scout.lookoutRevealHours : balance.scout.revealHours;
  const untilMs = state.nowMs + hours * MS_PER_HOUR;
  const key = `${playerId}|${districtId}`;
  state.reveals[key] = Math.max(state.reveals[key] ?? 0, untilMs);
  const scouted = (state.scoutReveals ??= {});
  scouted[key] = Math.max(scouted[key] ?? untilMs, untilMs);
  return snapshot(district, scouted[key]);
}
