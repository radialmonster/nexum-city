import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toAtoms } from '@nexum/sim';
import { describe, expect, it, vi } from 'vitest';
import { DistrictPanel } from './DistrictPanel';
import { FeedPanel } from './FeedPanel';
import { LoginScreen } from './LoginScreen';
import { buildOrder, OrderCard } from './OrderCard';
import { feedItem, makeView } from './testing';

describe('LoginScreen', () => {
  it('signs in with trimmed credentials, and registers from the other tab', async () => {
    const onLogin = vi.fn(() => Promise.resolve(true));
    const onRegister = vi.fn(() => Promise.resolve(true));
    render(<LoginScreen onLogin={onLogin} onRegister={onRegister} />);
    fireEvent.change(screen.getByLabelText('USERNAME'), { target: { value: ' ann ' } });
    fireEvent.change(screen.getByLabelText('PASSWORD'), { target: { value: 'hunter2hunter2' } });
    fireEvent.click(screen.getByRole('button', { name: 'SIGN IN' }));
    await waitFor(() => {
      expect(onLogin).toHaveBeenCalledWith({ username: 'ann', password: 'hunter2hunter2' });
    });
    fireEvent.click(screen.getByRole('tab', { name: 'REGISTER' }));
    fireEvent.click(screen.getByRole('button', { name: 'CREATE ACCOUNT' }));
    await waitFor(() => {
      expect(onRegister).toHaveBeenCalled();
    });
  });
});

describe('FeedPanel', () => {
  const view = makeView();

  it('says so when nothing has happened', () => {
    render(<FeedPanel view={view} feed={[]} lastSeenMs={0} nowMs={view.nowMs} onFly={vi.fn()} />);
    expect(screen.getByText(/Quiet so far/)).toBeTruthy();
  });

  it('lists newest first and flies to the district on click', () => {
    const onFly = vi.fn();
    const feed = [
      feedItem(1, 'siege.started', {
        districts: ['b'],
        data: { attacker: 'me', defender: 'rival' },
      }),
      feedItem(2, 'siege.started', {
        districts: ['a'],
        data: { attacker: 'rival', defender: 'me' },
      }),
    ];
    render(<FeedPanel view={view} feed={feed} lastSeenMs={0} nowMs={view.nowMs} onFly={onFly} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons[0]?.textContent).toContain('THREAT');
    fireEvent.click(buttons[0] as HTMLElement);
    expect(onFly).toHaveBeenCalledWith('a');
  });

  it('summarizes only your district changes after the last visit, regardless of display limit', () => {
    const feed = [
      feedItem(1, 'settle.done', { data: { owner: 'me' } }),
      feedItem(2, 'settle.done', { data: { owner: 'me' } }),
      feedItem(3, 'siege.captured', { data: { attacker: 'me', defender: 'rival' } }),
      feedItem(4, 'siege.captured', { data: { attacker: 'rival', defender: 'me' } }),
      feedItem(5, 'siege.captured', { data: { attacker: 'rival', defender: 'neutral' } }),
    ];
    const props = { view, feed, nowMs: view.nowMs, limit: 1, onFly: vi.fn() };
    const { rerender } = render(<FeedPanel {...props} lastSeenMs={1000} />);
    expect(
      screen.getByRole('list', { name: 'District changes in the recent feed' }).textContent,
    ).toBe('1 settled1 captured1 lost');
    rerender(<FeedPanel {...props} lastSeenMs={0} />);
    expect(screen.queryByText('Your district changes')).toBeNull();
  });

  it('keeps recent operations beyond the display limit in both scopes, without adding first-visit noise', () => {
    const feed = [
      feedItem(1, 'build.done', {
        actors: ['me'],
        districts: ['a'],
        data: { building: 'walls', level: 2 },
      }),
      feedItem(2, 'build.done', {
        actors: ['me'],
        districts: ['a'],
        data: { building: 'depot', level: 1 },
      }),
      feedItem(3, 'arrived', {
        actors: ['me'],
        districts: ['b'],
        data: { movement: 'haul', recalled: false },
      }),
      feedItem(4, 'player.joined', {
        actors: ['rival'],
        districts: ['b'],
        data: { reason: 'new', crew: 'Rival crew' },
      }),
    ];
    const props = { view, feed, nowMs: view.nowMs, limit: 1, onFly: vi.fn() };
    const { rerender } = render(<FeedPanel {...props} lastSeenMs={1_000} />);
    const rows = () => within(screen.getByRole('list', { name: 'Operations in the recent feed' }));
    expect(
      rows()
        .getAllByRole('listitem')
        .map((row) => row.textContent),
    ).toEqual(['1 build finished', '1 haul arrived']);
    expect(screen.getByText(/New crew Rival crew/)).toBeTruthy();
    expect(screen.queryByText(/Delivery arrived at/)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'YOURS' }));
    expect(rows().getByText('1 build finished')).toBeTruthy();
    expect(screen.getByText(/Delivery arrived at/)).toBeTruthy();
    expect(screen.queryByText(/New crew Rival crew/)).toBeNull();
    rerender(<FeedPanel {...props} lastSeenMs={0} />);
    expect(screen.queryByRole('list', { name: 'Operations in the recent feed' })).toBeNull();
  });

  it('finds a replacement for your latest failed claim without offering one after success', () => {
    const failure = feedItem(2, 'settle.failed', {
      districts: ['a'],
      data: { owner: 'me', reason: 'taken' },
    });
    const rivalFailure = feedItem(3, 'settle.failed', {
      districts: ['a'],
      data: { owner: 'rival', reason: 'raided' },
    });
    const onFly = vi.fn();
    const props = { view, lastSeenMs: 1_000, nowMs: view.nowMs, alternatePlot: 'b', onFly };
    const { rerender } = render(<FeedPanel {...props} feed={[failure, rivalFailure]} />);
    expect(screen.getByText(/another crew reached the plot first/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'FIND ANOTHER OPEN PLOT' }));
    expect(onFly).toHaveBeenCalledExactlyOnceWith('b');
    const success = feedItem(4, 'settle.done', { data: { owner: 'me' } });
    rerender(<FeedPanel {...props} feed={[failure, rivalFailure, success]} />);
    expect(screen.queryByRole('button', { name: 'FIND ANOTHER OPEN PLOT' })).toBeNull();
  });

  it('links to the fleet only while you still own a carrier parked at the failed plot', () => {
    const failure = feedItem(2, 'settle.failed', {
      districts: ['b'],
      data: { owner: 'me', reason: 'taken' },
    });
    const onFleet = vi.fn();
    const props = { feed: [failure], lastSeenMs: 1000, nowMs: view.nowMs, onFleet, onFly: vi.fn() };
    const carrier = { id: 'v', owner: 'me', kind: 'van' as const, loc: { at: 'b' } };
    const { rerender } = render(
      <FeedPanel {...props} view={makeView({ carriers: { v: carrier } })} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'CHECK PARKED CARRIERS' }));
    expect(onFleet).toHaveBeenCalledOnce();
    rerender(
      <FeedPanel
        {...props}
        view={makeView({ carriers: { v: { ...carrier, loc: { movement: 'm' } } } })}
      />,
    );
    expect(screen.queryByRole('button', { name: 'CHECK PARKED CARRIERS' })).toBeNull();
  });

  it('filters city news from the feed without dropping events involving your crews', () => {
    const feed = [
      feedItem(1, 'player.joined', {
        actors: ['rival'],
        districts: ['b'],
        data: { reason: 'new', crew: 'Rival crew' },
      }),
      feedItem(2, 'siege.started', {
        actors: ['me', 'rival'],
        districts: ['a'],
        data: { attacker: 'rival', defender: 'me' },
      }),
    ];
    render(<FeedPanel view={view} feed={feed} lastSeenMs={0} nowMs={view.nowMs} onFly={vi.fn()} />);
    expect(screen.getByText(/New crew Rival crew/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'YOURS' }));
    expect(screen.queryByText(/New crew Rival crew/)).toBeNull();
    expect(screen.getByText(/started a siege on Alpha Docks/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'ALL ACTIVITY' }));
    expect(screen.getByText(/New crew Rival crew/)).toBeTruthy();
  });
});

