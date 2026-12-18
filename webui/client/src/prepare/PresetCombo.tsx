import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { groupPresets, type PresetSummary } from '../api/presets';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';

/** An entry after the presets that opens a dialog, as the desktop's "-- Add/Remove … --" entries. */
export interface ComboAction {
  label: string;
  onSelect: () => void;
}

interface TrayOption {
  slot: string;
  color?: string;
  label: string;
  onSelect?: () => void;
}

interface Props {
  trays?: () => { heading: string; options: TrayOption[] }[];
  label: string;
  presets: readonly PresetSummary[];
  selected: string;
  /** The selected preset has unsaved changes. */
  dirty?: boolean;
  disabled?: boolean;
  /** List the system presets under their vendors, as the desktop's printer and filament boxes do. */
  byVendor?: boolean;
  actions?: readonly ComboAction[];
  /** Drawn before the selection inside the box, such as a filament's colour. */
  before?: ReactNode;
  className?: string;
  onSelect: (name: string) => void;
}

type Row =
  | { kind: 'tray'; option: TrayOption }
  | { kind: 'heading'; label: string }
  | { kind: 'vendor'; vendor: string; open: boolean }
  | { kind: 'preset'; preset: PresetSummary; nested: boolean }
  | { kind: 'action'; action: ComboAction };

/**
 * A preset combo box drawn as the desktop's PlaterPresetComboBox: the user's presets, then the system
 * presets under a "System presets" heading (by vendor where the desktop groups them), then entries
 * such as "-- Select/Remove printers (system presets) --".
 */
