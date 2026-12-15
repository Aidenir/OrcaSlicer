import { useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent } from 'react';

import { useDarkMode } from '../app/theme';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';
import { fractionOf, layerLabel, setHigher, setLower, valueAt, type LayerRange } from './sliders';

/** The wheel's step: 5 with Shift, Ctrl or Cmd (IMSlider::on_mouse_wheel). */
const wheelStep = (e: WheelEvent) =>
  e.deltaY === 0 ? 0 : (e.deltaY < 0 ? 1 : -1) * (e.shiftKey || e.ctrlKey || e.metaKey ? 5 : 1);

/**
 * A drag of a handle or a label: the value follows the pointer from where it was pressed, so pressing
 * a label does not make its handle jump (IMSlider's LabelDragState). Pointer events, so a finger
 * drags as a mouse does.
 */
function useDrag(onValue: (value: number) => void) {
  const start = useRef<{ offset: number; id: number }>(undefined);
  return {
    begin(e: ReactPointerEvent, handlePos: number, pointerPos: number) {
      e.stopPropagation();
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      start.current = { offset: handlePos - pointerPos, id: e.pointerId };
    },
    move(e: ReactPointerEvent, pointerPos: (offset: number) => number | undefined) {
      if (start.current?.id !== e.pointerId) return;
      const value = pointerPos(start.current.offset);
      if (value !== undefined) onValue(value);
    },
    end(e: ReactPointerEvent) {
      if (start.current?.id === e.pointerId) start.current = undefined;
    },
  };
}

// The layer slider's geometry, in CSS pixels: IMSlider::vertical_slider at the preview's slider scale
// (GCODE_VIEWER_SLIDER_SCALE, 0.6). Handles move between INSET from the top and from the bottom; the
// higher handle stays a radius above the lower one.
const RADIUS = 7.2;
const INSET = 39.6;

/**
 * The vertical layer slider at the canvas's right (IMSlider, vertical): two handles for the lowest and
 * highest layer shown, each labelled with its layer and height, or one in one layer mode.
 * Custom G-code marks along the groove (ticks) are left for later; they would sit in `.layer-ticks`.
 */
export function LayerSlider({
  range,
  zs,
  onChange,
}: {
  range: LayerRange;
  zs: ArrayLike<number>;
  onChange(range: LayerRange): void;
}) {
  const { t } = useT();
  const [dragging, setDragging] = useState<'higher' | 'lower'>();
  // A handle's centre from the track's top, in pixels, for a layer.
  const trackOf = (e: { currentTarget: EventTarget }) =>
    (e.currentTarget as HTMLElement).closest<HTMLElement>('.layer-slider')!;
  const posOf = (track: HTMLElement, value: number, which: 'higher' | 'lower') => {
    const height = track.clientHeight;
    const top = INSET + (which === 'lower' && !range.oneLayer ? RADIUS : 0);
    const span = height - 2 * INSET - (range.oneLayer ? 0 : RADIUS);
    return top + (1 - fractionOf(value, range.max)) * span;
  };
  const valueOf = (track: HTMLElement, y: number, which: 'higher' | 'lower') => {
    const height = track.clientHeight;
    const top = INSET + (which === 'lower' && !range.oneLayer ? RADIUS : 0);
    const span = height - 2 * INSET - (range.oneLayer ? 0 : RADIUS);
    return valueAt(1 - (y - top) / Math.max(span, 1), range.max);
  };
  const pointerY = (track: HTMLElement, e: { clientY: number }) =>
    e.clientY - track.getBoundingClientRect().top;
  const set = (which: 'higher' | 'lower', value: number) => {
    const next = which === 'higher' ? setHigher(range, value) : setLower(range, value);
    onChange({
      ...next,
      selection: which,
      oneLayerValue: range.oneLayer ? next.higher : range.oneLayerValue,
    });
  };
  const drag = useDrag((value) => dragging && set(dragging, value));

  const handle = (which: 'higher' | 'lower') => {
    const value = range[which];
    const y = `calc(${INSET + (which === 'lower' && !range.oneLayer ? RADIUS : 0)}px + ${1 - fractionOf(value, range.max)} * (100% - ${2 * INSET + (range.oneLayer ? 0 : RADIUS)}px))`;
    const selected = range.selection === which || range.oneLayer;
    const press = (e: ReactPointerEvent) => {
      setDragging(which);
      onChange({ ...range, selection: which });
      const track = trackOf(e);
      drag.begin(e, posOf(track, value, which), pointerY(track, e));
    };
    const pointer = {
      onPointerDown: press,
      onPointerMove: (e: ReactPointerEvent) =>
        drag.move(e, (offset) => valueOf(trackOf(e), pointerY(trackOf(e), e) + offset, which)),
      onPointerUp: (e: ReactPointerEvent) => {
        drag.end(e);
        setDragging(undefined);
      },
    };
    const label = layerLabel(value, zs);
    const place = range.oneLayer ? 'middle' : which === 'higher' ? 'above' : 'below';
    return (
      <div key={which}>
        <div
          className={`slider-handle${selected ? ' slider-handle-active' : ''}`}
          style={{ top: y }}
          role="slider"
          tabIndex={0}
          aria-label={t('Layer')}
          aria-orientation="vertical"
          aria-valuemin={1}
          aria-valuemax={range.max + 1}
          aria-valuenow={value + 1}
          aria-valuetext={label.replace('\n', ', ')}
          onFocus={() => range.selection !== which && onChange({ ...range, selection: which })}
          {...pointer}
        />
        <div
          className={`slider-label layer-label layer-label-${place}${dragging === which ? ' slider-label-active' : ''}`}
          style={{ top: y }}
          aria-hidden="true"
          {...pointer}
        >
          {label}
        </div>
      </div>
    );
  };

  const highY = `calc(${INSET}px + ${1 - fractionOf(range.higher, range.max)} * (100% - ${2 * INSET + RADIUS}px))`;
  const lowY = `calc(${INSET + RADIUS}px + ${1 - fractionOf(range.lower, range.max)} * (100% - ${2 * INSET + RADIUS}px))`;
  return (
    <div
      className="layer-slider"
      data-lower={range.lower}
      data-higher={range.higher}
      onWheel={(e) => {
        const step = wheelStep(e);
        if (!step) return;
        const which = range.oneLayer ? 'higher' : range.selection;
        set(which, range[which] + step);
      }}
      onPointerDown={(e) => {
        // A press on the groove moves the selected handle there (IMSlider's slider_behavior).
        if (e.button !== 0) return;
        const which = range.oneLayer ? 'higher' : range.selection;
        set(which, valueOf(e.currentTarget, pointerY(e.currentTarget, e), which));
      }}
    >
      <div className="slider-groove layer-groove" />
      <div className="layer-ticks" />
      {!range.oneLayer && (
        <div className="slider-fill layer-fill" style={{ top: highY, bottom: `calc(100% - ${lowY})` }} />
      )}
      {range.oneLayer ? handle('higher') : [handle('lower'), handle('higher')]}
    </div>
  );
}

