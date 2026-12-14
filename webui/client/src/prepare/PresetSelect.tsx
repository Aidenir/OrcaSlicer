import { groupPresets, type PresetSummary } from '../api/presets';
import { useT } from '../i18n/store';

interface Props {
  label: string;
  presets: readonly PresetSummary[];
  selected: string;
  disabled?: boolean;
  onSelect: (name: string) => void;
}

/** A preset combo box of the sidebar, with the desktop's groups. */
export function PresetSelect({ label, presets, selected, disabled, onSelect }: Props) {
  const { t } = useT();
  const { system, user } = groupPresets(presets);
  const option = (p: PresetSummary) => (
    <option key={p.name} value={p.name} title={p.name}>
      {p.label}
    </option>
  );
  // A selection the lists do not offer, such as an incompatible preset kept from before, still shows.
  const missing = selected && !presets.some((p) => p.name === selected);
  return (
    <select
      className="preset-select"
      aria-label={label}
      value={selected}
      disabled={disabled}
      onChange={(e) => onSelect(e.target.value)}
    >
      {missing && <option value={selected}>{selected}</option>}
      {user.length > 0 && <optgroup label={t('User presets')}>{user.map(option)}</optgroup>}
      {system.length > 0 && <optgroup label={t('System presets')}>{system.map(option)}</optgroup>}
    </select>
  );
}
