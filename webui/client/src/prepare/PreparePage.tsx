import { useEffect, useState } from 'react';

import { usePresets, useSelectPreset } from '../api/presets';
import { openProject } from '../api/projects';
import { useT } from '../i18n/store';
import { PreviewArea } from '../preview/PreviewArea';
import { Icon } from '../ui/Icon';
import { PlateArea } from './PlateArea';
import { PresetCombo } from './PresetCombo';
import { PrinterCard } from './PrinterCard';
import { PrinterDialog } from './PrinterDialog';
import { PrinterSettingsDialog } from './PrinterSettingsDialog';
import { ProcessPanel } from './ProcessPanel';
import { SlicedInfo } from './SlicedInfo';
import './prepare.css';

/**
 * The Prepare and Preview tabs: the preset sidebar beside the plate, as the desktop lays them out. The
 * desktop shows the same sidebar on both; here too it stays as the tabs switch, and only the canvas
 * beside it changes.
 */
export function PreparePage({ preview = false }: { preview?: boolean }) {
  const { t } = useT();
  const presets = usePresets();
  const select = useSelectPreset();
  const [printerDialog, setPrinterDialog] = useState(false);
  const [printerSettings, setPrinterSettings] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  const state = presets.data;
  const busy = select.isPending;
  // The filaments as the desktop's menus name them: by their presets' labels (Preset::label()).
  const filamentNames =
    state?.filament.selected.map(
      (name) => state.filament.presets.find((p) => p.name === name)?.label ?? name,
    ) ?? [];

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
          </header>
          {state && (
            <PrinterCard
              printer={state.printer}
              busy={busy}
              onAddRemove={() => setPrinterDialog(true)}
              onEdit={() => setPrinterSettings(true)}
            />
          )}
        </section>

        <section className="sidebar-section">
          <header className="sidebar-title">
            <Icon name="filament" size={18} />
            <span>{t('Filament')}</span>
          </header>
          {state?.filament.selected.map((name, slot) => (
            <PresetCombo
              key={slot}
              label={`${t('Filament')} ${slot + 1}`}
              className="filament-combo"
              presets={state.filament.presets}
              selected={name}
              dirty={slot === 0 && state.filament.dirty}
              disabled={busy}
              byVendor
              before={
                <span
                  className="filament-swatch"
                  style={{ background: state.filament.colors[slot] || 'transparent' }}
                  aria-hidden="true"
                >
                  {slot + 1}
                </span>
              }
              onSelect={(next) => select.mutate({ type: 'filament', name: next, slot })}
            />
          ))}
        </section>

        {state && (
          <ProcessPanel
            print={state.print}
            busy={busy}
            filaments={{ names: filamentNames, colors: state.filament.colors }}
          />
        )}

        {presets.isError && <p className="sidebar-error">{presets.error.message}</p>}
        {select.isError && <p className="sidebar-error">{select.error.message}</p>}

        <SlicedInfo />
      </aside>

      {state && preview ? (
        <PreviewArea
          bed={state.bed}
          colors={state.filament.colors}
          sidebar={sidebar}
          onToggleSidebar={() => setSidebar((s) => !s)}
        />
      ) : state ? (
        <PlateArea
          bed={state.bed}
          colors={state.filament.colors}
          filaments={filamentNames}
          sidebar={sidebar}
          onToggleSidebar={() => setSidebar((s) => !s)}
        />
      ) : (
        <div className="plate-area" />
      )}

      <PrinterDialog open={printerDialog} onClose={() => setPrinterDialog(false)} />
      <PrinterSettingsDialog
        open={printerSettings}
        printer={state?.printer}
        onClose={() => setPrinterSettings(false)}
      />
    </div>
  );
}
