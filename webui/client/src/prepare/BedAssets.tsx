import { PluginAsset } from '../app/Extensions';
import { useMutation } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import { useEditConfig, usePresets } from '../api/presets';
import { useCurrentProject } from '../api/projects';
import { useT } from '../i18n/store';

export function BedAssets() {
  const { t } = useT();
  const state = usePresets().data;
  const edit = useEditConfig('printer');
  const upload = useMutation({
    mutationFn: async ({ key, file }: { key: string; file?: File }) => {
      const id = useCurrentProject.getState().id;
      const value = file
        ? (
            await unwrap(
              api.POST('/api/v1/presets/bed-assets/{asset}', {
                params: { path: { asset: file.name.split('.').pop()!.toLowerCase() } },
                headers: { 'Content-Type': 'application/octet-stream' },
                body: file.name,
                bodySerializer: () => file,
              }),
            )
          ).name
        : '';
      if (useCurrentProject.getState().id !== id)
        throw new Error(t('Project changed. Choose the file again.'));
      await edit.mutateAsync({ changes: [{ key, value }] });
    },
  });
  return (
    <details className="bed-assets">
      <summary>{t('Custom build plate')}</summary>
      <p>{t('Choose a texture or model up to 12 MiB. Save the printer preset to keep these files.')}</p>
      {(['texture', 'model'] as const).map((kind) => {
        const current = state?.bed[kind === 'texture' ? 'custom_texture' : 'custom_model'];
        const key = 'bed_custom_' + kind;
        return (
          <div key={kind}>
            <PluginAsset
              kind="PrinterAsset"
              accept={kind === 'model' ? /\.stl$/i : /\.(png|svg)$/i}
              pick={(file) => upload.mutate({ key, file })}
            />
            <label>
              {kind === 'model' ? t('Model (STL)') : t('Texture (PNG or SVG)')}
              <input
                type="file"
                accept={kind === 'model' ? '.stl' : '.svg,.png'}
                disabled={upload.isPending}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) upload.mutate({ key, file });
                  e.target.value = '';
                }}
              />
            </label>
            {current && (
              <button
                type="button"
                className="preset-dialog-button"
                disabled={upload.isPending}
                onClick={() => upload.mutate({ key })}
              >
                {t('Reset')}
              </button>
            )}
          </div>
        );
      })}
      {upload.error && <p role="alert">{upload.error.message}</p>}
    </details>
  );
}
