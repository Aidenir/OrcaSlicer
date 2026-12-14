import { useState } from 'react';

import { printerCoverUrl, useSelectPreset, useSelectVariant, type PresetState } from '../api/presets';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';
import { PresetCombo } from './PresetCombo';

interface Props {
  printer: PresetState['printer'];
  busy: boolean;
  onAddRemove: () => void;
  onEdit: () => void;
}

/** The nozzle type as the desktop's variant box writes it under the variant (Sidebar::update_presets). */
const NOZZLE_TYPES: Record<string, string> = {
  hardened_steel: 'Hardened Steel',
  stainless_steel: 'Stainless Steel',
  tungsten_carbide: 'Tungsten Carbide',
  brass: 'Brass',
};

/**
 * The desktop sidebar's printer row: a card with the printer model's picture, the printer combo box
 * and, on hover, the edit button; beside it the variant box, which switches to the printer of another
 * nozzle, with the nozzle type under it.
 */
export function PrinterCard({ printer, busy, onAddRemove, onEdit }: Props) {
  const { t } = useT();
  const select = useSelectPreset();
  const variant = useSelectVariant();
  const [coverFailed, setCoverFailed] = useState<string>();
  const model = printer.model;
  const cover = model?.cover ? printerCoverUrl(model.vendor, model.id) : undefined;
  const nozzleType = NOZZLE_TYPES[printer.nozzle_type];
  const disabled = busy || select.isPending || variant.isPending;

  return (
    <div className="printer-row">
      <div className="printer-card">
        {cover && coverFailed !== cover ? (
          <img
            className="printer-card-picture"
            src={cover}
            alt={model?.name ?? ''}
            title={model?.name}
            draggable={false}
            onError={() => setCoverFailed(cover)}
          />
        ) : (
          <span className="printer-card-picture printer-card-placeholder">
            <Icon name="printer" size={28} />
          </span>
        )}
        <PresetCombo
          label={t('Printer')}
          className="printer-card-combo"
          presets={printer.presets}
          selected={printer.selected}
          dirty={printer.dirty}
          disabled={disabled}
          byVendor
          actions={[{ label: t('Select/Remove printers (system presets)'), onSelect: onAddRemove }]}
          onSelect={(name) => select.mutate({ type: 'printer', name })}
        />
        <button
          type="button"
          className="printer-card-edit"
          aria-label={t('Click to edit preset')}
          title={t('Click to edit preset')}
          onClick={onEdit}
        >
          <Icon name="edit" size={16} />
        </button>
      </div>
      {printer.variants.length > 0 && (
        <label className="variant-box" title={t('Variant')}>
          <span className="variant-box-title">{t('Variant')}</span>
          <select
            className="variant-box-select"
            aria-label={t('Variant')}
            value={printer.variant}
            disabled={disabled}
            onChange={(e) => variant.mutate(e.target.value)}
          >
            {printer.variants.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          <span className="variant-box-type">{nozzleType ? t(nozzleType) : '-'}</span>
        </label>
      )}
      {(select.isError || variant.isError) && (
        <p className="sidebar-error printer-row-error">{(select.error ?? variant.error)?.message}</p>
      )}
    </div>
  );
}
