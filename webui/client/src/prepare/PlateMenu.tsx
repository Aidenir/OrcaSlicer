import { useObjectClipboard } from '../api/projects';
import { useRef, useState } from 'react';
import {
  importFile,
  useCurrentProject,
  useImportFiles,
  useProject,
  useProjectOp,
  type ProjectOp,
} from '../api/projects';
import { navigate } from '../app/routes';
import { useT } from '../i18n/store';
import { ContextMenu, type MenuEntry } from '../ui/ContextMenu';
import {
  maxBedSize,
  MODEL_FILES,
  primitiveSizeFields,
  savePrimitiveSize,
  SHAPES,
  type Shape,
} from './addVolumeMenu';
import { PrimitiveSizeDialog, RenameDialog } from './ObjectDialogs';

import type { Bed } from './sceneView';
import { usePrepareSelection } from './selection';

const cube = ['OrcaCube_v2.drc', 'OrcaPlug_v2.drc'];
const models: Record<string, string[]> = {
  'Orca Cube': cube,
  'OrcaSliced Combo': ['OrcaSliced.3mf', ...cube],
  'Orca Badge': ['OrcaBadge.3mf'],
  'Orca Tolerance Test': ['OrcaToleranceTest.drc'],
  '3DBenchy': ['3DBenchy.drc'],
  'Cali Cat': ['calicat.drc'],
  'Autodesk FDM Test': ['ksr_fdmtest_v4.drc'],
  'Voron Cube': ['Voron_Design_Cube_v7.drc'],
  'Stanford Bunny': ['Stanford_Bunny.drc'],
  'Orca String Hell': ['Orca_stringhell.drc'],
};
const keys = ['Name', 'Filament', 'Height', 'Size'] as const;

