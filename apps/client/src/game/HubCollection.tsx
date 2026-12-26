import type { GoodName, OrderBody, PlayerView } from '@nexum/contracts';
import { balance, shortestRoute, shortestRouteAvoiding, toUnits, travelMs } from '@nexum/sim';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../ui';
import {
  carrierLabel,
  carriersAt,
  crewLabel,
  crewsAt,
  formatEta,
  GOOD_KEYS,
  ownDistricts,
  warehouseCapacity,
} from './derive';
import { fuelCheck, powerText } from './economy';
import { ambushesOnRoute } from './towers';
import styles from './HubCollection.module.css';

export type HubCollectionOrder = Extract<OrderBody, { type: 'haul.fetch' }>;

export function HubCollection({
  view,
  hub,
  warehouse,
  initialGood,
  onSend,
  onBack,
}: {
  readonly view: PlayerView;
  readonly hub: string;
  readonly warehouse?: string | undefined;
  readonly initialGood: GoodName;
  readonly onSend: (order: HubCollectionOrder) => Promise<boolean>;
  readonly onBack: () => void;
}) {
  const nowMs = view.nowMs;
  const options = ownDistricts(view).filter(
    (d) =>
      !d.siege &&
      crewsAt(view, d.id).some((c) => c.readyAtMs <= nowMs) &&
      shortestRoute(view.graph, d.id, hub),
  );
  const validOrigin = (id: string | undefined) => options.find((d) => d.id === id);
  const [origin, setOrigin] = useState(() => (validOrigin(warehouse) ?? options[0])?.id ?? '');
  const ready = (id: string) => crewsAt(view, id).filter((c) => c.readyAtMs <= nowMs);
  const [crewId, setCrewId] = useState(() => ready(origin)[0]?.id ?? '');
  const stash = (good: GoodName) => Math.floor(toUnits(view.self.stash[hub]?.[good] ?? 0));
  const [good, setGood] = useState<GoodName>(() =>
    stash(initialGood) > 0 ? initialGood : (GOOD_KEYS.find((g) => stash(g) > 0) ?? initialGood),
  );
  const parked = (id: string) =>
    carriersAt(view, id).filter((c) => !balance.carriers[c.kind].locked);
  const suggestCarrier = (id: string, amount: number) => {
    const route = shortestRoute(view.graph, id, hub);
    if (!route) return '';
    return (
      parked(id)
        .filter((c) => fuelCheck(view, id, c.kind, route.lengthM, 0, { emptyReturn: true }).enough)
        .sort(
          (a, b) =>
            Math.min(amount, balance.carriers[b.kind].cargo) -
              Math.min(amount, balance.carriers[a.kind].cargo) ||
            travelMs(route.lengthM, a.kind, a.wear ?? 0) -
              travelMs(route.lengthM, b.kind, b.wear ?? 0),
        )[0]?.id ?? ''
    );
  };
  const [carrierId, setCarrierId] = useState(() => suggestCarrier(origin, stash(good)));
  const cap = (id: string) => balance.carriers[view.carriers[id]?.kind ?? 'foot'].cargo;
  const [raw, setRaw] = useState(() => String(Math.min(stash(good), cap(carrierId))));
  const [replacement, setReplacement] = useState<GoodName | ''>('');
  const [avoid, setAvoid] = useState(false);
  const [pending, setPending] = useState(false);
  const storageHint = useId();
  const firstField = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    firstField.current?.focus();
  }, []);
  const crew = ready(origin).find((c) => c.id === crewId);
  const carrier = parked(origin).find((c) => c.id === carrierId);
  const kind = carrier?.kind ?? 'foot';
  const house = validOrigin(origin);
  const fastest = house ? shortestRoute(view.graph, origin, hub) : null;
  const spotted = fastest ? ambushesOnRoute(view, fastest.route, nowMs).length > 0 : false;
  const route =
    avoid && spotted
      ? shortestRouteAvoiding(
          view.graph,
          origin,
          hub,
          view.ambushes
            .filter((a) => a.owner !== view.playerId && a.untilMs > nowMs)
            .map((a) => a.edge),
        )
      : fastest;
  const fuel = route
    ? fuelCheck(view, origin, kind, route.lengthM, 0, { emptyReturn: true })
    : null;
  const qty = /^\d+$/.test(raw) ? Number(raw) : 0;
  const same = replacement === good;
  const room = house
    ? Math.floor(
        Math.max(
          0,
          warehouseCapacity(house) -
            GOOD_KEYS.reduce((sum, g) => sum + toUnits(house.warehouse[g]), 0),
        ),
      )
    : 0;
  const issue =
    !house || !crew
      ? 'Choose a safe warehouse with a ready crew.'
      : carrierId && !carrier
        ? 'That carrier is no longer available here.'
        : !route
          ? 'No route avoids the spotted ambushes. Choose a different origin or turn the detour off.'
          : !Number.isSafeInteger(qty) || qty < 1
            ? 'Enter a positive whole quantity.'
            : qty > stash(good)
              ? `Only ${String(stash(good))} whole ${good} are currently in your stash here.`
              : qty > cap(carrierId)
                ? `This carrier holds ${String(cap(carrierId))} units.`
                : !fuel?.enough
                  ? 'Not enough fuel for both legs. Choose another carrier or use a smaller load on foot.'
                  : null;

  const chooseOrigin = (id: string) => {
    const next = suggestCarrier(id, stash(good));
    setOrigin(id);
    setCrewId(ready(id)[0]?.id ?? '');
    setCarrierId(next);
    setRaw(String(Math.min(stash(good), cap(next))));
  };
  const send = async () => {
    if (pending || issue || !crew) return;
    setPending(true);
    try {
      await onSend({
        type: 'haul.fetch',
        hub,
        crewId: crew.id,
        carrierId: carrier?.id ?? null,
        good,
        qty,
        ...(replacement && !same ? { makeRoom: replacement } : {}),
        ...(avoid ? { avoidAmbushes: true as const } : {}),
      });
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      className={styles['form']}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <p>
        Send an empty crew to collect goods you already own at this hub. The same crew comes back
        loaded without another order. Stock is not reserved. If there is less when they arrive, they
        take what is left.
      </p>
      <label>
        <span>Warehouse</span>
        <select
          ref={firstField}
          value={origin}
          onChange={(event) => chooseOrigin(event.target.value)}
        >
          {!house && <option value={origin}>Choose a warehouse</option>}
          {options.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Crew</span>
        <select value={crewId} onChange={(event) => setCrewId(event.target.value)}>
          {!crew && <option value={crewId}>Choose a crew</option>}
          {ready(origin).map((c) => (
            <option key={c.id} value={c.id}>
              {crewLabel(view, c.id)}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Carrier</span>
        <select value={carrierId} onChange={(event) => setCarrierId(event.target.value)}>
          <option value="">On foot ({String(balance.carriers.foot.cargo)} units)</option>
          {parked(origin).map((c) => (
            <option key={c.id} value={c.id}>
              {carrierLabel(view, c.id)} ({String(balance.carriers[c.kind].cargo)} units)
            </option>
          ))}
        </select>
      </label>
      <div className={styles['pair']}>
        <label>
          <span>Good to collect</span>
          <select
            value={good}
            onChange={(event) => {
              const next = GOOD_KEYS.find((g) => g === event.target.value);
              if (next) {
                setGood(next);
                setRaw(String(Math.min(stash(next), cap(carrierId))));
                if (replacement === next) setReplacement('');
              }
            }}
          >
            {GOOD_KEYS.map((g) => (
              <option key={g} value={g} disabled={stash(g) < 1}>
                {g} ({String(stash(g))} at hub)
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Units</span>
          <input inputMode="numeric" value={raw} onChange={(event) => setRaw(event.target.value)} />
        </label>
      </div>
      {house && (
        <label>
          <span>If the warehouse is full</span>
          <select
            value={same ? '' : replacement}
            aria-describedby={storageHint}
            onChange={(event) =>
              setReplacement(GOOD_KEYS.find((g) => g === event.target.value) ?? '')
            }
          >
            <option value="">Keep all existing stock</option>
            {GOOD_KEYS.filter((g) => g !== good).map((g) => (
              <option key={g} value={g}>
                Make room with {g}
              </option>
            ))}
          </select>
        </label>
      )}
      {house && (
        <p id={storageHint}>
          Room for {String(room)} whole units now.{' '}
          {replacement && !same
            ? `Only the ${replacement} needed (up to ${String(qty)} units) can be discarded at delivery.`
            : 'Cargo that does not fit will be lost.'}
        </p>
      )}
      {(spotted || avoid) && (
        <label className={styles['toggle']}>
          <input
            type="checkbox"
            checked={avoid}
            onChange={(event) => setAvoid(event.target.checked)}
          />
          <span>Avoid spotted ambush streets</span>
        </label>
      )}
      {route && fuel && (
        <p>
          Estimated round trip {formatEta(2 * travelMs(route.lengthM, kind, carrier?.wear ?? 0))}.{' '}
          {fuel.units > 0
            ? `${powerText(fuel.units)} power prepaid for both legs. `
            : 'No fuel on foot. '}
          Loaded returns can be raided. If you lose the warehouse before pickup, the crew stays at
          the hub.
        </p>
      )}
      {issue && (
        <p className={styles['issue']} role="alert">
          {issue}
        </p>
      )}
      <div className={styles['actions']}>
        <Button onClick={onBack}>Back to market</Button>
        <Button type="submit" variant="primary" disabled={pending || issue !== null}>
          Send pickup
        </Button>
      </div>
    </form>
  );
}
