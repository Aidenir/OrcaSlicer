import { useI18n } from '../i18n/store';
import { zipSync } from 'fflate';
import { PRESETS_KEY, presetsChanged, type PresetState } from './presets';
import { uploadThumbnail } from '../scene/thumbnail';
import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { create } from 'zustand';

import { usePrepareSelection } from '../prepare/selection';
import { api, ApiError, unwrap, setApiProject } from './client';
import { resetAutosave } from './recovery';
import { queryClient } from './queryClient';
import type { components } from './schema.gen';

export type Project = components['schemas']['Project'];
export type ModelObject = components['schemas']['ModelObject'];
export type SliceResult = components['schemas']['SliceResult'];
/** An operation on the project's objects (POST /api/v1/projects/{id}/ops). */
export type ProjectOp = components['schemas']['ProjectOp'];

const projectKey = (id: string) => ['project', id] as const;
const sliceKey = (id: string, plate: number) => ['slice', id, plate] as const;

interface CurrentProject {
  id: string | undefined;
  plate: number;
  tabs: string[];
  setId(id: string): void;
  close(id: string): void;
  setPlate(plate: number): void;
}

function savedTabs(): string[] {
  try {
    const tabs: unknown = JSON.parse(sessionStorage.getItem('orca.tabs') ?? '[]');
    if (Array.isArray(tabs)) return tabs.filter((id): id is string => typeof id === 'string');
  } catch {
    /* Private browsing. */
  }
  return [];
}

const plates = new Map<string, number>();
export const useCurrentProject = create<CurrentProject>()((set, get) => {
  function switchTo(id: string | undefined, tabs: string[]) {
    const prev = get();
    if (prev.id) plates.set(prev.id, prev.plate);
    if (id !== prev.id) {
      setApiProject(id);
      usePrepareSelection.setState({ objects: new Set(), menu: undefined });
      for (const key of [PRESETS_KEY, ['preset-config'], ['filament-catalog']]) {
        void queryClient.cancelQueries({ queryKey: key });
        queryClient.removeQueries({ queryKey: key });
      }
    }
    set({ id, plate: id ? (plates.get(id) ?? 0) : 0, tabs });
    try {
      sessionStorage.setItem('orca.tabs', JSON.stringify(tabs));
      if (id) sessionStorage.setItem('orca.project', id);
      else sessionStorage.removeItem('orca.project');
    } catch {
      /* The current page still works without storage. */
    }
  }
  return {
    id: undefined,
    plate: 0,
    tabs: savedTabs(),
    setId(id) {
      const { tabs } = get();
      switchTo(id, tabs.includes(id) ? tabs : [...tabs, id]);
    },
    close(id) {
      const current = get();
      const tabs = current.tabs.filter((t) => t !== id);
      switchTo(
        id === current.id ? tabs[Math.min(current.tabs.indexOf(id), tabs.length - 1)] : current.id,
        tabs,
      );
    },
    setPlate: (plate) => set({ plate }),
  };
});

export function useOpenProjects() {
  return useQuery({
    queryKey: ['open-projects'],
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/projects', { signal })),
    retry: false,
    refetchInterval: 5000,
  });
}

export async function saveProject(id: string, name?: string) {
  const project = await unwrap(
    api.PUT('/api/v1/projects/{id}', { params: { path: { id } }, body: name ? { name } : {} }),
  );
  setProject(project);
  await queryClient.invalidateQueries({ queryKey: ['open-projects'] });
  return project;
}

export async function createProject(name?: string) {
  const project = await unwrap(api.POST('/api/v1/projects', { body: name ? { name } : {} }));
  void queryClient.invalidateQueries({ queryKey: ['open-projects'] });
  resetAutosave(project.id);
  queryClient.removeQueries({ queryKey: ['slice', project.id] });
  setProject(project);
  return project;
}

let opening: Promise<string> | undefined;

/** Opens the project the server already has, or a new one: the server keeps them between page loads. */
export function openProject(): Promise<string> {
  const current = useCurrentProject.getState().id;
  if (current) return Promise.resolve(current);
  opening ??= (async () => {
    const { projects } = await unwrap(api.GET('/api/v1/projects'));
    let last: string | null = null;
    try {
      last = sessionStorage.getItem('orca.project');
    } catch {
      /* Use the first open project. */
    }
    useCurrentProject.setState((s) => ({ tabs: s.tabs.filter((id) => projects.some((p) => p.id === id)) }));
    const id = projects.find((p) => p.id === last)?.id ?? projects[0]?.id ?? (await createProject()).id;
    const selected = useCurrentProject.getState().id;
    if (selected) return selected;
    useCurrentProject.getState().setId(id);
    return id;
  })().finally(() => {
    opening = undefined;
  });
  return opening;
}

