import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SeasonsResponse } from '@nexum/contracts';
import { finaleClock } from './derive';
import { HallOfFame } from './HallOfFame';
import { SeasonEnd } from './SeasonEnd';
import { makeView } from './testing';

const HOUR = 3_600_000;

describe('finaleClock', () => {
  const view = makeView({
    season: { startMs: 0, endMs: 100 * HOUR, finaleStartMs: 50 * HOUR, finale: false },
  });
  it('runs, then counts down through the finale, then is over', () => {
    expect(finaleClock(view, 10 * HOUR).phase).toBe('running');
    const f = finaleClock(view, 98 * HOUR + 59 * 60_000 + 30_000);
    expect(f.phase).toBe('finale');
    expect(f.text).toBe('01:00:30');
    const over = finaleClock(view, 100 * HOUR);
    expect(over.phase).toBe('over');
    expect(over.text).toBe('00:00:00');
  });
  it('shows hours past 24 during a long finale', () => {
    expect(finaleClock(view, 52 * HOUR).text).toBe('48:00:00');
  });
});

describe('SeasonEnd', () => {
  it('lists the final standings, marks you, and links to the hall of fame', () => {
    const onClose = vi.fn();
    render(<SeasonEnd view={makeView()} names={{ rival: 'Night Owls' }} onClose={onClose} />);
    const board = screen.getByLabelText('Final standings');
    const rows = board.querySelectorAll('li');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('Night Owls');
    expect(rows[1]?.textContent).toContain('You');
    expect(screen.getByRole('link', { name: /hall of fame/i }).getAttribute('href')).toBe('/hall');
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onClose).toHaveBeenCalled();
  });
});

const seasons: SeasonsResponse = {
  ok: true,
  nowMs: 5,
  current: { number: 2, startMs: 0, endMs: 10, finaleStartMs: 5, over: false, nextStartMs: null },
  seasons: [
    {
      number: 1,
      startMs: 0,
      endMs: 7 * 86_400_000,
      reason: 'ended',
      standings: [
        {
          rank: 1,
          playerId: 'a',
          score: 1000,
          scoreMs: 1000 * HOUR,
          districts: 4,
          contractScore: 0,
          contractMs: 0,
          tradeScore: 3,
          tradeMs: 3 * HOUR,
        },
      ],
      names: { a: 'Gearheads' },
      stats: { players: 1, districtsHeld: 4, topTraderId: 'a', topTradeScore: 3 },
    },
  ],
};

describe('HallOfFame', () => {
  it('lists past seasons', async () => {
    render(<HallOfFame load={() => Promise.resolve(seasons)} />);
    expect(await screen.findByText('Season 1')).toBeTruthy();
    expect(screen.getAllByText('Gearheads').length).toBeGreaterThan(0);
    expect(screen.getByText(/Season 2 is running/)).toBeTruthy();
  });

  it('separates holding, trade and contract results without changing the overall order', async () => {
    const s = seasons.seasons[0];
    if (!s) throw new Error('fixture');
    const full: SeasonsResponse = {
      ...seasons,
      seasons: [
        {
          ...s,
          standings: [
            {
              playerId: 'a',
              rank: 1,
              score: 1000,
              scoreMs: 1000 * HOUR,
              districts: 5,
              tradeScore: 40,
              tradeMs: 40 * HOUR,
              contractScore: 10,
              contractMs: 10 * HOUR,
            },
            {
              playerId: 'b',
              rank: 2,
              score: 500,
              scoreMs: 500 * HOUR,
              districts: 2,
              tradeScore: 60,
              tradeMs: 60 * HOUR,
              contractScore: 20,
              contractMs: 20 * HOUR,
            },
            {
              playerId: 'c',
              rank: 3,
              score: 350,
              scoreMs: 350 * HOUR,
              districts: 1,
              tradeScore: 60,
              tradeMs: 60 * HOUR,
              contractScore: 90,
              contractMs: 90 * HOUR,
            },
          ],
          names: { a: 'Gearheads', b: 'Market Guild', c: 'Street Couriers' },
        },
      ],
    };
    render(<HallOfFame load={() => Promise.resolve(full)} />);
    const specialty = await screen.findByRole('region', { name: 'Season specialty leaders' });
    expect(specialty.textContent).toContain('Market Guild, Street Couriers · 60 pts');
    expect(specialty.textContent).toContain('Street Couriers · 90 pts');
    expect(screen.getByText('Territory 950 · Trade 40 · Contracts 10')).toBeTruthy();
    expect(screen.getByLabelText('Season 1 standings').querySelector('li')?.textContent).toContain(
      '#1Gearheads',
    );
  });
  it('says so when nothing has finished', async () => {
    render(<HallOfFame load={() => Promise.resolve({ ...seasons, seasons: [] })} />);
    expect(await screen.findByText(/No season has finished yet/)).toBeTruthy();
  });
  it('asks to sign in on a 401 and fails soft on other errors', async () => {
    const { ApiError } = await import('./api');
    const { unmount } = render(
      <HallOfFame load={() => Promise.reject(new ApiError('unauthorized', 401))} />,
    );
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Sign in/));
    unmount();
    render(<HallOfFame load={() => Promise.reject(new ApiError('network', 0))} />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Could not load/));
  });
});
