import { copyFileSync, mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const profiles = '../../resources/profiles';
const beds = {};
for (const vendor of readdirSync(profiles)) {
  const root = join(profiles, vendor);
  const machines = join(root, 'machine');
  if (!existsSync(machines)) continue;
  for (const file of readdirSync(machines)) {
    if (!file.endsWith('.json')) continue;
    const raw = readFileSync(join(machines, file), 'utf8');
    if (!raw.includes('"bed_model"') && !raw.includes('"bed_texture"')) continue;
    const preset = JSON.parse(raw.replace(/^\uFEFF/, ''));
    const assets = {};
    for (const [key, ext] of [
      ['bed_texture', /\.(svg|png|jpe?g)$/i],
      ['bed_model', /\.stl$/i],
    ]) {
      const asset = preset[key];
      if (!asset || basename(asset) !== asset || !ext.test(asset) || !existsSync(join(root, asset))) continue;
      mkdirSync(join('public/beds', vendor), { recursive: true });
      copyFileSync(join(root, asset), join('public/beds', vendor, asset));
      assets[key] = [vendor, asset].map(encodeURIComponent).join('/');
    }
    if (preset.bottom_texture_end_name === 'n') assets.bottom = 'n';
    if (Object.keys(assets).length) beds[vendor + '/' + preset.name] = assets;
  }
}
writeFileSync('src/scene/beds.gen.json', JSON.stringify(beds));
