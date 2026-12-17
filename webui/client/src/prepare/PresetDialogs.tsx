import { ApiError } from '../api/client';
import { isVector, splitStrings, joinStrings } from '../settings/values';
import { WindowTitle } from '../ui/WindowTitle';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

import {
  checkPresetName,
  useComparePreset,
  useEditConfig,
  useEditedConfig,
  useSavePreset,
  type EditableType,
  type PresetNameCheck,
  type PresetSummary,
} from '../api/presets';
import { useT } from '../i18n/store';
import { useConfigSchema } from '../settings/layout';
import { Icon } from '../ui/Icon';
import { nameMessage, proposedName, typeTitle } from './presetNames';

/** A modal dialog drawn as the desktop's small dialogs: a title bar, a body and a row of buttons. */
function Modal({
  open,
  title,
  className,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={['preset-dialog', className].filter(Boolean).join(' ')}
      aria-label={title}
      // Escape cancels the dialog: its owner closes it. A dialog the owner closes tells nobody, so
      // that no choice is made by closing; nor does a dialog opened over this one.
      onCancel={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {className === 'unsaved-dialog' ? (
        <WindowTitle title={title} footerClose onClose={onClose} />
      ) : (
        <header className="dialog-header">
          <h2>{title}</h2>
        </header>
      )}
      {open && children}
    </dialog>
  );
}

/**
 * The desktop's SavePresetDialog for one preset: the name to save under, checked by the server as it
 * is typed. `onSaved` gets the name saved under.
 */
export function SavePresetDialog({
  type,
  open,
  preset,
  selected,
  onClose,
  onSaved,
  rename = false,
}: {
  type: EditableType;
  open: boolean;
  preset: PresetSummary | undefined;
  selected: string;
  onClose: () => void;
  rename?: boolean;
  onSaved?: (name: string) => void;
}) {
  const tr = useT();
  const { t } = tr;
  const save = useSavePreset(type, rename ? selected : undefined);
  const [name, setName] = useState('');
  const [check, setCheck] = useState<{ name: string; result: PresetNameCheck }>();
  const [wasOpen, setWasOpen] = useState(false);

  // Each time the dialog opens it proposes a name afresh.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName(rename ? selected : proposedName(tr, preset, selected));
      setCheck(undefined);
      save.reset();
    }
  }

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      checkPresetName(type, name, controller.signal).then(
        (result) => setCheck({ name, result }),
        () => undefined,
      );
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, type, name]);

  const current = check?.name === name ? check.result : undefined;
  const lines = current ? nameMessage(t, current, name) : [];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (current?.status !== 'valid' && current?.status !== 'warning') return;
    save.mutate(name, {
      onSuccess: () => {
        onClose();
        onSaved?.(name);
      },
    });
  };

  return (
    <Modal open={open} title={rename ? t('Rename') : t('Save preset')} onClose={onClose}>
      <form className="preset-dialog-body" onSubmit={submit}>
        <label className="preset-dialog-label">
          <span>{rename ? t('Rename') : t('Save %s as', typeTitle(t, type))}</span>
          <input
            className="preset-dialog-input"
            value={name}
            autoFocus
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {lines.length > 0 && (
          <p className={`preset-dialog-check preset-dialog-${current?.status}`} role="status">
            {current?.status === 'invalid' && <Icon name="cross" size={14} />}
            {current?.status === 'warning' && <Icon name="obj_warning" size={14} />}
            <span>{lines.join('\n')}</span>
          </p>
        )}
        {save.isError && <p className="dialog-error">{save.error.message}</p>}
        <footer className="preset-dialog-buttons">
          <button
            type="submit"
            className="preset-dialog-button preset-dialog-primary"
            disabled={
              !current ||
              current.status === 'invalid' ||
              save.isPending ||
              (rename && (name === selected || current.status === 'warning'))
            }
          >
            {rename ? t('Rename') : t('Save')}
          </button>
          <button type="button" className="preset-dialog-button" onClick={onClose}>
            {t('Cancel')}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

export type UnsavedChoice = 'transfer' | 'discard' | 'save';

/**
 * The desktop's UnsavedChangesDialog, asked when another preset is selected over unsaved changes: the
 * changed settings with their new values, and Transfer (processes only), Discard, Save or Cancel.
 */
export function UnsavedChangesDialog({
  type,
  open,
  preset,
  target,
  modified,
  busy,
  onChoose,
  onClose,
}: {
  type: EditableType;
  open: boolean;
  /** The edited preset. */
  preset: string;
  /** The preset to switch to. */
  target: string;
  modified: readonly string[];
  busy?: boolean;
  onChoose: (choice: UnsavedChoice) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const schema = useConfigSchema();
  const config = useEditedConfig(type, open);
  const transfer = type === 'print';
  const options = schema.data?.options ?? {};
  const values = config.data?.values ?? {};

  return (
    <Modal open={open} title={t('Transfer or discard changes')} className="unsaved-dialog" onClose={onClose}>
      <div className="preset-dialog-body">
        <p className="unsaved-dialog-message">
          {t('You have changed some settings of preset "%1%".', preset)}
          {'\n'}
          {(transfer
            ? t(
                '\nYou can save or discard the preset values you have modified, or choose to transfer the values you have modified to the new preset.',
              )
            : t('\nYou can save or discard the preset values you have modified.')
          ).trim()}
        </p>
        <table className="unsaved-dialog-list">
          <thead>
            <tr>
              <th>{typeTitle(t, type)}</th>
              <th>{t('New Value')}</th>
            </tr>
          </thead>
          <tbody>
            {modified.map((key) => {
              const option = options[key];
              return (
                <tr key={key}>
                  <td>{option ? t(option.full_label || option.label) : key}</td>
                  <td className="unsaved-dialog-value">{values[key] ?? ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <footer className="preset-dialog-buttons">
          {transfer && (
            <button
              type="button"
              className="preset-dialog-button"
              disabled={busy}
              title={t(
                'All "New Value" settings modified in\n"%1%"\nwill be transferred to\n"%2%".',
                preset,
                target,
              )}
              onClick={() => onChoose('transfer')}
            >
              <Icon name="menu_paste" size={14} />
              {t('Transfer')}
            </button>
          )}
          <button
            type="button"
            className="preset-dialog-button"
            disabled={busy}
            title={t('Switch to\n"%1%"\ndiscarding any changes made in\n"%2%".', target, preset)}
            onClick={() => onChoose('discard')}
          >
            {t('Discard')}
          </button>
          <button
            type="button"
            className="preset-dialog-button preset-dialog-primary"
            disabled={busy}
            title={t(
              'All "New Value" settings are saved in\n"%1%"\nand "%2%" will open without any changes.',
              preset,
              target,
            )}
            onClick={() => onChoose('save')}
          >
            <Icon name="save" size={14} />
            {t('Save')}
          </button>
          <button type="button" className="preset-dialog-button" disabled={busy} onClick={onClose}>
            {t('Cancel')}
          </button>
        </footer>
      </div>
    </Modal>
  );
}

/** A question with Yes and No, as the desktop's MessageDialog with wxYES_NO asks it. */
export function ConfirmDialog({
  open,
  title,
  message,
  busy,
  error,
  onYes,
  onClose,
}: {
  open: boolean;
  title: string;
  message: string;
  busy?: boolean;
  error?: string;
  onYes: () => void;
  onClose: () => void;
}) {
  const { t } = useT();
  return (
    <Modal open={open} title={title} onClose={onClose}>
      <div className="preset-dialog-body">
        <p className="unsaved-dialog-message">{message}</p>
        {error && <p className="dialog-error">{error}</p>}
        <footer className="preset-dialog-buttons">
          <button
            type="button"
            className="preset-dialog-button preset-dialog-primary"
            disabled={busy}
            onClick={onYes}
          >
            {t('Yes')}
          </button>
          <button type="button" className="preset-dialog-button" autoFocus onClick={onClose}>
            {t('No')}
          </button>
        </footer>
      </div>
    </Modal>
  );
}

export function ComparePresetsDialog({
  type,
  selected,
  presets,
  onClose,
}: {
  type: EditableType;
  selected: string;
  presets: readonly PresetSummary[];
  onClose: () => void;
}) {
  const { t } = useT();
  const [name, setName] = useState(selected);
  const schema = useConfigSchema();
  const [target, setTarget] = useState('');
  const [checked, setChecked] = useState(new Set<string>());
  const comparison = useComparePreset(type, name, target || undefined);
  const edit = useEditConfig(type);
  function reset() {
    setChecked(new Set());
    edit.reset();
  }
  const rows =
    comparison.data?.flatMap((row) => {
      const option = schema.data?.options[row.key];
      const scalar = [{ ...row, id: row.key, index: undefined as number | undefined }];
      if (
        !option ||
        !isVector(option.type) ||
        option.type === 'points' ||
        (option.type === 'strings' && !row.key.endsWith('_gcode'))
      )
        return scalar;
      const elements = (v: string) =>
        option.type === 'strings' ? splitStrings(v).map((s) => joinStrings([s])) : v.split(',');
      const old = elements(row.saved),
        current = elements(row.edited);
      if (old.length !== current.length || old.length < 2) return scalar;
      return old.flatMap((v, i) =>
        v === current[i]
          ? []
          : [{ key: row.key, id: row.key + '#' + i, index: i, saved: v, edited: current[i]! }],
      );
    }) ?? [];
  const transfer = async () => {
    const changes = rows
      .filter((row) => checked.has(row.id))
      .map(({ key, saved, index }) => ({ key, value: saved, index }));
    if (!changes.length || target) return;
    const answers: Record<string, boolean> = {};
    let generation: number | undefined;
    for (;;) {
      try {
        await edit.mutateAsync({ changes, answers, generation });
        onClose();
        return;
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'config_question') return;
        const question = error.body as {
          message: string;
          detail?: string;
          limit?: number;
          id: string;
          generation: number;
        };
        if (
          question.id in answers ||
          !window.confirm(
            [
              t(question.message),
              question.detail ? t(question.detail).replace('%g', String(question.limit)) : '',
            ].join('\n'),
          )
        ) {
          edit.reset();
          return;
        }
        generation = question.generation;
        answers[question.id] = true;
      }
    }
  };
  return (
    <Modal open title={t('Compare presets')} className="unsaved-dialog" onClose={onClose}>
      <div className="preset-dialog-body">
        <select
          aria-label={t('Old Value')}
          className="preset-dialog-input"
          value={name}
          disabled={edit.isPending}
          onChange={(event) => {
            reset();
            setName(event.target.value);
          }}
        >
          {presets.map((preset) => (
            <option key={preset.name} value={preset.name}>
              {preset.name}
            </option>
          ))}
        </select>
        <select
          className="preset-dialog-input"
          aria-label={t('New Value')}
          value={target}
          disabled={edit.isPending}
          onChange={(event) => {
            reset();
            setTarget(event.target.value);
          }}
        >
          <option value="">{selected} *</option>
          {presets.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name}
            </option>
          ))}
        </select>
        {edit.error && <p role="alert">{edit.error.message}</p>}
        {comparison.isPending && <p>{t('Loading')}…</p>}
        {comparison.isError && <p role="alert">{comparison.error.message}</p>}
        {comparison.data?.length === 0 && <p>{t('No differences')}</p>}
        {!!comparison.data?.length && (
          <div className="comparison-scroll">
            <table className="unsaved-dialog-list">
              <thead>
                <tr>
                  <th>{typeTitle(t, type)}</th>
                  <th>{t('Old Value')}</th>
                  <th>
                    {t('New Value')} · {target || selected}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const option = schema.data?.options[row.key];
                  return (
                    <tr key={row.id}>
                      <td title={row.key}>
                        <label>
                          {!target &&
                            option &&
                            !option.readonly &&
                            ![
                              'inherits',
                              'printer_settings_id',
                              'print_settings_id',
                              'filament_settings_id',
                            ].includes(row.key) && (
                              <input
                                type="checkbox"
                                disabled={edit.isPending}
                                checked={checked.has(row.id)}
                                onChange={(e) => {
                                  const next = new Set(checked);
                                  if (e.target.checked) next.add(row.id);
                                  else next.delete(row.id);
                                  setChecked(next);
                                }}
                              />
                            )}
                          {option ? t(option.full_label || option.label) : row.key}
                          {row.index !== undefined ? ' ' + (row.index + 1) : ''}
                        </label>
                      </td>
                      <td>{row.saved}</td>
                      <td>{row.edited}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <footer className="preset-dialog-buttons">
          {!target && (
            <button
              type="button"
              className="preset-dialog-button"
              disabled={!checked.size || edit.isPending || comparison.isFetching}
              onClick={() => void transfer()}
            >
              {t('Transfer')}
            </button>
          )}
          <button type="button" className="preset-dialog-button" onClick={onClose}>
            {t('Close')}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
