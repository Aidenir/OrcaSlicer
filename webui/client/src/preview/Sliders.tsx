import { useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent } from 'react';

import { useDarkMode } from '../app/theme';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';
import { codeLabel, type Band, type Tick } from './layerCodes';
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
// The groove's ends from the slider's (.layer-groove).
const GROOVE_INSET = 36;

/** The codes along the layer slider (IMSlider::draw_ticks, draw_colored_band). */
export interface SliderCodes {
  ticks: readonly Tick[];
  bands: readonly Band[];
  /** A code's tooltip (IMSlider::show_tooltip), empty for none. */
  tooltip(tick: Tick): string;
  /** The print's time at the end of a layer, shown over the groove under the pointer. */
  layerTime(layer: number): string;
  onDelete(tick: number): void;
  /** Opens the menu of the selected handle's layer at a point of the page. */
  onMenu(at: { x: number; y: number }): void;
}

/**
 * The vertical layer slider at the canvas's right (IMSlider, vertical): two handles for the lowest and
 * highest layer shown, each labelled with its layer and height, or one in one layer mode; the layer
 * codes along the groove, and the menu of the selected handle's layer on a right-click of the handle or
 * a press of the button beside its label.
 */
export function LayerSlider({
  range,
  zs,
  offset = 0,
  codes,
  onChange,
}: {
  range: LayerRange;
  zs: ArrayLike<number>;
  offset?: number;
  codes?: SliderCodes | undefined;
  onChange(range: LayerRange): void;
}) {
  const { t } = useT();
  const [dragging, setDragging] = useState<'higher' | 'lower'>();
  // The layer under the pointer over the groove (IMSlider::draw_tick_on_mouse_position).
  const [hover, setHover] = useState<number>();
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
      // A right-click on a handle opens its layer's menu (IMSlider: MouseClicked[1] on the handle).
      onContextMenu: (e: React.MouseEvent) => {
        e.preventDefault();
        if (!codes) return;
        if (range.selection !== which && !range.oneLayer) onChange({ ...range, selection: which });
        codes.onMenu({ x: e.clientX, y: e.clientY });
      },
    };
    const label = layerLabel(value, zs, offset);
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
          aria-valuemin={offset + 1}
          aria-valuemax={offset + range.max + 1}
          aria-valuenow={offset + value + 1}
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

  // Where a layer sits along the selected handle's part of the groove, as the ticks are drawn there.
  const which = range.oneLayer ? 'higher' : range.selection;
  const yOf = (value: number) => {
    const top = INSET + (which === 'lower' && !range.oneLayer ? RADIUS : 0);
    return `calc(${top}px + ${1 - fractionOf(value, range.max)} * (100% - ${2 * INSET + (range.oneLayer ? 0 : RADIUS)}px))`;
  };
  // The same, from the groove's top, whose ends are GROOVE_INSET inside the slider's.
  const grooveY = (value: number) => {
    const top = INSET + (which === 'lower' && !range.oneLayer ? RADIUS : 0) - GROOVE_INSET;
    const span = 2 * GROOVE_INSET - 2 * INSET - (range.oneLayer ? 0 : RADIUS);
    return `(${top}px + ${1 - fractionOf(value, range.max)} * (100% + ${span}px))`;
  };
  const selected = range[which];
  const selectedTick = codes?.ticks.find((c) => c.tick === selected);
  const changes = codes?.ticks.some((c) => c.type === 'ToolChange') ?? false;

  const highY = `calc(${INSET}px + ${1 - fractionOf(range.higher, range.max)} * (100% - ${2 * INSET + RADIUS}px))`;
  const lowY = `calc(${INSET + RADIUS}px + ${1 - fractionOf(range.lower, range.max)} * (100% - ${2 * INSET + RADIUS}px))`;
  return (
    <div
      className="layer-slider"
      data-lower={range.lower}
      data-higher={range.higher}
      onPointerMove={(e) => {
        if (!codes || dragging || e.pointerType !== 'mouse') return;
        const groove = e.currentTarget.querySelector('.layer-groove')!.getBoundingClientRect();
        const near = Math.abs(e.clientX - (groove.left + groove.width / 2)) <= 13.2;
        setHover(near ? valueOf(e.currentTarget, pointerY(e.currentTarget, e), which) : undefined);
      }}
      onPointerLeave={() => setHover(undefined)}
      onWheel={(e) => {
        const step = wheelStep(e);
        if (!step) return;
        const which = range.oneLayer ? 'higher' : range.selection;
        set(which, range[which] + step);
      }}
      onPointerDown={(e) => {
        // A press on the groove moves the selected handle there (IMSlider's slider_behavior).
        if (e.button !== 0 || (e.target as Element).closest('button')) return;
        const which = range.oneLayer ? 'higher' : range.selection;
        set(which, valueOf(e.currentTarget, pointerY(e.currentTarget, e), which));
      }}
    >
      <div className="slider-groove layer-groove">
        {codes?.bands.map((band) => (
          <div
            key={band.from}
            className="layer-band"
            style={{
              // From the groove's top, or the next change, down to this change's layer.
              top: band.to >= range.max ? 0 : `calc${grooveY(band.to + 1)}`,
              bottom: band.from <= 0 ? 0 : `calc(100% - ${grooveY(band.from)})`,
              background: band.color,
            }}
          />
        ))}
      </div>
      {codes && (
        <div className="layer-ticks">
          {codes.ticks.map((tick) => {
            const tooltip = codes.tooltip(tick);
            return (
              <div
                key={tick.tick}
                className={`layer-tick${tick.tick === selected ? ' layer-tick-selected' : ''}`}
                style={{ top: yOf(tick.tick) }}
                data-tick={tick.tick}
                data-type={tick.type}
                title={tooltip || undefined}
              >
                <span className="layer-tick-line layer-tick-left" />
                <span className="layer-tick-line layer-tick-right" />
                <span className="layer-tick-label">{t(codeLabel(tick.type))}</span>
                {tick.tick !== selected && tick.type === 'PausePrint' && (
                  <Icon name="im_gcode_pause" size={8.4} className="layer-tick-icon" />
                )}
                {tick.tick !== selected && (tick.type === 'Custom' || tick.type === 'Template') && (
                  <Icon name="im_gcode_custom" size={8.4} className="layer-tick-icon" />
                )}
              </div>
            );
          })}
          {selectedTick && (
            <button
              type="button"
              className="layer-tick-delete"
              style={{ top: yOf(selectedTick.tick) }}
              aria-label={t('Delete')}
              title={codes.tooltip(selectedTick) || undefined}
              onClick={() => codes.onDelete(selectedTick.tick)}
            >
              <Icon name="im_slider_delete" size={8.4} />
            </button>
          )}
          {hover !== undefined && !dragging && (
            <div className="layer-tick layer-tick-hover" style={{ top: yOf(hover) }}>
              <span className="layer-tick-line layer-tick-left" />
              <span className="layer-tick-line layer-tick-right" />
              {codes.layerTime(hover) && <span className="layer-tick-time">{codes.layerTime(hover)}</span>}
            </div>
          )}
          <button
            type="button"
            className="layer-code-button"
            // Above the higher handle's label, below the lower one's, above the one layer label.
            style={{
              top: `calc(${yOf(selected)} ${range.oneLayer ? '- 32px' : which === 'higher' ? '- 48px' : '+ 48px'})`,
            }}
            aria-label={selectedTick ? t('Edit') : t('Add')}
            title={selectedTick ? t('Edit') : t('Add')}
            aria-haspopup="menu"
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              codes.onMenu({ x: box.left, y: box.bottom });
            }}
          >
            <Icon name={selectedTick ? 'cog' : 'add'} size={14} />
          </button>
        </div>
      )}
      {!range.oneLayer && !changes && (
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