describe('DistrictPanel', () => {
  const view = makeView();
  const props = { view, nowMs: view.nowMs, onStance: vi.fn(), onBuild: vi.fn(), onFly: vi.fn() };

  it('shows a prompt with nothing selected', () => {
    render(<DistrictPanel {...props} districtId={null} />);
    expect(screen.getByText(/Pick a district/)).toBeTruthy();
  });

  it('offers a build action on your own district', () => {
    const onBuild = vi.fn();
    render(<DistrictPanel {...props} onBuild={onBuild} districtId="a" />);
    expect(screen.getByText('Alpha Docks')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /build/i }));
    expect(onBuild).toHaveBeenCalledWith('a');
  });

  it('shows a reduced view of a rival district without build or stance', () => {
    render(<DistrictPanel {...props} districtId="b" />);
    expect(screen.getByText('Beta Stacks')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /build/i })).toBeNull();
  });
});

describe('buildOrder', () => {
  const pick = {
    from: 'a',
    crewIds: ['c1'],
    carrierId: null,
    cargo: {},
    building: 'depot' as const,
  };

  it('builds a siege and a move once crews are picked', () => {
    expect(buildOrder({ kind: 'siege', districtId: 'b' }, pick)).toEqual({
      type: 'siege',
      carrierId: null,
      crewIds: ['c1'],
      target: 'b',
    });
    expect(buildOrder({ kind: 'move', districtId: 'b' }, pick)).toMatchObject({
      type: 'move',
      to: 'b',
    });
  });

  it('waits for crews, but a build needs none', () => {
    expect(buildOrder({ kind: 'siege', districtId: 'b' }, { ...pick, crewIds: [] })).toBeNull();
    expect(buildOrder({ kind: 'build', districtId: 'a' }, { ...pick, crewIds: [] })).toEqual({
      type: 'build',
      districtId: 'a',
      building: 'depot',
    });
  });

  it('needs cargo for a haul and keeps whole units only', () => {
    expect(buildOrder({ kind: 'haul', districtId: 'b' }, pick)).toBeNull();
    expect(
      buildOrder({ kind: 'haul', districtId: 'b' }, { ...pick, cargo: { parts: 2.7, power: 0 } }),
    ).toMatchObject({ cargo: { parts: 2 } });
  });
});

