import { FailureNotice } from '../app/FailureNotice';
import { BedType } from './BedType';
import { FlushingVolumes } from './FlushingVolumes';
import { ProjectTabs } from '../app/ProjectTabs';
import { FilamentCatalog } from './FilamentCatalog';
import { PlateMenu } from './PlateMenu';
import { useEffect, useState, useMemo } from 'react';

import { usePresets, useFilamentCount } from '../api/presets';
import { useFilamentTrays } from './filamentTrays';
import { gcodeWarning } from './gcodeWarning';
import { useSliceJob } from './slicing';
import {
  openProject,
  useCurrentProject,
  useProject,
  useRemoveFilament,
  useSliceRequests,
  useSliceResult,
} from '../api/projects';
import { useT } from '../i18n/store';
import { PreviewArea } from '../preview/PreviewArea';
import { Icon } from '../ui/Icon';
import { RemoveFilament } from './RemoveFilament';
import { FilamentAssignments } from './FilamentAssignments';
import { PlateArea } from './PlateArea';
import { PresetArchiveDialog } from './PresetArchiveDialog';
import { trayInk } from './ams';
import { PresetCombo } from './PresetCombo';
import { PrinterCard } from './PrinterCard';
import { PrinterDialog } from './PrinterDialog';
import { PrinterSettingsDialog } from './PrinterSettingsDialog';
import { ProcessPanel } from './ProcessPanel';
import { SettingsSidebar } from './SettingsSidebar';
import { SetupWizard } from './SetupWizard';
import { SlicedInfo } from './SlicedInfo';
import { usePresetSwitch } from './usePresetSwitch';
import { useCompact } from '../app/useCompact';
import './prepare.css';

// Keep failures visible even when the sidebar is collapsed or Slice all finishes on another plate.
function SliceFailure({ id, plate }: { id: string; plate: number }) {
  const { t } = useT();
  const job = useSliceJob(id, plate);
  const current = useCurrentProject((s) => s.plate === plate);
  const result = useSliceResult(current ? id : undefined, plate);
  const error = useSliceRequests((s) => s.errors[`${id}/${plate}`]);
  const [dismissed, dismiss] = useState<Error | string>();
  const failed = job?.state === 'failed';
  const blocked =
    current && job?.state !== 'running' && result.data?.state === 'done' && !result.data.stale
      ? result.data.gcode_warnings?.map((w) => gcodeWarning(t, w)).filter((w) => w.error)
      : undefined;
  let failure: Error | string | undefined;
  let message: string;
  if (error) {
    failure = error;
    message = error.message;
  } else if (failed) {
    failure = job.id;
    message = job.error || job.message;
  } else if (result.error) {
    failure = result.error;
    message = result.error.message;
  } else if (blocked?.length) {
    message = blocked.map((w) => w.text).join('\n');
    failure = result.data?.slice_id ?? message;
  } else return null;
  if (failure === dismissed) return null;
  const label = `${t('Plate')} ${plate + 1}`;
  return (
    <FailureNotice
      label={
        current ? (
          <strong>{label}</strong>
        ) : (
          <button type="button" onClick={() => useCurrentProject.getState().setPlate(plate)}>
            {label}
          </button>
        )
      }
      message={message}
      dismiss={() => dismiss(failure)}
    />
  );
}

/**
 * The Prepare and Preview tabs: the preset sidebar beside the plate, as the desktop lays them out. The
 * desktop shows the same sidebar on both; here too it stays as the tabs switch, and only the canvas
 * beside it changes.
 */
