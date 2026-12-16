import { WindowTitle } from '../ui/WindowTitle';
import { useRef, useState } from 'react';
import { usePresets } from '../api/presets';
import type { PlateSequences } from '../api/projects';
import { useT } from '../i18n/store';

type Props = {
  sequences: PlateSequences;
  pending: boolean;
  error?: string;
  save: (value: PlateSequences, done: () => void) => void;
};

export function PlateOrder({ sequences, pending, error, save }: Props) {
  const { t } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(sequences);
  const presets = usePresets();
  const slots = presets.data?.filament.selected ?? [];
  const natural = slots.map((_, i) => i + 1);
  const { first, other } = draft;
  const last = other.at(-1);
  const invalid = other.some(
    ({ from, to }, i) =>
      !Number.isInteger(from) ||
      from < 2 ||
      (i > 0 && from <= (other[i - 1]?.to ?? Infinity)) ||
      (to !== undefined && (!Number.isInteger(to) || to < from)),
  );
  const update = (index: number, patch: Partial<PlateSequences['other'][number]>) =>
    setDraft({ ...draft, other: other.map((row, i) => (i === index ? { ...row, ...patch } : row)) });
  const orderFields = (order: number[], change: (next: number[]) => void) => (
    <div className="order-slots">
      {order.map((id, index) => (
        <label key={index}>
          <span>{index + 1}</span>
          <select
            aria-label={t('Position %s', String(index + 1))}
            value={id}
            onChange={(event) => {
              const slot = Number(event.target.value);
              change(order.map((n) => (n === slot ? id : n === id ? slot : n)));
            }}
          >
            {slots.map((name, i) => (
              <option key={i} value={i + 1}>
                {i + 1} · {name}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
  const custom = sequences.first.length || sequences.other.length;
  return (
    <>
      <button
        className="dialog-close order-open"
        type="button"
        disabled={pending || !slots.length}
        onClick={() => {
          setDraft(sequences);
          dialog.current?.showModal();
        }}
      >
        {t('Filament sequence')} · {custom ? t('Customize') : t('Auto')}
      </button>
      <dialog
        ref={dialog}
        className="printer-dialog setup-wizard plate-order"
        aria-label={t('Filament sequence')}
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <WindowTitle title={t('Filament sequence')} busy={pending} />
        <div className="printer-dialog-body">
          <fieldset disabled={pending}>
            <legend>{t('First layer filament sequence')}</legend>
            <label>
              <input
                type="checkbox"
                checked={!!first.length}
                onChange={(e) => setDraft({ ...draft, first: e.target.checked ? natural : [] })}
              />
              {t('Customize')}
            </label>
            {orderFields(first, (next) => setDraft({ ...draft, first: next }))}
          </fieldset>
          <fieldset disabled={pending}>
            <legend>{t('Other layers filament sequence')}</legend>
            {!other.length && <p>{t('Auto')}</p>}
            {other.map(({ from, to, order }, i) => (
              <section key={i}>
                <div className="order-bounds">
                  <label>
                    {t('From')}
                    <input
                      type="number"
                      min={2}
                      value={from || ''}
                      onChange={(e) => update(i, { from: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    {t('To')}
                    <input
                      type="number"
                      min={from}
                      max={2147483647}
                      value={to ?? ''}
                      placeholder={t('Last layer')}
                      onChange={(e) => update(i, { to: e.target.value ? Number(e.target.value) : undefined })}
                    />
                  </label>
                  <button
                    type="button"
                    className="dialog-close"
                    onClick={() => setDraft({ ...draft, other: other.filter((_, j) => i !== j) })}
                  >
                    {t('Remove')}
                  </button>
                </div>
                {orderFields(order, (next) => update(i, { order: next }))}
              </section>
            ))}
            <button
              className="dialog-close"
              type="button"
              disabled={(!!last && (!last.to || last.to >= 2147483647)) || invalid}
              onClick={() =>
                setDraft({ ...draft, other: [...other, { from: (last?.to ?? 1) + 1, order: natural }] })
              }
            >
              {t('Add layer range')}
            </button>
            {invalid && (
              <p className="dialog-error" role="alert">
                {t('Use ascending, non-overlapping ranges starting at layer 2 or later.')}
              </p>
            )}
          </fieldset>
          {error && (
            <p className="dialog-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="preset-dialog-buttons">
          <button
            className="preset-dialog-button"
            type="button"
            disabled={pending}
            onClick={() => setDraft({ first: [], other: [] })}
          >
            {t('Reset')}
          </button>
          <button
            className="preset-dialog-button"
            type="button"
            disabled={pending}
            onClick={() => dialog.current?.close()}
          >
            {t('Cancel')}
          </button>
          <button
            className="preset-dialog-button preset-dialog-primary"
            type="button"
            disabled={pending || invalid}
            onClick={() => save(draft, () => dialog.current?.close())}
          >
            {t('OK')}
          </button>
        </footer>
      </dialog>
    </>
  );
}
