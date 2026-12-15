import { useId, useState } from 'react';
import { usePresets } from '../api/presets';
import { savePlateSettings, useLocalSettings, type Project } from '../api/projects';
import { useT } from '../i18n/store';
import { useConfigSchema } from '../settings/layout';
import { Dialog } from './ObjectDialogs';
import { PlateOrder } from './PlateOrder';

// The plate's own settings the dialog sets; '' is "Same as Global".
const KEYS = ['curr_bed_type', 'print_sequence', 'spiral_mode'] as const;
type Choices = Record<(typeof KEYS)[number], string>;

/**
 * The plate's settings icon (Plater::open_platesettings_dialog()): its name, bed type, print sequence, spiral
 * vase and filament sequences, each the plate's own or the global one.
 */
export function PlateSettingsDialog({
  project,
  plate,
  onRename,
  onError,
  onClose,
}: {
  project: Project;
  plate: number;
  onRename(name: string): void;
  onError(message: string): void;
  onClose(): void;
}) {
  const { t } = useT();
  const { read, write } = useLocalSettings(project, { plate });
  const schema = useConfigSchema();
  const bed = usePresets().data?.bed;
  const name = project.plates[plate]?.name ?? '';
  const [plateName, setPlateName] = useState(name);
  const [edited, setEdited] = useState<Partial<Choices>>({});
  const ids = { name: useId(), bed: useId(), sequence: useId(), spiral: useId() };
  const values = read.data?.values ?? {};
  const own = new Set(read.data?.modified ?? []);
  const choice = (key: keyof Choices) => edited[key] ?? (own.has(key) ? (values[key] ?? '') : '');
  const set = (key: keyof Choices, value: string) => setEdited({ ...edited, [key]: value });

  const bedType = schema.data?.options['curr_bed_type'];
  const bedTypes = (bedType?.enum_values ?? [])
    .map((value, i) => ({ value, label: bedType?.enum_labels?.[i] ?? value }))
    .filter(({ value }) => bed?.types.includes(value) ?? true);

  // The settings first: each is made against the project's revision, which the rename moves on.
  const apply = async () => {
    const changes = KEYS.filter((key) => choice(key) !== (own.has(key) ? values[key] : '')).map((key) =>
      choice(key) === '' ? { key } : { key, value: choice(key) },
    );
    try {
      if (changes.length > 0)
        await savePlateSettings(project.id, read.data?.revision ?? project.revision, plate, changes);
      if (plateName !== name) onRename(plateName);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Dialog title={t('Plate Settings')} valid={read.isSuccess} onOk={() => void apply()} onClose={onClose}>
      <div className="clone-dialog-body plate-settings-body">
        <label htmlFor={ids.name}>{t('Plate name')}</label>
        <input
          id={ids.name}
          type="text"
          value={plateName}
          maxLength={250}
          onChange={(e) => setPlateName(e.target.value)}
        />
        <label htmlFor={ids.bed}>{t('Bed type')}</label>
        <select
          id={ids.bed}
          value={choice('curr_bed_type')}
          disabled={!bed?.types_selectable}
          onChange={(e) => set('curr_bed_type', e.target.value)}
        >
          <option value="">{t('Same as Global Plate Type')}</option>
          {bedTypes.map(({ value, label }) => (
            <option key={value} value={value}>
              {t(label)}
            </option>
          ))}
        </select>
        <label htmlFor={ids.sequence}>{t('Print sequence')}</label>
        <select
          id={ids.sequence}
          value={choice('print_sequence')}
          onChange={(e) => set('print_sequence', e.target.value)}
        >
          <option value="">{t('Same as Global Print Sequence')}</option>
          <option value="by layer">{t('By Layer')}</option>
          <option value="by object">{t('By Object')}</option>
        </select>
        <label htmlFor={ids.spiral}>{t('Spiral vase')}</label>
        <select
          id={ids.spiral}
          value={choice('spiral_mode')}
          onChange={(e) => set('spiral_mode', e.target.value)}
        >
          <option value="">{t('Same as Global')}</option>
          <option value="1">{t('Enable')}</option>
          <option value="0">{t('Disable')}</option>
        </select>
        {read.data?.sequences && (
          // Enter in the sequence editor must not submit this dialog.
          <div className="plate-settings-order" onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}>
            <PlateOrder
              sequences={read.data.sequences}
              pending={write.isPending}
              error={write.error?.message}
              save={(sequences, done) => write.mutate({ sequences }, { onSuccess: done })}
            />
          </div>
        )}
      </div>
    </Dialog>
  );
}
