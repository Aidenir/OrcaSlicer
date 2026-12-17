import type { PresetState } from '../api/presets';
import { useConfigSchema } from '../settings/layout';
import { useT } from '../i18n/store';

export function useSurfaceLabels(): Record<string, string> {
  const { t } = useT();
  return {
    hot_plate: t('High Temp Plate'),
    textured_plate: t('Textured PEI Plate'),
    eng_plate: t('Engineering Plate'),
    cool_plate: t('Cool Plate'),
    supertack_plate: t('Cool Plate SuperTack'),
    textured_cool_plate: t('Textured Cool Plate'),
  };
}

export function useBedTypes(bed?: PresetState['bed']) {
  const option = useConfigSchema().data?.options.curr_bed_type;
  return (option?.enum_values ?? bed?.types ?? [])
    .map((value, i) => ({ value, label: option?.enum_labels?.[i] ?? value }))
    .filter(({ value }) => bed?.types.includes(value) ?? true);
}
