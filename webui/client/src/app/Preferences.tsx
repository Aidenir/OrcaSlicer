import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n/store';
import { WindowTitle } from '../ui/WindowTitle';
import { AppearancePreferences } from './StatusBar';
import { keys as defaults } from '../scene/shortcuts.gen';
import { actions, allowed, editable, usePreferences, type Action } from './preferences';
import './preferences.css';

export function Preferences({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const { t } = useT();
  const { imperial, keys, backgroundSlice } = usePreferences();
  const [search, filter] = useState('');
  const [error, fail] = useState<Action>();
  const [reset, setReset] = useState(false);
  const [blocked, setBlocked] = useState(false);
  return (
    <dialog ref={ref} onClose={close} className="printer-dialog preferences" aria-label={t('Preferences')}>
      <WindowTitle title={t('Preferences')} onClose={close} />
      <section>
        <div className="preferences-group">
          <h3>{t('Theme')}</h3>
          <AppearancePreferences />
        </div>
        <div className="preferences-group">
          <h3>
            {t('General')} <small>{window.location.host}</small>
          </h3>
          <label>
            {t('Slice the active plate after 5 seconds without edits in Prepare')}
            <input
              type="checkbox"
              checked={backgroundSlice}
              onChange={(e) => usePreferences.setState({ backgroundSlice: e.target.checked })}
            />
          </label>
          <label>
            {t('Units')}
            <select
              value={imperial ? 'in' : 'mm'}
              onChange={(e) => usePreferences.setState({ imperial: e.target.value === 'in' })}
            >
              <option value="mm">{t('Metric')} (mm)</option>
              <option value="in">{t('Imperial')} (in)</option>
            </select>
          </label>
          <label>
            {t('Add primitive')} · {t('Filament')}
            <button
              className="dialog-button"
              disabled={reset}
              onClick={() => {
                try {
                  for (const key of Object.keys(localStorage))
                    if (key.startsWith('primitive_size.') || key.startsWith('canvas-tray-preset:'))
                      localStorage.removeItem(key);
                  setReset(true);
                } catch {
                  setBlocked(true);
                }
              }}
            >
              {t('Reset')}
            </button>
          </label>
        </div>
        <p>
          {t('Project')} · {t('Plate type')} / {t('Printer')} / {t('Filament')} / {t('Process')}
        </p>
        {blocked && <p role="alert">{t('Error')}</p>}
        <details className="preferences-group">
          <summary>{t('Keyboard shortcuts')}</summary>
          <label>
            <input
              type="search"
              aria-label={t('Search')}
              placeholder={t('Search')}
              value={search}
              onChange={(e) => filter(e.target.value)}
            />
            <button
              className="dialog-button"
              onClick={() => {
                usePreferences.setState({ keys: { ...defaults } });
                fail(undefined);
              }}
            >
              {t('Reset')}
            </button>
          </label>
          {actions.map((action) => {
            const name = action.replaceAll('_', ' ');
            if (!(name + ' ' + keys[action]).toLowerCase().includes(search.toLowerCase())) return null;
            return (
              <label key={action}>
                {name}
                {error === action && <span role="alert">{t('Invalid value')}</span>}
                <input
                  readOnly
                  disabled={!editable.has(action)}
                  aria-label={name}
                  value={keys[action]}
                  onKeyDown={(e) => {
                    if (['Tab', 'Escape', 'Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) return;
                    e.preventDefault();
                    const key = (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + e.key.toUpperCase();
                    if (e.shiftKey || e.altKey || !allowed(action, key, keys)) {
                      fail(action);
                      return;
                    }
                    fail(undefined);
                    usePreferences.setState({ keys: { ...keys, [action]: key } });
                  }}
                />
              </label>
            );
          })}
        </details>
      </section>
    </dialog>
  );
}
