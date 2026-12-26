// Run after npm run typecheck. See docs/rewrite/sim-spec.md for usage.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  BOTS,
  balance,
  checkInvariants,
  fuelFor,
  haulFuelFor,
  hashState,
  shortestRoute,
  shortestRouteAvoiding,
  toAtoms,
  travelMs,
} from '@nexum/sim';
import { createApp } from '../apps/server/dist/app.js';
import { createGame } from '../apps/server/dist/game/index.js';
import { stateFromView } from '../apps/server/dist/game/bots/view.js';

const HOUR = 3_600_000;
const STEP = HOUR / 4;
const START = Date.UTC(2026, 10, 22, 23);
const ENTRY_HOURS = [6, 30, 54, 78, 102, 126];
const tempRoot = resolve(tmpdir());

function request(app, path, body, cookie) {
  const headers = cookie ? { cookie } : {};
  return body
    ? app.request(path, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    : app.request(path, { headers });
}

async function register(app, hour, slot = 0) {
  const response = await request(app, '/api/auth/register', {
    username: `test-entrant-${String(hour)}${slot > 0 ? `-${String(slot + 1)}` : ''}`,
    password: 'disposable-load-test',
  });
  if (!response.ok) return { error: (await response.json()).error };
  return { cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

async function readView(app, cookie) {
  const response = await request(app, '/api/me', undefined, cookie);
  if (!response.ok) throw new Error(`Could not read test player view (${String(response.status)})`);
  return (await response.json()).view;
}

async function trySettlement(
  app,
  cookie,
  homeId,
  { avoid = null, spread = false, fallback = false } = {},
) {
  const view = await readView(app, cookie);
  const ready = Object.values(view.crews).filter(
    (unit) => unit.owner === view.playerId && unit.readyAtMs <= view.nowMs && unit.loc.at,
  );
  if (homeId === null) {
    const usable = ready
      .map((unit) => view.districts[unit.loc.at])
      .filter((district) => district?.relation === 'own');
    if (usable.length === 0) return { blocked: 'no ready garrison' };
    const supplied = usable.find(
      (district) => district.warehouse.supplies >= toAtoms(balance.settle.supplies),
    );
    if (!supplied) return { blocked: 'insufficient_goods' };
    homeId = supplied.id;
  }
  const crew = ready.find((unit) => unit.loc.at === homeId);
  const van = Object.values(view.carriers).find(
    (unit) => unit.owner === view.playerId && unit.loc.at === homeId && unit.kind === 'van',
  );
  const plots = Object.values(view.districts)
    .filter((district) => district.open && !district.settling && district.id !== avoid)
    .map((district) => ({ id: district.id, route: shortestRoute(view.graph, homeId, district.id) }))
    .filter(({ route }) => route !== null)
    .sort((a, b) => a.route.lengthM - b.route.lengthM || a.id.localeCompare(b.id));
  const closest = plots[0];
  const alternatives =
    spread && closest
      ? plots
          .filter((candidate) => candidate.route.lengthM <= closest.route.lengthM + 900)
          .slice(0, 3)
      : [];
  const hash = [...view.playerId].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
  const plot = alternatives.length ? alternatives[hash % alternatives.length] : closest;
  if (!crew || !plot) return { blocked: !crew ? 'no crew at home' : 'no reachable open plot' };
  const power = view.districts[homeId].warehouse.power;
  const carrierKind = van?.kind ?? 'foot';
  const reserve = power - fuelFor(carrierKind, plot.route.lengthM);
  const backup = fallback
    ? plots
        .filter(({ id }) => id !== plot.id)
        .map(({ id }) => ({ id, route: shortestRoute(view.graph, plot.id, id) }))
        .filter(({ route }) => route !== null && fuelFor(carrierKind, route.lengthM) <= reserve)
        .sort((a, b) => a.route.lengthM - b.route.lengthM || a.id.localeCompare(b.id))[0]
    : undefined;
  const response = await request(
    app,
    '/api/orders',
    {
      order: {
        type: 'settle',
        carrierId: van?.id ?? null,
        crewIds: [crew.id],
        target: plot.id,
        ...(backup ? { fallbackTarget: backup.id } : {}),
      },
    },
    cookie,
  );
  return response.ok
    ? { target: plot.id, km: plot.route.lengthM / 1_000, ...(backup ? { backup: backup.id } : {}) }
    : { target: plot.id, blocked: (await response.json()).error };
}

function detourOffer(view, order, wantsReturn) {
  if (order.type !== 'haul') return null;
  const from = view.crews[order.crewIds[0]]?.loc.at;
  if (!from) return null;
  const visible = view.ambushes.filter((a) => a.owner !== view.playerId && a.untilMs > view.nowMs);
  if (visible.length === 0) return null;
  const fastest = shortestRoute(view.graph, from, order.to);
  if (
    !fastest ||
    !visible.some(({ edge: [a, b] }) =>
      fastest.route.some(
        (node, i, route) =>
          (node === a && route[i + 1] === b) || (node === b && route[i + 1] === a),
      ),
    )
  )
    return null;
  const alt = shortestRouteAvoiding(
    view.graph,
    from,
    order.to,
    visible.map((a) => a.edge),
  );
  if (!alt) return { blocked: 'no_clear_route' };
  const carrier = view.carriers[order.carrierId];
  const kind = carrier?.kind ?? 'foot';
  const time = travelMs(alt.lengthM, kind, carrier?.wear ?? 0);
  const contract = view.contracts[order.contractId];
  if (contract?.status === 'taken' && view.nowMs + time >= contract.dueMs)
    return { blocked: 'too_late' };
  const held = Object.values(view.districts).reduce(
    (sum, d) => sum + (d.relation === 'own' ? d.warehouse.power : 0),
    view.districts[from]?.relation === 'hub' ? (view.self.stash[from]?.power ?? 0) : 0,
  );
  if (held < toAtoms(order.cargo.power ?? 0) + haulFuelFor(kind, alt.lengthM, wantsReturn)) {
    return { blocked: 'no_fuel' };
  }
  return { addedM: alt.lengthM - fastest.lengthM };
}

async function takeEntrantTurn(app, entrant, autoReturn, avoidAmbushes) {
  const view = await readView(app, entrant.cookie);
  const orders = BOTS[entrant.strategy](stateFromView(view), view.playerId).slice(0, 8);
  for (const order of orders) {
    const wantsReturn =
      autoReturn &&
      order.type === 'haul' &&
      Boolean(order.contractId) &&
      view.districts[order.to]?.relation === 'hub' &&
      view.districts[view.crews[order.crewIds[0]]?.loc.at]?.relation === 'own';
    const offer = detourOffer(view, order, wantsReturn);
    if (offer) {
      entrant.detourOpportunities++;
      if ('blocked' in offer) {
        entrant.detourBlocked[offer.blocked] = (entrant.detourBlocked[offer.blocked] ?? 0) + 1;
      }
    }
    const detour = avoidAmbushes && offer && !('blocked' in offer);
    const proposal = detour ? { ...order, avoidAmbushes: true } : order;
    const accepted = () => {
      entrant.orders++;
      if (detour) {
        entrant.detourOrders++;
        entrant.detourAddedM += offer.addedM;
      }
    };
    if (wantsReturn) {
      const auto = await request(
        app,
        '/api/orders',
        { order: { ...proposal, returnHome: true } },
        entrant.cookie,
      );
      if (auto.ok) {
        entrant.autoReturnOrders++;
        accepted();
        continue;
      }
      if ((await auto.json()).error !== 'no_fuel') continue;
    }
    if ((await request(app, '/api/orders', { order: proposal }, entrant.cookie)).ok) accepted();
  }
}

async function considerStandby(app, entrant) {
  const view = await readView(app, entrant.cookie);
  const districts = Object.values(view.districts).filter((d) => d.relation === 'own');
  if (view.self.reserve || districts.length < 2) return;
  const pressure = (d) =>
    view.graph.edges.filter(({ a, b }) => {
      const id = a === d.id ? b : b === d.id ? a : '';
      const rival = view.districts[id];
      return (
        rival?.relation === 'visible' && rival.owner !== 'neutral' && rival.owner !== view.playerId
      );
    }).length;
  const threats = new Map(districts.map((d) => [d.id, pressure(d)]));
  const power = districts.reduce((sum, d) => sum + d.warehouse.power, 0);
  for (const target of [...districts].sort(
    (a, b) => threats.get(b.id) - threats.get(a.id) || a.id.localeCompare(b.id),
  )) {
    const danger = threats.get(target.id);
    if (!danger || target.siege || (target.protectedUntilMs ?? 0) > view.nowMs) continue;
    let best = null;
    for (const origin of districts) {
      if (origin.id === target.id || origin.siege || threats.get(origin.id) >= danger) continue;
      const ready = Object.values(view.crews).find(
        (crew) =>
          crew.owner === view.playerId && crew.loc.at === origin.id && crew.readyAtMs <= view.nowMs,
      );
      if (!ready) continue;
      const route = shortestRoute(view.graph, origin.id, target.id);
      if (!route) continue;
      const parked = Object.values(view.carriers).filter(
        (c) =>
          c.owner === view.playerId && c.loc.at === origin.id && !balance.carriers[c.kind].locked,
      );
      for (const carrier of [null, ...parked]) {
        const kind = carrier?.kind ?? 'foot';
        if (fuelFor(kind, route.lengthM) > power) continue;
        const duration = travelMs(route.lengthM, kind, carrier?.wear ?? 0);
        if (best === null || duration < best.duration)
          best = { duration, crewId: ready.id, carrierId: carrier?.id ?? null };
      }
    }
    if (!best) continue;
    entrant.standbyAttempts++;
    const plan = {
      type: 'reserve.plan',
      target: target.id,
      crewId: best.crewId,
      carrierId: best.carrierId,
    };
    const response = await request(app, '/api/orders', { order: plan }, entrant.cookie);
    if (response.ok) entrant.orders++;
    return;
  }
}

function raiderSummary(game) {
  const raiders = new Map(
    game.store
      .allBots()
      .filter((bot) => bot.kind === 'raider')
      .map((bot) => [
        bot.playerId,
        {
          name: bot.name,
          sieges: 0,
          ambushes: 0,
          neutralCaptures: 0,
          rivalCaptures: 0,
          firstCaptureHours: null,
          districts: 0,
        },
      ]),
  );
  for (const { actor_id: id, action } of game.db
    .prepare("SELECT actor_id, json_extract(order_json, '$.type') AS action FROM inputs")
    .iterate()) {
    const raider = raiders.get(id);
    if (!raider) continue;
    if (action === 'siege') raider.sieges++;
    if (action === 'raid') raider.ambushes++;
  }
  for (const district of Object.values(game.engine.current.districts)) {
    const raider = raiders.get(district.owner);
    if (raider) raider.districts++;
  }
  for (const { json } of game.db
    .prepare(
      "SELECT json FROM events WHERE json_extract(json,'$.kind') = 'siege.captured' ORDER BY seq",
    )
    .iterate()) {
    const event = JSON.parse(json);
    const raider = raiders.get(event.data.attacker);
    if (!raider) continue;
    if (event.data.defender === 'neutral') raider.neutralCaptures++;
    else raider.rivalCaptures++;
    raider.firstCaptureHours ??= Number(
      ((event.at - game.engine.current.season.startMs) / HOUR).toFixed(2),
    );
  }
  return [...raiders.values()];
}

function recordMerchant(event, merchants) {
  const { data } = event;
  const merchant = merchants.get(event.kind === 'contract.done' ? data.taker : event.actors[0]);
  if (!merchant) return;
  if (event.kind === 'carrier.bought' && data.kind === 'mule') merchant.mules++;
  if (event.kind === 'carrier.bought' && data.kind === 'runner') merchant.runners++;
  if (event.kind === 'build.done' && data.building === 'garage') merchant.garages++;
  if (event.kind === 'job.done') merchant.jobs++;
  if (event.kind === 'contract.done') merchant.contracts++;
  if (event.kind === 'arrived' && data.movement === 'haul' && data.recalled !== true) {
    if (data.spaceMade?.qty > 0) {
      merchant.roomDeliveries++;
      merchant.roomUnits += data.spaceMade.qty;
    }
    if (data.carrier === 'mule' && data.cargo > 0) {
      merchant.muleLoads++;
      merchant.muleUnits += data.cargo;
    }
    if (data.carrier === 'runner' && data.cargo > 0) merchant.runnerLoads++;
  }
}

async function run(
  seed,
  ramp,
  {
    checkinHours,
    restartHours,
    autoReturn,
    entrantsPerWave,
    retrySettlement,
    spreadPlots,
    fallbackSettlement,
    avoidAmbushes,
    standbyRelief,
  },
) {
  const dataDir = mkdtempSync(join(tempRoot, 'nexum-arrival-test-'));
  if (dirname(resolve(dataDir)) !== tempRoot) throw new Error('Unexpected test data path');
  let now = START;
  const settings = {
    dataDir,
    now: () => now,
    tickMs: 2_000,
    snapshotMs: HOUR,
    seed,
    cookieSecure: false,
    trustProxy: false,
    tickLogMinutes: 0,
    bots: { enabled: true, count: 6, min: 6, ...(ramp ? { arrivalCap: 24 } : {}) },
  };
  let game = createGame(settings);
  try {
    let app = createApp({ version: 'arrival-load-test', game });
    const newcomers = new Map();
    const merchants = new Map();
    const waves = [];
    const refused = [];
    const durations = [];
    const restarts = [];
    const purchases = [];
    let peakDistricts = 0;
    let priorTickErrors = 0;
    let priorBotOrders = 0;
    const result = {
      seed,
      ramp,
      activeEntrants: checkinHours !== null,
      checkinHours,
      autoReturn,
      entrantsPerWave,
      retrySettlement,
      spreadPlots,
      fallbackSettlement,
      avoidAmbushes,
      standbyRelief,
      waves,
      refused,
      restarts,
      invariantFailures: 0,
    };
    const observe = ({ events }) => {
      for (const { event } of events) {
        const entrant = newcomers.get(event.actors[0]);
        if (entrant && event.kind === 'settle.done') {
          entrant.settled = true;
          entrant.firstSettlementAt ??= event.at;
        }
        if (entrant && event.kind === 'settle.failed')
          entrant.settlementFailures.push(event.data.reason);
        if (
          entrant &&
          event.kind === 'arrived' &&
          typeof event.data.settlementRedirect === 'string'
        ) {
          entrant.redirect = event.data.settlementRedirect;
        }
        if (entrant && event.kind === 'player.joined' && event.data.reason === 'relocated') {
          entrant.relocations++;
        }
        if (entrant && event.kind === 'arrived' && event.data.autoReturn === 'finished') {
          entrant.autoReturnsFinished++;
        }
        if (
          entrant &&
          event.kind === 'arrived' &&
          event.data.movement === 'haul' &&
          event.data.avoidAmbushes &&
          !event.data.recalled
        ) {
          entrant.detoursFinished++;
        }
        if (entrant && event.kind === 'reserve.planned') entrant.standbyArmed++;
        if (entrant && event.kind === 'reserve.sent') {
          entrant.standbySent++;
          entrant.standbyTrips.add(event.data.movementId);
        }
        if (entrant && event.kind === 'reserve.missed') {
          const key = event.data.reason;
          entrant.standbyMissed[key] = (entrant.standbyMissed[key] ?? 0) + 1;
        }
        if (
          entrant &&
          event.kind === 'arrived' &&
          !event.data.recalled &&
          entrant.standbyTrips.delete(event.data.movementId)
        ) {
          entrant.standbyArrivals++;
        }
        if (event.kind === 'raid.hit') {
          const victim = newcomers.get(event.actors[1]);
          if (victim) victim.haulsHit++;
        }
        if (event.kind === 'siege.captured') {
          const victim = newcomers.get(event.data.defender);
          if (victim) victim.districtsLost++;
        }
        recordMerchant(event, merchants);
        if (event.kind === 'crew.equipped') {
          purchases.push({
            playerId: event.actors[0],
            hour: (event.at - START) / HOUR,
            pattern: event.data.pattern,
            tier: event.data.tier,
            credits: event.data.credits,
          });
        }
      }
    };
    game.engine.onTick(observe);
    for (let elapsed = 0; elapsed < 7 * 24 * HOUR; elapsed += STEP) {
      now = START + elapsed;
      const hour = elapsed / HOUR;
      const botWave = ramp && hour > 0 && hour % 12 === 0;
      const before = botWave ? game.store.allBots().length : 0;
      const began = performance.now();
      game.tickOnce();
      durations.push(performance.now() - began);
      if (elapsed === 0 || botWave) {
        for (const bot of game.store.allBots()) {
          if (bot.kind === 'merchant' && !merchants.has(bot.playerId)) {
            merchants.set(bot.playerId, {
              name: bot.name,
              garages: 0,
              mules: 0,
              runners: 0,
              jobs: 0,
              contracts: 0,
              muleLoads: 0,
              roomDeliveries: 0,
              roomUnits: 0,
              muleUnits: 0,
              runnerLoads: 0,
            });
          }
        }
      }
      const state = game.engine.current;
      peakDistricts = Math.max(peakDistricts, Object.keys(state.districts).length);
      if (botWave) {
        const added = game.store.allBots()[before];
        waves.push({ hour, ...(added ? { faction: added.name, role: added.kind } : {}) });
      }
      if (restartHours.has(hour)) {
        const oldHash = hashState(state);
        const oldCheckins = JSON.stringify(game.store.allBots());
        priorTickErrors += game.status().tickErrors;
        priorBotOrders += game.bots.stats.accepted;
        game.stop();
        const restoreStarted = performance.now();
        game = createGame(settings);
        app = createApp({ version: 'arrival-load-test', game });
        game.engine.onTick(observe);
        restarts.push({
          hour,
          restoredInMs: Number((performance.now() - restoreStarted).toFixed(2)),
          sameWorld: hashState(game.engine.current) === oldHash,
          sameSchedule: JSON.stringify(game.store.allBots()) === oldCheckins,
        });
      }
      if (ENTRY_HOURS.includes(hour)) {
        const waveSize = hour >= 120 ? 1 : entrantsPerWave;
        for (let slot = 0; slot < waveSize; slot++) {
          const entry = await register(app, hour, slot);
          if (entry.error) refused.push({ hour, slot, reason: entry.error });
          else {
            if (!entry.cookie) throw new Error('Missing test login cookie');
            const view = await readView(app, entry.cookie);
            const home = Object.values(view.districts).find(
              (district) => district.relation === 'own',
            );
            if (!home) throw new Error('Newcomer did not get a home district');
            const adjacentNeutral = view.graph.edges.filter(({ a, b }) => {
              const neighbor = a === home.id ? b : b === home.id ? a : null;
              return neighbor !== null && view.districts[neighbor]?.owner === 'neutral';
            }).length;
            newcomers.set(view.playerId, {
              hour,
              slot,
              home: home.id,
              adjacentNeutral,
              cookie: entry.cookie,
              strategy: newcomers.size % 2 === 0 ? 'turtle' : 'merchant',
              orders: 0,
              turns: 0,
              districtsLost: 0,
              relocations: 0,
              autoReturnOrders: 0,
              autoReturnsFinished: 0,
              detourOpportunities: 0,
              detourBlocked: {},
              detourOrders: 0,
              detoursFinished: 0,
              detourAddedM: 0,
              haulsHit: 0,
              standbyAttempts: 0,
              standbyArmed: 0,
              standbySent: 0,
              standbyMissed: {},
              standbyArrivals: 0,
              standbyTrips: new Set(),
              settlementFailures: [],
            });
          }
        }
      }
      for (const entrant of newcomers.values()) {
        if (hour === entrant.hour + STEP / HOUR) {
          entrant.firstOrder = await trySettlement(app, entrant.cookie, entrant.home, {
            spread: spreadPlots,
            fallback: fallbackSettlement,
          });
        } else if (
          checkinHours !== null &&
          hour > entrant.hour &&
          (hour - entrant.hour) % checkinHours === 0
        ) {
          entrant.turns++;
          if (
            retrySettlement &&
            !entrant.settled &&
            !entrant.retry &&
            entrant.settlementFailures.includes('taken')
          ) {
            entrant.retry = await trySettlement(app, entrant.cookie, null, {
              avoid: entrant.firstOrder?.target,
            });
            if (!entrant.retry.blocked) {
              entrant.orders++;
              continue;
            }
          }
          await takeEntrantTurn(app, entrant, autoReturn, avoidAmbushes);
          if (standbyRelief) await considerStandby(app, entrant);
        }
      }
      if ((elapsed + STEP) % (24 * HOUR) === 0) {
        result.invariantFailures += checkInvariants(game.engine.current).length;
      }
    }
    durations.sort((a, b) => a - b);
    const entrants = [...newcomers.values()];
    const botNames = new Map(game.store.allBots().map((bot) => [bot.playerId, bot.name]));
    return {
      ...result,
      joined: entrants.length,
      settled: entrants.filter((entry) => entry.settled).length,
      noAdjacentNeutral: entrants.filter((entry) => entry.adjacentNeutral === 0).length,
      entrantOrders: entrants.map(
        ({
          hour,
          slot,
          firstOrder,
          settled,
          firstSettlementAt,
          settlementFailures,
          retry,
          redirect,
        }) => ({
          hour,
          slot,
          ...firstOrder,
          settled: settled === true,
          firstSettleHours: firstSettlementAt
            ? Number(((firstSettlementAt - START) / HOUR - hour).toFixed(2))
            : null,
          settlementFailures,
          ...(retry ? { retry } : {}),
          ...(redirect ? { redirect } : {}),
        }),
      ),
      entrantHoldings: [...newcomers].map(([id, entrant]) => ({
        hour: entrant.hour,
        slot: entrant.slot,
        orders: entrant.orders,
        turns: entrant.turns,
        districtsLost: entrant.districtsLost,
        relocations: entrant.relocations,
        autoReturnOrders: entrant.autoReturnOrders,
        autoReturnsFinished: entrant.autoReturnsFinished,
        detourOpportunities: entrant.detourOpportunities,
        detourBlocked: entrant.detourBlocked,
        detourOrders: entrant.detourOrders,
        detoursFinished: entrant.detoursFinished,
        detourAddedM: entrant.detourAddedM,
        haulsHit: entrant.haulsHit,
        standbyAttempts: entrant.standbyAttempts,
        standbyArmed: entrant.standbyArmed,
        standbySent: entrant.standbySent,
        standbyMissed: entrant.standbyMissed,
        standbyArrivals: entrant.standbyArrivals,
        points: Math.round((game.engine.current.players[id]?.score ?? 0) / HOUR),
        districts: Object.values(game.engine.current.districts).filter((d) => d.owner === id)
          .length,
      })),
      players: game.status().players,
      peakDistricts,
      acceptedBotOrders: priorBotOrders + game.bots.stats.accepted,
      raiders: raiderSummary(game),
      merchants: [...merchants.values()],
      kitPurchases: purchases.map(({ playerId, ...purchase }) => ({
        faction: botNames.get(playerId) ?? 'test entrant',
        ...purchase,
      })),
      tickP95Ms: Number(durations[Math.floor(durations.length * 0.95)].toFixed(2)),
      tickErrors: priorTickErrors + game.status().tickErrors,
    };
  } finally {
    game.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const restartArg = args.find((arg) => arg.startsWith('--restart-hours='));
const restartHours = new Set(restartArg ? restartArg.split('=')[1].split(',').map(Number) : []);
if ([...restartHours].some((hour) => !Number.isInteger(hour) || hour <= 0 || hour >= 7 * 24)) {
  throw new Error('Restart hours must be whole game hours from 1 to 167');
}
const active = args.includes('--active-entrants');
const autoReturn = args.includes('--auto-return');
const retrySettlement = args.includes('--retry-settlement');
const spreadPlots = args.includes('--spread-plots');
const fallbackSettlement = args.includes('--fallback-settlement');
const avoidAmbushes = args.includes('--avoid-ambushes');
const standbyRelief = args.includes('--standby-relief');
if (autoReturn && !active) throw new Error('Use --auto-return with --active-entrants');
if (retrySettlement && !active) throw new Error('Use --retry-settlement with --active-entrants');
if (avoidAmbushes && !active) throw new Error('Use --avoid-ambushes with --active-entrants');
if (standbyRelief && !active) throw new Error('Use --standby-relief with --active-entrants');
const checkinArg = args.find((arg) => arg.startsWith('--checkin-hours='));
const entrantArg = args.find((arg) => arg.startsWith('--entrants-per-wave='));
const entrantsPerWave = Number(entrantArg?.split('=')[1] ?? 1);
if (!Number.isInteger(entrantsPerWave) || entrantsPerWave < 1 || entrantsPerWave > 6) {
  throw new Error('Use 1 to 6 test entrants per wave');
}
const checkinHours = active ? Number(checkinArg?.split('=')[1] ?? 6) : null;
if (
  checkinArg &&
  (!active || !Number.isInteger(checkinHours) || checkinHours <= 0 || checkinHours > 72)
) {
  throw new Error('Use --active-entrants with a check-in interval from 1 to 72 whole hours');
}
const values = args.filter(
  (arg) =>
    arg !== '--active-entrants' &&
    arg !== '--auto-return' &&
    arg !== '--retry-settlement' &&
    arg !== '--spread-plots' &&
    arg !== '--fallback-settlement' &&
    arg !== '--avoid-ambushes' &&
    arg !== '--standby-relief' &&
    arg !== restartArg &&
    arg !== checkinArg &&
    arg !== entrantArg,
);
const seeds = values.length > 0 ? values.map(Number) : [20261122, 11, 42];
if (seeds.some((seed) => !Number.isSafeInteger(seed))) throw new Error('Seeds must be integers');
for (const seed of seeds) {
  for (const ramp of [false, true]) {
    const result = await run(seed, ramp, {
      checkinHours,
      restartHours,
      autoReturn,
      entrantsPerWave,
      retrySettlement,
      spreadPlots,
      fallbackSettlement,
      avoidAmbushes,
      standbyRelief,
    });
    console.log(JSON.stringify(result));
    if (
      result.tickErrors ||
      result.invariantFailures ||
      result.restarts.some((restart) => !restart.sameWorld || !restart.sameSchedule)
    )
      process.exitCode = 1;
  }
}
