import { fireEvent, render, screen } from '@testing-library/react';
import { toAtoms } from '@nexum/sim';
import { describe, expect, it, vi } from 'vitest';
import { CrewKits } from './CrewKits';
import { crewLabel } from './derive';
import { makeView } from './testing';

function workshop(level: number) {
  const view = makeView();
  const home = view.districts['a'];
  const crew = view.crews['c1'];
  if (home?.relation !== 'own' || !crew) throw new Error('Missing Workshop fixture');
  home.buildings = [{ type: 'workshop', level }];
  view.self.credits = toAtoms(1200);
  return { view, home, crew };
}

describe('CrewKits', () => {
  it('keeps a crew number stable when a later recruit takes a two-digit id', () => {
    const { view, crew } = workshop(1);
    view.crews = { c10: { ...crew, id: 'c10' }, c9: { ...crew, id: 'c9' } };
    expect(crewLabel(view, 'c9')).toBe('Crew 1');
    expect(crewLabel(view, 'c10')).toBe('Crew 2');
  });
  it('shows the two roles and charges nothing until a player confirms a permanent choice', async () => {
    const { view } = workshop(1);
    const onEquip = vi.fn(async () => true);
    render(
      <CrewKits
        view={view}
        districtId="a"
        nowMs={view.nowMs}
        onEquip={onEquip}
        onBuildWorkshop={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/12% base siege-speed bonus against walled rivals/)).toBeTruthy();
    expect(screen.getByText(/\+4 defense in a friendly garrison on Hold/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /EQUIP BREACH MK I .* 300 CR/i }));
    expect(onEquip).not.toHaveBeenCalled();
    expect(screen.getByText(/choice cannot be switched/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'KEEP SHOPPING' }));
    expect(onEquip).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /EQUIP BULWARK MK I .* 250 CR/i }));
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM KIT PURCHASE' }));
    expect((await screen.findByRole('status')).textContent).toBe('Crew 1 equipped Bulwark Mk I.');
    expect(onEquip).toHaveBeenCalledExactlyOnceWith('c1', { pattern: 'bulwark', tier: 1 });
  });

  it('offers only an upgrade of that pattern and explains when the Workshop is too low', () => {
    const { view, crew, home } = workshop(1);
    crew.kit = { pattern: 'breach', tier: 1 };
    const onBuildWorkshop = vi.fn();
    const props = {
      districtId: 'a',
      nowMs: view.nowMs,
      onEquip: vi.fn(),
      onBuildWorkshop,
      onClose: vi.fn(),
    };
    const { rerender } = render(<CrewKits {...props} view={view} />);
    const button = screen.getByRole('button', { name: /UPGRADE BREACH MK II .* 300 CR/i });
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'BUILD WORKSHOP LV 2' }));
    expect(onBuildWorkshop).toHaveBeenCalledOnce();
    expect(screen.queryByText('Bulwark Mk I')).toBeNull();
    expect(screen.getByText(/Upgrade the Workshop here to unlock/)).toBeTruthy();
    home.buildings = [{ type: 'workshop', level: 2 }];
    rerender(<CrewKits {...props} view={{ ...view }} />);
    expect(button).toHaveProperty('disabled', false);
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'CONFIRM KIT PURCHASE' })).toHaveProperty(
      'disabled',
      false,
    );
    home.siege = { attacker: 'rival', progress: 0.2 };
    rerender(<CrewKits {...props} view={{ ...view }} />);
    expect(screen.getByText(/You cannot fit crew kits/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'CONFIRM KIT PURCHASE' })).toHaveProperty(
      'disabled',
      true,
    );
  });
});
