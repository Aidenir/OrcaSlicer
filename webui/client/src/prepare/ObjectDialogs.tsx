import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { useT } from '../i18n/store';

// Plater::set_number_of_copies(): GetNumberFromUser takes 0 to 1000.
const MAX_INSTANCES = 1000;
// Plater::has_illegal_filename_characters()
const ILLEGAL = /[<>:/\\|?*"]/;

/**
 * A modal dialog with the desktop's header and OK / Cancel buttons, open while it is mounted: its
 * fields start from the values it is mounted with.
 */
export function Dialog({
  title,
  valid = true,
  ok,
  cancel,
  onOk,
  onCancel,
  onClose,
  children,
}: {
  title: string;
  valid?: boolean;
  ok?: string;
  cancel?: string;
  onOk(): void;
  /** The second button; without it, the button only closes the dialog. */
  onCancel?: () => void;
  onClose(): void;
  children: ReactNode;
}) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} className="clone-dialog" aria-label={title} onClose={onClose}>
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
        {children}
        <footer className="dialog-buttons">
          <button type="submit" className="dialog-button dialog-button-ok" disabled={!valid}>
            {ok ?? t('OK')}
          </button>
          <button
            type="button"
            className="dialog-button"
            onClick={() => {
              onCancel?.();
              onClose();
            }}
          >
            {cancel ?? t('Cancel')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

/** Instances > Set number of instances (Plater::set_number_of_copies()). */
export function InstancesDialog({
  count,
  onSet,
  onClose,
}: {
  /** The object's number of instances now. */
  count: number;
  onSet(count: number): void;
  onClose(): void;
}) {
  const { t } = useT();
  const [value, setValue] = useState(String(count));
  const id = useId();
  const n = Math.round(Number(value));
  const valid = value.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= MAX_INSTANCES;
  return (
    <Dialog title={t('Copies of the selected object')} valid={valid} onOk={() => onSet(n)} onClose={onClose}>
      <div className="clone-dialog-body">
        <label htmlFor={id}>{t('Number of copies:')}</label>
        <input
          id={id}
          type="number"
          min={0}
          max={MAX_INSTANCES}
          step={1}
          value={value}
          autoFocus
          onChange={(e) => setValue(e.target.value)}
        />
      </div>
    </Dialog>
  );
}

/**
 * Rename, which the desktop does in the object list's cell; with `plate`, the plate name's Edit Plate
 * Name dialog (PlateNameEditDialog), which takes any name up to 250 characters, none included.
 */
export function RenameDialog({
  name,
  plate,
  onRename,
  onClose,
}: {
  /** The name now. */
  name: string;
  plate?: boolean;
  onRename(name: string): void;
  onClose(): void;
}) {
  const { t } = useT();
  const [value, setValue] = useState(name);
  const id = useId();
  const illegal = !plate && ILLEGAL.test(value);
  return (
    <Dialog
      title={plate ? t('Edit Plate Name') : t('Rename')}
      valid={(plate || value.trim() !== '') && !illegal}
      onOk={() => onRename(value.trim())}
      onClose={onClose}
    >
      <div className="clone-dialog-body rename-dialog-body">
        <label htmlFor={id}>{plate ? t('Plate name') : t('Name')}</label>
        <input
          id={id}
          type="text"
          value={value}
          maxLength={plate ? 250 : undefined}
          autoFocus
          aria-invalid={illegal || undefined}
          onChange={(e) => setValue(e.target.value)}
        />
        {illegal && (
          <p className="rename-dialog-error" role="alert">
            {t('Invalid name, the following characters are not allowed:')} {'<>:/\\|?*"'}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Split to objects' question when a piece floats (Plater::priv::split_object()): Yes keeps the pieces'
 * height and turns Auto Drop off for them, No lets them drop. Escape splits nothing.
 */
export function KeepZDialog({ onAnswer, onClose }: { onAnswer(keep: boolean): void; onClose(): void }) {
  const { t } = useT();
  return (
    <Dialog
      title={t('Object with floating parts was detected')}
      ok={t('Yes')}
      cancel={t('No')}
      onOk={() => onAnswer(true)}
      onCancel={() => onAnswer(false)}
      onClose={onClose}
    >
      <p className="question-dialog-text">{t('Disable Auto-Drop to preserve Z positioning?\n').trim()}</p>
    </Dialog>
  );
}

// double_to_string(value, 2): at most two decimals, without trailing zeros.
const mm = (value: number) => String(Number(value.toFixed(2)));

/**
 * PrimitiveSizeDialog: the dimensions of a shape before Add Part / Add Modifier / … adds it. Uniform scale
 * changes the others in proportion; Save these settings as default keeps the size for the shape.
 */
export function PrimitiveSizeDialog({
  title,
  fields,
  onAdd,
  onClose,
}: {
  /** The shape's translated name. */
  title: string;
  fields: readonly { label: string; value: number }[];
  onAdd(size: number[], saveAsDefault: boolean): void;
  onClose(): void;
}) {
  const { t } = useT();
  const id = useId();
  const [texts, setTexts] = useState(() => fields.map((f) => mm(f.value)));
  // The last valid value of each field, which Uniform scale scales from.
  const [last, setLast] = useState(() => fields.map((f) => f.value));
  const [uniform, setUniform] = useState(false);
  const [save, setSave] = useState(false);
  const values = texts.map((text) => Number(text.trim().replace(',', '.')));
  // PrimitiveSizeDialog::read_values(): the first field that is not a size, and why.
  const bad = values.findIndex((v, i) => texts[i]!.trim() === '' || !Number.isFinite(v) || v <= 0);
  const problem =
    bad < 0
      ? undefined
      : Number.isFinite(values[bad]) && texts[bad]!.trim() !== ''
        ? t('The size must be greater than zero')
        : t('Invalid numeric input.');
  const change = (index: number, text: string) => {
    const value = Number(text.trim().replace(',', '.'));
    const next = [...texts];
    next[index] = text;
    if (text.trim() !== '' && Number.isFinite(value) && value > 0) {
      const scaled = [...last];
      if (uniform)
        scaled.forEach((v, i) => {
          if (i === index) return;
          scaled[i] = (v * value) / last[index]!;
          next[i] = mm(scaled[i]!);
        });
      scaled[index] = value;
      setLast(scaled);
    }
    setTexts(next);
  };
  return (
    <Dialog title={title} valid={bad < 0} onOk={() => onAdd(values, save)} onClose={onClose}>
      <div className="clone-dialog-body primitive-size-body">
        {fields.map((field, i) => (
          <div key={field.label} className="primitive-size-row">
            <label htmlFor={`${id}-${i}`}>{field.label}</label>
            <span className="primitive-size-input">
              <input
                id={`${id}-${i}`}
                type="text"
                inputMode="decimal"
                value={texts[i]}
                autoFocus={i === 0}
                onFocus={i === 0 ? (e) => e.target.select() : undefined}
                aria-invalid={i === bad || undefined}
                onChange={(e) => change(i, e.target.value)}
              />
              <span>{t('mm')}</span>
            </span>
          </div>
        ))}
        {problem && (
          <p className="rename-dialog-error" role="alert">
            {problem}
          </p>
        )}
        {fields.length > 1 && (
          <label
            className="primitive-size-check"
            title={t('Changing one dimension changes the others in proportion.')}
          >
            <input type="checkbox" checked={uniform} onChange={(e) => setUniform(e.target.checked)} />
            {t('Uniform scale')}
          </label>
        )}
        <label
          className="primitive-size-check"
          title={t(
            'If enabled, these dimensions are used for this shape from now on, also when this dialog is not shown.',
          )}
        >
          <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
          {t('Save these settings as default')}
        </label>
      </div>
    </Dialog>
  );
}
