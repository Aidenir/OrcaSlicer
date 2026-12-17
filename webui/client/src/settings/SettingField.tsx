import { SpecialSetting } from './SpecialSetting';
import { useId, useRef, useState } from 'react';

import { sliderFor } from './slider';
import { useT } from '../i18n/store';
import { BedShape } from './BedShape';
import { layoutIcon, type ConfigOption } from './layout';
import { IconSelect } from './IconSelect';
import { elementOf, escapeString, joinStrings, splitStrings, unescapeString } from './values';

interface Props {
  showSlider?: boolean;
  printerValues?: Record<string, string>;
  name: string;
  option: ConfigOption;
  /** The setting's whole value, serialized as in a preset file. */
  value: string;
  /** The element of a vector setting the field edits. */
  index: number | undefined;
  label: string;
  modified: boolean;
  disabled?: boolean;
  reason?: string;
  placeholders?: string[];
  onChange: (value: string, index: number | undefined) => void;
}

/** How a setting's text shows in its field, and how the field's text is written back. */
function textCodec(option: ConfigOption, index: number | undefined) {
  if (option.type === 'strings' && index !== undefined)
    return { show: (v: string) => v, write: (v: string) => joinStrings([v]) };
  if (option.type === 'string') return { show: unescapeString, write: (text: string) => escapeString(text) };
  // A list of strings edited as a whole, as the desktop's post-processing scripts box: a line each.
  if (option.type === 'strings' && index === undefined)
    return {
      show: (value: string) => splitStrings(value).join('\n'),
      write: (text: string) =>
        joinStrings(text.split('\n').filter((line, i, all) => line !== '' || i < all.length - 1)),
    };
  return { show: (value: string) => value, write: (text: string) => text };
}

