import { openModelImport } from '../api/modelLinks';
import { FilamentMigration } from './FilamentMigration';
import { InspectGcode } from '../preview/InspectGcode';
import { MeshExport } from './MeshExport';
import { Preferences } from './Preferences';
import { PluginPages } from './PluginPages';
import { PasswordDialog } from './Access';
import { Diagnostics } from './Diagnostics';
import { usePrepareSelection } from '../prepare/selection';
import { useObjectClipboard } from '../api/projects';
import { PresetArchiveDialog } from '../prepare/PresetArchiveDialog';

import { useEffect } from 'react';
import { useMutation, useIsMutating } from '@tanstack/react-query';
import {
  createProject,
  useProject,
  useCurrentProject,
  useProjectFile,
  useUndoRedo,
  useImportFiles,
} from '../api/projects';
import { useShortcuts } from './preferences';
import { MODEL_FILES } from '../prepare/addVolumeMenu';
import { useState, useRef, type MouseEvent } from 'react';
import { useCompact } from './useCompact';

import { useI18n, useT } from '../i18n/store';
import { SliceButtons } from '../prepare/SliceButton';
import { ContextMenu } from '../ui/ContextMenu';
import { Icon } from '../ui/Icon';
import { UndoRedo } from './UndoRedo';
import type { IconName } from '../ui/icons.gen';
import { navigate, TABS, tabPath, useTab, type TabId } from './routes';
import { useTabLabel } from './tabLabels';
import { useDarkMode, useThemePreference } from './theme';

// The desktop's tab icons (MainFrame.cpp).
const TAB_ICONS: Record<TabId, IconName> = {
  home: 'tab_home_active',
  prepare: 'tab_3d_active',
  preview: 'tab_preview_active',
  device: 'tab_monitor_active',
  project: 'tab_auxiliary_active',
};

