import { useSurfaceLabels } from './surfaces';
import { library } from '../device/library';
import { getCloud, isCloud, useWithCloud } from '../device/elegooLink';
import { CentauriReview, type CentauriChoices, type CentauriOptions } from './CentauriReview';
import { Icon } from '../ui/Icon';
import { printerCoverUrl, usePresets } from '../api/presets';
import { requirements } from './ams';
import { WindowTitle } from '../ui/WindowTitle';
import { PlateUploads } from './PlateUploads';
import { useMutation, useQuery } from '@tanstack/react-query';
import { navigate } from '../app/routes';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { api, unwrap } from '../api/client';
import type { components } from '../api/schema.gen';
import { useT } from '../i18n/store';
import { AmsMapping, type PrinterReview } from './AmsMapping';
import { gcodeWarning } from './gcodeWarning';
import { shortTime } from './time';

type PrintPlan = components['schemas']['PrintPlan'];

function SliceThumbnail({ id, item, size }: { id: string; item: PrintPlan['items'][number]; size: number }) {
  const { t } = useT();
  return (
    <img
      key={item.slice_id}
      src={
        '/api/v1/projects/' +
        encodeURIComponent(id) +
        '/plates/' +
        (item.plate + 1) +
        '/sliced/' +
        encodeURIComponent(item.slice_id ?? '') +
        '/thumbnail'
      }
      alt={t('Plate') + ' ' + (item.plate + 1)}
      width={size}
      height={size}
      loading="lazy"
      onError={(event) => {
        event.currentTarget.hidden = true;
      }}
    />
  );
}

