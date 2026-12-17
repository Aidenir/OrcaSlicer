import { useEffect, useRef, useState } from 'react';
import { Matrix4 } from 'three';
import { useT } from '../i18n/store';
import { directions, type CameraRig, type Direction } from '../scene/camera';
import { useShortcuts } from '../app/preferences';

const faces = [
  ['front', 'Front', 'rotateY(0deg)'],
  ['rear', 'Rear', 'rotateY(180deg)'],
  ['left', 'Left', 'rotateY(-90deg)'],
  ['right', 'Right', 'rotateY(90deg)'],
  ['top', 'Top', 'rotateX(90deg)'],
  ['bottom', 'Bottom', 'rotateX(-90deg)'],
] as const;

export function ViewCube({ rig }: { rig: CameraRig }) {
  const { t } = useT();
  const keys = useShortcuts();
  const cube = useRef<HTMLDivElement>(null);
  const [ortho, setOrtho] = useState(rig.orthographic);
  useEffect(() => {
    // Map CSS's downward Y and front-facing Z to the slicer's Z-up world.
    const flip = new Matrix4().makeScale(1, -1, 1);
    const basis = new Matrix4().makeRotationX(Math.PI / 2).multiply(flip);
    const update = () => {
      const m = new Matrix4()
        .makeRotationFromQuaternion(rig.camera.quaternion)
        .transpose()
        .premultiply(flip)
        .multiply(basis);
      if (cube.current) cube.current.style.transform = 'matrix3d(' + m.elements.join(',') + ')';
    };
    const shortcut = (e: KeyboardEvent) => {
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        e.shiftKey ||
        e.defaultPrevented ||
        (e.target as HTMLElement)?.closest('input,textarea,select,dialog,[contenteditable],[role="menu"]')
      )
        return;
      for (const name of Object.keys(directions) as Direction[]) {
        if (keys[`view_${name}`] === 'Ctrl+' + e.key.toUpperCase()) {
          e.preventDefault();
          rig.orient(name);
        }
      }
    };
    update();
    rig.controls.addEventListener('change', update);
    window.addEventListener('keydown', shortcut);
    return () => {
      rig.controls.removeEventListener('change', update);
      window.removeEventListener('keydown', shortcut);
    };
  }, [rig, keys]);
  return (
    <div className="camera-tools" role="group" aria-label={t('View')}>
      <div ref={cube} className="view-cube">
        {faces.map(([id, label, rotation]) => (
          <button
            type="button"
            key={id}
            tabIndex={-1}
            title={t(label)}
            style={{ transform: rotation + ' translateZ(24px)' }}
            onClick={() => rig.orient(id)}
          >
            {t(label)}
          </button>
        ))}
      </div>
      <select
        aria-label={t('Camera view')}
        value=""
        onChange={(e) => rig.orient(e.target.value as Direction)}
      >
        <option disabled value="">
          {t('View')}
        </option>
        <option value="default">{t('Default')}</option>
        {faces.map(([id, label]) => (
          <option key={id} value={id}>
            {t(label)}
          </option>
        ))}
      </select>
      <button
        type="button"
        aria-pressed={ortho}
        aria-label={t('Orthographic')}
        onClick={() => {
          rig.setOrthographic(!ortho);
          setOrtho(!ortho);
        }}
      >
        {ortho ? t('Orthographic') : t('Perspective')}
      </button>
    </div>
  );
}