describe('buildOrder raid', () => {
  const pick = {
    from: 'a',
    crewIds: ['c1'],
    carrierId: null,
    cargo: {},
    building: 'depot' as const,
  };
  it('needs a street and crews, and defaults to four hours', () => {
    expect(buildOrder({ kind: 'raid', districtId: 'a' }, pick)).toBeNull();
    expect(buildOrder({ kind: 'raid', districtId: 'a' }, { ...pick, street: ['a', 'b'] })).toEqual({
      type: 'raid',
      carrierId: null,
      crewIds: ['c1'],
      a: 'a',
      b: 'b',
      hours: 4,
    });
    expect(
      buildOrder({ kind: 'raid', districtId: 'a' }, { ...pick, street: ['a', 'b'], hours: 7 }),
    ).toMatchObject({ hours: 7 });
  });
});

describe('OrderCard', () => {
  const view = makeView();
  const render_ = (kind: 'siege' | 'move', onConfirm = vi.fn(() => Promise.resolve(true))) => {
    const onClose = vi.fn();
    render(
      <OrderCard
        view={view}
        draft={{ kind, districtId: 'b' }}
        nowMs={view.nowMs}
        onConfirm={onConfirm}
        onClose={onClose}
        onRoute={vi.fn()}
      />,
    );
    return { onConfirm, onClose };
  };

  it('pre-picks the first crew, blocks confirming with none, then posts the order and closes', async () => {
    const { onConfirm, onClose } = render_('siege');
    const confirm = screen.getByRole('button', { name: /lay siege/i });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getAllByRole('checkbox')[0] as HTMLElement);
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Pick at least one crew/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('checkbox')[0] as HTMLElement);
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith({
        type: 'siege',
        carrierId: null,
        crewIds: ['c1'],
        target: 'b',
      });
    });
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('stays open when the server refuses the order', async () => {
    const { onClose } = render_(
      'move',
      vi.fn(() => Promise.resolve(false)),
    );
    fireEvent.click(screen.getAllByRole('checkbox')[0] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: /^move$/i }));
    await Promise.resolve();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('warns before moving the last crew out of a besieged district without blocking the order', () => {
    const contested = makeView();
    const home = contested.districts['a'];
    if (home?.relation !== 'own') throw new Error('Missing garrison fixture');
    home.siege = { attacker: 'rival', progress: 0.3 };
    render(
      <OrderCard
        view={contested}
        draft={{ kind: 'move', districtId: 'b' }}
        nowMs={contested.nowMs}
        onConfirm={vi.fn(async () => true)}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />,
    );
    expect(screen.getByTestId('garrison-warning').textContent).toContain(
      'only the district militia',
    );
    expect(screen.getByRole('button', { name: /^move$/i })).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.queryByTestId('garrison-warning')).toBeNull();
  });

  it('preserves a relief draft and blocks dispatch if its carrier leaves meanwhile', async () => {
    const view = makeView();
    const home = view.districts['a'];
    const crew = view.crews['c1'];
    if (home?.relation !== 'own' || !crew) throw new Error('Missing relief fixture');
    home.warehouse.power = toAtoms(20);
    view.crews['c2'] = { ...crew, id: 'c2', kit: { pattern: 'bulwark', tier: 1 } };
    view.carriers['v1'] = { id: 'v1', owner: 'me', kind: 'van', loc: { at: 'a' } };
    const onConfirm = vi.fn(async () => true);
    const props = {
      draft: {
        kind: 'move',
        from: 'a',
        districtId: 'b',
        initialCrewId: 'c2',
        initialCarrierId: 'v1',
      } as const,
      nowMs: view.nowMs,
      onConfirm,
      onClose: vi.fn(),
      onRoute: vi.fn(),
    };
    const { rerender } = render(<OrderCard {...props} view={view} />);
    expect(screen.getByTestId('crew-count').textContent).toContain('Crew 2');
    rerender(<OrderCard {...props} view={{ ...view, carriers: {} }} />);
    const confirm = screen.getByRole('button', { name: /^move$/i });
    expect(confirm).toHaveProperty('disabled', true);
    expect(screen.getByText(/selected carrier is no longer available/)).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'CARRIER' }), { target: { value: '' } });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith({
        type: 'move',
        to: 'b',
        crewIds: ['c2'],
        carrierId: null,
      }),
    );
  });

  it('lets a Crew Bus send all three crews where the Van only fits two', async () => {
    const view = makeView();
    const home = view.districts['a'];
    const crew = view.crews['c1'];
    if (home?.relation !== 'own' || !crew) throw new Error('Missing group fixture');
    home.warehouse.power = toAtoms(20);
    view.crews['c2'] = { ...crew, id: 'c2' };
    view.crews['c3'] = { ...crew, id: 'c3' };
    view.carriers['v'] = { id: 'v', owner: 'me', kind: 'van', loc: { at: home.id } };
    view.carriers['bus'] = { id: 'bus', owner: 'me', kind: 'crewbus', loc: { at: home.id } };
    const onConfirm = vi.fn(async () => true);
    render(
      <OrderCard
        view={view}
        nowMs={view.nowMs}
        onConfirm={onConfirm}
        onClose={vi.fn()}
        onRoute={vi.fn()}
        draft={{ kind: 'siege', districtId: 'b', initialCarrierId: 'v' }}
      />,
    );
    const boxes = screen.getAllByRole('checkbox');
    fireEvent.click(boxes[1] as HTMLElement);
    fireEvent.click(boxes[2] as HTMLElement);
    const siege = screen.getByRole('button', { name: 'LAY SIEGE' });
    expect(siege).toHaveProperty('disabled', true);
    expect(screen.getByTestId('blocker').textContent).toContain('seats 2');
    expect(screen.getByRole('option', { name: 'Crew Bus 1 (3 seats)' })).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'CARRIER' }), {
      target: { value: 'bus' },
    });
    expect(siege).toHaveProperty('disabled', false);
    fireEvent.click(siege);
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith({
        type: 'siege',
        target: 'b',
        crewIds: ['c1', 'c2', 'c3'],
        carrierId: 'bus',
      }),
    );
  });
});

