import type { PresetState } from '../api/presets';
import { useT } from '../i18n/store';

type Bed = PresetState['bed'];

const MARGIN = 0.08;

function bounds(points: Bed['area']) {
  const xs = points.map((p) => p[0]!);
  const ys = points.map((p) => p[1]!);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

/** The plate seen from above: the printable area, its 10 mm grid and the excluded area. */
export function BedView({ bed }: { bed: Bed }) {
  const { t } = useT();
  if (bed.area.length < 3) return null;
  const { minX, maxX, minY, maxY } = bounds(bed.area);
  const w = maxX - minX;
  const h = maxY - minY;
  const pad = Math.max(w, h) * MARGIN;
  // SVG's y grows downwards; the bed's grows away from the front.
  const pts = (points: Bed['area']) => points.map(([x, y]) => `${x},${maxY + minY - y!}`).join(' ');

  const lines = [];
  for (let x = Math.ceil(minX / 10) * 10; x <= maxX; x += 10)
    lines.push(
      <line
        key={`x${x}`}
        x1={x}
        y1={minY}
        x2={x}
        y2={maxY}
        className={x % 50 === 0 ? 'bed-grid-major' : 'bed-grid'}
      />,
    );
  for (let y = Math.ceil(minY / 10) * 10; y <= maxY; y += 10)
    lines.push(
      <line
        key={`y${y}`}
        x1={minX}
        y1={maxY + minY - y}
        x2={maxX}
        y2={maxY + minY - y}
        className={y % 50 === 0 ? 'bed-grid-major' : 'bed-grid'}
      />,
    );

  return (
    <svg
      className="bed-view"
      role="img"
      aria-label={`${t('Plate')} 1: ${Math.round(w)} × ${Math.round(h)} × ${Math.round(bed.height)} mm`}
      viewBox={`${minX - pad} ${minY - pad} ${w + 2 * pad} ${h + 2 * pad}`}
      preserveAspectRatio="xMidYMid meet"
    >
      <defs>
        <clipPath id="bed-clip">
          <polygon points={pts(bed.area)} />
        </clipPath>
        <pattern
          id="bed-hatch"
          width="4"
          height="4"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line x1="0" y1="0" x2="0" y2="4" className="bed-exclude-hatch" />
        </pattern>
      </defs>
      <polygon points={pts(bed.area)} className="bed-area" />
      <g clipPath="url(#bed-clip)">{lines}</g>
      {bed.exclude.length >= 3 && <polygon points={pts(bed.exclude)} className="bed-exclude" />}
      <polygon points={pts(bed.area)} className="bed-outline" />
      <text x={minX + 4} y={maxY - 4} className="bed-label">
        1
      </text>
    </svg>
  );
}
