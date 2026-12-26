import type { GoodName, PlayerView } from '@nexum/contracts';
import { balance } from '@nexum/sim';
import { GOOD_KEYS } from './derive';
import { bookTable, credits, parseCredits } from './market';
import styles from './OrderCard.module.css';

export interface ArrivalSaleDraft {
  readonly good: GoodName;
  /** User-entered credits per unit, not centi-credits. */
  readonly price: string;
}

const stocked = (cargo: Readonly<Record<string, number>>, good: GoodName) =>
  Math.floor(cargo[good] ?? 0) > 0;

export function arrivalSaleQuote(draft: ArrivalSaleDraft, cargo: Readonly<Record<string, number>>) {
  if (!stocked(cargo, draft.good))
    return { error: `Load some ${draft.good} or change what to sell.` } as const;
  const minPrice = parseCredits(draft.price);
  if (minPrice === null || minPrice > balance.market.maxPrice) {
    return {
      error: `Enter a minimum price from 0.01 to ${credits(balance.market.maxPrice)} cr per unit.`,
    } as const;
  }
  return { plan: { good: draft.good, minPrice } } as const;
}

export function HaulSaleFields({
  view,
  hub,
  cargo,
  draft,
  onChange,
}: {
  view: PlayerView;
  hub: string;
  cargo: Readonly<Record<string, number>>;
  draft: ArrivalSaleDraft | null;
  onChange: (draft: ArrivalSaleDraft | null) => void;
}) {
  const goods = GOOD_KEYS.filter((good) => stocked(cargo, good));
  const quoteFor = (good: GoodName) => bookTable(view, hub, good)?.bids[0]?.price;
  const choose = (good: GoodName) => {
    const quote = quoteFor(good);
    onChange({ good, price: quote === undefined ? '' : credits(quote) });
  };
  const bid = draft ? quoteFor(draft.good) : undefined;
  return (
    <div className={styles['field']}>
      <label className={styles['opt']}>
        <input
          type="checkbox"
          checked={draft !== null}
          disabled={!draft && goods.length === 0}
          onChange={(event) => {
            if (!event.target.checked) onChange(null);
            else if (goods[0]) choose(goods[0]);
          }}
        />
        <span>List cargo for sale on arrival</span>
      </label>
      {draft && (
        <>
          <label className={styles['field']}>
            <span className={styles['cap']}>GOOD TO SELL</span>
            <select
              value={draft.good}
              onChange={(event) => {
                const selected = goods.find((good) => good === event.target.value);
                if (selected) choose(selected);
              }}
            >
              {!goods.includes(draft.good) && (
                <option value={draft.good}>{draft.good} (not loaded)</option>
              )}
              {goods.map((good) => (
                <option key={good} value={good}>
                  {good}
                </option>
              ))}
            </select>
          </label>
          <label className={styles['field']}>
            <span className={styles['cap']}>MINIMUM PRICE (CR PER UNIT)</span>
            <input
              className={styles['price']}
              type="text"
              inputMode="decimal"
              value={draft.price}
              onChange={(event) => onChange({ ...draft, price: event.target.value })}
            />
          </label>
          <p className={styles['line']}>
            Only whole units of {draft.good} from this delivery are listed. If buyers offer less,
            the order waits at your minimum.
            {bid !== undefined && ` Best bid now ${credits(bid)} cr.`}
          </p>
        </>
      )}
    </div>
  );
}
