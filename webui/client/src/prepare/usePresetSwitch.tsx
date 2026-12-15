import { useState } from 'react';

import {
  unsavedChanges,
  useSavePreset,
  useSelectPreset,
  useSelectVariant,
  type EditableType,
  type UnsavedAction,
} from '../api/presets';
import { useT } from '../i18n/store';
import type { EditedPresets } from './PresetActions';
import { SavePresetDialog, UnsavedChangesDialog, type UnsavedChoice } from './PresetDialogs';

type Switch =
  | { kind: 'select'; name: string; slot?: number; after?: () => void }
  | { kind: 'variant'; variant: string; name: string };

/**
 * Selects another process or printer preset (or printer variant), and when the edited preset has
 * unsaved changes asks what becomes of them first, as the desktop's Tab::select_preset does. Render
 * `dialogs` where the asking dialogs belong.
 */
export function usePresetSwitch(type: EditableType, state: EditedPresets | undefined) {
  const { t } = useT();
  const select = useSelectPreset();
  const variant = useSelectVariant();
  const save = useSavePreset(type);
  const [pending, setPending] = useState<{ to: Switch; modified: string[] }>();
  const [saveAs, setSaveAs] = useState(false);

  const run = (to: Switch, unsaved?: UnsavedAction) => {
    const onSuccess = () => {
      setPending(undefined);
      if (to.kind === 'select') to.after?.();
    };
    const onError = (error: unknown) => {
      const modified = unsavedChanges(error);
      if (modified) setPending({ to, modified });
    };
    if (to.kind === 'select')
      select.mutate({ type, name: to.name, slot: to.slot, unsaved }, { onSuccess, onError });
    else variant.mutate({ variant: to.variant, unsaved }, { onSuccess, onError });
  };

  const choose = (choice: UnsavedChoice) => {
    if (!pending) return;
    if (choice !== 'save') return run(pending.to, choice);
    // A user preset is saved over itself; another is saved under the name the save dialog asks for.
    const preset = state?.presets.find((p) => p.name === state.selected);
    if (preset?.kind === 'user') save.mutate(undefined, { onSuccess: () => run(pending.to) });
    else setSaveAs(true);
  };

  // A refused selection is asked about, not shown as an error.
  const failed = [select, variant, save].find((m) => m.isError && !unsavedChanges(m.error));
  const preset = state?.presets.find((p) => p.name === state.selected);
  const dialogs = (
    <>
      <UnsavedChangesDialog
        type={type}
        open={pending !== undefined && !saveAs}
        preset={state?.selected ?? ''}
        target={pending?.to.name ?? t('the new profile')}
        modified={pending?.modified ?? []}
        busy={select.isPending || variant.isPending || save.isPending}
        onChoose={choose}
        onClose={() => setPending(undefined)}
      />
      <SavePresetDialog
        type={type}
        open={saveAs}
        preset={preset}
        selected={state?.selected ?? ''}
        onClose={() => setSaveAs(false)}
        onSaved={() => {
          if (!pending) return;
          setPending(undefined);
          run(pending.to);
        }}
      />
    </>
  );

  return {
    selectPreset: (name: string, slot?: number, after?: () => void) =>
      run({ kind: 'select', name, slot, after }),
    selectVariant: (v: string, name: string) => run({ kind: 'variant', variant: v, name }),
    isPending: select.isPending || variant.isPending || save.isPending,
    error: failed?.error,
    dialogs,
  };
}
