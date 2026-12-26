import type { StandingsResponse } from '@nexum/contracts';
import { MS_PER_HOUR } from '@nexum/sim';

export type RankingRow = StandingsResponse['standings'][number];
export type RankingKind = 'overall' | 'territory' | 'trade' | 'contracts';

export function rankingPoints(row: RankingRow, kind: RankingKind): number {
  switch (kind) {
    case 'territory':
      return Math.max(0, row.scoreMs - row.tradeMs - row.contractMs) / MS_PER_HOUR;
    case 'trade':
      return row.tradeScore;
    case 'contracts':
      return row.contractScore;
    case 'overall':
      return row.score;
  }
}

export function rankedBy(rows: readonly RankingRow[], kind: RankingKind) {
  const sorted = [...rows].sort((a, b) =>
    kind === 'overall'
      ? a.rank - b.rank
      : rankingPoints(b, kind) - rankingPoints(a, kind) || a.rank - b.rank,
  );
  let previous = -1;
  let sharedRank = 0;
  return sorted.map((row, index) => {
    const points = rankingPoints(row, kind);
    if (points !== previous) sharedRank = index + 1;
    previous = points;
    return { row, points, rank: kind === 'overall' ? row.rank : points > 0 ? sharedRank : null };
  });
}