export function PresetCombo({
  label,
  presets,
  selected,
  dirty,
  disabled,
  byVendor,
  actions = [],
  trays,
  before,
  className,
  onSelect,
}: Props) {
  const { t } = useT();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const selectedPreset = presets.find((p) => p.name === selected);
  const [openVendors, setOpenVendors] = useState<ReadonlySet<string>>(new Set());

  const { system, user } = groupPresets(presets);
  const rows: Row[] = [];
  const groups = open && trays ? trays() : [];
  for (const group of groups) {
    rows.push({ kind: 'heading', label: group.heading });
    for (const option of group.options) rows.push({ kind: 'tray', option });
  }
  if (user.length > 0) {
    rows.push({ kind: 'heading', label: t('User presets') });
    for (const preset of user) rows.push({ kind: 'preset', preset, nested: false });
  }
  if (system.length > 0) {
    rows.push({ kind: 'heading', label: t('System presets') });
    const vendors = [...new Set(system.map((p) => p.vendor))];
    if (byVendor && vendors.length > 1) {
      for (const vendor of vendors) {
        const isOpen = openVendors.has(vendor);
        rows.push({ kind: 'vendor', vendor, open: isOpen });
        if (isOpen)
          for (const preset of system.filter((p) => p.vendor === vendor))
            rows.push({ kind: 'preset', preset, nested: true });
      }
    } else for (const preset of system) rows.push({ kind: 'preset', preset, nested: false });
  }
  for (const action of actions) rows.push({ kind: 'action', action });
  const interactive = rows
    .map((r, i) => (r.kind === 'heading' || (r.kind === 'tray' && !r.option.onSelect) ? -1 : i))
    .filter((i) => i >= 0);

  const show = () => {
    if (disabled) return;
    // The vendor of the selection starts open, as the desktop opens the box on its selection.
    if (selectedPreset) setOpenVendors((v) => new Set([...v, selectedPreset.vendor]));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setActive(-1);
  };

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useEffect(() => {
    if (!open || (active < 0 && groups.length)) return;
    const at =
      active >= 0 ? active : rows.findIndex((r) => r.kind === 'preset' && r.preset.name === selected);
    list.current?.querySelector(`[data-row="${at}"]`)?.scrollIntoView({ block: 'nearest' });
    // Only when the box opens or the active row moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active]);

  const activate = (i: number) => {
    const row = rows[i];
    if (!row || (row.kind === 'tray' && !row.option.onSelect)) return;
    if (row.kind === 'vendor') {
      setOpenVendors((v) => {
        const next = new Set(v);
        if (!next.delete(row.vendor)) next.add(row.vendor);
        return next;
      });
      return;
    }
    close();
    if (row.kind === 'preset' && row.preset.name !== selected) onSelect(row.preset.name);
    if (row.kind === 'tray') row.option.onSelect?.();
    if (row.kind === 'action') row.action.onSelect();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    const pos = interactive.indexOf(active);
    const move = (to: number) => {
      e.preventDefault();
      setActive(interactive[Math.max(0, Math.min(interactive.length - 1, to))] ?? -1);
    };
    if (e.key === 'ArrowDown') move(pos < 0 ? 0 : pos + 1);
    else if (e.key === 'ArrowUp') move(pos < 0 ? interactive.length - 1 : pos - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(interactive.length - 1);
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (active >= 0) activate(active);
    } else if (e.key === 'Escape' || e.key === 'Tab') close();
  };

  const text = selectedPreset?.label ?? selected;
  return (
    <div ref={root} className={['preset-combo', className].filter(Boolean).join(' ')}>
      <button
        type="button"
        role="combobox"
        className="preset-combo-box"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
        title={selected}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={onKeyDown}
      >
        {before}
        <span className="preset-combo-text">
          {text}
          {dirty && '*'}
        </span>
        <Icon name="drop_down" size={14} className="preset-combo-arrow" />
      </button>
      {open && (
        <div
          ref={list}
          id={`${id}-list`}
          role="listbox"
          aria-label={label}
          className="preset-combo-list"
          // Clicks in the list keep the focus on the box, which handles the keys.
          onMouseDown={(e) => e.preventDefault()}
        >
          {rows.map((row, i) => {
            const rowId = `${id}-${i}`;
            const cls = (base: string) => (i === active ? `${base} preset-combo-active` : base);
            if (row.kind === 'heading')
              return (
                <div key={i} role="presentation" className="preset-combo-heading">
                  {row.label}
                </div>
              );
            if (row.kind === 'tray') {
              const { slot, color, label, onSelect } = row.option;
              return (
                <div
                  key={i}
                  id={rowId}
                  data-row={i}
                  role="option"
                  aria-selected={false}
                  aria-disabled={!onSelect}
                  title={onSelect ? label : t('No compatible preset')}
                  className={cls('preset-combo-item')}
                  onClick={() => activate(i)}
                >
                  <span className="tray-badge" style={{ backgroundColor: color, color: trayInk(color) }}>
                    {slot}
                  </span>
                  <span className="preset-combo-text">{label}</span>
                </div>
              );
            }
            if (row.kind === 'vendor')
              return (
                <div
                  key={i}
                  id={rowId}
                  data-row={i}
                  role="option"
                  aria-selected={false}
                  aria-expanded={row.open}
                  className={cls('preset-combo-vendor')}
                  onClick={() => activate(i)}
                >
                  <span>{row.vendor}</span>
                  <Icon name="drop_down" size={12} className={row.open ? undefined : 'preset-combo-closed'} />
                </div>
              );
            if (row.kind === 'action')
              return (
                <div
                  key={i}
                  id={rowId}
                  data-row={i}
                  role="option"
                  aria-selected={false}
                  className={cls('preset-combo-action')}
                  onClick={() => activate(i)}
                >
                  <Icon name="edit" size={14} />
                  <span>{`-- ${row.action.label} --`}</span>
                </div>
              );
            const isSelected = row.preset.name === selected;
            return (
              <div
                key={i}
                id={rowId}
                data-row={i}
                role="option"
                aria-selected={isSelected}
                title={row.preset.name}
                className={cls(row.nested ? 'preset-combo-item preset-combo-nested' : 'preset-combo-item')}
                onClick={() => activate(i)}
              >
                {row.preset.label}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function trayInk(color?: string) {
  if (!color) return;
  const channel = (i: number) => parseInt(color.slice(i, i + 2), 16);
  return 0.299 * channel(1) + 0.587 * channel(3) + 0.114 * channel(5) > 140 ? '#111' : '#fff';
}
