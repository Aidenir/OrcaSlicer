import type { PresetSummary } from '../api/presets';

/**
 * The preset for a tray holding `type`: the remembered one, else the row's current one, else the
 * generic one, always of the tray's material.
 */
export function trayPreset(presets: PresetSummary[], type: string, current?: string, remembered?: string) {
  const options = presets.filter((p) => p.material === type);
  return (
    options.find((p) => p.name === remembered) ??
    options.find((p) => p.name === current) ??
    options.find((p) => p.label === 'Generic ' + type) ??
    options[0]
  );
}
