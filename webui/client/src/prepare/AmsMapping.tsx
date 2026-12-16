import { library, type MappingCheck } from '../device/library';
import { createPortal } from 'react-dom';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { api, unwrap } from '../api/client';
import type { components } from '../api/schema.gen';
import { useT } from '../i18n/store';
import { amsSlotLabel, compatible, conflict, requirements, suggest, type Plan, type Slot } from './ams';

export type PrinterReview = components['requestBodies']['PrinterReview']['content']['application/json'];
type Mode = components['schemas']['CalibrationMode'];
type Capabilities = components['schemas']['BambuCapabilities'];

export function AmsMapping({
  saved,
  actions,
  onStart,
  capabilities,
  simulated,
  connection,
  nozzle,
  id,
  plan,
  slots,
  device,
  model,
}: {
  saved?: boolean;
  actions: HTMLElement | null;
  onStart?: (body: PrinterReview) => void;
  capabilities?: Capabilities;
  simulated: boolean;
  connection?: string;
  nozzle?: number;
  id: string;
  plan: Plan;
  slots: Slot[];
  device: string;
  model: string;
}) {
  const { t } = useT();
  const slotName = (slot: number) =>
    'AMS ' + (Math.floor(slot / 4) + 1) + ' · ' + t('Slot') + ' ' + ((slot % 4) + 1);
  const { materials, peers } = requirements(plan);
  const [mapping, setMapping] = useState(() => suggest(plan, slots));
  const [options, setOptions] = useState(() => {
    const initial = (modes?: Mode[]): Mode => (modes?.includes('auto') ? 'auto' : 'off');
    return {
      bed_leveling: initial(capabilities?.bed_leveling),
      flow_calibration: initial(capabilities?.flow_calibration),
      ...(capabilities?.vibration ? { vibration: false } : {}),
      timelapse: false,
    };
  });
  const labels = { off: t('Off'), on: t('On'), auto: t('Auto') };
  const [external, setExternal] = useState(false);
  const review = { device, plan, slots, mapping, options, ...(external ? { external: true } : {}) };
  const check = useMutation({
    mutationFn: (body: PrinterReview) =>
      saved
        ? library<MappingCheck>(device, { ...body, action: 'check', key: id })
        : unwrap(
            api.POST('/api/v1/projects/{id}/bambu/check', {
              params: { path: { id } },
              body,
            }),
          ),
    retry: false,
  });
  const verified =
    check.data && JSON.stringify(check.variables) === JSON.stringify(review) ? check.data : undefined;
  const ready =
    materials.length > 0 &&
    plan.items.every((item) => !item.issue && item.materials?.length) &&
    (external
      ? materials.length === 1
      : materials.every((m) =>
          slots.some(
            (slot) =>
              slot.slot === mapping[m.filament] &&
              compatible(m, slot) &&
              !conflict(peers, mapping, m.filament, slot.slot),
          ),
        ));
  if (plan.model_id !== model)
    return (
      <p role="alert" className="dialog-error">
        {t('Select the matching printer profile and slice again.')}
      </p>
    );
  if (!simulated && connection !== 'online')
    return (
      <p role="alert" className="dialog-error">
        {t('Wait for a current printer report before checking the AMS.')}
      </p>
    );
  if (
    nozzle &&
    plan.items.some((item) => item.nozzle_diameters?.length === 1 && item.nozzle_diameters[0] !== nozzle)
  )
    return (
      <p role="alert" className="dialog-error">
        {t('Nozzle diameter differs from the sliced profile. Check the nozzle and slice again.')} · {nozzle}{' '}
        mm
      </p>
    );
  return (
    <section className="ams-mapping">
      <h3 className="send-divider">{t('Filament')}</h3>

      <p>
        {simulated
          ? t('Simulation only. This check will not send or queue a print.')
          : onStart
            ? t('Verify the nozzle, build plate and filament mapping before printing.')
            : t('Read-only check against LAN reports. No file or print command will be sent.')}
      </p>
      {!simulated && (!nozzle || plan.items.some((item) => item.nozzle_diameters?.length !== 1)) && (
        <p className="sliced-warning">{t('Nozzle size could not be verified.')}</p>
      )}
      {!external && !slots.length && (
        <p role="alert" className="dialog-error">
          {t('No loaded AMS slots reported.')}
        </p>
      )}
      <div className="send-filaments">
        {external &&
          materials.map((m) => (
            <span className="send-material" key={m.filament}>
              <i style={{ background: m.color }} />
              {m.type}
            </span>
          ))}
        {!external &&
          materials.map((m) => {
            const spool = slots.find((s) => s.slot === mapping[m.filament]);
            const duplicate = spool && conflict(peers, mapping, m.filament, spool.slot);
            const mismatch = spool && m.color.toUpperCase() !== spool.color?.toUpperCase();
            return (
              <div key={m.filament}>
                <label className="ams-row">
                  <span className="send-material">
                    <i style={{ background: m.color }} />
                    {m.type}
                  </span>
                  <span className="send-slot">
                    <i style={{ background: spool?.color }} />
                    {spool ? amsSlotLabel(spool.slot) : t('Choose slot')} ▾
                  </span>
                  <select
                    title={spool ? slotName(spool.slot) + ' · ' + spool.type : t('Choose slot')}
                    aria-label={t('Filament') + ' ' + (m.filament + 1)}
                    disabled={check.isPending}
                    value={spool?.slot ?? ''}
                    onChange={(event) => {
                      const next = { ...mapping };
                      if (event.target.value === '') delete next[m.filament];
                      else next[m.filament] = Number(event.target.value);
                      setMapping(next);
                      check.reset();
                    }}
                  >
                    <option value="">{t('Choose slot')}</option>
                    {slots.map((slot) => (
                      <option key={slot.slot} value={slot.slot} disabled={!compatible(m, slot)}>
                        {slotName(slot.slot)} · {slot.type} {slot.color}{' '}
                        {slot.remaining === undefined ? '' : '· ' + slot.remaining + '%'}
                      </option>
                    ))}
                  </select>
                </label>
                {duplicate && (
                  <p role="alert" className="dialog-error">
                    {t('Choose a different slot for each filament on this plate.')}
                  </p>
                )}
                {!slots.some((s) => compatible(m, s)) && (
                  <p className="dialog-error">{t('No compatible spool loaded.')}</p>
                )}
                {spool?.remaining === 0 && (
                  <p className="sliced-warning">
                    {t('AMS estimates 0% remaining. Check the spool before printing.')}
                  </p>
                )}
                {mismatch && (
                  <p className="sliced-warning">
                    {spool.color
                      ? t('The loaded color differs from the slice.')
                      : t('The spool color is unknown.')}
                  </p>
                )}
              </div>
            );
          })}
      </div>
      {onStart && materials.length === 1 && (
        <label className="external-spool">
          <input
            type="checkbox"
            checked={external}
            onChange={(e) => {
              setExternal(e.target.checked);
              check.reset();
            }}
          />
          {t('Use external spool')}
        </label>
      )}

      {capabilities && (
        <div className="bambu-options">
          {(['timelapse', 'bed_leveling', 'flow_calibration', 'vibration'] as const).map((field) => {
            const label = {
              timelapse: t('Timelapse'),
              bed_leveling: t('Auto Bed Leveling'),
              flow_calibration: t('Flow Dynamics Calibration'),
              vibration: t('Vibration calibration'),
            }[field];
            const toggle = field === 'timelapse' || field === 'vibration';
            const modes: Mode[] = toggle
              ? capabilities[field]
                ? ['on', 'off']
                : []
              : (['auto', 'on', 'off'] as const).filter((mode) => capabilities[field].includes(mode));
            if (modes.length < 2) return null;
            return (
              <div key={field} role="group" aria-label={label}>
                <span>{label}</span>
                <div>
                  {modes.map((mode) => (
                    <button
                      type="button"
                      key={mode}
                      disabled={check.isPending}
                      aria-pressed={toggle ? options[field] === (mode === 'on') : options[field] === mode}
                      onClick={() => {
                        setOptions({ ...options, [field]: toggle ? mode === 'on' : mode });
                        check.reset();
                      }}
                    >
                      {labels[mode]}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {check.error && (
        <p role="alert" className="dialog-error">
          {check.error.message}
        </p>
      )}
      {verified && (
        <div role="status">
          <strong>
            {external
              ? t('External spool selected. Verify the loaded material.')
              : verified.simulated
                ? t('Mapping verified in simulation')
                : t('Mapping matches the reported AMS slots')}
          </strong>
          {verified.plates.map((item) => (
            <p key={item.plate}>
              {t('Plate')} {item.plate + 1} ·{' '}
              {item.ams_mapping
                .flatMap((slot, i) =>
                  slot < 0 ? [] : [t('Filament') + ' ' + (i + 1) + ' → ' + slotName(slot)],
                )
                .join(', ')}
            </p>
          ))}
        </div>
      )}
      {actions &&
        createPortal(
          <>
            <button
              className={
                verified && onStart ? 'preset-dialog-button' : 'preset-dialog-button preset-dialog-primary'
              }
              type="button"
              disabled={!ready || check.isPending}
              onClick={() => check.mutate(review)}
            >
              {external ? t('Check external spool') : t('Check mapping')}
            </button>
            {onStart && verified && !verified.simulated && (
              <button
                type="button"
                className="preset-dialog-button preset-dialog-primary"
                onClick={() => onStart(review)}
              >
                {t('Start print')}
              </button>
            )}
          </>,
          actions,
        )}
    </section>
  );
}
