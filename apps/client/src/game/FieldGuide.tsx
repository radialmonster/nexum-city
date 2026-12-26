import { balance } from '@nexum/sim';
import { useState } from 'react';
import { Button, Panel, Tabs } from '../ui';
import styles from './FieldGuide.module.css';

const GUIDE = {
  start: {
    label: 'First visit',
    notes: [
      [
        'Claim a second district',
        `Open a marked plot and choose Settle. A claim takes ${String(balance.settle.supplies)} supplies from the dispatch district. A backup plot can save the same supplies if someone arrives first.`,
      ],
      [
        'Earn your first credits',
        'Take a street job from the district panel or a delivery contract from a hub. Plan Full Delivery lets you accept and send the whole haul in one order. Your starter contract has no deposit. On other contracts, completing the delivery on time returns the deposit.',
      ],
      [
        'Check in later',
        'Read Recent Activity, then check the alerts and active orders before sending your next orders. Travel and combat proceed while you are signed out.',
      ],
    ],
  },
  trade: {
    label: 'Trade routes',
    notes: [
      [
        'Goods have a location',
        'Credits are shared across your crew. Open the nearest market from a district. Your purchases stay in the hub’s stash until you haul them back. If the warehouse is full, choose an existing good to discard only as needed to fit the delivery.',
      ],
      [
        'Plan two steps at once',
        'A haul to a hub can drop or deliver the goods and return empty. An ordinary hub haul can list one delivered good at a minimum price. Plan round-trip pickup to collect goods already in a hub stash and bring them back without another order.',
      ],
      [
        'Choose between speed and safety',
        'A cautious haul detours around spotted enemy ambushes. It can cost more fuel and time. Add an escort or choose a specialist carrier when you need to use the direct road.',
      ],
    ],
  },
  defense: {
    label: 'City combat',
    notes: [
      [
        'Scout before a siege',
        'Scout a district to see its defensive stance and wall level, then compare travel time and estimated capture time before sending a siege. Scouts do not win land.',
      ],
      [
        'Keep defenders on your blocks',
        'Crews stationed there defend automatically. Hold benefits a garrison. Walls slow attackers, and Bulwark kits help units in a garrison on Hold. Reinforcements must travel.',
      ],
      [
        'Prepare for a likely siege',
        'If you have two or more districts, prepare one standby response from a nearby station. It can leave when a siege begins if the crew, carrier and fuel are still available.',
      ],
    ],
  },
  fleet: {
    label: 'Crews and fleet',
    notes: [
      [
        'Find where everyone is',
        'Your crews and Your fleet list stations and active destinations. Crews do not have individual houses. Use Plan pickup for a parked carrier with no crew there.',
      ],
      [
        'Spend where it helps',
        `Recruiting costs ${String(balance.recruit.credits)} credits plus local supplies. Crew Quarters reduce the supply price. A Workshop unlocks combat kits. A Garage unlocks specialists such as the Mule. You can buy a Runner without a Garage.`,
      ],
      [
        'Pick the right vehicle',
        'A Lockbox protects valuable cargo. A Mule carries more freight for less fuel than a Van. A Crew Bus carries three crews, and a Lookout keeps scout intel live longer.',
      ],
    ],
  },
} as const;
type Topic = keyof typeof GUIDE;
const topics: Topic[] = ['start', 'trade', 'defense', 'fleet'];

export function FieldGuide({ onClose }: { readonly onClose: () => void }) {
  const [topic, setTopic] = useState<Topic>('start');
  return (
    <Panel title="Field guide" className={styles['panel']}>
      <div className={styles['stack']}>
        <Tabs
          label="Guide topic"
          className={styles['tabs']}
          value={topic}
          tabs={topics.map((id) => ({ id, label: GUIDE[id].label }))}
          onChange={(id) => {
            const next = topics.find((key) => key === id);
            if (next) setTopic(next);
          }}
        />
        <section className={styles['stack']} aria-label={GUIDE[topic].label}>
          {GUIDE[topic].notes.map(([title, text]) => (
            <div key={title} className={styles['note']}>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          ))}
        </section>
        <Button onClick={onClose}>Close guide</Button>
      </div>
    </Panel>
  );
}
