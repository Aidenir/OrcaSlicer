import { create } from 'zustand';

/** Where the object or plate menu opens, and the objects it acts on (none for the plate's). */
export interface MenuRequest {
  x: number;
  y: number;
  objects: number[];
}

type Update<T> = T | ((now: T) => T);

interface PrepareSelection {
  /** The selected objects, by index: the 3D view and the object list select the same ones. */
  objects: ReadonlySet<number>;
  select(next: Update<ReadonlySet<number>>): void;
  /** Whether the Process panel shows the objects (its Objects mode) rather than the global settings. */
  objectsMode: boolean;
  setObjectsMode(on: boolean): void;
  /** The object or plate menu, opened from the 3D view or from the object list. */
  menu: MenuRequest | undefined;
  setMenu(menu: MenuRequest | undefined): void;
}

/** What the Prepare tab's 3D view and its sidebar share: the desktop's Selection and ParamsPanel mode. */
export const usePrepareSelection = create<PrepareSelection>()((set) => ({
  objects: new Set(),
  select: (next) => set((s) => ({ objects: typeof next === 'function' ? next(s.objects) : next })),
  objectsMode: false,
  setObjectsMode: (objectsMode) => set({ objectsMode }),
  menu: undefined,
  setMenu: (menu) => set({ menu }),
}));
