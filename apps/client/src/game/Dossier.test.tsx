import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Dossier } from './Dossier';
import { buildDossier } from './rivalDossier';
import { makeView } from './testing';

describe('Rival dossier play style', () => {
  it('labels a known bot but never assumes a human crew has a play style', () => {
    const view = makeView();
    const props = {
      dossier: buildDossier(view, [], 'rival'),
      nowMs: view.nowMs,
      onFly: vi.fn(),
      onClose: vi.fn(),
    };
    const { rerender } = render(<Dossier {...props} />);
    expect(screen.queryByRole('region', { name: 'Faction play style' })).toBeNull();
    rerender(
      <Dossier
        {...props}
        botStyle={{ role: 'turtle', style: 'Trains more defenders.', motto: 'Outlast.' }}
      />,
    );
    const profile = screen.getByRole('region', { name: 'Faction play style' });
    expect(within(profile).getByText('DEFENDER · BOT CREW')).toBeTruthy();
    expect(within(profile).getByText('Trains more defenders.')).toBeTruthy();
    expect(within(profile).getByText('Outlast.')).toBeTruthy();
  });
});
