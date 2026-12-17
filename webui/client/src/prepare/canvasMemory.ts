/** The filament preset last applied to each CANVAS tray of a Centauri Carbon 2, kept in this browser. */
export interface Tray {
  printer: string;
  slot: number;
  type: string;
}

/** The CANVAS tray behind `slot`. A printer reporting AMS slots has none, so its sync stays as it was. */
export function canvasTray(
  printer: { id: string; state: { slots?: unknown[] } } | undefined,
  slot: { slot: number; type: string },
): Tray | undefined {
  return printer && !printer.state.slots
    ? { printer: printer.id, slot: slot.slot, type: slot.type }
    : undefined;
}

const key = ({ printer, slot }: Tray) => `canvas-tray-preset:${printer}:${slot}`;

// A browser that blocks or has filled its storage only loses the memory.
export function rememberedPreset(tray: Tray): string | undefined {
  try {
    return localStorage.getItem(key(tray)) ?? undefined;
  } catch {
    return undefined;
  }
}

export function rememberPreset(tray: Tray, preset: string) {
  try {
    localStorage.setItem(key(tray), preset);
  } catch {
    return;
  }
}

/** The trays of the rows with `row`'s moved last: the latest choice for a tray is the one remembered. */
export function touchRow(rows: ReadonlyMap<number, Tray>, row: number, tray = rows.get(row)) {
  const next = new Map(rows);
  next.delete(row);
  if (tray) next.set(row, tray);
  return next;
}
