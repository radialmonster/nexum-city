import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FleetRoster } from './FleetRoster';
import { makeView } from './testing';

describe('FleetRoster', () => {
  it('locates a parked carrier, reports a recalled one, and hides other crews’ carriers', () => {
    const view = makeView({
      carriers: {
        v1: { id: 'v1', owner: 'me', kind: 'van', loc: { at: 'b' }, wear: 71 },
        v2: { id: 'v2', owner: 'me', kind: 'lookout', loc: { movement: 'm1' } },
        v3: { id: 'v3', owner: 'rival', kind: 'mule', loc: { at: 'b' } },
      },
      movements: {
        m1: {
          id: 'm1',
          owner: 'me',
          kind: 'scout',
          carrierId: 'v2',
          carrierKind: 'lookout',
          crewIds: [],
          cargo: { parts: 0, power: 0, data: 0, supplies: 0 },
          from: 'a',
          to: 'b',
          route: ['b', 'a'],
          lengthM: 300,
          departMs: 800_000,
          arriveMs: 1_500_000,
          recalledAtMs: 900_000,
        },
      },
    });
    const onFly = vi.fn();
    const onCrews = vi.fn();
    const onRecover = vi.fn();
    render(
      <FleetRoster
        view={view}
        nowMs={view.nowMs}
        onFly={onFly}
        onRecover={onRecover}
        onCrews={onCrews}
        onClose={vi.fn()}
      />,
    );
    const rows = within(screen.getByRole('list', { name: 'Fleet roster' })).getAllByRole(
      'listitem',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('Toward Alpha Docks');
    expect(rows[1]?.textContent).toContain('Parked without a crewAt Beta Stacks');
    expect(screen.getByRole('progressbar', { name: 'Van 1 wear' })).toBeTruthy();
    expect(screen.queryByText('Mule 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show Beta Stacks on the map for Van 1' }));
    expect(onFly).toHaveBeenCalledWith('b');
    fireEvent.click(screen.getByRole('button', { name: 'Plan pickup for Van 1' }));
    expect(onRecover).toHaveBeenCalledWith('v1');
    fireEvent.click(screen.getByRole('button', { name: 'Your crews' }));
    expect(onCrews).toHaveBeenCalledOnce();
  });
});
