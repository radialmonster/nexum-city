import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toAtoms } from '@nexum/sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapEmbed } from '../map/MapScreen';
import { GameScreen } from './GameScreen';
import { createSession } from './session';
import { SessionContext } from './sessionContext';
import { createStore, GameContext } from './store';
import { feedItem, makeView } from './testing';

vi.mock('../map/MapScreen', () => ({
  MapScreen: ({ embed }: { embed: MapEmbed }) => (
    <button type="button" onClick={() => embed.onOrder('haul', 'h')}>
      Haul to the hub
    </button>
  ),
}));

vi.mock('./TestClock', () => ({ TestClock: () => null, useLocalTestClock: () => null }));

const initialWidth = window.innerWidth;

afterEach(() => {
  window.localStorage.clear();
  window.innerWidth = initialWidth;
  vi.restoreAllMocks();
});

function fixture(withHubCrew: boolean, fuelStashed: boolean) {
  const view = makeView();
  const home = view.districts['a'];
  if (home?.relation !== 'own') throw new Error('Missing home');
  const makeHub = (id: string, name: string, x: number) => ({
    relation: 'hub' as const,
    id,
    name,
    kind: 'hub',
    pos: { x, y: 0 },
    owner: '',
    protected: false,
    presence: {},
    siege: null,
    open: false,
    settling: null,
    watchtower: 0,
  });
  const h = makeHub('h', 'West Hub', 1);
  const k = makeHub('k', 'East Hub', 2);
  const book = {
    bids: [],
    asks: [],
    civic: { bid: 92, ask: 108, bidDepth: 20, askDepth: 20 },
    refCents: 100,
    lastCents: null,
    baseCents: 100,
    why: { from: null, distM: 0, global: 100, transport: 0, demand: 0, raid: 0, shortage: 0 },
  };
  const market = { parts: book, power: book, data: book, supplies: book };
  return makeView({
    self: {
      ...view.self,
      credits: toAtoms(100),
      stash: fuelStashed ? { h: { ...home.warehouse, power: toAtoms(8) } } : {},
    },
    districts: {
      ...view.districts,
      a: { ...home, warehouse: { ...home.warehouse, parts: toAtoms(60) } },
      h,
      k,
    },
    graph: {
      ...view.graph,
      nodes: {
        ...view.graph.nodes,
        h: { id: h.id, type: 'district', pos: h.pos },
        k: { id: k.id, type: 'district', pos: k.pos },
      },
      edges: [
        ...view.graph.edges,
        { a: 'a', b: 'h', lengthM: 5000 },
        { a: 'h', b: 'k', lengthM: 6000 },
      ],
      hubs: ['h', 'k'],
    },
    carriers: { v1: { id: 'v1', owner: 'me', kind: 'van', loc: { at: 'a' } } },
    crews: {
      ...view.crews,
      ...(withHubCrew
        ? { c2: { id: 'c2', owner: 'me', strength: 100, loc: { at: 'h' }, readyAtMs: 0 } }
        : {}),
    },
    markets: { h: market, k: market },
  });
}

function setup(width: number, withHubCrew = false, fuelStashed = withHubCrew) {
  window.innerWidth = width;
  const store = createStore();
  const session = createSession(store);
  const placeOrder = vi.spyOn(session, 'placeOrder').mockResolvedValue(true);
  store.dispatch({
    type: 'session',
    view: fixture(withHubCrew, fuelStashed),
    account: { id: 1, username: 'Me' },
    at: Date.now(),
    lastSeenMs: 0,
  });
  store.dispatch({ type: 'select', id: 'a' });
  render(
    <GameContext.Provider value={store}>
      <SessionContext.Provider value={session}>
        <GameScreen />
      </SessionContext.Provider>
    </GameContext.Provider>,
  );
  return { placeOrder, session, store };
}