export function PreparePage({ preview = false }: { preview?: boolean }) {
  const { t } = useT();
  const presets = usePresets();
  const [flushing, setFlushing] = useState(false);
  const [assign, setAssign] = useState<number>();
  const copy = useFilamentTrays();
  const [catalog, setCatalog] = useState(false);
  const [filamentSettings, setFilamentSettings] = useState(false);
  const [setup, setSetup] = useState(false);
  const [archive, setArchive] = useState(false);
  const [printerDialog, setPrinterDialog] = useState(false);
  const [printerSettings, setPrinterSettings] = useState(false);
  const compact = useCompact();
  const [desktopSidebar, setDesktopSidebar] = useState(true);
  const [section, setSection] = useState(preview ? 'Summary' : 'Process');
  const [sheet, setSheet] = useState(false);
  const sidebar = compact ? sheet : desktopSidebar;
  const setSidebar = compact ? setSheet : setDesktopSidebar;
  // Slicing opens Preview. Leave the toolpaths visible even if Settings was open.
  const [wasPreview, setWasPreview] = useState(preview);
  if (wasPreview !== preview) {
    setWasPreview(preview);
    setSection(preview ? 'Summary' : 'Process');
    setSheet(false);
  }
  const state = presets.data;
  const model = state?.printer.model;
  const bed = useMemo(
    () => state && { ...state.bed, profile: model ? model.vendor + '/' + model.name : undefined },
    [state, model],
  );
  const slot = state?.filament.editing ?? 0;
  const filament = state && { ...state.filament, selected: state.filament.selected[slot] ?? '' };
  const select = usePresetSwitch('filament', filament);
  const project = useProject();
  const resize = useFilamentCount();
  const remove = useRemoveFilament();
  const [confirmation, setConfirmation] = useState<{ id: string; revision: number; slot: number }>();
  const count = state?.filament.selected.length ?? 0;
  function removeLast() {
    if (!project.data) return;
    remove.reset();
    const { id, revision, objects } = project.data;
    const target = { id, revision, slot: count };
    const inUse = objects.some(
      (object) =>
        object.filament === count ||
        object.volumes.some(
          (part) => part.filament === count || part.painting?.material?.some((row) => row[1] === count),
        ),
    );
    if (inUse) setConfirmation(target);
    else remove.mutate({ ...target, replacement: 1 });
  }
  const busy = remove.isPending || select.isPending || resize.isPending || copy.isPending;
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
      <SettingsSidebar compact={compact} open={sidebar} setOpen={setSidebar} section={section}>
        {compact && (
          <nav className="sheet-pages" aria-label={t('Settings')}>
            {[...(preview ? ['Summary'] : []), 'Process', 'Filament', 'Printer'].map((name) => (
              <button
                type="button"
                key={name}
                aria-pressed={section === name}
                onClick={(e) => {
                  setSection(name);
                  e.currentTarget.closest('aside')?.scrollTo(0, 0);
                }}
              >
                {t(name)}
              </button>
            ))}
          </nav>
        )}
        {compact && <ProjectTabs />}
        <section className="sidebar-section printer-section">
          <header className="sidebar-title">
            <Icon name="printer" size={18} />
            <span>{t('Printer')}</span>
            <button type="button" className="sidebar-link" disabled={!state} onClick={() => setSetup(true)}>
              {t('Setup wizard')}
            </button>
            <button type="button" className="sidebar-link" onClick={() => setArchive(true)}>
              {t('User presets')}
            </button>
          </header>
          {state && (
            <PrinterCard
              printer={state.printer}
              busy={busy}
              onAddRemove={() => setPrinterDialog(true)}
              onEdit={() => setPrinterSettings(true)}
            />
          )}
          {state && <BedType state={state} busy={busy} />}
        </section>

        <section className="sidebar-section filament-section">
          <header className="sidebar-title">
            <Icon name="filament" size={18} />
            <span>{t('Filament')}</span>
            {count > 1 && (
              <button
                className="sidebar-title-button flush-button"
                type="button"
                disabled={busy}
                onClick={() => setFlushing(true)}
              >
                {t('Flushing volumes')}
              </button>
            )}
            <button
              type="button"
              className="sidebar-title-button"
              aria-label={t('Add filament')}
              title={t('Add filament')}
              disabled={busy || count === 0 || count >= 64}
              onClick={() => resize.mutate(count + 1)}
            >
              +
            </button>
            <button
              type="button"
              className="sidebar-title-button"
              aria-label={t('Remove last filament')}
              title={t('Remove last filament')}
              disabled={busy || count <= 1 || !project.data}
              onClick={removeLast}
            >
              −
            </button>
          </header>
          {confirmation && state && count > 1 && (
            <RemoveFilament
              names={filamentNames}
              colors={state.filament.colors}
              busy={remove.isPending}
              error={remove.error}
              onRemove={(replacement) =>
                remove.mutate(
                  { ...confirmation, replacement },
                  { onSuccess: () => setConfirmation(undefined) },
                )
              }
              onClose={() => {
                remove.reset();
                setConfirmation(undefined);
              }}
            />
          )}
          {!confirmation && remove.error && (
            <p role="alert" className="sidebar-error">
              {remove.error.message}
            </p>
          )}
          {flushing && <FlushingVolumes onClose={() => setFlushing(false)} />}
          {assign !== undefined && state && (
            <FilamentAssignments
              filament={state.filament}
              initial={assign}
              onClose={() => setAssign(undefined)}
            />
          )}
          {copy.error && (
            <p role="alert" className="sidebar-error">
              {copy.error.message}
            </p>
          )}
          {resize.error && (
            <p role="alert" className="sidebar-error">
              {resize.error.message}
            </p>
          )}
          <div className="filament-grid">
            {state?.filament.selected.map((name, slot) => (
              <div className="preset-row" key={slot}>
                <button
                  type="button"
                  className="filament-swatch"
                  disabled={busy}
                  style={{
                    background: state.filament.colors[slot],
                    color: trayInk(state.filament.colors[slot]),
                  }}
                  aria-label={t('Filament %d colour', slot + 1)}
                  onClick={() => setAssign(slot)}
                >
                  {slot + 1}
                </button>
                <PresetCombo
                  label={`${t('Filament')} ${slot + 1}`}
                  className="filament-combo"
                  trays={() => copy.groups(state.filament, slot)}
                  actions={[{ label: t('Add/Remove filament'), onSelect: () => setCatalog(true) }]}
                  presets={state.filament.presets}
                  selected={name}
                  dirty={name === filament?.selected && state.filament.dirty}
                  disabled={busy}
                  byVendor
                  onSelect={(next) => select.selectPreset(next, slot)}
                />
                <button
                  type="button"
                  className="preset-action"
                  disabled={busy}
                  aria-label={t('Filament settings') + ' ' + (slot + 1)}
                  onClick={() => {
                    if (slot !== (state.filament.editing ?? 0))
                      select.selectPreset(name, slot, () => setFilamentSettings(true));
                    else setFilamentSettings(true);
                  }}
                >
                  <span aria-hidden="true">•••</span>
                </button>
              </div>
            ))}
          </div>
        </section>

        {state && (
          <ProcessPanel
            print={state.print}
            busy={busy}
            filaments={{ names: filamentNames, colors: state.filament.colors }}
          />
        )}

        {presets.isError && <p className="sidebar-error">{presets.error.message}</p>}
        {select.dialogs}
        <PrinterSettingsDialog
          type="filament"
          open={filamentSettings}
          printer={filament}
          onClose={() => setFilamentSettings(false)}
        />
        {select.error && <p className="sidebar-error">{select.error.message}</p>}

        <SlicedInfo showEmpty={compact && section === 'Summary'} />
      </SettingsSidebar>

      {state && <PlateMenu bed={bed!} preview={preview} />}
      <div className="viewport-column">
        {!compact && <ProjectTabs />}
        <div className="slice-failures">
          {project.data?.plates.map(({ index }) => (
            <SliceFailure key={index} id={project.data!.id} plate={index} />
          ))}
        </div>
        {state && preview ? (
          <PreviewArea
            bed={bed!}
            colors={state.filament.colors}
            sidebar={sidebar}
            onToggleSidebar={() => setSidebar((s) => !s)}
          />
        ) : state ? (
          <PlateArea
            bed={bed!}
            colors={state.filament.colors}
            filaments={filamentNames}
            sidebar={sidebar}
            onToggleSidebar={() => setSidebar((s) => !s)}
          />
        ) : (
          <div className="plate-area" />
        )}
      </div>
      {catalog && state && (
        <FilamentCatalog
          printer={state.printer.selected}
          selected={state.filament.selected}
          onClose={() => setCatalog(false)}
        />
      )}
      {archive && <PresetArchiveDialog onClose={() => setArchive(false)} />}
      {setup && state && <SetupWizard state={state} onClose={() => setSetup(false)} />}
      <PrinterDialog open={printerDialog} onClose={() => setPrinterDialog(false)} />
      <PrinterSettingsDialog
        open={printerSettings}
        printer={state?.printer}
        onClose={() => setPrinterSettings(false)}
      />
    </div>
  );
}
