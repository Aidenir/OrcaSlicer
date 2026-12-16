import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { create } from 'zustand';
import type { Project } from './projects';
import { queryClient } from './queryClient';

export interface Draft {
  key: string;
  group?: string;
  revision?: number;
  name: string;
  saved: number;
  plates: number;
  objects: number;
  file: Blob;
}

const draftsKey = ['recovery'];
// Server project numbers restart at 1. Never use one as a persistent storage key.
const keys = new Map<string, string>();
function draftKey(id: string) {
  const key = keys.get(id) ?? crypto.getRandomValues(new Uint32Array(4)).join('-');
  keys.set(id, key);
  return key;
}

async function transaction(change?: Draft | string): Promise<Draft[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('orca-recovery', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('drafts', { keyPath: 'key' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise<Draft[]>((resolve, reject) => {
      const tx = db.transaction('drafts', change ? 'readwrite' : 'readonly');
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore('drafts');
      if (typeof change === 'string') store.delete(change);
      else if (change) store.put(change);
      const all = store.getAll();
      let rows: Draft[] = [];
      all.onsuccess = () => {
        rows = (all.result as Draft[]).sort((a, b) => b.saved - a.saved);
        // Prune only in the same atomic transaction as a successful replacement.
        if (change) {
          const counts = new Map<string, number>();
          rows = rows.filter((row) => {
            const group = row.group ?? row.key;
            const count = counts.get(group) ?? 0;
            counts.set(group, count + 1);
            if (count < 3) return true;
            store.delete(row.key);
            return false;
          });
          for (const old of rows.splice(10)) store.delete(old.key);
        }
      };
      tx.oncomplete = () => resolve(rows);
    });
  } finally {
    db.close();
  }
}

export function useDrafts() {
  return useQuery({ queryKey: draftsKey, queryFn: () => transaction(), retry: false });
}

export async function updateDraft(change: Draft | string) {
  const rows = await transaction(change);
  for (const [id, key] of keys) {
    if (
      useSaveState.getState()[id] === 'Autosaved' &&
      !rows.some((row) => (row.group ?? row.key) === key && row.revision === pending.get(id)?.revision)
    )
      useSaveState.setState({ [id]: '' });
  }
  await queryClient.invalidateQueries({ queryKey: draftsKey });
}

type Status = 'Saving…' | 'Autosaved' | 'Save failed' | '';
export const useSaveState = create<Record<string, Status>>(() => ({}));
const pending = new Map<string, { revision: number; flush: () => void }>();

// A server restart can reuse a numeric ID even while this page stays open.
// Leave the previous archive intact and supersede any in-flight save.
export function resetAutosave(id: string) {
  pending.delete(id);
  keys.delete(id);
  useSaveState.setState({ [id]: '' });
}

export function schedule(project: Project) {
  const { id, revision, objects, plates } = project;
  const previous = pending.get(id);
  if (previous && revision < previous.revision) keys.delete(id);
  if (previous?.revision === revision) return;
  if (!objects.length) {
    resetAutosave(id);
    return;
  }
  const key = draftKey(id);
  const name = project.name === 'Untitled' ? objects[0]!.name : project.name;
  let started = false;
  async function save() {
    if (started || pending.get(id) !== entry) return;
    started = true;
    try {
      const response = await fetch(
        import.meta.env.BASE_URL + 'api/v1/projects/' + encodeURIComponent(id) + '/project.3mf',
        { cache: 'no-store' },
      );
      if (!response.ok) throw new Error(response.statusText);
      const file = await response.blob();
      if ((await file.slice(0, 4).text()) !== 'PK\x03\x04') throw new Error('Invalid 3MF');
      if (pending.get(id) !== entry) return;
      await updateDraft({
        key: key + '-' + revision,
        group: key,
        revision,
        name,
        saved: Date.now(),
        plates: plates.length,
        objects: objects.length,
        file,
      });
      if (pending.get(id) === entry) useSaveState.setState({ [id]: 'Autosaved' });
    } catch {
      if (pending.get(id) === entry) {
        useSaveState.setState({ [id]: 'Save failed' });
        pending.delete(id);
      }
    }
  }
  const entry = { revision, flush: () => void save() };
  pending.set(id, entry);
  useSaveState.setState({ [id]: 'Saving…' });
  window.setTimeout(entry.flush, 1800);
}

// Keep the timer alive when switching tabs or opening another project.
export function useAutosave(data: Project | undefined) {
  useEffect(() => {
    if (data) schedule(data);
  }, [data]);
  useEffect(() => {
    const flush = () => {
      if (document.hidden) for (const task of pending.values()) task.flush();
    };
    document.addEventListener('visibilitychange', flush);
    return () => document.removeEventListener('visibilitychange', flush);
  }, []);
}
