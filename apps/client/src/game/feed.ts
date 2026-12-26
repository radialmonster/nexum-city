import {
  autoSaleReportSchema,
  deliverySpaceReportSchema,
  hubCollectionReportSchema,
  errorCodeSchema,
  scoutIntelSchema,
  type FeedItem,
  type PlayerView,
} from '@nexum/contracts';
import type { Tone } from '../ui';
import { contractIdOf, describeContract } from './contractFeed';
import {
  buildingLabel,
  carrierKindLabel,
  carrierLabel,
  crewLabel,
  streetEnds,
  whoIs,
  type CrewNames,
} from './derive';
import { kitName } from './kitName';
import { fortifications } from './scoutIntel';
import { credits } from './market';
import { messageFor } from './messages';
import { spottingTower } from './towers';

/** One line of the Recent Activity feed. */
export interface FeedEntry {
  readonly seq: number;
  readonly at: number;
  /** Upper-case kind word, as in the mockup: THREAT, SIEGE, DELIVERY, MARKET, CITY GROWS, ... */
  readonly kind: string;
  readonly glyph: string;
  readonly tone: Tone;
  readonly text: string;
  /** The district to fly the map to when the entry is clicked. */
  readonly districtId: string | null;
  /** A spotted ambush's id: the card offers Break it up while it is still in sight. */
  readonly ambushId?: string;
  /** The sim event kind, so the column can open a battle report for siege events. */
  readonly eventKind: string;
  /** A running siege: rounds fought so far and the latest strengths. */
  readonly siege?: {
    readonly rounds: number;
    readonly attackerStrength: number;
    readonly defenderStrength: number;
  };
}

type Data = FeedItem['event']['data'];

/** Personal district changes in the loaded feed, including events outside the display limit. */
export function territoryChanges(feed: readonly FeedItem[], playerId: string, since: number) {
  let settled = 0;
  let captured = 0;
  let lost = 0;
  if (since > 0) {
    for (const { event } of feed) {
      if (event.at <= since) continue;
      if (event.kind === 'settle.done' && event.data['owner'] === playerId) settled += 1;
      if (event.kind === 'siege.captured') {
        if (event.data['attacker'] === playerId) captured += 1;
        if (event.data['defender'] === playerId) lost += 1;
      }
    }
  }
  return { settled, captured, lost };
}

/** Personal operations in the loaded feed. These categories can overlap, so there is no total. */
export function operationChanges(feed: readonly FeedItem[], playerId: string, since: number) {
  const counts = { builds: 0, jobs: 0, hauls: 0, contracts: 0, convoyHits: 0 };
  if (since <= 0) return counts;
  for (const { event } of feed) {
    if (event.at <= since) continue;
    switch (event.kind) {
      case 'build.done':
        if (event.actors[0] === playerId) counts.builds += 1;
        break;
      case 'job.done':
        if (event.actors[0] === playerId) counts.jobs += 1;
        break;
      case 'arrived':
        if (
          event.actors[0] === playerId &&
          movementKindOf(event.data) === 'haul' &&
          event.data['recalled'] !== true
        )
          counts.hauls += 1;
        break;
      case 'contract.done':
        if (event.data['taker'] === playerId && event.actors.includes(playerId))
          counts.contracts += 1;
        break;
      case 'raid.hit':
        if (event.actors[1] === playerId) counts.convoyHits += 1;
        break;
    }
  }
  return counts;
}

/** Older arrival events may carry a movement object instead of its kind. */
function movementKindOf(data: Data) {
  const movement = data['movement'];
  return typeof movement === 'string'
    ? movement
    : movement && typeof movement === 'object' && !Array.isArray(movement)
      ? movement['kind']
      : undefined;
}

const str = (d: Data, k: string): string | undefined => {
  const v = d[k];
  return typeof v === 'string' ? v : undefined;
};
/** ", losing N power an hour" for a full warehouse whose event says the loss rate. */
export function fullLoss(d: Data): string {
  const perHour = num(d, 'perHour');
  return perHour !== undefined && perHour > 0
    ? `, losing ${formatUnits(perHour)} ${str(d, 'good') ?? 'goods'} an hour`
    : ' and wasting output';
}
const num = (d: Data, k: string): number | undefined => {
  const v = d[k];
  return typeof v === 'number' ? v : undefined;
};