describe('OrderCard: settle, labels and fog', () => {
  const goods = { parts: 0, power: 0, data: 0, supplies: 0 };
  const withPlot = () => {
    const base = makeView();
    const a = base.districts['a'];
    const b = base.districts['b'];
    if (a?.relation !== 'own' || b?.relation !== 'visible') throw new Error('fixture');
    return makeView({
      districts: {
        a: { ...a, warehouse: { ...goods, supplies: toAtoms(100) } },
        b: { ...b, owner: 'neutral', open: true, presence: {} },
      },
    });
  };

  it('settles an open plot: shows the cost and timer, names the crew, posts the order', async () => {
    const view = withPlot();
    const onConfirm = vi.fn(() => Promise.resolve(true));
    render(
      <OrderCard
        view={view}
        draft={{ kind: 'settle', districtId: 'b' }}
        nowMs={view.nowMs}
        onConfirm={onConfirm}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />,
    );
    expect(screen.getByTestId('settle-cost').textContent).toMatch(/60 supplies.*10h/);
    expect(screen.getByText('Crew 1')).toBeTruthy();
    expect(screen.queryByText('c1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^settle$/i }));
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith({
        type: 'settle',
        carrierId: null,
        crewIds: ['c1'],
        target: 'b',
      });
    });
  });

  it('only sends an explicitly selected backup and can remove one taken during planning', async () => {
    const view = withPlot();
    const primary = view.districts['b'];
    const node = view.graph.nodes['b'];
    if (primary?.relation !== 'visible' || !node) throw new Error('fixture');
    view.graph.nodes['c'] = { ...node, id: 'c', pos: { x: 200, y: 0 } };
    view.graph.edges.push({ a: 'b', b: 'c', lengthM: 350 });
    view.districts['c'] = { ...primary, id: 'c', name: 'Canal Works' };
    const onConfirm = vi.fn(async () => true);
    const renderCard = (latest = view) => (
      <OrderCard
        view={latest}
        draft={{ kind: 'settle', districtId: 'b' }}
        nowMs={latest.nowMs}
        onConfirm={onConfirm}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />
    );
    const { rerender } = render(renderCard());
    const select = screen.getByRole('combobox', { name: 'BACKUP PLOT' });
    expect(select).toHaveProperty('value', '');
    fireEvent.change(select, { target: { value: 'c' } });
    expect(screen.getByText(/carry the same supplies/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'SETTLE' }));
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith({
        type: 'settle',
        target: 'b',
        carrierId: null,
        crewIds: ['c1'],
        fallbackTarget: 'c',
      }),
    );
    const latest = {
      ...view,
      districts: {
        ...view.districts,
        c: { ...primary, id: 'c', name: 'Canal Works', open: false },
      },
    };
    rerender(renderCard(latest));
    expect(screen.getByRole('button', { name: 'SETTLE' })).toHaveProperty('disabled', true);
    expect(screen.getByTestId('blocker').textContent).toContain('backup plot is no longer open');
    fireEvent.change(select, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'SETTLE' })).toHaveProperty('disabled', false);
  });

  it('estimates settlement after travel and warns when its rush or season runs out', () => {
    const view = withPlot();
    view.self.rushUntilMs = view.nowMs + 5 * 60_000;
    view.season.endMs = view.nowMs + 60 * 60_000;
    render(
      <OrderCard
        view={view}
        draft={{ kind: 'settle', districtId: 'b' }}
        nowMs={view.nowMs}
        onConfirm={vi.fn(async () => true)}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />,
    );
    expect(screen.getByTestId('settle-cost').textContent).toMatch(/10h/);
    expect(screen.getByTestId('estimated-finish').textContent).toContain('including travel');
    expect(screen.getByText(/the season will end before/)).toBeTruthy();
  });

  it('starts settlers from an owned warehouse and picks the fastest affordable carrier', () => {
    const view = withPlot();
    const a = view.districts['a'];
    const b = view.districts['b'];
    const crew = view.crews['c1'];
    if (a?.relation !== 'own' || b?.relation !== 'visible' || !crew)
      throw new Error('Missing settlement fixture');
    a.warehouse.power = toAtoms(10);
    view.districts['h'] = { ...b, id: 'h', relation: 'hub', kind: 'hub', open: false };
    view.crews = { c2: { ...crew, id: 'c2', loc: { at: 'h' } }, c1: crew };
    view.self.stash['h'] = { ...goods, supplies: toAtoms(100) };
    view.carriers['v'] = { id: 'v', owner: 'me', kind: 'van', loc: { at: 'a' } };
    render(
      <OrderCard
        view={view}
        nowMs={view.nowMs}
        draft={{ kind: 'settle', districtId: 'b' }}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />,
    );
    expect(screen.queryByRole('combobox', { name: 'FROM' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'CARRIER' })).toHaveProperty('value', 'v');
    expect(screen.getByRole('button', { name: 'SETTLE' })).toHaveProperty('disabled', false);
  });

  it('blocks a siege on a district currently under newcomer protection', () => {
    const view = makeView();
    const target = view.districts['b'];
    if (target?.relation !== 'visible') throw new Error('Missing protected district fixture');
    target.protected = true;
    render(
      <OrderCard
        view={view}
        draft={{ kind: 'siege', districtId: 'b' }}
        nowMs={view.nowMs}
        onConfirm={vi.fn(async () => true)}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />,
    );
    expect(screen.getByTestId('blocker').textContent).toContain('newcomer protection');
    expect(screen.getByRole('button', { name: 'LAY SIEGE' })).toHaveProperty('disabled', true);
  });

  it('says the odds are unknown when the enemy is fogged', () => {
    const base = makeView();
    const b = base.districts['b'];
    if (b?.relation !== 'visible') throw new Error('fixture');
    const view = makeView({
      districts: {
        ...base.districts,
        b: {
          relation: 'remembered',
          id: 'b',
          name: b.name,
          kind: b.kind,
          pos: b.pos,
          lastKnownOwner: 'rival',
        },
      },
    });
    render(
      <OrderCard
        view={view}
        draft={{ kind: 'siege', districtId: 'b' }}
        nowMs={view.nowMs}
        onConfirm={vi.fn(() => Promise.resolve(true))}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />,
    );
    expect(screen.getByText(/Odds unknown: scout first/)).toBeTruthy();
    expect(screen.queryByText(/to capture/)).toBeNull();
  });

  it('uses a live scout report, but stops promising a Breach bonus once the report expires', () => {
    const view = makeView();
    const target = view.districts['b'];
    const attacker = view.crews['c1'];
    if (target?.relation !== 'visible' || !attacker) throw new Error('Missing scout fixture');
    target.scoutIntel = { wallsLevel: 2, stance: 'pullback', untilMs: view.nowMs + 10_000 };
    attacker.kit = { pattern: 'breach', tier: 1 };
    const props = {
      view,
      draft: { kind: 'siege', districtId: 'b' } as const,
      onConfirm: vi.fn(async () => true),
      onClose: vi.fn(),
      onRoute: vi.fn(),
    };
    const { rerender } = render(<OrderCard {...props} nowMs={view.nowMs} />);
    expect(screen.getByText(/Live scout intel: Walls Lv 2 · Pull back/)).toBeTruthy();
    expect(screen.getByText(/12% base siege-speed bonus against these walls/)).toBeTruthy();
    rerender(<OrderCard {...props} nowMs={target.scoutIntel.untilMs} />);
    expect(screen.queryByText(/Live scout intel/)).toBeNull();
    expect(screen.getByText(/Unscouted walls and the kit bonus are not included/)).toBeTruthy();
  });

  it('previews 12 hours of Lookout scout intel rather than the ordinary four hours', () => {
    const view = makeView({
      carriers: { l: { id: 'l', owner: 'me', kind: 'lookout', loc: { at: 'a' } } },
    });
    render(
      <OrderCard
        view={view}
        nowMs={view.nowMs}
        draft={{ kind: 'scout', districtId: 'b' }}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />,
    );
    expect(screen.getByText(/stance for 4 hours after arrival/)).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'CARRIER' }), { target: { value: 'l' } });
    expect(screen.getByText(/stance for 12 hours after arrival/)).toBeTruthy();
  });
});

