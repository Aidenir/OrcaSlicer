import { api, unwrap } from './client';
import { createProject, importFile, useCurrentProject } from './projects';
import { queryClient } from './queryClient';
import type { operations } from './schema.gen';
import { MODEL_FILES } from '../prepare/addVolumeMenu';

type Operation = operations['modelLinks'];
type Request = Operation['requestBody']['content']['application/json'];
type Response = Operation['responses'][200]['content']['application/json'];
export type Site = Request['site'];
export type ModelFile = NonNullable<Response['files']>[number] & { local?: File };
export const sites = { makerworld: 'MakerWorld', thingiverse: 'Thingiverse', printables: 'Printables' };
export interface Source {
  site: Site;
  id: string;
  url: string;
  profile?: string;
}

export function modelLink(input: string): Source | undefined {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password) return;
  const host = url.hostname.replace(/^www\./, '');
  const path = url.pathname;
  const base = 'https://' + host;
  if (host === 'thingiverse.com') {
    const id = path.match(/^\/thing:(\d{1,16})(?:\/|$)/)?.[1];
    if (id) return { site: 'thingiverse', id, url: base + '/thing:' + id + '/files' };
  }
  if (host === 'printables.com' || host === 'makerworld.com') {
    const maker = host === 'makerworld.com';
    const match = path.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(models?)\/(\d{1,16})(?:[-/]|$)/i);
    if (!match || match[1] !== (maker ? 'models' : 'model')) return;
    const id = match[2]!;
    return {
      site: maker ? 'makerworld' : 'printables',
      id,
      url: base + path + (maker ? url.hash : ''),
      profile: maker ? url.hash.match(/^#profileId-(\d+)$/)?.[1] : undefined,
    };
  }
}

export function requestModels(body: Request, signal?: AbortSignal) {
  return unwrap(api.POST('/api/v1/model-links', { body, signal })) as Promise<Response>;
}

export const supported = (name: string) =>
  !/[\\/]/.test(name) &&
  !name.startsWith('.') &&
  !/\.gcode\.3mf$/i.test(name) &&
  MODEL_FILES.split(',').some((ext) => name.toLowerCase().endsWith(ext));

export async function modelData(
  source: Pick<Source, 'site' | 'id'>,
  file: ModelFile,
  session?: string,
  signal?: AbortSignal,
) {
  if (!supported(file.name)) throw new Error('Invalid value');
  const data =
    file.local ??
    (await unwrap(
      api.POST('/api/v1/model-links', {
        body: { action: 'download', site: source.site, id: source.id, file: file.id, session },
        parseAs: 'blob',
        signal,
      }),
    ));
  if (!(data instanceof Blob) || !data.size || data.size > 64 * 1024 * 1024) throw new Error('Invalid value');
  return data;
}

export async function importModels(
  source: Source,
  title: string,
  files: ModelFile[],
  session: string | undefined,
  progress: (name: string) => void,
) {
  if (!files.length || files.length > 100) throw new Error('Invalid value');
  // Resolve all selected downloads before making a project. A sign-in failure leaves no empty tab.
  const ready: File[] = [];
  let total = 0;
  for (const file of files) {
    progress(file.name);
    const data = await modelData(source, file, session);
    if ((total += data.size) > 256 * 1024 * 1024) throw new Error('Invalid value');
    ready.push(new File([data], file.name));
  }
  const name =
    Array.from(title.replace(/[\\/\r\n]/g, ' ').trim())
      .slice(0, 60)
      .join('') || sites[source.site] + ' ' + source.id;
  const { id } = await createProject(name);
  try {
    for (const file of ready) {
      progress(file.name);
      await importFile(id, file, file === ready[0] ? '' : '&settings=geometry');
    }
  } catch (error) {
    const reply = await api.DELETE('/api/v1/projects/{id}', { params: { path: { id } } });
    queryClient.removeQueries({ queryKey: ['project', id] });
    void queryClient.invalidateQueries({ queryKey: ['open-projects'] });
    if (!reply.response.ok) throw new Error('Could not delete the project.', { cause: error });
    throw error;
  }
  useCurrentProject.getState().setId(id);
}

export const eventName = 'orca:import-model-link';
export function openModelImport() {
  window.dispatchEvent(new Event(eventName));
}
