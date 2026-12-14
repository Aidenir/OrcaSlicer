import { useQuery } from '@tanstack/react-query';

import { api, unwrap } from '../api/client';
import type { components } from '../api/schema.gen';
import { ICON_NAMES, type IconName } from '../ui/icons.gen';
import layoutJson from './tab-layout.gen.json';

export type ConfigOption = components['schemas']['ConfigOption'];
export type ConfigOptions = Record<string, ConfigOption>;
export type SettingMode = 'simple' | 'advanced' | 'expert';

/** One setting of a line (webui/protocol/tab-layout.md). */
export interface LayoutOption {
  key: string;
  index?: number | 'extruder';
  gui_only?: boolean;
}

export interface LayoutLine {
  options?: LayoutOption[];
  options_from?: string;
  label?: string;
  tooltip?: string;
  label_from?: string;
  widget?: string;
  separator?: boolean;
  full_width?: boolean;
}

export interface LayoutGroup {
  title: string;
  icon?: string;
  hide_labels?: boolean;
  lines: LayoutLine[];
}

export interface LayoutPage {
  title: string;
  icon?: string;
  groups: LayoutGroup[];
}

interface TabLayout {
  tabs: Record<'print' | 'filament' | 'printer' | 'plate', { pages: LayoutPage[] }>;
}

/** The pages of the desktop's settings tabs, extracted from Tab.cpp when the client is built. */
export const TAB_LAYOUT = layoutJson as unknown as TabLayout;

/** The metadata of every setting; fixed for the life of the server. */
export function useConfigSchema() {
  return useQuery({
    queryKey: ['config-schema'],
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/schema/config', { signal })),
    staleTime: Infinity,
  });
}

const MODE_RANK: Record<string, number> = { simple: 0, advanced: 1, expert: 2, develop: 3 };

/** Whether a setting shows in a mode: the desktop shows a mode's settings and those of the simpler modes. */
export const shownIn = (option: ConfigOption | undefined, mode: SettingMode) =>
  option !== undefined && (MODE_RANK[option.mode] ?? 3) <= MODE_RANK[mode]!;

/** The settings of a line that the preset has and that show in the mode. */
export function lineOptions(
  line: LayoutLine,
  schema: ConfigOptions,
  values: Record<string, string>,
  mode: SettingMode,
) {
  return (line.options ?? []).filter((o) => !o.gui_only && o.key in values && shownIn(schema[o.key], mode));
}

/** The groups of a page that have something to show, each with only its lines that do. */
export function visibleGroups(
  page: LayoutPage,
  schema: ConfigOptions,
  values: Record<string, string>,
  mode: SettingMode,
) {
  return page.groups
    .map((group) => ({
      ...group,
      lines: group.lines.filter((line) => lineOptions(line, schema, values, mode).length > 0),
    }))
    .filter((group) => group.lines.length > 0);
}

const ICONS = new Set<string>(ICON_NAMES);

/** An icon the layout names, if the client has it. */
export const layoutIcon = (name: string | undefined): IconName | undefined =>
  name !== undefined && ICONS.has(name) ? (name as IconName) : undefined;