/** The current project's scene graph. */
export function useProject() {
  const id = useCurrentProject((s) => s.id);
  return useQuery({
    queryKey: projectKey(id ?? ''),
    queryFn: ({ signal }) =>
      unwrap(api.GET('/api/v1/projects/{id}', { params: { path: { id: id! } }, signal })),
    enabled: id !== undefined,
  });
}

function setProject(project: Project) {
  queryClient.setQueryData(projectKey(project.id), project);
}

/** Uploads model files into the current project, one after the other. */
/** Posts one model file to the project's import route, with `query` added to its name. */
export async function importFile(id: string, file: File, query = ''): Promise<Project> {
  const opening = !query && /\.3mf$/i.test(file.name);
  const { t } = useI18n.getState().translator;
  if (opening) {
    if (
      !window.confirm(
        t(
          'Open this project with its printer, filament and process settings? Only open trusted files. Embedded machine G-code can control your printer. Cancel to leave the project closed.',
        ),
      )
    )
      throw new Error(t('Opening canceled.'));
    query = '&settings=project';
  }
  const response = await fetch(
    `${import.meta.env.BASE_URL}api/v1/projects/${encodeURIComponent(id)}/import?filename=${encodeURIComponent(file.name)}${query}`,
    { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file },
  );
  const body = (await response.json().catch(() => ({}))) as Project & {
    error?: string;
    message?: string;
  };
  if (
    opening &&
    response.status === 422 &&
    window.confirm(
      (body.message ?? file.name) +
        '\n' +
        t('Open with current presets instead? Check all settings and calibration before printing.'),
    )
  )
    return importFile(id, file, '&settings=current');
  if (!response.ok)
    throw new ApiError(
      response.status,
      body.error,
      `${file.name}: ${body.message ?? `HTTP ${response.status}`}`,
    );
  setProject(body);
  return body;
}

export function useProjectFile() {
  return useMutation({
    mutationFn: async (action: File | Project) => {
      if (action instanceof File) {
        const { id } = await createProject(action.name.replace(/\.3mf$/i, ''));
        try {
          await importFile(id, action);
        } catch (error) {
          await api.DELETE('/api/v1/projects/{id}', { params: { path: { id } } });
          throw error;
        }
        useCurrentProject.getState().setId(id);
        return;
      }
      const colors = queryClient.getQueryData<PresetState>(PRESETS_KEY)?.filament.colors ?? [];
      for (const plate of action.plates) await uploadThumbnail(action, plate.index, colors);
      const response = await fetch(
        import.meta.env.BASE_URL + 'api/v1/projects/' + encodeURIComponent(action.id) + '/project.3mf',
      );
      if (!response.ok) throw new Error((await response.json()).message ?? response.statusText);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await response.blob());
      link.download = action.name + '.3mf';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    },
  });
}

export function useImportFiles() {
  return useMutation({
    /** The new objects go to `plate` (from 0), beside what is on it, as the desktop places a loaded model. */
    mutationFn: async ({ files, plate }: { files: readonly File[]; plate: number }) => {
      const id = useCurrentProject.getState().id ?? (await openProject());
      let project: Project | undefined;
      for (const input of files) {
        const models = /\.zip$/i.test(input.name)
          ? await (await import('./modelArchive')).modelArchive(input)
          : [input];
        for (const file of models) project = await importFile(id, file, `&plate=${plate}&settings=geometry`);
      }
      return project;
    },
  });
}

export function useRemoveFilament() {
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; revision: number; slot: number; replacement: number }) =>
      unwrap(api.POST('/api/v1/projects/{id}/remove-filament', { params: { path: { id } }, body })),
    onSuccess: (state, { id }) => {
      if (useCurrentProject.getState().id === id) presetsChanged(state);
      applyProjectEvent('project.changed', { id });
    },
  });
}

/** Add Part / Add Modifier / … > Load...: each file becomes a new volume of the object. */
export function useLoadVolumes() {
  return useMutation({
    mutationFn: async ({
      id,
      object,
      type,
      files,
    }: {
      id: string;
      object: number;
      type: components['schemas']['VolumeType'];
      files: readonly File[];
    }) => {
      let project: Project | undefined;
      for (const file of files) project = await importFile(id, file, `&object=${object}&type=${type}`);
      return project;
    },
  });
}

const clipboardKey = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
  b.toString(16).padStart(2, '0'),
).join('');
const useCopied = create<{ ready: boolean; part: boolean }>(() => ({ ready: false, part: false }));

