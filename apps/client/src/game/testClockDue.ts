import type { PlayerView } from '@nexum/contracts';
import { crewLabel } from './derive';

export interface TestClockDue {
  readonly atMs: number;
  readonly label: string;
}

/** Only real, known timers belonging to the current player, not guessed siege ETAs. */
export function nextOwnTimer(view: PlayerView, nowMs: number): TestClockDue | null {
  const candidates: TestClockDue[] = [];
  for (const district of Object.values(view.districts)) {
    if (district.relation === 'own' && district.construction) {
      candidates.push({
        atMs: district.construction.completesAtMs,
        label: `${district.name} construction`,
      });
    } else if (district.relation === 'visible' && district.settling?.owner === view.playerId) {
      candidates.push({
        atMs: district.settling.completesAtMs,
        label: `${district.name} settlement`,
      });
    }
  }
  for (const crew of Object.values(view.crews)) {
    if (crew.owner === view.playerId && 'at' in crew.loc) {
      candidates.push({ atMs: crew.readyAtMs, label: `${crewLabel(view, crew.id)}'s ready time` });
    }
  }
  for (const movement of Object.values(view.movements)) {
    if (movement.owner !== view.playerId) continue;
    if (movement.kind === 'ambush' && movement.raid?.untilMs) {
      candidates.push({ atMs: movement.raid.untilMs, label: 'an ambush expiry' });
    } else {
      const goal = movement.recalledAtMs !== undefined ? movement.from : movement.to;
      candidates.push({
        atMs: movement.arriveMs,
        label: `arrival at ${view.districts[goal]?.name ?? 'its destination'}`,
      });
    }
  }
  for (const contract of Object.values(view.contracts)) {
    if (contract.taker === view.playerId && contract.status === 'taken') {
      candidates.push({ atMs: contract.dueMs, label: 'a contract deadline' });
    }
  }
  return (
    candidates
      .filter((timer) => timer.atMs > nowMs && timer.atMs < view.season.endMs)
      .sort((a, b) => a.atMs - b.atMs || a.label.localeCompare(b.label))[0] ?? null
  );
}
