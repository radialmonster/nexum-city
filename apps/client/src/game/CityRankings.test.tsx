import type { StandingsResponse } from '@nexum/contracts';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CityRankings } from './CityRankings';
import { rankedBy, type RankingRow } from './standingsBreakdown';

const HOUR = 3_600_000;
const standing = (
  playerId: string,
  rank: number,
  score: number,
  tradeScore: number,
  contractScore: number,
): RankingRow => ({
  playerId,
  rank,
  score,
  tradeScore,
  contractScore,
  scoreMs: score * HOUR,
  tradeMs: tradeScore * HOUR,
  contractMs: contractScore * HOUR,
  districts: 2,
});
const result: StandingsResponse = {
  ok: true,
  nowMs: 2 * HOUR,
  names: { a: 'Wolves', b: 'Courier Guild', c: 'Street Trade' },
  standings: [
    standing('a', 1, 88, 5, 0),
    standing('b', 2, 73, 20, 25),
    standing('c', 3, 30, 20, 3),
  ],
};

describe('City standings', () => {
  it('shows the game-clock start and finish on demand', async () => {
    const season = { startMs: 1000, finaleStartMs: 18 * HOUR, endMs: 24 * HOUR, finale: false };
    render(
      <CityRankings playerId="b" season={season} onClose={vi.fn()} load={async () => result} />,
    );
    fireEvent.click(screen.getByText('Season timetable'));
    expect(screen.getByText('Finale starts')).toBeTruthy();
    expect(screen.getByText('Times follow the game clock.', { exact: false })).toBeTruthy();
    expect(
      document.querySelector(`time[datetime="${new Date(season.endMs).toISOString()}"]`),
    ).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Overall standings' })).toBeTruthy();
  });
  it('keeps overall rank, shares specialty ties, and does not rank a zero score', () => {
    expect(
      rankedBy(result.standings, 'trade').map(({ row, rank }) => [row.playerId, rank]),
    ).toEqual([
      ['b', 1],
      ['c', 1],
      ['a', 3],
    ]);
    expect(
      rankedBy(result.standings, 'contracts').map(({ row, rank }) => [row.playerId, rank]),
    ).toEqual([
      ['b', 1],
      ['c', 2],
      ['a', null],
    ]);
    expect(rankedBy(result.standings, 'territory')[1]?.points).toBe(28);
  });

  it('opens the current ranking, switches categories and refreshes from the real endpoint contract', async () => {
    const load = vi
      .fn<() => Promise<StandingsResponse>>()
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce({
        ...result,
        standings: [standing('a', 1, 90, 5, 26), ...result.standings.slice(1)],
      });
    render(<CityRankings playerId="b" onClose={vi.fn()} load={load} />);
    const overall = await screen.findByRole('list', { name: 'Overall standings' });
    expect(within(overall).getAllByRole('listitem')[0]?.textContent).toContain('Wolves');
    fireEvent.click(screen.getByRole('tab', { name: 'Contracts' }));
    const contracts = screen.getByRole('list', { name: 'Contracts standings' });
    expect(within(contracts).getAllByRole('listitem')[0]?.textContent).toContain('You');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh standings' }));
    await waitFor(() =>
      expect(within(contracts).getAllByRole('listitem')[0]?.textContent).toContain('Wolves'),
    );
    expect(load).toHaveBeenCalledTimes(2);
  });
});