export function useObjectClipboard() {
  const { ready, part } = useCopied();
  const project = useProject().data;
  const plate = useCurrentProject((s) => s.plate);
  const selected = usePrepareSelection((s) => s.objects);
  const mutation = useMutation({
    mutationKey: ['clipboard'],
    retry: false,
    mutationFn: async ({
      action,
      objects,
      volume,
    }: {
      action: 'copy' | 'cut' | 'paste';
      objects: number[];
      volume?: number;
    }) => {
      if (!project) throw new Error('No current project.');
      return unwrap(
        api.POST('/api/v1/projects/{id}/clipboard', {
          params: { path: { id: project.id } },
          body: {
            key: clipboardKey,
            revision: project.revision,
            action,
            objects,
            plate,
            volume,
            target: part && action === 'paste' && objects.length === 1 ? objects[0] : undefined,
          },
        }),
      );
    },
    onSuccess: (next, { action, volume, objects }) => {
      if (action !== 'paste') useCopied.setState({ ready: true, part: volume !== undefined });
      if (action === 'copy') return;
      setProject(next);
      if (useCurrentProject.getState().id === next.id) {
        const first = project?.objects.length ?? 0;
        usePrepareSelection
          .getState()
          .select(
            new Set(
              action === 'paste'
                ? part
                  ? objects
                  : next.objects.slice(first).map((_, index) => first + index)
                : [],
            ),
          );
      }
    },
  });
  return {
    ready: ready && (!part || selected.size === 1),
    part,
    mutation,
    run: (action: 'copy' | 'cut' | 'paste', objects = [...selected], volume?: number) =>
      mutation.mutate({ action, objects, volume }),
  };
}

export function useProjectOp() {
  return useMutation({
    mutationFn: ({ id, op }: { id: string; op: ProjectOp }) =>
      unwrap(api.POST('/api/v1/projects/{id}/ops', { params: { path: { id } }, body: op })),
    onSuccess: setProject,
  });
}

/** Undo, or with `redo` Redo, of the current project's last change; the server replies with the project after it. */
export function useUndoRedo() {
  return useMutation({
    mutationFn: ({ id, redo }: { id: string; redo: boolean }) =>
      unwrap(
        redo
          ? api.POST('/api/v1/projects/{id}/redo', { params: { path: { id } } })
          : api.POST('/api/v1/projects/{id}/undo', { params: { path: { id } } }),
      ),
    onSuccess: setProject,
  });
}

/** Replaces a plate's (from 0) layer codes; the server replies with the project after it. */
export function useSetCustomGcodes() {
  return useMutation({
    mutationFn: ({
      id,
      plate,
      codes,
    }: {
      id: string;
      plate: number;
      codes: components['schemas']['CustomGCodes'];
    }) =>
      unwrap(
        api.PUT('/api/v1/projects/{id}/plates/{plate}/custom_gcodes', {
          params: { path: { id, plate: plate + 1 } },
          body: codes,
        }),
      ),
    // The plate's slice is stale now; project.changed says so too, but may come later.
    onSuccess: (project, { id, plate }) => {
      setProject(project);
      void queryClient.invalidateQueries({ queryKey: sliceKey(id, plate) });
    },
  });
}

export type FlattenFace = components['schemas']['FlattenFace'];

/**
 * The faces Lay on face offers for an object, while `enabled`; asked again at each revision of the
 * project, as a change of the object changes them.
 */
export function useFlattenFaces(
  id: string | undefined,
  object: number | undefined,
  revision: number | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ['flattenFaces', id ?? '', object ?? -1, revision ?? 0],
    queryFn: ({ signal }) =>
      unwrap(
        api.GET('/api/v1/projects/{id}/objects/{object}/faces', {
          params: { path: { id: id!, object: object! } },
          signal,
        }),
      ),
    enabled: enabled && id !== undefined && object !== undefined,
    staleTime: Infinity,
  });
}

/** The latest slice of a plate (from 0). */
export function useSliceResult(id: string | undefined, plate: number) {
  return useQuery({
    queryKey: sliceKey(id ?? '', plate),
    queryFn: ({ signal }) =>
      unwrap(
        api.GET('/api/v1/projects/{id}/plates/{plate}/slice', {
          params: { path: { id: id!, plate: plate + 1 } },
          signal,
        }),
      ),
    enabled: id !== undefined,
  });
}

/** Starts slicing a plate (from 0); resolves to the slice job's id. */
/** The key of slice requests, by which any view sees one in flight (useIsMutating). */
export const SLICE_PLATE = ['slicePlate'] as const;

