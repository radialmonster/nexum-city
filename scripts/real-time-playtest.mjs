// Real timer soak on an isolated server/save. Build the workspaces before running.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  BOTS,
  GOODS,
  balance,
  contractWindowMs,
  fuelFor,
  haulFuelFor,
  shortestRoute,
  shortestRouteAvoiding,
  toAtoms,
  travelMs,
} from '@nexum/sim';
import { stateFromView } from '../apps/server/dist/game/bots/view.js';

const [rateArg = '96', seedArg = '42', ...extra] = process.argv.slice(2);
const rate = Number(rateArg);
const seed = Number(seedArg);
const throughRollover = extra.includes('--through-rollover');
assert(
  Number.isInteger(rate) &&
    rate >= 1 &&
    rate <= 120 &&
    Number.isSafeInteger(seed) &&
    extra.length === Number(throughRollover),
  'Usage: node scripts/real-time-playtest.mjs [rate=96] [seed=42] [--through-rollover]',
);
const HOUR = 3_600_000;
const agents = [
  { username: 'soak-guild', role: 'merchant', entry: 3, every: 12 },
  { username: 'soak-watch', role: 'turtle', entry: 30, every: 24 },
].map((agent) => ({
  ...agent,
  visits: 0,
  orders: 0,
  acceptedSettles: 0,
  detours: 0,
  rejects: {},
  next: agent.entry,
}));

async function freePort() {
  const listener = createServer();
  try {
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    return listener.address().port;
  } finally {
    listener.close();
  }
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const tempRoot = resolve(tmpdir());
const dir = mkdtempSync(join(tempRoot, 'nexum-wall-soak-'));
assert.equal(dirname(resolve(dir)), tempRoot);
const log = openSync(join(dir, 'server.log'), 'w');
const child = spawn(
  process.execPath,
  [fileURLToPath(new URL('../apps/server/dist/main.js', import.meta.url))],
  {
    windowsHide: true,
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dir,
      DEV_SEED: 'true',
      DEV_CLOCK_RATE: String(rate),
      WORLD_SEED: String(seed),
      BOTS_ENABLED: 'true',
      BOT_COUNT: '6',
      BOT_MIN: '6',
      DEV_BOT_ARRIVAL_CAP: '16',
      SEASON_DAYS: '7',
      SEASON_BREAK_HOURS: '24',
      TICK_MS: '2000',
      SNAPSHOT_MS: '300000',
      COOKIE_SECURE: 'false',
    },
  },
);
closeSync(log);
const exited = once(child, 'exit');

const read = (path, agent) =>
  fetch(`${base}${path}`, { headers: agent?.cookie ? { cookie: agent.cookie } : {} });
const post = (path, body, agent) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(agent?.cookie ? { cookie: agent.cookie } : {}),
    },
    body: JSON.stringify(body),
  });
const output = (kind, detail) =>
  console.log(JSON.stringify({ kind, wall: new Date().toISOString(), ...detail }));

async function view(agent) {
  const r = await read('/api/me', agent);
  if (!r.ok) throw new Error(`view: ${String(r.status)}`);
  return (await r.json()).view;
}

async function submit(agent, v, order) {
  const r = await post('/api/orders', { order, seasonStartMs: v.season.startMs }, agent);
  if (!r.ok) {
    const { error } = await r.json();
    agent.rejects[error] = (agent.rejects[error] ?? 0) + 1;
    return false;
  }
  agent.orders++;
  return true;
}

