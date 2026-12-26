import { balance, toAtoms } from './balance.js';
import { buildingLevel } from './production.js';
import type { Crew, CrewKit, District, Id, OrderError } from './types.js';

interface KitBearer {
  readonly kit?: CrewKit | undefined;
}

export interface CrewKitContext {
  playerId: Id;
  nowMs: number;
  /** The buyer's credits in atoms, as in the player view. */
  credits: number;
  crew: (Pick<Crew, 'id' | 'owner' | 'loc' | 'readyAtMs'> & KitBearer) | undefined;
  district: Pick<District, 'id' | 'owner' | 'garrison' | 'buildings'> | undefined;
  besieged: boolean;
}

export type CrewKitQuote = { ok: true; credits: number } | { ok: false; error: OrderError };

/** Full, undiscounted purchase price in whole credits; upgrading pays only the difference. */
export function crewKitPrice(kit: CrewKit): number {
  return balance.crewKits[kit.pattern][kit.tier].credits;
}

/** Shared read-only eligibility and price calculation from the sim or the player's own view. */
export function quoteCrewKit(ctx: CrewKitContext, kit: CrewKit): CrewKitQuote {
  const { playerId, nowMs, crew, district, besieged } = ctx;
  if (!crew) return { ok: false, error: 'unknown_crew' };
  if (!district) return { ok: false, error: 'unknown_district' };
  if (crew.owner !== playerId || district.owner !== playerId) {
    return { ok: false, error: 'not_owner' };
  }
  if ('movement' in crew.loc) return { ok: false, error: 'crew_busy' };
  if (crew.readyAtMs > nowMs) return { ok: false, error: 'crew_not_ready' };
  if (crew.loc.at !== district.id || !district.garrison.includes(crew.id)) {
    return { ok: false, error: 'crew_not_garrisoned' };
  }
  if (besieged) return { ok: false, error: 'district_besieged' };
  if (crew.kit && crew.kit.pattern !== kit.pattern) {
    return { ok: false, error: 'kit_pattern_locked' };
  }
  if (kit.tier !== (crew.kit?.tier ?? 0) + 1) return { ok: false, error: 'kit_tier_sequence' };
  if (buildingLevel(district, 'workshop') < kit.tier) {
    return { ok: false, error: 'workshop_level_required' };
  }
  const credits = crewKitPrice(kit) - (crew.kit ? crewKitPrice(crew.kit) : 0);
  return ctx.credits < toAtoms(credits)
    ? { ok: false, error: 'insufficient_credits' }
    : { ok: true, credits };
}

/** Strongest Breach kit only. The caller must know the target really is a walled rival. */
export function breachBonusPercent(crews: readonly KitBearer[], walledRival: boolean): number {
  if (!walledRival) return 0;
  return crews.reduce((bonus, { kit }) => {
    if (kit?.pattern !== 'breach') return bonus;
    return Math.max(bonus, balance.crewKits.breach[kit.tier].progressBonusPercent);
  }, 0);
}

/** Bulwark's added siege defence, before walls and stance. Pass friendly garrison crews only. */
export function bulwarkDefenceBonus(crews: readonly KitBearer[], hold: boolean): number {
  if (!hold) return 0;
  return crews.reduce((bonus, { kit }) => {
    return kit?.pattern === 'bulwark'
      ? bonus + balance.crewKits.bulwark[kit.tier].defenceBonus
      : bonus;
  }, 0);
}