describe('OrderCard: carrier choice on a contract haul', () => {
  const NOW = 1_000_000;
  const setup = (dueMs: number) => {
    const view = makeView({
      nowMs: NOW,
      carriers: {
        v: { id: 'v', owner: 'me', kind: 'van', loc: { at: 'a' } },
        r: { id: 'r', owner: 'me', kind: 'runner', loc: { at: 'a' } },
      },
      contracts: {
        k1: {
          id: 'k1',
          hub: 'b',
          good: 'parts',
          qty: 10,
          reward: 1,
          poster: 'civic',
          hours: 2,
          postedMs: 0,
          offerEndsMs: 0,
          status: 'taken',
          taker: 'me',
          takenMs: NOW,
          dueMs,
          deposit: 0,
          delivered: 0,
          paid: null,
        },
      },
    });
    const onConfirm = vi.fn(() => Promise.resolve(true));
    render(
      <OrderCard
        view={view}
        draft={{ kind: 'haul', districtId: 'b', contractId: 'k1', cargo: { parts: 10 } }}
        nowMs={NOW}
        onConfirm={onConfirm}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />,
    );
    return onConfirm;
  };

  it('compares the carriers and starts on the Runner when time is short', () => {
    const onConfirm = setup(NOW + 10 * 60_000);
    expect(screen.getByText('Van: slow, can be escorted')).toBeTruthy();
    expect(screen.getByText('Runner: fast, 35% dodge, no escort seat')).toBeTruthy();
    expect(screen.getByTestId('runner-suggestion').textContent).toContain('deadline is tight');
    expect((screen.getByLabelText(/carrier/i) as HTMLSelectElement).value).toBe('r');
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('leaves the pick alone when the deadline is loose', () => {
    setup(NOW + 600 * 60_000);
    expect(screen.queryByTestId('runner-suggestion')).toBeNull();
    expect(screen.getByTestId('carrier-compare')).toBeTruthy();
  });
});

describe('OrderCard: automatic haul return', () => {
  it('adds an available crew as an escort and sends both crews with the cargo', async () => {
    const view = makeView();
    const home = view.districts['a'];
    const hub = view.districts['b'];
    if (home?.relation !== 'own' || hub?.relation !== 'visible')
      throw new Error('Missing haul fixture');
    view.districts['b'] = { ...hub, relation: 'hub', kind: 'hub' };
    home.warehouse.parts = toAtoms(3);
    home.warehouse.power = toAtoms(2);
    view.carriers['v'] = { id: 'v', owner: 'me', kind: 'van', loc: { at: 'a' } };
    view.crews['c2'] = { id: 'c2', owner: 'me', strength: 9, loc: { at: 'a' }, readyAtMs: 0 };
    const onConfirm = vi.fn(async () => true);
    render(
      <OrderCard
        view={view}
        draft={{ kind: 'haul', districtId: 'b', from: 'a', cargo: { parts: 3 } }}
        nowMs={view.nowMs}
        onConfirm={onConfirm}
        onRoute={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(
      screen.getByText('No escort. Choose a carrier with at least two seats to bring one.'),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/carrier/i), { target: { value: 'v' } });
    expect(screen.getByRole('checkbox', { name: /Crew 1.*Driver/ })).toHaveProperty(
      'checked',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add escort: Crew 2' }));
    const escort = screen.getByRole('checkbox', { name: /Crew 2.*Escort/ });
    expect(escort).toHaveProperty('checked', true);
    expect(document.activeElement).toBe(escort);
    expect(screen.getByTestId('escort-hint').textContent).toContain('1 escort selected');
    fireEvent.click(screen.getByRole('checkbox', { name: /Crew 1.*Driver/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add escort: Crew 1' }));
    expect(screen.getByRole('checkbox', { name: /Crew 2.*Driver/ })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /Crew 1.*Escort/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'HAUL' }));
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'haul', crewIds: ['c2', 'c1'], carrierId: 'v' }),
      ),
    );
  });

  it('quotes the extra fuel only when enabled and sends an opt-in flag', async () => {
    const view = makeView();
    const home = view.districts['a'];
    const hub = view.districts['b'];
    if (home?.relation !== 'own' || hub?.relation !== 'visible')
      throw new Error('Missing haul fixture');
    view.districts['b'] = { ...hub, relation: 'hub', kind: 'hub' };
    home.warehouse.parts = toAtoms(3);
    home.warehouse.power = toAtoms(0.035);
    view.carriers['v'] = { id: 'v', owner: 'me', kind: 'van', loc: { at: 'a' } };
    const onConfirm = vi.fn(async () => true);
    const props = {
      draft: {
        kind: 'haul',
        districtId: 'b',
        from: 'a',
        initialCarrierId: 'v',
        cargo: { parts: 3 },
      } as const,
      nowMs: view.nowMs,
      onConfirm,
      onClose: vi.fn(),
      onRoute: vi.fn(),
    };
    const { rerender } = render(<OrderCard {...props} view={view} />);
    const opt = screen.getByRole('checkbox', { name: 'Return empty after delivery' });
    const confirm = screen.getByRole('button', { name: 'HAUL' });
    expect(opt).toHaveProperty('checked', false);
    expect(confirm).toHaveProperty('disabled', false);
    fireEvent.click(opt);
    expect(screen.getByTestId('fuel-line').textContent).toContain('Fuel for both legs');
    expect(screen.getByText(/round trip burns/)).toBeTruthy();
    expect(confirm).toHaveProperty('disabled', true);
    home.warehouse.power = toAtoms(0.1);
    rerender(<OrderCard {...props} view={{ ...view }} />);
    expect(confirm).toHaveProperty('disabled', false);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledExactlyOnceWith({
        type: 'haul',
        to: 'b',
        crewIds: ['c1'],
        carrierId: 'v',
        cargo: { parts: 3 },
        returnHome: true,
      }),
    );
  });

  it('uses today’s bid as a starting point and validates the minimum the player chooses', async () => {
    const view = makeView();
    const home = view.districts['a'];
    const hub = view.districts['b'];
    if (home?.relation !== 'own' || hub?.relation !== 'visible')
      throw new Error('Missing sale fixture');
    view.districts['b'] = { ...hub, relation: 'hub', kind: 'hub' };
    home.warehouse.parts = toAtoms(10);
    const book = {
      bids: [{ price: 550, qty: 4 }],
      asks: [],
      civic: { bid: 500, bidDepth: 5, ask: 600, askDepth: 5 },
      refCents: 550,
      lastCents: null,
      baseCents: 550,
      why: { from: null, distM: 0, global: 550, transport: 0, demand: 0, raid: 0, shortage: 0 },
    };
    view.markets['b'] = { parts: book, power: book, data: book, supplies: book };
    const onConfirm = vi.fn(async () => true);
    render(
      <OrderCard
        view={view}
        nowMs={view.nowMs}
        onConfirm={onConfirm}
        onClose={vi.fn()}
        onRoute={vi.fn()}
        draft={{ kind: 'haul', districtId: 'b', from: 'a', cargo: { parts: 3 } }}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'List cargo for sale on arrival' }));
    const price = screen.getByRole('textbox', { name: 'MINIMUM PRICE (CR PER UNIT)' });
    expect(price).toHaveProperty('value', '5.50');
    const confirm = screen.getByRole('button', { name: 'HAUL' });
    fireEvent.change(price, { target: { value: '0' } });
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.change(price, { target: { value: '6.25' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Return empty after delivery' }));
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith({
        type: 'haul',
        crewIds: ['c1'],
        carrierId: null,
        to: 'b',
        cargo: { parts: 3 },
        returnHome: true,
        sellOnArrival: { good: 'parts', minPrice: 625 },
      }),
    );
  });
});

