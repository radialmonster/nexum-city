import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ATOMS_PER_CENT, ATOMS_PER_UNIT } from '@nexum/sim';
import { BattleReport } from './BattleReport';
import { DistrictPanel } from './DistrictPanel';
import { Dossier } from './Dossier';
import { MarketPanel } from './MarketPanel';
import { buildReport } from './report';
import { buildDossier } from './rivalDossier';
import { Timeline } from './Timeline';
import { feedItem, makeView } from './testing';

const book = {
  bids: [{ price: 90, qty: 5 }],
  asks: [{ price: 110, qty: 4 }],
  civic: { bid: 92, ask: 108, bidDepth: 60, askDepth: 60 },
  refCents: 100,
  lastCents: 101,
  baseCents: 100,
  why: { from: null, distM: 0, global: 100, transport: 0, demand: 0, raid: 0, shortage: 0 },
};
const marketView = () =>
  makeView({
    self: {
      credits: 1000 * ATOMS_PER_CENT,
      stash: { h: { parts: 10 * ATOMS_PER_UNIT, power: 0, data: 0, supplies: 0 } },
      costs: { stash: {}, districts: {}, cargo: {} },
      score: 0,
      rushUntilMs: 0,
      jobs: [],
      jobNextMs: 0,
    },
    markets: { h: { parts: book, power: book, data: book, supplies: book } },
  });

describe('MarketPanel', () => {
  const setup = (onPlace = vi.fn(() => Promise.resolve(true))) => {
    render(
      <MarketPanel
        view={marketView()}
        feed={[]}
        hub="h"
        good="parts"
        onPlace={onPlace}
        onCancel={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    return onPlace;
  };

  it('draws both sides of the book with the civic offer', () => {
    setup();
    expect(screen.getByLabelText('Asks').querySelectorAll('li').length).toBeGreaterThan(1);
    expect(screen.getByLabelText('Bids').querySelectorAll('li').length).toBeGreaterThan(1);
    expect(screen.getAllByText('CITY').length).toBeGreaterThan(0);
  });

  it('explains a rejected order in plain words and places a valid one', async () => {
    const onPlace = setup();
    fireEvent.change(screen.getByLabelText(/PRICE/), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/QUANTITY/), { target: { value: '2' } });
    expect(screen.getByRole('alert').textContent?.length).toBeGreaterThan(5);
    fireEvent.change(screen.getByLabelText(/PRICE/), { target: { value: '1.00' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /PLACE|BUY/ }));
    await waitFor(() => {
      expect(onPlace).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'market.place',
          hub: 'h',
          good: 'parts',
          side: 'buy',
          price: 100,
          qty: 2,
        }),
      );
    });
  });
});

describe('Timeline', () => {
  it('shows an empty state, then a row with a recall button for a move', () => {
    const view = makeView();
    const { rerender } = render(
      <Timeline view={view} feed={[]} nowMs={view.nowMs} onRecall={vi.fn()} onFly={vi.fn()} />,
    );
    expect(screen.queryByRole('button', { name: /RECALL/ })).toBeNull();
    const onRecall = vi.fn();
    const moving = makeView({
      movements: {
        m1: {
          id: 'm1',
          owner: 'me',
          kind: 'move',
          from: 'a',
          to: 'b',
          crewIds: ['c1'],
          carrierId: null,
          carrierKind: 'foot',
          cargo: { parts: 0, power: 0, data: 0, supplies: 0 },
          route: ['a', 'b'],
          lengthM: 500,
          departMs: view.nowMs - 60_000,
          arriveMs: view.nowMs + 600_000,
        },
      },
    });
    rerender(
      <Timeline view={moving} feed={[]} nowMs={moving.nowMs} onRecall={onRecall} onFly={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /RECALL/ }));
    expect(onRecall).toHaveBeenCalledWith('m1');
  });
});

