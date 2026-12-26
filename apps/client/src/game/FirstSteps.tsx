import { Button, Panel, Tag } from '../ui';
import styles from './FirstSteps.module.css';

export interface FirstStep {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly done: boolean;
  /** Optional short button label. Without one, the step text itself is clickable. */
  readonly actionLabel?: string;
  readonly onGo?: () => void;
}

export interface FirstStepsProps {
  readonly steps: readonly FirstStep[];
  readonly onDismiss: () => void;
  readonly onGuide?: (() => void) | undefined;
  readonly onExpand?: ((trigger: HTMLButtonElement) => void) | undefined;
  readonly onClose?: (() => void) | undefined;
}

export const FIRST_STEPS_TITLE = 'What to do first';

/** A dismissible "what to do first" list for new players. */
export function FirstSteps({ steps, onDismiss, onGuide, onExpand, onClose }: FirstStepsProps) {
  const done = steps.filter((s) => s.done).length;
  return (
    <Panel
      title={FIRST_STEPS_TITLE}
      tag={`${String(done)} / ${String(steps.length)}`}
      onExpand={onExpand}
      onClose={onClose}
    >
      <ol className={styles['list']}>
        {steps.map((s) => (
          <li key={s.id} className={styles['step']} data-done={s.done}>
            <Tag faction={s.done ? 'self' : 'neutral'}>{s.done ? 'DONE' : 'TODO'}</Tag>
            {s.onGo && !s.done && !s.actionLabel ? (
              <button type="button" className={styles['go']} onClick={s.onGo}>
                <strong>{s.label}</strong>
                <small>{s.hint}</small>
              </button>
            ) : (
              <span className={styles['text']}>
                <strong>{s.label}</strong>
                <small>{s.hint}</small>
                {s.onGo && !s.done && s.actionLabel && (
                  <Button onClick={s.onGo}>{s.actionLabel}</Button>
                )}
              </span>
            )}
          </li>
        ))}
      </ol>
      <div className={styles['actions']}>
        {onGuide && <Button onClick={onGuide}>Field guide</Button>}
        <Button variant="ghost" onClick={onDismiss}>
          HIDE THIS
        </Button>
      </div>
    </Panel>
  );
}