/**
 * The project revision each plate ("<project>/<plate>") was last asked to slice at, by any view: the
 * Preview, which slices a plate that shows no current slice, does not ask again for one the Slice button
 * asked for before its job is known.
 */
export const useSliceRequests = create<{
  revisions: Record<string, number>;
  errors: Record<string, Error | undefined>;
}>()(() => ({ revisions: {}, errors: {} }));

export function useSlicePlate() {
  return useMutation({
    mutationKey: SLICE_PLATE,
    // A rejected request never creates a job. Keep its reason across the switch to Preview.
    onError: (error, { id, plate }) =>
      useSliceRequests.setState((s) => ({ errors: { ...s.errors, [`${id}/${plate}`]: error } })),
    onMutate: async ({ id, plate }) => {
      const revision = queryClient.getQueryData<Project>(projectKey(id))?.revision;
      const key = `${id}/${plate}`;
      useSliceRequests.setState((s) => ({
        revisions: revision === undefined ? s.revisions : { ...s.revisions, [key]: revision },
        errors: { ...s.errors, [key]: undefined },
      }));
      const project = queryClient.getQueryData<Project>(projectKey(id));
      const colors = queryClient.getQueryData<PresetState>(PRESETS_KEY)?.filament.colors;
      if (project && colors) await uploadThumbnail(project, plate, colors);
    },
    mutationFn: async ({ id, plate }: { id: string; plate: number }) =>
      (
        await unwrap(
          api.POST('/api/v1/projects/{id}/plates/{plate}/slice', {
            params: { path: { id, plate: plate + 1 } },
          }),
        )
      ).job,
  });
}

