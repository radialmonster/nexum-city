// Optional player progression through the ordinary API, without additional starting goods or money.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  balance,
  buildCost,
  checkInvariants,
  fuelFor,
  haulFuelFor,
  mainGood,
  quoteCrewKit,
  shortestRoute,
  toAtoms,
  toUnits,
} from '@nexum/sim';
import { createApp } from '../apps/server/dist/app.js';
import { createGame } from '../apps/server/dist/game/index.js';

const HOUR = 3_600_000;
const START = Date.UTC(2026, 10, 29);
const goods = ['parts', 'power', 'data', 'supplies'];
const profiles = {
  garage: { facility: 'garage', price: balance.carrierShop.lookout.credits },
  workshop: { facility: 'workshop', price: balance.crewKits.bulwark[2].credits },
};
const tempRoot = resolve(tmpdir());
const level = (d, building) => d.buildings.find((b) => b.type === building)?.level ?? 0;
const units = (n) => Math.floor(toUnits(n ?? 0));

async function run(seed, every, profile, startHour, allowRoom, allowFetch) {
  const dataDir = mkdtempSync(join(tempRoot, 'nexum-tier-playtest-'));
  assert.equal(dirname(resolve(dataDir)), tempRoot);
  let now = START;
  const game = createGame({
    dataDir,
    now: () => now,
    tickMs: 2000,
    snapshotMs: HOUR,
    seed,
    cookieSecure: false,
    trustProxy: false,
    tickLogMinutes: 0,
    bots: { enabled: true, count: 6, min: 6, arrivalCap: 16 },
  });
  try {
    const app = createApp({ version: 'tier-playtest', game });
    let cookie;
    const request = (path, body) =>
      app.request(path, {
        method: body ? 'POST' : 'GET',
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const advance = (gameHour) => {
      while (now < START + gameHour * HOUR) {
        now += HOUR / 4;
        game.tickOnce();
      }
    };
    const me = async () => {
      const r = await request('/api/me');
      assert(r.ok, `view status ${r.status}`);
      return (await r.json()).view;
    };
    const result = {
      seed,
      every,
      profile,
      startHour,
      allowRoom,
      allowFetch,
      production: null,
      starter: false,
      purchases: {},
      rejects: {},
      orders: {},
      observedLevelHours: [],
      coveredVisits: 0,
      bought: false,
    };
    const submit = async (order) => {
      const r = await request('/api/orders', { order });
      if (!r.ok) {
        const { error } = await r.json();
        result.rejects[error] = (result.rejects[error] ?? 0) + 1;
        return false;
      }
      result.orders[order.type] = (result.orders[order.type] ?? 0) + 1;
      return true;
    };
    const resumeBuy = async (v, hub, good, maxUnits, extraBudget = 0) => {
      const { civic } = v.markets[hub][good];
      const affordable = Math.floor(
        ((toUnits(v.self.credits) - extraBudget) * balance.market.priceScale) / civic.ask,
      );
      const qty = Math.min(maxUnits, affordable, civic.askDepth);
      if (qty < 1) return v;
      if (await submit({ type: 'market.place', hub, side: 'buy', good, qty, price: civic.ask })) {
        const fresh = await me();
        const acquired = units(fresh.self.stash[hub]?.[good]) - units(v.self.stash[hub]?.[good]);
        result.purchases[good] = (result.purchases[good] ?? 0) + acquired;
        return fresh;
      }
      return v;
    };

    advance(startHour);
    const signUp = await request('/api/auth/register', {
      username: 'career-playtest',
      password: 'disposable-career-test',
    });
    assert(signUp.ok, `signup ${signUp.status}`);
    cookie = signUp.headers.get('set-cookie')?.split(';')[0];
    assert(cookie);
    const first = await me();
    const home = Object.values(first.districts).find((d) => d.relation === 'own');
    const van = Object.values(first.carriers).find(
      (c) => c.owner === first.playerId && c.kind === 'van',
    );
    const crew = Object.values(first.crews).find((c) => c.owner === first.playerId);
    assert(home && van && crew, 'Player missing the normal starter setup');
    result.production = mainGood(home.kind);
    const starter = Object.values(first.contracts).find((c) => c.reservedFor === first.playerId);
    assert(starter, 'Expected a starter contract');
    result.starter = await submit({
      type: 'haul',
      crewIds: [crew.id],
      carrierId: van.id,
      to: starter.hub,
      cargo: { [starter.good]: starter.qty },
      contractId: starter.id,
      acceptContract: true,
      ...(allowFetch ? { returnHome: true } : {}),
    });

    const { facility, price } = profiles[profile];
    for (let gameHour = startHour; gameHour < 168; gameHour += every) {
      advance(gameHour);
      let v = await me();
      let d = v.districts[home.id];
      if (d?.relation !== 'own') {
        result.lostHome = true;
        break;
      }
      result.coveredVisits++;
      const current = level(d, facility);
      let target = Math.max(current, d.construction?.level ?? 0) + 1;
      if (current > result.observedLevelHours.length)
        result.observedLevelHours.push(gameHour - startHour);
      if (current >= 2 && profile === 'garage' && v.self.credits >= toAtoms(price)) {
        if (await submit({ type: 'carrier.buy', districtId: home.id, kind: 'lookout' })) {
          result.bought = true;
          result.buyHour = gameHour - startHour;
          result.balanceAfter = toUnits((await me()).self.credits);
          break;
        }
      }
      if (current >= 2 && profile === 'workshop' && !d.siege) {
        const garrison = Object.values(v.crews)
          .filter((c) => c.owner === v.playerId && c.loc.at === home.id && c.readyAtMs <= v.nowMs)
          .sort((a, b) => Number(b.id !== crew.id) - Number(a.id !== crew.id))[0];
        if (garrison) {
          const data = { playerId: v.playerId, nowMs: v.nowMs, district: d, besieged: false };
          for (const tier of [1, 2]) {
            const bearer = v.crews[garrison.id];
            if ((bearer?.kit?.tier ?? 0) >= tier) continue;
            const kit = { pattern: 'bulwark', tier };
            const proposed = quoteCrewKit({ ...data, crew: bearer, credits: v.self.credits }, kit);
            if (
              proposed.ok &&
              (await submit({
                type: 'crew.equip',
                districtId: home.id,
                crewId: garrison.id,
                ...kit,
              }))
            ) {
              v = await me();
              if (tier === 2) {
                result.bought = true;
                result.buyHour = gameHour - startHour;
                result.balanceAfter = toUnits(v.self.credits);
              }
            }
          }
          if (result.bought) break;
        }
      }
      let want = target <= 2 ? buildCost(facility, target) : {};
      if (!d.construction && target <= 2 && goods.every((g) => d.warehouse[g] >= want[g])) {
        if (await submit({ type: 'build', districtId: home.id, building: facility })) {
          v = await me();
          d = v.districts[home.id];
          target++;
          want = target <= 2 ? buildCost(facility, target) : {};
        }
      }
      const where = v.carriers[van.id]?.loc.at;
      const driver = v.crews[crew.id];
      if (!where || driver?.loc.at !== where || driver.readyAtMs > v.nowMs) continue;
      const capacity = balance.carriers.van.cargo;
      const hub = starter.hub;
      const route = shortestRoute(v.graph, home.id, hub);
      if (!route) continue;
      const fuel = fuelFor('van', route.lengthM);
      const fields = { crewIds: [driver.id], carrierId: van.id };
      const short = (g) => Math.ceil(toUnits(Math.max(0, (want[g] ?? 0) - d.warehouse[g])));
      if (where === home.id) {
        if (allowFetch && !d.siege) {
          const imports = [
            { good: 'power', qty: Math.max(short('power'), d.warehouse.power < fuel * 2 ? 5 : 0) },
            { good: 'parts', qty: short('parts') },
          ];
          let fetched = false;
          const motor = d.warehouse.power >= fuel * 2;
          for (const { good, qty } of imports) {
            if (qty < 1 || (result.production === good && (good !== 'power' || motor))) continue;
            const limit = Math.min(qty, motor ? capacity : balance.carriers.foot.cargo);
            const held = units(v.self.stash[hub]?.[good]);
            if (held < limit) v = await resumeBuy(v, hub, good, limit - held);
            const load = Math.min(limit, units(v.self.stash[hub]?.[good]));
            if (load < 1) continue;
            const replacement = goods
              .map((g) => ({
                good: g,
                spare:
                  d.warehouse[g] -
                  (want[g] ?? 0) -
                  (g === 'supplies' ? toAtoms(15) : g === 'power' ? fuel * 2 : 0),
              }))
              .filter((stock) => stock.good !== good && stock.spare >= toAtoms(load))
              .sort((a, b) => b.spare - a.spare)[0];
            fetched = await submit({
              type: 'haul.fetch',
              hub,
              crewId: driver.id,
              carrierId: motor ? van.id : null,
              good,
              qty: load,
              ...(allowRoom && replacement ? { makeRoom: replacement.good } : {}),
            });
            if (fetched) break;
          }
          if (fetched) continue;
        }
        const loads = goods
          .map((good) => {
            const leave =
              (want[good] ?? 0) +
              (good === 'power' ? fuel * 3 : good === 'supplies' ? toAtoms(15) : 0);
            const amount = Math.min(
              capacity,
              units(d.warehouse[good] - leave),
              v.markets[hub][good].civic.bidDepth,
            );
            return { good, amount, value: amount * v.markets[hub][good].civic.bid };
          })
          .filter(({ amount }) => amount >= 4)
          .sort((a, b) => b.value - a.value);
        if (!loads.length || d.warehouse.power < fuel) continue;
        const { good, amount } = loads[0];
        const spaceForPower = d.warehouse.power - (good === 'power' ? toAtoms(amount) : 0);
        const needsImport =
          goods.some((g) => short(g) > 0 && result.production !== g) || spaceForPower < fuel * 2;
        const returnHome =
          (allowFetch || !needsImport) && spaceForPower >= haulFuelFor('van', route.lengthM, true);
        await submit({
          type: 'haul',
          ...fields,
          to: hub,
          cargo: { [good]: amount },
          sellOnArrival: { good, minPrice: v.markets[hub][good].civic.bid },
          ...(returnHome ? { returnHome: true } : {}),
        });
      } else if (where === hub) {
        let room = capacity;
        const cargo = {};
        const needPower = Math.max(short('power'), d.warehouse.power < fuel * 2 ? 5 : 0);
        for (const good of ['power', 'parts']) {
          const need = Math.min(room, good === 'power' ? needPower : short(good));
          if (need < 1) continue;
          const spare = good === 'power' && d.warehouse.power < fuel ? 1 : 0;
          const wanted = need + spare;
          if (units(v.self.stash[hub]?.[good]) < wanted) {
            v = await resumeBuy(v, hub, good, wanted - units(v.self.stash[hub]?.[good]));
          }
          const load = Math.min(need, units(v.self.stash[hub]?.[good]) - spare);
          if (load > 0) {
            cargo[good] = load;
            room -= load;
          }
        }
        if ((v.self.stash[hub]?.power ?? 0) + d.warehouse.power - toAtoms(cargo.power ?? 0) < fuel)
          continue;
        if (Object.keys(cargo).length === 0) {
          await submit({ type: 'move', ...fields, to: home.id });
          continue;
        }
        const transfer = capacity - room;
        const replacement = goods
          .map((good) => ({
            good,
            excess:
              d.warehouse[good] -
              (want[good] ?? 0) -
              (good === 'supplies' ? toAtoms(15) : good === 'power' ? fuel * 2 : 0),
          }))
          .filter(({ good, excess }) => cargo[good] === undefined && excess >= toAtoms(transfer))
          .sort((a, b) => b.excess - a.excess)[0];
        await submit({
          type: 'haul',
          ...fields,
          to: home.id,
          cargo,
          ...(allowRoom && replacement ? { makeRoom: replacement.good } : {}),
        });
      }
    }
    assert.equal(game.status().tickErrors, 0);
    assert.equal(checkInvariants(game.engine.current).length, 0);
    return result;
  } finally {
    game.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

const [hoursArg = '12', scenario = 'garage', entryArg = '2', ...args] = process.argv.slice(2);
const every = Number(hoursArg),
  startHour = Number(entryArg);
const allowRoom = !args.includes('--no-room');
const allowFetch = args.includes('--fetch');
const chosen = args.filter((arg) => arg !== '--no-room' && arg !== '--fetch').map(Number);
const seeds = chosen.length ? chosen : [6, 11, 42, 73, 99, 20261122];
assert(
  [6, 12, 24].includes(every) &&
    Object.hasOwn(profiles, scenario) &&
    Number.isInteger(startHour) &&
    startHour > 0 &&
    startHour < 120 &&
    seeds.every(Number.isSafeInteger),
  'Usage: node scripts/tier-progression-playtest.mjs [6|12|24] [garage|workshop] [entryHour] [--no-room] [--fetch] [seed ...]',
);
for (const seed of seeds)
  console.log(JSON.stringify(await run(seed, every, scenario, startHour, allowRoom, allowFetch)));
