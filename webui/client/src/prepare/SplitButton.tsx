import { useEffect, useId, useRef, useState } from 'react';

export interface SplitOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

interface SplitButtonProps<T extends string> {
  options: readonly SplitOption<T>[];
  /** The option the main part runs, and whose label it shows. */
  mode: T;
  onMode: (mode: T) => void;
  onRun: () => void;
  /** Shown instead of the option's label, as "Slicing 40%". */
  label?: string;
  disabled?: boolean;
  /** Names the pair, as "Slice plate". */
  menuLabel: string;
  /** Names the arrow, as "Options". */
  arrowLabel: string;
}

/**
 * The desktop's slice and print buttons (MainFrame's SideButton pair): an arrow that opens the
 * menu of modes, beside the button that runs the chosen one. Choosing a mode only selects it.
 */
export function SplitButton<T extends string>({
  options,
  mode,
  onMode,
  onRun,
  label,
  disabled,
  menuLabel,
  arrowLabel,
}: SplitButtonProps<T>) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const current = options.find((o) => o.value === mode) ?? options[0]!;

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node))
        setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', close);
    };
  }, [open]);

  return (
    <div className="split-button" role="group" aria-label={menuLabel} ref={root}>
      <button
        type="button"
        className="split-button-arrow"
        aria-label={arrowLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true">
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>
      <button
        type="button"
        className="split-button-main"
        disabled={disabled || current.disabled}
        onClick={onRun}
      >
        {label ?? current.label}
      </button>
      {open && (
        <div className="split-button-menu" role="menu" aria-label={menuLabel} id={menuId}>
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="menuitemradio"
              aria-checked={o.value === mode}
              className="split-button-item"
              disabled={o.disabled}
              onClick={() => {
                onMode(o.value);
                setOpen(false);
              }}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
