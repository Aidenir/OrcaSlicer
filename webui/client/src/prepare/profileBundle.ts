import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export type Kind = 'printer' | 'filament' | 'process';
export type Profile = { name: string; kind: Kind; data: Uint8Array; parent: string; compatible: string[] };
export type Format = 'zip' | 'json' | 'orca_printer' | 'orca_filament';

// This archive comes from PresetService. The server validates and strips host
// credentials before any saved settings reach the browser.
export function savedProfiles(bytes: Uint8Array): Profile[] {
  const profiles: Profile[] = [];
  for (const [path, data] of Object.entries(unzipSync(bytes))) {
    const folder = path.split('/')[0];
    const kind = folder === 'machine' ? 'printer' : folder;
    if (kind !== 'printer' && kind !== 'filament' && kind !== 'process') continue;
    const preset = JSON.parse(strFromU8(data));
    profiles.push({
      name: preset.name,
      kind,
      data,
      parent: preset.inherits ?? '',
      compatible: Array.isArray(preset.compatible_printers) ? preset.compatible_printers : [],
    });
  }
  return profiles.sort((a, b) => a.name.localeCompare(b.name));
}
function safe(name: string) {
  return (
    name
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/^\.+/, '')
      .trim() || 'Orca'
  );
}
export function profileFile(format: Format, rows: Profile[], vendor: string) {
  const first = rows[0];
  if (!first) throw new Error('Choose a profile.');
  const printers = rows.filter((p) => p.kind === 'printer');
  const base = printers[0] ?? first;
  const filename = safe(base.name);
  if (format === 'json') {
    if (rows.length !== 1) throw new Error('Choose a single profile for JSON export.');
    return new File([new Uint8Array(first.data)], filename + '.json', { type: 'application/json' });
  }
  const entries: Record<string, Uint8Array> = {};
  const paths: Record<Kind, string[]> = { printer: [], filament: [], process: [] };
  const folder = safe(vendor);
  for (const p of rows) {
    const prefix =
      format === 'orca_filament' ? folder : format === 'zip' && p.kind === 'printer' ? 'machine' : p.kind;
    const path = prefix + '/' + safe(p.name) + '.json';
    if (entries[path]) throw new Error('The selected profiles have conflicting filenames.');
    entries[path] = p.data;
    paths[p.kind].push(path);
  }
  if (format !== 'zip') {
    if (format === 'orca_printer' && printers.length !== 1) throw new Error('Choose one printer.');
    if (format === 'orca_filament' && rows.some((p) => p.kind !== 'filament'))
      throw new Error('Select only filament profiles.');
    const metadata =
      format === 'orca_printer'
        ? {
            bundle_type: 'printer config bundle',
            printer_preset_name: base.name,
            printer_config: paths.printer,
            filament_config: paths.filament,
            process_config: paths.process,
          }
        : {
            bundle_type: 'filament config bundle',
            filament_name: first.name.split(' @')[0],
            printer_vendor: [{ vendor: folder, filament_path: paths.filament }],
          };
    entries['bundle_structure.json'] = strToU8(
      JSON.stringify({ ...metadata, version: '', bundle_id: 'offline_' + filename + '_' + Date.now() }),
    );
  }
  return new File(
    [new Uint8Array(zipSync(entries))],
    (format === 'zip' ? 'orca-presets' : filename) + '.' + format,
    { type: 'application/zip' },
  );
}