/**
 * The horizontal moves slider at the canvas's bottom (IMSlider, horizontal): which of the top layer's
 * moves are drawn, up to its handle, labelled with the move's number.
 */
export function MoveSlider({
  move,
  moves,
  onChange,
}: {
  move: number;
  moves: number;
  onChange(move: number): void;
}) {
  const { t } = useT();
  const max = Math.max(moves - 1, 0);
  // The move at the pointer, along the groove.
  const valueOf = (e: { currentTarget: EventTarget; clientX: number }) => {
    const groove = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('.move-groove')!;
    const x = e.clientX - groove.getBoundingClientRect().left;
    return valueAt(x / Math.max(groove.clientWidth, 1), max);
  };
  const drag = useDrag(onChange);
  const at = `${fractionOf(move, max) * 100}%`;
  return (
    <div
      className={`move-slider${moves <= 1 ? ' slider-disabled' : ''}`}
      onWheel={(e) => {
        const step = wheelStep(e);
        if (step) onChange(Math.min(Math.max(move + step, 0), max));
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        drag.begin(e, 0, 0);
        onChange(valueOf(e));
      }}
      onPointerMove={(e) => drag.move(e, () => valueOf(e))}
      onPointerUp={(e) => drag.end(e)}
    >
      <div className="slider-groove move-groove">
        <div className="slider-fill move-fill" style={{ width: at }} />
        <div
          className="slider-handle slider-handle-active"
          style={{ left: at }}
          role="slider"
          tabIndex={0}
          aria-label={t('Move')}
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={move}
        />
        <div className="slider-label move-label" style={{ left: at }} aria-hidden="true">
          {move}
        </div>
      </div>
    </div>
  );
}

/** The one layer mode button at the canvas's bottom right (GLCanvas3D::_render_preview_toolbar). */
export function OneLayerButton({ on, onToggle }: { on: boolean; onToggle(): void }) {
  const { t } = useT();
  const dark = useDarkMode();
  const names = {
    normal: on
      ? dark
        ? 'canvas_one_layer_active_dark'
        : 'canvas_one_layer_active'
      : dark
        ? 'canvas_one_layer_dark'
        : 'canvas_one_layer',
    hover: on
      ? dark
        ? 'canvas_one_layer_active_dark_hover'
        : 'canvas_one_layer_active_hover'
      : dark
        ? 'canvas_one_layer_dark_hover'
        : 'canvas_one_layer_hover',
  } as const;
  return (
    <button
      type="button"
      className="one-layer-button"
      aria-label={t('One layer mode')}
      title={t('One layer mode')}
      aria-pressed={on}
      onClick={onToggle}
    >
      <Icon name={names.normal} size={36} className="icon-normal" />
      <Icon name={names.hover} size={36} className="icon-hover" />
    </button>
  );
}
