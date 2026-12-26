import { useEffect, useState } from 'react';
import { Button } from '../ui';
import type { TestClockDue } from './testClockDue';
import styles from './TestClock.module.css';

const jumps = [
  { label: '+15 min', hours: 0.25 },
  { label: '+1 hour', hours: 1 },
  { label: '+6 hours', hours: 6 },
] as const;

export function useLocalTestClock(): number | null {
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/dev/clock', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const info: unknown = await response.json();
        const speed = info && typeof info === 'object' && 'rate' in info ? info.rate : 1;
        if (!controller.signal.aborted) {
          setRate(
            typeof speed === 'number' && Number.isFinite(speed) && speed >= 1 && speed <= 120
              ? speed
              : 1,
          );
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return rate;
}

export function TestClock({
  next,
  rate,
}: {
  readonly next?: TestClockDue | null;
  readonly rate: number | null;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (rate === null) return null;

  async function advance(request: { hours: number } | { untilMs: number }, receipt: string) {
    setBusy(true);
    setMessage('Advancing the city…');
    try {
      const response = await fetch('/api/dev/advance', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
      });
      setMessage(response.ok ? receipt : 'Time jump stopped. Check the city clock.');
    } catch {
      setMessage('Could not reach the test server. Check the city clock before retrying.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles['clock']} aria-label="Local test clock">
      <strong>Local test clock{rate > 1 && ` · ${String(rate)}× speed`}</strong>
      {jumps.map(({ label, hours }) => (
        <Button
          key={hours}
          disabled={busy}
          onClick={() => void advance({ hours }, `Advanced ${label.slice(1)}.`)}
        >
          {label}
        </Button>
      ))}
      {next && (
        <Button
          disabled={busy}
          aria-label={`Advance to next timer: ${next.label}`}
          onClick={() => void advance({ untilMs: next.atMs }, `Advanced to ${next.label}.`)}
        >
          NEXT TIMER
        </Button>
      )}
      <span role="status">{message || (next ? `Next: ${next.label}.` : '')}</span>
    </section>
  );
}
