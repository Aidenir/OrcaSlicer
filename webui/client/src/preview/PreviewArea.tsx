import { useCallback, useEffect, useRef, useState } from 'react';

import { useCurrentProject, useProject, useSlicePlate, useSliceResult, useToolpaths } from '../api/projects';
import { useT } from '../i18n/store';
import { PlateList } from '../prepare/PlateList';
import { useSliceJob } from '../prepare/slicing';
import type { Bed } from '../scene/plates';
import { Icon } from '../ui/Icon';
import { Legend } from './Legend';
import { ToolpathCanvas } from './ToolpathCanvas';
import { ViewType } from './toolpaths';
import type { ToolpathView } from './toolpathView';
import './preview.css';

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
  if (!filled) return <span className="plate-badge-dim" />;
  if (job?.state === 'running')
    return (
      <>
        <span className="plate-badge-dim" style={{ height: `${100 - job.percent}%` }} />
        <span className="plate-badge-pill plate-badge-progress">{job.percent}%</span>
      </>
    );
  if (job?.state === 'failed')
    return (
      <>
        <span className="plate-badge-failed" aria-hidden="true">
          !
        </span>
        <span className="plate-badge-pill plate-badge-review">{t('Review')}</span>
      </>
    );
  if (result?.state === 'done' && !result.stale) return null;
  return (
    <>
      <span className="plate-badge-dim" />
      <span className="plate-badge-pill">{t('Slice')}</span>
    </>
  );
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
  const [view, setView] = useState<ToolpathView>();
  // Bumped when the viewer changes, so the legend reads it again.
  const [, setVersion] = useState(0);
  // The default view type last applied: Filament for a print of several filaments, else Line Type,
  // applied again only when that choice changes, so a view type picked by hand stays
  // (GCodeViewer::apply_default_view_type).
  const defaultView = useRef('');

  const objects = project.data?.objects ?? [];
  const plates = project.data?.plates ?? [{ index: 0, offset: [0, 0] }];
  const filled = (index: number) => objects.some((o) => o.instances.some((i) => i.plate === index));
  const sliced = result.data?.state === 'done' && !result.data.stale;
  const toolpaths = useToolpaths(id, plate, sliced ? result.data : undefined);

  // As the desktop (Plater::priv::set_current_panel): showing a plate that has objects but no current
  // slice slices it. Once for each plate and state, so a slice that fails is not retried in a loop.
  const asked = useRef('');
  const running = job?.state === 'running' || slice.isPending;
  const needsSlice = (index: number) => id !== undefined && filled(index) && !running && project.isSuccess;
  const autoSlice = needsSlice(plate) && result.isSuccess && !sliced && job?.state !== 'failed';
  const key = `${id}/${plate}/${project.data?.revision}/${result.data?.stale}`;
  const { mutate } = slice;
  useEffect(() => {
    if (!autoSlice || asked.current === key) return;
    asked.current = key;
    mutate({ id: id!, plate });
  }, [autoSlice, key, id, plate, mutate]);

  const onView = useCallback((loaded: ToolpathView | undefined) => {
    if (loaded?.hasToolpaths) {
      const multi = loaded.viewer.getUsedExtrudersIds().length > 1;
      if (defaultView.current !== String(multi)) {
        defaultView.current = String(multi);
        loaded.viewer.setViewType(multi ? ViewType.ColorPrint : ViewType.FeatureType);
        loaded.render();
      }
    }
    setView(loaded);
    setVersion((v) => v + 1);
  }, []);
  const changed = useCallback(() => {
    view?.render();
    setVersion((v) => v + 1);
  }, [view]);
  // A plate's thumbnail selects it, and slices it when it has no current slice, as the desktop's.
  const select = (index: number) => {
    setPlate(index);
    if (index === plate && needsSlice(index) && !sliced) mutate({ id: id!, plate: index });
  };

  return (
    <div className="plate-area preview-area" data-sliced={sliced ? 'true' : undefined}>
      <ToolpathCanvas
        bed={bed}
        plates={plates}
        current={plate}
        toolpaths={sliced ? toolpaths.data : undefined}
        onView={onView}
      />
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
      {view?.hasToolpaths && sliced && result.data && (
        <Legend view={view} result={result.data} onChange={changed} />
      )}
      {toolpaths.isError && (
        <div className="canvas-notice canvas-error" role="alert">
          {toolpaths.error.message}
        </div>
      )}
      {slice.isError && (
        <div className="canvas-notice canvas-error" role="alert">
          {slice.error.message}
        </div>
      )}
    </div>
  );
}
