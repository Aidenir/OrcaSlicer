import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import { presetsChanged, type PresetState } from '../api/presets';
import { useBedTypes, useSurfaceLabels } from './surfaces';
import { useCurrentProject, useProject } from '../api/projects';
import { useT } from '../i18n/store';
export function BedType({ state, busy }: { state: PresetState; busy: boolean }) {
  const { t } = useT();
  const project = useCurrentProject((s) => s.id);
  const scene = useProject();
  const surfaces = useSurfaceLabels();
  const choices = useBedTypes(state.bed);
  const update = useMutation({
    mutationFn: (surface: string) =>
      unwrap(
        api.PUT('/api/v1/presets/bed', {
          body: { printer: state.printer.selected, surface },
        }),
      ),
    onSuccess: (data) => {
      if (project === useCurrentProject.getState().id) presetsChanged(data);
    },
  });
  const printer = state.printer.selected;
  const surface = state.bed.selected;
  const [last, remember] = useState<{
    project?: string;
    printer: string;
    surface?: string;
    replaced?: string;
  }>({ project, printer, surface });
  if (last.project !== project || last.printer !== printer || last.surface !== surface) {
    const unsupported =
      last.surface && (!state.bed.types_selectable || !state.bed.types.includes(last.surface));
    const replaced =
      last.project === project && last.printer !== printer && last.surface !== surface && unsupported
        ? last.surface
        : undefined;
    remember({ project, printer, surface, replaced });
  }
  const warnings = (
    <>
      {last.replaced && surface && (
        <p role="alert" className="sidebar-error">
          {t('Plate type')} · <s>{t(last.replaced)}</s> → {t(surface)}
        </p>
      )}
      {scene.data?.plates
        .filter((p) => p.unsupported_surface)
        .map((p) => (
          <p key={p.index} role="alert" className="sidebar-error">
            {t('Plate')} {p.index + 1} · <s>{p.unsupported_surface}</s> → {p.bed_type && surfaces[p.bed_type]}
          </p>
        ))}
    </>
  );
  if (!state.bed.types_selectable || !choices.length) return <>{warnings}</>;
  return (
    <>
      <label className="global-bed">
        {t('Plate type')}
        <select
          value={state.bed.selected ?? ''}
          disabled={busy || update.isPending || !project}
          onChange={(event) => update.mutate(event.target.value)}
        >
          {!choices.some((c) => c.value === state.bed.selected) && (
            <option value="" disabled>
              {state.bed.selected ?? '—'}
            </option>
          )}
          {choices.map(({ value, label }) => (
            <option key={value} value={value}>
              {t(label)}
            </option>
          ))}
        </select>
      </label>
      {warnings}
      {update.error && (
        <p className="sidebar-error" role="alert">
          {update.error.message}
        </p>
      )}
    </>
  );
}
