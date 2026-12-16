import { afterEach, expect, it, vi } from 'vitest';
import type { PresetSummary } from '../api/presets';
import { canvasTray, rememberPreset, rememberedPreset, touchRow } from './canvasMemory';
import { trayPreset } from './trayPreset';

const preset = (name: string, material: string) => ({ name, label: name, material }) as PresetSummary;
const presets = [preset('Generic PLA', 'PLA'), preset('My PLA', 'PLA'), preset('Generic PETG', 'PETG')];

afterEach(() => vi.unstubAllGlobals());

it('remembers a preset for each tray of each printer', () => {
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => stored.set(k, v),
  });
  rememberPreset({ printer: 'a', slot: 1, type: 'PLA' }, 'My PLA');
  expect(rememberedPreset({ printer: 'a', slot: 1, type: 'PLA' })).toBe('My PLA');
  expect(rememberedPreset({ printer: 'a', slot: 2, type: 'PLA' })).toBeUndefined();
  expect(rememberedPreset({ printer: 'b', slot: 1, type: 'PLA' })).toBeUndefined();
});

it('prefers the remembered preset while its material is in the tray', () => {
  expect(trayPreset(presets, 'PLA', 'Generic PLA', 'My PLA')?.name).toBe('My PLA');
  expect(trayPreset(presets, 'PETG', 'Generic PLA', 'My PLA')?.name).toBe('Generic PETG');
  expect(trayPreset(presets, 'PLA', undefined, 'Deleted PLA')?.name).toBe('Generic PLA');
});

it('keeps the row preset, then the generic one, without a memory', () => {
  expect(trayPreset(presets, 'PLA', 'My PLA')?.name).toBe('My PLA');
  expect(trayPreset(presets, 'PLA', 'Generic PETG')?.name).toBe('Generic PLA');
});

it('has no memory for AMS trays or a browser that blocks storage', () => {
  const slot = { slot: 1, type: 'PLA' };
  expect(canvasTray({ id: 'a', state: { slots: [slot] } }, slot)).toBeUndefined();
  expect(canvasTray({ id: 'a', state: {} }, slot)).toEqual({ printer: 'a', slot: 1, type: 'PLA' });
  const blocked = () => {
    throw new Error('blocked');
  };
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
  expect(() => rememberPreset({ printer: 'a', slot: 1, type: 'PLA' }, 'My PLA')).not.toThrow();
  expect(rememberedPreset({ printer: 'a', slot: 1, type: 'PLA' })).toBeUndefined();
});

it('orders the rows by the latest choice', () => {
  const tray = { printer: 'a', slot: 1, type: 'PLA' };
  const rows = touchRow(touchRow(new Map(), 0, tray), 1, tray);
  expect([...touchRow(rows, 0).keys()]).toEqual([1, 0]);
  expect([...touchRow(rows, 0, undefined).keys()]).toEqual([1, 0]);
});
