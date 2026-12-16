import { useEffect, useRef } from 'react';
import { useIsMutating, useMutation } from '@tanstack/react-query';
import { createProject, saveProject, useCurrentProject, useOpenProjects, useProject } from '../api/projects';
import { useT } from '../i18n/store';
import { navigate } from './routes';

export function ProjectTabs() {
  const { t } = useT();
  const { id, tabs, setId, close } = useCurrentProject();
  const { data: project } = useProject();
  const list = useOpenProjects();
  const active = useRef<HTMLButtonElement>(null);
  const busy = useIsMutating() > 0;
  const projects = list.data?.projects ?? [];
  const current = projects.find((p) => p.id === id);
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [id]);
  const action = useMutation({
    mutationFn: async ({
      kind,
      target = id,
    }: {
      kind: 'new' | 'rename' | 'close' | 'save';
      target?: string;
    }) => {
      if (kind === 'new') {
        const next = await createProject();
        setId(next.id);
        navigate('prepare');
        return;
      }
      if (!target) return;
      if (kind === 'rename') {
        const next = window
          .prompt(t('Rename project'), projects.find((p) => p.id === target)?.name ?? project?.name)
          ?.trim();
        if (next) await saveProject(target, next);
      } else {
        await saveProject(target);
        if (kind === 'close') {
          close(target);
          if (!useCurrentProject.getState().id) navigate('project');
        }
      }
    },
  });
  if (!id) return null;
  return (
    <div className="workspace-bar">
      <div role="group" aria-label={t('Project tabs')} className="project-tabs">
        {tabs.map((key) => {
          const info = projects.find((p) => p.id === key);
          const name = key === id ? (project?.name ?? info?.name) : info?.name;
          if (!name && key !== id) return null;
          const title = name ?? t('Untitled');
          return (
            <div key={key} className="project-tab" data-active={id === key}>
              <button
                ref={id === key ? active : undefined}
                disabled={busy}
                title={title}
                aria-pressed={id === key}
                onClick={() => {
                  if (key !== id) {
                    setId(key);
                    navigate('prepare');
                  }
                }}
                onDoubleClick={() => action.mutate({ kind: 'rename', target: key })}
              >
                {title}
              </button>
              <button
                disabled={busy}
                aria-label={t('Close %s', title)}
                title={t('Save and close tab')}
                onClick={() => action.mutate({ kind: 'close', target: key })}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      <button
        disabled={busy}
        aria-label={t('New project')}
        title={t('New project')}
        onClick={() => action.mutate({ kind: 'new' })}
      >
        ＋
      </button>
      <button disabled={busy} onClick={() => action.mutate({ kind: 'rename' })}>
        {t('Rename project')}
      </button>
      <button disabled={busy} onClick={() => action.mutate({ kind: 'save' })}>
        {t('Save to server')}
      </button>
      {action.error || current?.save_failed ? (
        <span role="alert">{action.error?.message ?? t('Server save failed')}</span>
      ) : (
        current?.saved !== undefined && <small>{current.saved ? t('Saved') : t('Saving…')}</small>
      )}
    </div>
  );
}
