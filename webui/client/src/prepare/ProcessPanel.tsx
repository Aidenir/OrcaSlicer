import { useState } from 'react';

import type { PresetState } from '../api/presets';
import { useT } from '../i18n/store';
import { SettingsTabs } from '../settings/SettingsTabs';
import { Icon } from '../ui/Icon';
import { ModeSwitch, SwitchButton, type Mode } from '../ui/Switches';
import type { Filaments } from './filamentMenu';
import { ObjectList } from './ObjectList';
import { PresetActions } from './PresetActions';
import { PresetCombo } from './PresetCombo';
import { usePrepareSelection } from './selection';
import { usePresetSwitch } from './usePresetSwitch';

const MODE_KEY = 'orca.settingsMode';

function savedMode(): Mode {
  const mode = localStorage.getItem(MODE_KEY);
  return mode === 'advanced' || mode === 'expert' ? mode : 'simple';
}

/**
 * The desktop sidebar's Process panel (ParamsPanel): its title bar with the Global/Objects switch and
 * the settings mode, then the process preset and its settings pages, or in Objects mode the object
 * list.
 */
export function ProcessPanel({
  print,
  busy,
  filaments,
}: {
  print: PresetState['print'];
  busy: boolean;
  filaments: Filaments;
}) {
  const { t } = useT();
  const select = usePresetSwitch('print', print);
  const objects = usePrepareSelection((s) => s.objectsMode);
  const setObjects = usePrepareSelection((s) => s.setObjectsMode);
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
        <ObjectList mode={mode} filaments={filaments} />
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
