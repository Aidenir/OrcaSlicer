import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons.gen';

interface Choice {
  value: string;
  label: string;
  icon?: IconName;
}

interface Props {
  id: string;
  label: string;
  choices: Choice[];
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

// Native option menus cannot consistently display SVGs. Use the top layer so
// the list can extend outside a scrolling sidebar, sheet or settings dialog.
export function IconSelect({ id, label, choices, value, disabled, onChange }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef({ text: '', time: 0 });
  const [active, setActive] = useState(-1);
  const selected = choices.findIndex((choice) => choice.value === value);
  const current = choices[selected];
  const open = active >= 0;
  const listId = id + '-list';

  useLayoutEffect(() => {
    if (!open) return;
    const menu = list.current!;
    const place = () => {
      const box = button.current!.getBoundingClientRect();
      const scale = menu.getBoundingClientRect().width / menu.offsetWidth || 1;
      const below = window.innerHeight - box.bottom - 10;
      const above = box.top - 10;
      const up = below < menu.scrollHeight * scale && above > below;
      menu.style.maxHeight = Math.max(0, (up ? above : below) / scale) + 'px';
      const { width, height } = menu.getBoundingClientRect();
      menu.style.left = Math.max(6, Math.min(box.left, window.innerWidth - width - 6)) / scale + 'px';
      menu.style.top = (up ? box.top - height - 3 : box.bottom + 3) / scale + 'px';
    };
    place();
    const dismiss = (event: Event) => {
      if (event.target !== menu) menu.hidePopover();
    };
    window.addEventListener('resize', place);
    document.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', dismiss, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (disabled) list.current?.hidePopover();
    else if (open) list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, disabled, open]);

  const choose = (choice: Choice) => {
    list.current?.hidePopover();
    button.current?.focus({ preventScroll: true });
    if (!disabled && value !== choice.value) onChange(choice.value);
  };
  const keyDown = (event: KeyboardEvent) => {
    const key = event.key;
    // Keep menu navigation and typing out of the plate and settings shortcuts.
    event.stopPropagation();
    if (open && key === 'Escape') {
      event.preventDefault();
      list.current?.hidePopover();
      return;
    }
    if (key.length === 1 && key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const time = performance.now();
      const prefix = time - search.current.time < 700 ? search.current.text : '';
      const text = prefix + key.toLocaleLowerCase();
      search.current = { text, time };
      const match = choices.findIndex((choice) => choice.label.toLocaleLowerCase().startsWith(text));
      if (match >= 0) {
        if (!open) list.current?.showPopover();
        setActive(match);
      }
      return;
    }
    if (key === 'Tab') {
      list.current?.hidePopover();
      return;
    }
    if (open && (key === 'Enter' || key === ' ')) {
      event.preventDefault();
      if (choices[active]) choose(choices[active]);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    if (!open) list.current?.showPopover();
    const last = choices.length - 1;
    const start = open ? active : selected;
    if (key === 'Home') setActive(0);
    else if (key === 'End') setActive(last);
    else setActive(Math.min(last, Math.max(0, start + (key === 'ArrowDown' ? 1 : -1))));
  };

  return (
    <>
      <button
        id={id}
        type="button"
        className="setting-select icon-select"
        role="combobox"
        aria-label={label}
        aria-controls={listId}
        aria-expanded={open}
        aria-activedescendant={open ? listId + active : undefined}
        popoverTarget={listId}
        ref={button}
        disabled={disabled}
        onKeyDown={keyDown}
      >
        {current?.icon && <Icon name={current.icon} size={20} />}
        <span className="icon-select-text">{current?.label ?? value}</span>
        <Icon name="drop_down" size={12} />
      </button>
      <div
        popover="auto"
        ref={list}
        id={listId}
        role="listbox"
        aria-label={label}
        className="icon-select-list"
        title=""
        onToggle={(e) =>
          setActive((prev) => (e.newState === 'open' ? (prev < 0 ? Math.max(selected, 0) : prev) : -1))
        }
        onMouseDown={(e) => e.preventDefault()}
      >
        {open &&
          choices.map((choice, i) => (
            <div
              key={choice.value}
              role="option"
              id={listId + i}
              aria-selected={i === selected}
              data-active={active === i}
              onClick={() => choose(choice)}
            >
              <span aria-hidden="true">{i === selected ? '✓' : ''}</span>
              {choice.icon ? <Icon name={choice.icon} size={24} /> : <span />}
              <span>{choice.label}</span>
            </div>
          ))}
      </div>
    </>
  );
}
