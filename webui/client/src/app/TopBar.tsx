import { useCompact } from './useCompact';
import { useState, type MouseEvent } from 'react';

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
function AppMenu() {
  const { t } = useT();
  const languages = useI18n((s) => s.languages);
  const language = useI18n((s) => s.language);
  const setLanguage = useI18n((s) => s.setLanguage);
  const [at, setAt] = useState<{ x: number; y: number }>();
  return (
    <>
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
        {!compact && <AppMenu />}
        {!compact && <UndoRedo />}
        <nav className="topbar-tabs">
          {TABS.map((tab) => (
            <a
              key={tab}
              href={tabPath(tab)}
              className="topbar-tab"
              aria-label={label(tab)}
              data-tab={tab}
              aria-current={tab === current ? 'page' : undefined}
              onClick={follow(tab)}
            >
              <Icon name={TAB_ICONS[tab]} size={20} />
              <span>{label(tab)}</span>
            </a>
          ))}
        </nav>
      </header>
      <div className="topbar-tools">
        <div className="plate-actions">
          <SliceButtons />
        </div>
        {!compact && <DarkModeToggle />}
      </div>
    </div>
  );
}
