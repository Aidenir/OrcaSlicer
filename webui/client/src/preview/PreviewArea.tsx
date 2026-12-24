import { downloadToolpaths } from './toolpathObj';
import { usePrepareSelection } from '../prepare/selection';
import { UndoRedo } from '../app/UndoRedo';
import { useCompact } from '../app/useCompact';
import { CameraButtons } from '../scene/CameraButtons';
import { useIsMutating } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  SLICE_PLATE,
  useSliceRequests,
  useCurrentProject,
  useProject,
  useSetCustomGcodes,
  useSlicePlate,
  useSliceResult,
} from '../api/projects';
import {
  MAX_PREVIEW_BYTES,
  devicePreviewLimits,
  fullAttempt,
  useToolpaths,
  type PreviewSection,
} from '../api/toolpathStream';
import { useT } from '../i18n/store';
import { PlateList } from '../prepare/PlateList';
import { useSliceJob } from '../prepare/slicing';
import type { Bed } from '../scene/plates';
import { Icon } from '../ui/Icon';
import { Legend } from './Legend';
import { LayerCodeMenu, type LayerCodesState } from './LayerCodes';
import {
  codesFrom,
  codeTooltip,
  colorBands,
  cumulativeTimes,
  deleteTick,
  hexColor,
  layerTimeLabel,
  shownTicks,
  sliderMode,
  ticksFrom,
  type Tick,
} from './layerCodes';
import {
  keptRange,
  LAST_MOVE,
  setHigher,
  setLower,
  stepSliders,
  toggleOneLayer,
  type LayerRange,
} from './sliders';
import { GcodeWindow, ToolPosition } from './SequentialView';
import { LayerSlider, MoveSlider, OneLayerButton } from './Sliders';
import { ToolpathCanvas } from './ToolpathCanvas';
import { resetVGCode } from './vgcodeModule';
import { ViewType } from './toolpaths';
import type { ToolpathView } from './toolpathView';
import './preview.css';

// Where the browser remembers whether the G-code window is shown.
const GCODE_WINDOW_KEY = 'orca.gcodeWindow';

/**
 * What a plate's thumbnail shows in the Preview tab, as the desktop's sliced-plates toolbar
 * (GLCanvas3D::_render_imgui_select_plate_toolbar): an empty plate dimmed; one not yet sliced dimmed,
 * with a Slice button; one being sliced filling up with the percentage; one whose slice failed red,
 * with Review.
 */
function PlateBadge({ id, plate, filled }: { id: string | undefined; plate: number; filled: boolean }) {
  const { t } = useT();
  const result = useSliceResult(id, plate).data;
  const job = useSliceJob(id, plate);
  const error = useSliceRequests((s) => s.errors[`${id}/${plate}`]);
  if (!filled) return <span className="plate-badge-dim" />;
  if (job?.state === 'running')
    return (
      <>
        <span className="plate-badge-dim" style={{ height: `${100 - job.percent}%` }} />
        <span className="plate-badge-pill plate-badge-progress">{job.percent}%</span>
      </>
    );
  if (error || job?.state === 'failed')
    return (
      <>
        <span className="plate-badge-failed" aria-hidden="true">
          !
        </span>
        <span className="plate-badge-pill plate-badge-review">{t('Review')}</span>
      </>
    );
  if (result?.state === 'done' && !result.stale)
    return (
      <span className="plate-badge-pill" title={t('Slice complete')}>
        ✓
      </span>
    );
  return (
    <>
      <span className="plate-badge-dim" />
      <span className="plate-badge-pill">{t('Slice')}</span>
    </>
  );
}

/** The sliders' state: the layers shown, and the moves of the top layer drawn. */
interface Sliders {
  zs: number[];
  /** The print's time at the end of each layer. */
  times: number[];
  layers: LayerRange;
  /** The moves slider's value, from 0: how many of the top layer's moves are drawn, less one. */
  move: number;
  /** How many stops the moves slider has. */
  moves: number;
  /**
   * Whether the tool marker and its position window show: once the moves slider has left the last
   * move, until other toolpaths are loaded (GCodeViewer: m_show_marker).
   */
  marker: boolean;
  /** The G-code line of the last move drawn, from 1. */
  line: number;
}

