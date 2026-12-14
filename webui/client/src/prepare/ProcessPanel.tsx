import { useState } from 'react';

import type { PresetState } from '../api/presets';
import { useProject } from '../api/projects';
import { useT } from '../i18n/store';
import { SettingsTabs } from '../settings/SettingsTabs';
import { Icon } from '../ui/Icon';
import { ModeSwitch, SwitchButton, type Mode } from '../ui/Switches';
import { PresetActions } from './PresetActions';
import { PresetCombo } from './PresetCombo';
import { usePresetSwitch } from './usePresetSwitch';

const MODE_KEY = 'orca.settingsMode';

function savedMode(): Mode {
  const mode = localStorage.getItem(MODE_KEY);
  return mode === 'advanced' || mode === 'expert' ? mode : 'simple';
}

/**
 * The desktop sidebar's Process panel (ParamsPanel): its title bar with the Global/Objects switch and
 * the settings mode, then the process preset and its settings pages, or in Objects mode the objects
 * whose settings can be set apart.
 */
export function ProcessPanel({ print, busy }: { print: PresetState['print']; busy: boolean }) {
  const { t } = useT();
  const select = usePresetSwitch('print', print);
  const project = useProject();
  const [objects, setObjects] = useState(false);
  const [mode, setMode] = useState<Mode>(savedMode);
  const changeMode = (next: Mode) => {
    localStorage.setItem(MODE_KEY, next);
    setMode(next);
  };

  return (
    <section className="sidebar-section process-panel">
      <header className="sidebar-title">
        <Icon name="process" size={18} />
        <span>{t('Process')}</span>
        <SwitchButton
          label={t('Process')}
          labels={[t('Global'), t('Objects')]}
          value={objects}
          onChange={setObjects}
        />
        <ModeSwitch value={mode} onChange={changeMode} />
      </header>
      {objects ? (
        <ul className="process-objects" aria-label={t('Objects')}>
          {(project.data?.objects ?? []).map((object) => (
            <li key={object.id} className="process-object">
              <Icon name="obj_printable" size={16} />
              <span>{object.name}</span>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <div className="preset-row">
            <PresetCombo
              label={t('Process')}
              presets={print.presets}
              selected={print.selected}
              dirty={print.dirty}
              disabled={busy || select.isPending}
              onSelect={select.selectPreset}
            />
            <PresetActions type="print" state={print} />
          </div>
          {select.error && <p className="sidebar-error">{select.error.message}</p>}
          {select.dialogs}
          <SettingsTabs type="print" mode={mode} label={t('Process')} />
        </>
      )}
    </section>
  );
}
