import { toUnits } from './balance.js';
import type { Ctx } from './ctx.js';
import { placeOrder, validatePlace } from './market.js';
import type { AutoSaleReport, Movement } from './types.js';

/** Places a normal limit sell once, after the haul's surviving cargo has been deposited. */
export function placeArrivalSale(ctx: Ctx, m: Movement): AutoSaleReport | null {
  if (
    m.kind !== 'haul' ||
    !m.sellOnArrival ||
    m.recalledAtMs !== undefined ||
    m.contractId !== undefined ||
    m.job !== undefined
  ) {
    return null;
  }
  const { good, minPrice } = m.sellOnArrival;
  const qty = Math.floor(toUnits(m.cargo[good]));
  const offer = { good, minPrice, qty };
  if (qty <= 0) return { ...offer, status: 'skipped', reason: 'no_whole_goods' };
  const market = { hub: m.to, side: 'sell', good, price: minPrice, qty } as const;
  // validatePlace checks the hub and player rules, but assumes a book exists for every hub/good.
  if (!ctx.state.markets[m.to]?.[good]) {
    return { ...offer, status: 'skipped', reason: 'market_unavailable' };
  }
  const error = validatePlace(ctx, m.owner, market);
  if (error !== null) return { ...offer, status: 'skipped', reason: error };
  const order = placeOrder(ctx, m.owner, market);
  return { ...offer, status: 'placed', orderId: order.id, remaining: order.qty };
}
