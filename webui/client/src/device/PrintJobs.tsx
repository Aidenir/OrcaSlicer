import { gcodeWarning } from '../prepare/gcodeWarning';
import { useMutation } from '@tanstack/react-query';
import { useState, useRef, useEffect } from 'react';
import { useT } from '../i18n/store';
import { AmsMapping, type PrinterReview } from '../prepare/AmsMapping';
import { shortTime } from '../prepare/time';
import { WindowTitle } from '../ui/WindowTitle';
import { library, imageUrl, useLibrary, type RecordEntry } from './library';
import type { Devices } from './state';
import './jobs.css';
type Device = Devices[number];

function Review({ device, row, close }: { device: Device; row: RecordEntry; close: () => void }) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const { id, state } = device;
  const item = row.plan.items[0]!;
  const start = useMutation({
    mutationFn: (review: PrinterReview) => library(id, { ...review, action: 'start', key: row.id }),
    retry: false,
  });
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  function blocked() {
    if (state.connection !== 'online') return t('Wait for the printer to come online.');
    if (state.print_error) return t('Clear the active error on the printer before starting a print.');
    if (!state.nozzle_diameter) return t('Wait for the printer to report its nozzle diameter.');
    if (state.gcode_state === 'FAILED' && state.print_error === 0) return;
    if (state.gcode_state !== 'IDLE' && state.gcode_state !== 'FINISH')
      return t('Wait for the printer to become idle.');
  }
  const blocker = blocked();
  return (
    <dialog
      ref={ref}
      className="printer-dialog setup-wizard print-review"
      onClose={close}
      onCancel={(e) => {
        if (start.isPending) e.preventDefault();
      }}
    >
      <WindowTitle title={t('Review saved print')} busy={start.isPending} onClose={close} />
      <div className="printer-dialog-body">
        <div className="job-info">
          <img width={100} src={imageUrl(id, row.id)} alt="" />
          <div>
            <strong>{item.name}</strong>
            <p>
              {device.name} · {item.nozzle_diameters?.join('/')} mm · {item.bed_type}
            </p>
            <p>
              {shortTime(item.time ?? 0)} · {item.weight_g?.toFixed(1)} g
            </p>
          </div>
        </div>
        {item.warnings?.map((w, i) => (
          <p key={i}>{gcodeWarning(t, w).text}</p>
        ))}
        {start.isSuccess ? (
          <p role="status">{t('Print request sent. Check the printer for confirmation.')}</p>
        ) : start.isPending ? (
          <p role="status">{t('Sending saved plate…')}</p>
        ) : (
          <>
            <p>
              {t(
                'Only print trusted files. Check the build plate and review the current filament assignments.',
              )}
            </p>
            {blocker && <p role="alert">{blocker}</p>}
            <AmsMapping
              key={JSON.stringify([state.slots, state.nozzle_diameter, state.connection])}
              actions={actions}
              id={row.id}
              saved
              plan={row.plan}
              capabilities={device.print_options}
              simulated={device.simulated}
              connection={state.connection}
              nozzle={state.nozzle_diameter}
              onStart={!blocker ? (review) => start.mutate(review) : undefined}
              device={id}
              model={device.model_id}
              slots={state.slots ?? []}
            />
            {start.error && <p role="alert">{start.error.message}</p>}
          </>
        )}
      </div>
      <footer ref={setActions} className="preset-dialog-buttons">
        <button disabled={start.isPending} onClick={close}>
          {t('Close')}
        </button>
      </footer>
    </dialog>
  );
}

