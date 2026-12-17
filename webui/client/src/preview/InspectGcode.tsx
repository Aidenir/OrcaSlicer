import { useCallback, useEffect, useRef, useState } from 'react';
import { unzipSync } from 'fflate';
import { api } from '../api/client';
import type { Project } from '../api/projects';
import { usePresets } from '../api/presets';
import { useT } from '../i18n/store';
import { shortTime } from '../prepare/time';
import { WindowTitle } from '../ui/WindowTitle';
import { ToolpathCanvas } from './ToolpathCanvas';
import type { ToolpathView } from './toolpathView';
import './preview.css';

const limit = 64 * 1024 * 1024;
const plates: Project['plates'] = [{ index: 0, name: '', locked: false, customized: false, offset: [0, 0] }];
const fallback = {
  area: [
    [0, 0],
    [256, 0],
    [256, 256],
    [0, 256],
  ],
  height: 256,
};

export function InspectGcode({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    ref.current?.showModal();
    return () => request.current?.abort();
  }, []);
  const { t } = useT();
  const bed = usePresets().data?.bed ?? fallback;
  const [files, setFiles] = useState<Record<string, Uint8Array>>({});
  const [selected, select] = useState('');
  const [bytes, setBytes] = useState<Uint8Array>();
  const [failed, fail] = useState(false);
  const [busy, working] = useState(false);
  const [view, setView] = useState<ToolpathView>();
  const [layer, setLayer] = useState(0);
  const [seconds, setSeconds] = useState<number>();
  const [moves, setMoves] = useState<number[]>([]);
  const [move, setMove] = useState(0);
  const showLayer = useCallback((view: ToolpathView, top: number) => {
    view.viewer.setLayersViewRange(0, top);
    const stops = Array.from(view.viewer.getMoveStops());
    setLayer(top);
    setMoves(stops);
    setMove(Math.max(0, stops.length - 1));
    view.render();
  }, []);
  const loaded = useCallback(
    (view?: ToolpathView) => {
      setView(view);
      if (view?.hasToolpaths) showLayer(view, Math.max(0, view.viewer.getLayersCount() - 1));
    },
    [showLayer],
  );
  async function inspect(name: string, code: Uint8Array) {
    request.current?.abort();
    const controller = (request.current = new AbortController());
    select(name);
    working(true);
    fail(false);
    setBytes(undefined);
    try {
      if (!code.length || code.length > limit) throw new Error();
      const { data: stream, response } = await api.POST('/api/v1/inspect-gcode', {
        body: new TextDecoder().decode(code),
        bodySerializer: (body) => body,
        headers: { 'Content-Type': 'application/octet-stream' },
        parseAs: 'arrayBuffer',
        signal: controller.signal,
      });
      if (!response.ok || !stream) throw new Error();
      if (!controller.signal.aborted) {
        const estimate = Number(response.headers.get('X-Orca-Print-Time'));
        setSeconds(Number.isFinite(estimate) && estimate > 0 ? estimate : undefined);
        setBytes(new Uint8Array(stream));
      }
    } catch {
      if (!controller.signal.aborted) fail(true);
    } finally {
      if (!controller.signal.aborted) working(false);
    }
  }
  async function open(file: File) {
    setFiles({});
    setBytes(undefined);
    fail(false);
    working(true);
    try {
      if (file.size > limit) throw new Error();
      const raw = new Uint8Array(await file.arrayBuffer());
      let total = 0;
      const entries = /\.3mf$/i.test(file.name)
        ? unzipSync(raw, {
            filter: (item) => {
              if (!/^Metadata\/plate_\d+\.gcode$/i.test(item.name)) return false;
              if ((total += item.originalSize) > limit) throw new Error();
              return true;
            },
          })
        : { [file.name]: raw };
      const first = Object.keys(entries)[0];
      if (!first) throw new Error();
      setFiles(entries);
      await inspect(first, entries[first]!);
    } catch {
      working(false);
      fail(true);
    }
  }
  const viewer = view?.hasToolpaths ? view.viewer : undefined;
  return (
    <dialog ref={ref} className="printer-dialog gcode-reader" aria-label="G-code" onClose={close}>
      <WindowTitle title="G-code" onClose={close} />
      <section>
        <input
          type="file"
          aria-label={t('Open')}
          accept=".gcode,.gco,.g,.3mf"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void open(file);
          }}
        />
        {Object.keys(files).length > 0 && (
          <select
            aria-label={t('Plate')}
            disabled={busy}
            value={selected}
            onChange={(e) => void inspect(e.target.value, files[e.target.value]!)}
          >
            {Object.keys(files).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        )}
        {busy && <span>{t('Loading')}…</span>}
        {failed && <span role="alert">{t('Invalid value')} · G-code / 3MF (64 MiB)</span>}
      </section>
      <div className="gcode-view">
        <ToolpathCanvas
          bed={bed}
          plates={plates}
          current={0}
          toolpaths={bytes}
          complete={!!bytes}
          onView={loaded}
        />
      </div>
      {viewer && view && (
        <section>
          <label>
            {t('Layer')} {layer + 1} / {viewer.getLayersCount()}
            <input
              type="range"
              min={0}
              max={Math.max(0, viewer.getLayersCount() - 1)}
              value={layer}
              onChange={(e) => showLayer(view, +e.target.value)}
            />
          </label>
          <label>
            {t('Move')} {moves.length ? move + 1 : 0} / {moves.length}
            <input
              type="range"
              min={0}
              max={Math.max(0, moves.length - 1)}
              value={move}
              disabled={!moves.length}
              onChange={(e) => {
                const i = +e.target.value;
                viewer.setViewVisibleRange(moves[0]!, moves[i]!);
                setMove(i);
                view.render();
              }}
            />
          </label>
          <span>
            {t('Estimated time')}{' '}
            {shortTime(seconds ?? viewer.getLayersEstimatedTimes().reduce((a, b) => a + b, 0))}
          </span>
        </section>
      )}
    </dialog>
  );
}
