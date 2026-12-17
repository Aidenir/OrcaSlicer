import { useSurfaceLabels } from './surfaces';
import type { ReactNode } from 'react';

import type { ModelObject, Project } from '../api/projects';
import { useT } from '../i18n/store';
import type { Bed } from './sceneView';

interface PlateListProps {
  bed: Bed;
  plates: Project['plates'];
  objects: readonly ModelObject[];
  colors: readonly string[];
  current: number;
  onSelect(plate: number): void;
  /** What a thumbnail shows over its plate: the Preview tab's slice state. */
  badge?(plate: number): ReactNode;
}

/**
 * The desktop's plate thumbnails, down the left of the canvas (the preview's plate list): one per
 * plate, the current one outlined. Each draws its objects' footprints from above.
 */
export function PlateList({ bed, plates, objects, colors, current, onSelect, badge }: PlateListProps) {
  const { t } = useT();
  const surfaces = useSurfaceLabels();
  const xs = bed.area.map((p) => p[0]!);
  const ys = bed.area.map((p) => p[1]!);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  if (!Number.isFinite(minX)) return null;
  const outline = bed.area.map(([x, y]) => `${x},${maxY + minY - y!}`).join(' ');

  return (
    <nav className="plate-list" aria-label={t('Plate')}>
      {plates.map((plate) => {
        const [ox, oy] = plate.offset as [number, number];
        return (
          <button
            key={plate.index}
            type="button"
            className="plate-thumb"
            aria-label={`${t('Plate')} ${plate.index + 1}`}
            title={plate.bed_type && surfaces[plate.bed_type]}
            aria-description={plate.bed_type && surfaces[plate.bed_type]}
            aria-current={plate.index === current || undefined}
            onClick={() => onSelect(plate.index)}
          >
            <span className="plate-thumb-index">{plate.index + 1}</span>
            <svg viewBox={`${minX} ${minY} ${maxX - minX} ${maxY - minY}`} aria-hidden="true">
              <polygon points={outline} className="plate-thumb-bed" />
              {objects.flatMap((object) =>
                object.instances
                  .filter((instance) => instance.plate === plate.index)
                  .map((instance) => {
                    const [x0, y0] = instance.bbox.min as [number, number];
                    const [x1, y1] = instance.bbox.max as [number, number];
                    const extruder = object.volumes[0]?.extruder ?? 1;
                    return (
                      <rect
                        key={`${object.id}-${instance.id}`}
                        x={x0 - ox}
                        // SVG's y runs down; the bed's runs up, the front at the bottom
                        y={maxY + minY - (y1 - oy)}
                        width={x1 - x0}
                        height={y1 - y0}
                        fill={colors[extruder - 1] || '#909090'}
                      />
                    );
                  }),
              )}
            </svg>
            {plate.bed_type && surfaces[plate.bed_type] && (
              <span className="plate-surface">{surfaces[plate.bed_type]}</span>
            )}
            {badge?.(plate.index)}
          </button>
        );
      })}
    </nav>
  );
}
