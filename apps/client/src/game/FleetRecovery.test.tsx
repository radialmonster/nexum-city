import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fuelFor, travelMs } from '@nexum/sim';
import { describe, expect, it, vi } from 'vitest';
import { FleetRecovery } from './FleetRecovery';
import { fleetRecovery } from './recoveryQuote';
import { makeView } from './testing';

function fixture(stock: number) {
  const view = makeView({
    carriers: { van: { id: 'van', owner: 'me', kind: 'van', loc: { at: 'b' }, wear: 63 } },
  });
  const origin = view.districts['a'];
  if (origin?.relation !== 'own') throw new Error('fixture');
  origin.warehouse.power = stock;
  return { view, origin };
}

describe('fleet recovery quote', () => {
  it('uses one exact fueled leg and cannot send crews not ready or defending', () => {
    const price = fuelFor('van', 500);
    const { view, origin } = fixture(price - 1);
    const now = view.nowMs;
    expect(fleetRecovery(view, now, 'van')?.plans[0]).toMatchObject({
      fuel: { enough: false },
      footMs: travelMs(500, 'foot'),
      driveMs: travelMs(500, 'van', 63),
    });
    origin.warehouse.power += 1;
    expect(fleetRecovery(view, now, 'van')?.plans[0]?.fuel.enough).toBe(true);
    origin.siege = { attacker: 'rival', progress: 0.1 };
    expect(fleetRecovery(view, now, 'van')?.plans).toHaveLength(0);
    origin.siege = null;
    const crew = view.crews['c1'];
    if (!crew) throw new Error('fixture');
    crew.readyAtMs = now + 1000;
    expect(fleetRecovery(view, now, 'van')?.plans).toHaveLength(0);
  });

  it('dispatches the quoted crew once and only goes back after acceptance', async () => {
    const { view } = fixture(fuelFor('van', 500));
    const onConfirm = vi.fn<(_: string) => Promise<boolean>>();
    const onBack = vi.fn();
    onConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(
      <FleetRecovery
        view={view}
        nowMs={view.nowMs}
        carrierId="van"
        onConfirm={onConfirm}
        onBack={onBack}
      />,
    );
    expect(screen.getByText('Drive back')).toBeTruthy();
    const send = screen.getByRole('button', { name: 'Send pickup crew' });
    fireEvent.click(send);
    await waitFor(() => expect(send).toHaveProperty('disabled', false));
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(onBack).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls).toEqual([['c1'], ['c1']]);
  });
});
