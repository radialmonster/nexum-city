// Run after npm run typecheck: node scripts/standby-pressure.mjs [seed-count] [--json]
// Controlled siege pressure, not a mixed-city or map-frequency estimate.
import assert from 'node:assert/strict';
import {
  addPlayer,
  balance,
  checkInvariants,
  createWorld,
  MS_PER_HOUR as HOUR,
  step,
  stripNewcomerPerks,
  toAtoms,
  travelMs,
} from '@nexum/sim';

const DEFENDER = 'defender';
const ATTACKER = 'attacker';
const STATION = 'd2_1';
const TARGET = 'd3_1';
const ATTACK_BASE = 'd0_0';
const ATTACK_METRES = 1_200;
const SIEGE_START = HOUR;
const END = SIEGE_START + 48 * HOUR;
const ROUTES = [
  { mode: 'van', metres: 4_800 },
  { mode: 'foot', metres: 4_800 },
  { mode: 'foot', metres: 14_400 },
  { mode: 'foot', metres: 28_800 },
];

function fixture(seed, guards, attackers, metres) {
  let state = createWorld(seed);
  state = addPlayer(state, {
    id: DEFENDER,
    districtId: STATION,
    crews: guards + 1,
    protectedHours: 0,
  });
  state = addPlayer(state, {
    id: ATTACKER,
    districtId: ATTACK_BASE,
    crews: attackers,
    protectedHours: 0,
    credits: 2_000,
  });
  stripNewcomerPerks(state, { jobs: true });
  // Keep the real city systems but control the only paths into the defended block.
  state.graph.edges = state.graph.edges.filter(
    ({ a, b }) => ![STATION, TARGET, ATTACK_BASE].some((id) => id === a || id === b),
  );
  state.graph.edges.push(
    { a: STATION, b: TARGET, lengthM: metres },
    { a: ATTACK_BASE, b: TARGET, lengthM: ATTACK_METRES },
  );
  for (const id of [STATION, TARGET, ATTACK_BASE]) {
    const d = state.districts[id];
    d.kind = 'docks';
    d.buildings = [];
    d.warehouse = { supplies: toAtoms(70), power: toAtoms(25), parts: 0, data: 0 };
    d.warehouseValue = {
      supplies: d.warehouse.supplies * balance.market.baseRefCents.supplies,
      power: d.warehouse.power * balance.market.baseRefCents.power,
      parts: 0,
      data: 0,
    };
  }
  const target = state.districts[TARGET];
  target.owner = DEFENDER;
  target.frontier = 'built';
  target.stance = 'hold';
  const [reserveCrew, ...guardsAtTarget] = state.districts[STATION].garrison;
  state.districts[STATION].garrison = [reserveCrew];
  target.garrison = guardsAtTarget;
  for (const id of guardsAtTarget) state.crews[id].loc = { at: TARGET };
  if (attackers === 3) {
    // The third attacker rides in an ordinarily purchased three-seat carrier.
    state.districts[ATTACK_BASE].buildings = [{ type: 'garage', level: 2 }];
    const buy = step(
      state,
      [
        {
          actorId: ATTACKER,
          order: { type: 'carrier.buy', districtId: ATTACK_BASE, kind: 'crewbus' },
        },
      ],
      state.nowMs,
    );
    assert.ok(buy.events.some((event) => event.kind === 'carrier.bought'));
    state = buy.state;
  }
  assert.deepEqual(checkInvariants(state), []);
  return {
    state,
    reserveCrew,
    attackCrew: [...state.districts[ATTACK_BASE].garrison],
    van: Object.values(state.carriers).find((c) => c.owner === DEFENDER && c.kind === 'van').id,
    attackCarrier: Object.values(state.carriers).find(
      (c) => c.owner === ATTACKER && c.kind === (attackers === 3 ? 'crewbus' : 'van'),
    ),
  };
}

