import { useMutation } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import type { operations } from '../api/schema.gen';
import { useT } from '../i18n/store';
import type { Devices } from './state';

type Device = Devices[number];
type Command = operations['controlPrinter']['requestBody']['content']['application/json'];

export function FirmwareRefresh({ device }: { device: Device }) {
  const { t } = useT();
  const request = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST('/api/v1/bambu/printers/{id}/command', {
          params: { path: { id: device.id } },
          body: { action: 'firmware', revision: device.revision },
        }),
      ),
    retry: false,
  });
  return (
    <>
      <button
        disabled={device.state.connection !== 'online' || request.isPending}
        onClick={() => request.mutate()}
      >
        {t('Refresh firmware version')}
      </button>
      {request.error && <p role="alert">{request.error.message}</p>}
      {request.isSuccess && !device.state.firmware && (
        <p role="status">{t('Waiting for the printer to report its version.')}</p>
      )}
    </>
  );
}

export function BambuSettings({
  device,
  busy,
  idle,
  send,
}: {
  device: Device;
  busy: boolean;
  idle: boolean;
  send: (
    action: Command['action'],
    value?: number,
    confirmation?: string,
    options?: Pick<Command, 'module' | 'sensitivity'>,
  ) => Promise<void>;
}) {
  const { t } = useT();
  const { state, controls } = device;
  if (!controls) return null;
  const ams = [
    ['insert_flag', t('Read RFID when a spool is inserted')],
    ['power_on_flag', t('Read RFID at startup')],
    ['calibrate_remain_flag', t('Estimate remaining filament')],
  ] as const;
  const complete = ams.every(([key]) => state[key] !== undefined);
  const refill = controls.backup && state.auto_refill !== undefined;
  const inspection = (
    [
      ['printing_monitor', t('AI monitoring'), controls.ai],
      ['spaghetti_detector', t('Spaghetti detection'), controls.ai],
      ['pileup_detector', t('Purge chute pileup detection'), controls.ai],
      ['clump_detector', t('Nozzle clumping detection'), controls.ai],
      ['airprint_detector', t('Air printing detection'), controls.ai],
      ['first_layer_inspector', t('First layer inspection'), controls.first_layer],
      ['buildplate_marker_detector', t('Build plate detection'), controls.marker],
    ] as const
  ).filter(([key, , supported]) => supported && state[key] !== undefined);
  const disabled = busy || state.connection !== 'online';
  return (
    <div className="bambu-settings">
      {(refill || ams.some(([key]) => state[key] !== undefined)) && (
        <details>
          <summary>{t('AMS settings')}</summary>
          {refill && (
            <label>
              <input
                type="checkbox"
                checked={state.auto_refill}
                disabled={disabled}
                onChange={(e) => void send('refill', Number(e.target.checked))}
              />
              {t('Automatic refill')}
            </label>
          )}
          {ams.map(
            ([key, label]) =>
              state[key] !== undefined && (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={state[key]}
                    disabled={busy || !idle || !complete}
                    onChange={(e) => void send(key, Number(e.target.checked))}
                  />
                  {label}
                </label>
              ),
          )}
          {!complete && ams.some(([key]) => state[key] !== undefined) && (
            <small>{t('The printer must report all three RFID settings before they can be changed.')}</small>
          )}
        </details>
      )}
      {!!inspection.length && (
        <details>
          <summary>{t('Print options')}</summary>
          {inspection.map(([module, label]) => {
            const level =
              module === 'first_layer_inspector' || module === 'buildplate_marker_detector'
                ? undefined
                : state[`${module}_level` as const];
            return (
              <div key={module}>
                <label>
                  <input
                    type="checkbox"
                    checked={state[module]}
                    disabled={disabled}
                    onChange={(e) => void send('inspection', Number(e.target.checked), undefined, { module })}
                  />
                  {label}
                </label>
                {level && (
                  <select
                    aria-label={t('%s sensitivity', label)}
                    value={level}
                    disabled={disabled || !state[module]}
                    onChange={(e) =>
                      void send('inspection', 1, undefined, {
                        module,
                        sensitivity: e.target.value as Command['sensitivity'],
                      })
                    }
                  >
                    {module === 'printing_monitor' && <option value="never_halt">{t('Never pause')}</option>}
                    <option value="low">{t('Low')}</option>
                    <option value="medium">{t('Medium')}</option>
                    <option value="high">{t('High')}</option>
                  </select>
                )}
              </div>
            );
          })}
        </details>
      )}
      {controls.history && (
        <details>
          <summary>{t('Flow dynamics calibration history')}</summary>
          <button disabled={disabled || !state.nozzle_diameter} onClick={() => void send('history')}>
            {t('Read from printer')}
          </button>
          {state.calibrations === undefined ? (
            <p>{t('Read the calibration records for the current nozzle.')}</p>
          ) : state.calibrations.length === 0 ? (
            <p>{t('No calibration records reported.')}</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>{t('Name')}</th>
                  <th>{t('Filament')}</th>
                  <th>{t('Nozzle')}</th>
                  <th>K</th>
                </tr>
              </thead>
              <tbody>
                {state.calibrations.map((row, i) => (
                  <tr key={i}>
                    <td>{row.name}</td>
                    <td>{row.filament_id}</td>
                    <td>{row.diameter ?? '—'}</td>
                    <td>{row.k}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </details>
      )}
    </div>
  );
}
