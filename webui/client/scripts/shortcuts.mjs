import { readFileSync, writeFileSync } from 'node:fs';

const source = readFileSync('../../src/slic3r/GUI/Shortcuts.cpp', 'utf8');
const bindings = {};
for (const line of source.split('\n')) {
  const match = line.match(/^\s*(?:SHORTCUT|REPEATING)\(\w+,\s*"([^"]+)".*\{\s*'(.)'\s*(,\s*CTRL)?\s*\}/);
  if (match) bindings[match[1]] = (match[3] ? 'Ctrl+' : '') + match[2];
}
for (const id of [
  'open_project',
  'save_project',
  'undo',
  'redo',
  'clone_selected',
  'add_instance',
  'remove_instance',
  ...['move', 'rotate', 'flatten', 'scale'].map((x) => 'gizmo_' + x),
  ...['top', 'bottom', 'left', 'right', 'rear', 'front', 'default'].map((x) => 'view_' + x),
]) {
  if (!bindings[id]) throw new Error('Missing desktop shortcut: ' + id);
}
writeFileSync(
  'src/scene/shortcuts.gen.ts',
  'export const keys = ' + JSON.stringify(bindings, null, 2) + ' as const;\n',
);
