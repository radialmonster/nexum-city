import type { FeedItem, PlayerView } from '@nexum/contracts';
import { useState } from 'react';
import { Button, Panel, Tabs } from '../ui';
import { cx, toneColor, vars } from '../ui/util';
import {
  ago,
  buildFeedEntries,
  operationChanges,
  siegeProgress,
  territoryChanges,
  type FeedEntry,
} from './feed';
import type { CrewNames } from './derive';
import styles from './FeedPanel.module.css';
import { hasReport } from './report';
import { hasRaidReport } from './raidReport';
import { clearUnderway, findAmbush } from './clearAmbush';
import { isOwn } from './derive';
import type { OrderDraft } from './store';
import { surplusHaulDraft } from './surplus';
import type { ChargeNotice } from './economy';

export interface FeedPanelProps {
  readonly view: PlayerView;
  readonly feed: readonly FeedItem[];
  /** Game time of the previous visit: entries after it are marked new. */
  readonly lastSeenMs: number;
  readonly nowMs: number;
  readonly names?: CrewNames | undefined;
  readonly onFly: (districtId: string) => void;
  /** Opens the battle report for a siege event (by feed seq). */
  readonly onReport?: ((seq: number) => void) | undefined;
  /** Opens the Break it up card for a spotted ambush. */
  readonly onBreakUp?: ((ambushId: string) => void) | undefined;
  /** Opens a prefilled haul that sells a full plot's surplus at the nearest hub. */
  readonly onHaulSurplus?: ((draft: OrderDraft) => void) | undefined;
  /** Alternative plot offered on the most recent failed claim, when one can still be reached. */
  readonly alternatePlot?: string | null | undefined;
  readonly onAlternatePlot?: ((districtId: string) => void) | undefined;
  readonly onFleet?: (() => void) | undefined;
  /** Daily city charges (upkeep, and the tax when it is on) to list above the events, oldest first. */
  readonly notices?: readonly ChargeNotice[] | undefined;
  /** Entries to show, newest first. */
  readonly limit?: number;
  /** Compact layout scrolls the checklist and events together. */
  readonly parentScroll?: boolean;
  readonly scope?: ActivityScope;
  readonly onScopeChange?: (scope: ActivityScope) => void;
  readonly onExpand?: (trigger: HTMLButtonElement) => void;
  readonly onClose?: () => void;
}

export type ActivityScope = 'all' | 'yours';
export const ACTIVITY_TITLE = 'Recent Activity';

/** What the column shows: readable entries, newest first. */
export function feedEntries(
  view: PlayerView,
  feed: readonly FeedItem[],
  limit: number,
  names: CrewNames = {},
): FeedEntry[] {
  return buildFeedEntries(view, feed, names, limit);
}

