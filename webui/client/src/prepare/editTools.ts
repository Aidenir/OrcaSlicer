export const EDIT_TOOLS = [
  { name: 'Cut', icon: 'toolbar_cut', tool: 'Cut' },
  {
    name: 'Support painting',
    icon: 'toolbar_support',
    tool: 'Paint',
    channel: 'support',
    caption: 'Support',
  },
  { name: 'Seam painting', icon: 'toolbar_seam', tool: 'Paint', channel: 'seam', caption: 'Seam' },
  {
    name: 'Fuzzy skin painting',
    icon: 'toolbar_fuzzy_skin_paint',
    tool: 'Paint',
    channel: 'fuzzy',
    caption: 'Fuzzy skin',
  },
  { name: 'Color painting', icon: 'mmu_segmentation', tool: 'Paint', channel: 'material', caption: 'Color' },
  { name: 'Text / SVG emboss', icon: 'toolbar_text', tool: 'Emboss' },
  { name: 'Brim ears', icon: 'toolbar_brimears', tool: 'Brim ears' },
  { name: 'Measure', icon: 'toolbar_measure', tool: 'Measure' },
  { name: 'Mesh operations', icon: 'toolbar_meshboolean', tool: 'Mesh' },
  { name: 'Variable layer height', icon: 'toolbar_variable_layer_height', tool: 'Layer height' },
] as const;
export type EditTool = (typeof EDIT_TOOLS)[number];
