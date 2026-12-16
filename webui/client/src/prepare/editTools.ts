import { keys } from '../scene/shortcuts.gen';
export const EDIT_TOOLS = [
  { key: keys.gizmo_cut, name: 'Cut', icon: 'toolbar_cut', tool: 'Cut' },
  {
    key: keys.gizmo_fdm_supports,
    name: 'Support painting',
    icon: 'toolbar_support',
    tool: 'Paint',
    channel: 'support',
    caption: 'Support',
  },
  {
    key: keys.gizmo_seam,
    name: 'Seam painting',
    icon: 'toolbar_seam',
    tool: 'Paint',
    channel: 'seam',
    caption: 'Seam',
  },
  {
    key: keys.gizmo_fuzzy_skin,
    name: 'Fuzzy skin painting',
    icon: 'toolbar_fuzzy_skin_paint',
    tool: 'Paint',
    channel: 'fuzzy',
    caption: 'Fuzzy skin',
  },
  {
    key: keys.gizmo_mmu_segmentation,
    name: 'Color painting',
    icon: 'mmu_segmentation',
    tool: 'Paint',
    channel: 'material',
    caption: 'Color',
  },
  { key: keys.gizmo_emboss, name: 'Text / SVG emboss', icon: 'toolbar_text', tool: 'Emboss' },
  { key: keys.gizmo_brim_ears, name: 'Brim ears', icon: 'toolbar_brimears', tool: 'Brim ears' },
  { key: keys.gizmo_measure, name: 'Measure', icon: 'toolbar_measure', tool: 'Measure' },
  { key: keys.gizmo_mesh_boolean, name: 'Mesh operations', icon: 'toolbar_meshboolean', tool: 'Mesh' },
  { key: keys.gizmo_assembly, name: 'Assembly', icon: 'toolbar_assembly', tool: 'Assembly' },
  { key: '', name: 'Texture displacement', icon: 'toolbar_texture_displacement', tool: 'Texture' },
  { key: '', name: 'Variable layer height', icon: 'toolbar_variable_layer_height', tool: 'Layer height' },
] as const;
export type EditTool = (typeof EDIT_TOOLS)[number];