/** Hold the reviewed plan fixed until confirmation. A newer slice needs a fresh review. */
export function PrintDialog({
  id,
  plate,
  sendOnly = false,
  reprint,
  onClose,
}: {
  id: string;
  plate: number | null;
  sendOnly?: boolean;
  reprint?: { printer: string; slice: string };
  onClose: () => void;
}) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [batch, setBatch] = useState(false);
  const title = sendOnly
    ? plate === null
      ? t('Send all')
      : t('Send')
    : plate === null
      ? t('Print all')
      : t('Print plate');
  const params = { path: { id } };
  const review = useQuery({
    queryKey: ['print-plan', id, plate],
    queryFn: ({ signal }) =>
      unwrap(api.POST('/api/v1/projects/{id}/print-plan', { params, body: { plate }, signal })),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const queue = useMutation({
    mutationFn: ({ device, plan }: { device: string; plan: PrintPlan }) =>
      library(device, { action: 'queue', project: id, plan }),
    retry: false,
  });
  const [cloudProgress, setCloudProgress] = useState(0);
  const [storedOnly, setStoredOnly] = useState(false);
  const submit = useMutation({
    mutationFn: ({
      body,
      upload,
      start,
      transfer,
    }: {
      body: PrintPlan;
      upload: boolean;
      start?: PrinterReview;
      transfer?: { device: string; start: boolean; transport?: string; canvas?: CentauriOptions };
    }) =>
      transfer && isCloud(transfer.device)
        ? getCloud(transfer.device).send(id, body, transfer.canvas, setCloudProgress, () => {
            const start = window.confirm(t('The CC2 has downloaded the file. Start printing now?'));
            setStoredOnly(!start);
            return start;
          })
        : transfer
          ? unwrap(
              api.POST(
                transfer.transport === 'moonraker'
                  ? '/api/v1/projects/{id}/moonraker/send'
                  : transfer.transport === 'centauri'
                    ? '/api/v1/projects/{id}/centauri/send'
                    : '/api/v1/projects/{id}/bambu/send',
                {
                  params,
                  body: {
                    device: transfer.device,
                    start: transfer.start,
                    plan: body,
                    ...(transfer.canvas ? { canvas: transfer.canvas } : {}),
                  },
                },
              ),
            )
          : start
            ? unwrap(api.POST('/api/v1/projects/{id}/bambu/start', { params, body: start }))
            : upload
              ? unwrap(api.POST('/api/v1/projects/{id}/bambu/upload', { params, body }))
              : unwrap(api.POST('/api/v1/projects/{id}/print', { params, body })),
    retry: false,
  });
  const live = !storedOnly && (!!submit.variables?.start || !!submit.variables?.transfer?.start);
  const job = submit.data?.job;
  const status = useQuery({
    queryKey: ['print-job', job],
    enabled: !!job,
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/jobs/{id}', { params: { path: { id: job! } }, signal })),
    refetchInterval: (query) => (query.state.data?.state === 'running' ? 500 : false),
    retry: 1,
  });
  const stale = reprint && review.data && review.data.items[0]?.slice_id !== reprint.slice;
  const plan = stale ? undefined : review.data;
  const single = plan?.items.length === 1 ? plan.items[0] : undefined;
  const materials = plan ? requirements(plan).materials : [];
  const surfaces = useSurfaceLabels();
  const model = usePresets().data?.printer.model;
  const cover =
    model?.cover && model.device_id && model.device_id === plan?.model_id
      ? printerCoverUrl(model.vendor, model.id)
      : undefined;
  const devices = useQuery({
    queryKey: ['bambu-devices'],
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/bambu/devices', { signal })),
    enabled: !!plan,
    retry: false,
    gcTime: 0,
  });
  const [printerId, setPrinterId] = useState<string>(reprint?.printer ?? '');
  const printers = useWithCloud(devices.data)
    ?.filter(
      (d) =>
        !sendOnly ||
        (!d.simulated && d.controls && (d.transport === 'moonraker' || d.model_id === plan?.model_id)),
    )
    .filter((d) => plate !== null || !isCloud(d.id))
    .filter((d) =>
      d.transport === 'moonraker'
        ? true
        : d.transport === 'centauri'
          ? d.model_id === plan?.model_id
          : plan?.model_id !== 'elegoo-elegoo-centauri-carbon-2',
    );
  const printer =
    printers?.find((device) => device.id === printerId) ??
    printers?.find((device) => device.model_id === plan?.model_id) ??
    printers?.[0];
  const [selection, setSelection] = useState<string>();
  const destination =
    selection ?? (printer ? 'checking' : plan?.storage ? 'storage' : sendOnly ? 'none' : 'queue');
  const gcode = printer?.transport === 'centauri' || printer?.transport === 'moonraker';
  const checking = printer && destination === 'checking' && submit.isIdle;
  function startBlocker() {
    if (!printer?.controls || printer.simulated) return t('Select a printer with print controls enabled.');
    if (plate === null || plan?.items.length !== 1) return t('Select a single plate to start printing.');
    const state = printer.state;
    if (state.connection !== 'online') return t('Wait for the printer to come online.');
    if (state.print_error) return t('Clear the active error on the printer before starting a print.');
    if (!state.nozzle_diameter) return t('Wait for the printer to report its nozzle diameter.');
    if (plan.items[0]?.nozzle_diameters?.length !== 1) return t('Select a slice with one nozzle diameter.');
    if (state.gcode_state === 'FAILED' && !gcode) {
      if (state.print_error === 0) return;
      return t('Wait for the printer to confirm that the previous error has cleared.');
    }
    if (state.gcode_state !== 'IDLE' && state.gcode_state !== 'FINISH')
      return t('Wait for the printer to become idle.');
  }
  const blocker = startBlocker();
  const storage = storedOnly || (submit.variables?.upload ?? destination === 'storage');
  const cancel = useMutation({
    mutationFn: (id: string) => unwrap(api.POST('/api/v1/jobs/{id}/cancel', { params: { path: { id } } })),
    retry: false,
  });
  const loadingDevices = !!plan && devices.isPending;
  const blocked =
    !plan ||
    !(storage ? plan.storage : destination === 'queue' && plan.queue) ||
    !plan.items.length ||
    plan.items.some((item) => item.issue || !item.slice_id);
  const error = review.error ?? submit.error ?? status.error ?? (submit.isIdle ? devices.error : null);
  const progress = status.data;
  const [batchDevice, setBatchDevice] = useState<string>();
  const [centauri, setCentauri] = useState<{ key: string } & CentauriChoices>({ key: '' });
  const sent = !!batchDevice || ((live || storage) && progress?.state === 'done' && !error);
  const showDevice = useEffectEvent(() => {
    onClose();
    navigate('device', batchDevice ?? submit.variables?.transfer?.device ?? submit.variables?.start?.device);
  });
  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(showDevice, 3000);
    return () => window.clearTimeout(timer);
  }, [sent]);
  return createPortal(
    <dialog
      ref={ref}
      className="printer-dialog setup-wizard print-review"
      aria-label={title}
      onClose={onClose}
      onCancel={(e) => {
        if (batch || submit.isPending) e.preventDefault();
      }}
    >
      <WindowTitle
        title={plate !== null && !sendOnly ? t('Send print job') : title}
        busy={!!batch || submit.isPending}
        footerClose
      />
      <div className="printer-dialog-body">
        {stale && (
          <p role="alert">
            {t('The original slice is no longer available. Slice and review this plate again.')}
          </p>
        )}
        {reprint && !stale && (
          <p>
            {t(
              'This will upload the original slice again. Review printer and material settings before starting.',
            )}
          </p>
        )}
        {review.isPending && <p>{t('Loading')}…</p>}
        {plan && (
          <>
            <div className="send-summary">
              {single && (
                <div className="send-preview">
                  {single.has_thumbnail && single.slice_id ? (
                    <SliceThumbnail id={id} item={single} size={156} />
                  ) : (
                    <Icon name="design_bed" size={70} />
                  )}
                  <span>
                    {t('Plate')} {single.plate + 1}
                  </span>
                </div>
              )}
              <div className="send-details">
                {single && (
                  <>
                    <strong>{single.name}</strong>
                    {!single.issue && (
                      <div className="send-stats">
                        <Icon name="print_info_time" /> {shortTime(single.time ?? 0)}
                        {single.weight_g !== undefined && (
                          <>
                            <Icon name="print_info_weight" /> {single.weight_g.toFixed(2)} g
                          </>
                        )}
                      </div>
                    )}
                  </>
                )}
                <h3 className="send-divider">{t('Printer')}</h3>
                <div className="send-target">
                  <div className="send-printer">
                    {cover ? (
                      <img src={cover} width={44} height={48} alt="" />
                    ) : (
                      <Icon name="printer" size={36} />
                    )}
                    <div>
                      {loadingDevices ? (
                        <p>{t('Loading')}…</p>
                      ) : devices.error && submit.isIdle ? null : (printer || plan.storage) &&
                        submit.isIdle ? (
                        <select
                          aria-label={t('Destination')}
                          disabled={batch || !!batchDevice}
                          value={destination}
                          onChange={(e) => setSelection(e.target.value)}
                        >
                          {printer && (
                            <option value="checking">
                              {sendOnly
                                ? t('Upload only')
                                : printer.transport === 'moonraker'
                                  ? 'Klipper / Moonraker'
                                  : printer.transport === 'centauri'
                                    ? 'Elegoo Centauri Carbon 2'
                                    : printer.simulated
                                      ? t('Simulation')
                                      : printer.controls
                                        ? t('Print with AMS')
                                        : t('Check AMS')}{' '}
                              · {printer.name ?? printer.model_id}
                            </option>
                          )}
                          {plan.storage && (
                            <option value="storage">
                              {t('Printer storage')} · {plan.storage}
                            </option>
                          )}
                          {!sendOnly && plan.queue && (
                            <option value="queue">
                              {t('Print queue')} · {plan.queue}
                            </option>
                          )}
                        </select>
                      ) : submit.variables?.transfer || submit.variables?.start ? (
                        <p>{printer?.name}</p>
                      ) : storage ? (
                        <p>
                          {t('Printer storage')} · {plan.storage}
                        </p>
                      ) : sendOnly ? (
                        <p role="alert">
                          {t(
                            'No matching printer storage. Add a printer in Device and select a compatible profile.',
                          )}
                        </p>
                      ) : plan.queue ? (
                        <p>
                          {t('Print queue')} · {plan.queue}
                        </p>
                      ) : (
                        <p className="dialog-error" role="alert">
                          {t(
                            'No print queue configured. Start orca-server with --print-queue and a directory watched by your print service.',
                          )}
                        </p>
                      )}
                      {checking && printers && printers.length > 1 && (
                        <label>
                          {t('Printer')}
                          <select
                            disabled={batch || !!batchDevice}
                            value={printer.id}
                            onChange={(event) => setPrinterId(event.target.value)}
                          >
                            {printers.map((row) => (
                              <option key={row.id} value={row.id}>
                                {row.name ?? row.model_id}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      <small>
                        {plan.printer}
                        {!!single?.nozzle_diameters?.length &&
                          ' · ' + single.nozzle_diameters.join(' / ') + ' mm'}
                      </small>
                    </div>
                    {submit.isIdle && (
                      <button
                        type="button"
                        className="send-refresh"
                        aria-label={t('Refresh')}
                        title={t('Refresh')}
                        disabled={batch || devices.isFetching}
                        onClick={() => void devices.refetch()}
                      >
                        <Icon name="refresh_printer" size={20} />
                      </button>
                    )}
                  </div>
                  {single?.bed_type && (
                    <div className="send-bed">
                      <Icon name="design_bed" size={27} />
                      {surfaces[single.bed_type] ?? single.bed_type.replaceAll('_', ' ')}
                    </div>
                  )}
                </div>
              </div>
            </div>
            {single?.issue && (
              <p className="dialog-error" role="alert">
                {t(single.issue)}
              </p>
            )}
            {single?.warnings?.map((warning, index) => (
              <p key={index} className="sliced-warning">
                {gcodeWarning(t, warning).text}
              </p>
            ))}
            {!plan.items.length && <p>{t('No printable objects.')}</p>}
            {!single &&
              plan.items.map((item) => (
                <section key={item.plate} className="print-review-plate">
                  {item.has_thumbnail && item.slice_id && <SliceThumbnail id={id} item={item} size={64} />}
                  <strong>
                    {t('Plate')} {item.plate + 1}
                  </strong>
                  {item.issue ? (
                    <p className="dialog-error" role="alert">
                      {t(item.issue)}
                    </p>
                  ) : (
                    <p>
                      {item.name} · {shortTime(item.time ?? 0)}
                      {item.weight_g !== undefined && ' · ' + item.weight_g.toFixed(2) + ' g'}
                      {item.bed_type && ' · ' + item.bed_type.replaceAll('_', ' ')}
                      {!!item.nozzle_diameters?.length &&
                        ' · ' + t('Nozzle') + ' ' + item.nozzle_diameters.join(' / ') + ' mm'}
                    </p>
                  )}
                  {item.warnings?.map((warning, index) => (
                    <p key={index} className="sliced-warning">
                      {gcodeWarning(t, warning).text}
                    </p>
                  ))}
                </section>
              ))}

            {(sendOnly || !checking || printer.transport === 'moonraker' || plate === null) &&
              materials.length > 0 && (
                <>
                  <h3 className="send-divider">{t('Filament')}</h3>
                  <div className="send-filaments">
                    {materials.map((m) => (
                      <span className="send-material" key={m.filament}>
                        <i style={{ background: m.color }} />
                        {m.type}
                      </span>
                    ))}
                  </div>
                </>
              )}
            {sendOnly && checking && plate === null && printer.state.connection !== 'online' && (
              <p>{t('Waiting for printer reports')}</p>
            )}
            {checking &&
              plate === null &&
              printer.controls &&
              printer.transport &&
              printer.state.connection === 'online' &&
              (gcode || printer.model_id === plan.model_id) && (
                <PlateUploads
                  key={printer.id}
                  id={id}
                  device={printer.id}
                  plan={plan}
                  transport={printer.transport}
                  busy={batch}
                  onBusy={(busy) => {
                    if (busy) setBatchDevice(undefined);
                    setBatch(busy);
                  }}
                  onComplete={setBatchDevice}
                />
              )}
            {checking &&
              plate !== null &&
              (gcode || (printer.controls && !printer.simulated && printer.model_id === plan.model_id)) && (
                <>
                  {(gcode || sendOnly) && (
                    <p>
                      {t(
                        'Verify the nozzle, filament and build plate on the printer. Uploading alone does not start a print.',
                      )}
                    </p>
                  )}
                  {gcode && !printer.can_submit ? (
                    <p>{t('This printer is read only.')}</p>
                  ) : printer.state.connection !== 'online' ? (
                    <p>{t('Waiting for printer reports')}</p>
                  ) : plan.plate === null || plan.items.length !== 1 || !plan.items[0]?.slice_id ? (
                    <p>{t('Slice and select one plate to send.')}</p>
                  ) : (
                    actions &&
                    createPortal(
                      <>
                        {' '}
                        <button
                          className={
                            sendOnly ? 'preset-dialog-button preset-dialog-primary' : 'preset-dialog-button'
                          }
                          onClick={() =>
                            (!isCloud(printer.id) ||
                              window.confirm(
                                t(
                                  'Upload this slice through Elegoo Cloud to %s?',
                                  printer.name ?? printer.model_id,
                                ),
                              )) &&
                            submit.mutate({
                              body: plan,
                              upload: true,
                              transfer: { transport: printer.transport, device: printer.id, start: false },
                            })
                          }
                        >
                          {t('Upload only')}
                        </button>
                        {!sendOnly && printer.transport === 'moonraker' && (
                          <button
                            className="preset-dialog-button preset-dialog-primary"
                            disabled={
                              (printer.state.gcode_state !== 'IDLE' &&
                                printer.state.gcode_state !== 'FINISH') ||
                              !!printer.state.print_error
                            }
                            onClick={() => {
                              if (
                                window.confirm(
                                  t(
                                    'Upload this plate and start printing on %s?',
                                    printer.name ?? printer.model_id,
                                  ),
                                )
                              )
                                submit.mutate({
                                  body: plan,
                                  upload: false,
                                  transfer: { transport: printer.transport, device: printer.id, start: true },
                                });
                            }}
                          >
                            {t('Start print')}
                          </button>
                        )}
                      </>,
                      actions,
                    )
                  )}
                </>
              )}
            {!sendOnly &&
              checking &&
              printer.transport === 'centauri' &&
              printer.can_submit &&
              actions &&
              plate !== null &&
              single?.slice_id &&
              printer.state.connection === 'online' && (
                <CentauriReview
                  key={JSON.stringify([printer.id, printer.state.canvas, single.slice_id])}
                  choices={centauri.key === `${printer.id}/${single.slice_id}` ? centauri : {}}
                  onChoices={(change) =>
                    setCentauri({
                      ...(centauri.key === `${printer.id}/${single.slice_id}` ? centauri : {}),
                      ...change,
                      key: `${printer.id}/${single.slice_id}`,
                    })
                  }
                  device={printer}
                  item={single}
                  actions={actions}
                  onStart={(canvas) =>
                    (!isCloud(printer.id) ||
                      window.confirm(
                        t(
                          'Transfer this slice through Elegoo Cloud to %s? You will confirm the print after the download.',
                          printer.name ?? printer.model_id,
                        ),
                      )) &&
                    submit.mutate({
                      body: plan,
                      upload: false,
                      transfer: { transport: 'centauri', device: printer.id, start: true, canvas },
                    })
                  }
                />
              )}
            {!sendOnly && checking && !gcode && !batch && (
              <AmsMapping
                actions={actions}
                key={JSON.stringify([
                  printer.id,
                  printer.state.connection,
                  printer.state.slots,
                  printer.print_options,
                  printer.state.nozzle_diameter,
                ])}
                id={id}
                plan={plan}
                capabilities={printer.print_options}
                simulated={printer.simulated}
                connection={printer.state.connection}
                nozzle={printer.state.nozzle_diameter}
                onStart={
                  !blocker ? (start) => submit.mutate({ body: plan, upload: false, start }) : undefined
                }
                device={printer.id}
                model={printer.model_id}
                slots={printer.state.slots ?? []}
              />
            )}
            {!sendOnly && checking && printer.controls && !gcode && blocker && <p>{blocker}</p>}
            {!error && !loadingDevices && !checking && !blocked && submit.isIdle && (
              <p>
                {storage
                  ? t('Upload the sliced 3MF to printer storage. Printing will not start.')
                  : t(
                      'Check the printer, loaded filaments and build plate. Your print service may start printing as soon as the batch arrives.',
                    )}
              </p>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="dialog-error">
            {error.message}
          </p>
        )}
        {submit.isPending && isCloud(submit.variables?.transfer?.device) && (
          <p role="status">
            {t('Sending through Elegoo Cloud. Keep this tab open.')} {cloudProgress}%
          </p>
        )}
        {job && !error && (
          <p role="status">
            {progress?.state === 'done'
              ? live
                ? t('Print request sent. Check Device for printer status.')
                : storage
                  ? t('Saved to printer storage') + ' · ' + (progress.result as { name: string }).name
                  : t('Batch queued for printing.')
              : progress?.state === 'failed'
                ? progress.error
                : progress?.state === 'cancelled'
                  ? t('Cancelled')
                  : (live
                      ? t('Uploading plate for printing')
                      : storage
                        ? t('Sending to printer storage')
                        : t('Preparing print queue')) +
                    ' ' +
                    (progress?.percent ?? 0) +
                    '%'}
          </p>
        )}
      </div>
      {cancel.error && (
        <p role="alert" className="dialog-error">
          {cancel.error.message}
        </p>
      )}
      {queue.error && <p role="alert">{queue.error.message}</p>}
      {queue.isSuccess && !job && (
        <p role="status">{t('Saved to Device → Print jobs. Printing will not start automatically.')}</p>
      )}
      <footer ref={setActions} className="preset-dialog-buttons">
        {!sendOnly &&
          checking &&
          printer?.controls &&
          !gcode &&
          plate !== null &&
          plan?.items.length === 1 &&
          plan.items[0]?.slice_id &&
          !plan.items[0].issue &&
          printer.model_id === plan.model_id && (
            <button
              className="preset-dialog-button"
              disabled={queue.isPending || (queue.isSuccess && queue.variables.device === printer.id)}
              onClick={() => queue.mutate({ device: printer.id, plan })}
            >
              {t('Add to queue')}
            </button>
          )}
        {storage && job && progress?.state === 'running' && (
          <button
            type="button"
            className="preset-dialog-button"
            disabled={cancel.isPending || cancel.isSuccess}
            onClick={() => cancel.mutate(job)}
          >
            {t('Cancel upload')}
          </button>
        )}
        <button
          className="preset-dialog-button"
          type="button"
          disabled={batch || submit.isPending}
          onClick={onClose}
        >
          {checking || job || error || blocked ? t('Close') : t('Cancel')}
        </button>
        {plan && (!sendOnly || storage) && !loadingDevices && !checking && !job && !error && (
          <button
            className="preset-dialog-button preset-dialog-primary"
            type="button"
            disabled={blocked || submit.isPending}
            onClick={() => submit.mutate({ body: plan, upload: storage })}
          >
            {storage ? t('Send to printer') : t('Queue print')}
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  );
}
