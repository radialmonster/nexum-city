import { Component, type ReactNode } from 'react';
import styles from './AppStatus.module.css';

export function AppStatus({ children }: { readonly children: ReactNode }) {
  return (
    <div className={styles['frame']}>
      <p role="status">{children}</p>
    </div>
  );
}

/** A failed or obsolete asset should give the player an action instead of a blank screen. */
export class ScreenBoundary extends Component<
  { readonly children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? (
      <div className={styles['frame']}>
        <p role="alert">This screen could not load.</p>
        <button className={styles['reload']} type="button" onClick={() => window.location.reload()}>
          Reload the game
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}
