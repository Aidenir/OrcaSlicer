import { PluginAsset } from '../app/Extensions';
import { useEffect, useEffectEvent, useState, useMemo } from 'react';
import { useCurrentProject } from '../api/projects';
import { cutFrame } from './cutFrame';
import { Vector3 } from 'three';
import type { ModelObject, ProjectOp } from '../api/projects';
import type { components } from '../api/schema.gen';
import { useT } from '../i18n/store';
import { circleCenter, editScene, type Hit, type SelectFaces } from './editScene';
import type { PaintPatch } from './paintOverlay';
import type { SceneView } from './sceneView';
import type { EditTool } from './editTools';
import './edit.css';

const emptyPaint: number[][] = [];
type Edit = components['schemas']['AdvancedEditOp'];
type Channel = NonNullable<Edit['channel']>;
type Props = {
  view: SceneView;
  active: EditTool;
  model: ModelObject;
  index: number;
  revision: number;
  colors: readonly string[];
  filaments: readonly string[];
  busy: boolean;
  error?: string;
  close: () => void;
  apply: (op: ProjectOp) => void;
};
const bundledFonts = [
  'HarmonyOS Sans',
  'HarmonyOS Sans Bold',
  'Nanum Gothic',
  'Nanum Gothic Bold',
  'Sarabun Medium',
  'Sarabun SemiBold',
] as const;

export function EditPanel(props: Props) {
  const { t } = useT();
  const [volume, setVolume] = useState(() => props.model.volumes.findIndex((v) => v.type === 'part'));
  return (
    <section className="edit-panel" aria-label={t(props.active.name)}>
      <header>
        <strong>{t(props.active.name)}</strong>
        {props.model.volumes.filter((v) => v.type === 'part').length > 1 && (
          <select aria-label={t('Part')} value={volume} onChange={(e) => setVolume(+e.target.value)}>
            {props.model.volumes.map(
              (v, i) =>
                v.type === 'part' && (
                  <option key={i} value={i}>
                    {v.name || props.model.name}
                  </option>
                ),
            )}
          </select>
        )}
      </header>
      <Workspace key={volume} {...props} volume={volume} />
    </section>
  );
}

