import type { FeedItem } from '@nexum/contracts';
import { describe, expect, it } from 'vitest';
import {
  ago,
  buildFeedEntries,
  describeEvent,
  formatUnits,
  operationChanges,
  siegeProgress,
  type FeedEntry,
} from './feed';
import { feedItem, makeView } from './testing';

const view = makeView();

describe('operationChanges', () => {
  it('counts personal outcomes after the visit cutoff without treating a poster or raider as the beneficiary', () => {
    const mine = ['me'];
    const rival = ['rival'];
    const feed: FeedItem[] = [
      feedItem(1, 'build.done', { actors: mine, at: 900 }),
      feedItem(2, 'job.done', { actors: mine, at: 1_000 }),
      feedItem(3, 'build.done', { actors: mine, data: { building: 'walls', level: 2 } }),
      feedItem(4, 'build.done', { actors: rival }),
      feedItem(5, 'job.done', { actors: mine }),
      feedItem(6, 'job.failed', { actors: mine }),
      feedItem(7, 'job.done', { actors: rival }),
      feedItem(8, 'arrived', {
        actors: mine,
        data: { movement: 'haul', recalled: false, cargo: 0, sent: 20 },
      }),
      feedItem(9, 'arrived', { actors: mine, data: { movement: { kind: 'haul' } } }),
      feedItem(10, 'arrived', { actors: mine, data: { movement: 'haul', recalled: true } }),
      feedItem(11, 'arrived', {
        actors: mine,
        data: { movement: 'move', recalled: false, autoReturn: 'finished' },
      }),
      feedItem(12, 'arrived', { actors: rival, data: { movement: 'haul', recalled: false } }),
      feedItem(13, 'contract.done', { actors: ['me', 'rival'], data: { taker: 'rival' } }),
      feedItem(14, 'contract.done', { actors: ['rival', 'me'], data: { taker: 'me' } }),
      feedItem(15, 'contract.done', { actors: rival, data: { taker: 'me' } }),
      feedItem(16, 'contract.progress', { actors: mine, data: { taker: 'me' } }),
      feedItem(17, 'raid.hit', { actors: ['me', 'rival'] }),
      feedItem(18, 'raid.hit', { actors: ['rival', 'me'] }),
      feedItem(19, 'raid.evaded', { actors: ['rival', 'me'] }),
      feedItem(20, 'raid.repelled', { actors: ['rival', 'me'] }),
    ];
    expect(operationChanges(feed, 'me', 1_000)).toEqual({
      builds: 1,
      jobs: 1,
      hauls: 2,
      contracts: 1,
      convoyHits: 1,
    });
    expect(operationChanges(feed, 'me', 0)).toEqual({
      builds: 0,
      jobs: 0,
      hauls: 0,
      contracts: 0,
      convoyHits: 0,
    });
  });
});