/** Recent city events, newest first; a click flies the map there. */
export function FeedPanel({
  view,
  feed,
  lastSeenMs,
  nowMs,
  names,
  onFly,
  onReport,
  onBreakUp,
  onHaulSurplus,
  alternatePlot,
  onAlternatePlot = onFly,
  onFleet,
  notices = [],
  limit = 40,
  parentScroll = false,
  scope: sharedScope,
  onScopeChange,
  onExpand,
  onClose,
}: FeedPanelProps) {
  const [localScope, setScope] = useState<ActivityScope>('all');
  const scope = sharedScope ?? localScope;
  const relevant =
    scope === 'all' ? feed : feed.filter((item) => item.event.actors.includes(view.playerId));
  const entries = feedEntries(view, relevant, limit, names);
  const surplusDrafts = new Map<string, OrderDraft | null>();
  /** A full-warehouse entry offers a prefilled sell haul while that plot is still overflowing. */
  const surplusFor = (e: FeedEntry): OrderDraft | null => {
    if (e.eventKind !== 'production.wasted' || e.districtId === null) return null;
    if (surplusDrafts.has(e.districtId)) return surplusDrafts.get(e.districtId) ?? null;
    const d = view.districts[e.districtId];
    const draft = isOwn(d) && d.overflowing ? surplusHaulDraft(view, d, nowMs) : null;
    surplusDrafts.set(e.districtId, draft);
    return draft;
  };
  const fresh = entries.filter((e) => e.at > lastSeenMs).length;
  const changes = territoryChanges(feed, view.playerId, lastSeenMs);
  const operations = operationChanges(feed, view.playerId, lastSeenMs);
  const hasTerritory = changes.settled + changes.captured + changes.lost > 0;
  const hasOperations = Object.values(operations).some((count) => count > 0);
  const latestClaim = feed
    .filter(
      ({ event }) =>
        ['settle.started', 'settle.done', 'settle.failed'].includes(event.kind) &&
        event.data['owner'] === view.playerId,
    )
    .reduce<FeedItem | null>(
      (latest, entry) => (!latest || latest.seq < entry.seq ? entry : latest),
      null,
    );
  const failedClaim =
    latestClaim?.event.kind === 'settle.failed' && latestClaim.event.at > lastSeenMs
      ? latestClaim.seq
      : null;
  const parkedAtFailedPlot =
    onFleet &&
    failedClaim !== null &&
    Object.values(view.carriers).some(
      ({ owner, loc }) =>
        owner === view.playerId && 'at' in loc && loc.at === latestClaim?.event.districts[0],
    );
  return (
    <Panel
      title={ACTIVITY_TITLE}
      tag={lastSeenMs > 0 && fresh > 0 ? `${String(fresh)} NEW` : undefined}
      onExpand={onExpand}
      onClose={onClose}
      closeLabel="Close activity"
      className={cx(
        styles['feed'],
        parentScroll && styles['parent-scroll'],
        onClose && styles['expanded'],
      )}
    >
      <div
        className={styles['content']}
        role={onClose ? 'region' : undefined}
        aria-label={onClose ? 'Activity entries' : undefined}
        tabIndex={onClose ? 0 : undefined}
      >
        {(feed.length > 0 || scope === 'yours') && (
          <Tabs
            className={styles['scope']}
            label="Activity scope"
            value={scope}
            onChange={(id) => (onScopeChange ?? setScope)(id === 'yours' ? 'yours' : 'all')}
            tabs={[
              { id: 'all', label: 'ALL ACTIVITY' },
              { id: 'yours', label: 'YOURS' },
            ]}
          />
        )}
        {(hasTerritory || hasOperations) && (
          <div className={styles['return-summary']}>
            {hasTerritory && (
              <div>
                <strong>Your district changes</strong>
                <ul aria-label="District changes in the recent feed">
                  {changes.settled > 0 && <li>{changes.settled} settled</li>}
                  {changes.captured > 0 && <li>{changes.captured} captured</li>}
                  {changes.lost > 0 && <li className={styles['loss']}>{changes.lost} lost</li>}
                </ul>
              </div>
            )}
            {hasOperations && (
              <div>
                <strong>Your operations in this feed</strong>
                <ul aria-label="Operations in the recent feed">
                  {operations.builds > 0 && (
                    <li>
                      {operations.builds} {operations.builds === 1 ? 'build' : 'builds'} finished
                    </li>
                  )}
                  {operations.jobs > 0 && (
                    <li>
                      {operations.jobs} street {operations.jobs === 1 ? 'job' : 'jobs'} done
                    </li>
                  )}
                  {operations.hauls > 0 && (
                    <li>
                      {operations.hauls} {operations.hauls === 1 ? 'haul' : 'hauls'} arrived
                    </li>
                  )}
                  {operations.contracts > 0 && (
                    <li>
                      {operations.contracts} {operations.contracts === 1 ? 'contract' : 'contracts'}{' '}
                      completed
                    </li>
                  )}
                  {operations.convoyHits > 0 && (
                    <li className={styles['loss']}>
                      {operations.convoyHits} convoy {operations.convoyHits === 1 ? 'hit' : 'hits'}{' '}
                      suffered
                    </li>
                  )}
                </ul>
              </div>
            )}
          </div>
        )}
        {notices.length > 0 && (
          <ul className={styles['list']} aria-label="City charges">
            {[...notices].reverse().map((n) => (
              <li key={`charge-${String(n.atMs)}`} data-testid="charge-notice">
                <div
                  className={cx(
                    styles['entry'],
                    styles['notice'],
                    n.atMs > lastSeenMs && styles['fresh'],
                  )}
                  style={vars({ '--k': toneColor('warn') })}
                >
                  <span className={styles['glyph']} aria-hidden="true">
                    $
                  </span>
                  <span className={styles['body']}>
                    <span className={styles['kind']}>
                      {n.levyCredits > 0 ? 'CITY TAX' : 'UPKEEP'}{' '}
                      <small>{ago(nowMs, n.atMs)}</small>
                    </span>
                    <span className={styles['text']}>{n.text}</span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {entries.length === 0 ? (
          <p className={styles['empty']}>
            {scope === 'yours'
              ? 'No recent events involving your crews. Try All activity for city news.'
              : 'Quiet so far. Events will show up here.'}
          </p>
        ) : (
          <ul className={styles['list']}>
            {entries.map((e) => (
              <li key={e.seq}>
                <button
                  type="button"
                  className={cx(styles['entry'], e.at > lastSeenMs && styles['fresh'])}
                  style={vars({ '--k': toneColor(e.tone) })}
                  disabled={
                    e.districtId === null &&
                    !(onReport && (hasReport(e.eventKind) || hasRaidReport(e.eventKind)))
                  }
                  onClick={() => {
                    if (onReport && (hasReport(e.eventKind) || hasRaidReport(e.eventKind)))
                      onReport(e.seq);
                    else if (e.districtId !== null) onFly(e.districtId);
                  }}
                >
                  <span className={styles['glyph']} aria-hidden="true">
                    {e.glyph}
                  </span>
                  <span className={styles['body']}>
                    <span className={styles['kind']}>
                      {e.kind} <small>{ago(nowMs, e.at)}</small>
                    </span>
                    <span className={styles['text']}>{e.text}</span>
                    {siegeProgress(e) && <span className={styles['text']}>{siegeProgress(e)}</span>}
                  </span>
                </button>
                {onBreakUp &&
                  e.ambushId !== undefined &&
                  findAmbush(view, e.ambushId, nowMs) !== undefined &&
                  !clearUnderway(view, e.ambushId) && (
                    <div className={styles['actions']}>
                      <Button
                        variant="danger"
                        onClick={() => {
                          onBreakUp(e.ambushId as string);
                        }}
                      >
                        BREAK IT UP
                      </Button>
                    </div>
                  )}
                {onHaulSurplus && surplusFor(e) && (
                  <div className={styles['actions']}>
                    <Button
                      onClick={() => {
                        const draft = surplusFor(e);
                        if (draft) onHaulSurplus(draft);
                      }}
                    >
                      HAUL SURPLUS TO A HUB
                    </Button>
                  </div>
                )}
                {e.seq === failedClaim && (alternatePlot || parkedAtFailedPlot) && (
                  <div className={styles['actions']}>
                    {alternatePlot && (
                      <Button onClick={() => onAlternatePlot(alternatePlot)}>
                        FIND ANOTHER OPEN PLOT
                      </Button>
                    )}
                    {parkedAtFailedPlot && <Button onClick={onFleet}>CHECK PARKED CARRIERS</Button>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
