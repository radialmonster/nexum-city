// Matched warehouse trips through the ordinary account and order API. Build the workspaces first.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { balance, checkInvariants, mainGood, toAtoms, toUnits, totalGoods } from '@nexum/sim';
import { createApp } from '../apps/server/dist/app.js';
import { createGame } from '../apps/server/dist/game/index.js';

const HOUR = 3_600_000;
const START = Date.UTC(2026, 10, 29);
const tempRoot = resolve(tmpdir());

async function run(seed, makeRoom) {
  const dataDir = mkdtempSync(join(tempRoot, 'nexum-warehouse-playtest-'));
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
    const app = createApp({ version: 'warehouse-playtest', game });
    let cookie;
    const request = async (path, body) => {
      const headers = cookie ? { cookie } : {};
      const r = body
        ? await app.request(path, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        : await app.request(path, { headers });
      const data = await r.json();
      assert(r.ok, `${path}: ${JSON.stringify(data)}`);
      if (path === '/api/auth/register') cookie = r.headers.get('set-cookie')?.split(';')[0];
      return data;
    };
    const me = async () => (await request('/api/me')).view;
    const order = async (body) => request('/api/orders', { order: body });
    function advance(hours) {
      for (let i = 0; i < hours * 4; i++) {
        now += HOUR / 4;
        game.tickOnce();
      }
    }

    advance(2);
    await request('/api/auth/register', {
      username: 'warehouse-playtest',
      password: 'disposable-warehouse-playtest',
    });
    const initial = await me();
    const home = Object.values(initial.districts).find((d) => d.relation === 'own');
    const crew = Object.values(initial.crews).find((c) => c.owner === initial.playerId);
    const van = Object.values(initial.carriers).find((c) => c.owner === initial.playerId);
    const c = Object.values(initial.contracts).find((c) => c.reservedFor === initial.playerId);
    assert(home && crew && van && c, 'Missing the ordinary opening assets');
    await order({
      type: 'haul',
      crewIds: [crew.id],
      carrierId: van.id,
      to: c.hub,
      cargo: { [c.good]: c.qty },
      contractId: c.id,
      acceptContract: true,
    });
    advance(8);
    const full = await me();
    const stocked = full.districts[home.id].warehouse;
    const made = mainGood(home.kind);
    const good = made === 'parts' ? 'power' : 'parts';
    const { civic } = full.markets[c.hub][good];
    const qty = Math.min(
      20,
      Math.floor((toUnits(full.self.credits) * balance.market.priceScale) / civic.ask),
    );
    assert(qty > 0, 'No affordable cargo');
    await order({ type: 'market.place', hub: c.hub, side: 'buy', good, qty, price: civic.ask });
    assert.equal((await me()).self.stash[c.hub]?.[good], toAtoms(qty));
    await order({
      type: 'haul',
      crewIds: [crew.id],
      carrierId: van.id,
      to: home.id,
      cargo: { [good]: qty },
      ...(makeRoom ? { makeRoom: 'supplies' } : {}),
    });
    advance(4);
    const final = await me();
    const retained = toUnits(final.districts[home.id].warehouse[good] - stocked[good]);
    const { items } = await request('/api/feed?limit=500');
    const receipt = items.find(
      ({ event }) => event.kind === 'arrived' && event.data.spaceMade,
    )?.event;
    const displaced = receipt?.data.spaceMade?.qty ?? 0;
    assert(displaced <= qty);
    assert.equal(game.status().tickErrors, 0);
    assert.equal(checkInvariants(game.engine.current).length, 0);
    return {
      seed,
      made,
      good,
      qty,
      stockedUnits: toUnits(totalGoods(stocked)),
      retained,
      displaced,
    };
  } finally {
    game.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

const seeds =
  process.argv.length > 2 ? process.argv.slice(2).map(Number) : [6, 11, 42, 73, 99, 20261122];
assert(seeds.every(Number.isSafeInteger), 'Pass integer seeds only');
for (const seed of seeds) {
  const normal = await run(seed, false);
  const selected = await run(seed, true);
  assert.equal(normal.qty, selected.qty);
  assert(selected.retained >= normal.retained, 'Making room lost more of the shipment');
  console.log(
    JSON.stringify({
      ...normal,
      retainedWithRoom: selected.retained,
      discardedSupplies: selected.displaced,
    }),
  );
}
