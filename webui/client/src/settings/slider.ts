import type { ConfigOption } from './layout';

type Limits = Pick<ConfigOption, 'type' | 'min' | 'max' | 'sidetext'>;
type Stops = [number, number, number];

// Common working ranges only. The text editor remains authoritative for values
// between or beyond stops, including mixed mm / percent fields.
function stops(name: string, unit: string): Stops | undefined {
  if (name === 'sparse_infill_density') return [0, 40, 1];
  if (name.endsWith('line_width')) return unit === '%' ? [50, 150, 1] : [0, 0.8, 0.01];
  if (name.endsWith('shell_layers')) return [0, 12, 1];
  if (name.endsWith('shell_thickness')) return [0, 2, 0.05];
  if (name.endsWith('_acceleration') && unit !== '%')
    return name === 'initial_layer_acceleration' ? [0, 3000, 100] : [0, 20000, 250];
  if (name.endsWith('_speed') && unit === 'mm/s') {
    if (name.includes('travel')) return [10, 600, 10];
    if (name === 'ironing_speed') return [5, 80, 1];
    if (/^(initial_layer|bridge|internal_bridge|overhang|small_|skirt)/.test(name)) return [0, 120, 1];
    if (name === 'outer_wall_speed' || name === 'top_surface_speed') return [5, 250, 5];
    return [5, 400, 5];
  }
  switch (name) {
    case 'layer_height':
    case 'initial_layer_print_height':
      return [0.04, 0.4, 0.005];
    case 'wall_loops':
    case 'skirt_loops':
      return [0, 8, 1];
    case 'xy_hole_compensation':
    case 'xy_contour_compensation':
      return [-0.3, 0.3, 0.005];
    case 'brim_width':
      return [0, 15, 0.25];
    case 'support_top_z_distance':
    case 'support_bottom_z_distance':
    case 'brim_object_gap':
    case 'elefant_foot_compensation':
      return [0, 0.5, 0.01];
    case 'support_object_xy_distance':
    case 'support_interface_spacing':
      return [0, 1, 0.01];
    case 'support_base_pattern_spacing':
    case 'skirt_distance':
      return [0, 10, 0.1];
    case 'ironing_flow':
      return [0, 30, 1];
    case 'ironing_spacing':
      return [0, 0.4, 0.005];
    case 'infill_wall_overlap':
      return unit === '%' ? [0, 50, 1] : [0, 1, 0.01];
  }
}

// Match ConfigManipulation's envelope for a multi-extruder preset.
// Zero means no profile limit. A missing limit retains the usual slider window.
function heightWindow(printer: Record<string, string>, fallback: Stops): Stops {
  const values = (key: string) =>
    (printer[key] ?? '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isFinite(n) && n >= 0);
  const mins = values('min_layer_height'),
    maxs = values('max_layer_height');
  const low = mins.length ? Math.min(...mins) : 0;
  const high = maxs.length ? Math.max(...maxs) : 0;
  return [low || fallback[0], high || fallback[1], fallback[2]];
}
export function sliderFor(name: string, option: Limits, value: string, printer?: Record<string, string>) {
  if (!['int', 'float', 'percent', 'float_or_percent'].includes(option.type) || !value.trim()) return;
  const percent = value.endsWith('%') || option.type === 'percent';
  const number = Number(value.replace(/%$/, ''));
  if (!Number.isFinite(number)) return;
  const limits = stops(name, percent ? '%' : option.sidetext.split(' ')[0]!);
  if (!limits) return;
  const [low, high, step] =
    printer && (name === 'layer_height' || name === 'initial_layer_print_height')
      ? heightWindow(printer, limits)
      : limits;
  const min = Number(
    (low + Math.max(0, Math.ceil(((option.min ?? low) - low) / step - 1e-8)) * step).toFixed(6),
  );
  const last = Number(
    (low + Math.floor((Math.min(high, option.max ?? high) - low) / step + 1e-8) * step).toFixed(6),
  );
  const solid = name === 'sparse_infill_density' && (option.max ?? 100) >= 100;
  const max = solid ? 41 : last;
  if (max <= min) return;
  const format = (position: number) =>
    String(solid && position === 41 ? 100 : position) + (percent ? '%' : '');
  return {
    min,
    max,
    step,
    position: solid && number === 100 ? 41 : Math.max(min, Math.min(last, number)),
    format,
  };
}
