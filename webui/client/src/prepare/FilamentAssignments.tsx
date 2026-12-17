import { useWithCloud } from '../device/elegooLink';
import { WindowTitle } from '../ui/WindowTitle';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import { presetsChanged, type PresetState } from '../api/presets';
import { devicesKey } from '../device/state';
import { useT } from '../i18n/store';
import type { Slot } from './ams';
import { canvasTray, rememberPreset, rememberedPreset, touchRow, type Tray } from './canvasMemory';
import { trayPreset } from './trayPreset';

export function FilamentAssignments({
  filament,
  initial,
  onClose,
}: {
  filament: PresetState['filament'];
  initial: number;
  onClose: () => void;
}) {
  const { t } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const [original] = useState(filament);
  const [rows, setRows] = useState(() =>
    original.selected.map((name, i) => ({ name, color: original.colors[i] || '#FFFFFF' })),
  );
  // The CANVAS tray each row was copied from.
  const [trays, setTrays] = useState<ReadonlyMap<number, Tray>>(new Map());
  const [device, setDevice] = useState('');
  const [target, setTarget] = useState(initial);
  const devices = useQuery({
    queryKey: devicesKey,
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/bambu/devices', { signal })),
    refetchInterval: 15000,
  });
  const sources = useWithCloud(devices.data).filter((d) => d.state.slots?.length || d.state.canvas?.length);
  const printer = sources.find((d) => d.id === device) ?? (!device ? sources[0] : undefined);
  const save = useMutation({
    mutationFn: () =>
      unwrap(
        api.PUT('/api/v1/presets/filaments/assign', {
          body: { selected: original.selected, colors: original.colors, slots: rows },
        }),
      ),
    onSuccess: (state) => {
      presetsChanged(state);
      trays.forEach((tray, i) => {
        const preset = original.presets.find((p) => p.name === rows[i]?.name);
        if (preset?.material === tray.type) rememberPreset(tray, preset.name);
      });
      onClose();
    },
  });
  const usable: Slot[] =
    printer?.state.slots ??
    printer?.state.canvas?.map((row) => ({
      slot: row.unit * 4 + row.tray,
      type: row.type,
      color: row.color,
    })) ??
    [];
  /** Copies trays into the rows they are paired with. */
  function copyTrays(copies: [Slot, number][]) {
    const next = rows.slice();
    let from = trays;
    for (const [s, i] of copies) {
      const tray = canvasTray(printer, s);
      const preset = trayPreset(original.presets, s.type, rows[i]?.name, tray && rememberedPreset(tray));
      next[i] = { name: preset?.name ?? '', color: s.color ?? rows[i]?.color ?? '#FFFFFF' };
      from = touchRow(from, i, tray);
    }
    setRows(next);
    setTrays(from);
  }
  const label = (index: number) => t('Filament %d', index + 1);
  return (
    <dialog
      ref={dialog}
      className="printer-dialog assignments"
      onClose={onClose}
      aria-label={t('Filament assignments')}
    >
      <WindowTitle title={t('Filament assignments')} />
      <div className="assignment-body">
        {sources.length > 0 && (
          <>
            <select
              aria-label={t('Printer')}
              value={printer?.id ?? ''}
              onChange={(e) => setDevice(e.target.value)}
            >
              {!printer && <option value="">{t('Select printer')}</option>}
              {sources.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name ?? d.model_id} {d.simulated ? t('Simulation') : ''}
                </option>
              ))}
            </select>
            <div className="tray-source">
              {usable.map((s) => (
                <button
                  key={s.slot}
                  disabled={target >= rows.length && rows.length >= 64}
                  onClick={() => copyTrays([[s, target]])}
                >
                  <span style={{ background: s.color }} /> {printer?.state.canvas ? 'Canvas' : 'AMS'}{' '}
                  {Math.floor(s.slot / 4) + 1} · {(s.slot % 4) + 1} {s.type}{' '}
                  {s.remaining !== undefined ? s.remaining + '%' : ''}
                </button>
              ))}
            </div>
            <div className="assignment-line">
              <label>{t('Copy tray to')}</label>
              <select
                aria-label={t('Copy tray to')}
                value={target}
                onChange={(e) => setTarget(Number(e.target.value))}
              >
                {rows.map((_, i) => (
                  <option value={i} key={i}>
                    {label(i)}
                  </option>
                ))}
                {rows.length < 64 && <option value={rows.length}>{t('New filament')}</option>}
              </select>
              <button
                className="preset-dialog-button"
                disabled={!usable.length || usable.length > 64}
                onClick={() => copyTrays(usable.map((s, i) => [s, i]))}
              >
                {t('Sync all')}
              </button>
            </div>
            <small>
              {t(
                'Sync copies materials and colors into the project. To choose a tray for an existing slice, use Send print job.',
              )}
            </small>
          </>
        )}
        {rows.map((row, i) => (
          <div key={i} className="assignment-line">
            <strong>{i + 1}</strong>
            <input
              type="color"
              aria-label={t('Filament %d colour', i + 1)}
              value={row.color}
              onChange={(e) =>
                setRows(rows.map((r, j) => (i === j ? { ...row, color: e.target.value.toUpperCase() } : r)))
              }
            />
            <select
              aria-label={label(i)}
              value={row.name}
              onChange={(e) => {
                setRows(rows.map((r, j) => (i === j ? { ...row, name: e.target.value } : r)));
                setTrays(touchRow(trays, i));
              }}
            >
              {!row.name && <option value="">{t('Choose a compatible preset')}</option>}
              {original.presets.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        ))}
        <small>
          {t(
            'Applying changes keeps object and painted filament numbers. Slice again to review the new colours.',
          )}
        </small>
        {save.error && <p role="alert">{save.error.message}</p>}
        <button
          className="preset-dialog-button preset-dialog-primary"
          disabled={save.isPending || rows.some((r) => !r.name)}
          onClick={() => save.mutate()}
        >
          {t('Apply')}
        </button>
      </div>
    </dialog>
  );
}
