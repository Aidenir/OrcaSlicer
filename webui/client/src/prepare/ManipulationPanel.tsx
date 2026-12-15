import { useState } from 'react';
import type { ModelObject, ProjectOp } from '../api/projects';
import { useT } from '../i18n/store';
import { rotateRelative, vec3, round, type Vec3 } from './rotation';
import type { Gizmo } from './sceneView';

/**
 * GizmoObjectManipulation's windows under the Move, Rotate and Scale gizmos ("Object operations"), for
 * the first instance of one selected object, in world coordinates.
 */
export function ManipulationPanel({
  gizmo,
  object,
  index,
  plate,
  canDrop,
  canCenter,
  busy,
  run,
  onDone,
}: {
  gizmo: Extract<Gizmo, 'move' | 'rotate' | 'scale'>;
  object: ModelObject;
  index: number;
  plate: number;
  canDrop: boolean;
  canCenter: boolean;
  busy: boolean;
  run(op: ProjectOp): void;
  onDone(): void;
}) {
  const { t } = useT();
  const instance = object.instances[0];
  // The rotation when the tool opened, which "Relative"'s reset goes back to.
  const [opened] = useState(() => vec3(instance?.rotation ?? [0, 0, 0]));
  const [uniform, setUniform] = useState(true);
  if (!instance) return null;

  const transform = (fields: { position?: Vec3; rotation?: Vec3; scale?: Vec3 }) =>
    run({ op: 'instance.transform', object: index, instance: 0, ...fields });
  const rotation = vec3(instance.rotation);
  const scale = vec3(instance.scale);
  const size = vec3(object.size).map((s, i) => s * scale[i]!) as Vec3;

  // A new scale along one axis: with "Uniform scale", every axis by the same factor.
  const rescale = (axis: number, factor: number) => {
    if (!(factor > 0) || !Number.isFinite(factor)) return;
    transform({ scale: scale.map((s, i) => (uniform || i === axis ? s * factor : s)) as Vec3 });
  };

  return (
    <div className="manipulation-panel" role="group" aria-label={t('Object operations')}>
      <div className="manipulation-axes" aria-hidden="true">
        <span />
        <span className="axis-x">X</span>
        <span className="axis-y">Y</span>
        <span className="axis-z">Z</span>
        <span />
      </div>
      {gizmo === 'move' && (
        <Row
          label={t('Position')}
          values={vec3(instance.offset)}
          unit="mm"
          onChange={(axis, v) => {
            const position = vec3(instance.offset);
            position[axis] = v;
            transform({ position });
          }}
        />
      )}
      {gizmo === 'rotate' && (
        <>
          <Row
            label={t('Relative')}
            values={[0, 0, 0]}
            transient
            unit="°"
            onChange={(axis, v) => {
              const relative: Vec3 = [0, 0, 0];
              relative[axis] = v;
              if (v !== 0) transform({ rotation: rotateRelative(rotation, relative) });
            }}
            reset={
              rotation.some((r, i) => Math.abs(r - opened[i]!) > 1e-3)
                ? {
                    label: t('Reset current rotation to the value when open the rotation tool.'),
                    onReset: () => transform({ rotation: opened }),
                  }
                : undefined
            }
          />
          <Row
            label={t('Absolute')}
            values={rotation}
            unit="°"
            onChange={(axis, v) => {
              const next = [...rotation] as Vec3;
              next[axis] = v;
              transform({ rotation: next });
            }}
            reset={
              rotation.some((r) => Math.abs(r) > 1e-3)
                ? {
                    label: t('Reset current rotation to real zeros.'),
                    onReset: () => transform({ rotation: [0, 0, 0] }),
                  }
                : undefined
            }
          />
        </>
      )}
      {gizmo === 'scale' && (
        <>
          <Row
            label={t('Scale ratios')}
            values={scale.map((s) => s * 100) as Vec3}
            unit="%"
            onChange={(axis, v) => rescale(axis, v / 100 / scale[axis]!)}
          />
          <Row
            label={t('Size')}
            values={size}
            unit="mm"
            onChange={(axis, v) => rescale(axis, v / size[axis]!)}
          />
          <label className="manipulation-check">
            <input type="checkbox" checked={uniform} onChange={(e) => setUniform(e.target.checked)} />
            {t('Uniform scale')}
          </label>
        </>
      )}
      <div className="manipulation-buttons">
        {gizmo === 'move' && (
          <>
            <button
              type="button"
              title={t('Move the selection along Z so that its lowest point touches the bed.')}
              disabled={busy || !canDrop}
              onClick={() => run({ op: 'object.drop', objects: [index] })}
            >
              {t('Drop')}
            </button>
            <button
              type="button"
              title={t(
                'Move the selection in X and Y to the center of the current plate, even if it is on another plate.',
              )}
              disabled={busy || !canCenter}
              onClick={() => run({ op: 'object.center', objects: [index], plate })}
            >
              {t('Center')}
            </button>
          </>
        )}
        <button type="button" className="manipulation-done" onClick={onDone}>
          {t('Done')}
        </button>
      </div>
    </div>
  );
}

/** A caption and three fields, X, Y and Z, each sent when it is left or Enter is pressed. */
function Row({
  label,
  values,
  unit,
  onChange,
  reset,
  transient,
}: {
  label: string;
  values: Vec3;
  unit: string;
  /** The fields go back to their values once sent (the relative rotation). */
  transient?: boolean;
  onChange(axis: number, value: number): void;
  reset?: { label: string; onReset(): void };
}) {
  return (
    <div className="manipulation-row">
      <span className="manipulation-caption">{label}</span>
      {values.map((v, axis) => (
        <Field
          key={axis}
          label={`${label} ${'XYZ'[axis]}`}
          value={v}
          transient={transient}
          onCommit={(next) => onChange(axis, next)}
        />
      ))}
      <span className="manipulation-unit">{unit}</span>
      {reset ? (
        <button
          type="button"
          className="manipulation-reset"
          title={reset.label}
          aria-label={reset.label}
          onClick={reset.onReset}
        >
          ↺
        </button>
      ) : (
        <span className="manipulation-reset" aria-hidden="true" />
      )}
    </div>
  );
}

function Field({
  label,
  value,
  transient,
  onCommit,
}: {
  label: string;
  value: number;
  transient?: boolean;
  onCommit(v: number): void;
}) {
  const shown = round(value, 2).toFixed(2);
  const [text, setText] = useState(shown);
  // A new value from the server replaces what is shown.
  const [was, setWas] = useState(shown);
  if (was !== shown) {
    setWas(shown);
    setText(shown);
  }
  const commit = () => {
    const next = Number(text.replace(',', '.'));
    if (text.trim() === '' || !Number.isFinite(next)) setText(shown);
    else if (next !== round(value, 2)) {
      onCommit(next);
      if (transient) setText(shown);
    }
  };
  return (
    <input
      className="manipulation-field"
      aria-label={label}
      inputMode="decimal"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') {
          setText(shown);
          e.currentTarget.blur();
        }
        e.stopPropagation();
      }}
    />
  );
}
