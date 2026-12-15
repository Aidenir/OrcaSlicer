import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { api, unwrap } from '../api/client';
import type { components } from '../api/schema.gen';
import { useT } from '../i18n/store';
import { compatible, conflict, requirements, suggest, type Plan, type Slot } from './ams';

type Mode = components['schemas']['CalibrationMode'];
type Capabilities = components['schemas']['BambuCapabilities'];

export function AmsMapping({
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
      timelapse: false,
    };
  });
  const labels = { off: t('Off'), on: t('On'), auto: t('Auto') };
  const check = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST('/api/v1/projects/{id}/bambu/check', {
          params: { path: { id } },
          body: { device, plan, slots, mapping, options },
        }),
      ),
    retry: false,
  });
  const ready =
    materials.length > 0 &&
    plan.items.every((item) => !item.issue && item.materials?.length) &&
    materials.every((m) =>
      slots.some(
        (slot) =>
          slot.slot === mapping[m.filament] &&
          compatible(m, slot) &&
          !conflict(peers, mapping, m.filament, slot.slot),
      ),
    );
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
      <strong>{t('AMS mapping')}</strong>
      <p>
        {simulated
          ? t('Simulation only. This check will not send or queue a print.')
          : t('Read-only check against LAN reports. No file or print command will be sent.')}
      </p>
      {!simulated && (!nozzle || plan.items.some((item) => item.nozzle_diameters?.length !== 1)) && (
        <p className="sliced-warning">{t('Nozzle size could not be verified.')}</p>
      )}
      {!slots.length && (
        <p role="alert" className="dialog-error">
          {t('No loaded AMS slots reported.')}
        </p>
      )}
      {materials.map((m) => {
        const spool = slots.find((s) => s.slot === mapping[m.filament]);
        const duplicate = spool && conflict(peers, mapping, m.filament, spool.slot);
        const mismatch = spool && m.color.toUpperCase() !== spool.color?.toUpperCase();
        return (
          <div key={m.filament}>
            <label className="ams-row">
              <span>
                <i style={{ backgroundColor: m.color }} />
                {t('Filament')} {m.filament + 1} · {m.type}
              </span>
              <i style={{ backgroundColor: spool?.color }} />
              <select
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
      {capabilities && (
        <div className="bambu-options">
          {(['bed_leveling', 'flow_calibration'] as const).map(
            (field) =>
              capabilities[field].length > 1 && (
                <label key={field}>
                  {field === 'bed_leveling' ? t('Bed leveling') : t('Flow calibration')}
                  <select
                    disabled={check.isPending}
                    value={options[field]}
                    onChange={(event) => {
                      setOptions({ ...options, [field]: event.target.value });
                      check.reset();
                    }}
                  >
                    {capabilities[field].map((mode) => (
                      <option key={mode} value={mode}>
                        {labels[mode]}
                      </option>
                    ))}
                  </select>
                </label>
              ),
          )}
          {capabilities.timelapse && (
            <label>
              <input
                type="checkbox"
                disabled={check.isPending}
                checked={options.timelapse}
                onChange={(event) => {
                  setOptions({ ...options, timelapse: event.target.checked });
                  check.reset();
                }}
              />
              {t('Timelapse')}
            </label>
          )}
        </div>
      )}
      {check.error && (
        <p role="alert" className="dialog-error">
          {check.error.message}
        </p>
      )}
      {check.data && (
        <div role="status">
          <strong>
            {check.data.simulated
              ? t('Mapping verified in simulation')
              : t('Mapping matches the reported AMS slots')}
          </strong>
          {check.data.plates.map((item) => (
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
      <button
        className="preset-dialog-button preset-dialog-primary"
        type="button"
        disabled={!ready || check.isPending}
        onClick={() => check.mutate()}
      >
        {t('Check mapping')}
      </button>
    </section>
  );
}
