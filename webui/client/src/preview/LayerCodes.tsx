import { useEffect, useId, useRef, useState } from 'react';

import { format } from '../i18n/format';
import { useT } from '../i18n/store';
import { ContextMenu, type MenuEntry } from '../ui/ContextMenu';
import { addCode, addCustomGcode, deleteTick, type SliderMode, type Tick } from './layerCodes';

/** What the layer slider's menus work on. */
export interface LayerCodesState {
  ticks: Tick[];
  mode: SliderMode;
  /** The filaments' colours, one per filament. */
  colors: readonly string[];
  /** The printer's template G-code: Add Custom Template shows only when it has one. */
  templateGcode: string;
  /** A plate printed by object takes no codes. */
  byObject: boolean;
  /** Stores the new codes. */
  onChange(ticks: Tick[]): void;
}

/** A modal dialog as the desktop's ImGui pop-ups: a title, a body, OK and Cancel. */
function CodeDialog({
  title,
  valid,
  onOk,
  onClose,
  children,
}: {
  title: string;
  valid: boolean;
  onOk(): void;
  onClose(): void;
  children: React.ReactNode;
}) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} className="clone-dialog layer-code-dialog" aria-label={title} onClose={onClose}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          onOk();
          onClose();
        }}
      >
        <header className="dialog-header">
          <h2>{title}</h2>
        </header>
        <div className="layer-code-dialog-body">{children}</div>
        <footer className="dialog-buttons">
          <button type="submit" className="dialog-button dialog-button-ok" disabled={!valid}>
            {t('OK')}
          </button>
          <button type="button" className="dialog-button" onClick={onClose}>
            {t('Cancel')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

/** IMSlider::render_input_custom_gcode: the G-code to insert before the layer. */
export function CustomGcodeDialog({
  initial,
  onOk,
  onClose,
}: {
  initial: string;
  onOk(gcode: string): void;
  onClose(): void;
}) {
  const { t } = useT();
  const [text, setText] = useState(initial);
  const id = useId();
  return (
    <CodeDialog title={t('Custom G-code')} valid={text.length > 0} onOk={() => onOk(text)} onClose={onClose}>
      <label htmlFor={id}>{t('Enter Custom G-code used on current layer:')}</label>
      <textarea
        id={id}
        rows={6}
        value={text}
        autoFocus
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
      />
    </CodeDialog>
  );
}

/** IMSlider::render_go_to_layer_dialog: a layer number, from 1, to move the selected handle to. */
export function JumpToLayerDialog({
  max,
  onOk,
  onClose,
}: {
  /** The highest layer, from 0. */
  max: number;
  onOk(layer: number): void;
  onClose(): void;
}) {
  const { t } = useT();
  const [text, setText] = useState('');
  const id = useId();
  const layer = Number(text) - 1;
  const valid = /^\d+$/.test(text) && layer >= 0 && layer <= max;
  return (
    <CodeDialog title={t('Jump to layer')} valid={valid} onOk={() => onOk(layer)} onClose={onClose}>
      <label htmlFor={id}>{`${t('Please enter the layer number.')} (1 - ${max + 1}):`}</label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        value={text}
        autoFocus
        onChange={(e) => setText(e.target.value)}
      />
    </CodeDialog>
  );
}

/**
 * The layer slider's menu for the selected handle's layer (IMSlider::render_add_menu and
 * render_edit_menu), with its two dialogs: what can be added to a layer without a code, what can be done
 * to the code of a layer that has one.
 */
export function LayerCodeMenu({
  at,
  layer,
  max,
  codes,
  onJump,
  onClose,
}: {
  at: { x: number; y: number };
  layer: number;
  max: number;
  codes: LayerCodesState;
  onJump(layer: number): void;
  onClose(): void;
}) {
  const { t } = useT();
  const [dialog, setDialog] = useState<'custom' | 'jump'>();
  const tick = codes.ticks.find((c) => c.tick === layer);
  const add = (type: Tick['type'], extruder = -1) => {
    const next = addCode(codes.ticks, layer, type, codes.mode, codes.colors, extruder);
    if (next) codes.onChange(next);
  };
  const filaments = codes.colors.length;
  const changeFilament = (help?: string): MenuEntry => ({
    label: t('Change Filament'),
    disabled: codes.byObject || !codes.mode.canChangeColor,
    submenu: codes.colors.map((color, i) => ({
      label: format(t('Filament %d'), i + 1),
      help,
      swatch: color,
      onSelect: () => add('ToolChange', i + 1),
    })),
  });

  let entries: MenuEntry[] = [];
  if (!tick) {
    const enabled = !codes.byObject;
    entries = [
      {
        label: t('Add Pause'),
        help: t('Insert a pause command at the beginning of this layer.'),
        disabled: !enabled,
        onSelect: () => add('PausePrint'),
      },
      {
        label: t('Add Custom G-code'),
        help: t('Insert custom G-code at the beginning of this layer.'),
        disabled: !enabled,
        onSelect: () => setDialog('custom'),
      },
      ...(codes.templateGcode
        ? [
            {
              label: t('Add Custom Template'),
              help: t('Insert template custom G-code at the beginning of this layer.'),
              disabled: !enabled,
              onSelect: () => add('Template'),
            },
          ]
        : []),
      { label: t('Jump to layer'), onSelect: () => setDialog('jump') },
      ...(filaments > 1 ? [changeFilament(t('Change filament at the beginning of this layer.'))] : []),
    ];
  } else if (tick.type === 'PausePrint') {
    entries = [{ label: t('Delete Pause'), onSelect: () => codes.onChange(deleteTick(codes.ticks, layer)) }];
  } else if (tick.type === 'Template') {
    if (codes.templateGcode)
      entries = [
        {
          label: t('Delete Custom Template'),
          onSelect: () => codes.onChange(deleteTick(codes.ticks, layer)),
        },
      ];
  } else if (tick.type === 'Custom') {
    entries = [
      { label: t('Edit Custom G-code'), onSelect: () => setDialog('custom') },
      { label: t('Delete Custom G-code'), onSelect: () => codes.onChange(deleteTick(codes.ticks, layer)) },
    ];
  } else if (tick.type === 'ToolChange' && filaments > 1) {
    entries = [
      changeFilament(),
      { label: t('Delete Filament Change'), onSelect: () => codes.onChange(deleteTick(codes.ticks, layer)) },
    ];
  }

  // The menu closes when an item is chosen; a dialog it opened stays until it is answered.
  const [menu, setMenu] = useState(entries.length > 0);
  useEffect(() => {
    if (!menu && !dialog) onClose();
  }, [menu, dialog, onClose]);

  return (
    <>
      {menu && (
        <ContextMenu x={at.x} y={at.y} label={t('Layer')} entries={entries} onClose={() => setMenu(false)} />
      )}
      {dialog === 'custom' && (
        <CustomGcodeDialog
          initial={tick?.type === 'Custom' ? tick.extra : ''}
          onOk={(gcode) => codes.onChange(addCustomGcode(codes.ticks, layer, gcode, codes.mode))}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog === 'jump' && (
        <JumpToLayerDialog max={max} onOk={onJump} onClose={() => setDialog(undefined)} />
      )}
    </>
  );
}