function run(setup, route, reserve) {
  const { state, reserveCrew, attackCrew, van, attackCarrier } = setup;
  const inputs = [];
  if (reserve) {
    inputs.push({
      actorId: DEFENDER,
      order: {
        type: 'reserve.plan',
        target: TARGET,
        carrierId: route.mode === 'van' ? van : null,
        crewId: reserveCrew,
      },
    });
  }
  inputs.push({
    actorId: ATTACKER,
    atMs: SIEGE_START - travelMs(ATTACK_METRES, attackCarrier.kind),
    order: {
      type: 'siege',
      target: TARGET,
      carrierId: attackCarrier.id,
      crewIds: attackCrew,
    },
  });
  const result = step(state, inputs, END);
  const events = result.events.filter((e) => e.districts.includes(TARGET));
  assert.deepEqual(checkInvariants(result.state), []);
  assert.ok(!result.events.some((event) => event.kind === 'order.rejected'));
  assert.equal(events.find((event) => event.kind === 'siege.started')?.at, SIEGE_START);
  const captured = events.find((e) => e.kind === 'siege.captured');
  const broken = events.find((e) => e.kind === 'siege.broken');
  const sent = events.find((e) => e.kind === 'reserve.sent');
  let late = false;
  if (reserve) {
    assert.equal(sent?.at, SIEGE_START);
    assert.equal(sent.data.arriveMs, SIEGE_START + travelMs(route.metres, route.mode));
    const landed = events.find(
      (e) => e.kind === 'arrived' && e.data.movementId === sent.data.movementId,
    );
    assert.equal(landed?.at, sent.data.arriveMs);
    late = captured !== undefined && captured.at <= landed.at;
  } else {
    assert.equal(sent, undefined);
  }
  assert.equal(result.state.districts[TARGET].owner, captured ? ATTACKER : DEFENDER);
  return {
    captureHours: captured ? (captured.at - SIEGE_START) / HOUR : null,
    held: !captured && !!broken,
    open: !captured && !broken,
    fullRout: broken?.data.reason === 'routed',
    attackCrewsRouted: new Set(
      events.filter((e) => e.kind === 'combat.round').flatMap((e) => e.data.routed),
    ).size,
    late,
  };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const rounded = (n) => (n === null ? null : Math.round(n * 100) / 100);
const args = process.argv.slice(2);
const limit = Number(args.find((a) => a !== '--json') ?? 32);
assert.ok(Number.isInteger(limit) && limit > 0, 'Supply a positive seed count');
const rows = [];
for (const guards of [0, 1]) {
  for (const attackers of [1, 2, 3]) {
    for (const route of ROUTES) {
      const pairs = Array.from({ length: limit }, (_, i) => {
        const setup = fixture(i + 1, guards, attackers, route.metres);
        return [run(setup, route, false), run(setup, route, true)];
      });
      const count = (k, test) => pairs.filter((pair) => test(pair[k])).length;
      const bothLost = pairs.flatMap(([off, on]) =>
        off.captureHours === null || on.captureHours === null
          ? []
          : [on.captureHours - off.captureHours],
      );
      rows.push({
        guards,
        attackers,
        route: route.mode + ' ' + route.metres / 1000 + 'km',
        etaH: travelMs(route.metres, route.mode) / HOUR,
        heldOff: count(0, (r) => r.held),
        heldOn: count(1, (r) => r.held),
        lostOff: count(0, (r) => r.captureHours !== null),
        lostOn: count(1, (r) => r.captureHours !== null),
        openOff: count(0, (r) => r.open),
        openOn: count(1, (r) => r.open),
        saves: pairs.filter(([off, on]) => off.captureHours !== null && on.held).length,
        reversals: pairs.filter(([off, on]) => off.held && on.captureHours !== null).length,
        routOff: count(0, (r) => r.fullRout),
        routOn: count(1, (r) => r.fullRout),
        crewRoutsOff: pairs.reduce((total, [off]) => total + off.attackCrewsRouted, 0),
        crewRoutsOn: pairs.reduce((total, [, on]) => total + on.attackCrewsRouted, 0),
        owned12hOff: count(0, (r) => r.captureHours === null || r.captureHours > 12),
        owned12hOn: count(1, (r) => r.captureHours === null || r.captureHours > 12),
        owned24hOff: count(0, (r) => r.captureHours === null || r.captureHours > 24),
        owned24hOn: count(1, (r) => r.captureHours === null || r.captureHours > 24),
        late: count(1, (r) => r.late),
        bothLost: bothLost.length,
        delayH: rounded(median(bothLost)),
      });
    }
  }
}
const output = { seeds: limit, hoursAfterSiege: 48, matchedPairs: rows.length * limit, rows };
if (args.includes('--json')) console.log(JSON.stringify(output));
else {
  console.log(
    output.matchedPairs + ' matched pairs, ' + limit + ' seeds per case, 48 hours after siege',
  );
  console.table(
    rows.map((row) => ({
      guards: row.guards,
      attackers: row.attackers,
      route: row.route,
      etaH: row.etaH,
      'held off/on': row.heldOff + '/' + row.heldOn,
      'lost off/on': row.lostOff + '/' + row.lostOn,
      'routed off/on': row.routOff + '/' + row.routOn,
      'owned at 12h off/on': row.owned12hOff + '/' + row.owned12hOn,
      late: row.late,
      'median delay h': row.delayH,
    })),
  );
}