export function PlateMenu({ bed, preview }: { bed: Bed; preview: boolean }) {
  const { t } = useT();
  const { menu, setMenu, select } = usePrepareSelection();
  const { plate, setPlate } = useCurrentProject();
  const { data } = useProject();
  const op = useProjectOp();
  const imports = useImportFiles();
  const clipboard = useObjectClipboard();
  const input = useRef<HTMLInputElement>(null);
  const mode = useRef<'add' | 'reload' | 'replace'>('add');
  const [linked, setLinked] = useState<{ project: string; plate: number; handles: FileSystemFileHandle[] }>();
  const [rename, setRename] = useState(false);
  const [sizing, setSizing] = useState<Shape>();
  const [error, setError] = useState('');
  if (!data || !data.plates[plate]) return null;
  const { id, objects, plates, revision } = data;
  const current = data.plates[plate];
  const onPlate = objects.flatMap((obj, i) =>
    obj.instances.some((inst) => inst.plate === plate) ? [i] : [],
  );
  const empty = !onPlate.length;
  const single = plates.length < 2;
  const prepare = (indices: number[] = []) => {
    select(new Set(indices));
    if (preview) navigate('prepare');
  };
  const run = (edit: ProjectOp) => {
    setError('');
    op.mutate(
      { id, op: edit },
      {
        onError: (e) => setError(e.message),
        onSuccess: () => {
          if (edit.op === 'plate.delete') setPlate(Math.max(0, plate - 1));
          if (edit.op !== 'plate.lock' && edit.op !== 'plate.rename') prepare();
        },
      },
    );
  };
  const base = { op: 'plate.edit', plate, revision } as const;
  const order = (all: boolean) =>
    keys.map((key) => ({ label: t(key), onSelect: () => run({ ...base, action: 'order', all, key }) }));
  const choose = (action: typeof mode.current) => {
    mode.current = action;
    input.current?.click();
  };
  const load = async (files: File[], action: typeof mode.current) => {
    if (!files.length) return;
    setError('');
    if (action === 'add') await imports.mutateAsync({ files, plate });
    else {
      const targets = onPlate.flatMap((object) => {
        const obj = objects[object]!;
        return obj.volumes
          .filter((v) => v.type === 'part')
          .map((v) => ({ object, part: v.id, name: v.name || obj.name }));
      });
      const pairs = targets.map((target, i) => ({
        ...target,
        file: action === 'reload' ? files.find((f) => f.name === target.name) : files[i],
      }));
      if (
        !pairs.length ||
        (action === 'reload' && new Set(files.map((f) => f.name)).size !== files.length) ||
        pairs.some((p) => !p.file) ||
        (action === 'replace' && targets.length !== files.length)
      )
        throw new Error(
          t('Select one file for each model part. Reload requires matching file names.') +
            '\n' +
            targets.map((p) => p.name).join('\n'),
        );
      if (
        !window.confirm(
          t('Replace the following parts?') +
            '\n' +
            pairs.map((p) => p.name + ' → ' + p.file!.name).join('\n'),
        )
      )
        return false;
      for (const { object, part, file } of pairs)
        await importFile(id, file!, '&object=' + object + '&type=part&replace=' + part);
    }
    prepare();
    return true;
  };
  const handles = linked?.project === id && linked.plate === plate ? linked.handles : undefined;
  const reload = async (existing?: FileSystemFileHandle[]) => {
    const picker = window as Window & {
      showOpenFilePicker?: (options: { multiple: boolean }) => Promise<FileSystemFileHandle[]>;
    };
    if (!picker.showOpenFilePicker) return choose('reload');
    try {
      const sources = existing ?? (await picker.showOpenFilePicker({ multiple: true }));
      const files = await Promise.all(sources.map((handle) => handle.getFile()));
      if (await load(files, 'reload')) setLinked({ project: id, plate, handles: sources });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (error instanceof DOMException && !existing) return choose('reload');
      if (existing) setLinked(undefined);
      throw error;
    }
  };
  const fail = (e: Error) => setError(e.message);
  async function handy(names: string[]) {
    const files = await Promise.all(
      names.map(async (name) => {
        const response = await fetch(import.meta.env.BASE_URL + 'app-icons/models/' + name);
        if (!response.ok) throw new Error(t('Unable to load model.'));
        return new File([await response.blob()], name);
      }),
    );
    await load(files, 'add');
  }
  const entries: MenuEntry[] = [
    ...(clipboard.ready
      ? [
          {
            label: t('Paste'),
            disabled: current?.locked || clipboard.mutation.isPending,
            onSelect: () => {
              if (preview) navigate('prepare');
              clipboard.run('paste');
            },
          },
        ]
      : []),
    { label: t('Select All'), disabled: empty, onSelect: () => prepare(onPlate) },
    {
      label: t('Select All Plates'),
      disabled: single || !objects.length,
      onSelect: () => prepare(objects.map((_, i) => i)),
    },
    'separator',
    {
      label: t('Delete All'),
      disabled: empty,
      onSelect: () => {
        if (window.confirm(t('Delete all objects on the current plate?'))) run({ ...base, action: 'clear' });
      },
    },
    'separator',
    {
      label: t('Arrange'),
      disabled: empty || current.locked,
      onSelect: () => run({ op: 'plate.arrange', plate }),
    },
    {
      label: t('Auto Rotate'),
      disabled: empty || current.locked,
      onSelect: () => run({ op: 'plate.orient', plate }),
    },
    {
      label: t('Order By'),
      submenu: [
        ...order(false).map((item) => ({ ...item, disabled: empty })),
        'separator',
        { label: t('All Plates'), disabled: single, submenu: order(true) },
      ],
    },
    {
      label: t('Modify'),
      submenu: [
        { label: t('Fix All'), disabled: empty, onSelect: () => run({ ...base, action: 'repair' }) },
        {
          label: t('Fix All Plates'),
          disabled: single || !objects.length,
          onSelect: () => run({ ...base, action: 'repair', all: true }),
        },
      ],
    },
    'separator',
    { label: t('Edit Plate Name'), onSelect: () => setRename(true) },
    {
      label: current.locked ? t('Unlock') : t('Lock'),
      onSelect: () => run({ op: 'plate.lock', plate, locked: !current.locked }),
    },
    {
      label: t('Delete Plate'),
      disabled: single,
      onSelect: () => {
        if (empty || window.confirm(t('Delete this plate and its objects?')))
          run({ op: 'plate.delete', plate });
      },
    },
    'separator',
    {
      label: t('Add Primitive'),
      icon: 'menu_add_part',
      submenu: SHAPES.map(([shape, name, icon]) => ({
        label: t(name),
        icon,
        onSelect: () => setSizing(shape),
      })),
    },
    {
      label: t('Add Handy models'),
      icon: 'menu_add_part',
      submenu: Object.entries(models).map(([name, files]) => ({
        label: t(name),
        onSelect: () => void handy(files).catch(fail),
      })),
    },
    { label: t('Add Models'), icon: 'menu_add_part', onSelect: () => choose('add') },
    'separator',
    { label: t('Reload All'), disabled: empty, onSelect: () => void reload().catch(fail) },
    ...(handles
      ? [
          {
            label: t('Reload linked files'),
            disabled: empty,
            onSelect: () => void reload(handles).catch(fail),
          },
        ]
      : []),
    { label: t('Replace all with 3D files...'), disabled: empty, onSelect: () => choose('replace') },
  ];
  const shapeName = SHAPES.find(([shape]) => shape === sizing)?.[1];
  return (
    <>
      {menu && !menu.objects.length && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={t('Plate')}
          entries={entries}
          onClose={() => setMenu(undefined)}
        />
      )}
      <input
        ref={input}
        hidden
        type="file"
        multiple
        accept={MODEL_FILES}
        onChange={(e) => {
          void load(Array.from(e.target.files ?? []), mode.current).catch(fail);
          e.target.value = '';
        }}
      />
      {rename && (
        <RenameDialog
          plate
          name={current.name ?? ''}
          onClose={() => setRename(false)}
          onRename={(name) => run({ op: 'plate.rename', plate, name })}
        />
      )}
      {sizing && shapeName && (
        <PrimitiveSizeDialog
          title={t(shapeName)}
          fields={primitiveSizeFields(t, sizing, maxBedSize(bed))}
          onClose={() => setSizing(undefined)}
          onAdd={(size, save) => {
            if (save) savePrimitiveSize(sizing, size);
            run({ ...base, action: 'primitive', shape: shapeName, size });
          }}
        />
      )}
      {(error || clipboard.mutation.error) && (
        <div className="canvas-notice canvas-error" role="alert">
          {error || clipboard.mutation.error?.message}
          <button
            onClick={() => {
              setError('');
              clipboard.mutation.reset();
            }}
          >
            {t('Close')}
          </button>
        </div>
      )}
    </>
  );
}
