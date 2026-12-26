import type { PlayerView, StandingsResponse } from '@nexum/contracts';
import { useEffect, useState } from 'react';
import { Button, Panel, Tabs } from '../ui';
import { api } from './api';
import { whoIs } from './derive';
import { formatUnits } from './feed';
import { rankedBy, rankingPoints, type RankingKind } from './standingsBreakdown';
import styles from './HallOfFame.module.css';

const LABELS: Record<RankingKind, string> = {
  overall: 'Overall',
  territory: 'Territory',
  trade: 'Trade',
  contracts: 'Contracts',
};
const BLURBS: Record<RankingKind, string> = {
  overall: 'Overall adds territory, trade and contract points. It determines the season winner.',
  territory:
    'One point per district held for an hour. Time holding land matters, not just its current owner.',
  trade: 'Trade points come from goods bought or sold at hubs. A daily cap applies.',
  contracts: 'Contract points come from completed deliveries. A daily cap applies.',
};
const tabKeys = ['overall', 'territory', 'trade', 'contracts'] as const;

const timetableDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

function SeasonTimetable({ season }: { readonly season: PlayerView['season'] }) {
  return (
    <details className={styles['timetable']}>
      <summary>Season timetable</summary>
      <dl>
        {(
          [
            ['Started', season.startMs],
            ['Finale starts', season.finaleStartMs],
            ['Ends', season.endMs],
          ] as const
        ).map(([label, at]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <time dateTime={new Date(at).toISOString()}>{timetableDate.format(at)}</time>
            </dd>
          </div>
        ))}
      </dl>
      <p className={styles['stats']}>
        Times follow the game clock. A local test clock can run faster.
      </p>
    </details>
  );
}

export function CityRankings({
  playerId,
  season,
  onClose,
  load = api.standings,
}: {
  readonly playerId: string;
  readonly season?: PlayerView['season'] | undefined;
  readonly onClose: () => void;
  readonly load?: () => Promise<StandingsResponse>;
}) {
  const [kind, setKind] = useState<RankingKind>('overall');
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ attempt: number; data: StandingsResponse | null } | null>(
    null,
  );
  useEffect(() => {
    let cancelled = false;
    void load().then(
      (data) => {
        if (!cancelled) setResult({ attempt, data });
      },
      () => {
        if (!cancelled) setResult({ attempt, data: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, load]);
  const busy = result?.attempt !== attempt;
  const data = result?.data;
  const board = data ? rankedBy(data.standings, kind) : [];
  return (
    <Panel title="City standings" tag={LABELS[kind]} className={styles['card']}>
      <div className={styles['stack']}>
        {season && <SeasonTimetable season={season} />}
        <Tabs
          className={styles['ranking-tabs']}
          label="Ranking category"
          value={kind}
          tabs={tabKeys.map((id) => ({ id, label: LABELS[id] }))}
          onChange={(id) => {
            const next = tabKeys.find((key) => key === id);
            if (next) setKind(next);
          }}
        />
        <p className={styles['stats']}>{BLURBS[kind]}</p>
        {busy && <p role="status">Loading city standings…</p>}
        {!busy && !data && <p role="alert">Could not load the city standings.</p>}
        {board.length > 0 && data && (
          <ol className={styles['board']} aria-label={`${LABELS[kind]} standings`}>
            {board.map(({ row, points, rank }) => (
              <li key={row.playerId} data-me={row.playerId === playerId}>
                <span className={styles['rank']}>{rank === null ? '—' : `#${String(rank)}`}</span>
                <span className={styles['name']}>{whoIs(data.names, playerId, row.playerId)}</span>
                <span className={styles['districts']}>
                  {row.districts} {row.districts === 1 ? 'district' : 'districts'}
                </span>
                <b className={styles['score']}>{formatUnits(points)} PTS</b>
                {kind === 'overall' && (
                  <small className={styles['mix']}>
                    Territory {formatUnits(rankingPoints(row, 'territory'))} · Trade{' '}
                    {formatUnits(row.tradeScore)} · Contracts {formatUnits(row.contractScore)}
                  </small>
                )}
              </li>
            ))}
          </ol>
        )}
        {!busy && data && board.length === 0 && <p>No crews on the board yet.</p>}
        <div className={styles['controls']}>
          <a className={styles['back']} href="/hall">
            Hall of Fame
          </a>
          <Button disabled={busy} onClick={() => setAttempt((n) => n + 1)}>
            Refresh standings
          </Button>
          <Button onClick={onClose}>Close</Button>
        </div>
      </div>
    </Panel>
  );
}
