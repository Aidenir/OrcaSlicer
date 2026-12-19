import { copyFileSync, mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const profiles = '../../resources/profiles';
const beds = {};
for (const vendor of readdirSync(profiles)) {
  const root = join(profiles, vendor);
  const machines = join(root, 'machine');
  if (!existsSync(machines)) continue;
  // Elegoo groups its machine models in subdirectories by printer family.
  for (const file of readdirSync(machines, { recursive: vendor === 'Elegoo' })) {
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
      const dest = join('public/beds', vendor, asset);
      if (vendor === 'Elegoo' && asset.endsWith('.svg')) {
        // WebGL needs intrinsic pixel dimensions for these viewBox-only SVGs.
        const svg = readFileSync(join(root, asset), 'utf8');
        const sized = /<svg[^>]*\swidth=/.test(svg)
          ? svg
          : svg.replace(
              /viewBox="0 0 (\d+) (\d+)"/,
              (box, w, h) => `width="${w * 4}" height="${h * 4}" ${box}`,
            );
        writeFileSync(dest, sized);
      } else copyFileSync(join(root, asset), dest);
      assets[key] = [vendor, asset].map(encodeURIComponent).join('/');
    }
    if (preset.bottom_texture_end_name === 'n') assets.bottom = 'n';
    if (Object.keys(assets).length) beds[vendor + '/' + preset.name] = assets;
  }
}
writeFileSync('src/scene/beds.gen.json', JSON.stringify(beds));

// Printed markings on the reversible Centauri plate. The front tab extends
// 10 mm beyond the printable square, as in the printer's bed_texture_area.
for (const [side, finish] of [
  ['A', 'Textured PEI'],
  ['B', 'Smooth'],
]) {
  writeFileSync(
    `public/beds/Elegoo/centauri-${side}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="1536" height="1596" viewBox="0 0 256 266">
  <g font-family="sans-serif" font-weight="bold" fill="#eeeef1">
    <rect x="1" y="1" width="8" height="8" rx="1" fill="#343439" stroke="#eeeef1" stroke-width=".5"/>
    <text x="5" y="7.5" text-anchor="middle" font-size="7">${side}</text>
    <rect x="88" y="256" width="139" height="9" fill="#35353b"/>
    <text x="91" y="263" font-size="7" letter-spacing="1">ELEGOO</text>
    <path d="M132 257v7" stroke="#eeeef1" stroke-width=".5"/>
    <text x="136" y="262.5" font-size="4">${finish} Plate   /   256 × 256 mm</text>
    <path d="M220 257l4 7h-8z M220 259v2.5m0 .7v.7" fill="none" stroke="#eeeef1" stroke-width=".5"/>
  </g>
</svg>`,
  );
}