/** A goods-in-units record from event data, as "12 parts, 3 power", or null when it is empty. */
export function goodsText(d: Data, k: string): string | null {
  const v = d[k];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const parts: string[] = [];
  for (const g of ['parts', 'power', 'data', 'supplies']) {
    const n = v[g];
    if (typeof n === 'number' && n > 0) parts.push(`${formatUnits(n)} ${g}`);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

/** Whole units with thousands separators and no decimals below one. */
export function formatUnits(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/**
 * Turns a sim event into a feed line, or `null` for events a player does not need to read
 * (siege progress ticks, score ticks). Combat rounds are folded into the siege entry by
 * `feedEntries`.
 */
export function describeEvent(
  item: FeedItem,
  view: PlayerView,
  names: CrewNames = {},
): FeedEntry | null {
  const { event } = item;
  const d = event.data;
  const me = view.playerId;
  const placeId = event.districts[0] ?? null;
  const name = (id: string | null | undefined): string => {
    if (!id) return 'the city';
    return view.districts[id]?.name ?? id;
  };
  const streetName = (a: string | null | undefined, b: string | null | undefined): string =>
    a && b ? `between ${streetEnds(name(a), name(b))}` : 'on a street';
  const who = (id: string | undefined): string => (id ? whoIs(names, me, id) : 'Someone');
  const base = { seq: item.seq, at: event.at, districtId: placeId, eventKind: event.kind };

  switch (event.kind) {
    case 'reserve.planned':
    case 'reserve.cancelled':
    case 'reserve.sent':
    case 'reserve.missed': {
      if (!event.actors.includes(me)) return null;
      const crew = crewLabel(view, str(d, 'crewId') ?? '');
      const station = name(str(d, 'from'));
      const destination = name(placeId);
      const why = errorCodeSchema.safeParse(d['reason']);
      const text =
        event.kind === 'reserve.planned'
          ? `${crew} at ${station} is on standby for a siege at ${destination}.`
          : event.kind === 'reserve.cancelled'
            ? `Standby relief for ${destination} was cancelled.`
            : event.kind === 'reserve.sent'
              ? `${crew} left ${station} to reinforce ${destination} as planned.`
              : `Standby relief for ${destination} did not leave. ${why.success ? messageFor(why.data) : 'The crew or trip was not available.'}`;
      return {
        ...base,
        kind: 'STANDBY RELIEF',
        glyph: '+',
        tone: event.kind === 'reserve.missed' ? 'warn' : 'accent',
        text,
      };
    }
    case 'siege.started': {
      const attacker = str(d, 'attacker');
      const defender = str(d, 'defender');
      if (defender === me) {
        return {
          ...base,
          kind: 'THREAT',
          glyph: '!',
          tone: 'danger',
          text: `${who(attacker)} started a siege on ${name(placeId)}.`,
        };
      }
      return {
        ...base,
        kind: 'SIEGE',
        glyph: 'x',
        tone: attacker === me ? 'accent' : 'news',
        text:
          attacker === me
            ? `Your crews began the siege of ${name(placeId)}.`
            : `${who(attacker)} is besieging ${name(placeId)}.`,
      };
    }
    case 'siege.captured': {
      const attacker = str(d, 'attacker');
      const defender = str(d, 'defender');
      if (attacker === me) {
        return {
          ...base,
          kind: 'SIEGE',
          glyph: 'x',
          tone: 'ok',
          text: `You captured ${name(placeId)}.`,
        };
      }
      return {
        ...base,
        kind: defender === me ? 'THREAT' : 'SIEGE',
        glyph: defender === me ? '!' : 'x',
        tone: defender === me ? 'danger' : 'news',
        text: `${who(attacker)} captured ${name(placeId)}.`,
      };
    }
    case 'siege.broken': {
      const attacker = str(d, 'attacker');
      const mineDefence = str(d, 'defender') === me;
      if (attacker === me && str(d, 'reason') === 'routed') {
        const defence = num(d, 'defence');
        const guard = str(d, 'defender') === 'neutral';
        return {
          ...base,
          kind: 'SIEGE',
          glyph: 'x',
          tone: 'warn',
          text: `Your crew was worn down by ${guard ? 'the neutral guard' : 'the defenders'}${defence === undefined ? '' : ` (defence ${String(Math.round(defence))})`} and pulled back at ${name(placeId)}.${guard ? ' Send two crews to take a neutral plot.' : ' Send more strength.'}`,
        };
      }
      return {
        ...base,
        kind: 'SIEGE',
        glyph: 'x',
        tone: attacker === me ? 'warn' : mineDefence ? 'ok' : 'news',
        text:
          attacker === me
            ? `Your siege of ${name(placeId)} ended without a capture.`
            : mineDefence
              ? `The siege on ${name(placeId)} was broken.`
              : `A siege of ${name(placeId)} ended.`,
      };
    }
    case 'raid.spotted': {
      // an enemy ambush inside one of your towers' reach (the sim tells only the tower owner)
      const a = event.districts[0];
      const b = event.districts[1];
      const until = num(d, 'untilMs');
      const tower = a && b ? spottingTower(view, a, b) : null;
      return {
        ...base,
        kind: 'WATCHTOWER',
        glyph: '!',
        tone: 'warn',
        ...(str(d, 'movementId') ? { ambushId: str(d, 'movementId') as string } : {}),
        text: `Your watchtower${tower ? ` at ${name(tower.districtId)}` : ''} spotted an ambush ${streetName(a, b)}${until === undefined ? '' : `, until ${clockOf(until)}`}.`,
      };
    }
    // worn and repaired carriers are shown on the carrier itself, not as feed cards
    case 'carrier.worn':
    case 'carrier.repaired':
      return null;
    case 'raid.set': {
      const street = streetName(placeId, event.districts[1]);
      return {
        ...base,
        kind: 'AMBUSH',
        glyph: '!',
        tone: 'accent',
        text: `Your crews are waiting in ambush ${street}.`,
      };
    }
    case 'raid.hit': {
      const street = streetName(placeId, event.districts[1]);
      const raider = event.actors[0];
      const victim = event.actors[1];
      const stolen = goodsText(d, 'stolen') ?? 'nothing';
      if (victim === me) {
        return {
          ...base,
          kind: 'RAID',
          glyph: '!',
          tone: 'danger',
          text: `Raiders hit your haul ${street}: lost ${stolen}.`,
        };
      }
      return {
        ...base,
        kind: 'RAID',
        glyph: '!',
        tone: raider === me ? 'ok' : 'news',
        text:
          raider === me
            ? `Your ambush ${street} stole ${stolen}.`
            : `${who(raider)} raided ${who(victim)}'s haul ${street}.`,
      };
    }
    case 'raid.repelled': {
      const street = streetName(placeId, event.districts[1]);
      const raider = event.actors[0];
      const victim = event.actors[1];
      return {
        ...base,
        kind: 'RAID',
        glyph: 'x',
        tone: raider === me ? 'warn' : victim === me ? 'ok' : 'news',
        text:
          raider === me
            ? `Your ambush ${street} was beaten off by an escort.`
            : victim === me
              ? `Your escort beat off raiders ${street}.`
              : `${who(victim)}'s escort beat off ${who(raider)} ${street}.`,
      };
    }
    case 'raid.evaded': {
      const street = streetName(placeId, event.districts[1]);
      const raider = event.actors[0];
      const victim = event.actors[1];
      return {
        ...base,
        kind: 'RAID',
        glyph: '>',
        tone: raider === me ? 'warn' : victim === me ? 'ok' : 'news',
        text:
          victim === me
            ? `Your Runner slipped past an ambush ${street}.`
            : raider === me
              ? `A Runner slipped past your ambush ${street}.`
              : `${who(victim)}'s Runner slipped past ${who(raider)}'s ambush ${street}.`,
      };
    }
    case 'crew.equipped': {
      const crewId = str(d, 'crewId');
      const pattern = str(d, 'pattern');
      const tier = num(d, 'tier');
      if (
        event.actors[0] !== me ||
        !crewId ||
        (pattern !== 'breach' && pattern !== 'bulwark') ||
        (tier !== 1 && tier !== 2)
      )
        return null;
      const price = num(d, 'credits');
      return {
        ...base,
        kind: 'CREW KIT',
        glyph: '+',
        tone: 'accentAlt',
        text: `${crewLabel(view, crewId)} equipped ${kitName({ pattern, tier })}${price !== undefined ? ` for ${formatUnits(price)} cr` : ''}.`,
      };
    }
    case 'carrier.bought': {
      if (event.actors[0] !== me) return null;
      const kind = str(d, 'kind') ?? 'runner';
      return {
        ...base,
        kind: 'FLEET',
        glyph: '+',
        tone: 'accentAlt',
        text: `You bought a ${carrierKindLabel(kind)}${placeId ? ` at ${name(placeId)}` : ''}.`,
      };
    }
    case 'ambush.cleared':
    case 'ambush.held': {
      const street = streetName(placeId, event.districts[1]);
      const cleared = event.kind === 'ambush.cleared';
      if (event.actors[0] === me) {
        return {
          ...base,
          kind: 'BREAK IT UP',
          glyph: cleared ? '+' : '!',
          tone: cleared ? 'ok' : 'warn',
          text: cleared
            ? `Your crew broke up the ambush ${street}.`
            : `The ambush ${street} held; your crew is walking home hurt.`,
        };
      }
      const clearer = event.actors[0];
      return {
        ...base,
        kind: 'AMBUSH',
        glyph: cleared ? '!' : '+',
        tone: cleared ? 'danger' : 'ok',
        text: cleared
          ? `Your ambush ${street} was broken up by ${who(clearer)}.`
          : `Your ambush ${street} held against ${who(clearer)}'s crew.`,
      };
    }
    case 'ambush.gone':
      return {
        ...base,
        kind: 'BREAK IT UP',
        glyph: '?',
        tone: 'news',
        text: `The ambush ${streetName(placeId, event.districts[1])} was already gone; your crew is walking home.`,
      };
    case 'raid.ended': {
      const street = streetName(placeId, event.districts[1]);
      const loot = goodsText(d, 'loot');
      const reason = str(d, 'reason');
      const why =
        reason === 'recalled'
          ? 'called off'
          : reason === 'repelled'
            ? 'beaten off'
            : reason === 'full'
              ? 'ended with full hands'
              : 'ran out of time';
      return {
        ...base,
        kind: 'AMBUSH',
        glyph: '!',
        tone: loot ? 'ok' : 'warn',
        text: `Your ambush ${street} ${why}${loot ? `, carrying home ${loot}` : ' with no loot'}.`,
      };
    }
    case 'arrived': {
      const pickup = event.actors.includes(me)
        ? hubCollectionReportSchema.safeParse(d['hubCollection'])
        : null;
      if (pickup?.success) {
        const report = pickup.data;
        const text =
          report.status === 'origin_lost'
            ? `Your pickup stayed at ${name(placeId)} because ${name(report.home)} is no longer yours. No goods were taken.`
            : report.status === 'empty'
              ? `No whole ${report.good} remained in the stash at ${name(placeId)}. The crew is returning empty.`
              : `Picked up ${report.qty < report.wanted ? `${formatUnits(report.qty)} of ${formatUnits(report.wanted)}` : formatUnits(report.qty)} ${report.good} at ${name(placeId)}. Returning to ${name(report.home)}.`;
        return {
          ...base,
          kind: 'PICKUP',
          glyph: '>',
          tone: report.status === 'collected' && report.qty === report.wanted ? 'ok' : 'warn',
          text,
        };
      }
      const recovery = str(d, 'recovery');
      const recoveredCarrier = str(d, 'recoveryCarrierId');
      if (recovery && recoveredCarrier && event.actors.includes(me)) {
        const vehicle = carrierLabel(view, recoveredCarrier);
        const destination = str(d, 'recoveryTo');
        const walking = destination ? ` Your crew is walking to ${name(destination)}.` : '';
        const text =
          recovery === 'picked_up'
            ? `Your crew picked up ${vehicle}. ${destination ? `They are driving back to ${name(destination)}.` : 'They are driving back.'}`
            : recovery === 'missed'
              ? `${vehicle} wasn't there when your crew arrived.${walking}`
              : recovery === 'origin_lost'
                ? `Your pickup was called off because its dispatch district changed hands.${walking}`
                : recovery === 'finished'
                  ? `The pickup trip ended at ${name(destination ?? placeId)}.`
                  : null;
        if (text)
          return {
            ...base,
            districtId: destination ?? placeId,
            kind: 'PICKUP',
            glyph: '>',
            tone: recovery === 'missed' || recovery === 'origin_lost' ? 'warn' : 'ok',
            text,
          };
      }
      const backup = str(d, 'settlementRedirect');
      if (backup && event.actors.includes(me)) {
        return {
          ...base,
          districtId: backup,
          kind: 'SETTLE',
          glyph: '+',
          tone: 'accent',
          text: `${name(placeId)} was taken. Your crews kept their supplies and are heading to the backup plot at ${name(backup)}.`,
        };
      }
      const kind = movementKindOf(d);
      const recalled = d['recalled'] === true;
      const word = recalled
        ? 'Crews came back to'
        : kind === 'haul'
          ? 'Delivery arrived at'
          : kind === 'siege'
            ? 'Siege crews reached'
            : kind === 'scout'
              ? 'Scouts reached'
              : 'Crews arrived at';
      const automatic = str(d, 'autoReturn');
      const original = name(str(d, 'autoReturnTo'));
      const scout =
        kind === 'scout' && !recalled && event.actors.includes(me)
          ? scoutIntelSchema.safeParse(d['scoutIntel'])
          : null;
      const sale =
        !recalled && event.actors.includes(me)
          ? autoSaleReportSchema.safeParse(d['autoSale'])
          : null;
      const result = sale?.success ? sale.data : null;
      const space =
        !recalled && event.actors.includes(me)
          ? deliverySpaceReportSchema.safeParse(d['spaceMade'])
          : null;
      const spaceText = space?.success
        ? ` Discarded ${space.data.qty.toLocaleString('en-US', { maximumFractionDigits: 5 })} ${space.data.good} to make room.`
        : '';
      const saleText =
        result?.status === 'placed'
          ? result.remaining === 0
            ? ` Sold ${String(result.qty)} ${result.good} at or above ${credits(result.minPrice)} cr each.`
            : ` Listed ${String(result.qty)} ${result.good} at ${credits(result.minPrice)} cr minimum. ${String(result.remaining)} ${result.remaining === 1 ? 'remains' : 'remain'} on the book.`
          : result?.status === 'skipped'
            ? result.reason === 'no_whole_goods'
              ? ` No whole units of ${result.good} arrived to list.`
              : result.reason === 'too_many_orders'
                ? ' Sale skipped because you reached the open order limit. The goods are in your hub stash.'
                : ' No sale was posted. The surviving goods are in your hub stash.'
            : '';
      const text =
        automatic === 'finished'
          ? `Your crews returned empty to ${name(placeId)}.`
          : `${word} ${name(placeId)}.${
              automatic === 'started'
                ? ` Crews are heading back empty to ${original}.`
                : automatic === 'skipped'
                  ? ` The crews stayed at the hub because ${original} is no longer yours.`
                  : ''
            }`;
      return {
        ...base,
        kind: scout?.success ? 'SCOUT REPORT' : 'DELIVERY',
        glyph: scout?.success ? '?' : '>',
        tone: result?.status === 'skipped' ? 'warn' : 'ok',
        text: scout?.success
          ? `${text} The arrival report recorded ${fortifications(scout.data)}.`
          : `${text}${saleText}${spaceText}`,
      };
    }
    case 'job.done': {
      const kind = str(d, 'job') ?? 'courier';
      const credits = num(d, 'credits') ?? 0;
      const parts = num(d, 'parts') ?? 0;
      const pay = [
        credits > 0 ? `${formatUnits(credits)} credits` : null,
        parts > 0 ? `${formatUnits(parts)} parts` : null,
      ].filter((x) => x !== null);
      const found = num(d, 'found') ?? 0;
      const what =
        kind === 'courier'
          ? 'Courier run done'
          : kind === 'salvage'
            ? 'Salvage done'
            : found > 0
              ? `Patrol done: ${String(found)} ambush${found === 1 ? '' : 'es'} revealed`
              : 'Patrol done: no ambushes found';
      return {
        ...base,
        kind: 'JOB',
        glyph: '$',
        tone: 'ok',
        text: `${what} from ${name(placeId)}${pay.length > 0 ? `. Paid ${pay.join(' and ')}` : ''}.`,
      };
    }
    case 'job.failed': {
      const sent = num(d, 'sent') ?? 0;
      const back = num(d, 'returned') ?? 0;
      return {
        ...base,
        kind: 'JOB',
        glyph: '!',
        tone: 'warn',
        text: `Courier run from ${name(placeId)} was raided: ${formatUnits(back)} of ${formatUnits(sent)} came home. No pay.`,
      };
    }
    case 'rush.ended':
      return {
        ...base,
        kind: 'NEWCOMER',
        glyph: '+',
        tone: 'special',
        text: 'Your newcomer rush is over: builds and settling run at normal speed now.',
      };
    case 'build.done': {
      const building = str(d, 'building') ?? 'building';
      const level = num(d, 'level');
      return {
        ...base,
        kind: 'BUILD',
        glyph: '+',
        tone: 'accentAlt',
        text: `${buildingLabel(building)}${level === undefined ? '' : ` level ${String(level)}`} finished in ${name(placeId)}.`,
      };
    }
    case 'trade.filled': {
      const good = str(d, 'good') ?? 'goods';
      const qty = num(d, 'qty') ?? 0;
      const price = (num(d, 'price') ?? 0) / 100;
      const buyer = str(d, 'buyer');
      const side = buyer === me ? 'Bought' : str(d, 'seller') === me ? 'Sold' : 'Traded';
      return {
        ...base,
        kind: 'MARKET',
        glyph: '$',
        tone: 'news',
        text: `${side} ${formatUnits(qty)} ${good} at ${price.toFixed(2)} each in ${name(placeId)}.`,
      };
    }
    case 'market.shortage': {
      const good = str(d, 'good') ?? 'goods';
      const hours = num(d, 'hours');
      const pct = num(d, 'refPercent') ?? 40;
      const span = hours === undefined ? '' : ` for ${String(hours)}h`;
      return {
        ...base,
        kind: 'SHORTAGE',
        glyph: '!',
        tone: 'warn',
        text: `${name(placeId)} is short of ${good}: prices +${String(pct)}%${span}. Sell ${good} there.`,
      };
    }
    case 'market.shortage.ended': {
      const good = str(d, 'good') ?? 'goods';
      return {
        ...base,
        kind: 'SHORTAGE',
        glyph: '.',
        tone: 'news',
        text: `${name(placeId)} is no longer short of ${good}. Prices are back to normal.`,
      };
    }
    case 'frontier.opened': {
      const plot = placeId ? view.districts[placeId] : undefined;
      const kind = str(d, 'kind') ?? plot?.kind;
      return {
        ...base,
        kind: 'CITY GROWS',
        glyph: '#',
        tone: 'special',
        text: `A new plot opened on the frontier: ${placeId ? name(placeId) : (kind ?? 'unknown')}.`,
      };
    }
    case 'production.wasted': {
      if (d['ongoing'] === true) {
        return {
          ...base,
          kind: 'FULL',
          glyph: '!',
          tone: 'warn',
          text: `${name(placeId)} is full${fullLoss(d)}.`,
        };
      }
      const amount = num(d, 'amount') ?? 0;
      if (amount <= 0) return null;
      return {
        ...base,
        kind: 'FULL',
        glyph: '!',
        tone: 'warn',
        text: `Storage full at ${name(placeId)}: ${formatUnits(amount)} units spoiled. Build storage or sell sooner.`,
      };
    }
    case 'protection.ended':
      return {
        ...base,
        kind: 'PROTECTION',
        glyph: '!',
        tone: 'warn',
        text: `New-owner protection ended on ${name(placeId)}.`,
      };
    case 'player.joined': {
      const actor = event.actors[0];
      const crew = actor
        ? (names[actor] ?? str(d, 'crew') ?? actor)
        : (str(d, 'crew') ?? 'A new crew');
      const district = str(d, 'district') ?? (placeId ? name(placeId) : 'a plot');
      const side = str(d, 'side');
      const where = side && side !== 'centre' ? ` on the ${side} frontier` : '';
      const relocated = str(d, 'reason') === 'relocated';
      const text =
        actor === me
          ? relocated
            ? `You were resettled in ${district}${where}.`
            : `You founded ${district}${where}.`
          : relocated
            ? `Crew ${crew} lost its last district and resettled in ${district}${where}.`
            : `New crew ${crew} founded ${district}${where}.`;
      return { ...base, kind: 'NEWCOMER', glyph: '+', tone: 'special', text };
    }
    case 'order.rejected':
      return {
        ...base,
        kind: 'ORDER',
        glyph: '!',
        tone: 'warn',
        text: 'One of your orders could not run when its time came.',
      };
    case 'settle.started': {
      const mine = str(d, 'owner') === me;
      return {
        ...base,
        kind: 'SETTLE',
        glyph: 'F',
        tone: mine ? 'accentAlt' : 'warn',
        text: mine
          ? `Your crew is settling ${name(placeId)}.`
          : `A rival is settling ${name(placeId)}.`,
      };
    }
    case 'settle.done': {
      const mine = str(d, 'owner') === me;
      return {
        ...base,
        kind: 'SETTLE',
        glyph: 'F',
        tone: mine ? 'ok' : 'warn',
        text: mine ? `${name(placeId)} is yours.` : `A rival settled ${name(placeId)}.`,
      };
    }
    case 'settle.failed': {
      const reason = str(d, 'reason');
      const why =
        reason === 'taken'
          ? 'another crew reached the plot first'
          : reason === 'captured'
            ? 'the plot was captured'
            : reason === 'raided'
              ? 'supplies were stolen on the way'
              : 'the settlement was abandoned';
      return {
        ...base,
        kind: 'SETTLE',
        glyph: '!',
        tone: 'danger',
        text: `Settling ${name(placeId)} failed: ${why}.`,
      };
    }
    default:
      return event.kind.startsWith('contract.') ? describeContract(item, view, names) : null;
  }
}

/** `HH:MM` of a game time, the same clock the battle report shows. */
export const clockOf = (ms: number): string => new Date(ms).toISOString().slice(11, 16);

/** "now", "5m ago", "3h ago", "2d ago". */
export function ago(nowMs: number, atMs: number): string {
  const s = Math.max(0, Math.round((nowMs - atMs) / 1000));
  if (s < 60) return 'now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${String(m)}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${String(h)}h ago`;
  return `${String(Math.floor(h / 24))}d ago`;
}

const num2 = (v: unknown): number => (typeof v === 'number' ? v : 0);

/**
 * The feed column's entries, newest first. Combat rounds are not lines of their own: the latest
 * round of a siege that is still running is folded into its `siege.started` card, which then
 * sits at the top as one running entry. A card is "running" until a capture or break closes it.
 * A contract's events fold into one card showing its latest state. Likewise an ambush's end card is folded into its hit or repelled card unless loot came home (hit, repelled and evaded cards all absorb it).
 */
export function buildFeedEntries(
  view: PlayerView,
  feed: readonly FeedItem[],
  names: CrewNames = {},
  limit = 40,
): FeedEntry[] {
  const out: FeedEntry[] = [];
  /** district id -> index in `out` of the siege card still open there */
  const open = new Map<string, number>();
  /** contract id -> seq of its latest event that makes a card: older ones fold into it */
  const lastContract = new Map<string, number>();
  for (const item of feed) {
    const id = contractIdOf(item);
    if (id !== undefined && describeContract(item, view, names)) lastContract.set(id, item.seq);
  }
  for (const item of feed) {
    const { event } = item;
    const cid = contractIdOf(item);
    if (cid !== undefined && lastContract.get(cid) !== item.seq) continue;
    const place = event.districts[0];
    if (event.kind === 'combat.round') {
      const i = place === undefined ? undefined : open.get(place);
      const card = i === undefined ? undefined : out[i];
      if (i !== undefined && card) {
        out.splice(i, 1);
        // the card moves to the end: it was active most recently
        out.push({
          ...card,
          at: event.at,
          siege: {
            rounds: (card.siege?.rounds ?? 0) + 1,
            attackerStrength: num2(event.data['attackerStrength']),
            defenderStrength: num2(event.data['defenderStrength']),
          },
        });
        for (const [k, v] of open) if (v > i) open.set(k, v - 1);
        open.set(place as string, out.length - 1);
      }
      continue;
    }
    if (event.kind === 'siege.captured' || event.kind === 'siege.broken') {
      if (place !== undefined) open.delete(place);
    }
    if (event.kind === 'raid.ended') {
      // a hit, repelled or evaded card already told the story: only loot coming home adds news
      if ((num(event.data, 'struck') ?? 0) > 0 && !goodsText(event.data, 'loot')) continue;
    }
    const entry = describeEvent(item, view, names);
    if (!entry) continue;
    out.push(entry);
    if (event.kind === 'siege.started' && place !== undefined) open.set(place, out.length - 1);
  }
  return out.reverse().slice(0, limit);
}

/** The running-siege line under a card's text, or null for any other entry. */
export function siegeProgress(e: FeedEntry): string | null {
  if (!e.siege) return null;
  const n = e.siege.rounds;
  return `Round ${String(n)}: attack ${formatUnits(e.siege.attackerStrength)} against defence ${formatUnits(e.siege.defenderStrength)}.`;
}
