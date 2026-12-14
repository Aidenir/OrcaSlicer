import { useMutation, useQuery } from '@tanstack/react-query';

import { api, unwrap } from './client';
import { queryClient } from './queryClient';
import type { components } from './schema.gen';

export type PresetState = components['schemas']['PresetState'];
export type PresetSummary = components['schemas']['PresetSummary'];
export type PresetType = components['schemas']['PresetType'];
export type PrinterCatalog = components['schemas']['PrinterCatalog'];

export const PRESETS_KEY = ['presets'] as const;
const CATALOG_KEY = ['printer-catalog'] as const;

/** The selected presets, what each combo box offers, and the printer's bed. */
export function usePresets() {
  return useQuery({
    queryKey: PRESETS_KEY,
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/presets', { signal })),
  });
}

export function useSelectPreset() {
  return useMutation({
    mutationFn: (body: { type: PresetType; name: string; slot?: number }) =>
      unwrap(api.POST('/api/v1/presets/select', { body })),
    onSuccess: (state) => queryClient.setQueryData(PRESETS_KEY, state),
  });
}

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
      queryClient.setQueryData(PRESETS_KEY, state);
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
