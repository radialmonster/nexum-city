// Controlled combat comparisons, not estimates for completed multiplayer seasons.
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
  toUnits,
  travelMs,
  validateOrder,
} from '@nexum/sim';

const attacker = 'attack';
const defender = 'defend';
const origin = 'd2_1';
const target = 'd3_1';
const streetM = 1_200;
const begin = HOUR;
const limit = 36 * HOUR;
const outfits = [
  { name: 'none' },
  { name: 'breach1', breach: 1 },
  { name: 'breach2', breach: 2 },
  { name: 'bulwark1', bulwark: 1 },
  { name: 'bulwark2', bulwark: 2 },
  { name: 'both2', breach: 2, bulwark: 2 },
  { name: 'crewbus', bus: true },
];
const seeds = Number(process.argv[2] ?? 24);
assert(Number.isInteger(seeds) && seeds >= 1 && seeds <= 128, 'Pass a seed count of 1-128');
const trialLoss = Number(process.argv[3] ?? balance.siege.lossPercentPerRound);
assert(
  Number.isFinite(trialLoss) && trialLoss > 0 && trialLoss <= 8,
  'Trial loss must be above 0 and at most 8 percent',
);
// This process only constructs disposable worlds. It never changes source balance or a running city.
balance.siege.lossPercentPerRound = trialLoss;

function trial(seed, wall, stance, guards, outfit) {
  let state = addPlayer(createWorld(seed), {
    id: attacker,
    districtId: origin,
    crews: 2,
    protectedHours: 0,
    credits: 2_000,
  });
  state = addPlayer(state, {
    id: defender,
    districtId: target,
    crews: guards,
    protectedHours: 0,
    credits: 2_000,
  });
  stripNewcomerPerks(state, { jobs: true });
  state.districts[origin].warehouse.power = toAtoms(25);
  state.districts[origin].warehouseValue.power = toAtoms(25) * balance.market.baseRefCents.power;
  state.districts[origin].buildings = [
    { type: 'workshop', level: 2 },
    { type: 'garage', level: 2 },
  ];
  state.districts[target].buildings = [
    { type: 'workshop', level: 2 },
    ...(wall ? [{ type: 'walls', level: wall }] : []),
  ];
  state.districts[target].stance = stance;
  state.graph.edges = state.graph.edges.filter(
    ({ a, b }) => ![origin, target].includes(a) && ![origin, target].includes(b),
  );
  state.graph.edges.push({ a: origin, b: target, lengthM: streetM });
  const startCash = [state.players[attacker].credits, state.players[defender].credits];
  const send = (actorId, order) => {
    const input = { actorId, order };
    assert.deepEqual(validateOrder(state, input), { ok: true });
    state = step(state, [input], state.nowMs).state;
  };
  const equip = (actor, districtId, pattern, tier) => {
    if (!tier) return;
    const crewId = state.districts[districtId].garrison[0];
    for (let level = 1; level <= tier; level++)
      send(actor, { type: 'crew.equip', districtId, crewId, pattern, tier: level });
  };
  equip(attacker, origin, 'breach', outfit.breach);
  equip(defender, target, 'bulwark', outfit.bulwark);
  if (outfit.bus) {
    send(attacker, { type: 'carrier.buy', districtId: origin, kind: 'crewbus' });
    send(attacker, { type: 'recruit', districtId: origin });
  }
  const cost = startCash.map((cash, i) =>
    toUnits(cash - state.players[i === 0 ? attacker : defender].credits),
  );
  const carrier = Object.values(state.carriers).find(
    (c) => c.owner === attacker && c.kind === (outfit.bus ? 'crewbus' : 'van'),
  );
  assert(carrier);
  const launched = begin - travelMs(streetM, carrier.kind);
  state = step(state, [], launched).state;
  const order = {
    type: 'siege',
    crewIds: [...state.districts[origin].garrison],
    carrierId: carrier.id,
    target,
  };
  assert.equal(order.crewIds.length, outfit.bus ? 3 : 2);
  assert.deepEqual(validateOrder(state, { actorId: attacker, order }), { ok: true });
  const end = step(state, [{ actorId: attacker, order }], begin + limit);
  assert.deepEqual(checkInvariants(end.state), []);
  assert.equal(end.events.find((e) => e.kind === 'siege.started')?.at, begin);
  const captured = end.events.find(
    (e) => e.kind === 'siege.captured' && e.data.attacker === attacker,
  );
  const broken = end.events.find((e) => e.kind === 'siege.broken');
  return {
    won: Boolean(captured),
    hours: captured ? (captured.at - begin) / HOUR : null,
    rout: broken?.data.reason === 'routed',
    cost,
  };
}

const round = (n) => Math.round(100 * n) / 100;
for (const [wall, stance, guards] of [
  [0, 'hold', 1],
  [1, 'hold', 1],
  [2, 'hold', 1],
  [1, 'hold', 2],
  [2, 'hold', 2],
  [2, 'hold', 3],
  [1, 'pullback', 1],
]) {
  const results = outfits.map((outfit) => ({
    name: outfit.name,
    trials: Array.from({ length: seeds }, (_, i) => trial(i + 1, wall, stance, guards, outfit)),
  }));
  const base = results[0].trials;
  const summary = results.map(({ name, trials }) => {
    const wins = trials.filter((t) => t.won);
    const bothWon = trials.flatMap((t, i) =>
      t.won && base[i].won ? [base[i].hours - t.hours] : [],
    );
    return {
      name,
      won: wins.length,
      routs: trials.filter((t) => t.rout).length,
      cost: trials[0].cost,
      firstWins: trials.filter((t, i) => t.won && !base[i].won).length,
      newLosses: trials.filter((t, i) => !t.won && base[i].won).length,
      hoursWon: wins.length ? round(wins.reduce((n, t) => n + t.hours, 0) / wins.length) : null,
      hoursSavedPaired: bothWon.length
        ? round(bothWon.reduce((n, x) => n + x, 0) / bothWon.length)
        : null,
    };
  });
  console.log(JSON.stringify({ wall, stance, guards, seeds, trialLoss, summary }));
}