describe('Game screen order and market navigation', () => {
  it.each([390, 1920])(
    'opens the full activity feed, sharing the filter at %s px',
    async (width) => {
      const { store } = setup(width);
      act(() =>
        store.dispatch({
          type: 'feed',
          items: [
            feedItem(1, 'arrived', {
              actors: ['me'],
              districts: ['a'],
              data: { movement: 'haul' },
            }),
          ],
        }),
      );
      if (width === 390) fireEvent.click(screen.getByRole('tab', { name: 'FEED' }));
      fireEvent.click(screen.getByRole('tab', { name: 'YOURS' }));
      expect(screen.queryByRole('button', { name: 'Expand activity' })).toBeNull();
      const opener = screen.getByRole('button', { name: 'Recent Activity' });
      expect(opener.getAttribute('aria-haspopup')).toBe('dialog');
      fireEvent.click(opener);
      const dialog = screen.getByRole('dialog', { name: 'Recent Activity' });
      expect(within(dialog).getByRole('region', { name: 'Activity entries' })).toBeTruthy();
      expect(within(dialog).getByRole('tab', { name: 'YOURS' }).getAttribute('aria-selected')).toBe(
        'true',
      );
      fireEvent.click(within(dialog).getByRole('tab', { name: 'ALL ACTIVITY' }));
      fireEvent.keyDown(dialog, { key: 'Escape' });
      await waitFor(() => expect(document.activeElement).toBe(opener));
      expect(screen.getByRole('tab', { name: 'ALL ACTIVITY' }).getAttribute('aria-selected')).toBe(
        'true',
      );
      fireEvent.click(opener);
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Recent Activity' })).getByRole('button', {
          name: /Delivery arrived at Alpha Docks/,
        }),
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(store.getState().flyTo?.id).toBe('a');
    },
  );
  it.each([
    ['DISTRICT', 'Alpha Docks'],
    ['ORDERS', 'Active orders'],
    ['FEED', 'What to do first'],
  ])('opens %s by its panel heading and restores focus on close', async (tab, title) => {
    setup(390);
    fireEvent.click(screen.getByRole('tab', { name: tab }));
    const opener = screen.getByRole('button', { name: title });
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: title });
    expect(within(dialog).getByRole('heading', { name: title })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('opens the build confirmation from an expanded district without leaving it behind', () => {
    setup(1920);
    fireEvent.click(screen.getByRole('button', { name: 'Alpha Docks' }));
    const district = screen.getByRole('dialog', { name: 'Alpha Docks' });
    fireEvent.click(within(district).getByRole('button', { name: 'BUILD' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Confirm order' })).toBeTruthy();
  });

  it('opens the nearest market from the phone warehouse and hauls back to that exact district', () => {
    const { store, placeOrder } = setup(390, true);
    const view = store.getState().view;
    const a = view?.districts['a'];
    const b = view?.districts['b'];
    if (!view || a?.relation !== 'own' || b?.relation !== 'visible') throw new Error('fixture');
    const districts = { ...view.districts, b: { ...a, id: b.id, name: b.name, pos: b.pos } };
    act(() => {
      store.dispatch({ type: 'view', view: { ...view, districts }, at: Date.now() });
      store.dispatch({ type: 'select', id: 'b' });
    });
    fireEvent.click(screen.getByRole('tab', { name: 'DISTRICT' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open nearest market' }));
    const market = within(screen.getByRole('dialog', { name: 'Market at West Hub' }));
    expect(market.getByText(/Haul them to Beta Stacks/)).toBeTruthy();
    fireEvent.click(market.getByRole('button', { name: 'HAUL HOME' }));
    expect(store.getState().draft).toMatchObject({ kind: 'haul', from: 'h', districtId: 'b' });
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('prints a real round-trip quote and sends one collection order from a phone', async () => {
    const { placeOrder } = setup(390, false, true);
    fireEvent.click(screen.getByRole('tab', { name: 'DISTRICT' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open nearest market' }));
    const market = within(screen.getByRole('dialog', { name: 'Market at West Hub' }));
    expect(market.getByRole('button', { name: 'HAUL HOME' })).toHaveProperty('disabled', true);
    fireEvent.click(market.getByRole('button', { name: 'Plan round-trip pickup' }));
    expect(market.getByText('Round-trip pickup')).toBeTruthy();
    expect(document.activeElement).toBe(market.getByRole('combobox', { name: 'Warehouse' }));
    expect(market.getByRole('textbox', { name: 'Units' })).toHaveProperty('value', '5');
    expect(market.getByText(/Estimated round trip/)).toBeTruthy();
    expect(market.getByText(/Stock is not reserved/)).toBeTruthy();
    fireEvent.change(market.getByRole('textbox', { name: 'Units' }), { target: { value: '6' } });
    expect(market.getByRole('button', { name: 'Send pickup' })).toHaveProperty('disabled', true);
    fireEvent.change(market.getByRole('textbox', { name: 'Units' }), { target: { value: '4' } });
    fireEvent.change(market.getByRole('combobox', { name: 'If the warehouse is full' }), {
      target: { value: 'supplies' },
    });
    expect(placeOrder).not.toHaveBeenCalled();
    fireEvent.click(market.getByRole('button', { name: 'Send pickup' }));
    await waitFor(() =>
      expect(placeOrder).toHaveBeenCalledWith({
        type: 'haul.fetch',
        hub: 'h',
        crewId: 'c1',
        carrierId: null,
        good: 'power',
        qty: 4,
        makeRoom: 'supplies',
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the field guide on a phone and moves keyboard focus between real topics', () => {
    setup(390);
    fireEvent.click(screen.getByRole('tab', { name: 'FEED' }));
    fireEvent.click(screen.getByRole('button', { name: 'Field guide' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Field guide' }));
    const start = dialog.getByRole('tab', { name: 'First visit' });
    fireEvent.keyDown(start, { key: 'ArrowRight' });
    const trade = dialog.getByRole('tab', { name: 'Trade routes' });
    expect(document.activeElement).toBe(trade);
    expect(dialog.getByText('Goods have a location')).toBeTruthy();
    fireEvent.keyDown(trade, { key: 'End' });
    expect(dialog.getByRole('tab', { name: 'Crews and fleet' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(dialog.getByText('Find where everyone is')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Close guide' }));
    expect(screen.getByRole('tab', { name: 'FEED' }).getAttribute('aria-selected')).toBe('true');
  });

  it('takes a phone player straight to the real SETTLE button from the checklist', () => {
    const { store } = setup(390);
    const view = store.getState().view;
    const home = view?.districts['a'];
    const plot = view?.districts['b'];
    if (!view || home?.relation !== 'own' || plot?.relation !== 'visible')
      throw new Error('fixture');
    const districts = {
      ...view.districts,
      a: { ...home, warehouse: { ...home.warehouse, supplies: toAtoms(70) } },
      b: { ...plot, open: true, owner: 'neutral' },
    };
    act(() => store.dispatch({ type: 'view', view: { ...view, districts }, at: Date.now() }));
    fireEvent.click(screen.getByRole('tab', { name: 'FEED' }));
    fireEvent.click(screen.getByRole('button', { name: 'Find an open plot' }));
    expect(screen.getByRole('tab', { name: 'DISTRICT' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(store.getState().selected).toBe('b');
    fireEvent.click(screen.getByRole('button', { name: /^SETTLE$/ }));
    expect(
      within(screen.getByRole('dialog', { name: 'Confirm order' })).getByRole('button', {
        name: /^SETTLE$/,
      }),
    ).toHaveProperty('disabled', false);
  });

  it('opens one crew roster from the mobile district, the empire, or the account menu', () => {
    const { store, placeOrder } = setup(390);
    const district = screen.getByRole('tab', { name: 'DISTRICT' });
    fireEvent.click(district);
    fireEvent.click(screen.getByRole('button', { name: 'Your crews' }));
    let roster = within(screen.getByRole('dialog', { name: 'Your crews' }));
    expect(roster.getByText('At Alpha Docks')).toBeTruthy();
    fireEvent.click(roster.getByRole('button', { name: 'Close' }));
    expect(district.getAttribute('aria-selected')).toBe('true');
    act(() => store.dispatch({ type: 'select', id: null }));
    expect(screen.getByText('Your empire')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Your crews' }));
    roster = within(screen.getByRole('dialog', { name: 'Your crews' }));
    fireEvent.click(roster.getByRole('button', { name: 'Show Alpha Docks on the map for Crew 1' }));
    expect(store.getState().flyTo?.id).toBe('a');
    expect(screen.getByRole('tab', { name: 'MAP' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Account for Me' }));
    const account = within(screen.getByRole('dialog', { name: 'Account' }));
    fireEvent.click(account.getByRole('button', { name: 'Your crews' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Your crews' })).toBeTruthy();
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('shows an empty alerts dialog and makes sign-out an explicit action', () => {
    const { session } = setup(1920);
    const logout = vi.spyOn(session, 'logout').mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Alerts: 0' }));
    const alerts = screen.getByRole('dialog', { name: 'Alerts' });
    expect(
      within(alerts).getByText(
        'No active sieges on your districts, spotted ambushes or deliveries needing a trip soon.',
      ),
    ).toBeTruthy();
    fireEvent.click(within(alerts).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Account for Me' }));
    const account = screen.getByRole('dialog', { name: 'Account' });
    expect(within(account).getByRole('link', { name: 'Hall of Fame' }).getAttribute('href')).toBe(
      '/hall',
    );
    expect(logout).not.toHaveBeenCalled();
    fireEvent.click(within(account).getByRole('button', { name: 'Sign out' }));
    expect(logout).toHaveBeenCalledOnce();
  });
  it('reveals mobile drafts from District and restores the previous tab after Escape or confirmation', async () => {
    const { placeOrder } = setup(390);
    const districtTab = screen.getByRole('tab', { name: 'DISTRICT' });
    fireEvent.click(districtTab);
    const build = screen.getByRole('button', { name: 'BUILD' });
    build.focus();
    fireEvent.click(build);
    const dialog = screen.getByRole('dialog');
    expect(document.activeElement).toBe(dialog);
    expect(screen.getByRole('tab', { name: 'MAP' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(build));
    expect(districtTab.getAttribute('aria-selected')).toBe('true');

    fireEvent.click(build);
    const confirm = within(screen.getByRole('dialog'));
    fireEvent.click(confirm.getByRole('radio', { name: /garage/i }));
    fireEvent.click(confirm.getByRole('button', { name: 'BUILD' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(placeOrder).toHaveBeenCalledWith({ type: 'build', districtId: 'a', building: 'garage' });
    expect(districtTab.getAttribute('aria-selected')).toBe('true');
  });

  it('retargets an open market, resets the old quote, and opens a priced hub on its trading tab', () => {
    setup(1920);
    fireEvent.click(screen.getByTitle('Open the supplies market'));
    fireEvent.change(screen.getByLabelText(/PRICE \(/), { target: { value: '1.25' } });
    fireEvent.change(screen.getByLabelText('QUANTITY'), { target: { value: '4' } });
    fireEvent.click(screen.getByTitle('Open the power market'));

    expect(screen.getByRole('tab', { name: 'POWER' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText(/PRICE \(/)).toHaveProperty('value', '');
    expect(screen.getByLabelText('QUANTITY')).toHaveProperty('value', '');
    expect(screen.getByRole('button', { name: 'BUY POWER AT WEST HUB' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'PRICES' }));
    fireEvent.click(screen.getByRole('button', { name: 'OPEN' }));
    expect(screen.getByRole('tab', { name: 'MARKET' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'POWER' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('dialog', { name: 'Market at East Hub' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'BUY POWER AT EAST HUB' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/PRICE \(/), { target: { value: '2.50' } });
    fireEvent.click(screen.getByRole('tab', { name: 'DATA' }));
    expect(screen.getByLabelText(/PRICE \(/)).toHaveProperty('value', '');
    fireEvent.click(screen.getByTitle('Open the supplies market'));
    expect(screen.getByRole('button', { name: 'BUY SUPPLIES AT EAST HUB' })).toBeTruthy();
  });

  it('keeps the original carrier and cargo while buying and dispatching a power haul', async () => {
    const { placeOrder } = setup(1920, true);
    fireEvent.click(screen.getByRole('button', { name: 'Haul to the hub' }));
    const draft = within(screen.getByRole('dialog'));
    fireEvent.change(draft.getByLabelText('CARRIER'), { target: { value: 'v1' } });
    fireEvent.change(draft.getByRole('spinbutton', { name: /parts/i }), { target: { value: '7' } });
    fireEvent.click(draft.getByRole('button', { name: 'BUY POWER' }));

    const market = within(screen.getByRole('dialog', { name: 'Market at West Hub' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(market.getByText(/haul it to one of your warehouses/i)).toBeTruthy();
    fireEvent.click(market.getByRole('button', { name: 'HAUL POWER HOME' }));
    const fuelHaul = within(screen.getByRole('dialog', { name: 'Haul power' }));
    expect(fuelHaul.getByRole('combobox', { name: 'CARRIER' })).toHaveProperty('value', '');
    fireEvent.click(fuelHaul.getByRole('button', { name: 'HAUL' }));
    expect(placeOrder).toHaveBeenCalledWith({
      type: 'haul',
      to: 'a',
      carrierId: null,
      crewIds: ['c2'],
      cargo: { power: 5 },
    });
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Market at West Hub' })).toBeTruthy(),
    );
    fireEvent.click(market.getByRole('button', { name: 'BACK TO ORDER' }));
    expect(draft.getByLabelText('CARRIER')).toHaveProperty('value', 'v1');
    expect(draft.getByRole('spinbutton', { name: /parts/i })).toHaveProperty('value', '7');
  });

  it('can send a pickup crew on foot when power is waiting at a hub without a crew', async () => {
    const { placeOrder } = setup(1920, false, true);
    fireEvent.click(screen.getByRole('button', { name: 'Haul to the hub' }));
    fireEvent.change(screen.getByLabelText('CARRIER'), { target: { value: 'v1' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: /parts/i }), {
      target: { value: '7' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'BUY POWER' }));
    fireEvent.click(screen.getByRole('button', { name: 'SEND CREW ON FOOT' }));
    const pickup = within(screen.getByRole('dialog', { name: 'Send a pickup crew' }));
    expect(pickup.getByRole('combobox', { name: 'CARRIER' })).toHaveProperty('value', '');
    fireEvent.click(pickup.getByRole('button', { name: 'MOVE' }));
    expect(placeOrder).toHaveBeenCalledWith({
      type: 'move',
      carrierId: null,
      crewIds: ['c1'],
      to: 'h',
    });
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Market at West Hub' })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'BACK TO ORDER' }));
    expect(screen.getByLabelText('CARRIER')).toHaveProperty('value', 'v1');
  });

  it('traps Tab at the market boundaries and restores focus on Escape', async () => {
    setup(1920);
    const shortcut = screen.getByTitle('Open the supplies market');
    shortcut.focus();
    fireEvent.click(shortcut);
    const dialog = screen.getByRole('dialog');
    const close = within(dialog).getByRole('button', { name: 'CLOSE' });
    const first = within(dialog).getByRole('tab', { name: 'MARKET' });
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(shortcut));
  });
});
