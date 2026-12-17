import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n/store';
import type { components } from '../api/schema.gen';
import type { Devices } from '../device/state';
import type { Plan } from './ams';

export type CentauriOptions = components['schemas']['CentauriOptions'];

// What the user changed in the send window. It lives in the dialog, so a Canvas update
// that re-creates the review keeps it.
export type CentauriChoices = { bed?: 'A' | 'B'; leveling?: boolean; timelapse?: boolean };

export function CentauriReview({
  device,
  item,
  actions,
  choices,
  onChoices,
  onStart,
}: {
  device: Devices[number];
  item: Plan['items'][number];
  actions: HTMLElement;
  choices: CentauriChoices;
  onChoices: (change: CentauriChoices) => void;
  onStart: (options: CentauriOptions) => void;
}) {
  const { t } = useT();
  const materials = item.materials ?? [];
  const { state } = device;
  const trays = state.canvas ?? [];
  // Only a textured or a smooth slice has a matching plate; any other surface is chosen by hand.
  // A plan without a surface keeps the textured plate.
  const matchingBed =
    item.bed_type === 'hot_plate'
      ? 'B'
      : !item.bed_type || item.bed_type === 'textured_plate'
        ? 'A'
        : undefined;
  const bed = choices.bed ?? matchingBed;
  const leveling = choices.leveling ?? true;
  const timelapse = choices.timelapse ?? false;
  const [external, setExternal] = useState(false);
  const [selected, setSelected] = useState(() =>
    materials.map((m) => {
      const matches = trays.filter((s) => s.type === m.type);
      const match = matches.find((s) => s.color.toLowerCase() === m.color.toLowerCase()) ?? matches[0];
      return match ? trays.indexOf(match) : -1;
    }),
  );
  const mapping = materials.flatMap((m, i) => {
    const tray = trays[selected[i]!];
    return tray && tray.type === m.type
      ? [{ tool: m.filament, unit: tray.unit, tray: tray.tray, color: tray.color }]
      : [];
  });
  const duplicate = new Set(selected.filter((i) => i >= 0)).size < mapping.length;
  const nozzle = item.nozzle_diameters?.length === 1 ? item.nozzle_diameters[0] : undefined;
  const mismatch = !nozzle || (state.nozzle_diameter !== undefined && state.nozzle_diameter !== nozzle);
  const idle = (state.gcode_state === 'IDLE' || state.gcode_state === 'FINISH') && !state.print_error;
  const ready =
    idle &&
    !!bed &&
    !mismatch &&
    !!materials.length &&
    (external ? materials.length === 1 && !trays.length : !duplicate && mapping.length === materials.length);
  return (
    <section className="centauri-review">
      <h3 className="send-divider">{t('Canvas')}</h3>
      {materials.map((m, i) => {
        const spool = trays[selected[i]!];
        return (
          <div key={m.filament} className="canvas-pick">
            <span className="send-material">
              <i style={{ backgroundColor: m.color }} />T{m.filament} · {m.type}
            </span>
            {!!trays.length && (
              <select
                aria-label={t('Filament %s', String(m.filament + 1))}
                value={selected[i]}
                onChange={(event) =>
                  setSelected(selected.map((v, k) => (k === i ? Number(event.target.value) : v)))
                }
              >
                <option value={-1}>{t('Choose slot')}</option>
                {trays.map((row, index) => (
                  <option key={index} value={index} disabled={row.type !== m.type}>
                    {row.unit + 1} · {row.tray + 1} · {row.type} {row.color} {row.loaded ? t('Loaded') : ''}
                  </option>
                ))}
              </select>
            )}
            {spool && (
              <span className="send-material">
                <i style={{ backgroundColor: spool.color }} />
                {spool.color.toLowerCase() !== m.color.toLowerCase() ? t('Different color') : ''}
              </span>
            )}
          </div>
        );
      })}
      {!trays.length && materials.length === 1 && (
        <label>
          <input type="checkbox" checked={external} onChange={(e) => setExternal(e.target.checked)} />
          {t('I verified the external spool matches the sliced material.')}
        </label>
      )}
      {duplicate && <p role="alert">{t('Choose a different slot for each filament on this plate.')}</p>}
      {(!materials.length ||
        (!external && mapping.length !== materials.length && (trays.length > 0 || materials.length > 1))) && (
        <p role="alert">{t('A matching Canvas tray is required for every filament.')}</p>
      )}
      {mismatch && <p role="alert">{t('Check the nozzle and slice again.')}</p>}
      {!idle && <p>{t('Wait for the printer to become idle.')}</p>}
      <div className="canvas-settings">
        <label>
          {t('Build plate')}
          <select value={bed ?? ''} onChange={(e) => onChoices({ bed: e.target.value as 'A' | 'B' })}>
            {!bed && (
              <option value="" disabled>
                —
              </option>
            )}
            <option value="A">{t('Textured plate')}</option>
            <option value="B">{t('Smooth plate')}</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={leveling}
            onChange={(e) => onChoices({ leveling: e.target.checked })}
          />
          {t('Bed leveling')}
        </label>
        <label>
          <input
            type="checkbox"
            checked={timelapse}
            onChange={(e) => onChoices({ timelapse: e.target.checked })}
          />
          {t('Timelapse')}
        </label>
      </div>
      {createPortal(
        <button
          type="button"
          className="preset-dialog-button preset-dialog-primary"
          disabled={!ready}
          onClick={() => bed && onStart({ bed, leveling, timelapse, external, mapping })}
        >
          {t('Start print')}
        </button>,
        actions,
      )}
    </section>
  );
}