describe('OrderCard: avoiding spotted ambushes', () => {
  it('quotes a real detour on both legs, handles a new blockade, and only opts in on confirm', async () => {
    const view = makeView();
    const a = view.districts['a'];
    const b = view.districts['b'];
    if (a?.relation !== 'own' || b?.relation !== 'visible') throw new Error('fixture');
    a.warehouse.parts = toAtoms(10);
    a.warehouse.power = toAtoms(5);
    view.districts['b'] = { ...b, relation: 'hub', kind: 'hub' };
    view.graph.nodes['c'] = { id: 'c', type: 'district', pos: { x: 50, y: 30 } };
    view.graph.edges.push({ a: 'a', b: 'c', lengthM: 700 }, { a: 'c', b: 'b', lengthM: 800 });
    view.carriers['v'] = { id: 'v', kind: 'van', owner: 'me', loc: { at: 'a' } };
    view.ambushes = [
      { id: 'r1', owner: 'rival', edge: ['a', 'b'], untilMs: 2_000_000, strength: [3, 6] },
    ];
    const onRoute = vi.fn();
    const onConfirm = vi.fn(async () => true);
    const draft = {
      kind: 'haul',
      districtId: 'b',
      from: 'a',
      initialCarrierId: 'v',
      cargo: { parts: 4 },
    } as const;
    const renderCard = (latest: typeof view) => (
      <OrderCard
        view={latest}
        draft={draft}
        nowMs={latest.nowMs}
        onRoute={onRoute}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    );
    const { rerender } = render(renderCard(view));
    expect(screen.getByTestId('ambush-warning').textContent).toContain('Known ambush');
    const toggle = screen.getByRole('checkbox', { name: 'Avoid spotted ambush streets' });
    expect(toggle).toHaveProperty('checked', false);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Return empty after delivery' }));
    expect(screen.getByTestId('fuel-line').textContent).toContain('0.05 power');
    fireEvent.click(toggle);
    expect(onRoute).toHaveBeenLastCalledWith(['a', 'c', 'b']);
    expect(screen.getByTestId('eta').textContent).toContain('Detour ETA');
    expect(screen.getByTestId('fuel-line').textContent).toContain('0.15 power');
    expect(screen.queryByTestId('ambush-warning')).toBeNull();
    const closed: typeof view = {
      ...view,
      ambushes: [
        ...view.ambushes,
        { id: 'r2', owner: 'rival', edge: ['a', 'c'], untilMs: 2_000_000, strength: [3, 6] },
      ],
    };
    rerender(renderCard(closed));
    expect(screen.getByTestId('blocker').textContent).toContain('No route avoids');
    expect(toggle).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'HAUL' })).toHaveProperty('disabled', true);
    rerender(renderCard(view));
    fireEvent.click(screen.getByRole('button', { name: 'HAUL' }));
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith({
        type: 'haul',
        to: 'b',
        carrierId: 'v',
        crewIds: ['c1'],
        cargo: { parts: 4 },
        returnHome: true,
        avoidAmbushes: true,
      }),
    );
  });
});

