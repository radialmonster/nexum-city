import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadConfig } from '../../config.js';
import { createGame } from '../index.js';

const HOUR = 3_600_000;

it('only enables staggered arrivals through the local fast-forward app config', () => {
  expect(loadConfig({ DEV_BOT_ARRIVAL_CAP: '12' }).devBotArrivalCap).toBeUndefined();
  expect(loadConfig({ DEV_SEED: 'true', DEV_BOT_ARRIVAL_CAP: '12' }).devBotArrivalCap).toBe(12);
  expect(
    loadConfig({ DEV_SEED: 'true', DEV_BOT_ARRIVAL_CAP: '3' }).devBotArrivalCap,
  ).toBeUndefined();
});

it('keeps incumbents and adds one bot each twelve game hours, up to the cap, across restarts', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexum-arrivals-'));
  const start = Date.UTC(2026, 10, 22, 12);
  let now = start;
  const open = () =>
    createGame({
      dataDir,
      now: () => now,
      tickMs: 2_000,
      snapshotMs: 300_000,
      seed: 12,
      cookieSecure: false,
      trustProxy: false,
      bots: { enabled: true, count: 2, min: 0, arrivalCap: 4 },
    });
  let game = open();
  const tick = (elapsed: number) => {
    now = start + elapsed;
    game.tickOnce();
    return game.bots?.active() ?? [];
  };
  try {
    const startingBots = tick(0).map((bot) => bot.playerId);
    expect(startingBots).toHaveLength(2);
    const human = game.engine.createPlayer((id) =>
      game.store.insertAccount('human', 'hash', id, now),
    );
    expect(human.ok).toBe(true);
    expect(tick(12 * HOUR - 1).map((bot) => bot.playerId)).toEqual(startingBots);
    const third = tick(12 * HOUR);
    expect(third).toHaveLength(3);
    expect(new Set(third.map((bot) => bot.kind)).size).toBe(3);
    game.stop();
    game = open();
    expect(tick(12 * HOUR).map((bot) => bot.playerId)).toEqual(third.map((bot) => bot.playerId));
    expect(tick(24 * HOUR - 1)).toHaveLength(3);
    game.stop();
    now = start + 36 * HOUR;
    game = open();
    const fourth = game.bots?.active().at(-1);
    expect(fourth?.createdMs).toBe(start + 24 * HOUR);
    expect(fourth?.checkins).toBeGreaterThan(0);
    expect(tick(36 * HOUR)).toHaveLength(4);
    expect(tick(7 * 24 * HOUR)).toHaveLength(2);
    expect(tick(7 * 24 * HOUR + 12 * HOUR)).toHaveLength(3);
    expect(game.status().tickErrors).toBe(0);
  } finally {
    game.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
