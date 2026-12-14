import { useT } from '../i18n/store';
import './switches.css';

interface SwitchProps {
  labels: readonly [string, string];
  /** false: the first label is on; true: the second. */
  value: boolean;
  label: string;
  onChange: (value: boolean) => void;
}

/** The desktop's SwitchButton with two labels, such as the Process panel's Global/Objects switch. */
export function SwitchButton({ labels, value, label, onChange }: SwitchProps) {
  return (
    <div className="switch-button" role="radiogroup" aria-label={label}>
      {labels.map((text, i) => (
        <button
          key={text}
          type="button"
          role="radio"
          aria-checked={value === (i === 1)}
          className="switch-button-side"
          onClick={() => onChange(i === 1)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export type Mode = 'simple' | 'advanced' | 'expert';
const MODES: readonly Mode[] = ['simple', 'advanced', 'expert'];

/** The desktop's ModeSwitchButton: three dots for the simple, advanced and expert settings. */
export function ModeSwitch({ value, onChange }: { value: Mode; onChange: (mode: Mode) => void }) {
  const { t } = useT();
  const tips: Record<Mode, string> = {
    simple: t('Simple settings'),
    advanced: t('Advanced settings'),
    expert: t('Expert settings'),
  };
  const at = MODES.indexOf(value);
  return (
    <div
      className="mode-switch"
      role="radiogroup"
      aria-label={tips[value]}
      title={tips[value]}
      data-mode={value}
    >
      <span
        className="mode-switch-track"
        style={{ width: `calc(var(--mode-h) + ${at} * var(--mode-step))` }}
      />
      {MODES.map((mode, i) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={mode === value}
          aria-label={tips[mode]}
          title={tips[mode]}
          className={i <= at ? 'mode-switch-dot mode-switch-dot-on' : 'mode-switch-dot'}
          onClick={() => onChange(mode)}
        />
      ))}
    </div>
  );
}
