import { useMutation, useQuery } from '@tanstack/react-query';
import { create } from 'zustand';

import { api, ApiError, unwrap } from './client';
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
  /** The project the Prepare tab shows; undefined until one is open. */
  id: string | undefined;
  /** The plate the user works on, from 0. */
  plate: number;
  setId(id: string): void;
  setPlate(plate: number): void;
}

export const useCurrentProject = create<CurrentProject>()((set) => ({
  id: undefined,
  plate: 0,
  setId: (id) => set({ id, plate: 0 }),
  setPlate: (plate) => set({ plate }),
}));

let opening: Promise<string> | undefined;

/** Opens the project the server already has, or a new one: the server keeps them between page loads. */
export function openProject(): Promise<string> {
  opening ??= (async () => {
    const { projects } = await unwrap(api.GET('/api/v1/projects'));
    const id = projects[0]?.id ?? (await unwrap(api.POST('/api/v1/projects', { body: {} }))).id;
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
export function useImportFiles() {
  return useMutation({
    mutationFn: async (files: readonly File[]) => {
      const id = useCurrentProject.getState().id ?? (await openProject());
      let project: Project | undefined;
      for (const file of files) {
        const response = await fetch(
          `${import.meta.env.BASE_URL}api/v1/projects/${encodeURIComponent(id)}/import?filename=${encodeURIComponent(file.name)}`,
          { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file },
        );
        const body = (await response.json().catch(() => ({}))) as Project & {
          error?: string;
          message?: string;
        };
        if (!response.ok)
          throw new ApiError(
            response.status,
            body.error,
            `${file.name}: ${body.message ?? `HTTP ${response.status}`}`,
          );
        project = body;
        setProject(project);
      }
      return project;
    },
  });
}

/** Applies an operation to the current project; the server replies with the project after it. */
export function useProjectOp() {
  return useMutation({
    mutationFn: ({ id, op }: { id: string; op: ProjectOp }) =>
      unwrap(api.POST('/api/v1/projects/{id}/ops', { params: { path: { id } }, body: op })),
    onSuccess: setProject,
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
export function useSlicePlate() {
  return useMutation({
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

/** Where the G-code of a plate's latest slice downloads from. */
export function gcodeUrl(id: string, plate: number): string {
  return `${import.meta.env.BASE_URL}api/v1/projects/${encodeURIComponent(id)}/plates/${plate + 1}/gcode`;
}

/** Brings the queries up to date with a server event. */
export function applyProjectEvent(type: string, data: unknown): void {
  const d = (data ?? {}) as { id?: string; kind?: string; info?: { project?: string } };
  if (type === 'project.changed' && d.id !== undefined) {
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

/**
 * The toolpaths of a plate's latest slice (binary.md), when `result` says there is one. They can be
 * large, so they are dropped as soon as nothing shows them.
 */
export function useToolpaths(id: string | undefined, plate: number, result: SliceResult | undefined) {
  const sliced = id !== undefined && result?.state === 'done';
  return useQuery({
    // A new slice of the plate changes at least one of these.
    queryKey: ['toolpaths', id, plate, result?.revision, result?.toolpaths_size, result?.print_time],
    queryFn: async ({ signal }) => {
      const response = await fetch(
        `${import.meta.env.BASE_URL}api/v1/projects/${encodeURIComponent(id!)}/plates/${plate + 1}/toolpaths`,
        { signal },
      );
      if (!response.ok) throw new ApiError(response.status, undefined, `HTTP ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    },
    enabled: sliced,
    gcTime: 0,
    staleTime: Infinity,
  });
}