/** The logo opens the app's menu, which holds the language, as the desktop's main menu holds it. */
function AppMenu({ openPreferences }: { openPreferences: () => void }) {
  const keys = useShortcuts();
  const { t } = useT();
  const project = useProject().data;
  const { setId, plate } = useCurrentProject();
  const file = useProjectFile();
  const models = useImportFiles();
  const history = useUndoRedo();
  const clipboard = useObjectClipboard();
  const selected = usePrepareSelection((s) => s.objects);
  const [presets, setPresets] = useState<'import' | 'export'>();

  const [inspect, setInspect] = useState(false);
  const [migrate, setMigrate] = useState(false);
  const [mesh, setMesh] = useState(false);
  const [pages, setPages] = useState<'plugins' | 'sync'>();
  const [password, setPassword] = useState(false);
  const [diagnostics, setDiagnostics] = useState(false);
  const open = useRef<HTMLInputElement>(null);
  const zip = useRef<HTMLInputElement>(null);
  const add = useRef<HTMLInputElement>(null);
  const busy = useIsMutating() > 0;
  const label = useTabLabel();
  const current = useTab();
  const make = useMutation({
    mutationFn: () => createProject(),
    onSuccess: (next) => {
      setId(next.id);
      navigate('prepare');
    },
  });
  const editing = current === 'prepare' && !!project;
  const actions = (['cut', 'copy', 'paste'] as const).map((action) => ({
    label: action === 'cut' ? t('Cut') : action === 'copy' ? t('Copy') : t('Paste'),
    shortcut: keys[action],
    disabled: busy || !editing || (action === 'paste' ? !clipboard.ready : !selected.size),
    onSelect: () => clipboard.run(action),
  }));
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        !editing ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        document.querySelector('dialog[open],.edit-panel') ||
        (event.target instanceof Element &&
          event.target.closest('input,textarea,select,[contenteditable],[role=menu]'))
      )
        return;
      const item = actions.find((a) => a.shortcut === 'Ctrl+' + event.key.toUpperCase());
      if (item && !item.disabled) {
        event.preventDefault();
        if (!event.repeat) item.onSelect();
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  const error = clipboard.mutation.error ?? file.error ?? models.error ?? history.error ?? make.error;
  const languages = useI18n((s) => s.languages);
  const language = useI18n((s) => s.language);
  const setLanguage = useI18n((s) => s.setLanguage);
  const [at, setAt] = useState<{ x: number; y: number }>();
  return (
    <>
      {presets && (
        <PresetArchiveDialog exporting={presets === 'export'} onClose={() => setPresets(undefined)} />
      )}
      {inspect && <InspectGcode close={() => setInspect(false)} />}
      {migrate && <FilamentMigration close={() => setMigrate(false)} />}
      {mesh && project && <MeshExport project={project} close={() => setMesh(false)} />}
      {pages && <PluginPages sync={pages === 'sync'} close={() => setPages(undefined)} />}
      {password && <PasswordDialog onClose={() => setPassword(false)} />}
      {diagnostics && <Diagnostics onClose={() => setDiagnostics(false)} />}
      <input
        hidden
        ref={open}
        type="file"
        accept=".3mf"
        onChange={(event) => {
          const selected = event.target.files?.[0];
          event.target.value = '';
          if (selected) file.mutate(selected, { onSuccess: () => navigate('prepare') });
        }}
      />
      <input
        hidden
        ref={add}
        type="file"
        accept={MODEL_FILES + ',.zip'}
        multiple
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          if (files.length) models.mutate({ files, plate }, { onSuccess: () => navigate('prepare') });
        }}
      />
      <input
        hidden
        ref={zip}
        type="file"
        accept=".zip"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) models.mutate({ files: [file], plate }, { onSuccess: () => navigate('prepare') });
        }}
      />
      {error && (
        <button
          role="alert"
          onClick={() => {
            clipboard.mutation.reset();

            file.reset();
            models.reset();
            history.reset();
            make.reset();
          }}
        >
          {error.message} ×
        </button>
      )}
      <button
        type="button"
        className="topbar-logo"
        aria-label="OrcaSlicer"
        aria-haspopup="menu"
        aria-expanded={at !== undefined}
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          setAt(at ? undefined : { x: box.left, y: box.bottom });
        }}
      >
        <Icon name="OrcaSlicer" size={24} />
      </button>
      {at && (
        <ContextMenu
          x={at.x}
          y={at.y}
          label="OrcaSlicer"
          entries={[
            {
              label: t('File'),
              submenu: [
                { label: t('Plugins'), onSelect: () => setPages('plugins') },
                { label: t('New project'), disabled: busy, onSelect: () => make.mutate() },
                { label: t('Import from link'), onSelect: openModelImport },
                { label: t('Open') + ' G-code', onSelect: () => setInspect(true) },
                {
                  label: t('Open Project'),
                  shortcut: keys.open_project,
                  disabled: busy,
                  onSelect: () => open.current?.click(),
                },
                {
                  label: t('Import model'),
                  shortcut: keys.import_model,
                  disabled: busy,
                  onSelect: () => add.current?.click(),
                },
                {
                  label: t('Save Project'),
                  shortcut: keys.save_project,
                  disabled: busy || !project?.objects.length,
                  onSelect: () => project && file.mutate(project),
                },
                {
                  label: t('Export') + ' STL / DRC / 3MF',
                  disabled: busy || !project?.objects.length,
                  onSelect: () => setMesh(true),
                },
                { label: t('Import ZIP Archive'), disabled: busy, onSelect: () => zip.current?.click() },
                { label: t('Import Configs'), disabled: busy, onSelect: () => setPresets('import') },
                { label: t('Sync Presets'), onSelect: () => setPages('sync') },
                { label: t('Migrate Filament Presets'), onSelect: () => setMigrate(true) },
                {
                  label: t('Export Preset Bundle'),
                  disabled: busy,
                  onSelect: () => setPresets('export'),
                },
                { label: t('Recent projects'), onSelect: () => navigate('project') },
              ],
            },
            {
              label: t('Edit'),
              submenu: [
                ...actions,
                'separator',
                ...[false, true].map((redo) => ({
                  label: redo ? t('Redo') : t('Undo'),
                  shortcut: redo ? keys.redo : keys.undo,
                  disabled: busy || !project || (redo ? project.redo : project.undo) == null,
                  onSelect: () => project && history.mutate({ id: project.id, redo }),
                })),
              ],
            },
            {
              label: t('View'),
              submenu: TABS.map((tab) => ({
                label: label(tab),
                checked: current === tab,
                onSelect: () => navigate(tab),
              })),
            },
            {
              label: t('Preferences'),
              onSelect: openPreferences,
            },
            { label: t('Plugin pages'), onSelect: () => setPages('plugins') },
            {
              label: t('Password'),
              onSelect: () => setPassword(true),
            },
            {
              label: t('Help'),
              submenu: [{ label: t('Troubleshoot Center'), onSelect: () => setDiagnostics(true) }],
            },
            {
              label: t('Language'),
              disabled: languages.length === 0,
              submenu: languages.map((l) => ({
                label: l.name,
                checked: l.code === language,
                onSelect: () => void setLanguage(l.code),
              })),
            },
          ]}
          onClose={() => setAt(undefined)}
        />
      )}
    </>
  );
}

