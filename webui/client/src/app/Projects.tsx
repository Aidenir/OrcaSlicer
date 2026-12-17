import { ImportLinkButton } from './ModelImport';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import {
  createProject,
  useOpenProjects,
  useCurrentProject,
  useProject,
  useProjectFile,
} from '../api/projects';
import { schedule, useSaveState, useDrafts, updateDraft, type Draft } from '../api/recovery';
import { useT } from '../i18n/store';
import { navigate } from './routes';
import { Install } from './Install';
import './projects.css';

export function Projects() {
  const { t } = useT();
  const current = useCurrentProject((s) => s.id);
  const project = useProject();
  const failed = useSaveState((s) => current && s[current] === 'Save failed');
  const drafts = useDrafts();
  const file = useProjectFile();
  const [confirm, setConfirm] = useState('');
  const live = useOpenProjects();
  const discard = useMutation({
    mutationFn: async (id: string) => {
      const response = await api.DELETE('/api/v1/projects/{id}', { params: { path: { id } } });
      if (!response.response.ok) throw new Error(t('Could not delete the project.'));
      useCurrentProject.getState().close(id);
      await live.refetch();
    },
  });
  const action = useMutation({
    mutationFn: async (item: string | Draft | null) => {
      if (typeof item === 'object' && item) {
        await file.mutateAsync(new File([item.file], item.name.replace(/\.3mf$/i, '') + '.3mf'));
      } else {
        const project = item
          ? await unwrap(api.GET('/api/v1/projects/{id}', { params: { path: { id: item } } }))
          : await createProject();
        useCurrentProject.getState().setId(project.id);
      }
      navigate('prepare');
    },
  });
  const remove = useMutation({ mutationFn: updateDraft, onSuccess: () => setConfirm('') });
  const error = action.error ?? remove.error ?? discard.error;
  return (
    <div className="projects">
      <section>
        <header>
          <h1>{t('Recent projects')}</h1>
          <ImportLinkButton />
          <button className="primary" disabled={action.isPending} onClick={() => action.mutate(null)}>
            {t('New project')}
          </button>
        </header>
        {error && <p role="alert">{error.message}</p>}
        <h2>{t('Open on server')}</h2>
        {live.isError && <p role="alert">{t('Cannot reach the server')}</p>}
        {live.data?.projects.length === 0 && <p>{t('No open projects')}</p>}
        {live.data?.projects
          .slice()
          .sort((a, b) => (b.saved_at ?? 0) - (a.saved_at ?? 0))
          .map((p) => (
            <article key={p.id}>
              <div>
                <strong>{p.name}</strong>
                <small>
                  #{p.id} · {t('Revision')} {p.revision}
                </small>
                {p.saved_at ? <small>{new Date(p.saved_at).toLocaleString()}</small> : null}
              </div>
              <button disabled={action.isPending} onClick={() => action.mutate(p.id)}>
                {p.id === current ? t('Continue') : t('Open')}
              </button>
              <button
                disabled={discard.isPending}
                className="danger"
                onClick={() => {
                  if (
                    window.confirm(
                      t('Permanently delete %s from the server? This closes it for everyone.', p.name),
                    )
                  )
                    discard.mutate(p.id);
                }}
              >
                {t('Delete')}
              </button>
            </article>
          ))}
        <h2>{t('Recovery copies')}</h2>
        <p>
          {t(
            'This browser keeps up to three revisions per project and ten copies in total. Restore opens a new project with the current printer and presets.',
          )}
        </p>
        {failed && project.data && (
          <div role="alert">
            <p>{t('Autosave failed. Check the connection and browser storage, or use Save Project.')}</p>
            <button onClick={() => schedule(project.data!)}>{t('Retry')}</button>
          </div>
        )}
        {drafts.isError && (
          <p role="alert">{t('Browser storage unavailable. Use Save Project to keep a copy.')}</p>
        )}
        {drafts.data?.length === 0 && <p>{t('No autosaves yet')}</p>}
        {drafts.data?.map((d) => (
          <article key={d.key}>
            <div>
              <strong>{d.name}</strong>
              <small>
                {d.revision !== undefined && t('Revision %s · ', String(d.revision))}
                {new Date(d.saved).toLocaleString()}
              </small>
              <small>
                {t('Objects')} {d.objects} · {t('Plates')} {d.plates} · {Math.ceil(d.file.size / 1024)} KB
              </small>
            </div>
            {confirm === d.key ? (
              <>
                <button onClick={() => setConfirm('')}>{t('Cancel')}</button>
                <button className="danger" disabled={remove.isPending} onClick={() => remove.mutate(d.key)}>
                  {t('Delete copy')}
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => {
                    const link = document.createElement('a');
                    link.href = URL.createObjectURL(d.file);
                    link.download =
                      d.name.replace(/\.3mf$/i, '') +
                      (d.revision !== undefined ? '-r' + d.revision : '') +
                      '.3mf';
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
                  }}
                >
                  {t('Download 3MF')}
                </button>
                <button disabled={action.isPending} onClick={() => action.mutate(d)}>
                  {t('Restore')}
                </button>
                <button aria-label={t('Remove') + ' ' + d.name} onClick={() => setConfirm(d.key)}>
                  ×
                </button>
              </>
            )}
          </article>
        ))}
        <Install />
      </section>
    </div>
  );
}
