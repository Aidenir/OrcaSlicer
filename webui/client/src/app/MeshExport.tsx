import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { zipSync } from 'fflate';
import { api, unwrap } from '../api/client';
import type { Project } from '../api/projects';
import { useT } from '../i18n/store';
import { WindowTitle } from '../ui/WindowTitle';

export function MeshExport({ project, close }: { project: Project; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const { t } = useT();
  const choices = [
    { label: t('Export as one STL'), format: 'stl', split: false },
    { label: t('Export as STLs'), format: 'stl', split: true },
    { label: t('Export as one DRC'), format: 'drc', split: false },
    { label: t('Export as DRCs'), format: 'drc', split: true },
    { label: t('Export Generic 3MF'), format: '3mf', split: false },
  ] as const;
  const [index, select] = useState(0);
  const save = useMutation({
    retry: false,
    mutationFn: async () => {
      const { format, split } = choices[index]!;
      const download = (object?: number) =>
        unwrap(
          api.POST('/api/v1/projects/{id}/mesh-export', {
            params: { path: { id: project.id } },
            body: { format, revision: project.revision, object },
            parseAs: 'blob',
          }),
        );
      let file: Blob;
      if (split) {
        const entries: Record<string, Uint8Array> = {};
        let size = 0;
        for (const [i, obj] of project.objects.entries()) {
          const blob = await download(i);
          if ((size += blob.size) > 512 * 1024 * 1024) throw new Error('Export exceeds 512 MB.');
          const name = obj.name.replace(/[^\p{L}\p{N} _-]/gu, '_').slice(0, 80);
          entries[i + 1 + '-' + name + '.' + format] = new Uint8Array(await blob.arrayBuffer());
        }
        file = new Blob([new Uint8Array(zipSync(entries, { level: 0 }))], { type: 'application/zip' });
      } else file = await download();
      const link = document.createElement('a');
      link.download = project.name + (split ? '.zip' : '.' + format);
      link.href = URL.createObjectURL(file);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    },
    onSuccess: close,
  });
  return (
    <dialog
      ref={ref}
      className="printer-dialog"
      onClose={close}
      aria-label={t('Export')}
      onCancel={(e) => {
        if (save.isPending) e.preventDefault();
      }}
    >
      <WindowTitle
        title={t('Export')}
        onClose={() => {
          if (!save.isPending) close();
        }}
      />
      <section className="printer-dialog-body">
        <select
          aria-label={t('Export')}
          value={index}
          disabled={save.isPending}
          onChange={(e) => select(+e.target.value)}
        >
          {choices.map((item, i) => (
            <option key={i} value={i}>
              {item.label}
            </option>
          ))}
        </select>
        <p>{t('Geometry only. Project settings and modifiers are omitted.')}</p>
        {save.error && <p role="alert">{save.error.message}</p>}
      </section>
      <footer className="dialog-buttons">
        <button
          type="button"
          className="dialog-button dialog-button-ok"
          disabled={save.isPending}
          onClick={() => save.mutate()}
        >
          {t('Export')}
        </button>
      </footer>
    </dialog>
  );
}
