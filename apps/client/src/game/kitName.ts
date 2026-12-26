import type { CrewKit } from '@nexum/sim';

const names = { breach: 'Breach', bulwark: 'Bulwark' } as const;

export const kitName = (kit: CrewKit) => `${names[kit.pattern]} Mk ${kit.tier === 1 ? 'I' : 'II'}`;