describe('OrderCard: open contract dispatch', () => {
  it('blocks a late or incomplete delivery before spending its deposit, then sends one flagged order', async () => {
    const view = makeView();
    const home = view.districts['a'];
    const hub = view.districts['b'];
    if (home?.relation !== 'own' || hub?.relation !== 'visible') throw new Error('fixture');
    home.warehouse.supplies = toAtoms(20);
    view.districts['b'] = { ...hub, relation: 'hub', kind: 'hub' };
    view.self.credits = toAtoms(500);
    view.contracts['r'] = {
      id: 'r',
      hub: 'b',
      good: 'supplies',
      qty: 5,
      reward: toAtoms(100),
      poster: 'civic',
      hours: 12,
      postedMs: 0,
      offerEndsMs: view.nowMs + 3_600_000,
      status: 'open',
      taker: null,
      takenMs: 0,
      dueMs: 0,
      deposit: 0,
      delivered: null,
      paid: null,
      windowMs: 1,
    };
    const onConfirm = vi.fn(async () => true);
    const draft = {
      kind: 'haul',
      districtId: 'b',
      contractId: 'r',
      cargo: { supplies: 5 },
      acceptContract: true,
    } as const;
    const renderCard = (latest: typeof view) => (
      <OrderCard
        draft={draft}
        view={latest}
        nowMs={latest.nowMs}
        onConfirm={onConfirm}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />
    );
    const card = render(renderCard(view));
    expect(screen.getByTestId('blocker').textContent).toContain('would be late');
    expect(onConfirm).not.toHaveBeenCalled();
    const offer = view.contracts['r'];
    if (!offer) throw new Error('fixture');
    card.rerender(renderCard({ ...view, contracts: { r: { ...offer, windowMs: 3_600_000 } } }));
    const cargo = screen.getByRole('spinbutton', { name: /supplies/i });
    fireEvent.change(cargo, { target: { value: '4' } });
    expect(screen.getByTestId('blocker').textContent).toContain('exactly 5 supplies');
    fireEvent.change(cargo, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'ACCEPT AND HAUL' }));
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith({
        type: 'haul',
        to: 'b',
        carrierId: null,
        crewIds: ['c1'],
        cargo: { supplies: 5 },
        contractId: 'r',
        acceptContract: true,
      }),
    );
  });
});

