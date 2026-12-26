import { describe, expect, it } from 'vitest';
import { makeView } from './testing';
import { nextOwnTimer } from './testClockDue';

describe('nextOwnTimer', () => {
  it('offers the next exact timer and skips past timers and estimates', () => {
    const view = makeView();
    const home = view.districts['a'];
    const crew = view.crews['c1'];
    if (home?.relation !== 'own' || !crew) throw new Error('Missing timer fixture');
    home.siege = { attacker: 'rival', progress: 0.95 };
    expect(nextOwnTimer(view, view.nowMs)).toBeNull();
    home.construction = { building: 'workshop', level: 2, completesAtMs: view.nowMs + 400_000 };
    crew.readyAtMs = view.nowMs + 300_000;
    expect(nextOwnTimer(view, view.nowMs)).toEqual({
      label: "Crew 1's ready time",
      atMs: crew.readyAtMs,
    });
    expect(nextOwnTimer(view, crew.readyAtMs)?.label).toBe('Alpha Docks construction');
    expect(nextOwnTimer(view, home.construction.completesAtMs)).toBeNull();
  });
});