describe('describeEvent', () => {
  it('states whether my standby crew left or could not leave without briefing rivals', () => {
    const data = { from: 'a', target: 'b', crewId: 'c1', carrierId: null };
    const sent = feedItem(1, 'reserve.sent', { actors: ['me'], districts: ['b'], data });
    expect(describeEvent(sent, view)).toMatchObject({
      kind: 'STANDBY RELIEF',
      districtId: 'b',
      text: 'Crew 1 left Alpha Docks to reinforce Beta Stacks as planned.',
    });
    const missed = feedItem(2, 'reserve.missed', {
      actors: ['me'],
      districts: ['b'],
      data: { ...data, reason: 'crew_busy' },
    });
    expect(describeEvent(missed, view)?.text).toContain('A crew is already on the road.');
    expect(
      describeEvent({ ...sent, event: { ...sent.event, actors: ['rival'] } }, view),
    ).toBeNull();
  });
  it('shows my pickup outcome and links to the destination, without leaking it to rivals', () => {
    const owner = makeView({
      carriers: { v: { id: 'v', owner: 'me', kind: 'van', loc: { at: 'b' } } },
    });
    const data = {
      movement: 'move',
      recoveryCarrierId: 'v',
      recovery: 'picked_up',
      recoveryTo: 'a',
    };
    const event = (actor: string) =>
      feedItem(1, 'arrived', { districts: ['b'], actors: [actor], data });
    expect(describeEvent(event('me'), owner)).toMatchObject({
      kind: 'PICKUP',
      districtId: 'a',
      text: 'Your crew picked up Van 1. They are driving back to Alpha Docks.',
    });
    expect(describeEvent(event('rival'), owner)?.text).toBe('Crews arrived at Beta Stacks.');
  });
  it('jumps to the backup for my rerouted settlers without describing it to a rival', () => {
    const event = (actor: string) =>
      feedItem(1, 'arrived', {
        districts: ['a'],
        actors: [actor],
        data: { movement: 'settle', settlementRedirect: 'b' },
      });
    expect(describeEvent(event('me'), view)).toMatchObject({
      districtId: 'b',
      text: expect.stringContaining(
        'kept their supplies and are heading to the backup plot at Beta Stacks',
      ),
    });
    expect(describeEvent(event('rival'), view)).toMatchObject({
      districtId: 'a',
      text: 'Crews arrived at Alpha Docks.',
    });
  });

  it('shows a booked arrival sale separately from the return, and keeps it private', () => {
    const data = {
      movement: 'haul',
      autoReturn: 'started',
      autoReturnTo: 'a',
      autoSale: {
        status: 'placed',
        good: 'parts',
        minPrice: 600,
        qty: 4,
        orderId: 'o1',
        remaining: 1,
      },
    };
    const event = (player: string) =>
      feedItem(1, 'arrived', { districts: ['b'], actors: [player], data });
    expect(describeEvent(event('me'), view)?.text).toContain(
      'Listed 4 parts at 6.00 cr minimum. 1 remains on the book.',
    );
    expect(describeEvent(event('me'), view)?.text).toContain('heading back empty');
    expect(describeEvent(event('rival'), view)?.text).not.toContain('Listed');
  });

  it('keeps an actor-only historical scout report readable after it expires', () => {
    const data = {
      movement: 'scout',
      scoutIntel: { wallsLevel: 2, stance: 'hold', untilMs: 2000 },
    };
    const report = feedItem(1, 'arrived', { districts: ['b'], actors: ['me'], data });
    expect(describeEvent(report, view)).toMatchObject({
      kind: 'SCOUT REPORT',
      text: expect.stringContaining('Walls Lv 2 · Hold'),
    });
    const other = feedItem(1, 'arrived', { districts: ['b'], actors: ['rival'], data });
    expect(describeEvent(other, view)?.text).not.toContain('Walls');
  });

  it('records only the actual discarded good and quantity, privately', () => {
    const data = { movement: 'haul', spaceMade: { good: 'data', qty: 3.25 } };
    const item = (actor: string, recalled = false) =>
      feedItem(1, 'arrived', { districts: ['a'], actors: [actor], data: { ...data, recalled } });
    expect(describeEvent(item('me'), view)?.text).toContain('Discarded 3.25 data to make room.');
    expect(describeEvent(item('rival'), view)?.text).not.toContain('Discarded');
    expect(describeEvent(item('me', true), view)?.text).not.toContain('Discarded');
  });

  it('reports a partial stash handoff instead of pretending the entire pickup happened', () => {
    const data = {
      movement: 'move',
      hubCollection: { status: 'collected', good: 'data', qty: 4, wanted: 10, home: 'a' },
    };
    const item = (actor: string) =>
      feedItem(1, 'arrived', { districts: ['b'], actors: [actor], data });
    expect(describeEvent(item('me'), view)).toMatchObject({
      kind: 'PICKUP',
      tone: 'warn',
      text: 'Picked up 4 of 10 data at Beta Stacks. Returning to Alpha Docks.',
    });
    expect(describeEvent(item('rival'), view)?.text).toBe('Crews arrived at Beta Stacks.');
  });
  it('uses live arrival kinds and gives recall priority over the original order', () => {
    const arrival = (data: FeedItem['event']['data']) =>
      describeEvent(feedItem(1, 'arrived', { districts: ['a'], data }), view)?.text;
    expect(arrival({ movement: 'haul' })).toBe('Delivery arrived at Alpha Docks.');
    expect(arrival({ movement: 'haul', recalled: true })).toBe('Crews came back to Alpha Docks.');
    expect(arrival({ movement: { kind: 'scout' } })).toBe('Scouts reached Alpha Docks.');
    expect(arrival({ movement: 'haul', autoReturn: 'started', autoReturnTo: 'b' })).toContain(
      'Crews are heading back empty to Beta Stacks.',
    );
    expect(arrival({ movement: 'haul', autoReturn: 'skipped', autoReturnTo: 'b' })).toContain(
      'Beta Stacks is no longer yours.',
    );
    expect(arrival({ movement: 'move', autoReturn: 'finished' })).toBe(
      'Your crews returned empty to Alpha Docks.',
    );
  });

  it('flags a siege on your district as a threat that flies to it', () => {
    const e = describeEvent(
      feedItem(1, 'siege.started', {
        districts: ['a'],
        data: { attacker: 'rival', defender: 'me' },
      }),
      view,
    );
    expect(e).toMatchObject({ kind: 'THREAT', tone: 'danger', districtId: 'a' });
    expect(e?.text).toContain('Alpha Docks');
  });

  it('describes your own siege differently from a rival one', () => {
    const e = describeEvent(
      feedItem(1, 'siege.started', {
        districts: ['b'],
        data: { attacker: 'me', defender: 'rival' },
      }),
      view,
    );
    expect(e?.text).toMatch(/Your crews/);
  });

  it('announces a new crew with its plot and frontier side', () => {
    const e = describeEvent(
      feedItem(1, 'player.joined', {
        actors: ['p9'],
        districts: ['a'],
        data: { reason: 'new', crew: 'kestrel_9', district: 'Kestrel Yard', side: 'east' },
      }),
      view,
    );
    expect(e).toMatchObject({ kind: 'NEWCOMER', tone: 'special' });
    expect(e?.text).toBe('New crew kestrel_9 founded Kestrel Yard on the east frontier.');
  });

  it('tells you when you are the newcomer', () => {
    const e = describeEvent(
      feedItem(1, 'player.joined', {
        actors: ['me'],
        districts: ['a'],
        data: { reason: 'new', crew: 'me', district: 'Kestrel Yard', side: 'centre' },
      }),
      view,
    );
    expect(e?.text).toBe('You founded Kestrel Yard.');
  });

  it('describes a frontier plot opening', () => {
    const e = describeEvent(feedItem(1, 'frontier.opened', { districts: ['a'] }), view);
    expect(e).toMatchObject({ kind: 'CITY GROWS' });
    expect(e?.text).toContain('Alpha Docks');
  });

  it('hides events a player does not need to read', () => {
    for (const k of ['siege.progress', 'score.tick'] as const)
      expect(describeEvent(feedItem(1, k), view)).toBeNull();
  });
});