async function sendStarter(agent, v) {
  const contract = Object.values(v.contracts).find(
    (c) => c.status === 'open' && c.reservedFor === v.playerId,
  );
  if (!contract) return;
  const power = Object.values(v.districts).reduce(
    (total, d) => total + (d.relation === 'own' ? d.warehouse.power : 0),
    0,
  );
  const choices = [];
  for (const van of Object.values(v.carriers)) {
    const from = van.loc.at;
    const home = v.districts[from];
    if (van.owner !== v.playerId || van.kind !== 'van' || home?.relation !== 'own') continue;
    if (
      home.warehouse[contract.good] < toAtoms(contract.qty) ||
      contract.qty > balance.carriers.van.cargo
    )
      continue;
    const crew = Object.values(v.crews).find(
      (c) => c.owner === v.playerId && c.loc.at === from && c.readyAtMs <= v.nowMs,
    );
    const route = shortestRoute(v.graph, from, contract.hub);
    if (!crew || !route || from === contract.hub) continue;
    const eta = travelMs(route.lengthM, van.kind, van.wear);
    const cargoFuel = contract.good === 'power' ? toAtoms(contract.qty) : 0;
    if (
      eta >= contractWindowMs(contract) ||
      power < cargoFuel + haulFuelFor(van.kind, route.lengthM, true)
    )
      continue;
    choices.push({ van, crew, from, eta });
  }
  const best = choices.sort((a, b) => a.eta - b.eta || a.van.id.localeCompare(b.van.id))[0];
  if (
    best &&
    (await submit(agent, v, {
      type: 'haul',
      to: contract.hub,
      crewIds: [best.crew.id],
      carrierId: best.van.id,
      cargo: { [contract.good]: contract.qty },
      contractId: contract.id,
      acceptContract: true,
      returnHome: true,
    }))
  ) {
    agent.starter = { id: contract.id, home: best.from, carrierId: best.van.id, hub: contract.hub };
  }
}

async function checkStarter(agent, v) {
  if (!agent.starter || agent.starterResult) return;
  const { id, home, carrierId } = agent.starter;
  const r = await read('/api/feed?limit=500', agent);
  assert(r.ok, 'No feed on the second visit');
  const { items } = await r.json();
  agent.starterResult = {
    paid: items.some(({ event }) => event.kind === 'contract.done' && event.data.contractId === id),
    returned: v.carriers[carrierId]?.loc.at === home,
  };
}

async function sendCollection(agent, v) {
  if (!agent.starterResult?.paid || !agent.starterResult.returned || !agent.starter) return false;
  const { home, hub, carrierId } = agent.starter;
  const house = v.districts[home];
  const van = v.carriers[carrierId];
  if (house?.relation !== 'own' || house.siege || !van || van.loc.at !== home) return false;
  const crew = Object.values(v.crews).find(
    (c) => c.owner === v.playerId && c.loc.at === home && c.readyAtMs <= v.nowMs,
  );
  const route = shortestRoute(v.graph, home, hub);
  const power = Object.values(v.districts).reduce(
    (n, d) => n + (d.relation === 'own' ? d.warehouse.power : 0),
    0,
  );
  const price = v.markets[hub]?.parts?.civic;
  const desired = 8;
  if (
    !crew ||
    !route ||
    !price ||
    price.askDepth < desired ||
    power < haulFuelFor(van.kind, route.lengthM, true) ||
    v.self.credits < toAtoms((desired * price.ask) / balance.market.priceScale)
  )
    return false;
  if (
    !(await submit(agent, v, {
      type: 'market.place',
      hub,
      side: 'buy',
      good: 'parts',
      qty: desired,
      price: price.ask,
    }))
  )
    return false;
  const fresh = await view(agent);
  const qty = Math.min(desired, Math.floor((fresh.self.stash[hub]?.parts ?? 0) / toAtoms(1)));
  if (qty < 1) return true;
  const spare = GOODS.find(
    (good) => good !== 'parts' && good !== 'power' && house.warehouse[good] >= toAtoms(qty + 10),
  );
  if (
    await submit(agent, fresh, {
      type: 'haul.fetch',
      hub,
      crewId: crew.id,
      carrierId,
      good: 'parts',
      qty,
      ...(spare ? { makeRoom: spare } : {}),
    })
  ) {
    const departed = await view(agent);
    agent.collection = {
      from: home,
      carrier: carrierId,
      requested: qty,
      movement: Object.values(departed.movements).find(
        (m) => m.hubCollection && m.carrierId === carrierId,
      )?.id,
    };
  }
  return true;
}

async function checkCollection(agent, v) {
  if (!agent.collection || agent.collectionResult) return;
  const r = await read('/api/feed?limit=500', agent);
  assert(r.ok, 'No receipt for the pickup visit');
  const { items } = await r.json();
  const { from, carrier, requested, movement } = agent.collection;
  const report = items.find(
    ({ event }) => event.kind === 'arrived' && event.data.movementId === movement,
  )?.event.data.hubCollection;
  agent.collectionResult = {
    requested,
    collected: report?.qty ?? 0,
    returned: v.carriers[carrier]?.loc.at === from,
  };
}

