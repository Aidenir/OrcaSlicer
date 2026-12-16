import { useEffect, useId, useRef, type PointerEvent, type ReactNode } from 'react';

import { useT } from '../i18n/store';

interface Props {
  compact: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  section: string;
  children: ReactNode;
}

/** Keep the same settings form mounted when the sidebar becomes a pull-up sheet. */
export function SettingsSidebar({ compact, open, setOpen, section, children }: Props) {
  const { t } = useT();
  const id = useId();
  const sheet = useRef<HTMLDivElement>(null);
  const grip = useRef<HTMLButtonElement>(null);
  const ignoreClick = useRef(false);
  const drag = useRef<{ id: number; y: number; scale: number; moved: boolean } | null>(null);

  useEffect(() => {
    const handle = grip.current;
    if (!compact || !handle) return;
    // Chromium can treat a fast pull as a fling and swallow the next tap.
    // Cancel scrolling on the handle only. React's touchmove listener is passive.
    const preventFling = (event: TouchEvent) => {
      if (event.cancelable && drag.current?.moved) event.preventDefault();
    };
    handle.addEventListener('touchmove', preventFling, { passive: false });
    return () => handle.removeEventListener('touchmove', preventFling);
  }, [compact]);

  useEffect(() => {
    if (!compact || !open) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !document.querySelector('dialog[open], [role="menu"]')
      ) {
        setOpen(false);
        grip.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [compact, open, setOpen]);

  function move(e: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (start?.id !== e.pointerId) return;
    const dy = (e.clientY - start.y) / start.scale;
    if (!start.moved && Math.abs(dy) < 6) return;
    start.moved = true;
    // Keep pointer updates local to the sheet, without re-rendering the plate or settings.
    sheet.current!.dataset.dragging = '';
    sheet.current!.style.setProperty('--pull', dy + 'px');
  }

  function finish(e: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (start?.id !== e.pointerId) return;
    drag.current = null;
    ignoreClick.current = start.moved;
    delete sheet.current!.dataset.dragging;
    sheet.current!.style.removeProperty('--pull');
    if (e.type === 'pointerup' && start.moved) {
      const dy = (e.clientY - start.y) / start.scale;
      if (Math.abs(dy) >= 36) setOpen(dy < 0);
    }
  }

  return (
    <>
      {compact && open && (
        <button className="sheet-backdrop" aria-label={t('Close settings')} onClick={() => setOpen(false)} />
      )}
      <div className="settings-sheet" ref={sheet} data-open={open || undefined}>
        {compact && (
          <div className="settings-handle">
            <button
              ref={grip}
              type="button"
              className="settings-grip"
              aria-expanded={open}
              aria-controls={id}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return;
                const button = e.currentTarget;
                button.setPointerCapture(e.pointerId);
                // clientY includes the phone layout's CSS zoom.
                const scale = button.getBoundingClientRect().height / button.offsetHeight;
                drag.current = { id: e.pointerId, y: e.clientY, scale, moved: false };
              }}
              onPointerMove={move}
              onPointerUp={finish}
              onPointerCancel={finish}
              onLostPointerCapture={finish}
              onClick={(e) => {
                // Touch browsers can synthesize a click after a captured drag.
                if (e.detail === 0 || !ignoreClick.current) setOpen(!open);
              }}
            >
              {t('Settings')}
            </button>
            {open && (
              <button type="button" className="sheet-done" onClick={() => setOpen(false)}>
                {t('Done')}
              </button>
            )}
          </div>
        )}
        <aside
          className="sidebar"
          id={id}
          aria-label={compact ? t('Settings') : t('Printer')}
          hidden={!compact && !open}
          inert={!open}
          data-section={compact ? section : undefined}
        >
          {children}
        </aside>
      </div>
    </>
  );
}
