import { useState } from 'react';

import { ApiError } from '../api/client';

import { useEditConfig, useEditedConfig, type EditableType } from '../api/presets';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';
import {
  layoutIcon,
  lineOptions,
  TAB_LAYOUT,
  useConfigSchema,
  visibleGroups,
  type SettingMode,
} from './layout';
import { useCompact } from '../app/useCompact';
import { SettingField } from './SettingField';
import { printerChanges, retractionReason } from './retraction';
import { isVector } from './values';
import './settings.css';

interface Props {
  type: EditableType;
  mode: SettingMode;
  /** The accessible name of the page tab list. */
  label: string;
}

/**
 * The pages of a settings tab (the desktop's TabPrint or TabPrinter) for the edited preset: a row of
 * page tabs, then the selected page's groups of settings. Changes go to the server as they are made.
 */
export function SettingsTabs({ type, mode, label }: Props) {
  const compact = useCompact();
  const { t } = useT();
  const schema = useConfigSchema();
  const config = useEditedConfig(type);
  const printer = useEditedConfig('printer', compact && type === 'print');
  const edit = useEditConfig(type);
  const [selected, setSelected] = useState('');
  const [search, setSearch] = useState('');
  const [result, setResult] = useState('');

  if (schema.isError || config.isError)
    return <p className="settings-error">{(schema.error ?? config.error)?.message}</p>;
  if (!schema.data || !config.data) return <p className="settings-note">{t('Loading')}…</p>;

  const options = schema.data.options;
  const { values, hidden, disabled, labels, variant_keys, variant_indices } = config.data;
  const question =
    edit.error instanceof ApiError && edit.error.code === 'config_question'
      ? (edit.error.body as {
          id: string;
          message: string;
          detail?: string;
          acknowledge?: boolean;
          limit?: number;
          generation: number;
        })
      : undefined;
  const answer = (yes: boolean) => {
    if (!question || !edit.variables) return;
    edit.mutate({
      changes: edit.variables.changes,
      generation: question.generation,
      answers: { ...edit.variables.answers, [question.id]: yes },
    });
  };
  const visible = { ...values };
  for (const key of Object.keys(hidden ?? {})) delete visible[key];
  const placeholders = Object.keys(options)
    .filter((key) => !options[key]?.is_code && !key.endsWith('_gcode'))
    .sort();
  const modified = new Set(config.data.modified);
  const query = search.trim().toLocaleLowerCase();
  const extruders = type === 'printer' ? (values.nozzle_diameter ?? '').split(',').length : 1;
  const pages = TAB_LAYOUT.tabs[type].pages
    .flatMap((page) => {
      const groups = visibleGroups(page, options, visible, mode);
      const count = page.title === 'Extruder' ? extruders : 1;
      return Array.from({ length: count }, (_, extruder) => {
        const title = count > 1 ? t(page.title) + ' ' + (extruder + 1) : t(page.title);
        const matches = groups
          .map((group) => ({
            ...group,
            lines: group.lines.filter((line) => {
              if (!query) return true;
              const terms = [title, t(group.title), line.label && t(line.label)];
              for (const { key } of lineOptions(line, options, visible, mode)) {
                const option = options[key]!;
                terms.push(
                  key,
                  t(labels?.[key] ?? option.label),
                  option.full_label && t(option.full_label),
                  option.tooltip && t(option.tooltip),
                );
              }
              const text = terms.join(' ').toLocaleLowerCase();
              return query.split(/\s+/).every((word) => text.includes(word));
            }),
          }))
          .filter((group) => group.lines.length);
        return { ...page, id: page.title + ':' + extruder, title, extruder, groups: matches };
      });
    })
    .filter((page) => page.groups.length);
  const page = pages.find((p) => p.id === (query ? result : selected)) ?? pages[0];

  return (
    <div className="settings">
      <input
        type="search"
        className="dialog-search settings-search"
        aria-label={t('Search')}
        placeholder={t('Search')}
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setResult('');
        }}
      />
      {query && !page && (
        <p className="settings-note" role="status">
          {t('No results found')}
        </p>
      )}
      <div className="settings-pages" role="tablist" aria-label={label}>
        {pages.map((p) => {
          return (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p === page}
              className="settings-page-tab"
              onClick={() => (query ? setResult(p.id) : setSelected(p.id))}
            >
              {p.title}
            </button>
          );
        })}
      </div>
      {question && (
        <dialog
          className="preset-dialog"
          aria-label={t('Process')}
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onCancel={() => edit.reset()}
        >
          <div className="preset-dialog-body">
            <p className="unsaved-dialog-message">{t(question.message)}</p>
            {question.detail && (
              <p className="unsaved-dialog-message">
                {t(question.detail).replace('%g', String(question.limit))}
              </p>
            )}
            <footer className="preset-dialog-buttons">
              <button
                type="button"
                className="preset-dialog-button preset-dialog-primary"
                onClick={() => answer(true)}
              >
                {question.acknowledge ? t('OK') : question.limit !== undefined ? t('Adjust') : t('Yes')}
              </button>
              {!question.acknowledge && (
                <button type="button" className="preset-dialog-button" onClick={() => answer(false)}>
                  {question.limit !== undefined ? t('Ignore') : t('No')}
                </button>
              )}
            </footer>
          </div>
        </dialog>
      )}
      {edit.isError && !question && <p className="settings-error">{edit.error.message}</p>}
      {page && (
        <div className="settings-page" role="tabpanel" aria-label={page.title}>
          {page.groups.map((group) => {
            const icon = layoutIcon(group.icon);
            return (
              <section key={group.title} className="settings-group" aria-label={t(group.title)}>
                <h3 className="settings-group-title">
                  {icon && <Icon name={icon} size={16} />}
                  <span>{t(group.title)}</span>
                </h3>
                {group.lines.map((line, n) => {
                  const shown = lineOptions(line, options, visible, mode);
                  const multi = shown.length > 1;
                  return (
                    <div key={n} className={multi ? 'settings-line settings-line-multi' : 'settings-line'}>
                      {multi && line.label && <span className="setting-label">{t(line.label)}</span>}
                      {shown.map((o) => {
                        const option = options[o.key]!;
                        const index =
                          o.index === 'extruder'
                            ? variant_keys?.includes(o.key)
                              ? (variant_indices?.[page.extruder] ?? page.extruder)
                              : page.extruder
                            : (o.index ??
                              (isVector(option.type) &&
                              (option.type !== 'strings' ||
                                (type === 'filament' && o.key.endsWith('_gcode'))) &&
                              option.type !== 'points'
                                ? 0
                                : undefined));
                        const reason =
                          disabled?.[o.key] ??
                          (type === 'printer' && index !== undefined
                            ? retractionReason(o.key, values, index)
                            : undefined);
                        const text =
                          line.label_from === 'full_label' && option.full_label
                            ? option.full_label
                            : option.label;
                        return (
                          <SettingField
                            showSlider={compact && type === 'print'}
                            printerValues={printer.data?.values}
                            key={`${o.key}:${index ?? ''}`}
                            name={o.key}
                            {...(option.is_code || (option.multiline && o.key.endsWith('_gcode'))
                              ? { placeholders }
                              : {})}
                            option={option}
                            value={values[o.key] ?? ''}
                            index={index}
                            reason={reason ?? ''}
                            disabled={reason !== undefined || edit.isPending || !!question}
                            label={
                              group.hide_labels
                                ? ''
                                : t(labels?.[o.key] ?? (!multi && line.label ? line.label : text))
                            }
                            modified={modified.has(o.key)}
                            onChange={(value, i) =>
                              edit.mutate({
                                changes:
                                  type === 'printer' && i !== undefined
                                    ? printerChanges(o.key, value, i, values)
                                    : [
                                        i === undefined
                                          ? { key: o.key, value }
                                          : { key: o.key, value, index: i },
                                      ],
                              })
                            }
                          />
                        );
                      })}
                    </div>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
