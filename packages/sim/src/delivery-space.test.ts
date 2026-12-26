import { describe, expect, it } from 'vitest';
import { toAtoms } from './balance.js';
import { clone, crewsOf, scenario, vanOf } from './fixtures.js';
import { viewFor } from './fog.js';
import { hashState } from './hash.js';
import { validateOrder } from './orders.js';
import { totalGoods } from './production.js';
import { step } from './step.js';
import type { GameState, Goods, Order } from './types.js';

const HOME = 'd2_1';
const HUB = 'hubW';
type Haul = Extract<Order, { type: 'haul' }>;
function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing delivery test fixture');
  return value;
}
const atoms = (g: Goods): Goods => ({
  parts: toAtoms(g.parts),
  power: toAtoms(g.power),
  data: toAtoms(g.data),
  supplies: toAtoms(g.supplies),
});

function setup(stock: Goods = { parts: 40, power: 20, data: 0, supplies: 60 }) {
  const state = scenario();
  const district = need(state.districts[HOME]);
  district.kind = 'residential';
  district.warehouse = atoms(stock);
  district.warehouseValue = atoms({
    parts: stock.parts * 2,
    power: stock.power * 3,
    data: 0,
    supplies: stock.supplies * 5,
  });
  const crewId = need(crewsOf(state, 'p1')[0]);
  district.garrison = district.garrison.filter((id) => id !== crewId);
  need(state.crews[crewId]).loc = { at: HUB };
  const carrierId = vanOf(state, 'p1');
  need(state.carriers[carrierId]).loc = { at: HUB };
  const player = need(state.players['p1']);
  player.stash[HUB] = atoms({ parts: 0, power: 40, data: 20, supplies: 0 });
  player.stashValue[HUB] = atoms({ parts: 0, power: 80, data: 100, supplies: 0 });
  const haul: Haul = { type: 'haul', crewIds: [crewId], carrierId, to: HOME, cargo: { data: 20 } };
  return { state, haul };
}

function launch(state: GameState, order: Haul) {
  const sent = step(state, [{ actorId: 'p1', order }], state.nowMs).state;
  const movement = need(Object.values(sent.movements).find((m) => m.kind === 'haul'));
  return { sent, movement };
}

describe('making room for one incoming haul', () => {
  it('keeps the old default and only replaces the explicit good when the full warehouse needs it', () => {
    const { state, haul } = setup();
    const baseline = launch(state, haul);
    const old = step(baseline.sent, [], baseline.movement.arriveMs);
    expect(need(old.state.districts[HOME]).warehouse.data).toBe(0);
    expect(old.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'production.wasted',
          data: expect.objectContaining({ cause: 'delivery', amount: 20 }),
        }),
      ]),
    );
    const order = { ...haul, makeRoom: 'supplies' } as const;
    const { sent, movement } = launch(state, order);
    expect(need(sent.districts[HOME]).warehouse).toEqual(need(state.districts[HOME]).warehouse);
    expect(viewFor(sent, 'p1').movements[movement.id]?.makeRoom).toBe('supplies');
    expect(viewFor(sent, 'p2').movements[movement.id]).toBeUndefined();
    const final = step(sent, [], movement.arriveMs);
    const d = need(final.state.districts[HOME]);
    expect(d.warehouse).toEqual(atoms({ parts: 40, power: 20, data: 20, supplies: 40 }));
    expect(d.warehouseValue.supplies).toBe(toAtoms(40 * 5));
    expect(d.warehouseValue.data).toBe(movement.value.data);
    const receipt = need(final.events.find((e) => e.kind === 'arrived'));
    expect(receipt.data.spaceMade).toEqual({ good: 'supplies', qty: 20 });
    expect(receipt.actors).toEqual(['p1']);
    expect(hashState(final.state)).toBe(
      hashState(step(launch(state, order).sent, [], movement.arriveMs).state),
    );
  });

  it('uses free space first, never touches other goods, and reports excess that still cannot fit', () => {
    const { state, haul } = setup({ parts: 108, power: 2, data: 0, supplies: 3 });
    const { sent, movement } = launch(state, { ...haul, makeRoom: 'supplies' });
    const final = step(sent, [], movement.arriveMs);
    expect(need(final.state.districts[HOME]).warehouse).toEqual(
      atoms({ parts: 108, power: 2, data: 10, supplies: 0 }),
    );
    expect(final.events.find((e) => e.kind === 'arrived')?.data.spaceMade).toEqual({
      good: 'supplies',
      qty: 3,
    });
    expect(final.events.find((e) => e.kind === 'production.wasted')?.data.amount).toBe(10);
  });

  it('does not discard if there is enough space when the haul lands', () => {
    const { state, haul } = setup({ parts: 36, power: 20, data: 0, supplies: 35 });
    const { sent, movement } = launch(state, { ...haul, makeRoom: 'supplies' });
    const final = step(sent, [], movement.arriveMs);
    expect(need(final.state.districts[HOME]).warehouse).toEqual(
      atoms({ parts: 36, power: 20, data: 20, supplies: 35 }),
    );
    expect(final.events.find((e) => e.kind === 'arrived')?.data.spaceMade).toBeUndefined();
  });

  it('uses only the surviving load, and never discards on recall or at a district lost in transit', () => {
    const { state, haul } = setup();
    const { sent, movement } = launch(state, { ...haul, makeRoom: 'supplies' });
    const raid = clone(sent);
    const hit = need(raid.movements[movement.id]);
    hit.cargo.data = toAtoms(4);
    hit.value.data = Math.floor(movement.value.data / 5);
    expect(
      step(raid, [], movement.arriveMs).events.find((e) => e.kind === 'arrived')?.data.spaceMade,
    ).toEqual({ good: 'supplies', qty: 4 });
    const lost = clone(sent);
    need(lost.districts[HOME]).owner = 'p2';
    const delivered = step(lost, [], movement.arriveMs);
    expect(need(delivered.state.districts[HOME]).warehouse.supplies).toBe(toAtoms(60));
    expect(delivered.events.find((e) => e.kind === 'arrived')?.data.spaceMade).toBeUndefined();
    const midway = Math.floor((sent.nowMs + movement.arriveMs) / 2);
    const recalled = step(
      sent,
      [{ actorId: 'p1', order: { type: 'recall', movementId: movement.id }, atMs: midway }],
      midway,
    ).state;
    const final = step(recalled, [], need(Object.values(recalled.movements)[0]).arriveMs);
    expect(final.events.find((e) => e.kind === 'arrived')?.data.spaceMade).toBeUndefined();
    expect(totalGoods(need(final.state.districts[HOME]).warehouse)).toBe(toAtoms(120));
  });

  it('rejects replacing shipping cargo, using a contract, and a hub destination without a debit', () => {
    const { state, haul } = setup();
    for (const order of [
      { ...haul, makeRoom: 'data' as const },
      { ...haul, makeRoom: 'supplies' as const, contractId: 'k1' },
      { ...haul, makeRoom: 'supplies' as const, to: 'hubE' },
    ]) {
      const input = { actorId: 'p1', order };
      expect(validateOrder(state, input)).toEqual({
        ok: false,
        error: 'delivery_space_unavailable',
      });
      const rejected = step(state, [input], state.nowMs).state;
      expect(rejected.players).toEqual(state.players);
      expect(rejected.districts).toEqual(state.districts);
      expect(rejected.movements).toEqual(state.movements);
    }
  });
});