/**
 * Shows the sliders' layers and moves in the viewer (GLCanvas3D::apply_gcode_sliders): the layer range,
 * then the moves up to the slider's stop, which are the last vertex of each G-code line in the layers
 * (GCodeViewer::update_moves_slider).
 */
function applySliders(
  view: ToolpathView,
  zs: number[],
  times: number[],
  layers: LayerRange,
  move: number,
  marker: boolean,
): Sliders {
  const viewer = view.viewer;
  viewer.setLayersViewRange(layers.lower, layers.higher);
  const stops = viewer.getMoveStops();
  const last = Math.max(stops.length - 1, 0);
  const at = Math.min(Math.max(move, 0), last);
  if (stops.length > 0) viewer.setViewVisibleRange(stops[0]!, stops[at]!);
  const end = viewer.getViewVisibleRange()[1];
  const vertex = viewer.getVertex(end);
  const shown = marker || end !== viewer.getViewFullRange()[1];
  view.setMarker(shown ? vertex.position : undefined);
  return { zs, times, layers, move: at, moves: stops.length, marker: shown, line: vertex.gcodeId };
}

/**
 * The Preview tab's canvas area: the plate's toolpaths over the bed, the plates down the left with
 * their slice state, and the sidebar toggle.
 */
export function PreviewArea({
  bed,
  colors,
  sidebar,
  onToggleSidebar,
}: {
  bed: Bed;
  colors: readonly string[];
  sidebar: boolean;
  onToggleSidebar(): void;
}) {
  const { t } = useT();
  const id = useCurrentProject((s) => s.id);
  const plate = useCurrentProject((s) => s.plate);
  const setPlate = useCurrentProject((s) => s.setPlate);
  const project = useProject();
  const result = useSliceResult(id, plate);
  const job = useSliceJob(id, plate);
  const slice = useSlicePlate();
  const compact = useCompact();
  const [emptyExport, setEmptyExport] = useState(false);
  const [view, setView] = useState<ToolpathView>();
  // Bumped when the viewer changes, so the legend reads it again.
  const [, setVersion] = useState(0);
  // Keep manual view changes when loading more pages of the same slice.
  const lastSlice = useRef<string | undefined>(undefined);
  const [sliders, setSliders] = useState<Sliders>();
  // The sliders as they were, for the next toolpaths to keep their place.
  const lastSliders = useRef<Sliders>(undefined);
  useEffect(() => {
    if (sliders) lastSliders.current = sliders;
  }, [sliders]);
  // Where the selected layer's menu is open.
  const [codeMenu, setCodeMenu] = useState<{ x: number; y: number }>();
  const setCodes = useSetCustomGcodes();
  // The G-code window, which the desktop shows by default (show_gcode_window), is hidden until turned on;
  // the browser remembers the choice.
  const [gcodeWindow, setGcodeWindowState] = useState(() => localStorage.getItem(GCODE_WINDOW_KEY) === '1');
  const setGcodeWindow = useCallback((next: boolean | ((shown: boolean) => boolean)) => {
    setGcodeWindowState((shown) => {
      const value = typeof next === 'function' ? next(shown) : next;
      localStorage.setItem(GCODE_WINDOW_KEY, value ? '1' : '0');
      return value;
    });
  }, []);
  const [shells, setShells] = useState(false);
  const [shellError, setShellError] = useState<string>();
  const shellKey = id + '/' + plate + '/' + project.data?.revision;
  const [properties, setProperties] = useState(false);

  const objects = project.data?.objects ?? [];
  const plates = project.data?.plates ?? [
    { index: 0, name: '', locked: false, customized: false, offset: [0, 0] },
  ];
  const filled = (index: number) =>
    objects.some((o) => o.instances.some((i) => i.plate === index && i.printable));
  const sliced = result.data?.state === 'done' && !result.data.stale;
  const token = result.data?.slice_id;
  const pages = sliced ? result.data?.preview_pages : undefined;
  const total = result.data?.toolpaths_size ?? 0;
  const [choice, setChoice] = useState<{ token: string | undefined; section: PreviewSection }>();
  const [seek, setSeek] = useState<{ token: string; layer: number }>();
  const [retries, setRetries] = useState(0);
  // Read once: a pointer change mid-session must not restart the download or drop the Full detail entry.
  const [{ maxBytes, overviewAbove }] = useState(devicePreviewLimits);
  const allowFull = total <= maxBytes;
  // Asked once per slice, before this view starts its own attempt: the attempt's marker would otherwise
  // read as a crash on the next render and flip the view to the overview and back.
  const crashed = useMemo(() => fullAttempt.interrupted(token), [token]);
  const lightweight = !allowFull || total > overviewAbove || (total > MAX_PREVIEW_BYTES && crashed);
  const initial = lightweight && pages?.length ? 'overview' : 'full';
  const section = token && choice?.token === token ? choice.section : initial;
  const full = section === 'full';
  const overview = section === 'overview';
  const recover = useCallback(() => {
    if (!pages?.length || overview) return;
    fullAttempt.failed(token);
    setSeek(undefined);
    resetVGCode();
    setChoice({ token, section: 'overview' });
    setRetries((n) => n + 1);
  }, [pages, token, overview]);
  const toolpaths = useToolpaths(id, plate, sliced ? result.data : undefined, section, recover, maxBytes);
  const risky = full && !!token && total > MAX_PREVIEW_BYTES;
  // Loaded once the viewer holds it: the file is decoded into memory after the download, and that can kill the
  // tab too. A tab killed while drawing the first frame is not covered.
  const loaded = !!toolpaths?.complete && !!view?.hasToolpaths;
  useEffect(() => {
    if (!risky) return;
    if (loaded) {
      fullAttempt.loaded(token);
      return;
    }
    fullAttempt.started(token);
    // Leaving or reloading the page, or leaving the section, is not a crash: only a killed tab skips these.
    addEventListener('pagehide', fullAttempt.finished);
    return () => {
      removeEventListener('pagehide', fullAttempt.finished);
      fullAttempt.finished();
    };
  }, [risky, loaded, token]);
  const shellObjects = shells && sliced && full ? project.data?.objects : undefined;
  useEffect(() => {
    view?.setShells(shellObjects ?? [], plate, colors, () => setShellError(shellKey));
  }, [view, shellObjects, plate, colors, shellKey]);

  // The plate's layer codes on the slider's layers, as the desktop's IMSlider keeps them.
  const storedCodes = plates.find((p) => p.index === plate)?.custom_gcodes;
  const colorsUsed = view?.hasToolpaths ? view.viewer.getToolColors().map(hexColor) : colors;
  const plateExtruders = objects.flatMap((o) =>
    o.instances.some((i) => i.plate === plate)
      ? o.volumes.filter((v) => v.type === 'part').map((v) => (v.extruder > 0 ? v.extruder : 1))
      : [],
  );
  const mode = sliderMode(colorsUsed.length, plateExtruders);
  const layerCodes = result.data?.layer_codes;
  const stored = sliders ? ticksFrom(storedCodes, sliders.zs) : [];
  const ticks = shownTicks(stored, mode, layerCodes?.by_object ?? false);
  const { mutate: mutateCodes } = setCodes;
  const storeTicks = useCallback(
    (next: Tick[]) => {
      if (id === undefined || !sliders) return;
      mutateCodes({ id, plate, codes: codesFrom(next, sliders.zs, mode.mode) });
    },
    [id, plate, sliders, mode.mode, mutateCodes],
  );
  // Codes the slider cannot show (above the print, a filament change the plate cannot have, any on a
  // plate printed by object) are dropped from the plate, as the desktop does once it shows the slice.
  const dropped =
    full &&
    toolpaths?.complete &&
    sliced &&
    sliders !== undefined &&
    ticks.length !== (storedCodes?.gcodes.length ?? 0);
  const droppedKey = useRef('');
  useEffect(() => {
    const key = `${id}/${plate}/${project.data?.revision}`;
    if (!dropped || droppedKey.current === key) return;
    droppedKey.current = key;
    storeTicks(ticks);
  }, [dropped, id, plate, project.data?.revision, storeTicks, ticks]);
  const codesState: LayerCodesState = {
    ticks,
    mode,
    colors: colorsUsed,
    templateGcode: layerCodes?.template_gcode ?? '',
    byObject: layerCodes?.by_object ?? false,
    onChange: storeTicks,
  };

  // As the desktop (Plater::priv::set_current_panel): showing a plate that has objects but no current
  // slice slices it. Once for each plate and state, so a slice that fails is not retried in a loop.
  const asked = useRef('');
  const requesting = useIsMutating({ mutationKey: SLICE_PLATE }) > 0;
  const running = job?.state === 'running' || requesting;
  const needsSlice = (index: number) => id !== undefined && filled(index) && !running && project.isSuccess;
  // A slice asked for at this revision (here or by the Slice button) is not asked for again.
  const requested = useSliceRequests((s) => s.revisions[`${id}/${plate}`]) === project.data?.revision;
  const autoSlice = needsSlice(plate) && result.isSuccess && !sliced && job?.state !== 'failed' && !requested;
  const key = `${id}/${plate}/${project.data?.revision}/${result.data?.stale}`;
  const { mutate } = slice;
  useEffect(() => {
    if (!autoSlice || asked.current === key) return;
    asked.current = key;
    mutate({ id: id!, plate });
  }, [autoSlice, key, id, plate, mutate]);

  const sliceKey = token ?? shellKey;
  const onView = useCallback(
    (loaded: ToolpathView | undefined) => {
      if (loaded?.hasToolpaths) {
        if (lastSlice.current !== sliceKey) {
          lastSlice.current = sliceKey;
          loaded.viewer.setViewType(ViewType.Summary);
        }
        // New toolpaths show the same layers when the print is as high, else all of them, up to the last
        // move (Preview::update_layers_slider).
        const zs = Array.from(loaded.viewer.getLayersZs());
        const times = cumulativeTimes(loaded.viewer.getLayersEstimatedTimes());
        const last = lastSliders.current;
        const layers = keptRange(last?.layers, last?.zs ?? [], zs);
        setSliders(applySliders(loaded, zs, times, layers, LAST_MOVE, false));
      } else setSliders(undefined);
      setView(loaded);
      setVersion((v) => v + 1);
    },
    [sliceKey],
  );
  const moveSliders = useCallback(
    (layers: LayerRange, move: number) => {
      if (view && sliders)
        setSliders(applySliders(view, sliders.zs, sliders.times, layers, move, sliders.marker));
    },
    [view, sliders],
  );
  const changed = useCallback(() => {
    // Hiding a line type or an option can change which moves there are: the moves slider goes to the end.
    // The layers' times follow the time mode the legend shows.
    if (view && sliders) {
      const times = cumulativeTimes(view.viewer.getLayersEstimatedTimes());
      setSliders(applySliders(view, sliders.zs, times, sliders.layers, LAST_MOVE, sliders.marker));
    } else view?.render();
    setVersion((v) => v + 1);
  }, [view, sliders]);

  // Keep the scrubber mounted during a page transfer. Stop dragging briefly
  // before requesting another page so intermediate touch events are cheap.
  const target = seek?.token === token ? seek?.layer : undefined;
  const scrubLayer =
    1 +
    (target ??
      (typeof section === 'number' ? (pages?.[section]?.first ?? 0) + (sliders?.layers.higher ?? 0) : 0));
  useEffect(() => {
    if (target === undefined || !pages || !token) return;
    const page = pages.findIndex((p) => target >= p.first && target <= p.last);
    if (page < 0) return;
    if (page !== section) {
      const timer = window.setTimeout(() => setChoice({ token, section: page }), 120);
      return () => window.clearTimeout(timer);
    }
    if (!sliders || !toolpaths?.complete) return;
    const local = target - pages[page]!.first;
    const frame = requestAnimationFrame(() => {
      moveSliders(setHigher({ ...sliders.layers, oneLayer: true }, local), LAST_MOVE);
      setSeek(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [pages, token, target, section, sliders, toolpaths?.complete, moveSliders]);

  // The desktop's preview keys: up and down for the layers, left, right, Home and End for the moves.
  useEffect(() => {
    if (!sliders || overview) return;
    const keys: Record<string, Parameters<typeof stepSliders>[0]> = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
      Home: 'home',
      End: 'end',
    };
    const onKey = (e: KeyboardEvent) => {
      const key = keys[e.key];
      const target = e.target as HTMLElement;
      if (target.closest('input, select, textarea, [contenteditable="true"]')) return;
      // C shows or hides the G-code window, as the desktop's shortcut.
      if (e.key.toLowerCase() === 'c' && !(e.ctrlKey || e.altKey || e.metaKey)) {
        setGcodeWindow((shown) => !shown);
        return;
      }
      if (!key) return;
      e.preventDefault();
      const held = e.shiftKey || e.ctrlKey || e.altKey || e.metaKey;
      const next = stepSliders(key, sliders.layers, sliders.move, sliders.moves, held ? 5 : 1);
      moveSliders(next.layers, next.move);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sliders, moveSliders, setGcodeWindow, overview]);
  // A plate's thumbnail selects it, and slices it when it has no current slice, as the desktop's.
  const select = (index: number) => {
    setPlate(index);
    if (index === plate && needsSlice(index) && !sliced) mutate({ id: id!, plate: index });
  };

  return (
    <div
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).matches('.plate-canvas, .preview-area, .toolpath-view')) {
          e.preventDefault();
          usePrepareSelection.getState().setMenu({ x: e.clientX, y: e.clientY, objects: [] });
        }
      }}
      className="plate-area preview-area"
      data-sliced={sliced ? 'true' : undefined}
    >
      <ToolpathCanvas
        key={retries}
        onFailure={recover}
        bed={bed}
        plates={plates}
        current={plate}
        toolpaths={toolpaths?.bytes}
        complete={!!toolpaths?.complete}
        onView={onView}
      />
      {shellObjects && shellError === shellKey && (
        <div className="canvas-notice canvas-error" role="alert">
          {t('Could not load all object shells.')}
        </div>
      )}
      {compact && <UndoRedo />}
      {compact && view && <CameraButtons rig={view.rig} />}
      <div className="canvas-left">
        <button
          type="button"
          className="sidebar-toggle"
          aria-label={sidebar ? t('Collapse sidebar') : t('Expand sidebar')}
          title={sidebar ? t('Collapse sidebar') : t('Expand sidebar')}
          aria-expanded={sidebar}
          onClick={onToggleSidebar}
        >
          <Icon name="collapse" size={16} />
        </button>
        <PlateList
          bed={bed}
          plates={plates}
          objects={objects}
          colors={colors}
          current={plate}
          onSelect={select}
          badge={(index) => <PlateBadge id={id} plate={index} filled={filled(index)} />}
        />
      </div>
      <div className="preview-right">
        {!!pages?.length && (
          <select
            className="dialog-button preview-section"
            aria-label={t('Preview detail')}
            value={section}
            onChange={(e) => {
              const value = e.target.value;
              setSeek(undefined);
              setCodeMenu(undefined);
              setChoice({ token, section: value === 'full' || value === 'overview' ? value : Number(value) });
            }}
          >
            <option value="overview">{t('Overview (sampled)')}</option>
            {pages.map(({ first, last }, i) => (
              <option key={i} value={i}>
                {t('Layers')} {first + 1}–{last + 1} · {i + 1}/{pages.length}
              </option>
            ))}
            {allowFull && <option value="full">{t('Full detail')}</option>}
          </select>
        )}
        {!!pages?.length && token && !full && (
          <label className="preview-scrub">
            {t('Layer')}
            <input
              type="range"
              min={1}
              max={pages.at(-1)!.last + 1}
              value={scrubLayer}
              onChange={(event) => setSeek({ token, layer: event.target.valueAsNumber - 1 })}
            />
            <output>{scrubLayer}</output>
          </label>
        )}
        {full && toolpaths?.complete && view?.hasToolpaths && sliced && result.data && (
          <>
            <button
              type="button"
              className="dialog-button"
              onClick={() => setEmptyExport(!downloadToolpaths(view.viewer, plate))}
            >
              {t('Export toolpaths as OBJ')}
            </button>
            {emptyExport && <span role="alert">{t('No results found')}</span>}
            <Legend
              view={view}
              result={result.data}
              onChange={changed}
              shells={shells}
              onToggleShells={() => {
                setShellError(undefined);
                setShells(!shells);
              }}
              gcodeWindow={gcodeWindow}
              onToggleGcodeWindow={() => setGcodeWindow(!gcodeWindow)}
            />
          </>
        )}
        {!overview && toolpaths?.complete && result.data && gcodeWindow && sliders && id !== undefined && (
          <GcodeWindow id={id} plate={plate} result={result.data} line={sliders.line} />
        )}
      </div>
      {!overview && toolpaths?.complete && view?.hasToolpaths && sliced && sliders && (
        <>
          {sliders.marker && (
            <ToolPosition view={view} unfolded={properties} onFold={() => setProperties(!properties)} />
          )}
          <LayerSlider
            range={sliders.layers}
            zs={sliders.zs}
            offset={typeof section === 'number' ? (pages?.[section]?.first ?? 0) : 0}
            codes={
              full
                ? {
                    ticks,
                    bands: colorBands(ticks, mode, colorsUsed, sliders.layers.max),
                    tooltip: (tick) =>
                      codeTooltip(
                        tick,
                        sliders.times,
                        { pause: layerCodes?.pause_gcode ?? '', template: layerCodes?.template_gcode ?? '' },
                        t,
                      ),
                    layerTime: (layer) => layerTimeLabel(sliders.times, layer),
                    onDelete: (tick) => storeTicks(deleteTick(ticks, tick)),
                    onMenu: setCodeMenu,
                  }
                : undefined
            }
            onChange={(layers) =>
              moveSliders(layers, layers.higher !== sliders.layers.higher ? LAST_MOVE : sliders.move)
            }
          />
          {full && codeMenu && (
            <LayerCodeMenu
              at={codeMenu}
              layer={
                sliders.layers.oneLayer ? sliders.layers.higher : sliders.layers[sliders.layers.selection]
              }
              max={sliders.layers.max}
              codes={codesState}
              onJump={(layer) => {
                // IMSlider::do_go_to_layer: the selected handle goes to the layer.
                const r = sliders.layers;
                const next =
                  r.selection === 'lower' && !r.oneLayer ? setLower(r, layer) : setHigher(r, layer);
                moveSliders(next, next.higher !== r.higher ? LAST_MOVE : sliders.move);
              }}
              onClose={() => setCodeMenu(undefined)}
            />
          )}
          <MoveSlider
            move={sliders.move}
            moves={sliders.moves}
            onChange={(move) => moveSliders(sliders.layers, move)}
          />
          <OneLayerButton
            on={sliders.layers.oneLayer}
            onToggle={() => moveSliders(toggleOneLayer(sliders.layers), LAST_MOVE)}
          />
        </>
      )}
      {toolpaths && !toolpaths.complete && (
        <div
          className={'canvas-notice' + (toolpaths.error ? ' canvas-error' : '')}
          role={toolpaths.error ? 'alert' : 'status'}
        >
          {toolpaths.error ??
            (toolpaths.limited
              ? t('Preview memory limit reached. Only the first layers are shown.')
              : t('Loading toolpaths') + ' ' + toolpaths.percent + '%')}
        </div>
      )}
    </div>
  );
}
