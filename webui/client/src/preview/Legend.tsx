import { useCompact } from '../app/useCompact';
import { useState, type ReactNode } from 'react';

import type { SliceResult } from '../api/projects';
import { useT } from '../i18n/store';
import { shortTime } from '../prepare/time';
import { Icon } from '../ui/Icon';
import {
  canSwitchTimeMode,
  cssColor,
  formatCompactCount,
  formatCompactWeight,
  formatDistance,
  formatMetres,
  formatPercent,
  rangeItems,
} from './legend';
import type { ToolpathView } from './toolpathView';
import {
  OPTION_MSGIDS,
  OptionType,
  RANGE_VIEWS,
  ROLE_MSGIDS,
  TimeMode,
  VIEW_TYPES,
  ViewType,
} from './toolpaths';
import type { Rgb } from './vgcode/vgcode';

type Legend = NonNullable<SliceResult['legend']>;
type Use = Legend['filaments'][number]['model'];

/** One row: a colour swatch (or none), its columns, and an eye that toggles it when it can be hidden. */
function Row({
  color,
  cells,
  visible,
  onToggle,
}: {
  color?: Rgb | readonly number[];
  cells: ReactNode[];
  visible?: boolean;
  onToggle?(): void;
}) {
  const { t } = useT();
  const label = typeof cells[0] === 'string' ? cells[0] : undefined;
  return (
    <tr className={onToggle ? 'legend-row legend-toggle' : 'legend-row'} onClick={onToggle}>
      <td className="legend-label">
        {color ? <span className="legend-swatch" style={{ background: cssColor(color) }} /> : null}
        {cells[0]}
      </td>
      {cells.slice(1).map((cell, i) => (
        <td key={i}>{cell}</td>
      ))}
      <td className="legend-eye">
        {onToggle && (
          <button type="button" aria-label={label ?? t('Display')} aria-pressed={visible} title={label}>
            <Icon name={visible ? 'im_visible' : 'im_hidden'} size={14} />
          </button>
        )}
      </td>
    </tr>
  );
}

function Headers({ titles }: { titles: { text: string; span?: number }[] }) {
  return (
    <tr className="legend-headers">
      {titles.map((h, i) => (
        <th key={i} colSpan={h.span}>
          {h.text}
        </th>
      ))}
      <th />
    </tr>
  );
}

function Title({ children }: { children: ReactNode }) {
  return <div className="legend-title">{children}</div>;
}

/** A "label: value" line of the legend's summaries. */
function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="legend-line">
      <span>{label}:</span>
      <span>{children}</span>
    </div>
  );
}

const usageText = (use: Use) =>
  use ? `${formatMetres(use[0] ?? 0)}\n${formatCompactWeight(use[1] ?? 0)}` : '';

/**
 * The preview's legend, as the desktop draws it at the canvas's top right (GCodeViewer::render_legend):
 * the view type switch, what the colours of the current view type mean, with the line types and
 * options that can be hidden, and the print's time and filament.
 */