describe('formatting', () => {
  it('formats whole units', () => {
    expect(formatUnits(1234.6)).toBe('1,235');
  });
  it('says how long ago', () => {
    expect(ago(10 * 60_000, 0)).toMatch(/10/);
  });
});

describe('buildFeedEntries', () => {
  const started = feedItem(1, 'siege.started', {
    actors: ['rival'],
    districts: ['a'],
    data: { attacker: 'rival', defender: 'me' },
  });
  const rnd = (seq: number, r: number, a: number, d: number) =>
    feedItem(seq, 'combat.round', {
      districts: ['a'],
      data: { round: r, attackerStrength: a, defenderStrength: d },
    });
  const view = makeView();

  it('shows siege.started and folds rounds into one running card', () => {
    const out = buildFeedEntries(view, [started, rnd(2, 1, 90, 70), rnd(3, 2, 80, 60)], {});
    expect(out).toHaveLength(1);
    expect(out[0]?.eventKind).toBe('siege.started');
    expect(out[0]?.siege).toEqual({ rounds: 2, attackerStrength: 80, defenderStrength: 60 });
    expect(siegeProgress(out[0] as FeedEntry)).toContain('Round 2');
  });

  it('ignores rounds with no open siege and closes the card on capture', () => {
    expect(buildFeedEntries(view, [rnd(1, 1, 5, 5)], {})).toHaveLength(0);
    const out = buildFeedEntries(
      view,
      [
        started,
        feedItem(2, 'siege.broken', { districts: ['a'], actors: ['rival'] }),
        rnd(3, 1, 1, 1),
      ],
      {},
    );
    expect(out.every((e) => !e.siege)).toBe(true);
  });

  it('uses crew names', () => {
    const out = buildFeedEntries(view, [started], { rival: 'Iron Wolves' });
    expect(JSON.stringify(out)).toContain('Iron Wolves');
  });
});