describe('OrderCard: inbound warehouse space', () => {
  it('defaults to no disposal, warns how little room there is, then posts one chosen stockpile', async () => {
    const view = makeView();
    const a = view.districts['a'];
    const b = view.districts['b'];
    if (a?.relation !== 'own' || b?.relation !== 'visible') throw new Error('missing districts');
    a.warehouse.parts = toAtoms(20);
    view.districts['b'] = {
      ...a,
      id: b.id,
      name: b.name,
      pos: b.pos,
      warehouse: { parts: 0, power: toAtoms(59.75), supplies: toAtoms(60), data: 0 },
    };
    const onConfirm = vi.fn(async () => true);
    render(
      <OrderCard
        view={view}
        draft={{ kind: 'haul', districtId: 'b', from: 'a', cargo: { parts: 4 } }}
        nowMs={view.nowMs}
        onConfirm={onConfirm}
        onClose={vi.fn()}
        onRoute={vi.fn()}
      />,
    );
    const select = screen.getByRole('combobox', { name: /If the destination warehouse is full/i });
    expect(select).toHaveProperty('value', '');
    expect(screen.getByText(/Room for 0 whole units/)).toBeTruthy();
    expect(within(select).queryByRole('option', { name: 'Make room with parts' })).toBeNull();
    fireEvent.change(select, { target: { value: 'supplies' } });
    expect(screen.getByText(/Discard only the supplies needed.*up to 4 units/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^haul$/i }));
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith({
        type: 'haul',
        to: 'b',
        crewIds: ['c1'],
        carrierId: null,
        cargo: { parts: 4 },
        makeRoom: 'supplies',
      }),
    );
  });
});
