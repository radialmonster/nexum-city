import { toAtoms } from '@nexum/sim';
import { describe, expect, it } from 'vitest';
import { planRelief } from './relief';
import { makeView } from './testing';

function contested() {
  const view = makeView();
  const safe = view.districts['a'];
  const crew = view.crews['c1'];
  if (safe?.relation !== 'own' || !crew) throw new Error('Missing garrison fixture');
  const target = {
    ...safe,
    id: 'b',
    name: 'Besieged',
    stance: 'hold' as const,
    siege: { attacker: 'rival', progress: 0.4 },
  };
  view.districts['b'] = target;
  crew.strength = 10;
  view.crews['c2'] = { ...crew, id: 'c2', strength: 8, kit: { pattern: 'bulwark', tier: 1 } };
  safe.garrison.push('c2');
  view.carriers['van'] = { id: 'van', owner: 'me', kind: 'van', loc: { at: safe.id } };
  return { view, safe, target };
}

describe('planRelief', () => {
  it('prefills a real move with the strongest defender and fastest fueled route', () => {
    const { view, safe } = contested();
    const foot = planRelief(view, 'b', view.nowMs);
    expect(foot?.draft).toEqual({
      kind: 'move',
      districtId: 'b',
      from: 'a',
      initialCrewId: 'c2',
      initialCarrierId: null,
    });
    expect(foot?.arrivalStrength).toBe(12);
    safe.warehouse.power = toAtoms(20);
    const fueled = planRelief(view, 'b', view.nowMs);
    expect(fueled?.draft.initialCarrierId).toBe('van');
    expect(fueled?.durationMs).toBeLessThan(foot?.durationMs ?? 0);
  });

  it('does not empty another besieged garrison or draft for a district no longer under siege', () => {
    const { view, safe, target } = contested();
    safe.siege = { attacker: 'rival', progress: 0.1 };
    expect(planRelief(view, 'b', view.nowMs)).toBeNull();
    safe.siege = null;
    view.districts['b'] = { ...target, siege: null };
    expect(planRelief(view, 'b', view.nowMs)).toBeNull();
  });
});
