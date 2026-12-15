import { useEffect, useState } from 'react';

import { useGcodeLines, type SliceResult } from '../api/projects';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';
import {
  formatPosition,
  gcodeWindowRange,
  hasLength,
  isSeam,
  splitGcodeLine,
  vertexDetail,
  vertexProperties,
} from './position';
import { ViewType } from './toolpaths';
import type { ToolpathView } from './toolpathView';

/**
 * The tool position window at the bottom centre, above the moves slider
 * (GCodeViewer::SequentialView::Marker::render_position_window): where the move the moves slider stops
 * at ends, its speed and what the view type colours, and, unfolded, the move's properties.
 */
export function ToolPosition({
  view,
  unfolded,
  onFold,
}: {
  view: ToolpathView;
  unfolded: boolean;
  onFold(): void;
}) {
  const { t } = useT();
  const viewer = view.viewer;
  const type = viewer.getViewType() as ViewType;
  const end = viewer.getViewVisibleRange()[1] ?? 0;
  let id = end;
  let vertex = viewer.getVertex(id);
  // A seam's data may be anything, so outside Line Type the window shows the move before it.
  if (type !== ViewType.FeatureType && isSeam(vertex) && end > 0) {
    id = end - 1;
    vertex = viewer.getVertex(id);
  }
  const [x, y, z] = formatPosition(vertex.position);
  const detail = vertexDetail(t, type, vertex);
  const rows = unfolded
    ? vertexProperties(
        t,
        vertex,
        id > 0 && hasLength(vertex) ? viewer.getMoveLength(id) : undefined,
        viewer.getEstimatedTimeAt(id),
      )
    : [];

  return (
    <div className="tool-position" role="group" aria-label={t('Tool')}>
      {unfolded && (
        <table className="tool-properties">
          <tbody>
            {rows.map(([label, value]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="tool-position-bar">
        <button
          type="button"
          className="legend-fold"
          aria-label={t('Collapse')}
          aria-expanded={unfolded}
          onClick={onFold}
        >
          <Icon name={unfolded ? 'im_unfold' : 'im_fold'} size={16} />
        </button>
        <div className="tool-position-info">
          <div className="tool-position-axes">
            <span>
              <b className="axis-x">X </b>
              {x}
            </span>
            <span>
              <b className="axis-y">Y </b>
              {y}
            </span>
            <span>
              <b className="axis-z">Z </b>
              {z}
            </span>
          </div>
          <div className="tool-position-detail">
            <span className="tool-speed">{`${t('Speed: ')}${vertex.feedrate.toFixed(0)}`}</span>
            {detail && <span>{detail}</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The height of one line of the G-code window, and its padding, in CSS pixels (preview.css). */
const LINE_HEIGHT = 17;
const PADDING = 10;

/**
 * The G-code window under the legend (GCodeViewer::SequentialView::GCodeWindow): as many lines of the
 * G-code as fit, centred on the line of the move the moves slider stops at, which is framed.
 */
export function GcodeWindow({
  id,
  plate,
  result,
  line,
}: {
  id: string;
  plate: number;
  result: SliceResult;
  /** The current line, from 1. */
  line: number;
}) {
  const { t } = useT();
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!box) return;
    const measure = () => setCount(Math.max(Math.floor((box.clientHeight - 2 * PADDING) / LINE_HEIGHT), 0));
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    measure();
    return () => observer.disconnect();
  }, [box]);
  const total = result.gcode_lines ?? 0;
  const { from, to } = gcodeWindowRange(line, count, total);
  const lines = useGcodeLines(id, plate, result, from, to);
  const numberWidth = `${String(to).length}ch`;

  return (
    <div className="gcode-window" ref={setBox} role="region" aria-label={t('G-code')}>
      {lines?.map((text, i) => {
        const number = from + i;
        const { command, parameters, comment } = splitGcodeLine(text);
        return (
          <div
            key={number}
            className={number === line ? 'gcode-line gcode-current' : 'gcode-line'}
            aria-current={number === line ? 'true' : undefined}
          >
            <span className="gcode-number" style={{ minWidth: numberWidth }}>
              {number}
            </span>
            {command && <span className="gcode-command">{command}</span>}
            {parameters && <span className="gcode-parameters">{parameters}</span>}
            {comment && <span className="gcode-comment">{comment}</span>}
          </div>
        );
      })}
    </div>
  );
}
