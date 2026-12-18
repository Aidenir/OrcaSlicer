import { useState, type KeyboardEvent, type MouseEvent } from 'react';

import {
  useCurrentProject,
  useProject,
  useProjectOp,
  useObjectClipboard,
  type ModelObject,
  type ProjectOp,
} from '../api/projects';
import { LocalSettings } from './LocalSettings';
import type { SettingMode } from '../settings/layout';
import { useT } from '../i18n/store';
import { ContextMenu, type MenuEntry } from '../ui/ContextMenu';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons.gen';
import { changeFilament, type Filaments } from './filamentMenu';
import { usePrepareSelection } from './selection';

type Volume = ModelObject['volumes'][number];

// MenuFactory::ADD_VOLUME_MENU_ITEMS: the icon of each kind of volume, which its row shows.
const VOLUME_ICONS: Partial<Record<Volume['type'], IconName>> = {
  part: 'menu_add_part',
  negative_volume: 'menu_add_negative',
  modifier: 'menu_add_modifier',
  support_blocker: 'menu_support_blocker',
  support_enforcer: 'menu_support_enforcer',
};

/** Whether a volume prints with a filament of its own choosing (ObjectList::set_extruder_for_items()). */
const hasFilament = (volume: Volume) => volume.type === 'part' || volume.type === 'modifier';

interface Part {
  object: number;
  volume: number;
}

/** The plate an object's row is under: the one that holds its first instance whole, or none (-1). */
const plateOf = (object: ModelObject) => {
  const first = object.instances[0];
  return first && first.inside ? first.plate : -1;
};

/**
 * The desktop's object list (ObjectList, in the Process panel's Objects mode): the plates, the objects
 * on each and, for an object of several volumes, its parts and modifiers, with each object's printable
 * check and filament. It selects what the 3D view selects, and its menus are the 3D view's.
 */