/** One setting's editor, as the desktop's Field of its type draws it. */
export function SettingField({
  name,
  showSlider,
  printerValues,
  option,
  value,
  index,
  label,
  modified,
  disabled,
  reason,
  placeholders,
  onChange,
}: Props) {
  const { t } = useT();
  const id = useId();
  const code = useRef<HTMLTextAreaElement>(null);
  const scalar = elementOf(option.type, value, index);
  const codec = textCodec(option, index);
  const shown = codec.show(scalar);
  // What is typed, until it is committed; a new value from the server replaces it.
  const [draft, setDraft] = useState<{ base: string; text: string }>();
  const text = draft?.base === shown ? draft.text : shown;
  const setText = (next: string) => setDraft({ base: shown, text: next });

  const commit = (next: string) => {
    setDraft(undefined);
    const serialized = codec.write(next);
    if (next !== shown) onChange(serialized, index);
  };
  const tooltip = `${option.tooltip ? `${t(option.tooltip)}\n\n` : ''}${t('parameter name')}: ${name}`;
  const off = disabled || option.readonly;
  const sidetext = option.sidetext ? t(option.sidetext) : '';

  const slider = showSlider ? sliderFor(name, option, shown, printerValues) : undefined;
  const sliding = useRef(false);
  let editor;
  if (name === 'printable_area' && option.type === 'points') {
    editor = <BedShape id={id} value={value} disabled={!!off} onChange={commit} />;
  } else if (
    [
      'compatible_printers',
      'compatible_prints',
      'small_area_infill_flow_compensation_model',
      'filament_ramming_parameters',
    ].includes(name)
  ) {
    editor = (
      <SpecialSetting
        disabled={!!off}
        id={id}
        label={label || t(option.label)}
        name={name}
        value={value}
        onChange={(v) => onChange(v, undefined)}
      />
    );
  } else if (placeholders) {
    editor = (
      <div
        className="code-editor"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) commit(text);
        }}
      >
        <textarea
          id={id}
          ref={code}
          className="setting-text setting-code"
          value={text}
          rows={8}
          spellCheck={false}
          disabled={off}
          onChange={(e) => setText(e.target.value)}
        />
        <select
          className="setting-select"
          value=""
          aria-label={t('Insert placeholder')}
          disabled={off}
          onChange={(e) => {
            const el = code.current;
            if (!el || !e.target.value) return;
            const token = '[' + e.target.value + ']';
            const start = el.selectionStart;
            setText(text.slice(0, start) + token + text.slice(el.selectionEnd));
            el.focus();
            requestAnimationFrame(() => el.setSelectionRange(start + token.length, start + token.length));
          }}
        >
          <option value="">{t('Insert placeholder')}</option>
          {placeholders.map((key) => (
            <option key={key} value={key}>
              {key}
            </option>
          ))}
        </select>
      </div>
    );
  } else if (option.type === 'bool' || option.type === 'bools') {
    editor = (
      <input
        id={id}
        type="checkbox"
        className="setting-checkbox"
        checked={scalar === '1'}
        disabled={off}
        onChange={(e) => onChange(e.target.checked ? '1' : '0', index)}
      />
    );
  } else if ((option.type === 'enum' || option.type === 'enums') && option.enum_values) {
    const labels = option.enum_labels ?? option.enum_values;
    // Desktop Choice::BUILD resolves artwork from the serialized enum value.
    const choices = option.enum_values.map((value, i) => ({
      value,
      label: t(labels[i] ?? value),
      icon: layoutIcon('param_' + value),
    }));
    if (!option.enum_values.includes(scalar))
      choices.unshift({ value: scalar, label: scalar, icon: layoutIcon('param_' + scalar) });
    editor = choices.some((choice) => choice.icon) ? (
      <IconSelect
        id={id}
        label={label || t(option.label)}
        choices={choices}
        value={scalar}
        disabled={off}
        onChange={(v) => onChange(v, index)}
      />
    ) : (
      <select
        id={id}
        className="setting-select"
        value={scalar}
        disabled={off}
        onChange={(e) => onChange(e.target.value, index)}
      >
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    );
  } else if (option.multiline || option.is_code || (option.type === 'strings' && index === undefined)) {
    editor = (
      <textarea
        id={id}
        className={option.is_code ? 'setting-text setting-code' : 'setting-text'}
        value={text}
        rows={option.is_code ? 8 : 3}
        spellCheck={false}
        disabled={off}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => commit(text)}
      />
    );
  } else {
    // Numbers stay text: a value may be a percentage, "nil", or a list the desktop takes as typed.
    const listId = option.enum_values && option.gui_type?.endsWith('_open') ? `${id}-list` : undefined;
    const numeric = option.type !== 'string' && option.type !== 'strings';
    editor = (
      <span className={numeric ? 'setting-input setting-input-number' : 'setting-input'}>
        <input
          id={id}
          type="text"
          inputMode={numeric && option.type !== 'float_or_percent' ? 'decimal' : undefined}
          value={text}
          list={listId}
          disabled={off}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => commit(text)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit(text);
            if (e.key === 'Escape') setText(shown);
          }}
        />
        {sidetext && <span className="setting-sidetext">{sidetext}</span>}
        {listId && (
          <datalist id={listId}>
            {option.enum_values!.map((v, i) => (
              <option key={v} value={v}>
                {t(option.enum_labels?.[i] ?? v)}
              </option>
            ))}
          </datalist>
        )}
      </span>
    );
  }

  return (
    <div className="setting-field" title={reason ? t(reason) + '\n\n' + tooltip : tooltip}>
      {label && (
        <label htmlFor={id} className={modified ? 'setting-label setting-label-modified' : 'setting-label'}>
          {label}
        </label>
      )}
      {editor}
      {slider && (
        <div className="setting-range">
          <span>{slider.format(slider.min)}</span>
          <input
            type="range"
            min={slider.min}
            max={slider.max}
            step={slider.step}
            disabled={off}
            aria-label={(label || t(option.label)) + ' ' + t('slider')}
            aria-valuetext={text}
            value={sliderFor(name, option, text, printerValues)?.position ?? slider.position}
            onPointerDown={(e) => {
              sliding.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onChange={(e) => {
              const next = slider.format(e.currentTarget.valueAsNumber);
              if (sliding.current) setText(next);
              else commit(next);
            }}
            onPointerUp={(e) => {
              sliding.current = false;
              if (draft?.base === shown) commit(slider.format(e.currentTarget.valueAsNumber));
            }}
            onPointerCancel={() => {
              sliding.current = false;
              setDraft(undefined);
            }}
          />
          <span>{slider.format(slider.max)}</span>
        </div>
      )}
      {(option.type === 'bool' || option.type === 'bools') && sidetext && (
        <span className="setting-sidetext">{sidetext}</span>
      )}
    </div>
  );
}
