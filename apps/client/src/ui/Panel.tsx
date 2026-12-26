import type { ReactNode } from 'react';
import { Button } from './Button';
import styles from './Panel.module.css';
import { cx } from './util';

export interface PanelProps {
  readonly title?: ReactNode;
  /** Small mono text at the right of the header. */
  readonly tag?: ReactNode;
  readonly className?: string | undefined;
  readonly children?: ReactNode;
  readonly onExpand?: ((trigger: HTMLButtonElement) => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly closeLabel?: string;
}

/** Glass panel with corner brackets and chamfered corners, and an optional header. */
export function Panel({
  title,
  tag,
  className,
  children,
  onExpand,
  onClose,
  closeLabel = 'Close',
}: PanelProps) {
  return (
    <section className={cx(styles['panel'], className)}>
      {title !== undefined && (
        <div className={styles['header']}>
          <h3 className={styles['title']}>
            {onExpand ? (
              <button
                type="button"
                className={styles['title-action']}
                aria-haspopup="dialog"
                onClick={(event) => onExpand(event.currentTarget)}
              >
                {title}
                <span aria-hidden="true">↗</span>
              </button>
            ) : (
              title
            )}
          </h3>
          {tag !== undefined && <small className={styles['tag']}>{tag}</small>}
          {onClose && (
            <Button variant="ghost" onClick={onClose}>
              {closeLabel}
            </Button>
          )}
        </div>
      )}
      <div className={styles['body']}>{children}</div>
    </section>
  );
}
