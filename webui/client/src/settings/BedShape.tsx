import { WindowTitle } from '../ui/WindowTitle';
import { useState } from 'react';
import { useT } from '../i18n/store';

type Point = [number, number];

function polygon(text: string): Point[] {
  const points = text.split(',').map((pair) => pair.trim().split('x'));
  if (
    points.length < 3 ||
    points.some((pair) => pair.length !== 2 || pair.some((n) => !n.trim() || !Number.isFinite(Number(n))))
  )
    return [];
  return points.map(([x, y]) => [Number(x), Number(y)]);
}

function bounds(points: Point[]) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const left = Math.min(...xs),
    bottom = Math.min(...ys);
  return { left, bottom, width: Math.max(...xs) - left, height: Math.max(...ys) - bottom };
}

export function BedShape({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [shape, setShape] = useState('custom');
  const [custom, setCustom] = useState(value);
  const [box, setBox] = useState(bounds(polygon(value)));
  const { width, height, left, bottom } = box;
  const points: Point[] =
    shape === 'custom'
      ? polygon(custom)
      : shape === 'rectangle'
        ? [
            [left, bottom],
            [left + width, bottom],
            [left + width, bottom + height],
            [left, bottom + height],
          ]
        : Array.from({ length: 72 }, (_, i) => [
            Number(((width / 2) * Math.cos((i * Math.PI) / 36)).toFixed(4)),
            Number(((width / 2) * Math.sin((i * Math.PI) / 36)).toFixed(4)),
          ]);
  const b = bounds(points);
  const area = points.reduce((sum, [x, y], i) => {
    const next = points[(i + 1) % points.length]!;
    return sum + x * next[1] - y * next[0];
  }, 0);
  const valid =
    Number.isFinite(area) &&
    Math.abs(area) > 0 &&
    (shape === 'custom' || (width > 0 && (shape === 'circle' || height > 0)));
  const field = (key: keyof typeof box, label: string) => (
    <label>
      {label} (mm)
      <input
        type="number"
        step="any"
        value={Number.isFinite(box[key]) ? box[key] : ''}
        onChange={(e) => setBox({ ...box, [key]: e.target.valueAsNumber })}
      />
    </label>
  );
  return (
    <>
      <button
        id={id}
        type="button"
        className="dialog-close"
        disabled={disabled}
        onClick={() => {
          setShape('custom');
          setCustom(value);
          setBox(bounds(polygon(value)));
          setOpen(true);
        }}
      >
        {t('Set...')}
      </button>
      {open && (
        <dialog
          className="preset-dialog"
          aria-label={t('Bed shape')}
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onCancel={() => setOpen(false)}
        >
          <WindowTitle title={t('Bed shape')} onClose={() => setOpen(false)} />
          <div className="preset-dialog-body bed-editor">
            <select aria-label={t('Shape')} value={shape} onChange={(e) => setShape(e.target.value)}>
              <option value="custom">{t('Custom')}</option>
              <option value="rectangle">{t('Rectangular')}</option>
              <option value="circle">{t('Circular')}</option>
            </select>
            {shape === 'custom' ? (
              <textarea
                className="setting-text"
                aria-label={t('Printable area')}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                placeholder="0x0,250x0,250x250,0x250"
              />
            ) : shape === 'circle' ? (
              field('width', t('Diameter'))
            ) : (
              <>
                {field('width', t('Width'))}
                {field('height', t('Height'))}
                {field('left', 'X')}
                {field('bottom', 'Y')}
              </>
            )}
            {valid && (
              <svg
                viewBox={[b.left, -b.bottom - b.height, b.width, b.height].join(' ')}
                aria-label={t('Printable area')}
              >
                <polygon
                  points={points.map(([x, y]) => x + ',' + -y).join(' ')}
                  fill="var(--orca-accent)"
                  fillOpacity=".15"
                  stroke="var(--orca-accent)"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            )}
            <footer className="preset-dialog-buttons">
              <button type="button" className="preset-dialog-button" onClick={() => setOpen(false)}>
                {t('Cancel')}
              </button>
              <button
                type="button"
                className="preset-dialog-button preset-dialog-primary"
                disabled={!valid}
                onClick={() => {
                  onChange(points.map((p) => p.join('x')).join(','));
                  setOpen(false);
                }}
              >
                {t('OK')}
              </button>
            </footer>
          </div>
        </dialog>
      )}
    </>
  );
}