export function PrintJobs({ device }: { device: Device }) {
  const { t } = useT();
  const { id } = device;
  const jobs = useLibrary(id);
  const [review, setReview] = useState<RecordEntry>();
  const edit = useMutation({
    mutationFn: (body: Parameters<typeof library>[1]) => library(id, body),
    onSettled: () => jobs.refetch(),
    retry: false,
  });
  const queue = jobs.data?.filter((r) => r.status === 'queued') ?? [];
  const history = jobs.data?.filter((r) => r.status !== 'queued').sort((a, b) => b.created - a.created) ?? [];
  const done = history.filter((r) => r.status === 'finished');
  const totals = (list: RecordEntry[]) =>
    list.reduce(
      (sum, r) => {
        const i = r.plan.items[0]!;
        return {
          weight: sum.weight + (i.weight_g ?? 0),
          cost: sum.cost + (i.cost ?? 0),
          missing: sum.missing + (i.cost == null ? 1 : 0),
          time: sum.time + (r.ended && r.started ? r.ended - r.started : (i.time ?? 0)),
        };
      },
      { weight: 0, cost: 0, missing: 0, time: 0 },
    );
  const labels = {
    queued: t('Queued'),
    requested: t('Start requested'),
    running: t('In progress'),
    finished: t('Finished'),
    failed: t('Failed'),
    unknown: t('Outcome unknown'),
  };
  function move(key: string, before = '') {
    if (key && key !== before && !edit.isPending) edit.mutate({ action: 'move', key, before });
  }
  function list(rows: RecordEntry[], waiting: boolean) {
    const stats = totals(waiting ? rows : done);
    return (
      <section>
        <h2>
          {waiting ? t('Print queue') : t('Print history')} ({rows.length})
        </h2>
        <p>
          {waiting
            ? t('Drag to reorder. Review and start each plate when ready.')
            : t('Only completed prints count toward totals.')}
        </p>
        <div className="job-summary">
          {shortTime(stats.time)} · {t('Estimated filament')} {stats.weight.toFixed(1)} g ·{' '}
          {t('Estimated cost')} {stats.cost.toFixed(2)} {stats.missing > 0 && t('(excludes unknown costs)')}
        </div>
        {rows.length === 0 && (
          <p>
            {waiting ? t('Use Add to queue in Print plate to save a slice.') : t('No print attempts yet.')}
          </p>
        )}
        {rows.map((row, index) => {
          const item = row.plan.items[0]!;
          return (
            <article
              className="job-info"
              key={row.id}
              draggable={waiting}
              onDragStart={(e) => e.dataTransfer.setData('application/x-orca-job', row.id)}
              onDragOver={(e) => {
                if (waiting) e.preventDefault();
              }}
              onDrop={(e) => {
                if (waiting) {
                  e.preventDefault();
                  const key = e.dataTransfer.getData('application/x-orca-job');
                  const source = rows.findIndex((r) => r.id === key);
                  if (source >= 0 && source !== index)
                    move(key, source < index ? rows[index + 1]?.id : row.id);
                }
              }}
            >
              <img
                width={74}
                height={74}
                loading="lazy"
                src={imageUrl(id, row.id)}
                alt=""
                draggable={false}
                onError={(e) => {
                  e.currentTarget.hidden = true;
                }}
              />
              <div className="job-label">
                <strong>
                  {waiting ? index + 1 + '. ' : ''}
                  {item.name}
                </strong>
                <p>
                  {labels[row.status]} · {new Date(row.created * 1000).toLocaleString()}
                </p>
                <small>
                  {row.started && row.ended
                    ? shortTime(row.ended - row.started)
                    : t('Estimated time') + ' ' + shortTime(item.time ?? 0)}{' '}
                  · {item.materials?.map((m) => m.type).join(', ')} · {item.weight_g?.toFixed(1)} g ·{' '}
                  {t('Cost')} {item.cost?.toFixed(2) ?? '—'}
                </small>
              </div>
              <div className="job-actions">
                {waiting && (
                  <>
                    <button
                      aria-label={t('Move up')}
                      disabled={!index || edit.isPending}
                      onClick={() => move(row.id, rows[index - 1]?.id)}
                    >
                      ↑
                    </button>
                    <button
                      aria-label={t('Move down')}
                      disabled={index === rows.length - 1 || edit.isPending}
                      onClick={() => move(row.id, rows[index + 2]?.id)}
                    >
                      ↓
                    </button>
                  </>
                )}
                <button disabled={row.status === 'running'} onClick={() => setReview(row)}>
                  {waiting ? t('Review') : t('Reprint')}
                </button>
                <button
                  disabled={edit.isPending || row.status === 'running'}
                  onClick={() => {
                    if (window.confirm(t('Remove this entry and its saved print file from Orca?')))
                      edit.mutate({ action: 'remove', key: row.id });
                  }}
                >
                  {t('Remove')}
                </button>
              </div>
            </article>
          );
        })}
      </section>
    );
  }
  return (
    <div className="print-jobs">
      {(jobs.error || edit.error) && <p role="alert">{(jobs.error ?? edit.error)?.message}</p>}
      {list(queue, true)}
      {list(history, false)}
      {review && (
        <Review
          device={device}
          row={review}
          close={() => {
            setReview(undefined);
            void jobs.refetch();
          }}
        />
      )}
    </div>
  );
}

