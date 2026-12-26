import type { ContractView } from '@nexum/contracts';
import { toAtoms } from '@nexum/sim';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { activeAlerts, AlertsPanel } from './CommandPanels';
import { makeView } from './testing';

describe('delivery alerts', () => {
  it('offers a delivery plan only if not enough cargo is on pace to arrive before the deadline', () => {
    const view = makeView();
    const contract: ContractView = {
      id: 'k1',
      hub: 'b',
      good: 'power',
      qty: 5,
      reward: toAtoms(50),
      poster: 'civic',
      hours: 4,
      postedMs: 0,
      offerEndsMs: 1,
      status: 'taken',
      taker: 'me',
      takenMs: view.nowMs,
      dueMs: view.nowMs + 2 * 60 * 60_000,
      deposit: 0,
      delivered: 0,
      paid: 0,
    };
    view.contracts['k1'] = contract;
    const moving = {
      id: 'm',
      kind: 'haul' as const,
      owner: 'me',
      contractId: contract.id,
      carrierId: null,
      carrierKind: 'foot' as const,
      crewIds: ['c1'],
      from: 'a',
      to: 'b',
      route: ['a', 'b'],
      lengthM: 500,
      departMs: view.nowMs,
      arriveMs: contract.dueMs - 1,
      cargo: { parts: 0, power: toAtoms(5), supplies: 0, data: 0 },
    };
    view.movements['m'] = moving;
    expect(activeAlerts(view, view.nowMs, {})).toEqual([]);
    moving.arriveMs = contract.dueMs;
    const alerts = activeAlerts(view, view.nowMs, {});
    expect(alerts).toHaveLength(1);
    const onDeliver = vi.fn();
    render(
      <AlertsPanel
        view={view}
        nowMs={view.nowMs}
        alerts={alerts}
        onDeliver={onDeliver}
        onFly={vi.fn()}
        onDraft={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Plan delivery' }));
    expect(onDeliver).toHaveBeenCalledExactlyOnceWith(contract);
    expect(activeAlerts(view, contract.dueMs, {})).toEqual([]);
  });
});
