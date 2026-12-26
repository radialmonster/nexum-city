// Read-only diagnostics for local bot/playtest saves. Build workspaces first.
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { standings, toUnits } from '@nexum/sim';

const [database, ...args] = process.argv.slice(2);
const watch = args.find((arg) => arg.startsWith('--watch-minutes='));
const watchMinutes = watch ? Number(watch.slice('--watch-minutes='.length)) : 0;
if (
  !database ||
  args.length !== (watch ? 1 : 0) ||
  (watch && !(watchMinutes > 0 && watchMinutes <= 360))
) {
  throw new Error(
    'Usage: node scripts/local-season-report.mjs PATH_TO_NEXUM.DB [--watch-minutes=1..360]',
  );
}

const round = (n) => Math.round(n * 100) / 100;
const HOUR = 3_600_000;

function bump(counts, key, amount = 1) {
  if (typeof key === 'string') counts[key] = (counts[key] ?? 0) + amount;
}

function report(db) {
  db.exec('BEGIN');
  try {
    const state = JSON.parse(
      db.prepare('SELECT state FROM snapshots ORDER BY id DESC LIMIT 1').get().state,
    );
    const bots = new Map(
      db
        .prepare('SELECT player_id, kind, name, created_ms FROM bots')
        .all()
        .map((bot) => [bot.player_id, bot]),
    );
    const archived = db
      .prepare(
        'SELECT number, ended_ms, reason, seed, standings, stats FROM seasons ORDER BY number DESC LIMIT 1',
      )
      .get();
    const snapshotMatchesArchive = archived?.ended_ms === state.season.endMs;
    const board = snapshotMatchesArchive ? JSON.parse(archived.standings) : standings(state);
    const botStats = new Map();
    for (const rank of board) {
      const profile = bots.get(rank.playerId);
      if (!profile) continue;
      const p = state.players[rank.playerId];
      botStats.set(rank.playerId, {
        name: profile.name,
        role: profile.kind,
        joinedHour: round((profile.created_ms - state.season.startMs) / HOUR),
        hoursToFirstExpansion: null,
        rank: rank.rank,
        points: round(rank.score),
        districts: rank.districts,
        credits: p ? round(toUnits(p.credits)) : null,
        orders: {},
        completed: {},
        buildings: {},
        purchased: {},
        equipmentCredits: {},
        tradedUnits: { bought: 0, sold: 0 },
        tradedGoods: { bought: {}, sold: {} },
      });
    }
    const eventEnd =
      snapshotMatchesArchive && archived.reason === 'ended'
        ? archived.ended_ms
        : Math.min(state.nowMs, state.season.endMs);
    const days = [];
    const firstExpansion = (id, at) => {
      const row = botStats.get(id);
      if (row?.hoursToFirstExpansion === null) {
        row.hoursToFirstExpansion = round((at - bots.get(id).created_ms) / HOUR);
      }
    };
    const events = db.prepare(
      'SELECT at_ms, json FROM events WHERE at_ms >= ? AND at_ms <= ? ORDER BY seq',
    );
    for (const { at_ms: at, json } of events.iterate(state.season.startMs, eventEnd)) {
      const { kind, actors, data } = JSON.parse(json);
      const actor = botStats.get(actors[0]);
      const index = Math.max(0, Math.ceil((at - state.season.startMs) / (24 * HOUR)) - 1);
      const day = (days[index] ??= { day: index + 1 });
      switch (kind) {
        case 'build.done':
          if (actor) {
            bump(actor.buildings, data.building);
            bump(day, 'buildings');
          }
          break;
        case 'carrier.bought':
          if (actor) {
            bump(actor.purchased, data.kind);
            bump(day, 'carrierBuys');
            bump(actor.equipmentCredits, 'carriers', data.credits);
          }
          break;
        case 'crew.equipped':
          if (actor) {
            bump(actor.purchased, `kit.${data.pattern}.${data.tier}`);
            bump(actor.equipmentCredits, 'kits', data.credits);
            bump(day, 'kitBuys');
          }
          break;
        case 'settle.done':
          if (actor) {
            bump(actor.completed, 'settlements');
            bump(day, 'settlements');
            firstExpansion(actors[0], at);
          }
          break;
        case 'settle.failed':
          if (actor) bump(actor.completed, 'settlementFailures');
          break;
        case 'job.done':
          if (actor) {
            bump(actor.completed, 'streetJobs');
            bump(day, 'streetJobs');
          }
          break;
        case 'contract.done': {
          const taker = botStats.get(data.taker);
          if (taker) {
            bump(taker.completed, 'contracts');
            bump(day, 'contracts');
          }
          break;
        }
        case 'arrived': {
          if (actor && data.movement === 'haul' && !data.recalled) bump(actor.completed, 'hauls');
          break;
        }
        case 'siege.captured': {
          const attacker = botStats.get(data.attacker);
          const defender = botStats.get(data.defender);
          if (attacker) {
            const kind = data.defender === 'neutral' ? 'neutralCaptures' : 'rivalCaptures';
            bump(attacker.completed, kind);
            bump(day, kind);
            firstExpansion(data.attacker, at);
          }
          if (defender) bump(defender.completed, 'lostDistricts');
          break;
        }
        case 'trade.filled': {
          const buyer = botStats.get(data.buyer);
          const seller = botStats.get(data.seller);
          if (buyer) {
            buyer.tradedUnits.bought += data.qty;
            bump(buyer.tradedGoods.bought, data.good, data.qty);
          }
          if (seller) {
            seller.tradedUnits.sold += data.qty;
            bump(seller.tradedGoods.sold, data.good, data.qty);
          }
          break;
        }
      }
    }
    const inputs = db.prepare(
      'SELECT actor_id, order_json FROM inputs WHERE at_ms >= ? AND at_ms <= ? ORDER BY seq',
    );
    for (const { actor_id: actor, order_json: json } of inputs.iterate(
      state.season.startMs,
      eventEnd,
    )) {
      const bot = botStats.get(actor);
      if (bot) bump(bot.orders, JSON.parse(json).type);
    }
    const summary = {
      gameHours: round((eventEnd - state.season.startMs) / HOUR),
      endMs: state.season.endMs,
      players: board.length,
      districtsHeld: board.reduce((n, row) => n + row.districts, 0),
      bots: [...botStats.values()],
      botDays: days.filter(Boolean),
      latestArchive: archived
        ? {
            number: archived.number,
            endMs: archived.ended_ms,
            reason: archived.reason,
            seed: archived.seed,
            stats: JSON.parse(archived.stats),
            leader:
              snapshotMatchesArchive && board[0]
                ? (botStats.get(board[0].playerId)?.name ?? null)
                : null,
          }
        : null,
    };
    return summary;
  } finally {
    db.exec('ROLLBACK');
  }
}

const db = new DatabaseSync(resolve(database), { readOnly: true, timeout: 1_000 });
try {
  const first = report(db);
  if (watch && first.latestArchive?.endMs !== first.endMs) {
    const expires = Date.now() + watchMinutes * 60_000;
    const previous = first.latestArchive?.number ?? 0;
    for (;;) {
      const wait = Math.min(30_000, expires - Date.now());
      if (wait <= 0) throw new Error('No new archive was recorded before the watch deadline.');
      await delay(wait);
      const result = report(db);
      if ((result.latestArchive?.number ?? 0) > previous) {
        console.log(JSON.stringify(result, null, 2));
        break;
      }
    }
  } else {
    console.log(JSON.stringify(first, null, 2));
  }
} finally {
  db.close();
}
