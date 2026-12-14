import { useEffect, useState } from 'react';

import { usePresets, useSelectPreset } from '../api/presets';
import { openProject } from '../api/projects';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';
import { PlateArea } from './PlateArea';
import { PresetSelect } from './PresetSelect';
import { PrinterDialog } from './PrinterDialog';
import { SlicedInfo } from './SlicedInfo';
import './prepare.css';

/** The Prepare tab: the preset sidebar beside the plate, as the desktop lays them out. */
export function PreparePage() {
  const { t } = useT();
  const presets = usePresets();
  const select = useSelectPreset();
  const [printerDialog, setPrinterDialog] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  const state = presets.data;
  const busy = select.isPending;

  useEffect(() => {
    openProject().catch((error: unknown) => console.error('Cannot open a project:', error));
  }, []);

  return (
    <div className="prepare" data-sidebar={sidebar ? undefined : 'collapsed'}>
      <aside className="sidebar" aria-label={t('Printer')} hidden={!sidebar}>
        <section className="sidebar-section">
          <header className="sidebar-title">
            <Icon name="printer" size={18} />
            <span>{t('Printer')}</span>
            <button
              type="button"
              className="sidebar-title-button"
              aria-label={t('Add/Remove printers')}
              title={t('Add/Remove printers')}
              onClick={() => setPrinterDialog(true)}
            >
              <Icon name="add" size={16} />
            </button>
          </header>
          {state && (
            <PresetSelect
              label={t('Printer')}
              presets={state.printer.presets}
              selected={state.printer.selected}
              disabled={busy}
              onSelect={(name) => select.mutate({ type: 'printer', name })}
            />
          )}
        </section>

        <section className="sidebar-section">
          <header className="sidebar-title">
            <Icon name="filament" size={18} />
            <span>{t('Filament')}</span>
          </header>
          {state?.filament.selected.map((name, slot) => (
            <div className="filament-slot" key={slot}>
              <span
                className="filament-swatch"
                style={{ background: state.filament.colors[slot] || 'transparent' }}
                aria-hidden="true"
              >
                {slot + 1}
              </span>
              <PresetSelect
                label={`${t('Filament')} ${slot + 1}`}
                presets={state.filament.presets}
                selected={name}
                disabled={busy}
                onSelect={(next) => select.mutate({ type: 'filament', name: next, slot })}
              />
            </div>
          ))}
        </section>

        <section className="sidebar-section">
          <header className="sidebar-title">
            <Icon name="process" size={18} />
            <span>{t('Process')}</span>
          </header>
          {state && (
            <PresetSelect
              label={t('Process')}
              presets={state.print.presets}
              selected={state.print.selected}
              disabled={busy}
              onSelect={(name) => select.mutate({ type: 'print', name })}
            />
          )}
        </section>

        {presets.isError && <p className="sidebar-error">{presets.error.message}</p>}
        {select.isError && <p className="sidebar-error">{select.error.message}</p>}

        <SlicedInfo />
      </aside>

      {state ? (
        <PlateArea
          bed={state.bed}
          colors={state.filament.colors}
          sidebar={sidebar}
          onToggleSidebar={() => setSidebar((s) => !s)}
        />
      ) : (
        <div className="plate-area" />
      )}

      <PrinterDialog open={printerDialog} onClose={() => setPrinterDialog(false)} />
    </div>
  );
}
