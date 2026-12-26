import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import styles from './Tabs.module.css';
import { cx } from './util';

export interface TabItem {
  readonly id: string;
  readonly label: ReactNode;
}

export interface TabsProps {
  readonly tabs: readonly TabItem[];
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly label: string;
  readonly className?: string | undefined;
}

/** Underlined tab strip. Arrow keys move between tabs. */
export function Tabs({ tabs, value, onChange, label, className }: TabsProps) {
  const base = useId();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const move = (e: KeyboardEvent, index: number) => {
    const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const next =
      e.key === 'Home'
        ? tabs[0]
        : e.key === 'End'
          ? tabs.at(-1)
          : delta === 0
            ? undefined
            : tabs[(index + delta + tabs.length) % tabs.length];
    if (!next) return;
    e.preventDefault();
    onChange(next.id);
    buttons.current.get(next.id)?.focus();
  };
  return (
    <div className={cx(styles['tabs'], className)} role="tablist" aria-label={label}>
      {tabs.map((tab, i) => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            id={`${base}-${tab.id}`}
            ref={(button) => {
              if (button) buttons.current.set(tab.id, button);
              else buttons.current.delete(tab.id);
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={cx(styles['tab'], selected && styles['selected'])}
            onClick={() => {
              onChange(tab.id);
            }}
            onKeyDown={(e) => {
              move(e, i);
            }}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
