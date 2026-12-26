import { share } from './cost.js';
import {
  ATOMS_PER_UNIT,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  balance,
  toAtoms,
  toUnits,
} from './balance.js';
import { emit, schedule, unschedule, type Ctx } from './ctx.js';
import { ATOMS_PER_CENT } from './market.js';
import { deposit, emptyGoods } from './production.js';
import { nextInt } from './rng.js';
import { shortestRoute, travelMs } from './routing.js';
import { addContractScore } from './score.js';
import type { System } from './systems.js';
import {
  GOODS,
  type CargoRequest,
  type Contract,
  type GameState,
  type Good,
  type Id,
  type Movement,
  type Order,
  type OrderError,
} from './types.js';

/**
 * The contracts board (milestone 2, docs/rewrite/sim-spec.md). A contract is a delivery job at a
 * hub: bring `qty` of a good to the hub before the deadline for a credit reward. Rules in short:
 *  - a hub's board holds at most `boardCap` live contracts;
 *  - the city posts civic contracts from the seeded RNG (it pays, and consumes the goods);
 *  - a player posts one by escrowing the reward; the goods end up in the poster's hub stash;
 *  - taking needs a deposit; one taker per contract; a taker may hold `maxTaken` at once;
 *  - the taker delivers with an ordinary haul to the hub, tagged with the contract id;
 *  - each delivery pays pro rata; the last one pays the rest, returns the deposit and scores;
 *  - a contract that is late fails: the deposit goes to the poster (burnt for civic), the
 *    unpaid escrow goes back to the poster, and no score is earned.
 * Contracts are removed from `state.contracts` when they end and reported as events.
 */

const C = balance.contracts;
const big = (n: number): bigint => BigInt(Math.trunc(n));

const credits = (atoms: number): number => toUnits(atoms);

/**
 * Contracts at a hub that count toward the board caps (live ones only: done, failed and expired
 * ones are removed). A newcomer's reserved starter contract sits on the board but takes no seat.
 */
export function boardOf(state: GameState, hub: Id): Contract[] {
  return Object.values(state.contracts).filter((c) => c.hub === hub && !c.reservedFor);
}

/** The reference value of `qty` units of a good at a hub, in credit atoms. */
export function referenceValue(state: GameState, hub: Id, good: Good, qty: number): number {
  const ref = state.markets[hub]?.[good].refCents ?? balance.market.baseRefCents[good];
  return qty * ref * ATOMS_PER_CENT;
}

export const depositFor = (reward: number): number => Math.floor((reward * C.depositPercent) / 100);

/** The exact time from acceptance to the delivery deadline, including a custom starter window. */
export function contractWindowMs(c: {
  readonly hours: number;
  readonly windowMs?: number | undefined;
}): number {
  return c.windowMs ?? c.hours * MS_PER_HOUR;
}