/** Build once per slice. Check the final response too, in case the slice changed during export. */
async function slicedFile(id: string, plate: number, slice: string) {
  const path = { id, plate: plate + 1, slice };
  const { job } = await unwrap(
    api.POST('/api/v1/projects/{id}/plates/{plate}/sliced/{slice}', { params: { path } }),
  );
  let name = 'plate_' + path.plate + '.gcode.3mf';
  for (;;) {
    const status = await unwrap(api.GET('/api/v1/jobs/{id}', { params: { path: { id: job } } }));
    if (status.state === 'done') {
      const result = status.result as { name?: string } | undefined;
      if (result?.name) name = result.name;
      break;
    }
    if (status.state !== 'running') throw new Error(status.error ?? 'Export cancelled.');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const blob = await unwrap(
    api.GET('/api/v1/projects/{id}/plates/{plate}/sliced/{slice}', {
      params: { path },
      parseAs: 'blob',
    }),
  );
  return { name, blob };
}

export function useExportSlicedPlate() {
  return useMutation({
    retry: false,
    mutationFn: async (request: { id: string; plate: number; slice: string } | { id: string; all: true }) => {
      const { id } = request;
      const download = async () => {
        if (!('all' in request)) return slicedFile(id, request.plate, request.slice);
        const plan = () =>
          unwrap(
            api.POST('/api/v1/projects/{id}/print-plan', { params: { path: { id } }, body: { plate: null } }),
          );
        const review = await plan();
        if (!review.items.length || review.items.some((i) => i.issue || !i.slice_id))
          throw new Error('Slice all printable plates before exporting.');
        const entries: Record<string, Uint8Array> = {};
        let size = 0;
        for (const item of review.items) {
          const { blob } = await slicedFile(id, item.plate, item.slice_id!);
          if ((size += blob.size) > 512 * 1024 * 1024)
            throw new Error('Export plates individually for batches larger than 512 MB.');
          entries['plate_' + (item.plate + 1) + '.gcode.3mf'] = new Uint8Array(await blob.arrayBuffer());
        }
        const current = await plan();
        if (
          review.revision !== current.revision ||
          review.items.length !== current.items.length ||
          current.items.some(
            (item, index) =>
              item.issue ||
              item.slice_id !== review.items[index]?.slice_id ||
              item.plate !== review.items[index]?.plate,
          )
        )
          throw new Error('The sliced plates changed during export. Please try again.');
        return {
          name: 'plates.zip',
          blob: new Blob([new Uint8Array(zipSync(entries, { level: 0 }))], { type: 'application/zip' }),
        };
      };
      const { name, blob } = await download();
      const a = document.createElement('a');
      const url = URL.createObjectURL(blob);
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    },
  });
}

/** Where the G-code of a plate's latest slice downloads from. */
export function gcodeUrl(id: string, plate: number): string {
  return `${import.meta.env.BASE_URL}api/v1/projects/${encodeURIComponent(id)}/plates/${plate + 1}/gcode`;
}

/** Brings the queries up to date with a server event. */
export function applyProjectEvent(type: string, data: unknown): void {
  const d = (data ?? {}) as { id?: string; kind?: string; info?: { project?: string } };
  if (type === 'project.removed' && d.id) {
    useCurrentProject.getState().close(d.id);
    void queryClient.invalidateQueries({ queryKey: ['open-projects'] });
  }
  if (type === 'project.changed' && d.id !== undefined) {
    void queryClient.invalidateQueries({ queryKey: ['open-projects'] });
    void queryClient.invalidateQueries({ queryKey: projectKey(d.id) });
    void queryClient.invalidateQueries({ queryKey: ['slice', d.id] });
  } else if (type === 'presets.changed') {
    // The plate size may have changed, and every slice is stale.
    void queryClient.invalidateQueries({ queryKey: ['project'] });
    void queryClient.invalidateQueries({ queryKey: ['slice'] });
  } else if (type === 'job.finished' && d.kind === 'slice' && d.info?.project !== undefined) {
    void queryClient.invalidateQueries({ queryKey: ['slice', d.info.project] });
  }
}

/** How many G-code lines the G-code window fetches at a time. */
export const GCODE_BLOCK = 200;

/**
 * Lines [from, to] of a plate's latest G-code (numbered from 1), for the preview's G-code window, or
 * undefined until all have arrived. They are fetched in blocks of GCODE_BLOCK lines, so stepping through
 * the moves fetches a block only now and then.
 */
export function useGcodeLines(
  id: string | undefined,
  plate: number,
  result: SliceResult | undefined,
  from: number,
  to: number,
) {
  const sliced = id !== undefined && result?.state === 'done' && to >= from;
  const first = Math.floor((from - 1) / GCODE_BLOCK);
  const last = Math.floor((to - 1) / GCODE_BLOCK);
  const blocks = sliced ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : [];
  return useQueries({
    queries: blocks.map((block) => ({
      queryKey: ['gcode-lines', id, plate, result?.revision, result?.gcode_size, result?.print_time, block],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        unwrap(
          api.GET('/api/v1/projects/{id}/plates/{plate}/gcode/lines', {
            params: {
              path: { id: id!, plate: plate + 1 },
              query: { from: block * GCODE_BLOCK + 1, count: GCODE_BLOCK },
            },
            signal,
          }),
        ),
      staleTime: Infinity,
    })),
    combine: (answers) => {
      if (!sliced || answers.some((a) => !a.data)) return undefined;
      const lines = answers.flatMap((a) => a.data!.lines);
      const start = from - (first * GCODE_BLOCK + 1);
      return lines.slice(start, start + to - from + 1);
    },
  });
}

type LocalRequest = components['schemas']['LocalSettingsRequest'];

/**
 * Sets or, with no value, clears settings of plate `plate` (from 0), one request each, as PlateSettingsDialog's OK
 * applies them together; each answer gives the revision the next is made against.
 */
export async function savePlateSettings(
  id: string,
  revision: number,
  plate: number,
  changes: readonly { key: string; value?: string }[],
) {
  try {
    for (const change of changes)
      ({ revision } = await unwrap(
        api.POST('/api/v1/projects/{id}/settings', {
          params: { path: { id } },
          body: { revision, plate, ...change },
        }),
      ));
  } finally {
    await queryClient.invalidateQueries({ queryKey: projectKey(id) });
  }
}
export type PlateSequences = components['schemas']['PlateSequences'];
export type SettingsTarget = Omit<LocalRequest, 'revision' | 'key' | 'value' | 'sequences'>;

export function useLocalSettings(project: Project, target: SettingsTarget) {
  const { id, revision } = project;
  const params = { path: { id } };
  const queryKey = ['local-settings', id, revision, target];
  const read = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      unwrap(api.POST('/api/v1/projects/{id}/settings', { signal, params, body: { revision, ...target } })),
    retry: false,
  });
  const write = useMutation({
    mutationFn: (change: { key: string; value?: string } | { sequences: PlateSequences }) =>
      unwrap(
        api.POST('/api/v1/projects/{id}/settings', { params, body: { revision, ...target, ...change } }),
      ),
    onSuccess: async (data) => {
      queryClient.setQueryData(['local-settings', id, data.revision, target], data);
      await queryClient.invalidateQueries({ queryKey: projectKey(id) });
    },
    onError: () => queryClient.invalidateQueries({ queryKey: projectKey(id) }),
  });
  return { read, write };
}