async function settle(agent, v) {
  const crew = Object.values(v.crews).find(
    (c) =>
      c.loc.at &&
      c.readyAtMs <= v.nowMs &&
      v.districts[c.loc.at]?.relation === 'own' &&
      v.districts[c.loc.at].warehouse.supplies >= toAtoms(balance.settle.supplies),
  );
  if (!crew) return;
  const origin = v.districts[crew.loc.at];
  const van = Object.values(v.carriers).find((c) => c.loc.at === origin.id && c.kind === 'van');
  const kind = van?.kind ?? 'foot';
  const stock = Object.values(v.districts).reduce(
    (n, d) => n + (d.relation === 'own' ? d.warehouse.power : 0),
    0,
  );
  const choices = Object.values(v.districts)
    .filter((d) => d.open && !d.settling)
    .map((d) => ({ id: d.id, route: shortestRoute(v.graph, origin.id, d.id) }))
    .filter((d) => d.route)
    .sort((a, b) => a.route.lengthM - b.route.lengthM || a.id.localeCompare(b.id));
  const main = choices[0];
  if (!main) return;
  const cost = fuelFor(kind, main.route.lengthM);
  const backup = choices
    .slice(1)
    .map(({ id }) => ({ id, route: shortestRoute(v.graph, main.id, id) }))
    .filter(({ route }) => route && cost + fuelFor(kind, route.lengthM) <= stock)
    .sort((a, b) => a.route.lengthM - b.route.lengthM || a.id.localeCompare(b.id))[0];
  if (
    await submit(agent, v, {
      type: 'settle',
      crewIds: [crew.id],
      carrierId: cost <= stock ? (van?.id ?? null) : null,
      target: main.id,
      ...(backup ? { fallbackTarget: backup.id } : {}),
    })
  )
    agent.acceptedSettles++;
}

function cautious(v, order) {
  if (order.type !== 'haul' || v.ambushes.length === 0) return order;
  const from = v.crews[order.crewIds[0]]?.loc.at;
  if (!from) return order;
  const route = shortestRoute(v.graph, from, order.to);
  const known = v.ambushes.filter((a) => a.owner !== v.playerId && a.untilMs > v.nowMs);
  if (
    !route ||
    !known.some(({ edge: [a, b] }) =>
      route.route.some((n, i, r) => (n === a && r[i + 1] === b) || (n === b && r[i + 1] === a)),
    )
  )
    return order;
  const alt = shortestRouteAvoiding(
    v.graph,
    from,
    order.to,
    known.map((a) => a.edge),
  );
  if (!alt) return order;
  const carrier = v.carriers[order.carrierId];
  const kind = carrier?.kind ?? 'foot';
  const eta = travelMs(alt.lengthM, kind, carrier?.wear ?? 0);
  const contract = v.contracts[order.contractId];
  if (contract?.dueMs && v.nowMs + eta >= contract.dueMs) return order;
  const stock = Object.values(v.districts).reduce(
    (n, d) => n + (d.relation === 'own' ? d.warehouse.power : 0),
    v.self.stash[from]?.power ?? 0,
  );
  return stock >= fuelFor(kind, alt.lengthM) + toAtoms(order.cargo.power ?? 0)
    ? { ...order, avoidAmbushes: true }
    : order;
}

async function visit(agent, elapsed) {
  if (!agent.cookie) {
    const r = await post('/api/auth/register', {
      username: agent.username,
      password: 'temporary-soak-credential',
    });
    assert(r.ok, `registration: ${await r.text()}`);
    agent.cookie = r.headers.get('set-cookie')?.split(';')[0];
    assert(agent.cookie, 'Missing disposable login cookie');
  }
  const v = await view(agent);
  const owned = Object.values(v.districts).filter((d) => d.relation === 'own').length;
  if (agent.visits === 0) {
    await sendStarter(agent, v);
    await settle(agent, agent.starter ? await view(agent) : v);
  } else {
    await checkStarter(agent, v);
    if (agent.visits > 1) await checkCollection(agent, v);
    if (agent.visits !== 1 || !(await sendCollection(agent, v))) {
      const orders = BOTS[agent.role](stateFromView(v), v.playerId).slice(0, 8);
      for (const order of orders) {
        const body = cautious(v, order);
        if ((await submit(agent, v, body)) && body.avoidAmbushes) agent.detours++;
      }
    }
  }
  agent.visits++;
  agent.next += agent.every;
  output('visit', {
    name: agent.username,
    elapsedHours: Number(elapsed.toFixed(2)),
    owned,
    visits: agent.visits,
    orders: agent.orders,
    detours: agent.detours,
    starterDispatched: Boolean(agent.starter),
    ...(agent.starterResult ? { starterResult: agent.starterResult } : {}),
    ...(agent.collectionResult ? { collectionResult: agent.collectionResult } : {}),
  });
}

