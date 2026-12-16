import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n/store';
import './window.css';

type Mode = 'normal' | 'collapsed' | 'maximized';

export function WindowTitle({
  title,
  id,
  busy,
  footerClose,
  onClose,
}: {
  title: string;
  id?: string;
  busy?: boolean;
  footerClose?: boolean;
  onClose?: () => void;
}) {
  const { t } = useT();
  const bar = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [mode, setMode] = useState<Mode>('normal');
  const position = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const dialog = bar.current!.closest('dialog')!;
    const reset = () => {
      position.current = { x: 0, y: 0 };
      dialog.style.translate = '';
      setMode('normal');
    };
    const clamp = () => {
      if (dialog.open && mode !== 'maximized') move(dialog, position.current.x, position.current.y);
    };
    const observer = new ResizeObserver(clamp);
    observer.observe(dialog);
    window.addEventListener('resize', clamp);
    dialog.addEventListener('close', reset);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', clamp);
      dialog.removeEventListener('close', reset);
    };
  }, [mode]);

  function move(dialog: HTMLDialogElement, x: number, y: number) {
    const dx = Math.max(0, (window.innerWidth - dialog.offsetWidth) / 2);
    const dy = Math.max(0, (window.innerHeight - dialog.offsetHeight) / 2);
    position.current = { x: Math.min(dx, Math.max(-dx, x)), y: Math.min(dy, Math.max(-dy, y)) };
    dialog.style.translate = position.current.x + 'px ' + position.current.y + 'px';
  }

  const maximize = () => setMode(mode === 'maximized' ? 'normal' : 'maximized');
  const down = mode === 'collapsed' ? t('Restore') : t('Collapse');
  const up = mode === 'maximized' ? t('Restore') : t('Maximize');
  const close = footerClose ? t('Dismiss') : t('Close');
  return (
    <header
      ref={bar}
      className="window-title"
      data-mode={mode}
      onDoubleClick={(e) => {
        if (!(e.target as Element).closest('button')) maximize();
      }}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || mode === 'maximized' || (e.target as Element).closest('button'))
          return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX - position.current.x, y: e.clientY - position.current.y };
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onPointerMove={(e) => {
        if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
          move(e.currentTarget.closest('dialog')!, e.clientX - drag.current.x, e.clientY - drag.current.y);
      }}
    >
      <h2 id={id} title={title}>
        {title}
      </h2>
      <div>
        <button
          type="button"
          aria-label={down}
          title={down}
          onClick={() => setMode(mode === 'collapsed' ? 'normal' : 'collapsed')}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={mode === 'collapsed' ? 'M3 10L8 5L13 10' : 'M3 6L8 11L13 6'} />
          </svg>
        </button>
        <button type="button" aria-label={up} title={up} onClick={maximize}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={mode === 'maximized' ? 'M3 5H11V13H3Z M6 2H14V10' : 'M3 10L8 5L13 10'} />
          </svg>
        </button>
        <button
          type="button"
          disabled={busy}
          aria-label={close}
          title={close}
          onClick={(e) => (onClose ? onClose() : e.currentTarget.closest('dialog')!.close())}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3L13 13M3 13L13 3" />
          </svg>
        </button>
      </div>
    </header>
  );
}
