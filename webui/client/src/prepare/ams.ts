import type { components } from '../api/schema.gen';

export type Slot = components['schemas']['AmsSlot'];
export type Plan = components['schemas']['PrintPlan'];
type Material = components['schemas']['PlateMaterials'][number];
export type Assignment = Record<number, number>;

export function amsSlotLabel(slot: number) {
  const unit = Math.floor(slot / 4);
  if (unit >= 128) return 'HT' + (unit - 127);
  return unit < 16 ? String.fromCharCode(65 + unit) + ((slot % 4) + 1) : String(slot + 1);
}

export function requirements(plan: Plan) {
  const materials = new Map<number, Material>();
  const peers = new Map<number, Set<number>>();
  for (const plate of plan.items) {
    for (const material of plate.materials ?? []) {
      const id = material.filament;
      materials.set(id, material);
      const together = peers.get(id) ?? new Set<number>();
      for (const other of plate.materials ?? []) if (other.filament !== id) together.add(other.filament);
      peers.set(id, together);
    }
  }
  return { materials: [...materials.values()].sort((a, b) => a.filament - b.filament), peers };
}

export function compatible(material: Material, slot: Slot) {
  return slot.type === material.type;
}

function distance(color: string, other?: string) {
  if (!other || !/^#[0-9a-f]{6}$/i.test(color) || !/^#[0-9a-f]{6}$/i.test(other)) return Infinity;
  return [1, 3, 5].reduce(
    (sum, i) => sum + (parseInt(color.slice(i, i + 2), 16) - parseInt(other.slice(i, i + 2), 16)) ** 2,
    0,
  );
}

export function conflict(
  peers: Map<number, Set<number>>,
  mapping: Assignment,
  filament: number,
  slot: number,
) {
  return [...(peers.get(filament) ?? [])].some((id) => mapping[id] === slot);
}

// Reserve exact matches before assigning nearby colors. Separate plates may reuse a spool.
export function suggest(plan: Plan, slots: Slot[]): Assignment {
  const { materials, peers } = requirements(plan);
  const mapping: Assignment = {};
  const pairs = materials.flatMap((material) =>
    slots
      .filter((slot) => compatible(material, slot))
      .map((slot) => ({
        filament: material.filament,
        slot: slot.slot,
        score: distance(material.color, slot.color),
      })),
  );
  for (const { filament, slot } of pairs.sort((a, b) => a.score - b.score || a.slot - b.slot)) {
    if (mapping[filament] === undefined && !conflict(peers, mapping, filament, slot))
      mapping[filament] = slot;
  }
  return mapping;
}
export function trayInk(color?: string) {
  if (!color) return;
  const channel = (i: number) => parseInt(color.slice(i, i + 2), 16);
  return 0.299 * channel(1) + 0.587 * channel(3) + 0.114 * channel(5) > 140 ? '#111' : '#fff';
}
