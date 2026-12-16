import { expect, it } from 'vitest';
import { suggest, type Plan, type Slot } from './ams';

const plan: Plan = {
  printer: 'P2S',
  queue: '',
  plate: null,
  revision: 1,
  items: [
    {
      plate: 0,
      materials: [
        { filament: 0, type: 'PLA', color: '#252523' },
        { filament: 2, type: 'PLA', color: '#202020' },
        { filament: 3, type: 'PETG', color: '#202020' },
      ],
    },
  ],
};
const slots: Slot[] = [
  { slot: 0, type: 'PLA', color: '#202020' },
  { slot: 1, type: 'PLA', color: '#252523', remaining: 0 },
  { slot: 2, type: 'PLA', color: '#FFFFFF' },
  { slot: 4, type: 'PLA', color: '#505050' },
  { slot: 5, type: 'PETG' },
];

it('matches loaded spools by type and color even when the remaining estimate is zero', () => {
  expect(suggest(plan, slots)).toEqual({ 0: 1, 2: 0, 3: 5 });
});
it('leaves incompatible materials unmapped and preserves sparse filament indices', () => {
  expect(suggest(plan, slots.slice(0, 1))).toEqual({ 2: 0 });
});
it('allows the same spool on different plates when neither needs both filaments', () => {
  const separate = {
    ...plan,
    items: plan.items[0]!.materials!.map((m, plate) => ({ plate, materials: [m] })),
  };
  expect(suggest(separate, slots.slice(0, 1))).toEqual({ 0: 0, 2: 0 });
});
