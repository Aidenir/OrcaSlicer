import { create } from 'zustand';
import { keys as defaults } from '../scene/shortcuts.gen';

export type Action = keyof typeof defaults;
type Bindings = Record<Action, string>;
export const actions = Object.keys(defaults) as Action[];
export const editable = new Set<Action>([
  'open_project',
  'save_project',
  'import_model',
  'select_all',
  'undo',
  'redo',
  'cut',
  'copy',
  'paste',
  'clone_selected',
  'add_instance',
  'remove_instance',
  ...actions.filter(
    (a) =>
      (a.startsWith('gizmo_') && a !== 'gizmo_displacement') || (a.startsWith('view_') && a !== 'view_plate'),
  ),
  'arrange',
  'orient',
  'toggle_printable',
  'toggle_auto_drop',
]);
export function allowed(action: Action, key: string, keys: Bindings) {
  if (!editable.has(action)) return false;
  if (key === keys[action]) return true;
  if (actions.some((a) => a !== action && keys[a] === key && (editable.has(a) || key !== defaults[action])))
    return false;
  if (key === defaults[action]) return true;
  return defaults[action].startsWith('Ctrl+')
    ? /^Ctrl\+[A-Z;,./]$/.test(key) && !/^Ctrl\+[BHLNPRTUVWQ]$/.test(key)
    : /^[A-Z0-9;,./-]$/.test(key);
}
const storage = 'orca.preferences';
function load() {
  const keys: Bindings = { ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(storage) ?? '{}');
    for (let i = 0; i < editable.size; i++) {
      let updated = false;
      for (const action of editable) {
        const key = saved.keys?.[action];
        if (typeof key === 'string' && key !== keys[action] && allowed(action, key, keys)) {
          keys[action] = key;
          updated = true;
        }
      }
      if (!updated) break;
    }
    return { keys, imperial: saved.imperial === true, backgroundSlice: saved.backgroundSlice === true };
  } catch {
    return { keys, imperial: false, backgroundSlice: false };
  }
}
export const usePreferences = create<ReturnType<typeof load>>(() => load());
usePreferences.subscribe((state) => {
  try {
    localStorage.setItem(storage, JSON.stringify(state));
  } catch {
    /* Session only when storage is disabled. */
  }
});
export const useShortcuts = () => usePreferences((s) => s.keys);