function participants(c: Contract, ...extra: Id[]): Id[] {
  const out: Id[] = [];
  for (const id of [
    ...extra,
    ...(c.poster === 'civic' ? [] : [c.poster]),
    ...(c.taker ? [c.taker] : []),
  ]) {
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

type PostOrder = Extract<Order, { type: 'contract.post' }>;

export function validatePost(state: GameState, actorId: Id, o: PostOrder): OrderError | null {
  const hub = state.districts[o.hub];
  if (!hub) return 'unknown_district';
  if (hub.kind !== 'hub') return 'invalid_target';
  if (!(GOODS as readonly string[]).includes(o.good)) return 'unknown_good';
  if (!Number.isInteger(o.qty) || o.qty < C.minQty || o.qty > C.maxQty) return 'bad_quantity';
  if (!Number.isInteger(o.hours) || o.hours < C.minHours || o.hours > C.maxHours) {
    return 'bad_window';
  }
  if (!Number.isInteger(o.reward) || o.reward < 1) return 'bad_reward';
  const ref = referenceValue(state, o.hub, o.good, o.qty);
  const reward = toAtoms(o.reward);
  if (reward * 100 < ref * C.minRewardPercent || reward * 100 > ref * C.maxRewardPercent) {
    return 'bad_reward';
  }
  const player = state.players[actorId];
  if (!player) return 'unknown_actor';
  const posted = Object.values(state.contracts).filter((c) => c.poster === actorId).length;
  if (posted >= C.maxPosted) return 'too_many_contracts';
  if (boardOf(state, o.hub).length >= C.boardCap) return 'board_full';
  if (player.credits < reward) return 'insufficient_credits';
  return null;
}

function newContract(
  ctx: Ctx,
  hub: Id,
  good: Good,
  qty: number,
  rewardAtoms: number,
  poster: Id | 'civic',
  hours: number,
): Contract {
  const { state } = ctx;
  state.counters.contract += 1;
  const c: Contract = {
    id: `k${state.counters.contract}`,
    hub,
    good,
    qty,
    reward: rewardAtoms,
    poster,
    hours,
    postedMs: state.nowMs,
    offerEndsMs: state.nowMs + C.offerHours * MS_PER_HOUR,
    status: 'open',
    taker: null,
    takenMs: 0,
    dueMs: 0,
    deposit: 0,
    delivered: 0,
    paid: 0,
  };
  state.contracts[c.id] = c;
  schedule(ctx, c.offerEndsMs, { kind: 'contract.due', contractId: c.id });
  emit(ctx, 'contract.posted', poster === 'civic' ? [] : [poster], [hub], {
    contractId: c.id,
    good,
    qty,
    reward: credits(rewardAtoms),
    hours,
    civic: poster === 'civic',
    notable: credits(rewardAtoms) >= C.notableCredits,
  });
  return c;
}

/** Posts a player contract: the reward leaves the poster's credits and sits in escrow. */
export function postContract(ctx: Ctx, actorId: Id, o: PostOrder): Contract {
  const reward = toAtoms(o.reward);
  (ctx.state.players[actorId] as { credits: number }).credits -= reward;
  return newContract(ctx, o.hub, o.good, o.qty, reward, actorId, o.hours);
}

export function validateTake(state: GameState, actorId: Id, contractId: Id): OrderError | null {
  const c = state.contracts[contractId];
  if (!c) return 'unknown_contract';
  if (c.status !== 'open') return 'contract_taken';
  if (c.poster === actorId) return 'own_contract';
  if (c.reservedFor && c.reservedFor !== actorId) return 'reserved_contract';
  const player = state.players[actorId];
  if (!player) return 'unknown_actor';
  const held = Object.values(state.contracts).filter((k) => k.taker === actorId).length;
  if (held >= C.maxTaken) return 'too_many_contracts';
  if (player.credits < (c.reservedFor ? 0 : depositFor(c.reward))) return 'insufficient_credits';
  return null;
}

export function takeContract(ctx: Ctx, actorId: Id, contractId: Id): void {
  const { state } = ctx;
  const c = state.contracts[contractId] as Contract;
  const player = state.players[actorId] as { credits: number };
  c.deposit = c.reservedFor ? 0 : depositFor(c.reward);
  player.credits -= c.deposit;
  c.status = 'taken';
  c.taker = actorId;
  c.takenMs = state.nowMs;
  c.dueMs = state.nowMs + contractWindowMs(c);
  unschedule(state, (e) => e.kind === 'contract.due' && e.contractId === c.id);
  schedule(ctx, c.dueMs, { kind: 'contract.due', contractId: c.id });
  emit(ctx, 'contract.taken', participants(c, actorId), [c.hub], {
    contractId: c.id,
    taker: actorId,
    good: c.good,
    qty: c.qty,
    reward: credits(c.reward),
    deposit: credits(c.deposit),
    dueMs: c.dueMs,
  });
}

export function validateCancel(state: GameState, actorId: Id, contractId: Id): OrderError | null {
  const c = state.contracts[contractId];
  if (!c) return 'unknown_contract';
  if (c.poster !== actorId) return 'not_owner';
  if (c.status !== 'open') return 'contract_taken';
  return null;
}

/** Withdraws an untaken contract: the escrow is refunded in full. */
export function cancelContract(ctx: Ctx, contractId: Id): void {
  const c = ctx.state.contracts[contractId] as Contract;
  end(ctx, c);
  refund(ctx, c.poster, c.reward);
  emit(ctx, 'contract.expired', participants(c), [c.hub], {
    contractId: c.id,
    reason: 'cancelled',
    refunded: credits(c.reward),
  });
}

/** Checks the contract part of a tagged haul: right taker, right good, right hub. */
export function validateContractHaul(
  state: GameState,
  actorId: Id,
  contractId: Id,
  to: Id,
  cargo: CargoRequest,
): OrderError | null {
  const c = state.contracts[contractId];
  if (!c) return 'unknown_contract';
  if (c.taker !== actorId) return 'not_taker';
  if (to !== c.hub) return 'invalid_target';
  for (const [good, qty] of Object.entries(cargo)) {
    if (qty !== undefined && qty > 0 && good !== c.good) return 'wrong_cargo';
  }
  return null;
}

function refund(ctx: Ctx, poster: Id | 'civic', atoms: number): void {
  if (poster === 'civic' || atoms <= 0) return;
  const p = ctx.state.players[poster];
  if (p) p.credits += atoms;
}

function end(ctx: Ctx, c: Contract): void {
  Reflect.deleteProperty(ctx.state.contracts, c.id);
  unschedule(ctx.state, (e) => e.kind === 'contract.due' && e.contractId === c.id);
}

/**
 * A tagged haul arrived at the contract's hub. The contract good it carries is accepted up to the
 * quantity still missing and paid pro rata; the poster gets the goods (the city consumes them);
 * anything over goes into the taker's own hub stash. If the contract is gone (it failed while the
 * haul was in transit) the cargo is simply stored for its owner.
 */
export function deliverToContract(ctx: Ctx, m: Movement): void {
  const { state } = ctx;
  const c = m.contractId ? state.contracts[m.contractId] : undefined;
  if (!c || c.taker !== m.owner) {
    deposit(ctx, m.owner, m.to, m.cargo, m.value);
    return;
  }
  const want = toAtoms(c.qty);
  const arrived = m.cargo[c.good];
  const accepted = Math.min(arrived, want - c.delivered);
  const extra = emptyGoods();
  for (const g of GOODS) extra[g] = g === c.good ? arrived - accepted : m.cargo[g];
  // The taker's leftover keeps its cost; the poster's goods are worth what the contract paid.
  const extraValue = { ...m.value };
  extraValue[c.good] -= share(m.value[c.good], accepted, arrived);
  deposit(ctx, m.owner, m.to, extra, extraValue);
  c.delivered += accepted;
  const complete = c.delivered >= want;
  const owed = complete
    ? c.reward - c.paid
    : Number((big(c.reward) * big(c.delivered)) / big(want)) - c.paid;
  if (c.poster !== 'civic') {
    const goods = emptyGoods();
    goods[c.good] = accepted;
    const worth = emptyGoods();
    worth[c.good] = Math.floor(owed / ATOMS_PER_CENT) * ATOMS_PER_UNIT;
    deposit(ctx, c.poster, c.hub, goods, worth);
  }
  const taker = state.players[m.owner] as { credits: number };
  taker.credits += owed;
  c.paid += owed;
  const data = {
    contractId: c.id,
    taker: m.owner,
    movementId: m.id,
    good: c.good,
    qty: c.qty,
    accepted: toUnits(accepted),
    excess: toUnits(arrived - accepted),
    delivered: toUnits(c.delivered),
    paidNow: credits(owed),
    paid: credits(c.paid),
    civic: c.poster === 'civic',
  };
  if (!complete) {
    emit(ctx, 'contract.progress', participants(c), [c.hub], data);
    return;
  }
  taker.credits += c.deposit;
  const points = addContractScore(ctx, m.owner, c.reward);
  end(ctx, c);
  emit(ctx, 'contract.done', participants(c), [c.hub], {
    ...data,
    depositReturned: credits(c.deposit),
    score: points / MS_PER_HOUR,
  });
}

/** The deadline passed with the job unfinished: the taker loses the deposit, the rest is refunded. */
function fail(ctx: Ctx, c: Contract): void {
  end(ctx, c);
  const unpaid = c.reward - c.paid;
  refund(ctx, c.poster, unpaid + c.deposit);
  const again = reofferStarter(ctx, c);
  emit(ctx, 'contract.failed', participants(c), [c.hub], {
    contractId: c.id,
    taker: c.taker,
    good: c.good,
    qty: c.qty,
    delivered: toUnits(c.delivered),
    paid: credits(c.paid),
    refunded: credits(c.poster === 'civic' ? 0 : unpaid),
    deposit: credits(c.deposit),
    starter: c.reservedFor !== undefined,
    forfeited: credits(c.deposit),
    forfeitedTo: c.poster === 'civic' ? null : c.poster,
    civic: c.poster === 'civic',
    reason: 'late',
    reoffered: again,
  });
}

/**
 * A starter contract that failed or lapsed is offered once more (same hub, goods, reward and
 * window), open for a full rush length from now, so a newcomer who missed the first one is not
 * left without it. Returns true when a second offer was posted.
 */
function reofferStarter(ctx: Ctx, c: Contract): boolean {
  const { state } = ctx;
  if (!c.reservedFor || (c.starterOffer ?? 1) >= 2 || !state.players[c.reservedFor]) return false;
  const again = newContract(ctx, c.hub, c.good, c.qty, c.reward, 'civic', c.hours);
  again.reservedFor = c.reservedFor;
  if (c.windowMs !== undefined) again.windowMs = c.windowMs;
  again.starterOffer = 2;
  again.offerEndsMs = state.nowMs + balance.rush.hours * MS_PER_HOUR;
  unschedule(state, (e) => e.kind === 'contract.due' && e.contractId === again.id);
  schedule(ctx, again.offerEndsMs, { kind: 'contract.due', contractId: again.id });
  return true;
}

function expire(ctx: Ctx, c: Contract): void {
  end(ctx, c);
  refund(ctx, c.poster, c.reward);
  const again = reofferStarter(ctx, c);
  emit(ctx, 'contract.expired', participants(c), [c.hub], {
    contractId: c.id,
    reason: 'untaken',
    refunded: credits(c.poster === 'civic' ? 0 : c.reward),
    civic: c.poster === 'civic',
    starter: c.reservedFor !== undefined,
    reoffered: again,
  });
}

/**
 * A newcomer's starter contract (newcomer rush, docs/rewrite/sim-spec.md): a small civic delivery
 * at the hub nearest `from`, reserved for that player, with no deposit. The delivery window is
 * the van's trip to the hub plus a generous grace (`graceMinutes`, 3 h), so a normal check-in gap does not fail it. A failed or lapsed one is offered once more. Uses no RNG. Does
 * nothing when no hub can be reached.
 */
export function postStarterContract(ctx: Ctx, playerId: Id, from: Id): Contract | null {
  const { state } = ctx;
  const S = balance.rush.starter;
  let best: { hub: Id; lengthM: number } | null = null;
  for (const d of Object.values(state.districts)) {
    if (d.kind !== 'hub') continue;
    const route = shortestRoute(state.graph, from, d.id);
    if (!route) continue;
    if (
      !best ||
      route.lengthM < best.lengthM ||
      (route.lengthM === best.lengthM && d.id < best.hub)
    ) {
      best = { hub: d.id, lengthM: route.lengthM };
    }
  }
  const player = state.players[playerId];
  if (!best || !player || player.rushUntilMs <= state.nowMs) return null;
  const step = 5 * MS_PER_MINUTE;
  const trip = travelMs(best.lengthM, 'van') + S.graceMinutes * MS_PER_MINUTE;
  const windowMs = Math.ceil(trip / step) * step;
  const good = S.good as Good;
  const reward = Math.floor(
    (referenceValue(state, best.hub, good, S.qty) * (100 + S.premiumPercent)) / 100,
  );
  const c = newContract(
    ctx,
    best.hub,
    good,
    S.qty,
    reward,
    'civic',
    Math.ceil(windowMs / MS_PER_HOUR),
  );
  c.reservedFor = playerId;
  c.windowMs = windowMs;
  c.offerEndsMs = player.rushUntilMs;
  unschedule(state, (e) => e.kind === 'contract.due' && e.contractId === c.id);
  schedule(ctx, c.offerEndsMs, { kind: 'contract.due', contractId: c.id });
  return c;
}

const GOOD_LIST: readonly Good[] = GOODS;
const QTY_STEPS = Math.floor((C.civicMaxQty - C.civicMinQty) / C.qtyStep) + 1;
const HOUR_STEPS = C.maxHours - C.minHours + 1;

/** One civic tick: each hub may post one contract. The RNG draws never depend on the outcome. */
function civicTick(ctx: Ctx): void {
  const { state } = ctx;
  const hubs = Object.values(state.districts)
    .filter((d) => d.kind === 'hub')
    .map((d) => d.id)
    .sort();
  for (const hub of hubs) {
    const good = GOOD_LIST[nextInt(state.rng, GOOD_LIST.length)] as Good;
    const qty = C.civicMinQty + nextInt(state.rng, QTY_STEPS) * C.qtyStep;
    const hours = C.minHours + nextInt(state.rng, HOUR_STEPS);
    const board = boardOf(state, hub);
    if (board.length >= C.boardCap) continue;
    if (board.filter((c) => c.poster === 'civic').length >= C.civicCap) continue;
    const reward = Math.floor(
      (referenceValue(state, hub, good, qty) * (100 + C.civicPremiumPercent)) / 100,
    );
    newContract(ctx, hub, good, qty, reward, 'civic', hours);
  }
}

export const contractSystem: System = {
  name: 'contracts',
  handlers: {
    'contract.civic': (ctx, ev) => {
      if (ctx.state.nowMs < ctx.state.season.endMs) civicTick(ctx);
      const next = ev.at + C.civicEveryHours * MS_PER_HOUR;
      if (next <= ctx.state.season.endMs) schedule(ctx, next, { kind: 'contract.civic' });
    },
    'contract.due': (ctx, ev) => {
      const c = ctx.state.contracts[ev.contractId];
      if (!c) return;
      if (c.status === 'open' && ev.at >= c.offerEndsMs) expire(ctx, c);
      else if (c.status === 'taken' && ev.at >= c.dueMs) fail(ctx, c);
    },
  },
};
