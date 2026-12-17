import { useMutation, useQuery } from '@tanstack/react-query';

import { ApiError, api, unwrap } from './client';
import { queryClient } from './queryClient';
import type { components } from './schema.gen';

export type PresetState = components['schemas']['PresetState'];
export type PresetSummary = components['schemas']['PresetSummary'];
export type PresetType = components['schemas']['PresetType'];
export type PrinterCatalog = components['schemas']['PrinterCatalog'];
export type EditableType = components['schemas']['EditableType'];
export type EditedConfig = components['schemas']['EditedConfig'];
export type ConfigChange = components['schemas']['ConfigChange'];
export type UnsavedAction = components['schemas']['UnsavedAction'];
export type PresetNameCheck = components['schemas']['PresetNameCheck'];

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
export function presetsChanged(state: PresetState) {
  queryClient.setQueryData(PRESETS_KEY, state);
  void queryClient.invalidateQueries({ queryKey: ['preset-config'] });
  void queryClient.invalidateQueries({ queryKey: ['local-settings'] });
}

export function useFilamentCount() {
  return useMutation({
    mutationFn: (count: number) => unwrap(api.PUT('/api/v1/presets/filaments', { body: { count } })),
    onSuccess: presetsChanged,
  });
}

export interface SelectRequest {
  type: PresetType;
  name: string;
  slot?: number;
  unsaved?: UnsavedAction;
}

/**
 * Selects a preset. Over unsaved changes of the edited process or printer the server refuses with an
 * ApiError that unsavedChanges() reads, unless the request says what becomes of them.
 */
export function useSelectPreset() {
  return useMutation({
    mutationFn: (body: SelectRequest) => unwrap(api.POST('/api/v1/presets/select', { body })),
    onSuccess: presetsChanged,
  });
}

/** Switches the printer to another variant (nozzle) of its model; unsaved changes as useSelectPreset. */
export function useSelectVariant() {
  return useMutation({
    mutationFn: ({ variant, unsaved }: { variant: string; unsaved?: UnsavedAction }) =>
      unwrap(api.POST('/api/v1/presets/variant', { body: { variant, unsaved } })),
    onSuccess: presetsChanged,
  });
}

/** The settings that a refused selection would have lost, or undefined for any other error. */
export function unsavedChanges(error: unknown): string[] | undefined {
  if (!(error instanceof ApiError) || error.status !== 409 || error.code !== 'unsaved_changes')
    return undefined;
  const body = error.body as { modified?: unknown };
  return Array.isArray(body.modified) ? body.modified.filter((k): k is string => typeof k === 'string') : [];
}

/** Whether the edited preset may be saved under a name, as the desktop's save dialog tells. */
export function checkPresetName(type: EditableType, name: string, signal?: AbortSignal) {
  return unwrap(
    api.POST('/api/v1/presets/{type}/check-name', { params: { path: { type } }, body: { name }, signal }),
  );
}

/** Saves the edited preset: over the selected user preset without a name, else under the name. */
export function useSavePreset(type: EditableType, renameFrom?: string) {
  return useMutation({
    mutationFn: (name?: string) =>
      unwrap(
        api.POST('/api/v1/presets/{type}/save', {
          params: { path: { type } },
          body: { name, rename_from: renameFrom },
        }),
      ),
    onSuccess: presetsChanged,
  });
}

export function useComparePreset(type: EditableType, name: string, target?: string) {
  return useQuery({
    queryKey: ['preset-config', type, 'compare', name, target],
    queryFn: ({ signal }) =>
      unwrap(
        api.POST('/api/v1/presets/{type}/compare', {
          params: { path: { type } },
          body: { name, target },
          signal,
        }),
      ),
    gcTime: 0,
  });
}

/** Drops the unsaved changes of the edited preset. */
export function useDiscardChanges(type: EditableType) {
  return useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/presets/{type}/discard', { params: { path: { type } } })),
    onSuccess: presetsChanged,
  });
}

/** Deletes the selected user preset. */
export function useDeletePreset(type: EditableType) {
  return useMutation({
    mutationFn: (name: string) =>
      unwrap(api.POST('/api/v1/presets/{type}/delete', { params: { path: { type } }, body: { name } })),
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
    mutationFn: (body: { changes: ConfigChange[]; answers?: Record<string, boolean>; generation?: number }) =>
      unwrap(api.PATCH('/api/v1/presets/{type}/config', { params: { path: { type } }, body })),
    onSuccess: (config) => {
      queryClient.setQueryData(configKey(type), config);
      if (type === 'printer') void queryClient.invalidateQueries({ queryKey: configKey('print') });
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
      return queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
    },
  });
}

/** Presets grouped as the desktop's combo boxes group them: system presets first, then the user's. */
export function groupPresets(presets: readonly PresetSummary[]) {
  const system = presets.filter((p) => p.kind === 'system' || p.kind === 'default');
  const user = presets.filter((p) => p.kind === 'user' || p.kind === 'project');
  return { system, user };
}

export function usePresetArchive() {
  return useMutation({
    mutationFn: async (files?: File[]) => {
      if (files) {
        const totals = { imported: 0, skipped: 0 };
        try {
          for (const file of files) {
            try {
              const counts = await unwrap(
                api.POST('/api/v1/presets/bundle', {
                  headers: { 'Content-Type': 'application/octet-stream' },
                  body: file.name,
                  bodySerializer: () => file,
                }),
              );
              totals.imported += counts.imported;
              totals.skipped += counts.skipped;
            } catch (error) {
              throw new Error(file.name + ' — ' + (error as Error).message, { cause: error });
            }
          }
          return totals;
        } finally {
          await Promise.all(
            [PRESETS_KEY, ['preset-config'], CATALOG_KEY, ['saved-profile-export']].map((queryKey) =>
              queryClient.invalidateQueries({ queryKey }),
            ),
          );
        }
      }
      const blob = await unwrap(api.GET('/api/v1/presets/bundle', { parseAs: 'blob' }));
      const link = document.createElement('a');
      link.download = 'orca-presets.zip';
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    },
  });
}