describe('BattleReport and Dossier', () => {
  const feed = [
    feedItem(1, 'siege.started', {
      districts: ['a'],
      actors: ['rival', 'me'],
      data: { attacker: 'rival', defender: 'me' },
    }),
    feedItem(2, 'combat.round', {
      districts: ['a'],
      actors: ['rival', 'me'],
      data: {
        round: 1,
        attackerStrength: 90,
        defenderStrength: 70,
        attackerLost: 3,
        defenderLost: 2,
      },
    }),
    feedItem(3, 'siege.broken', {
      districts: ['a'],
      actors: ['rival', 'me'],
      data: { attacker: 'rival', defender: 'me', reason: 'routed' },
    }),
  ];
  const view = makeView();

  it('renders a report and opens the rival dossier', () => {
    const report = buildReport(feed, view, 3);
    expect(report).not.toBeNull();
    const onRival = vi.fn();
    render(
      <BattleReport
        report={report as NonNullable<typeof report>}
        me="me"
        nowMs={view.nowMs}
        onRival={onRival}
        onFly={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('SIEGE BROKEN')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'rival' }));
    expect(onRival).toHaveBeenCalledWith('rival');
  });

  it('lists the rival districts and history', () => {
    render(
      <Dossier
        dossier={buildDossier(view, feed, 'rival')}
        nowMs={view.nowMs}
        onFly={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Beta Stacks')).toBeTruthy();
    expect(screen.getByText(/They started a siege/)).toBeTruthy();
  });
});

describe('District recruitment', () => {
  it('names warehouse shortfalls and recruits at the selected district', async () => {
    const view = makeView();
    const home = view.districts['a'];
    if (home?.relation !== 'own') throw new Error('Missing owned test district');
    const onRecruit = vi.fn(async () => true);
    const props = {
      districtId: 'a',
      nowMs: view.nowMs,
      onStance: vi.fn(),
      onBuild: vi.fn(),
      onFly: vi.fn(),
      onRecruit,
    };
    const { rerender } = render(<DistrictPanel {...props} view={view} />);
    const recruit = () => screen.getByRole('button', { name: /^recruit crew/i });
    expect(recruit()).toHaveProperty('disabled', true);
    expect(screen.getByText(/Need 20 more supplies here/)).toBeTruthy();
    home.warehouse.supplies = 20 * ATOMS_PER_UNIT;
    rerender(
      <DistrictPanel
        {...props}
        view={{ ...view, self: { ...view.self, credits: 150 * ATOMS_PER_UNIT } }}
      />,
    );
    expect(recruit()).toHaveProperty('disabled', false);
    fireEvent.click(recruit());
    await waitFor(() => expect(onRecruit).toHaveBeenCalledWith('a'));
  });
});

describe('Fleet shop', () => {
  const props = {
    districtId: 'a',
    nowMs: 1_000_000,
    onStance: vi.fn(),
    onBuild: vi.fn(),
    onFly: vi.fn(),
  };
  it('buys at the selected district when you can afford it', () => {
    const onBuyCarrier = vi.fn();
    render(
      <DistrictPanel
        {...props}
        view={makeView({
          self: {
            credits: 400 * ATOMS_PER_UNIT,
            stash: {},
            costs: { stash: {}, districts: {}, cargo: {} },
            score: 0,
            rushUntilMs: 0,
            jobs: [],
            jobNextMs: 0,
          },
        })}
        onBuyCarrier={onBuyCarrier}
      />,
    );
    expect(screen.getByTestId('runner-pitch').textContent).toContain('35% chance to slip past');
    fireEvent.click(screen.getByRole('button', { name: /buy runner/i }));
    expect(onBuyCarrier).toHaveBeenCalledWith('a', 'runner');
  });
  it('is disabled with a reason when you cannot afford it', () => {
    render(<DistrictPanel {...props} view={makeView()} onBuyCarrier={vi.fn()} />);
    expect(screen.getByRole('button', { name: /buy runner/i })).toHaveProperty('disabled', true);
    expect(screen.getByTestId('runner-pitch').textContent).toContain('Needs 300 credits');
  });

  it('requires a completed Garage for specialists and shows their separate prices and abilities', () => {
    const base = makeView();
    const stock = { ...base, self: { ...base.self, credits: 1000 * ATOMS_PER_UNIT } };
    const home = stock.districts['a'];
    if (home?.relation !== 'own') throw new Error('test district is not owned');
    const onBuyCarrier = vi.fn();
    const { rerender } = render(
      <DistrictPanel {...props} view={stock} onBuyCarrier={onBuyCarrier} />,
    );
    const lockbox = screen.getByRole('button', { name: /buy lockbox.*650 cr/i });
    const mule = screen.getByRole('button', { name: /buy mule.*450 cr/i });
    expect(lockbox).toHaveProperty('disabled', true);
    expect(mule).toHaveProperty('disabled', true);
    expect(screen.getByTestId('lockbox-pitch').textContent).toContain('completed Garage');
    expect(screen.getByTestId('lockbox-pitch').textContent).toContain('50% less cargo');
    expect(screen.getByTestId('mule-pitch').textContent).toContain('30% less power');

    const withGarage = {
      ...stock,
      districts: {
        ...stock.districts,
        a: { ...home, buildings: [{ type: 'garage' as const, level: 1 }] },
      },
    };
    rerender(<DistrictPanel {...props} view={withGarage} onBuyCarrier={onBuyCarrier} />);
    expect(screen.getByRole('button', { name: /buy runner.*255 cr/i })).toBeTruthy();
    expect(lockbox).toHaveProperty('disabled', false);
    expect(mule).toHaveProperty('disabled', false);
    fireEvent.click(lockbox);
    fireEvent.click(mule);
    expect(onBuyCarrier.mock.calls).toEqual([
      ['a', 'lockbox'],
      ['a', 'mule'],
    ]);

    const owned = {
      ...withGarage,
      self: { ...withGarage.self, credits: 449 * ATOMS_PER_UNIT },
      carriers: {
        ...withGarage.carriers,
        q: { id: 'q', owner: 'me', kind: 'lockbox' as const, loc: { movement: 'travel' } },
      },
    };
    rerender(<DistrictPanel {...props} view={owned} onBuyCarrier={onBuyCarrier} />);
    expect(lockbox).toHaveProperty('disabled', true);
    expect(mule).toHaveProperty('disabled', true);
    expect(screen.getByTestId('lockbox-pitch').textContent).toContain('Fleet limit reached');
    expect(screen.getByTestId('mule-pitch').textContent).toContain('Needs 450 credits');
  });

  it('keeps the three-seat Crew Bus locked until the Garage reaches level two', () => {
    const view = makeView();
    const home = view.districts['a'];
    if (home?.relation !== 'own') throw new Error('Missing Garage fixture');
    home.buildings = [{ type: 'garage', level: 1 }];
    view.self.credits = 1000 * ATOMS_PER_UNIT;
    const onBuyCarrier = vi.fn();
    const { rerender } = render(
      <DistrictPanel {...props} view={view} onBuyCarrier={onBuyCarrier} />,
    );
    const bus = screen.getByRole('button', { name: /buy crew bus.*850 cr/i });
    expect(bus).toHaveProperty('disabled', true);
    expect(screen.getByTestId('crewbus-pitch').textContent).toContain('completed Garage Lv 2');
    expect(screen.getByTestId('crewbus-pitch').textContent).toContain('60% more power');
    home.buildings = [{ type: 'garage', level: 2 }];
    rerender(<DistrictPanel {...props} view={{ ...view }} onBuyCarrier={onBuyCarrier} />);
    expect(bus).toHaveProperty('disabled', false);
    fireEvent.click(bus);
    expect(onBuyCarrier).toHaveBeenCalledExactlyOnceWith('a', 'crewbus');
  });

  it('does not send two of the same purchase while the first is pending', async () => {
    const view = makeView();
    view.self.credits = 1000 * ATOMS_PER_UNIT;
    let finish: (outcome: boolean) => void = () => undefined;
    const holding = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const onBuyCarrier = vi.fn(() => holding);
    render(<DistrictPanel {...props} view={view} onBuyCarrier={onBuyCarrier} />);
    const runner = screen.getByRole('button', { name: /buy runner/i });
    fireEvent.click(runner);
    expect(runner).toHaveProperty('disabled', true);
    expect(runner.textContent).toContain('BUYING RUNNER');
    fireEvent.click(runner);
    expect(onBuyCarrier).toHaveBeenCalledTimes(1);
    finish(false);
    await waitFor(() => expect(runner).toHaveProperty('disabled', false));
  });
});

describe('Crew Quarters', () => {
  it('quotes and enables the reduced supplies at a completed Quarters', () => {
    const view = makeView();
    const home = view.districts['a'];
    if (home?.relation !== 'own') throw new Error('Missing Quarters fixture');
    home.warehouse.supplies = 15 * ATOMS_PER_UNIT;
    view.self.credits = 150 * ATOMS_PER_UNIT;
    const onBuild = vi.fn();
    const props = {
      districtId: 'a',
      nowMs: view.nowMs,
      onStance: vi.fn(),
      onBuild,
      onRecruit: vi.fn(),
      onFly: vi.fn(),
    };
    const { rerender } = render(<DistrictPanel {...props} view={view} />);
    const recruit = screen.getByRole('button', { name: /recruit crew.*150 cr/i });
    expect(recruit).toHaveProperty('disabled', true);
    expect(screen.getByText(/Need 5 more supplies/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Plan Crew Quarters' }));
    expect(onBuild).toHaveBeenCalledExactlyOnceWith('a', 'quarters');
    home.buildings = [{ type: 'quarters', level: 1 }];
    rerender(<DistrictPanel {...props} view={{ ...view }} />);
    expect(recruit).toHaveProperty('disabled', false);
    expect(
      screen.getByText(/Uses 15 supplies from this district with Crew Quarters Lv 1/),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Plan Crew Quarters Lv 2' })).toBeTruthy();
  });
});
