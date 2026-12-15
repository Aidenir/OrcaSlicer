import { PlateOrder } from './PlateOrder';
import { useState } from 'react';
import { useLocalSettings, type Project, type SettingsTarget } from '../api/projects';
import { useT } from '../i18n/store';
import { SettingField } from '../settings/SettingField';
import { shownIn, useConfigSchema, type SettingMode } from '../settings/layout';
import { Icon } from '../ui/Icon';

export function LocalSettings({
  project,
  mode,
  initial,
}: {
  project: Project;
  mode: SettingMode;
  initial: SettingsTarget;
}) {
  const { t } = useT();
  const [chosen, setChosen] = useState<SettingsTarget>(initial);
  const [from, setFrom] = useState('0');
  const [to, setTo] = useState('1');
  const targets: { label: string; target: SettingsTarget }[] = [
    ...project.plates.map((p) => ({ label: t('Plate') + ' ' + (p.index + 1), target: { plate: p.index } })),
    ...project.objects.flatMap((o) => [
      { label: o.name, target: { object: o.id } },
      ...o.volumes
        .filter((v) => v.type === 'part' || v.type === 'modifier')
        .map((v, i) => ({
          label: o.name + ' / ' + (v.name || t('Part') + ' ' + (i + 1)),
          target: { object: o.id, part: v.id },
        })),
      ...(o.ranges ?? []).map((range) => ({
        label: o.name + ' / ' + range.join(' – ') + ' mm',
        target: { object: o.id, range },
      })),
    ]),
  ];
  const object = project.objects.find((o) => o.id === chosen?.object);
  const target =
    targets.find((item) => JSON.stringify(item.target) === JSON.stringify(chosen))?.target ??
    (object && chosen?.range
      ? chosen
      : (targets.find((item) => 'object' in item.target)?.target ?? targets[0]?.target));
  if (!target) return null;
  const current = JSON.stringify(target);
  return (
    <div className="local-settings">
      <select
        aria-label={t('Objects')}
        value={current}
        onChange={(event) => setChosen(JSON.parse(event.target.value) as SettingsTarget)}
      >
        {targets.map((item) => (
          <option key={JSON.stringify(item.target)} value={JSON.stringify(item.target)}>
            {item.label}
          </option>
        ))}
        {target.range && !targets.some((item) => JSON.stringify(item.target) === current) && (
          <option value={current}>
            {object?.name} / {target.range.join(' – ')} mm
          </option>
        )}
      </select>
      {target.object !== undefined && (
        <details>
          <summary>{t('Add height range')}</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setChosen({ object: target.object, range: [Number(from), Number(to)] });
            }}
          >
            <input
              aria-label={t('From')}
              type="number"
              step="any"
              min={0}
              required
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            –
            <input
              aria-label={t('To')}
              type="number"
              step="any"
              min={0}
              required
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
            mm
            <button className="dialog-close" disabled={Number(from) >= Number(to)}>
              {t('Add')}
            </button>
          </form>
        </details>
      )}
      <Overrides key={current} project={project} target={target} mode={mode} />
    </div>
  );
}

function Overrides({
  project,
  target,
  mode,
}: {
  project: Project;
  target: SettingsTarget;
  mode: SettingMode;
}) {
  const { t } = useT();
  const schema = useConfigSchema();
  const { read, write } = useLocalSettings(project, target);
  const [extra, setExtra] = useState<string[]>([]);
  const error = schema.error ?? read.error ?? write.error;
  if (!schema.data || !read.data) return <p className="settings-note">{error?.message ?? t('Loading')}</p>;
  const { values, modified, hidden, disabled, labels } = read.data;
  const options = schema.data.options;
  const frequent = ['layer_height', 'sparse_infill_density', 'wall_loops', 'enable_support'];
  const fields = Array.from(
    new Set([...modified, ...extra, ...(target.plate !== undefined ? Object.keys(values) : frequent)]),
  ).filter(
    (key) =>
      options[key] &&
      key in values &&
      (modified.includes(key) || (hidden?.[key] === undefined && shownIn(options[key], mode))),
  );
  const groups = new Map<string, string[]>();
  for (const key of Object.keys(values)) {
    const opt = options[key];
    if (!opt || hidden?.[key] !== undefined || !shownIn(opt, mode) || fields.includes(key) || opt.readonly)
      continue;
    const category = t(opt.category || 'Others');
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category)!.push(key);
  }
  return (
    <>
      {groups.size > 0 && (
        <select
          aria-label={t('Add settings')}
          value=""
          onChange={(event) => setExtra([...extra, event.target.value])}
        >
          <option value="">{t('Add settings')}…</option>
          {[...groups].map(([title, keys]) => (
            <optgroup key={title} label={title}>
              {keys.map((key) => (
                <option key={key} value={key}>
                  {t(options[key]!.full_label || options[key]!.label || key)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      )}
      {error && (
        <p role="alert" className="dialog-error">
          {error.message}
        </p>
      )}
      {fields.map((key) => {
        const option = options[key]!;
        const label = t(labels?.[key] || option.full_label || option.label || key);
        const changed = modified.includes(key);
        return (
          <div className="local-setting" key={key}>
            <SettingField
              name={key}
              label={label}
              option={option}
              value={values[key]!}
              index={undefined}
              modified={changed}
              reason={disabled?.[key] ?? hidden?.[key]}
              disabled={write.isPending || disabled?.[key] !== undefined || hidden?.[key] !== undefined}
              onChange={(value) => write.mutate({ key, value })}
            />
            {changed && (
              <button
                type="button"
                className="preset-action"
                aria-label={t('Reset') + ' ' + label}
                disabled={write.isPending}
                onClick={() => write.mutate({ key })}
              >
                <Icon name="undo" size={16} />
              </button>
            )}
          </div>
        );
      })}
      {read.data.sequences && (
        <PlateOrder
          sequences={read.data.sequences}
          pending={write.isPending}
          error={write.error?.message}
          save={(sequences, done) => write.mutate({ sequences }, { onSuccess: done })}
        />
      )}
      {!fields.length && !read.data.sequences && <p>{t('No settings available in this mode.')}</p>}
    </>
  );
}
