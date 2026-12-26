import type { CrewNames } from './derive';
import type { BotStyle, FeedItem, PlayerView } from '@nexum/contracts';
import type { BuildingType } from '@nexum/sim';
import { useContext, useSyncExternalStore, createContext } from 'react';
import type { Tone } from '../ui';
import { chargeNotice, type ChargeNotice } from './economy';

export const FEED_KEEP = 200;

export interface Account {
  readonly id: number;
  readonly username: string;
}

export interface ToastMessage {
  readonly id: number;
  readonly tone: Tone;
  readonly title: string;
  readonly text?: string;
}

/** The open order card: what to do and where. Crews and carrier are picked inside the card. */
export interface OrderDraft {
  readonly kind:
    'move' | 'haul' | 'siege' | 'reinforce' | 'scout' | 'build' | 'settle' | 'raid' | 'job';
  readonly districtId: string;
  /** Pre-picks where the crews set out from (e.g. a hub, to haul its stash home). */
  readonly from?: string;
  /** Optional dispatch choices for a prefilled draft. They can still be changed. */
  readonly initialCrewId?: string;
  readonly initialCarrierId?: string | null;
  /** Pre-select a building when an unlock button opens construction. */
  readonly initialBuilding?: BuildingType;
  /** A haul for a contract you took: tags the order and locks the cargo to the contract's good. */
  readonly contractId?: string;
  /** Accept this open offer only when the full haul can be launched in the same order. */
  readonly acceptContract?: true;
  /** A street job to take: the offer's id (the card then picks the crew and carrier). */
  readonly jobId?: string;
  /** Pre-filled cargo, in whole units by good. */
  readonly cargo?: Readonly<Record<string, number>>;
}

export type SessionStatus = 'loading' | 'anon' | 'ready';
export type LinkState = 'off' | 'live' | 'polling';

export interface GameState {
  readonly status: SessionStatus;
  readonly account: Account | null;
  readonly view: PlayerView | null;
  /** Wall-clock time (ms) when `view` arrived, to keep the game clock moving between updates. */
  readonly viewAt: number;
  /** Crew display names by player id, from the server. */
  readonly names: CrewNames;
  readonly botStyles: Readonly<Record<string, BotStyle>>;
  /** Oldest first, deduplicated by `seq`. */
  readonly feed: readonly FeedItem[];
  readonly cursor: number;
  /** Game time (ms) of the previous visit; feed entries after it are new. */
  readonly lastSeenMs: number;
  readonly link: LinkState;
  readonly toasts: readonly ToastMessage[];
  readonly selected: string | null;
  /** Asks the map to fly to a district; `n` makes a repeated request to the same place count. */
  readonly flyTo: { readonly id: string; readonly n: number } | null;
  readonly draft: OrderDraft | null;
  /** Daily city charges seen since the page opened, oldest first. */
  readonly charges: readonly ChargeNotice[];
}

export const initialState: GameState = {
  status: 'loading',
  account: null,
  view: null,
  viewAt: 0,
  names: {},
  botStyles: {},
  feed: [],
  cursor: 0,
  lastSeenMs: 0,
  link: 'off',
  toasts: [],
  selected: null,
  flyTo: null,
  draft: null,
  charges: [],
};

export type GameAction =
  | { type: 'anon' }
  | {
      type: 'session';
      account: Account;
      view: PlayerView;
      at: number;
      lastSeenMs: number;
      names?: CrewNames;
      botStyles?: Readonly<Record<string, BotStyle>> | undefined;
    }
  | {
      type: 'view';
      view: PlayerView;
      at: number;
      lastSeenMs?: number;
      names?: CrewNames;
      botStyles?: Readonly<Record<string, BotStyle>> | undefined;
    }
  | { type: 'feed'; items: readonly FeedItem[] }
  | { type: 'link'; link: LinkState }
  | { type: 'toast'; toast: ToastMessage }
  | { type: 'dismiss'; id: number }
  | { type: 'select'; id: string | null }
  | { type: 'fly'; id: string }
  | { type: 'draft'; draft: OrderDraft | null }
  | { type: 'seen'; ms: number };

