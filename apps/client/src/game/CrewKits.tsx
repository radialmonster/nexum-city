import { useLayoutEffect, useRef, useState } from 'react';
import type { PlayerView } from '@nexum/contracts';
import {
  breachBonusPercent,
  bulwarkDefenceBonus,
  CREW_KIT_PATTERNS,
  crewKitPrice,
  quoteCrewKit,
  type CrewKit,
} from '@nexum/sim';
import { Button, Panel } from '../ui';
import { crewLabel, crewsAt, isOwn } from './derive';
import { kitName } from './kitName';
import { messageFor } from './messages';
import styles from './CrewKits.module.css';

const kitError = (error: Parameters<typeof messageFor>[0]): string =>
  error === 'district_besieged'
    ? 'You cannot fit crew kits while this district is under siege.'
    : messageFor(error);

function kitEffect(kit: CrewKit): string {
  return kit.pattern === 'breach'
    ? `${String(breachBonusPercent([{ kit }], true))}% base siege-speed bonus against walled rivals. Only the strongest Breach kit counts.`
    : `+${String(bulwarkDefenceBonus([{ kit }], true))} defense in a friendly garrison on Hold. Does not help on Pull back.`;
}

function advancedEffect(kit: CrewKit): string {
  return kit.pattern === 'breach'
    ? `${String(breachBonusPercent([{ kit }], true))}% base siege-speed bonus`
    : `+${String(bulwarkDefenceBonus([{ kit }], true))} defense on Hold`;
}

export function CrewKits({
  view,
  districtId,
  nowMs,
  onEquip,
  onBuildWorkshop,
  onClose,
}: {
  readonly view: PlayerView;
  readonly districtId: string;
  readonly nowMs: number;
  readonly onEquip: (crewId: string, kit: CrewKit) => Promise<boolean>;
  readonly onBuildWorkshop: () => void;
  readonly onClose: () => void;
}) {
  const district = view.districts[districtId];
  const crews = isOwn(district) ? crewsAt(view, districtId) : [];
  const [crewId, setCrewId] = useState<string | undefined>(crews[0]?.id);
  const [pending, setPending] = useState<CrewKit | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState('');
  const confirmation = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (pending) confirmation.current?.focus();
  }, [pending]);
  const crew = crews.find((candidate) => candidate.id === crewId);
  const kit = crew?.kit;
  const quote = (selection: CrewKit) =>
    isOwn(district) && crew
      ? quoteCrewKit(
          {
            playerId: view.playerId,
            credits: view.self.credits,
            nowMs,
            crew,
            district,
            besieged: district.siege !== null,
          },
          selection,
        )
      : null;
  const confirmedQuote = pending ? quote(pending) : null;
  const offerPatterns = kit ? [kit.pattern] : CREW_KIT_PATTERNS;
  const offeredTier = kit ? 2 : 1;
  const workshopLevel = isOwn(district)
    ? (district.buildings.find((building) => building.type === 'workshop')?.level ?? 0)
    : 0;
  const workshopNeeded = crew && kit?.tier !== 2 && workshopLevel < offeredTier;

  const confirm = async () => {
    if (!crew || !pending || busy || !confirmedQuote?.ok) return;
    setBusy(true);
    try {
      if (await onEquip(crew.id, pending)) {
        setReceipt(`${crewLabel(view, crew.id)} equipped ${kitName(pending)}.`);
        setPending(null);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Crew kits" tag={district?.name} className={styles['panel']}>
      <div className={styles['stack']}>
        <p className={styles['copy']}>
          One permanent pattern per crew for this season. Its benefit applies whether you are online
          or not.
        </p>
        {crews.length === 0 ? (
          <p className={styles['copy']}>
            No crew is stationed here. Move or recruit one here first.
          </p>
        ) : (
          <label className={styles['field']}>
            <span>CREW</span>
            <select
              value={crew?.id ?? ''}
              disabled={busy}
              onChange={(event) => {
                setCrewId(event.target.value);
                setPending(null);
                setReceipt('');
              }}
            >
              {!crew && <option value="">Pick a crew</option>}
              {crews.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {crewLabel(view, candidate.id)}
                  {candidate.kit ? ` / ${kitName(candidate.kit)}` : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        {kit && (
          <p className={styles['copy']}>
            <strong>Equipped with {kitName(kit)}</strong>. {kitEffect(kit)}
          </p>
        )}
        {workshopNeeded && isOwn(district) && (
          <div className={styles['offer']}>
            <p className={styles['copy']}>
              {workshopLevel === 0 ? 'Build a Workshop' : 'Upgrade the Workshop'} here to unlock
              this tier.
            </p>
            <Button disabled={district.construction !== null} onClick={onBuildWorkshop}>
              {district.construction
                ? 'CONSTRUCTION IN PROGRESS'
                : `BUILD WORKSHOP LV ${String(offeredTier)}`}
            </Button>
          </div>
        )}
        {crew && kit?.tier !== 2 && !pending && (
          <ul className={styles['offers']}>
            {offerPatterns.map((pattern) => {
              const option = { pattern, tier: offeredTier } as const;
              const proposal = quote(option);
              const price = crewKitPrice(option) - (kit ? crewKitPrice(kit) : 0);
              const improved = { pattern, tier: 2 } as const;
              return (
                <li key={pattern} className={styles['offer']}>
                  <strong>{kitName(option)}</strong>
                  <p className={styles['copy']}>{kitEffect(option)}</p>
                  {offeredTier === 1 && (
                    <small className={styles['hint']}>
                      Workshop Lv 2 unlocks Mk II ({advancedEffect(improved)}). Upgrade costs{' '}
                      <b>{crewKitPrice(improved) - price} cr</b>.
                    </small>
                  )}
                  <Button disabled={busy || !proposal?.ok} onClick={() => setPending(option)}>
                    {kit ? 'UPGRADE' : 'EQUIP'} {kitName(option).toUpperCase()} · {price} CR
                  </Button>
                  {proposal && !proposal.ok && proposal.error !== 'workshop_level_required' && (
                    <small className={styles['hint']}>{kitError(proposal.error)}</small>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {pending && (
          <div ref={confirmation} tabIndex={-1} className={styles['confirm']}>
            {confirmedQuote?.ok ? (
              <p className={styles['copy']}>
                Spend <strong>{confirmedQuote.credits} cr</strong> on {kitName(pending)}?{' '}
                {pending.tier === 1 && 'This choice cannot be switched to the other pattern.'}
              </p>
            ) : (
              <p className={styles['copy']}>
                {confirmedQuote ? kitError(confirmedQuote.error) : 'That crew is no longer here.'}
              </p>
            )}
            <div className={styles['actions']}>
              <Button disabled={busy} onClick={() => setPending(null)}>
                KEEP SHOPPING
              </Button>
              <Button
                disabled={busy || !confirmedQuote?.ok}
                variant="primary"
                onClick={() => void confirm()}
              >
                CONFIRM KIT PURCHASE
              </Button>
            </div>
          </div>
        )}
        {receipt && (
          <p role="status" className={styles['copy']}>
            {receipt}
          </p>
        )}
        <div className={styles['actions']}>
          <Button onClick={onClose}>CLOSE</Button>
        </div>
      </div>
    </Panel>
  );
}
