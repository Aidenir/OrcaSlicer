import type { Translator } from '../i18n/catalog';
import type { MenuEntry } from '../ui/ContextMenu';

/** The project's filaments as the sidebar lists them: their preset names and colours, by slot. */
export interface Filaments {
  names: readonly string[];
  colors: readonly string[];
}

/**
 * MenuFactory::append_menu_item_change_filament(): "Change Filament" for one item, "Set Filament for
 * selected items" for several, with an item per filament and, when a modifier is among them, "Default"
 * first. Nothing with one filament, as on the desktop.
 */
export function changeFilament(
  t: Translator['t'],
  filaments: Filaments,
  items: number,
  withDefault: boolean,
  onSet: (filament: number) => void,
): MenuEntry[] {
  if (filaments.names.length <= 1 || items === 0) return [];
  const entries: MenuEntry[] = [];
  if (withDefault) entries.push({ label: t('Default'), onSelect: () => onSet(0) });
  filaments.names.forEach((name, slot) =>
    entries.push({
      label: name || t('Filament %d', slot + 1),
      swatch: filaments.colors[slot] || 'transparent',
      onSelect: () => onSet(slot + 1),
    }),
  );
  return [
    { label: items === 1 ? t('Change Filament') : t('Set Filament for selected items'), submenu: entries },
  ];
}
