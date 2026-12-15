import type { EditableType, PresetNameCheck, PresetSummary } from '../api/presets';
import type { Translator } from '../i18n/catalog';

/** The title of the settings tab of a preset type, as the desktop's tabs name themselves. */
export const typeTitle = (t: Translator['t'], type: EditableType) =>
  type === 'print' ? t('Process') : type === 'filament' ? t('Filament') : t('Printer');

const UNUSABLE_SYMBOLS = '<>[]:/\\|?*"';
const SUFFIX_MODIFIED = ' (modified)';

/** The save dialog's message about a name (check_preset_name), one entry per line. */
export function nameMessage(t: Translator['t'], check: PresetNameCheck, name: string): string[] {
  const overwrite = t('Please note that saving will overwrite the current preset.');
  switch (check.reason) {
    case 'illegal_characters':
      return [t('Name is invalid;'), `${t('illegal characters:')} ${UNUSABLE_SYMBOLS}`];
    case 'illegal_suffix':
      return [t('Name is invalid;'), t('illegal suffix:'), SUFFIX_MODIFIED];
    case 'unavailable':
      return [t('Name is unavailable.')];
    case 'system_overwrite':
      return [t('Overwriting a system profile is not allowed.')];
    case 'exists':
      return [t('Preset "%1%" already exists.', name), overwrite];
    case 'exists_incompatible':
      return [
        t('Preset "%1%" already exists and is incompatible with the current printer.', name),
        overwrite,
      ];
    case 'empty':
      return [t('The name field is not allowed to be empty.')];
    case 'control_characters':
      return [t('Name is invalid;'), t('control characters are not allowed.')];
    case 'reserved':
      return [t('The name is a reserved system name.')];
    case 'too_long':
      return [t('The name is too long.')];
    case 'leading_space':
      return [t('The name is not allowed to start with a space.')];
    case 'trailing_space':
      return [t('The name is not allowed to end with a space.')];
    case 'alias':
      return [t('The name cannot be the same as a preset alias name.')];
    default:
      return check.message ? [check.message] : [];
  }
}

/** The name the desktop's save dialog proposes: a user preset's own, else "<name> - Copy". */
export function proposedName(tr: Translator, preset: PresetSummary | undefined, selected: string): string {
  if (!preset) return selected;
  if (preset.kind === 'default') return tr.t('Untitled');
  if (preset.kind === 'system') return `${preset.name} - ${tr.tc('PresetName', 'Copy')}`;
  return preset.name;
}