describe('settle events', () => {
  it('words started, done and failed for you and for rivals', () => {
    const at = { districts: ['b'] };
    expect(
      describeEvent(feedItem(1, 'settle.started', { ...at, data: { owner: 'me' } }), view)?.text,
    ).toContain('Your crew is settling');
    expect(
      describeEvent(feedItem(2, 'settle.started', { ...at, data: { owner: 'rival' } }), view)?.text,
    ).toContain('A rival is settling');
    expect(
      describeEvent(feedItem(3, 'settle.done', { ...at, data: { owner: 'me' } }), view)?.text,
    ).toContain('is yours');
    const failed = describeEvent(
      feedItem(4, 'settle.failed', { ...at, data: { owner: 'me', reason: 'taken' } }),
      view,
    );
    expect(failed).toMatchObject({ kind: 'SETTLE', tone: 'danger' });
    expect(failed?.text).toContain('another crew reached the plot first');
  });
});

describe('raid events', () => {
  const at = { districts: ['a', 'b'] };
  const hit = (actors: string[]) =>
    feedItem(1, 'raid.hit', {
      ...at,
      actors,
      data: {
        stolen: { parts: 12 },
        destroyed: {},
        remaining: { parts: 18 },
        raiderStrength: 5,
        guard: 0,
        escortLost: 0,
      },
    });

  it('words a hit from the victim, the raider and a bystander', () => {
    const victim = describeEvent(hit(['rival', 'me']), view);
    expect(victim?.tone).toBe('danger');
    expect(victim?.text).toContain('Raiders hit your haul between');
    expect(victim?.text).toContain('lost 12 parts');
    const raider = describeEvent(hit(['me', 'rival']), view);
    expect(raider?.text).toContain('Your ambush between');
    expect(raider?.text).toContain('stole 12 parts');
    expect(describeEvent(hit(['x', 'y']), view)?.text).toContain('raided');
  });

  it('announces an ambush being set, repelled and ended', () => {
    const set = describeEvent(feedItem(2, 'raid.set', { ...at, actors: ['me'] }), view);
    expect(set?.kind).toBe('AMBUSH');
    expect(set?.text).toContain('waiting in ambush');
    expect(
      describeEvent(
        feedItem(3, 'raid.repelled', {
          ...at,
          actors: ['rival', 'me'],
          data: { raiderStrength: 3, guard: 6, raiderLost: 1 },
        }),
        view,
      ),
    ).toBeTruthy();
    const ended = describeEvent(
      feedItem(4, 'raid.ended', {
        ...at,
        actors: ['me'],
        data: { loot: { parts: 7 }, reason: 'expired', struck: 1 },
      }),
      view,
    );
    expect(ended?.text).toContain('7 parts');
  });

  it('folds the ambush end card into the strike card unless loot came home', () => {
    const rep = feedItem(3, 'raid.repelled', {
      ...at,
      actors: ['me', 'rival'],
      data: { raiderStrength: 3, guard: 6, raiderLost: 1 },
    });
    const end = (seq: number, data: Record<string, string | number | Record<string, number>>) =>
      feedItem(seq, 'raid.ended', { ...at, actors: ['me'], data });
    const kinds = (items: ReturnType<typeof feedItem>[]) =>
      buildFeedEntries(view, items).map((e) => e.eventKind);
    expect(kinds([rep, end(4, { reason: 'repelled', struck: 1, loot: {} })])).toEqual([
      'raid.repelled',
    ]);
    expect(kinds([end(4, { reason: 'expired', struck: 0, loot: {} })])).toEqual(['raid.ended']);
    expect(kinds([rep, end(4, { reason: 'full', struck: 1, loot: { parts: 7 } })])).toEqual([
      'raid.ended',
      'raid.repelled',
    ]);
  });

  it('words an evaded ambush from both sides and folds the ambush end card into it', () => {
    const at2 = { districts: ['a', 'b'] };
    const data = { movementId: 'm1', haulId: 'h1', chancePercent: 35 };
    const mine = describeEvent(
      feedItem(5, 'raid.evaded', { ...at2, actors: ['rival', 'me'], data }),
      view,
    );
    expect(mine).toMatchObject({ kind: 'RAID', tone: 'ok' });
    expect(mine?.text).toContain('Your Runner slipped past an ambush between');
    const theirs = describeEvent(
      feedItem(5, 'raid.evaded', { ...at2, actors: ['me', 'rival'], data }),
      view,
    );
    expect(theirs?.tone).toBe('warn');
    expect(theirs?.text).toContain('A Runner slipped past your ambush between');
    const end = feedItem(6, 'raid.ended', {
      ...at2,
      actors: ['me'],
      data: { reason: 'expired', struck: 1, loot: {} },
    });
    expect(
      buildFeedEntries(view, [
        feedItem(5, 'raid.evaded', { ...at2, actors: ['me', 'rival'], data }),
        end,
      ]).map((e) => e.eventKind),
    ).toEqual(['raid.evaded']);
  });

  it('shows only your own Runner purchases', () => {
    const bought = (who: string) =>
      describeEvent(
        feedItem(7, 'carrier.bought', {
          districts: ['a'],
          actors: [who],
          data: { carrierId: 'k9', kind: 'runner', credits: 700 },
        }),
        view,
      );
    expect(bought('me')?.text).toBe('You bought a Runner at Alpha Docks.');
    expect(bought('rival')).toBeNull();
  });
});