export function DarkModeToggle() {
  const { t } = useT();
  const dark = useDarkMode();
  const setDark = useThemePreference((s) => s.setDark);
  return (
    <button
      type="button"
      className="topbar-icon-button"
      role="switch"
      aria-checked={dark}
      aria-label={t('Enable dark Mode')}
      title={t('Enable dark Mode')}
      onClick={() => setDark(!dark)}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        {dark ? (
          <path d="M6 1.5a6.5 6.5 0 1 0 8.5 8.5A5.5 5.5 0 0 1 6 1.5z" fill="currentColor" />
        ) : (
          <g fill="currentColor">
            <circle cx="8" cy="8" r="3.2" />
            <path
              d="M8 .5v2M8 13.5v2M.5 8h2M13.5 8h2M2.7 2.7l1.4 1.4M11.9 11.9l1.4 1.4M2.7 13.3l1.4-1.4M11.9 4.1l1.4-1.4"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
          </g>
        )}
      </svg>
    </button>
  );
}

export function TopBar() {
  const [settings, setSettings] = useState(false);
  const { t } = useT();
  const current = useTab();
  const compact = useCompact();
  const label = useTabLabel();

  const follow = (tab: TabId) => (e: MouseEvent<HTMLAnchorElement>) => {
    // Let the browser open the tab elsewhere when asked (middle click, Ctrl/Cmd click).
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(tab);
  };

  return (
    <div className="topbar-row">
      {compact && (
        <>
          <button
            type="button"
            className="topbar-logo"
            aria-label="OrcaSlicer"
            aria-haspopup="dialog"
            popoverTarget="orca-menu"
          >
            <Icon name="OrcaSlicer" size={24} />
            <span className="mobile-caption">{t('Menu')}</span>
          </button>
          {current !== 'prepare' && current !== 'preview' && <strong>{label(current)}</strong>}
        </>
      )}
      <header className="topbar">
        {!compact && <AppMenu openPreferences={() => setSettings(true)} />}
        {!compact && <UndoRedo />}
        <nav className="topbar-tabs">
          {TABS.map((tab) => (
            <a
              key={tab}
              href={tabPath(tab)}
              className="topbar-tab"
              aria-label={label(tab)}
              data-tab={tab}
              title={label(tab)}
              aria-current={tab === current ? 'page' : undefined}
              onClick={follow(tab)}
            >
              <Icon name={TAB_ICONS[tab]} size={20} />
              {tab !== 'home' && <span>{label(tab)}</span>}
            </a>
          ))}
        </nav>
      </header>
      <div className="topbar-tools">
        <div className="plate-actions">
          <SliceButtons />
        </div>
        {!compact && (
          <>
            <DarkModeToggle />
            <button
              className="topbar-icon-button preferences-button"
              title={t('Preferences')}
              aria-label={t('Preferences')}
              onClick={() => setSettings(true)}
            >
              <Icon name="settings" size={18} />
            </button>
            {settings && <Preferences close={() => setSettings(false)} />}
          </>
        )}
      </div>
    </div>
  );
}