/** Merges new feed items into the list: ordered by `seq`, no repeats, newest `FEED_KEEP` kept. */
export function mergeFeed(
  feed: readonly FeedItem[],
  items: readonly FeedItem[],
): readonly FeedItem[] {
  if (items.length === 0) return feed;
  const have = new Set(feed.map((f) => f.seq));
  const fresh = items.filter((i) => !have.has(i.seq));
  if (fresh.length === 0) return feed;
  const all = [...feed, ...fresh].sort((a, b) => a.seq - b.seq);
  return all.length > FEED_KEEP ? all.slice(all.length - FEED_KEEP) : all;
}

export function sameCity(a: PlayerView, b: PlayerView): boolean {
  return a.season.startMs === b.season.startMs && a.playerId === b.playerId;
}

export function reduce(state: GameState, action: GameAction): GameState {
  switch (action.type) {
    case 'anon':
      return { ...initialState, status: 'anon' };
    case 'session': {
      const keep =
        state.account?.id === action.account.id && state.view && sameCity(state.view, action.view);
      return {
        ...(keep ? state : initialState),
        status: 'ready',
        account: action.account,
        view: action.view,
        viewAt: action.at,
        lastSeenMs: action.lastSeenMs,
        names: action.names ?? (keep ? state.names : {}),
        botStyles: action.botStyles ?? {},
      };
    }
    case 'view': {
      if (state.view !== null && !sameCity(state.view, action.view)) {
        return {
          ...state,
          view: action.view,
          viewAt: action.at,
          names: action.names ?? {},
          botStyles: action.botStyles ?? {},
          feed: [],
          cursor: 0,
          lastSeenMs: action.lastSeenMs ?? 0,
          selected: null,
          flyTo: null,
          draft: null,
          charges: [],
        };
      }
      const notice = chargeNotice(state.view, action.view);
      const seen = notice !== null && state.charges.some((c) => c.atMs === notice.atMs);
      return {
        ...state,
        view: action.view,
        viewAt: action.at,
        names: action.names ?? state.names,
        botStyles: action.botStyles ?? state.botStyles,
        ...(notice && !seen ? { charges: [...state.charges, notice].slice(-8) } : {}),
      };
    }
    case 'feed': {
      const start = state.view?.season.startMs ?? 0;
      const feed = mergeFeed(
        state.feed,
        action.items.filter((item) => item.event.at >= start),
      );
      if (feed === state.feed) return state;
      return { ...state, feed, cursor: Math.max(state.cursor, ...feed.map((f) => f.seq)) };
    }
    case 'link':
      return state.link === action.link ? state : { ...state, link: action.link };
    case 'toast':
      return { ...state, toasts: [...state.toasts, action.toast].slice(-4) };
    case 'dismiss':
      return { ...state, toasts: state.toasts.filter((t) => t.id !== action.id) };
    case 'select':
      return { ...state, selected: action.id };
    case 'fly':
      return {
        ...state,
        selected: action.id,
        flyTo: { id: action.id, n: (state.flyTo?.n ?? 0) + 1 },
      };
    case 'draft':
      return { ...state, draft: action.draft };
    case 'seen':
      return { ...state, lastSeenMs: Math.max(state.lastSeenMs, action.ms) };
  }
}

export interface GameStore {
  getState(): GameState;
  dispatch(action: GameAction): void;
  subscribe(listener: () => void): () => void;
}

export function createStore(): GameStore {
  let state = initialState;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch(action) {
      const next = reduce(state, action);
      if (next === state) return;
      state = next;
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const GameContext = createContext<GameStore | null>(null);

export function useStore(): GameStore {
  const store = useContext(GameContext);
  if (!store) throw new Error('GameContext is missing');
  return store;
}

/** Subscribe to one slice of the game state. */
export function useGame<T>(select: (s: GameState) => T): T {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, () => select(store.getState()));
}

/** The game clock: the view's time plus the wall time since it arrived. */
export function gameNow(
  state: Pick<GameState, 'view' | 'viewAt'>,
  wallMs: number,
  rate = 1,
): number {
  return state.view ? state.view.nowMs + Math.max(0, wallMs - state.viewAt) * rate : 0;
}
