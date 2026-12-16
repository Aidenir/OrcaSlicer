import { useEffect, useRef, useState } from 'react';
import { api, unwrap } from '../api/client';
import type { components } from '../api/schema.gen';
import { useT } from '../i18n/store';

type Plan = components['schemas']['PrintPlan'];
export function PlateUploads({
  plan,
  id,
  device,
  transport,
  busy,
  onBusy,
  onComplete,
}: {
  plan: Plan;
  id: string;
  device: string;
  transport: string;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onComplete: (device: string) => void;
}) {
  const { t } = useT();
  const [selected, setSelected] = useState(() =>
    plan.items.filter((item) => item.slice_id && !item.issue).map((item) => item.plate),
  );
  const [results, setResults] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const stop = useRef(false);
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );
  const [active, setActive] = useState<string>();
  const run = async () => {
    stop.current = false;
    onBusy(true);
    setError('');
    try {
      const params = { path: { id } };
      for (const item of plan.items) {
        if (stop.current) break;
        if (!selected.includes(item.plate) || results[item.plate]) continue;
        const current = await unwrap(
          api.POST('/api/v1/projects/{id}/print-plan', { params, body: { plate: item.plate } }),
        );
        if (
          current.items.length !== 1 ||
          current.items[0]?.slice_id !== item.slice_id ||
          current.items[0]?.issue ||
          current.revision !== plan.revision ||
          current.printer !== plan.printer
        )
          throw new Error(t('Slice changed. Review the plates again.'));
        if (stop.current) break;
        const path =
          transport === 'moonraker'
            ? '/api/v1/projects/{id}/moonraker/send'
            : transport === 'centauri'
              ? '/api/v1/projects/{id}/centauri/send'
              : '/api/v1/projects/{id}/bambu/send';
        const { job } = await unwrap(
          api.POST(path, { params, body: { plan: current, device, start: false } }),
        );
        setActive(job);
        for (;;) {
          const status = await unwrap(api.GET('/api/v1/jobs/{id}', { params: { path: { id: job } } }));
          if (status.state === 'done') {
            setResults((previous) => ({
              ...previous,
              [item.plate]: (status.result as { name: string }).name,
            }));
            break;
          }
          if (status.state !== 'running') throw new Error(status.error || t('Cancelled'));
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        setActive(undefined);
      }
      if (!stop.current) onComplete(device);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setActive(undefined);
      onBusy(false);
    }
  };
  return (
    <section>
      <p>{t('Upload selected plates to printer storage. Clear the bed and start each plate separately.')}</p>
      {plan.items.map((item) => (
        <div key={item.plate}>
          <label>
            <input
              type="checkbox"
              disabled={busy || !!results[item.plate] || !item.slice_id || !!item.issue}
              checked={selected.includes(item.plate)}
              onChange={(event) =>
                setSelected(
                  event.target.checked ? [...selected, item.plate] : selected.filter((p) => p !== item.plate),
                )
              }
            />
            {t('Plate')} {item.plate + 1} · {results[item.plate] ?? item.name}
          </label>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
      {busy ? (
        <button
          className="preset-dialog-button"
          onClick={() => {
            stop.current = true;
            if (active)
              void api
                .POST('/api/v1/jobs/{id}/cancel', { params: { path: { id: active } } })
                .catch(() => setError(t('Check the printer for upload status.')));
          }}
        >
          {t('Cancel upload')}
        </button>
      ) : (
        <button
          className="preset-dialog-button"
          disabled={!selected.some((p) => !results[p])}
          onClick={() => void run()}
        >
          {t('Upload selected plates')}
        </button>
      )}
    </section>
  );
}
