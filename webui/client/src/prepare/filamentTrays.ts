import { useMutation, useQuery } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import { presetsChanged, type PresetState } from '../api/presets';
import { useWithCloud } from '../device/elegooLink';
import { devicesKey, type Devices } from '../device/state';
import { useT } from '../i18n/store';
import { amsSlotLabel, type Slot } from './ams';
import { canvasTray, rememberedPreset, rememberPreset, type Tray } from './canvasMemory';
import { trayPreset } from './trayPreset';

type Filament = PresetState['filament'];
type Printer = Devices[number];

export function useTraySources() {
  const devices = useQuery({
    queryKey: devicesKey,
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/bambu/devices', { signal })),
    refetchInterval: 15000,
  });
  return useWithCloud(devices.data).filter((d) => d.state.slots?.length || d.state.canvas?.length);
}

export function loadedTrays({ state }: Printer): Slot[] {
  return (
    state.slots ??
    state.canvas?.map((row) => ({
      slot: row.unit * 4 + row.tray,
      type: row.type,
      color: row.color,
    })) ??
    []
  );
}

export function matchTray(
  presets: Filament['presets'],
  current: string | undefined,
  printer: Printer,
  slot: Slot,
) {
  const tray = canvasTray(printer, slot);
  const preset = trayPreset(presets, slot.type, current, tray && rememberedPreset(tray));
  return { preset, tray };
}

export function useAssignFilaments() {
  return useMutation({
    mutationFn: ({ original, slots }: { original: Filament; slots: { name: string; color: string }[] }) =>
      unwrap(
        api.PUT('/api/v1/presets/filaments/assign', {
          body: { selected: original.selected, colors: original.colors, slots },
        }),
      ),
    onSuccess: presetsChanged,
  });
}

// Resolve matches only for the open combo. Each project row may prefer a different preset.
export function useFilamentTrays() {
  const { t } = useT();
  const sources = useTraySources();
  const copy = useAssignFilaments();

  function groups(original: Filament, index: number) {
    function apply(slot: Slot, name: string, tray?: Tray) {
      const slots = original.selected.map((current, i) => ({
        name: i === index ? name : current,
        color: (i === index && slot.color) || original.colors[i] || '#FFFFFF',
      }));
      copy.mutate(
        { original, slots },
        {
          onSuccess: () => {
            if (tray) rememberPreset(tray, name);
          },
        },
      );
    }
    return sources.map((printer) => ({
      heading: [
        printer.state.canvas ? 'CANVAS' : t('AMS filament'),
        sources.length > 1 && (printer.name ?? printer.model_id),
        printer.simulated && t('Simulation'),
      ]
        .filter(Boolean)
        .join(' · '),
      options: loadedTrays(printer).map((slot) => {
        const { preset, tray } = matchTray(original.presets, original.selected[index], printer, slot);
        return {
          slot: amsSlotLabel(slot.slot),
          color: slot.color,
          label: preset?.label ?? slot.type,
          onSelect: preset && (() => apply(slot, preset.name, tray)),
        };
      }),
    }));
  }
  return { groups, isPending: copy.isPending, error: copy.error };
}
