// libvgcode's enums (src/libvgcode/include/Types.hpp) and the names the desktop's preview gives them
// (GCodeViewer.cpp: view_type_msgid, to_string of roles and move types), as msgids for t().

/** libvgcode::EViewType */
export const ViewType = {
  Summary: 0,
  FeatureType: 1,
  ColorPrint: 2,
  Speed: 3,
  ActualSpeed: 4,
  Height: 5,
  Width: 6,
  VolumetricFlowRate: 7,
  ActualVolumetricFlowRate: 8,
  LayerTimeLinear: 9,
  LayerTimeLogarithmic: 10,
  FanSpeed: 11,
  Temperature: 12,
  PressureAdvance: 13,
  Acceleration: 14,
  Jerk: 15,
  Tool: 16,
} as const;
export type ViewType = (typeof ViewType)[keyof typeof ViewType];

/** libvgcode::ETimeMode */
export const TimeMode = { Normal: 0, Stealth: 1 } as const;
export type TimeMode = (typeof TimeMode)[keyof typeof TimeMode];

/** The view type combo's entries, in the desktop's order (GCodeViewer::update_by_mode), and their names. */
export const VIEW_TYPES: readonly { type: ViewType; msgid: string }[] = [
  { type: ViewType.Summary, msgid: 'Summary' },
  { type: ViewType.FeatureType, msgid: 'Line Type' },
  { type: ViewType.ColorPrint, msgid: 'Filament' },
  { type: ViewType.Speed, msgid: 'Speed' },
  { type: ViewType.ActualSpeed, msgid: 'Actual Speed' },
  { type: ViewType.Acceleration, msgid: 'Acceleration' },
  { type: ViewType.Jerk, msgid: 'Jerk' },
  { type: ViewType.Height, msgid: 'Layer Height' },
  { type: ViewType.Width, msgid: 'Line Width' },
  { type: ViewType.VolumetricFlowRate, msgid: 'Flow' },
  { type: ViewType.ActualVolumetricFlowRate, msgid: 'Actual Flow' },
  { type: ViewType.LayerTimeLinear, msgid: 'Layer Time' },
  { type: ViewType.LayerTimeLogarithmic, msgid: 'Layer Time (log)' },
  { type: ViewType.FanSpeed, msgid: 'Fan Speed' },
  { type: ViewType.Temperature, msgid: 'Temperature' },
  { type: ViewType.PressureAdvance, msgid: 'Pressure Advance' },
];

/**
 * The legend's title and the decimals of its values for the view types it shows as a colour range
 * (GCodeViewer::render_legend: imgui.title and append_range).
 */
export const RANGE_VIEWS: Partial<Record<ViewType, { title: string; decimals: number; travel?: boolean }>> = {
  [ViewType.Height]: { title: 'Layer height (mm)', decimals: 2 },
  [ViewType.Width]: { title: 'Line width (mm)', decimals: 2 },
  [ViewType.Speed]: { title: 'Speed (mm/s)', decimals: 0, travel: true },
  [ViewType.ActualSpeed]: { title: 'Actual Speed (mm/s)', decimals: 0, travel: true },
  [ViewType.Acceleration]: { title: 'Acceleration (mm/s²)', decimals: 0, travel: true },
  [ViewType.Jerk]: { title: 'Jerk (mm/s)', decimals: 1, travel: true },
  [ViewType.FanSpeed]: { title: 'Fan speed (%)', decimals: 0 },
  [ViewType.Temperature]: { title: 'Temperature (℃)', decimals: 0 },
  [ViewType.PressureAdvance]: { title: 'Pressure Advance', decimals: 3 },
  [ViewType.VolumetricFlowRate]: { title: 'Volumetric flow rate (mm³/s)', decimals: 2 },
  [ViewType.ActualVolumetricFlowRate]: { title: 'Actual volumetric flow rate (mm³/s)', decimals: 2 },
  // The desktop passes `true` as the decimals of the layer times: one decimal.
  [ViewType.LayerTimeLinear]: { title: 'Layer Time', decimals: 1 },
  [ViewType.LayerTimeLogarithmic]: { title: 'Layer Time (log)', decimals: 1 },
};

/** libvgcode::EGCodeExtrusionRole and its names (GCodeViewer.cpp, to_string). */
export const ROLE_MSGIDS: readonly string[] = [
  'Unknown', // None
  'Inner wall',
  'Outer wall',
  'Overhang wall',
  'Sparse infill',
  'Internal solid infill',
  'Top surface',
  'Ironing',
  'Bridge',
  'Gap infill',
  'Skirt',
  'Support',
  'Support interface',
  'Prime tower',
  'Custom',
  'Bottom surface',
  'Internal bridge',
  'Brim',
  'Support transition',
  'Mixed',
];

/** libvgcode::EOptionType */
export const OptionType = {
  Travels: 0,
  Wipes: 1,
  Retractions: 2,
  Unretractions: 3,
  Seams: 4,
  ToolChanges: 5,
  ColorChanges: 6,
  PausePrints: 7,
  CustomGCodes: 8,
} as const;

/** The options the legend lists, and their names (GCodeViewer::render_legend, append_option_item). */
export const OPTION_MSGIDS: Partial<Record<number, string>> = {
  [OptionType.Travels]: 'Travel',
  [OptionType.Wipes]: 'Wipe',
  [OptionType.Retractions]: 'Retract',
  [OptionType.Unretractions]: 'Unretract',
  [OptionType.Seams]: 'Seams',
  [OptionType.ToolChanges]: 'Filament changes',
};

/** libvgcode::EMoveType names (GCodeViewer.cpp, to_string). */
export const MOVE_TYPE_MSGIDS: readonly string[] = [
  'Noop',
  'Retract',
  'Unretract',
  'Seam',
  'Tool Change',
  'Color Change',
  'Pause Print',
  'Custom G-code',
  'Travel',
  'Wipe',
  'Extrude',
];