export function Legend({
  view,
  result,
  onChange,
  gcodeWindow,
  onToggleGcodeWindow,
  shells,
  onToggleShells,
}: {
  view: ToolpathView;
  result: SliceResult;
  /** Called after the viewer was changed, to draw it again. */
  onChange(): void;
  /** Whether the G-code window shows, and its toggle beside the fold button. */
  gcodeWindow: boolean;
  onToggleGcodeWindow(): void;
  shells: boolean;
  onToggleShells(): void;
}) {
  const { t } = useT();
  const [folded, setFolded] = useState(useCompact());
  const viewer = view.viewer;
  const type = viewer.getViewType() as ViewType;
  const legend = result.legend;
  // The time of the mode the viewer shows, normal or stealth (GCodeViewer's time modes).
  const timeMode = viewer.getTimeMode();
  const modes = result.time_modes ?? [];
  const total = modes[timeMode]?.time ?? result.print_time ?? viewer.getEstimatedTime();
  const canSwitch = canSwitchTimeMode(modes.map((m) => m.time));
  const change = (apply: () => void) => {
    apply();
    onChange();
  };

  const toggleOption = (option: number) => change(() => viewer.toggleOptionVisibility(option));
  const optionRows = (withStats: boolean) =>
    viewer
      .getOptions()
      .filter((option) => OPTION_MSGIDS[option] !== undefined)
      .map((option) => {
        const travel = option === OptionType.Travels && withStats;
        const time = viewer.getTravelsEstimatedTime();
        return (
          <Row
            key={`option-${option}`}
            color={viewer.getOptionColor(option)}
            cells={
              withStats
                ? [
                    t(OPTION_MSGIDS[option]!),
                    travel && time > 0 ? shortTime(time) : '',
                    travel && total > 0 ? formatPercent(time / total) : '',
                    travel && legend ? formatDistance(legend.travel_distance_mm) : '',
                    travel && legend ? formatCompactCount(legend.travel_moves) : '',
                  ]
                : [t(OPTION_MSGIDS[option]!)]
            }
            visible={viewer.isOptionVisible(option)}
            onToggle={() => toggleOption(option)}
          />
        );
      });

  let body: ReactNode;
  if (type === ViewType.FeatureType) {
    const used = new Map(legend?.roles.map((r) => [r.role, r]));
    body = (
      <table className="legend-table">
        <thead>
          <Headers
            titles={[
              { text: t('Line Type') },
              { text: t('Time') },
              { text: '%' },
              { text: t('Usage'), span: 2 },
            ]}
          />
        </thead>
        <tbody>
          {viewer.getExtrusionRoles().map((role) => {
            const time = viewer.getExtrusionRoleEstimatedTime(role);
            const use = used.get(role);
            return (
              <Row
                key={role}
                color={viewer.getExtrusionRoleColor(role)}
                cells={[
                  t(ROLE_MSGIDS[role] ?? 'Unknown'),
                  time > 0 ? shortTime(time) : '',
                  total > 0 ? formatPercent(time / total) : '',
                  use ? `${use.used_m.toFixed(2)}m` : '',
                  use ? formatCompactWeight(use.used_g) : '',
                ]}
                visible={viewer.isExtrusionRoleVisible(role)}
                onToggle={() => change(() => viewer.toggleExtrusionRoleVisibility(role))}
              />
            );
          })}
          {optionRows(true)}
        </tbody>
      </table>
    );
  } else if (RANGE_VIEWS[type]) {
    const { title, decimals, travel } = RANGE_VIEWS[type];
    body = (
      <>
        <Title>{t(title)}</Title>
        <table className="legend-table">
          <tbody>
            {rangeItems(viewer.getColorRange(type), decimals).map((item, i) => (
              <Row key={i} color={item.color} cells={[item.label]} />
            ))}
          </tbody>
        </table>
        {travel && (
          <table className="legend-table">
            <thead>
              <Headers titles={[{ text: t('Options') }]} />
            </thead>
            <tbody>
              <Row
                cells={[t('Travel')]}
                visible={viewer.isOptionVisible(OptionType.Travels)}
                onToggle={() => toggleOption(OptionType.Travels)}
              />
            </tbody>
          </table>
        )}
      </>
    );
  } else if (type === ViewType.ColorPrint) {
    const colors = viewer.getToolColors();
    const filaments = legend?.filaments ?? [];
    const columns = (['support', 'flushed', 'tower'] as const).filter((c) => filaments.some((f) => f[c]));
    const titles: Record<(typeof columns)[number], string> = {
      support: 'Support',
      flushed: 'Flushed',
      tower: 'Tower',
    };
    const sum = (uses: Use[]): Use =>
      uses.reduce<[number, number]>((s, u) => (u ? [s[0] + (u[0] ?? 0), s[1] + (u[1] ?? 0)] : s), [0, 0]);
    const separate = columns.length > 0;
    const modelText = (use: Use) =>
      separate
        ? usageText(use)
        : use
          ? `${formatMetres(use[0] ?? 0)}    ${formatCompactWeight(use[1] ?? 0)}`
          : '';
    const cellsOf = (
      name: string,
      f: Pick<Legend['filaments'][number], 'model' | 'support' | 'flushed' | 'tower'>,
    ) => [
      name,
      modelText(f.model),
      ...columns.map((c) => usageText(f[c])),
      ...(separate ? [usageText(sum([f.model, f.support, f.flushed, f.tower]))] : []),
    ];
    body = (
      <>
        <table className="legend-table legend-filaments">
          <thead>
            <Headers
              titles={[
                { text: t('Filament') },
                { text: t('Model') },
                ...columns.map((c) => ({ text: t(titles[c]) })),
                ...(separate ? [{ text: t('Total') }] : []),
              ]}
            />
          </thead>
          <tbody>
            {viewer.getUsedExtrudersIds().map((id) => {
              const f = filaments.find((x) => x.filament === id);
              const empty = { model: null, support: null, flushed: null, tower: null };
              return (
                <Row key={id} color={colors[id] ?? [0, 0, 0]} cells={cellsOf(String(id + 1), f ?? empty)} />
              );
            })}
            {filaments.length > 1 && (
              <Row
                cells={cellsOf(t('Total'), {
                  model: sum(filaments.map((f) => f.model)),
                  support: sum(filaments.map((f) => f.support)),
                  flushed: sum(filaments.map((f) => f.flushed)),
                  tower: sum(filaments.map((f) => f.tower)),
                })}
              />
            )}
          </tbody>
        </table>
        {legend && (
          <>
            <Line label={t('Filament change times')}>{formatCompactCount(legend.filament_changes)}</Line>
            <Line label={t('Tool changes')}>{formatCompactCount(legend.extruder_changes)}</Line>
          </>
        )}
        <Line label={t('Cost')}>{(result.filament_cost ?? 0).toFixed(2)}</Line>
      </>
    );
  } else if (type === ViewType.Summary) {
    body = (
      <>
        <Line label={t('Total')}>
          {`${formatMetres((result.filament_used_mm ?? 0) / 1000)} / ${formatCompactWeight(result.filament_weight_g ?? 0)}`}
        </Line>
        <Line label={t('Cost')}>{(result.filament_cost ?? 0).toFixed(2)}</Line>
        <Line label={t('Total time')}>{shortTime(total)}</Line>
      </>
    );
  }

  const prepare = modes[timeMode]?.prepare_time ?? legend?.prepare_time ?? 0;
  const excluded = legend ? (legend.filaments.flatMap((f) => [f.support, f.flushed, f.tower]) as Use[]) : [];
  const [exM, exG] = excluded.reduce<[number, number]>(
    (s, u) => (u ? [s[0] + (u[0] ?? 0), s[1] + (u[1] ?? 0)] : s),
    [0, 0],
  );
  const totalM = (result.filament_used_mm ?? 0) / 1000;
  const totalG = result.filament_weight_g ?? 0;

  return (
    <div className="preview-legend">
      <div className="legend-bar">
        <button
          type="button"
          className="legend-fold"
          aria-label={t('Collapse')}
          aria-expanded={!folded}
          onClick={() => setFolded(!folded)}
        >
          <Icon name={folded ? 'im_unfold' : 'im_fold'} size={16} />
        </button>
        <button
          type="button"
          className="legend-fold"
          aria-label={t('G-code')}
          title={t('Show G-code window in Preview scene.')}
          aria-pressed={gcodeWindow}
          onClick={onToggleGcodeWindow}
        >
          <Icon name="im_code" size={16} />
        </button>
        <button
          type="button"
          className="legend-fold"
          aria-label={t('Shells')}
          title={t('Show object shells')}
          aria-pressed={shells}
          onClick={onToggleShells}
        >
          <Icon name="param_shell" size={16} />
        </button>
        <select
          className="legend-view-type"
          aria-label={t('View')}
          value={type}
          onChange={(e) => change(() => viewer.setViewType(Number(e.target.value)))}
        >
          {VIEW_TYPES.map((v) => (
            <option key={v.type} value={v.type}>
              {t(v.msgid)}
            </option>
          ))}
        </select>
      </div>
      {!folded && (
        <div className="legend-body">
          {body}
          {type !== ViewType.Summary && (
            <div className="legend-time">
              <Title>
                {type === ViewType.FeatureType ? t('Total estimation') : t('Time Estimation')}
                {canSwitch && timeMode === TimeMode.Normal ? ` [${t('Normal mode')}]` : ''}
              </Title>
              {type === ViewType.FeatureType && (
                <>
                  <Line
                    label={t('Total Filament')}
                  >{`${formatMetres(totalM)}  ${formatCompactWeight(totalG)}`}</Line>
                  <Line label={t('Model Filament')}>
                    {`${formatMetres(totalM - exM)}  ${formatCompactWeight(totalG - exG)}`}
                  </Line>
                  <Line label={t('Cost')}>{(result.filament_cost ?? 0).toFixed(2)}</Line>
                </>
              )}
              {prepare !== 0 && <Line label={t('Prepare time')}>{shortTime(prepare)}</Line>}
              <Line label={t('Model printing time')}>{shortTime(total - prepare)}</Line>
              <Line label={t('Total time')}>{shortTime(total)}</Line>
              {canSwitch && (
                <button
                  type="button"
                  className="legend-time-mode"
                  onClick={() =>
                    change(() =>
                      viewer.setTimeMode(timeMode === TimeMode.Normal ? TimeMode.Stealth : TimeMode.Normal),
                    )
                  }
                >
                  {timeMode === TimeMode.Normal ? t('Show stealth mode') : t('Show normal mode')}
                </button>
              )}
            </div>
          )}
          {type === ViewType.ColorPrint && (
            <table className="legend-table">
              <thead>
                <Headers titles={[{ text: t('Options') }]} />
              </thead>
              <tbody>{optionRows(false)}</tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
