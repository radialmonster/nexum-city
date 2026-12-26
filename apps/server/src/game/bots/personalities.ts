import type { BotKind, HunterProfile, MerchantProfile, RaiderProfile } from '@nexum/sim';

/** A bot's public face: who the crew says it is, and the theme faction colour it is drawn with. */
export interface Persona {
  readonly name: string;
  readonly motto: string;
  readonly raiderProfile?: RaiderProfile;
  readonly merchantProfile?: MerchantProfile;
  readonly hunterProfile?: HunterProfile;
  readonly garrison?: true;
}

/** Theme faction roles (`packages/theme`), one per personality, so a bot gets the right colour. */
export const ROLE: Record<BotKind, 'raider' | 'turtle' | 'merchant' | 'hunter'> = {
  hunter: 'hunter',
  raider: 'raider',
  turtle: 'turtle',
  merchant: 'merchant',
};

/** Check-in rhythm: average hours between visits. Raiders are keen, turtles are slow and steady. */
export const CHECKIN_HOURS: Record<BotKind, number> = {
  raider: 5,
  merchant: 6,
  turtle: 8,
  hunter: 5,
};

/** The order in which a growing roster is filled, so any prefix is a sensible mix. */
export const ROSTER: readonly BotKind[] = [
  'raider',
  'turtle',
  'merchant',
  'hunter',
  'merchant',
  'turtle',
];

export const PERSONAS: Record<BotKind, readonly Persona[]> = {
  hunter: [
    { name: 'Lamp Wardens', motto: 'We see the street before you do.', hunterProfile: 'lookout' },
    {
      name: 'Night Shift Patrol',
      motto: 'Every road home gets an escort.',
      hunterProfile: 'escort',
    },
    { name: 'Tower Eleven', motto: 'Light on the ambush, steel on the rest.' },
    { name: 'Blue Lantern Watch', motto: 'Nobody gets jumped on our block.' },
    { name: 'Counterpoint', motto: 'We find the trap first.' },
    { name: 'Open Eyes Guild', motto: 'Safe hauls, loud sirens.' },
  ],
  raider: [
    {
      name: 'Static Wolves',
      motto: 'We take what the grid forgets.',
      raiderProfile: 'territorial',
    },
    { name: 'Red Kestrels', motto: 'Fast hands, faster exits.', raiderProfile: 'opportunist' },
    { name: 'Chrome Jackals', motto: 'Every wall is a door with a price.' },
    { name: 'Zero Hour Gang', motto: 'We only ask once.' },
    { name: 'Razor Choir', motto: 'Loud neighbours make easy marks.' },
    { name: 'Ash Vipers', motto: 'Smoke first, paperwork never.' },
  ],
  turtle: [
    { name: 'Iron Orchard', motto: 'Dig in. Outlast them.', garrison: true },
    { name: 'Hush Collective', motto: 'Quiet blocks, locked doors.' },
    { name: 'Slow Concrete', motto: 'Nothing gets through twice.' },
    { name: 'Deep Anchor', motto: 'We were here first and we are staying.' },
    { name: 'Moss Syndicate', motto: 'Grow slowly, hold forever.' },
    { name: 'Gate Nine', motto: 'The wall is the plan.' },
  ],
  merchant: [
    {
      name: 'Gilt Line Syndicate',
      motto: 'Everything has a price; we set it.',
      merchantProfile: 'bulk',
    },
    {
      name: 'Lantern Exchange',
      motto: 'Light the market, take the margin.',
      merchantProfile: 'courier',
    },
    { name: 'Copper Saints', motto: 'Honest weights, hungry ledgers.' },
    { name: 'Velvet Ledger', motto: 'Sell calm, buy panic.' },
    { name: 'Night Market Co-op', motto: 'Open when you are not.' },
    { name: 'Paper Tiger Trade', motto: 'Soft contracts, hard bargains.' },
  ],
};

/** Existing rows already have everything needed to identify a named faction. */
function personaFor(kind: BotKind, name: string): Persona | undefined {
  const personaName = name.replace(/ [1-9]\d*$/, '');
  return PERSONAS[kind].find((persona) => persona.name === personaName);
}

export function raiderProfileFor(kind: BotKind, name: string): RaiderProfile | undefined {
  return personaFor(kind, name)?.raiderProfile;
}

export function merchantProfileFor(kind: BotKind, name: string): MerchantProfile | undefined {
  return personaFor(kind, name)?.merchantProfile;
}

export function hunterProfileFor(kind: BotKind, name: string): HunterProfile | undefined {
  return personaFor(kind, name)?.hunterProfile;
}

export function usesGarrison(kind: BotKind, name: string): boolean {
  return personaFor(kind, name)?.garrison === true;
}

const DEFAULT_STYLE: Record<BotKind, string> = {
  raider: 'Looks for weak districts to siege and traffic to ambush.',
  turtle: 'Settles open land and secures it with garrisons and defenses.',
  merchant: 'Expands toward useful production, then trades and delivers contracts.',
  hunter: 'Builds Watchtowers and sends escorts with valuable cargo.',
};

/** A broad public description, never a readout of the bot's next decision. */
export function describeBot(kind: BotKind, name: string): string {
  const persona = personaFor(kind, name);
  if (persona?.garrison) return 'Uses Crew Quarters to raise a larger local garrison.';
  if (persona?.raiderProfile === 'territorial')
    return 'Builds up adjoining territory and fortifies it.';
  if (persona?.raiderProfile === 'opportunist')
    return 'Looks for fast sieges and ambushes where trade is likely to pass.';
  if (persona?.merchantProfile === 'bulk')
    return 'Invests in a Garage and a Mule for larger shipments on quieter roads.';
  if (persona?.merchantProfile === 'courier')
    return 'Uses quick carriers for small contracts near the hub.';
  if (persona?.hunterProfile === 'lookout')
    return 'Places Watchtowers to cover gaps on the approaches to market hubs.';
  if (persona?.hunterProfile === 'escort')
    return 'Escorts valuable deliveries and breaks up visible ambushes.';
  return DEFAULT_STYLE[kind];
}

/** The next unused persona for a kind; past the end the names repeat with a numeral. */
export function pickPersona(kind: BotKind, used: ReadonlySet<string>): Persona {
  const pool = PERSONAS[kind];
  for (let round = 0; ; round++) {
    for (const p of pool) {
      const name = round === 0 ? p.name : `${p.name} ${String(round + 1)}`;
      if (!used.has(name)) return { ...p, name };
    }
  }
}
