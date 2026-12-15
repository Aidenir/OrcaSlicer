import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

import { Icon } from './Icon';
import type { IconName } from './icons.gen';
import './menu.css';

export interface MenuItem {
  label: string;
  /** What the item does, shown as its tooltip (the desktop's menu help string). */
  help?: string;
  icon?: IconName;
  /** A colour swatch in place of the icon, as the desktop's filament items. */
  swatch?: string;
  /** The keys that do the same, shown at the right as the desktop shows them. */
  shortcut?: string;
  disabled?: boolean;
  onSelect?: () => void;
  /** Items of a submenu, which opens beside this item. */
  submenu?: readonly MenuEntry[];
  /** A label over the items after it, as the desktop's "Mirror:", which does nothing. */
  heading?: boolean;
  /** A check item, as the desktop's Printable: whether it is ticked. */
  checked?: boolean;
}

export type MenuEntry = MenuItem | 'separator';

/**
 * A submenu beside its item, on the left when it would leave the window on the right, and moved up as
 * far as it would leave it at the bottom.
 */
function SubMenu({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(false);
  const [up, setUp] = useState(0);
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    if (box.right > window.innerWidth) setLeft(true);
    if (box.bottom > window.innerHeight)
      setUp(Math.min(box.bottom - window.innerHeight + 4, box.top) / (ref.current?.currentCSSZoom || 1));
  }, []);
  return (
    <div
      ref={ref}
      className={`context-menu-sub${left ? ' context-menu-sub-left' : ''}`}
      style={up > 0 ? { top: `calc(-5px - ${up}px)` } : undefined}
    >
      {children}
    </div>
  );
}

const items = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll<HTMLButtonElement>(
      ':scope > li > [role="menuitem"]:not(:disabled), :scope > li > [role="menuitemcheckbox"]:not(:disabled)',
    ),
  );

function MenuList({
  entries,
  label,
  onClose,
  onBack,
  autoFocus,
}: {
  entries: readonly MenuEntry[];
  label: string;
  onClose(): void;
  /** Closes this submenu and returns to its parent's item. */
  onBack?: () => void;
  autoFocus: boolean;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState<number>();

  useEffect(() => {
    if (autoFocus && list.current) items(list.current)[0]?.focus();
  }, [autoFocus]);

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.target instanceof HTMLElement && e.target.closest('ul') !== list.current) return;
    const all = list.current ? items(list.current) : [];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      all[(at + step + all.length) % all.length]?.focus();
    } else if (e.key === 'ArrowLeft' && onBack) {
      e.preventDefault();
      e.stopPropagation();
      onBack();
    } else if (e.key === 'ArrowRight' && at >= 0) {
      const index = Number(all[at]!.dataset.index);
      if (typeof entries[index] === 'object' && entries[index].submenu) {
        e.preventDefault();
        setOpen(index);
      }
    }
  };

  return (
    <ul className="context-menu-list" role="menu" aria-label={label} ref={list} onKeyDown={onKeyDown}>
      {entries.map((entry, index) => {
        if (entry === 'separator')
          return <li key={index} className="context-menu-separator" role="separator" />;
        if (entry.heading)
          return (
            <li key={index} className="context-menu-heading" role="presentation">
              {entry.label}
            </li>
          );
        const sub = entry.submenu;
        return (
          <li
            key={index}
            role="none"
            className="context-menu-entry"
            onPointerEnter={(e) => e.pointerType === 'mouse' && setOpen(sub ? index : undefined)}
          >
            <button
              type="button"
              role={entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={entry.checked}
              className="context-menu-item"
              data-index={index}
              title={entry.help}
              disabled={entry.disabled}
              aria-haspopup={sub ? 'menu' : undefined}
              aria-expanded={sub ? open === index : undefined}
              onClick={(event) => {
                if (sub) {
                  // Mouse hover already opens the submenu. Its following click
                  // must keep it open, while another touch toggles it closed.
                  const tap =
                    event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType === 'touch';
                  return setOpen(tap && open === index ? undefined : index);
                }
                onClose();
                entry.onSelect?.();
              }}
            >
              <span className="context-menu-icon">
                {entry.icon && <Icon name={entry.icon} size={16} />}
                {entry.checked !== undefined && (
                  <svg
                    className="context-menu-check"
                    width="14"
                    height="14"
                    viewBox="0 0 14 14"
                    aria-hidden="true"
                  >
                    <rect x="0.5" y="0.5" width="13" height="13" rx="2" />
                    {entry.checked && <path d="M3 7.2l2.6 2.6L11 4.4" />}
                  </svg>
                )}
                {entry.swatch && (
                  <span className="context-menu-swatch" style={{ background: entry.swatch }} />
                )}
              </span>
              <span className="context-menu-label">{entry.label}</span>
              {entry.shortcut && <span className="context-menu-shortcut">{entry.shortcut}</span>}
              {sub && (
                <svg
                  className="context-menu-arrow"
                  width="6"
                  height="10"
                  viewBox="0 0 6 10"
                  aria-hidden="true"
                >
                  <path d="M1 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.4" />
                </svg>
              )}
            </button>
            {sub && open === index && (
              <SubMenu>
                <MenuList
                  entries={sub}
                  label={entry.label}
                  onClose={onClose}
                  autoFocus
                  onBack={() => {
                    setOpen(undefined);
                    if (list.current)
                      items(list.current)
                        .find((b) => b.dataset.index === String(index))
                        ?.focus();
                  }}
                />
              </SubMenu>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A pop-up menu at (x, y) in the page, as the desktop's right-click menus: items with icons and
 * shortcuts, separators and submenus. It closes on a choice, Escape, or a press outside it.
 */
export function ContextMenu({
  above = false,
  x,
  y,
  label,
  entries,
  onClose,
}: {
  above?: boolean;
  x: number;
  y: number;
  label: string;
  entries: readonly MenuEntry[];
  onClose(): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x, y });

  // Kept within the window, as a native menu flips at its edges.
  useLayoutEffect(() => {
    const box = root.current?.getBoundingClientRect();
    if (!box) return;
    // Pointer positions and DOM rectangles are in viewport pixels, even in a scaled phone shell.
    const scale = root.current?.currentCSSZoom || 1;
    setAt({
      x: Math.max(0, Math.min(x, window.innerWidth - box.width)) / scale,
      y: Math.max(0, Math.min(above ? y - box.height : y, window.innerHeight - box.height)) / scale,
    });
  }, [x, y, above]);

  useEffect(() => {
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node))
        onClose();
    };
    const close = () => onClose();
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', away);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', away);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [onClose]);

  return (
    <div
      className="context-menu"
      ref={root}
      style={{ left: at.x, top: at.y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <MenuList entries={entries} label={label} onClose={onClose} autoFocus />
    </div>
  );
}
