import { useMutation, useQuery } from '@tanstack/react-query';

import { api, unwrap } from './client';
import { queryClient } from './queryClient';
import type { components } from './schema.gen';

export type PresetState = components['schemas']['PresetState'];
export type PresetSummary = components['schemas']['PresetSummary'];
export type PresetType = components['schemas']['PresetType'];
export type PrinterCatalog = components['schemas']['PrinterCatalog'];
export type EditableType = components['schemas']['EditableType'];
export type EditedConfig = components['schemas']['EditedConfig'];
export type ConfigChange = components['schemas']['ConfigChange'];

export const PRESETS_KEY = ['presets'] as const;
const CATALOG_KEY = ['printer-catalog'] as const;
const configKey = (type: EditableType) => ['preset-config', type] as const;

/** The selected presets, what each combo box offers, and the printer's bed. */
export function usePresets() {
  return useQuery({
    queryKey: PRESETS_KEY,
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/presets', { signal })),
  });
}

/** The preset state changed: the edited settings may belong to other presets now. */
function presetsChanged(state: PresetState) {
  queryClient.setQueryData(PRESETS_KEY, state);
  void queryClient.invalidateQueries({ queryKey: ['preset-config'] });
}

export function useSelectPreset() {
  return useMutation({
    mutationFn: (body: { type: PresetType; name: string; slot?: number }) =>
      unwrap(api.POST('/api/v1/presets/select', { body })),
    onSuccess: presetsChanged,
  });
}

/** Switches the printer to another variant (nozzle) of its model. */
export function useSelectVariant() {
  return useMutation({
    mutationFn: (variant: string) => unwrap(api.POST('/api/v1/presets/variant', { body: { variant } })),
    onSuccess: presetsChanged,
  });
}

/** The settings of the edited process or printer preset. */
export function useEditedConfig(type: EditableType, enabled = true) {
  return useQuery({
    queryKey: configKey(type),
    queryFn: ({ signal }) =>
      unwrap(api.GET('/api/v1/presets/{type}/config', { params: { path: { type } }, signal })),
    enabled,
  });
}

/** Changes settings of the edited preset; the preset state is fetched again for its dirty mark and bed. */
export function useEditConfig(type: EditableType) {
  return useMutation({
    mutationFn: (changes: ConfigChange[]) =>
      unwrap(api.PATCH('/api/v1/presets/{type}/config', { params: { path: { type } }, body: { changes } })),
    onSuccess: (config) => {
      queryClient.setQueryData(configKey(type), config);
      void queryClient.invalidateQueries({ queryKey: PRESETS_KEY });
    },
  });
}

/** The URL of a printer model's picture. */
export const printerCoverUrl = (vendor: string, model: string) =>
  `${import.meta.env.BASE_URL}api/v1/printers/cover/${encodeURIComponent(vendor)}/${encodeURIComponent(model)}`;

/** Every printer model of the bundled profiles; loaded when the printer dialog opens. */
export function usePrinterCatalog(enabled: boolean) {
  return useQuery({
    queryKey: CATALOG_KEY,
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/printers/catalog', { signal })),
    enabled,
    staleTime: Infinity,
  });
}

export function useSetInstalledVariants() {
  return useMutation({
    mutationFn: ({ vendor, model, installed }: { vendor: string; model: string; installed: string[] }) =>
      unwrap(
        api.PUT('/api/v1/printers/catalog/{vendor}/{model}', {
          params: { path: { vendor, model } },
          body: { installed },
        }),
      ),
    onSuccess: (state) => {
      presetsChanged(state);
      void queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
    },
  });
}

/** Presets grouped as the desktop's combo boxes group them: system presets first, then the user's. */
export function groupPresets(presets: readonly PresetSummary[]) {
  const system = presets.filter((p) => p.kind === 'system' || p.kind === 'default');
  const user = presets.filter((p) => p.kind === 'user' || p.kind === 'project');
  return { system, user };
}