describe('watchtower and wear events', () => {
  it('describes a spotted ambush with the street and the end time', () => {
    const e = describeEvent(
      feedItem(1, 'raid.spotted', {
        districts: ['a', 'b'],
        data: { movementId: 'm1', untilMs: 14 * 3_600_000 + 20 * 60_000, owner: 'rival' },
      }),
      view,
    );
    expect(e).toMatchObject({ kind: 'WATCHTOWER', tone: 'warn' });
    expect(e?.text).toContain('until 14:20');
  });

  it('folds worn and repaired carriers away quietly', () => {
    expect(
      describeEvent(feedItem(1, 'carrier.worn', { data: { carrierId: 'v1' } }), view),
    ).toBeNull();
    expect(
      describeEvent(feedItem(2, 'carrier.repaired', { data: { carrierId: 'v1' } }), view),
    ).toBeNull();
  });
});

describe('playtest fix events', () => {
  it('explains a routed siege in plain words', () => {
    const e = describeEvent(
      feedItem(1, 'siege.broken', {
        districts: ['b'],
        actors: ['me'],
        data: { attacker: 'me', defender: 'neutral', reason: 'routed', defence: 20 },
      }),
      view,
    );
    expect(e?.text).toContain('worn down by the neutral guard (defence 20)');
    expect(e?.text).toContain('Send two crews to take a neutral plot.');
  });

  it('says how much a full warehouse loses an hour', () => {
    const e = describeEvent(
      feedItem(1, 'production.wasted', {
        districts: ['a'],
        actors: ['me'],
        data: { ongoing: true, good: 'power', perHour: 18, capacity: 120 },
      }),
      view,
    );
    expect(e?.text).toContain('Full'.toLowerCase());
    expect(e?.text).toContain('losing 18 power an hour');
  });
});

describe('shortage cards', () => {
  it('announces a shortage with the price rise and the hours', () => {
    const e = describeEvent(
      feedItem(1, 'market.shortage', {
        districts: ['b'],
        data: { hub: 'b', good: 'parts', hours: 6, refPercent: 40 },
      }),
      view,
    );
    expect(e).toMatchObject({ kind: 'SHORTAGE', tone: 'warn' });
    expect(e?.text).toContain('short of parts');
    expect(e?.text).toContain('+40% for 6h');
  });

  it('says when a shortage is over', () => {
    const e = describeEvent(
      feedItem(2, 'market.shortage.ended', { districts: ['b'], data: { hub: 'b', good: 'parts' } }),
      view,
    );
    expect(e?.text).toContain('no longer short of parts');
  });
});