const noSkippedObjects: readonly number[] = [];

export function SkipObjects({ device }: { device: Device }) {
  const { t } = useT();
  const { id, state } = device;
  const jobs = useLibrary(id);
  const row = jobs.data?.find((r) => r.name === state.uploaded_name && r.status === 'running');
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState<number[]>([]);
  const skipped = state.skipped_objects ?? noSkippedObjects;
  const selection = ids.filter((i) => !skipped.includes(i));
  const canvas = useRef<HTMLCanvasElement>(null);
  const [map, setMap] = useState<ImageData>();
  const [failed, setFailed] = useState(false);
  const skip = useMutation({
    mutationFn: () => library(id, { action: 'skip', key: row!.id, ids: selection }),
    retry: false,
    onSuccess: () => setIds([]),
  });
  useEffect(() => {
    if (!open || !row) return;
    let cancelled = false;
    const pick = new Image();
    pick.onload = () => {
      if (cancelled) return;
      const c = document.createElement('canvas');
      c.width = c.height = 512;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(pick, 0, 0, 512, 512);
      setMap(ctx.getImageData(0, 0, 512, 512));
    };
    pick.onerror = () => {
      if (!cancelled) setFailed(true);
    };
    pick.src = imageUrl(id, row.id, 'pick');
    return () => {
      cancelled = true;
    };
  }, [id, open, row]);
  function toggle(i: number) {
    if (!row || !Object.hasOwn(row.objects, String(i)) || skipped.includes(i) || skip.isPending) return;
    skip.reset();
    setIds((prev) => (prev.includes(i) ? prev.filter((n) => n !== i) : [...prev, i]));
  }
  useEffect(() => {
    if (!map || !canvas.current) return;
    const overlay = new ImageData(512, 512);
    for (let n = 0; n < map.data.length; n += 4) {
      const i = map.data[n]! | (map.data[n + 1]! << 8) | (map.data[n + 2]! << 16);
      if (skipped.includes(i)) overlay.data.set([80, 80, 80, 210], n);
      else if (ids.includes(i)) overlay.data.set([255, 90, 25, 180], n);
    }
    canvas.current.getContext('2d')?.putImageData(overlay, 0, 0);
  }, [map, skipped, ids, open]);
  if (!row || Object.keys(row.objects).length < 2) return null;
  return (
    <section className="skip-objects">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('Skip objects')}
      </button>
      {open && (
        <>
          <p>{t('Select parts on the plate or in the list. Skipped parts cannot resume.')}</p>
          {failed ? (
            <p>{t('Selection image unavailable. Choose from the list.')}</p>
          ) : (
            <canvas
              aria-label={t('Select objects on plate')}
              width={512}
              height={512}
              ref={canvas}
              style={{ backgroundImage: 'url(' + imageUrl(id, row.id, 'top') + ')' }}
              onClick={(e) => {
                if (!map) return;
                const r = e.currentTarget.getBoundingClientRect();
                const n =
                  4 *
                  (Math.floor(((e.clientX - r.left) * 512) / r.width) +
                    512 * Math.floor(((e.clientY - r.top) * 512) / r.height));
                toggle(map.data[n]! | (map.data[n + 1]! << 8) | (map.data[n + 2]! << 16));
              }}
            />
          )}
          {Object.entries(row.objects).map(([key, name]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={selection.includes(+key) || skipped.includes(+key)}
                disabled={skipped.includes(+key) || skip.isPending}
                onChange={() => toggle(+key)}
              />
              {name} #{key} {skipped.includes(+key) && t('Skipped')}
            </label>
          ))}
          <button
            disabled={
              !selection.length ||
              skip.isPending ||
              !!state.print_error ||
              selection.length + skipped.length >= Object.keys(row.objects).length
            }
            onClick={() => {
              if (window.confirm(t('Stop printing the selected objects for this job?'))) skip.mutate();
            }}
          >
            {t('Skip selected objects')}
          </button>
          {skip.isSuccess && (
            <p role="status">{t('Request sent. Skipped parts are marked when confirmed by the printer.')}</p>
          )}
          {skip.error && <p role="alert">{skip.error.message}</p>}
        </>
      )}
    </section>
  );
}
