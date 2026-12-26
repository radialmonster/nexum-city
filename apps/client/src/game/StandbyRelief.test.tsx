import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fuelFor, travelMs } from '@nexum/sim';
import { describe, expect, it, vi } from 'vitest';
import { StandbyRelief } from './StandbyRelief';
import { standbyOptions } from './standbyOptions';
import { makeView } from './testing';

function twoDistricts() {
  const view = makeView();
  const origin = view.districts['a'];
  const oldTarget = view.districts['b'];
  if (origin?.relation !== 'own' || !oldTarget) throw new Error('fixture');
  view.districts['b'] = { ...origin, id: 'b', name: oldTarget.name, garrison: [] };
  view.carriers['v'] = { id: 'v', owner: view.playerId, kind: 'van', loc: { at: 'a' }, wear: 61 };
  return { view, origin };
}

describe('Standby relief', () => {
  it('quotes the actual path and refuses to pull a crew from a district under siege', () => {
    const { view, origin } = twoDistricts();
    const price = fuelFor('van', 500);
    origin.warehouse.power = price;
    expect(standbyOptions(view, view.nowMs, 'b').choices[0]?.travel[0]).toMatchObject({
      id: 'v',
      etaMs: travelMs(500, 'van', 61),
      fuel: { enough: true },
    });
    origin.siege = { attacker: 'rival', progress: 0.2 };
    expect(standbyOptions(view, view.nowMs, 'b').choices).toHaveLength(0);
  });

  it('warns about current fuel rather than charging for the plan', async () => {
    const { view } = twoDistricts();
    const plan = vi.fn(async () => true);
    const close = vi.fn();
    render(
      <StandbyRelief
        view={view}
        nowMs={view.nowMs}
        targetId="b"
        onPlan={plan}
        onClose={close}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('Nothing', { exact: true })).toBeTruthy();
    const carrier = screen.getByRole('combobox', { name: 'RELIEF CARRIER' });
    expect(carrier).toHaveProperty('value', '');
    fireEvent.change(carrier, { target: { value: 'v' } });
    expect(screen.getByRole('status').textContent).toContain('Power is short');
    fireEvent.click(screen.getByRole('button', { name: 'Set standby' }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(plan).toHaveBeenCalledWith('c1', 'v');
  });

  it('lets you cancel an existing plan even if its crew became unavailable', async () => {
    const { view } = twoDistricts();
    view.crews = {};
    view.self.reserve = { crewId: 'c1', carrierId: 'v', from: 'a', target: 'b' };
    const cancel = vi.fn(async () => true);
    render(
      <StandbyRelief
        view={view}
        nowMs={view.nowMs}
        targetId="b"
        onPlan={vi.fn()}
        onClose={vi.fn()}
        onCancel={cancel}
      />,
    );
    expect(screen.getByText('Current standby:')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Replace standby' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel standby' }));
    await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  });
});
