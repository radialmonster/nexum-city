import { useLayoutEffect, useRef, type ReactNode } from 'react';
import styles from './GameScreen.module.css';

const TABBABLE = 'button, a[href], input, select, textarea, [tabindex]';

function available(element: HTMLElement) {
  return element.isConnected && !element.closest('[hidden], [inert]');
}

/** The game window owns keyboard navigation while its panel is open. */
export function GameDialog({
  label,
  page,
  onClose,
  children,
  routePreview,
  returnFocusTo,
}: {
  readonly label: string;
  readonly page: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly routePreview?: boolean;
  readonly returnFocusTo?: HTMLElement | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const initialOpener = useRef(returnFocusTo);

  useLayoutEffect(() => {
    const trigger = initialOpener.current ?? document.activeElement;
    return () => {
      // Wait until React has restored the underlying mobile drawer and its tab.
      queueMicrotask(() => {
        if (document.querySelector('[data-game-dialog]')) return;
        if (trigger instanceof HTMLElement && trigger !== document.body && available(trigger)) {
          trigger.focus();
        } else {
          document
            .querySelector<HTMLElement>(
              '[role="tablist"][aria-label="Screen"] [aria-selected="true"]',
            )
            ?.focus();
        }
      });
    };
  }, []);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog) {
      dialog.scrollTop = 0;
      dialog.focus({ preventScroll: true });
    }
  }, [page]);

  useLayoutEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const dialog = ref.current;
      if (!dialog) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const tabs = Array.from(dialog.querySelectorAll<HTMLElement>(TABBABLE)).filter(
        (element) =>
          available(element) &&
          element.tabIndex >= 0 &&
          !element.matches(':disabled, [aria-disabled="true"]'),
      );
      const first = tabs[0];
      const last = tabs.at(-1);
      const focused = document.activeElement;
      if (!first || !last) {
        event.preventDefault();
        dialog.focus();
      } else if (focused === dialog || !dialog.contains(focused)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey ? focused === first : focused === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  return (
    <div
      ref={ref}
      className={styles['modal']}
      data-game-dialog
      data-route-preview={routePreview || undefined}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
    >
      {children}
    </div>
  );
}
