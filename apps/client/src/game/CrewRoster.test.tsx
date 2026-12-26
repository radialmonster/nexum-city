import { fireEvent, render, screen, within } from '@testing-library/react';
import type { PlayerView } from '@nexum/contracts';
import { describe, expect, it, vi } from 'vitest';
import { CrewRoster } from './CrewRoster';
import { makeView } from './testing';

type Movement = PlayerView['movements'][string];

const stock = { parts: 0, power: 0, data: 0, supplies: 0 };
const movement = (id: string, crewId: string, over: Partial<Movement> = {}): Movement => ({
  id,
  owner: 'me',
  kind: 'move',
  carrierId: null,
  carrierKind: 'foot',
  crewIds: [crewId],
  cargo: stock,
  route: ['a', 'b'],
  lengthM: 500,
  from: 'a',
  to: 'b',
  departMs: 1_000_000,
  arriveMs: 1_300_000,
  ...over,
});

describe('CrewRoster', () => {
  it('lists only owned crews in label order with their station, kit, recruiting and siege status', () => {
    const base = makeView();
    const a = base.districts['a'];
    const b = base.districts['b'];
    if (a?.relation !== 'own' || b?.relation !== 'visible') throw new Error('Missing districts');
    const at = (id: string, districtId: string, strength: number, readyAtMs = 0) => ({
      id,
      owner: 'me',
      strength,
      loc: { at: districtId },
      readyAtMs,
    });
    const view = makeView({
      districts: {
        a: { ...a, garrison: ['c6', 'c12'], siege: { attacker: 'rival', progress: 0.2 } },
        b: { ...b, siege: { attacker: 'me', progress: 0.4 } },
        h: { ...b, id: 'h', name: 'The Exchange', relation: 'hub' },
      },
      crews: {
        c12: { ...at('c12', 'a', 9), kit: { pattern: 'bulwark', tier: 2 } },
        c17: at('c17', 'h', 5),
        c13: at('c13', 'b', 10),
        c6: at('c6', 'a', 10, 1_240_000),
        c2: { ...at('c2', 'a', 144), owner: 'rival' },
      },
    });
    const onFly = vi.fn();
    render(<CrewRoster view={view} nowMs={view.nowMs} onFly={onFly} onClose={vi.fn()} />);
    const rows = within(screen.getByRole('list', { name: 'Crew roster' })).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(rows[0]?.textContent).toMatch(/Crew 1Strength 10RecruitingAt Alpha DocksReady in 4m/);
    expect(rows[1]?.textContent).toMatch(
      /Crew 2Strength 9Bulwark Mk IIDefending garrisonAt Alpha Docks/,
    );
    expect(rows[2]?.textContent).toMatch(/Crew 3Strength 10At your siegeAt Beta Stacks/);
    expect(rows[3]?.textContent).toMatch(/Crew 4Strength 5RestingAt The Exchange/);
    fireEvent.click(screen.getByRole('button', { name: 'Show Beta Stacks on the map for Crew 3' }));
    expect(onFly).toHaveBeenCalledWith('b');
  });

  it('shows real route ETAs, distinguishes recalls and ambushes, and hides shortcuts for unknown places', () => {
    const crew = (id: string, moveId: string) => ({
      id,
      owner: 'me',
      strength: 10,
      loc: { movement: moveId },
      readyAtMs: 0,
    });
    const view = makeView({
      crews: {
        c1: { ...crew('c1', 'm1'), kit: { pattern: 'breach', tier: 1 } },
        c2: crew('c2', 'm2'),
        c3: crew('c3', 'm3'),
        c4: crew('c4', 'm4'),
        c5: crew('c5', 'missing'),
      },
      movements: {
        m1: movement('m1', 'c1', { kind: 'siege' }),
        m2: movement('m2', 'c2', { recalledAtMs: 1_100_000, to: 'a' }),
        m3: movement('m3', 'c3', {
          kind: 'ambush',
          raid: {
            a: 'a',
            b: 'b',
            near: 'b',
            home: 'a',
            windowMs: 600_000,
            untilMs: 1_600_000,
            struck: [],
          },
        }),
        m4: movement('m4', 'c4', { to: 'road-junction', arriveMs: 900_000 }),
      },
    });
    const onFly = vi.fn();
    render(<CrewRoster view={view} nowMs={view.nowMs} onFly={onFly} onClose={vi.fn()} />);
    const rows = within(screen.getByRole('list', { name: 'Crew roster' })).getAllByRole('listitem');
    expect(rows[0]?.textContent).toMatch(/Breach Mk IHeading to siegeToward Beta StacksETA 5m/);
    expect(rows[1]?.textContent).toMatch(/Returning after recallToward Alpha DocksETA 5m/);
    expect(rows[2]?.textContent).toMatch(
      /Lying in ambushBetween Alpha Docks and Beta StacksEnds in 10m/,
    );
    expect(rows[3]?.textContent).toMatch(/Destination not on the mapArrival pending update/);
    expect(rows[4]?.textContent).toMatch(/In transitDestination unavailable/);
    expect(screen.getAllByRole('button', { name: /show/i })).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Show Beta Stacks on the map for Crew 3' }));
    expect(onFly).toHaveBeenCalledWith('b');
  });

  it('has an empty state and can close without picking a map location', () => {
    const view = makeView({ crews: {} });
    const onClose = vi.fn();
    render(<CrewRoster view={view} nowMs={view.nowMs} onFly={vi.fn()} onClose={onClose} />);
    expect(screen.getByText('You do not have any crews yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
