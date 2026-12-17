import { useEffect, useRef, useState } from 'react';
import type { ModelFile } from '../api/modelLinks';
import { useT } from '../i18n/store';
import type { PreviewQueue } from './previewQueue';

export function ModelPreview({
  queue,
  file,
  disabled,
}: {
  queue: PreviewQueue;
  file: ModelFile;
  disabled: boolean;
}) {
  const { t } = useT();
  const button = useRef<HTMLButtonElement>(null);
  const [requested, request] = useState(false);
  const [image, setImage] = useState(file.preview ?? '');
  const [expanded, expand] = useState(false);
  const [failed, fail] = useState(false);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (!file.local || disabled || requested || failed) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) request(true);
    });
    observer.observe(button.current!);
    return () => observer.disconnect();
  }, [file.local, disabled, requested, failed]);
  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    const { signal } = controller;
    queue.load(file, signal).then(
      (value) => {
        if (!signal.aborted) setImage(value);
      },
      () => {
        if (!signal.aborted) {
          setBlocked(!file.local && !queue.cached(file));
          fail(true);
          request(false);
        }
      },
    );
    return () => controller.abort();
  }, [requested, queue, file]);
  const caption = failed ? t('Unavailable') : requested && !image ? t('Loading') + '…' : t('Preview');
  return (
    <>
      <button
        ref={button}
        type="button"
        className="link-preview"
        aria-label={caption}
        title={file.name}
        aria-expanded={expanded}
        disabled={disabled || (requested && !image)}
        onClick={() => {
          if (image) expand(!expanded);
          else {
            setBlocked(false);
            fail(false);
            request(true);
          }
        }}
      >
        {image ? (
          <img
            src={image}
            loading="lazy"
            referrerPolicy="no-referrer"
            alt=""
            onError={() => {
              setImage('');
              expand(false);
              request(false);
              fail(!!file.local || image !== file.preview);
            }}
          />
        ) : (
          caption
        )}
      </button>
      {blocked && (
        <small className="link-source-help" role="status">
          {t('Sign in or download the files on the source site and choose them here.')}
        </small>
      )}
    </>
  );
}