function Workspace({
  model,
  index,
  revision,
  colors,
  filaments,
  busy,
  error,
  close,
  apply,
  active,
  view,
  volume,
}: Props & { volume: number }) {
  const { t } = useT();
  const tool = active.tool;
  const channel: Channel = active.tool === 'Paint' ? active.channel : 'support';
  const [surface, setSurface] = useState(false);
  const [mate, setMate] = useState(false);
  const [fixedHit, setFixedHit] = useState<Hit>();
  const [choosingFixed, setChoosingFixed] = useState(false);
  const multipart = model.volumes.length > 1;
  const isolate = mate || tool === 'Paint' || (tool === 'Cut' && !multipart);
  const [connectors, setConnectors] = useState(false);
  const [scene, setScene] = useState<Awaited<ReturnType<typeof editScene>>>();
  const [failure, setFailure] = useState('');
  const part = model.volumes[volume]!;
  const box = model.instances[0]!.bbox;
  const height = box.max[2]! - box.min[2]!;
  const [axis, setAxis] = useState(2);
  const [snap, setSnap] = useState(false);
  const [tilt, setTilt] = useState(0);
  const [azimuth, setAzimuth] = useState(0);
  const frame = useMemo(() => cutFrame(axis, tilt, azimuth, box), [axis, tilt, azimuth, box]);
  const cutSpan = frame.span;
  const [z, setZ] = useState(Number((height / 2).toFixed(2)));
  const [radius, setRadius] = useState(2);
  const [depth, setDepth] = useState(3);
  const [loose, setLoose] = useState(false);
  const [pins, setPins] = useState<NonNullable<Edit['pins']>>([]);
  const [ears, setEars] = useState(model.ears ?? []);
  const [profile, setProfile] = useState<number[][]>(() => {
    const p = model.profile ?? [];
    return Array.from({ length: Math.max(0, p.length / 2 - 2) }, (_, i) => [p[4 + i * 2]!, p[5 + i * 2]!]);
  });
  const baseColor =
    tool === 'Paint' ? '#90adc0' : (colors[Math.max(0, part.extruder - 1)] ?? colors[0] ?? '#f2754e');
  const [state, setState] = useState(1);
  const [paintTool, setPaintTool] = useState(0);
  const fill = paintTool !== 0;
  const [angle, setAngle] = useState(30);
  const [areaLimit, setAreaLimit] = useState(5);
  const [planeDistance, setPlaneDistance] = useState<number>();
  const [keep, setKeep] = useState<NonNullable<Edit['keep']>>('both');
  const [orientation, setOrientation] = useState<NonNullable<Edit['orientation']>>('auto');
  const [replace, setReplace] = useState(-1);
  const [groove, setGroove] = useState(false);
  const [grooveWidth, setGrooveWidth] = useState(8);
  const [grooveDepth, setGrooveDepth] = useState(2);
  const [flank, setFlank] = useState(60);
  const [widthTolerance, setWidthTolerance] = useState(0.1);
  const [depthTolerance, setDepthTolerance] = useState(0.1);
  const [square, setSquare] = useState(false);
  const [clearance, setClearance] = useState(0.15);
  const [recess, setRecess] = useState(0.2);
  const [layerMode, setLayerMode] = useState<'layers' | 'adaptive' | 'smooth'>('layers');
  const [quality, setQuality] = useState(0.5);
  const [smoothing, setSmoothing] = useState(5);
  const [keepMin, setKeepMin] = useState(false);
  const [installed, setInstalled] = useState<string[]>([]);
  useEffect(() => {
    if (tool !== 'Emboss') return;
    const controller = new AbortController();
    void fetch(import.meta.env.BASE_URL + 'api/v1/fonts', { signal: controller.signal })
      .then(async (r) => {
        if (r.ok) setInstalled(await r.json());
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [tool]);
  const fonts = [...bundledFonts, ...installed];
  const [font, setFont] = useState<NonNullable<Edit['font']>>('HarmonyOS Sans');
  const [rotation, setRotation] = useState(0);
  const [precise, setPrecise] = useState(true);
  const [changes, setChanges] = useState<{ row: number[]; affected: number[] }[]>([]);
  const edited = new Set(changes.flatMap((c) => c.affected)).size;
  const [points, setPoints] = useState<Vector3[]>([]);
  const [anchor, setAnchor] = useState<Hit>();
  const [text, setText] = useState('Orca');
  const [svg, setSvg] = useState('');
  const [useSvg, setUseSvg] = useState(false);
  const [size, setSize] = useState(6);
  const [relief, setRelief] = useState(1);
  const [engrave, setEngrave] = useState(false);
  const [mode, setMode] = useState<'simplify' | 'repair' | 'union' | 'subtract' | 'intersect'>('simplify');
  const [target, setTarget] = useState(4);
  const [side, setSide] = useState<-1 | 0 | 1>(1);
  const [gap, setGap] = useState(0);
  const [resolution, setResolution] = useState(0.5);
  type Raster = { width: number; height: number; pixels: number[]; preview: string };
  const emptyLayer = {
    image: undefined as Raster | undefined,
    depth: 1,
    size: 6,
    rotation: 0,
    invert: false,
    visible: true,
  };
  const [stack, setStack] = useState([emptyLayer]);
  const [activeLayer, selectLayer] = useState(0);
  const layer = stack[activeLayer]!;
  const texture = layer.image;
  const updateLayer = (patch: Partial<typeof layer>) =>
    setStack((old) => old.map((v, i) => (i === activeLayer ? { ...v, ...patch } : v)));
  const textures = useMemo(
    () =>
      stack.flatMap(({ image, visible, ...settings }) =>
        visible && image
          ? [{ width: image.width, height: image.height, pixels: image.pixels, ...settings }]
          : [],
      ),
    [stack],
  );
  const [reading, setReading] = useState(false);
  const [other, setOther] = useState(volume === 0 ? 1 : 0);
  const options = model.volumes
    .map((part, i) => ({ part, i }))
    .filter(({ part, i }) => i !== volume && part.type === 'part');
  const fixed = options.find((o) => o.i === other) ?? options[0];
  const editingVolume = mate && choosingFixed && fixed ? fixed.i : volume;
  const painted = part.painting?.[channel] ?? emptyPaint;
  function faceStates() {
    const states = new Map<number, number>();
    // A subdivided face has no single color. Treat it as a boundary until explicitly repainted.
    for (const row of painted) states.set(row[0]!, row.length === 2 ? row[1]! : -1 - row[0]!);
    for (const { row, affected } of changes)
      for (const face of affected) states.set(face, row.length === 2 ? row[1]! : -1 - face);
    return states;
  }
  const pick = useEffectEvent((hit: Hit, select: SelectFaces) => {
    const { x, y } = hit.point;
    if (tool === 'Measure') {
      setPlaneDistance(
        points.length === 1 && hit.normal
          ? Math.abs(points[0]!.clone().sub(hit.point).dot(hit.normal))
          : undefined,
      );
      setPoints((old) => (old.length === 3 ? [hit.point] : [...old, hit.point]));
    }
    if (tool === 'Emboss') setAnchor(hit);
    if (mate) {
      if (choosingFixed) setFixedHit(hit);
      else setAnchor(hit);
    }
    if (tool === 'Cut' && connectors)
      setPins((old) => [...old, [hit.point.dot(frame.u), hit.point.dot(frame.v), radius, depth, loose]]);
    if (tool === 'Brim ears') setEars((old) => [...old, [x, y, radius]]);
    if (tool === 'Paint') {
      const states = paintTool >= 3 ? faceStates() : undefined;
      const selected = select(
        radius,
        fill,
        paintTool === 2 ? angle : states ? 180 : undefined,
        states,
        paintTool === 4 ? areaLimit : undefined,
      );
      if (!fill && precise) {
        setChanges((old) => [
          ...old,
          { row: [hit.face, state, x, y, hit.point.z, radius], affected: selected },
        ]);
      } else {
        setChanges((old) => [...old, ...selected.map((face) => ({ row: [face, state], affected: [face] }))]);
      }
    }
  });
  useEffect(() => {
    const abort = new AbortController();
    editScene(view, index, isolate, baseColor, model, editingVolume, abort.signal, (hit, select) =>
      pick(hit, select),
    )
      .then((view) => {
        if (!view || abort.signal.aborted) return;
        setScene(view);
        setTarget(Math.max(4, Math.floor(view.faces / 2)));
      })
      .catch((e: Error) => setFailure(e.message));
    return () => abort.abort();
  }, [view, index, isolate, baseColor, model, editingVolume]);
  useEffect(() => {
    if (!scene) return;
    const palette = new Map<number, string>();
    const patches = new Map<number, PaintPatch[]>();
    if (tool === 'Paint') {
      const pigment = (state: number) =>
        !state
          ? '#90adc0'
          : channel === 'material'
            ? (colors[state - 1] ?? '#68c2ee')
            : state === 1
              ? '#18ce8f'
              : '#fc6255';
      function add(face: number, patch: PaintPatch) {
        const list = patches.get(face);
        if (list) list.push(patch);
        else patches.set(face, [patch]);
      }
      for (const row of painted) {
        const face = row[0]!,
          color = pigment(row[1]!);
        if (row.length === 11) add(face, { color, vertices: row.slice(2) });
        else palette.set(face, color);
      }
      for (const { row, affected } of changes) {
        const color = pigment(row[1]!);
        if (row.length === 6) {
          const sphere = row.slice(2);
          for (const face of affected) add(face, { color, sphere });
        } else {
          patches.delete(row[0]!);
          palette.set(row[0]!, color);
        }
      }
    }
    const markers =
      tool === 'Measure'
        ? points
        : mate
          ? (choosingFixed ? fixedHit : anchor)
            ? [(choosingFixed ? fixedHit : anchor)!.point]
            : []
          : tool === 'Emboss' && anchor
            ? [anchor.point]
            : tool === 'Cut'
              ? pins.map((p) =>
                  frame.normal
                    .clone()
                    .multiplyScalar(frame.min + z)
                    .addScaledVector(frame.u, Number(p[0]))
                    .addScaledVector(frame.v, Number(p[1])),
                )
              : tool === 'Brim ears'
                ? ears.map((p) => new Vector3(p[0], p[1], 0))
                : [];
    scene.preview({
      markers,
      radii:
        tool === 'Cut' ? pins.map((p) => Number(p[2])) : tool === 'Brim ears' ? ears.map((p) => p[2]!) : [],
      snap: tool === 'Measure' && snap,
      frame,
      colors: palette,
      patches,
      plane: tool === 'Cut' ? z : undefined,
      movePlane: tool === 'Cut' && !connectors ? setZ : undefined,
      connect: tool === 'Measure',
      brush: tool === 'Paint' && !fill,
      interactive: !['Texture', 'Mesh', 'Layer height'].includes(tool) && (tool !== 'Assembly' || mate),
    });
  }, [
    scene,
    changes,
    channel,
    colors,
    painted,
    tool,
    points,
    pins,
    ears,
    z,
    frame,
    mate,
    fixedHit,
    choosingFixed,
    anchor,
    fill,
    axis,
    snap,
    connectors,
  ]);
  const project = useCurrentProject((s) => s.id);
  const [live, setLive] = useState(true);
  const [previewStatus, setPreviewStatus] = useState('');
  useEffect(() => {
    if (tool !== 'Texture' || !scene || !project) return;
    if (!textures.length || !live) {
      scene.texture();
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      setPreviewStatus('Building preview…');
      try {
        const response = await fetch(
          import.meta.env.BASE_URL + 'api/v1/projects/' + encodeURIComponent(project) + '/texture-preview',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: abort.signal,
            body: JSON.stringify({
              action: 'displace',
              op: 'object.edit',
              object: index,
              volume,
              revision,
              textures,
              resolution,
            }),
          },
        );
        if (!response.ok) throw new Error();
        const data = await response.arrayBuffer();
        if (!abort.signal.aborted) {
          scene.texture(data);
          setPreviewStatus('Preview ready');
        }
      } catch {
        if (!abort.signal.aborted) {
          scene.texture();
          setPreviewStatus('Preview unavailable');
        }
      }
    }, 450);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [tool, scene, project, textures, live, index, volume, revision, resolution]);
  const field = (
    label: string,
    value: number,
    set: (n: number) => void,
    min = 0.1,
    max = 500,
    step = 0.1,
  ) => (
    <label>
      {t(label)}
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        step={label === 'Cut height (mm)' ? 'any' : step}
        onChange={(e) => set(+e.target.value)}
      />
    </label>
  );
  const reset = (label: string, action: () => void) => (
    <button type="button" className="dialog-button" onClick={action}>
      {t(label)}
    </button>
  );
  const base = { op: 'object.edit' as const, object: index, volume, revision };
  let edit: Edit | undefined;
  let valid = true;
  let panel;
  const dims = scene?.bounds.getSize(new Vector3());
  const maxLayer = profile.reduce((max, row) => Math.max(max, row[1]!), 0.32);
  const [a, b, c] = points;
  const center = a && b && c ? circleCenter(a, b, c) : undefined;
  switch (tool) {
    case 'Measure':
      panel = (
        <>
          <p>
            {t(
              'Pick two points for distance or three for an angle and a circle center. Snap to rim vertices to measure a bore.',
            )}
          </p>
          <label>
            {t('Snap to nearest vertex')}
            <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
          </label>
          <strong>{t('Dimensions')} · mm</strong>
          <output>
            {dims
              ?.toArray()
              .map((n) => n.toFixed(2))
              .join(' × ')}
          </output>
          {a && b && (
            <>
              <strong>{t('Distance')}</strong>
              <output>{a.distanceTo(b).toFixed(3)} mm</output>
              <span>Δ X / Y / Z</span>
              <output>
                {b
                  .clone()
                  .sub(a)
                  .toArray()
                  .map((n) => n.toFixed(2))
                  .join(' / ')}
              </output>
            </>
          )}
          {a && b && c && (
            <output>{((a.clone().sub(b).angleTo(c.clone().sub(b)) * 180) / Math.PI).toFixed(2)}°</output>
          )}
          {a && b && !c && planeDistance !== undefined && (
            <>
              <strong>{t('First point to second face plane')}</strong>
              <output>{planeDistance.toFixed(3)} mm</output>
            </>
          )}
          {a && center && (
            <>
              <strong>{t('Circle diameter')}</strong>
              <output>{(2 * center.distanceTo(a)).toFixed(3)} mm</output>
              <strong>{t('Circle center')}</strong>
              <output>
                {center
                  .toArray()
                  .map((n) => n.toFixed(3))
                  .join(' / ')}{' '}
                mm
              </output>
              {reset('Use center as first point', () => setPoints([center]))}
            </>
          )}
          {reset('Reset', () => setPoints([]))}
        </>
      );
      break;
    case 'Cut':
      edit = {
        ...base,
        action: 'cut',
        height: z,
        pins,
        axis,
        keep,
        orientation,
        ...(groove
          ? {
              groove: {
                width: grooveWidth,
                depth: grooveDepth,
                angle: flank,
                width_tolerance: widthTolerance,
                depth_tolerance: depthTolerance,
              },
            }
          : { square, clearance, recess }),
        ...(tilt || azimuth ? { tilt, azimuth } : {}),
      };
      valid = model.instances.length === 1 && model.volumes.every((v) => v.type === 'part' && !v.lettering);
      panel = valid ? (
        <>
          <label>
            {t('Cut axis')}
            <select
              value={axis}
              onChange={(e) => {
                const i = +e.target.value;
                setAxis(i);
                setTilt(0);
                setAzimuth(0);
                setPins([]);
                setZ(Number(((box.max[i]! - box.min[i]!) / 2).toFixed(2)));
              }}
            >
              {['X', 'Y', 'Z'].map((a, i) => (
                <option key={i} value={i}>
                  {a}
                </option>
              ))}
            </select>
          </label>
          {field(
            'Tilt (°)',
            tilt,
            (n) => {
              setTilt(n);
              setPins([]);
              setZ(cutFrame(axis, n, azimuth, box).span / 2);
            },
            -90,
            90,
            1,
          )}
          {field(
            'Azimuth (°)',
            azimuth,
            (n) => {
              setAzimuth(n);
              setPins([]);
              setZ(cutFrame(axis, tilt, n, box).span / 2);
            },
            -180,
            180,
            1,
          )}
          <div className="cut-height">
            <button
              type="button"
              className="dialog-button"
              aria-label={t('Lower cut plane by 0.1 mm')}
              disabled={z <= 0.01}
              onClick={() => setZ(Math.max(0.01, +(z - 0.1).toFixed(2)))}
            >
              −
            </button>
            {field('Cut height (mm)', z, setZ, 0.01, cutSpan - 0.01, 0.01)}
            <button
              type="button"
              className="dialog-button"
              aria-label={t('Raise cut plane by 0.1 mm')}
              disabled={z >= cutSpan - 0.01}
              onClick={() => setZ(Math.min(cutSpan - 0.01, +(z + 0.1).toFixed(2)))}
            >
              +
            </button>
          </div>
          <input
            aria-label={t('Cut plane')}
            type="range"
            min={0.01}
            max={cutSpan - 0.01}
            step={0.01}
            value={z}
            onChange={(e) => setZ(+e.target.value)}
          />
          <label>
            {t('Keep')}
            <select value={keep} onChange={(e) => setKeep(e.target.value as typeof keep)}>
              <option value="both">{t('Both parts')}</option>
              <option value="upper">{t('Upper part')}</option>
              <option value="lower">{t('Lower part')}</option>
            </select>
          </label>
          <label>
            {t('Orientation')}
            <select
              value={orientation}
              onChange={(e) => setOrientation(e.target.value as typeof orientation)}
            >
              <option value="auto">{t('Automatic')}</option>
              <option value="original">{t('Keep orientation')}</option>
              <option value="face">{t('Place cut faces down')}</option>
            </select>
          </label>
          {multipart && <p>{t('The plane cuts all parts. Place connectors inside the selected part.')}</p>}
          <label>
            {t('Cut mode')}
            <select
              value={+groove}
              onChange={(e) => {
                setGroove(!!+e.target.value);
                setPins([]);
                setConnectors(false);
              }}
            >
              <option value={0}>{t('Planar')}</option>
              <option value={1}>{t('Dovetail')}</option>
            </select>
          </label>
          {groove && (
            <>
              {field('Width (mm)', grooveWidth, setGrooveWidth, 0.5)}
              {field('Depth (mm)', grooveDepth, setGrooveDepth, 0.25, 100, 0.05)}
              {field('Flank angle (°)', flank, setFlank, 15, 90, 1)}
              {field('Width tolerance (mm)', widthTolerance, setWidthTolerance, 0, grooveWidth / 2, 0.01)}
              {field('Depth tolerance (mm)', depthTolerance, setDepthTolerance, 0, grooveDepth / 2, 0.01)}
              <p>{t('The plane marks the center of the dovetail. Apply to see the joint.')}</p>
            </>
          )}
          {!connectors && <p>{t('Drag the model to move the cut plane.')}</p>}
          <div className="cut-halves">
            <span>{t('Upper part')}</span>
            <span>{t('Lower part')}</span>
          </div>
          <div className="edit-row">
            {!groove && reset(connectors ? 'Done' : 'Add connectors', () => setConnectors(!connectors))}
            {reset('Reset', () => {
              setPins([]);
              setZ(Number((cutSpan / 2).toFixed(2)));
              setConnectors(false);
            })}
          </div>
          {connectors && (
            <>
              <p>{t('Click the part to project a connector onto the cut plane.')}</p>
              <label>
                {t('Square connectors')}
                <input type="checkbox" checked={square} onChange={(e) => setSquare(e.target.checked)} />
              </label>
              {field('Side clearance (mm)', clearance, setClearance, 0, 2, 0.01)}
              {field('Depth clearance (mm)', recess, setRecess, 0, 2, 0.01)}
              {field(square ? 'Half width (mm)' : 'Radius (mm)', radius, setRadius, 0.25, 50, 0.05)}
              {field('Depth (mm)', depth, setDepth, 0.25, 50, 0.05)}
              <label>
                {t('Loose dowel')}
                <input type="checkbox" checked={loose} onChange={(e) => setLoose(e.target.checked)} />
              </label>
              <span>
                {pins.length} {t(pins.length === 1 ? 'connector' : 'connectors')}
              </span>
              {reset('Remove last', () => setPins(pins.slice(0, -1)))}
            </>
          )}
        </>
      ) : (
        <p>{t('Cut requires plain model parts and one instance.')}</p>
      );
      break;
    case 'Paint':
      edit = { ...base, action: 'paint', channel, faces: changes.map((c) => c.row) };
      valid = edited > 0;
      panel = (
        <>
          <label>
            {t('Tool')}
            <select value={paintTool} onChange={(e) => setPaintTool(+e.target.value)}>
              <option value={0}>{t('Brush')}</option>
              <option value={1}>{t('Fill')}</option>
              <option value={2}>{t('Smart fill')}</option>
              <option value={3}>{t('Bucket fill')}</option>
              <option value={4}>{t('Gap fill')}</option>
            </select>
          </label>
          <label>
            {t('Action')}
            <select value={state} onChange={(e) => setState(+e.target.value)}>
              {channel === 'material' ? (
                filaments.map((f, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1} · {f}
                  </option>
                ))
              ) : (
                <>
                  <option value={1}>{t('Enforce')}</option>
                  <option value={2}>{t('Block')}</option>
                </>
              )}
              <option value={0}>{t('Erase')}</option>
            </select>
          </label>
          {!fill && (
            <label>
              {t('Split triangles')}
              <input type="checkbox" checked={precise} onChange={(e) => setPrecise(e.target.checked)} />
            </label>
          )}
          {paintTool === 2 && field('Smart fill angle (°)', angle, setAngle, 0, 180, 1)}
          {paintTool === 4 && field('Maximum gap area (mm²)', areaLimit, setAreaLimit, 0.01, 10000, 0.01)}
          {paintTool === 4 &&
            scene &&
            reset('Fill enclosed gaps', () => {
              const rows = scene.gaps(faceStates(), areaLimit, channel === 'material');
              setChanges((old) => [...old, ...rows.map((row) => ({ row, affected: [row[0]!] }))]);
            })}
          {!fill && field('Radius (mm)', radius, setRadius)}
          <p>
            {t(
              paintTool === 4
                ? 'Pick a small region to paint it, or fill enclosed gaps. Material paint follows the nearest surrounding color. Larger regions stay unchanged.'
                : paintTool === 3
                  ? 'Fill connected triangles of the same color.'
                  : paintTool === 2
                    ? 'Fill across edges up to the selected angle.'
                    : fill
                      ? 'Select a connected flat surface.'
                      : precise
                        ? 'Drag to paint inside the brush.'
                        : 'Drag to paint whole triangles within the brush.',
            )}
          </p>
          <output>
            {edited} {t('edited triangles')}
          </output>
          {reset('Reset', () => setChanges([]))}
          {reset('Erase all', () =>
            setChanges(
              [...new Set(painted.map((row) => row[0]!))].map((f) => ({ row: [f, 0], affected: [f] })),
            ),
          )}
        </>
      );
      break;
    case 'Emboss':
      edit = {
        ...base,
        action: useSvg ? 'svg' : 'text',
        content: useSvg ? svg : text,
        rotation,
        ...(!useSvg ? { font } : {}),
        ...(replace >= 0 ? { replace } : {}),
        size,
        depth: relief,
        engrave,
        ...(surface ? { surface } : {}),
        point: anchor?.point.toArray(),
        face: anchor?.face,
      };
      valid =
        (!!anchor || replace >= 0) &&
        !!edit.content?.trim() &&
        (useSvg || new TextEncoder().encode(text).length <= 256);
      panel = (
        <>
          <p>
            {t(
              replace < 0
                ? 'Click the surface to place the center of your design.'
                : 'Keep the current placement or click a new center. Rotation is relative to the current placement.',
            )}
          </p>
          {!useSvg && model.volumes.some((v, i) => i !== volume && v.lettering) && (
            <label>
              {t('Edit text')}
              <select
                value={replace}
                onChange={(event) => {
                  const i = Number(event.target.value);
                  setReplace(i);
                  setAnchor(undefined);
                  setRotation(0);
                  const v = model.volumes[i];
                  if (!v?.lettering) return;
                  const info = v.lettering;
                  setText(info.content);
                  setFont(fonts.find((f) => f === info.font) ?? bundledFonts[0]);
                  setSize(info.size);
                  setRelief(info.depth);
                  setSurface(info.surface);
                  setEngrave(v.type === 'negative_volume');
                }}
              >
                <option value={-1}>{t('New text')}</option>
                {model.volumes.map(
                  (v, i) =>
                    i !== volume &&
                    v.lettering && (
                      <option key={i} value={i}>
                        {v.lettering.content}
                      </option>
                    ),
                )}
              </select>
            </label>
          )}
          {!useSvg && new TextEncoder().encode(text).length > 256 && (
            <p role="alert">{t('Text must fit within 256 UTF-8 bytes.')}</p>
          )}
          <label>
            {t('Follow curved surface')}
            <input type="checkbox" checked={surface} onChange={(e) => setSurface(e.target.checked)} />
          </label>
          <label>
            {t('Source')}
            <select
              disabled={replace >= 0}
              value={Number(useSvg)}
              onChange={(e) => setUseSvg(Boolean(+e.target.value))}
            >
              <option value={0}>{t('Text')}</option>
              <option value={1}>SVG</option>
            </select>
          </label>
          {useSvg ? (
            <input
              aria-label="SVG"
              type="file"
              accept=".svg"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                setSvg(file && file.size <= 262144 ? await file.text() : '');
              }}
            />
          ) : (
            <input
              aria-label={t('Text')}
              value={text}
              maxLength={256}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          {!useSvg && (
            <label>
              {t('Font')}
              <select value={font} onChange={(e) => setFont(e.target.value as typeof font)}>
                {fonts.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </label>
          )}
          {field('Rotation (°)', rotation, setRotation, -360, 360, 1)}
          {field('Size (mm)', size, setSize, 0.5)}
          {field('Depth (mm)', relief, setRelief, 0.1, 50)}
          <label>
            {t('Engrave')}
            <input type="checkbox" checked={engrave} onChange={(e) => setEngrave(e.target.checked)} />
          </label>
        </>
      );
      break;
    case 'Assembly': {
      valid = !!fixed && (!mate || !!(anchor && fixedHit));
      edit = {
        ...base,
        action: 'assemble',
        other: fixed?.i,
        side,
        axis,
        gap,
        ...(mate
          ? {
              face: anchor?.face,
              point: anchor?.point.toArray(),
              fixed_face: fixedHit?.face,
              fixed_point: fixedHit?.point.toArray(),
            }
          : {}),
      };
      panel = fixed ? (
        <>
          <p>{t('Move the selected part relative to a fixed part. Both parts remain editable.')}</p>
          <label>
            {t('Fixed part')}
            <select
              value={fixed.i}
              onChange={(e) => {
                setOther(Number(e.target.value));
                setFixedHit(undefined);
              }}
            >
              {options.map(({ part, i }) => (
                <option key={i} value={i}>
                  {part.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('Mate picked faces')}
            <input
              type="checkbox"
              checked={mate}
              onChange={(e) => {
                setMate(e.target.checked);
                setChoosingFixed(false);
              }}
            />
          </label>
          {mate ? (
            <>
              <p>
                {t(
                  choosingFixed
                    ? 'Pick the contact point on the fixed part.'
                    : 'Pick the contact point on the moving part.',
                )}
              </p>
              <div className="edit-row">
                {reset(anchor ? 'Reselect moving face' : 'Pick moving face', () => setChoosingFixed(false))}
                {reset(fixedHit ? 'Reselect fixed face' : 'Pick fixed face', () => setChoosingFixed(true))}
              </div>
              {field('Gap (mm)', gap, setGap, 0, 1000)}
            </>
          ) : (
            <>
              <label>
                {t('Alignment')}
                <select value={side} onChange={(e) => setSide(Number(e.target.value) as -1 | 0 | 1)}>
                  <option value={1}>{t('Positive side')}</option>
                  <option value={-1}>{t('Negative side')}</option>
                  <option value={0}>{t('Center to center')}</option>
                </select>
              </label>
              {side !== 0 && (
                <>
                  <label>
                    {t('Axis')}
                    <select value={axis} onChange={(e) => setAxis(Number(e.target.value))}>
                      {['X', 'Y', 'Z'].map((label, i) => (
                        <option key={i} value={i}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {field('Gap (mm)', gap, setGap, 0, 1000)}
                </>
              )}
              <p>{t('Alignment uses the bounding boxes. Applying it resets variable layer heights.')}</p>
            </>
          )}
        </>
      ) : (
        <p>{t('Add a second part to this object to use Assembly.')}</p>
      );
      break;
    }
    case 'Texture': {
      const readHeightMap = async (file: File) => {
        setReading(true);

        setFailure('');
        try {
          const image = await createImageBitmap(file);
          try {
            const scale = Math.min(1, 512 / Math.max(image.width, image.height));
            const canvas = document.createElement('canvas');
            const width = (canvas.width = Math.max(1, Math.round(image.width * scale)));
            const height = (canvas.height = Math.max(1, Math.round(image.height * scale)));
            const context = canvas.getContext('2d')!;
            context.fillStyle = 'black';
            context.fillRect(0, 0, width, height);
            context.drawImage(image, 0, 0, width, height);
            const rgba = context.getImageData(0, 0, width, height);
            const pixels = [];
            for (let i = 0; i < rgba.data.length; i += 4) {
              const value = Math.round(
                0.2126 * rgba.data[i]! + 0.7152 * rgba.data[i + 1]! + 0.0722 * rgba.data[i + 2]!,
              );
              pixels.push(value);
              rgba.data[i] = rgba.data[i + 1] = rgba.data[i + 2] = value;
            }
            context.putImageData(rgba, 0, 0);
            updateLayer({ image: { width, height, pixels, preview: canvas.toDataURL() } });
          } finally {
            image.close();
          }
        } catch {
          setFailure(t('Cannot read this image.'));
        } finally {
          setReading(false);
        }
      };
      valid = textures.length > 0 && !reading && stack.every((v) => !v.visible || v.image);
      edit = { ...base, action: 'displace', textures, resolution };
      panel = (
        <>
          <p>
            {t('Visible height maps add together over the entire part. Brighter pixels raise the surface.')}
          </p>
          <label>
            {t('Texture layer')}
            <select
              disabled={reading}
              value={activeLayer}
              onChange={(e) => selectLayer(Number(e.target.value))}
            >
              {stack.map((v, i) => (
                <option key={i} value={i}>
                  {t('Layer %d', i + 1)}
                  {v.visible ? '' : ' — ' + t('Hidden')}
                </option>
              ))}
            </select>
          </label>
          {!reading &&
            stack.length < 8 &&
            reset('Add layer', () => {
              selectLayer(stack.length);
              setStack([...stack, emptyLayer]);
            })}
          {!reading &&
            stack.length > 1 &&
            reset('Remove layer', () => {
              setStack(stack.filter((_, i) => i !== activeLayer));
              selectLayer(Math.max(0, activeLayer - 1));
            })}
          <label>
            {t('Visible')}
            <input
              type="checkbox"
              checked={layer.visible}
              onChange={(e) => updateLayer({ visible: e.target.checked })}
            />
          </label>
          <label>
            {t('Height map')}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={reading}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void readHeightMap(file);
              }}
            />
          </label>
          <PluginAsset kind="Texture" accept={/\.(png|jpe?g|webp)$/i} pick={readHeightMap} />
          {texture && (
            <img
              src={texture.preview}
              style={{ maxHeight: 100, maxWidth: '100%', filter: layer.invert ? 'invert(1)' : undefined }}
              alt={t('Height map')}
            />
          )}
          {field('Depth (mm)', layer.depth, (depth) => updateLayer({ depth }), 0.01, 5, 0.01)}
          {field('Tile size (mm)', layer.size, (size) => updateLayer({ size }), 0.5, 500)}
          {field('Rotation (°)', layer.rotation, (rotation) => updateLayer({ rotation }), -360, 360, 1)}
          {field('Refinement (mm)', resolution, setResolution, 0.1, 5)}
          <label>
            {t('Invert')}
            <input
              type="checkbox"
              checked={layer.invert}
              onChange={(e) => updateLayer({ invert: e.target.checked })}
            />
          </label>
          <label>
            {t('Live preview')}
            <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />
          </label>
          {textures.length > 0 && live && previewStatus && <p role="status">{t(previewStatus)}</p>}
          <p>{t('Apply bakes the texture into the mesh. Undo restores the original part.')}</p>
        </>
      );
      break;
    }
    case 'Mesh':
      edit = { ...base, action: mode, target, other };
      valid =
        mode === 'repair' || (mode === 'simplify' ? target < (scene?.faces ?? 0) : !!model.volumes[other]);
      panel = (
        <>
          <label>
            {t('Operation')}
            <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="simplify">{t('Simplify')}</option>
              <option value="repair">{t('Repair')}</option>
              <option value="union">{t('Union')}</option>
              <option value="subtract">{t('Difference')}</option>
              <option value="intersect">{t('Intersection')}</option>
            </select>
          </label>
          {mode === 'simplify' ? (
            field('Target triangles', target, setTarget, 4, (scene?.faces ?? 5) - 1, 1)
          ) : mode === 'repair' ? (
            <p>{t('Repair holes, intersections and shell orientation.')}</p>
          ) : (
            <>
              <p>{t('The operation consumes the second volume.')}</p>
              <select
                aria-label={t('Second volume')}
                value={other}
                onChange={(e) => setOther(+e.target.value)}
              >
                {model.volumes.map(
                  (v, i) =>
                    i !== volume && (
                      <option key={i} value={i}>
                        {v.name}
                      </option>
                    ),
                )}
              </select>
            </>
          )}
        </>
      );
      break;
    case 'Brim ears':
      edit = { ...base, action: 'ears', points: ears };
      panel = (
        <>
          <p>{t('Click near the base to project an ear onto the bed.')}</p>
          {field('Radius (mm)', radius, setRadius, 0.25, 50, 0.05)}
          <output>
            {ears.length} {t('Brim ears')}
          </output>
          {reset('Remove last', () => setEars(ears.slice(0, -1)))}
          {reset('Clear', () => setEars([]))}
        </>
      );
      break;
    case 'Layer height':
      edit =
        layerMode === 'adaptive'
          ? { ...base, action: 'adaptive', quality }
          : layerMode === 'smooth'
            ? { ...base, action: 'smooth', radius: smoothing, keep_min: keepMin }
            : { ...base, action: 'layers', profile };
      valid = layerMode !== 'layers' || profile.length <= 500;
      panel = (
        <>
          <label>
            {t('Mode')}
            <select value={layerMode} onChange={(e) => setLayerMode(e.target.value as typeof layerMode)}>
              <option value="layers">{t('Manual')}</option>
              <option value="adaptive">{t('Adaptive')}</option>
              <option value="smooth">{t('Smooth')}</option>
            </select>
          </label>
          {layerMode === 'adaptive' ? (
            <>
              {field('Quality', quality, setQuality, 0, 1, 0.01)}
              <p>{t('Apply to replace the current profile with adaptive layers based on the shape.')}</p>
            </>
          ) : layerMode === 'smooth' ? (
            <>
              {field('Smoothing radius', smoothing, setSmoothing, 1, 10, 1)}
              <label>
                {t('Keep minimum')}
                <input type="checkbox" checked={keepMin} onChange={(e) => setKeepMin(e.target.checked)} />
              </label>
              <p>{t('Smoothing uses the last applied profile. Apply manual edits first.')}</p>
            </>
          ) : (
            <>
              <p>
                {t(
                  'Set layer heights at increasing Z positions. Heights interpolate between rows. Clear all to restore the preset.',
                )}
              </p>
              <strong>{t('Z (mm) / Layer height (mm)')}</strong>
              {profile.length > 0 && (
                <svg
                  viewBox="0 0 220 70"
                  role="img"
                  aria-label={t('Layer height profile')}
                  style={{ minHeight: 70, background: 'var(--orca-separator)' }}
                >
                  <polyline
                    stroke="var(--orca-accent)"
                    fill="none"
                    strokeWidth="2"
                    points={[
                      [0, profile[0]![1]!],
                      ...profile.filter((_, i) => i % Math.ceil(profile.length / 1000) === 0),
                      [height, profile.at(-1)![1]!],
                    ]
                      .map(([x, y]) => [(x! * 220) / height, 68 - (y! * 64) / maxLayer].join(','))
                      .join(' ')}
                  />
                </svg>
              )}
              {profile.length > 500 ? (
                <p>{t('This profile is too large for manual editing. Smooth or clear it instead.')}</p>
              ) : (
                profile.map((row, i) => (
                  <div className="profile-row" key={i}>
                    {row.map((v, j) => (
                      <input
                        key={j}
                        aria-label={(j ? 'Layer ' : 'Z ') + (i + 1)}
                        type="number"
                        min={j ? 0.02 : 0.01}
                        max={j ? 1.5 : height}
                        step="any"
                        value={v}
                        onChange={(e) =>
                          setProfile(
                            profile.map((r, k) =>
                              k === i ? r.map((x, l) => (l === j ? +e.target.value : x)) : r,
                            ),
                          )
                        }
                      />
                    ))}
                    {reset('−', () => setProfile(profile.filter((_, k) => k !== i)))}
                  </div>
                ))
              )}
              {profile.length < 500 &&
                (profile.at(-1)?.[0] ?? 0) < height - 0.001 &&
                reset('Add height', () =>
                  setProfile([
                    ...profile,
                    [Number((((profile.at(-1)?.[0] ?? 0) + height) / 2).toFixed(3)), 0.2],
                  ]),
                )}
              {reset('Clear', () => setProfile([]))}
            </>
          )}
        </>
      );
      break;
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (edit && valid && !busy) apply(edit);
      }}
    >
      <div className="edit-fields">
        {panel}
        {(failure || error) && <p role="alert">{failure || error}</p>}
      </div>
      <footer className="dialog-buttons">
        <span>
          {scene?.faces.toLocaleString()} {t('triangles')}
        </span>
        {edit && (
          <button
            type="submit"
            className="dialog-button dialog-button-ok"
            disabled={!valid || busy || !scene}
          >
            {t(tool === 'Cut' ? 'Perform cut' : 'Apply')}
          </button>
        )}
        <button type="button" className="dialog-button" onClick={close}>
          {t(edit ? 'Cancel' : 'Close')}
        </button>
      </footer>
    </form>
  );
}