try {
  let clock;
  for (let tries = 0; tries < 100; tries++) {
    try {
      const resp = await read('/api/dev/clock');
      if (resp.ok) {
        clock = await resp.json();
        break;
      }
    } catch {
      /* wait for the local fixture to listen */
    }
    await delay(100);
  }
  assert.equal(clock?.rate, rate, 'Local test clock did not start');
  const anchor = clock.nowMs;
  const deadline = Date.now() + (170 * HOUR) / rate + 120_000;
  let peak = 0;
  let archive = null;
  output('start', { rate, seed, expectedWallMinutes: (168 * 60) / rate });
  while (Date.now() < deadline) {
    const healthResponse = await read('/api/health');
    const health = await healthResponse.json();
    assert.equal(health.tickErrors, 0, 'Real-time tick failed');
    peak = Math.max(peak, health.players);
    const elapsed = ((await (await read('/api/dev/clock')).json()).nowMs - anchor) / HOUR;
    if (health.season.phase === 'break') {
      const r = await read('/api/seasons', agents[0]);
      assert(r.ok, 'The original login did not survive the break');
      const data = await r.json();
      archive = data.seasons.find((season) => season.number === 1 && season.reason === 'ended');
      if (archive) break;
    }
    for (const agent of agents)
      if (elapsed >= agent.next && elapsed < 166) await visit(agent, elapsed);
    const next = Math.min(
      168,
      ...agents.map((agent) => agent.next).filter((hour) => hour > elapsed),
    );
    await delay(Math.min(20_000, Math.max(750, ((next - elapsed) * HOUR) / rate)));
  }
  assert(archive, 'No completed season archive before the wall-clock deadline');
  const summary = agents.map(
    ({
      username,
      visits,
      orders,
      acceptedSettles,
      detours,
      rejects,
      starter,
      starterResult,
      collectionResult,
    }) => {
      const id = Object.keys(archive.names).find((id) => archive.names[id] === username);
      return {
        name: username,
        visits,
        orders,
        acceptedSettles,
        detours,
        rejects,
        starterDispatched: Boolean(starter),
        ...(starterResult ? { starterResult } : {}),
        ...(collectionResult ? { collectionResult } : {}),
        standing: archive.standings.find((row) => row.playerId === id),
      };
    },
  );
  output('finish', {
    rate,
    seed,
    peak,
    winner: archive.names[archive.standings[0]?.playerId],
    districtsHeld: archive.stats.districtsHeld,
    players: archive.stats.players,
    accounts: summary,
    tickErrors: 0,
  });
  if (throughRollover) {
    const closes = Date.now() + (24 * HOUR) / rate + 120_000;
    let next;
    while (Date.now() < closes) {
      const health = await (await read('/api/health')).json();
      assert.equal(health.tickErrors, 0, 'Tick failed in the season break');
      if (health.season.number === 2 && health.season.phase === 'running' && health.players >= 8) {
        next = health;
        break;
      }
      await delay(10_000);
    }
    assert(next, 'City did not roll over on the real clock');
    const homes = await Promise.all(
      agents.map(async (agent) => {
        const current = await view(agent);
        assert(current.season.startMs > anchor, 'Still receiving the old city');
        return Object.values(current.districts).filter((d) => d.relation === 'own').length;
      }),
    );
    assert(
      homes.every((count) => count === 1),
      'Old accounts did not get new homes',
    );
    output('rollover', {
      season: next.season.number,
      players: next.players,
      homes,
      tickErrors: next.tickErrors,
    });
  }
} finally {
  child.kill();
  await exited;
  rmSync(dir, { recursive: true, force: true });
}
