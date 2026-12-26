import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { clampMenu, formatEta, formatSector, orderMenu, parseMapOptions } from './MapScreen';

describe('parseMapOptions', () => {
  it('reads the query flags', () => {
    expect(parseMapOptions('?zoom=city&large')).toEqual({
      zoom: 'city',
      large: true,
      reveal: true,
      demo: false,
    });
    expect(parseMapOptions('').zoom).toBe('tactical');
    expect(parseMapOptions('?fog').reveal).toBe(false);
    expect(parseMapOptions('?zoom=district&large=0').large).toBe(false);
  });
});

describe('formatEta', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatEta(42_000)).toBe('42s');
    expect(formatEta(125_000)).toBe('2m 05s');
    expect(formatEta(3_900_000)).toBe('1h 05m');
  });
});

describe('/map', () => {
  it('renders the HUD without WebGL', async () => {
    render(<App path="/map" />);
    expect((await screen.findAllByText(/DISTRICTS/i)).length).toBeGreaterThan(0);
  });
});

describe('formatSector', () => {
  it('keeps the sign in front of each padded part', () => {
    expect(formatSector(0, -1)).toBe('00,-01');
    expect(formatSector(12, 3)).toBe('12,03');
  });
});

describe('clampMenu', () => {
  const vp = { w: 1000, h: 800 };
  it('keeps the menu inside the viewport sideways', () => {
    expect(clampMenu({ x: 10, y: 400 }, vp, 150, { x: 0, y: 0 })).toEqual({
      x: 150,
      y: 400,
      facing: 'around',
    });
  });
  it('fans below the plot when there is no room above it', () => {
    expect(clampMenu({ x: 500, y: 90 }, vp, 150, { x: 0, y: 0 })).toEqual({
      x: 500,
      y: 90,
      facing: 'down',
    });
  });
  it('fans below the plot rather than overlapping the HUD card', () => {
    expect(clampMenu({ x: 200, y: 190 }, vp, 150, { x: 200, y: 60 }).facing).toBe('down');
    expect(clampMenu({ x: 700, y: 190 }, vp, 150, { x: 200, y: 60 }).facing).toBe('around');
  });
  it('fans above the plot at the bottom edge', () => {
    expect(clampMenu({ x: 500, y: 760 }, vp, 150, { x: 0, y: 0 }).facing).toBe('up');
  });
  it('leaves the position alone when unmeasured', () => {
    expect(clampMenu({ x: 5, y: 5 }, vp, 0, { x: 0, y: 0 })).toEqual({
      x: 5,
      y: 5,
      facing: 'around',
    });
  });
});

describe('orderMenu', () => {
  const home = { mine: true, isHub: false, remembered: false };
  it('keeps a single crew move action for owned districts', () => {
    expect(orderMenu(home).map((i) => i.id)).toEqual(['move', 'haul', 'build', 'raid', 'close']);
  });
  it('adds DETAILS before CLOSE only when asked (phone)', () => {
    expect(orderMenu(home).map((i) => i.id)).not.toContain('details');
    const ids = orderMenu({ ...home, details: true }).map((i) => i.id);
    expect(ids.slice(-2)).toEqual(['details', 'close']);
  });
  it('offers SETTLE on a remembered plot that is open', () => {
    const gone = { mine: false, isHub: false, remembered: true };
    expect(orderMenu(gone).map((i) => i.id)).toEqual(['scout', 'close']);
    expect(orderMenu({ ...gone, open: true }).map((i) => i.id)).toEqual([
      'settle',
      'scout',
      'close',
    ]);
  });
  it('offers only SETTLE and SCOUT on a visible open plot, and keeps SIEGE for other neutrals', () => {
    const plot = { mine: false, isHub: false, remembered: false };
    expect(orderMenu({ ...plot, open: true, details: true }).map((i) => i.id)).toEqual([
      'settle',
      'scout',
      'details',
      'close',
    ]);
    expect(orderMenu(plot).map((i) => i.id)).toEqual(['siege', 'scout', 'raid', 'close']);
  });
});
