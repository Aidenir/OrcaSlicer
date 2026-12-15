import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { api, unwrap } from '../api/client';
import type { components } from '../api/schema.gen';
import { useT } from '../i18n/store';
import { AmsMapping } from './AmsMapping';
import { gcodeWarning } from './gcodeWarning';
import { shortTime } from './time';

type PrintPlan = components['schemas']['PrintPlan'];

/** Hold the reviewed plan fixed until confirmation. A newer slice needs a fresh review. */
export function PrintDialog({
  id,
  plate,
  onClose,
}: {
  id: string;
  plate: number | null;
  onClose: () => void;
}) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const title = plate === null ? t('Print all') : t('Print plate');
  const params = { path: { id } };
  const review = useQuery({
    queryKey: ['print-plan', id, plate],
    queryFn: ({ signal }) =>
      unwrap(api.POST('/api/v1/projects/{id}/print-plan', { params, body: { plate }, signal })),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const submit = useMutation({
    mutationFn: ({ body, upload }: { body: PrintPlan; upload: boolean }) =>
      upload
        ? unwrap(api.POST('/api/v1/projects/{id}/bambu/upload', { params, body }))
        : unwrap(api.POST('/api/v1/projects/{id}/print', { params, body })),
    retry: false,
  });
  const job = submit.data?.job;
  const status = useQuery({
    queryKey: ['print-job', job],
    enabled: !!job,
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/jobs/{id}', { params: { path: { id: job! } }, signal })),
    refetchInterval: (query) => (query.state.data?.state === 'running' ? 500 : false),
    retry: 1,
  });
  const plan = review.data;
  const devices = useQuery({
    queryKey: ['bambu-devices'],
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/bambu/devices', { signal })),
    enabled: !!plan?.model_id,
    retry: false,
    gcTime: 0,
  });
  const printer = devices.data?.find((device) => device.model_id === plan?.model_id) ?? devices.data?.[0];
  const [selection, setSelection] = useState<string>();
  const destination = selection ?? (printer ? 'checking' : plan?.storage ? 'storage' : 'queue');
  const checking = printer && destination === 'checking' && submit.isIdle;
  const storage = submit.variables?.upload ?? destination === 'storage';
  const cancel = useMutation({
    mutationFn: (id: string) => unwrap(api.POST('/api/v1/jobs/{id}/cancel', { params: { path: { id } } })),
    retry: false,
  });
  const loadingDevices = !!plan?.model_id && devices.isPending;
  const blocked =
    !plan ||
    !(storage ? plan.storage : destination === 'queue' && plan.queue) ||
    !plan.items.length ||
    plan.items.some((item) => item.issue || !item.slice_id);
  const error = review.error ?? submit.error ?? status.error ?? (submit.isIdle ? devices.error : null);
  const progress = status.data;
  return createPortal(
    <dialog
      ref={ref}
      className="printer-dialog setup-wizard print-review"
      aria-label={title}
      onClose={onClose}
      onCancel={(e) => {
        if (submit.isPending) e.preventDefault();
      }}
    >
      <header className="dialog-header">
        <h2>{title}</h2>
      </header>
      <div className="printer-dialog-body">
        {review.isPending && <p>{t('Loading')}…</p>}
        {plan && (
          <>
            <h3>{plan.printer}</h3>
            {loadingDevices ? (
              <p>{t('Loading')}…</p>
            ) : devices.error && submit.isIdle ? null : (printer || plan.storage) && submit.isIdle ? (
              <select
                aria-label={t('Destination')}
                value={destination}
                onChange={(e) => setSelection(e.target.value)}
              >
                {printer && (
                  <option value="checking">
                    {printer.simulated ? t('Simulation') : t('Check AMS')} ·{' '}
                    {printer.name ?? printer.model_id}
                  </option>
                )}
                {plan.storage && (
                  <option value="storage">
                    {t('Printer storage')} · {plan.storage}
                  </option>
                )}
                {plan.queue && (
                  <option value="queue">
                    {t('Print queue')} · {plan.queue}
                  </option>
                )}
              </select>
            ) : storage ? (
              <p>
                {t('Printer storage')} · {plan.storage}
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
            {!plan.items.length && <p>{t('No printable objects.')}</p>}
            {plan.items.map((item) => (
              <section key={item.plate} className="print-review-plate">
                {item.has_thumbnail && item.slice_id && (
                  <img
                    key={item.slice_id}
                    src={
                      '/api/v1/projects/' +
                      encodeURIComponent(id) +
                      '/plates/' +
                      (item.plate + 1) +
                      '/sliced/' +
                      encodeURIComponent(item.slice_id) +
                      '/thumbnail'
                    }
                    alt={t('Plate') + ' ' + (item.plate + 1)}
                    width={64}
                    height={64}
                    loading="lazy"
                    onError={(event) => {
                      event.currentTarget.hidden = true;
                    }}
                  />
                )}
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
            {checking && (
              <AmsMapping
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
                device={printer.id}
                model={printer.model_id}
                slots={printer.state.slots ?? []}
              />
            )}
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
        {job && !error && (
          <p role="status">
            {progress?.state === 'done'
              ? storage
                ? t('Saved to printer storage') + ' · ' + (progress.result as { name: string }).name
                : t('Batch queued for printing.')
              : progress?.state === 'failed'
                ? progress.error
                : progress?.state === 'cancelled'
                  ? t('Cancelled')
                  : (storage ? t('Sending to printer storage') : t('Preparing print queue')) +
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
      <footer className="preset-dialog-buttons">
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
        <button className="preset-dialog-button" type="button" disabled={submit.isPending} onClick={onClose}>
          {checking || job || error || blocked ? t('Close') : t('Cancel')}
        </button>
        {plan && !loadingDevices && !checking && !job && !error && (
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
