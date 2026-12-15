import { useState } from 'react';

import { ApiError } from '../api/client';
import { useDeletePreset, useDiscardChanges, type EditableType, type PresetSummary } from '../api/presets';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';
import { ComparePresetsDialog, ConfirmDialog, SavePresetDialog } from './PresetDialogs';
import { typeTitle } from './presetNames';

/** What a combo box of an editable preset type shows: its presets, the selection and its dirty mark. */
export interface EditedPresets {
  selected: string;
  dirty: boolean;
  presets: readonly PresetSummary[];
}

/**
 * The buttons of the desktop's settings tab beside its preset box: save (which asks for the name), the
 * reset of all changes while there are some, and delete for a user preset.
 */
export function PresetActions({ type, state }: { type: EditableType; state: EditedPresets }) {
  const { t } = useT();
  const discard = useDiscardChanges(type);
  const remove = useDeletePreset(type);
  const [saving, setSaving] = useState<'rename' | 'save'>();
  const [compare, setCompare] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const preset = state.presets.find((p) => p.name === state.selected);
  const deletable = preset?.kind === 'user';

  const deleteError = (() => {
    const error = remove.error;
    if (!(error instanceof ApiError) || error.code !== 'preset_in_use') return error?.message;
    const body = error.body as { reason?: string; presets?: string[] };
    const presets = body.presets ?? [];
    const list = presets.map((name) => `\n - ${name}`).join('');
    if (body.reason !== 'inherited') return error.message + list;
    return `${t('Presets inherited by other presets cannot be deleted!')}\n${t(
      'The following preset inherits this preset.',
    )}${list}`;
  })();

  return (
    <div className="preset-actions">
      <button
        type="button"
        className="preset-action"
        aria-label={t('Save current %s', typeTitle(t, type))}
        title={t('Save current %s', typeTitle(t, type))}
        onClick={() => setSaving('save')}
      >
        <Icon name="save" size={16} />
      </button>
      {state.dirty && (
        <button
          type="button"
          className="preset-action"
          aria-label={t('Discard')}
          title={t('Click to reset all settings to the last saved preset.')}
          disabled={discard.isPending}
          onClick={() => discard.mutate()}
        >
          <Icon name="undo" size={16} />
        </button>
      )}
      {deletable && (
        <button
          type="button"
          className="preset-action"
          aria-label={t('Delete this preset')}
          title={t('Delete this preset')}
          onClick={() => {
            remove.reset();
            setDeleting(true);
          }}
        >
          <Icon name="cross" size={16} />
        </button>
      )}
      <button
        type="button"
        className="preset-action"
        title={t('Compare presets')}
        aria-label={t('Compare presets')}
        onClick={() => setCompare(true)}
      >
        <Icon name="compare" size={16} />
      </button>
      {compare && (
        <ComparePresetsDialog
          type={type}
          presets={state.presets}
          selected={state.selected}
          onClose={() => setCompare(false)}
        />
      )}
      {deletable && (
        <button
          type="button"
          className="preset-action"
          title={t('Rename')}
          aria-label={t('Rename')}
          onClick={() => setSaving('rename')}
        >
          <Icon name="edit" size={16} />
        </button>
      )}
      <SavePresetDialog
        rename={saving === 'rename'}
        type={type}
        open={!!saving}
        preset={preset}
        selected={state.selected}
        onClose={() => setSaving(undefined)}
      />
      <ConfirmDialog
        open={deleting}
        title={t('Delete Preset')}
        message={t('Are you sure you want to delete the selected preset?')}
        busy={remove.isPending}
        error={deleteError}
        onYes={() => remove.mutate(state.selected, { onSuccess: () => setDeleting(false) })}
        onClose={() => setDeleting(false)}
      />
    </div>
  );
}
