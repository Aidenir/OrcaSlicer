import { useEffect, useState } from 'react';
import { useT } from '../i18n/store';
import type { CameraRig } from './camera';

export function CameraButtons({ rig }: { rig: CameraRig }) {
  const { t } = useT();
  const [pan, setPan] = useState(false);
  useEffect(() => {
    rig.setTouchZoom(true);
    rig.setPanMode(pan);
    return () => {
      rig.setTouchZoom(false);
      rig.setPanMode(false);
    };
  }, [rig, pan]);
  return (
    <div className="mobile-camera">
      <button type="button" aria-label={t('Pan camera')} aria-pressed={pan} onClick={() => setPan(!pan)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4m12-8 4 4-4 4" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={t('Reset view')}
        onClick={() => {
          setPan(false);
          rig.fit();
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6" />
        </svg>
      </button>
    </div>
  );
}
