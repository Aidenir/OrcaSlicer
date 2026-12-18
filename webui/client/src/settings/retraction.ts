type Values = Record<string, string>;
const at = (values: Values, key: string, index: number) => values[key]?.split(',')[index] ?? '';

// TabPrinter::toggle_options reads the active variant, even on a single-extruder printer.
export function retractionReason(key: string, values: Values, index: number) {
  const firmware = values.use_firmware_retraction === '1';
  const enabled = firmware || parseFloat(at(values, 'retraction_length', index)) > 0;
  switch (key) {
    case 'retraction_length':
      if (firmware)
        return 'Retraction length is controlled by the firmware while firmware retraction is enabled.';
      break;
    case 'retraction_minimum_travel':
    case 'retract_when_changing_layer':
    case 'z_hop':
      if (!enabled)
        return 'Set retraction length above zero or enable firmware retraction to use this setting.';
      break;
    case 'retract_lift_above':
    case 'retract_lift_below':
    case 'retract_lift_enforce':
      if (!enabled || !(parseFloat(at(values, 'z_hop', index)) > 0))
        return 'Enable retraction and set Z hop above zero to use this setting.';
      break;
    case 'travel_slope':
      if (at(values, 'z_hop_types', index) === 'Normal Lift')
        return 'Select a Z hop type other than Normal to edit travel slope.';
      break;
    case 'wipe_distance':
      if (!enabled || at(values, 'wipe', index) !== '1')
        return 'Enable retraction and wiping to edit wipe distance.';
      break;
    case 'retract_before_wipe':
    case 'retract_after_wipe': {
      const before = key === 'retract_before_wipe';
      if (
        !enabled ||
        at(values, 'wipe', index) !== '1' ||
        parseFloat(at(values, before ? 'retract_after_wipe' : 'retract_before_wipe', index)) >= 100
      )
        return before
          ? 'Enable retraction and wiping, and set retract after wipe below 100% to edit retract before wipe.'
          : 'Enable retraction and wiping, and set retract before wipe below 100% to edit retract after wipe.';
      break;
    }
    case 'retraction_speed':
    case 'deretraction_speed':
    case 'retract_restart_extra':
      if (!enabled || firmware)
        return 'Set retraction length above zero and disable firmware retraction to edit this setting.';
  }
}

// Both portions of the wipe share a single retraction. Commit any adjustment atomically.
export function printerChanges(key: string, value: string, index: number, values: Values) {
  const changes = [{ key, value, index }];
  if (key !== 'retract_before_wipe' && key !== 'retract_after_wipe') return changes;
  const percent = Number(value.trim().replace(/%$/, ''));
  if (!Number.isFinite(percent) || !value.trim()) return changes;
  const before = key === 'retract_before_wipe';
  const limit = before ? 100 : 100 - parseFloat(at(values, 'retract_before_wipe', index));
  if (!Number.isFinite(limit)) return changes;
  const next = Math.max(0, Math.min(limit, percent));
  changes[0]!.value = next + '%';
  if (before && parseFloat(at(values, 'retract_after_wipe', index)) > 100 - next)
    changes.push({ key: 'retract_after_wipe', value: 100 - next + '%', index });
  return changes;
}