export function ObjectList({ filaments, mode }: { filaments: Filaments; mode: SettingMode }) {
  const { t } = useT();
  const id = useCurrentProject((s) => s.id);
  const plate = useCurrentProject((s) => s.plate);
  const setPlate = useCurrentProject((s) => s.setPlate);
  const project = useProject();
  const projectOp = useProjectOp();
  const clipboard = useObjectClipboard();
  const selection = usePrepareSelection((s) => s.objects);
  const select = usePrepareSelection((s) => s.select);
  const setMenu = usePrepareSelection((s) => s.setMenu);
  const [query, setQuery] = useState('');
  // Plates start open and objects closed, as the desktop's tree.
  const [closedPlates, setClosedPlates] = useState<ReadonlySet<number>>(new Set());
  const [openObjects, setOpenObjects] = useState<ReadonlySet<number>>(new Set());
  const [part, setPart] = useState<Part>();
  const [editing, setEditing] = useState<{ object: number; volume?: number }>();
  const [partMenu, setPartMenu] = useState<{ x: number; y: number } & Part>();
  const [filamentMenu, setFilamentMenu] = useState<{
    x: number;
    y: number;
    object: number;
    volume?: number;
  }>();

  const objects = project.data?.objects ?? [];
  const plates = project.data?.plates ?? [];
  const run = (op: ProjectOp, after?: () => void) => {
    if (id !== undefined) projectOp.mutate({ id, op }, { onSuccess: after });
  };
  // A part stays selected only while its object is the one selected.
  const selectedPart =
    part && selection.size === 1 && selection.has(part.object) && objects[part.object]?.volumes[part.volume]
      ? part
      : undefined;

  const selectedObject = selection.size === 1 ? objects[[...selection][0]!] : undefined;
  const volume = selectedPart && selectedObject?.volumes[selectedPart.volume];
  const target = selectedObject
    ? { object: selectedObject.id, ...(volume && hasFilament(volume) ? { part: volume.id } : {}) }
    : { plate };

  const needle = query.trim().toLowerCase();
  const matches = (name: string) => needle === '' || name.toLowerCase().includes(needle);
  const plateName = (index: number) => `${t('Plate')} ${index + 1}`;

  const toggle = <T,>(set: ReadonlySet<T>, key: T): ReadonlySet<T> => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };

  const pickObject = (o: number, e: MouseEvent) => {
    setPart(undefined);
    if (e.ctrlKey || e.metaKey) select((now) => toggle(now, o));
    else select(new Set([o]));
  };
  const pickPart = (o: number, v: number) => {
    select(new Set([o]));
    setPart({ object: o, volume: v });
  };
  const pickPlate = (index: number) => {
    setPart(undefined);
    setPlate(index);
    select(new Set());
  };

  const objectMenu = (o: number, e: MouseEvent) => {
    e.preventDefault();
    setPart(undefined);
    // As in the 3D view: a right click on an object that is not selected selects it alone.
    const targets = selection.has(o) ? [...selection].sort((a, b) => a - b) : [o];
    if (!selection.has(o)) select(new Set([o]));
    setMenu({ x: e.clientX, y: e.clientY, objects: targets });
  };

  const rename = (name: string) => {
    const target = editing;
    setEditing(undefined);
    if (!target) return;
    const object = objects[target.object];
    const current = target.volume === undefined ? object?.name : object?.volumes[target.volume]?.name;
    if (!object || name === '' || name === current) return;
    run(
      target.volume === undefined
        ? { op: 'object.rename', object: target.object, name }
        : { op: 'volume.rename', object: target.object, volume: target.volume, name },
    );
  };

  const deletePart = (p: Part) =>
    run({ op: 'volume.delete', object: p.object, volume: p.volume }, () => setPart(undefined));

  // Delete, and F2 to rename, act on the selected part; on objects the 3D view's keys act.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLInputElement) return;
    if (selectedPart && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault();
      deletePart(selectedPart);
    } else if (e.key === 'F2' && selection.size === 1) {
      e.preventDefault();
      const [o] = selection;
      setEditing({ object: o!, volume: selectedPart?.volume });
    }
  };

  const nameCell = (name: string, target: { object: number; volume?: number }) =>
    editing && editing.object === target.object && editing.volume === target.volume ? (
      <input
        className="object-list-edit"
        aria-label={t('Rename')}
        defaultValue={name}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') rename(e.currentTarget.value.trim());
          else if (e.key === 'Escape') setEditing(undefined);
          e.stopPropagation();
        }}
        onBlur={(e) => rename(e.currentTarget.value.trim())}
      />
    ) : (
      <span className="object-list-name" title={name}>
        {name}
      </span>
    );

  // The Fila. column: the filament's colour and number, which opens Change Filament.
  const filamentCell = (filament: number | 'default', target: { object: number; volume?: number }) => {
    const label =
      filament === 'default'
        ? t('default')
        : `${t('Filament')} ${filament}: ${filaments.names[filament - 1] ?? ''}`;
    const face =
      filament === 'default' ? (
        <span className="object-list-default">{t('default')}</span>
      ) : (
        <span
          className="filament-swatch"
          style={{ background: filaments.colors[filament - 1] || 'transparent' }}
          aria-hidden="true"
        >
          {filament}
        </span>
      );
    if (filaments.names.length <= 1)
      return (
        <span className="object-list-filament" title={label}>
          {face}
        </span>
      );
    return (
      <button
        type="button"
        className="object-list-filament"
        aria-label={`${t('Change Filament')}: ${label}`}
        title={label}
        onClick={(e) => {
          e.stopPropagation();
          const box = e.currentTarget.getBoundingClientRect();
          setFilamentMenu({ x: box.left, y: box.bottom, ...target });
        }}
      >
        {face}
      </button>
    );
  };

  const rows: React.ReactNode[] = [];
  const groups = [...plates.map((p) => p.index), -1];
  for (const plate of groups) {
    const onPlate = objects.flatMap((object, o) => (plateOf(object) === plate ? [o] : []));
    if (plate === -1 && onPlate.length === 0) continue;
    const name = plate === -1 ? t('Outside') : plateName(plate);
    const shown = onPlate.filter(
      (o) =>
        matches(objects[o]!.name) ||
        objects[o]!.volumes.some((v) => objects[o]!.volumes.length > 1 && matches(v.name)),
    );
    if (!matches(name) && shown.length === 0) continue;
    const listed = matches(name) ? onPlate : shown;
    const open = !closedPlates.has(plate) || needle !== '';
    rows.push(
      <div
        key={`p${plate}`}
        aria-label={name}
        role="treeitem"
        aria-level={1}
        aria-expanded={listed.length > 0 ? open : undefined}
        aria-selected={false}
        className="object-list-row object-list-plate"
        onClick={() => plate >= 0 && pickPlate(plate)}
        onContextMenu={(e) => {
          e.preventDefault();
          if (plate < 0) return;
          pickPlate(plate);
          setMenu({ x: e.clientX, y: e.clientY, objects: [] });
        }}
      >
        <Expander
          open={open}
          hidden={listed.length === 0}
          onToggle={() => setClosedPlates((s) => toggle(s, plate))}
        />
        <span className="object-list-name">{name}</span>
      </div>,
    );
    if (!open) continue;
    for (const o of listed) {
      const object = objects[o]!;
      const parts = object.volumes.length > 1 ? object.volumes : [];
      const partsShown = parts.flatMap((v, i) => (matches(v.name) || matches(object.name) ? [i] : []));
      const objectOpen = parts.length > 0 && (openObjects.has(o) || (needle !== '' && !matches(object.name)));
      const printable = object.instances.every((i) => i.printable);
      rows.push(
        <div
          key={`o${object.id}`}
          aria-label={object.name}
          role="treeitem"
          aria-level={2}
          aria-expanded={parts.length > 0 ? objectOpen : undefined}
          aria-selected={selection.has(o) && !selectedPart}
          className="object-list-row"
          onClick={(e) => pickObject(o, e)}
          onDoubleClick={() => setEditing({ object: o })}
          onContextMenu={(e) => objectMenu(o, e)}
        >
          <Expander
            open={objectOpen}
            hidden={parts.length === 0}
            onToggle={() => setOpenObjects((s) => toggle(s, o))}
          />
          {nameCell(object.name, { object: o })}
          <button
            type="button"
            className="object-list-printable"
            role="checkbox"
            aria-checked={printable}
            aria-label={t('Printable')}
            title={t('Printable')}
            onClick={(e) => {
              e.stopPropagation();
              run({ op: 'object.printable', objects: [o], printable: !printable });
            }}
          >
            <Icon name={printable ? 'check_on' : 'check_off_focused'} size={16} />
          </button>
          {filamentCell(object.filament, { object: o })}
        </div>,
      );
      if (!objectOpen) continue;
      for (const v of partsShown) {
        const volume = object.volumes[v]!;
        const filament = !hasFilament(volume)
          ? undefined
          : volume.filament > 0
            ? volume.filament
            : volume.type === 'modifier'
              ? 'default'
              : object.filament;
        rows.push(
          <div
            key={`v${volume.id}`}
            aria-label={volume.name}
            role="treeitem"
            aria-level={3}
            aria-selected={selectedPart?.object === o && selectedPart.volume === v}
            className="object-list-row object-list-part"
            onClick={() => pickPart(o, v)}
            onDoubleClick={() => setEditing({ object: o, volume: v })}
            onContextMenu={(e) => {
              e.preventDefault();
              pickPart(o, v);
              setPartMenu({ x: e.clientX, y: e.clientY, object: o, volume: v });
            }}
          >
            {VOLUME_ICONS[volume.type] && <Icon name={VOLUME_ICONS[volume.type]!} size={16} />}
            {nameCell(volume.name, { object: o, volume: v })}
            <span className="object-list-printable" />
            {filament === undefined ? (
              <span className="object-list-filament" />
            ) : (
              filamentCell(filament, { object: o, volume: v })
            )}
          </div>,
        );
      }
    }
  }

  // MenuFactory::create_bbl_part_menu(): what it offers for these ops.
  const partEntries = (p: Part): MenuEntry[] => {
    const volume = objects[p.object]?.volumes[p.volume];
    if (!volume) return [];
    return [
      {
        label: t('Modify'),
        submenu: [
          { label: `${t('Split')}:`, heading: true },
          // ObjectList::is_splittable(true): a part does not split to objects.
          { label: t('To Objects'), icon: 'menu_split_objects', disabled: true, onSelect: () => {} },
          {
            label: t('To Parts'),
            help: t('Split the selected object into multiple parts'),
            icon: 'menu_split_parts',
            disabled: !volume.splittable,
            onSelect: () => run({ op: 'object.split_to_parts', object: p.object, volume: p.volume }),
          },
        ],
      },
      {
        label: t('Copy part'),
        disabled: clipboard.mutation.isPending,
        onSelect: () => clipboard.run('copy', [p.object], p.volume),
      },
      { label: t('Rename'), onSelect: () => setEditing({ object: p.object, volume: p.volume }) },
      'separator',
      {
        label: t('Delete'),
        icon: 'menu_delete',
        shortcut: 'Del',
        onSelect: () => deletePart(p),
      },
      ...(hasFilament(volume)
        ? [
            'separator' as const,
            ...changeFilament(t, filaments, 1, volume.type === 'modifier', (filament) =>
              run({ op: 'volume.set_filament', object: p.object, volumes: [p.volume], filament }),
            ),
          ]
        : []),
    ];
  };

  // The Fila. column's choices: the filaments, and Default for a modifier.
  const filamentEntries = (target: { object: number; volume?: number }): MenuEntry[] => {
    const volume = target.volume === undefined ? undefined : objects[target.object]?.volumes[target.volume];
    const entries = changeFilament(t, filaments, 1, volume?.type === 'modifier', (filament) =>
      run(
        target.volume === undefined
          ? { op: 'object.set_filament', objects: [target.object], filament }
          : { op: 'volume.set_filament', object: target.object, volumes: [target.volume], filament },
      ),
    );
    const first = entries[0];
    return first && first !== 'separator' ? [...(first.submenu ?? [])] : [];
  };

  return (
    <div className="object-list">
      <label className="object-list-search">
        <Icon name="search" size={16} />
        <input
          type="search"
          placeholder={t('Search plate, object and part.')}
          aria-label={t('Search plate, object and part.')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div
        className="object-list-tree"
        role="tree"
        aria-label={t('Objects')}
        aria-multiselectable
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        {rows}
      </div>
      {project.data && selection.size <= 1 && (
        <LocalSettings key={JSON.stringify(target)} initial={target} project={project.data} mode={mode} />
      )}
      {clipboard.mutation.error && <p className="sidebar-error">{clipboard.mutation.error.message}</p>}
      {projectOp.error && <p className="sidebar-error">{projectOp.error.message}</p>}
      {partMenu && (
        <ContextMenu
          x={partMenu.x}
          y={partMenu.y}
          label={objects[partMenu.object]?.volumes[partMenu.volume]?.name ?? ''}
          entries={partEntries(partMenu)}
          onClose={() => setPartMenu(undefined)}
        />
      )}
      {filamentMenu && (
        <ContextMenu
          x={filamentMenu.x}
          y={filamentMenu.y}
          label={t('Change Filament')}
          entries={filamentEntries(filamentMenu)}
          onClose={() => setFilamentMenu(undefined)}
        />
      )}
    </div>
  );
}

/** The arrow that opens and closes a row of the tree. */
function Expander({ open, hidden, onToggle }: { open: boolean; hidden: boolean; onToggle(): void }) {
  return (
    <span
      className="object-list-expander"
      data-open={open || undefined}
      aria-hidden="true"
      style={hidden ? { visibility: 'hidden' } : undefined}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    />
  );
}
