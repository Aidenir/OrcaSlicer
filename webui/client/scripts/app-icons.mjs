// Reuse the desktop artwork, including the 512px PNG in the Mac icon bundle.
import { cpSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
const source = new URL('../../../resources/images/', import.meta.url);
const dest = new URL('../public/app-icons/', import.meta.url);
mkdirSync(dest, { recursive: true });
copyFileSync(new URL('OrcaSlicer_192px.png', source), new URL('192.png', dest));
copyFileSync(new URL('input_access_code_x1_en.png', source), new URL('access-code.png', dest));
copyFileSync(new URL('live_stream_bambu.png', source), new URL('live-stream.png', dest));
const bundle = readFileSync(new URL('OrcaSlicer.icns', source));
function png512() {
  for (let i = 8; i + 8 <= bundle.length;) {
    const size = bundle.readUInt32BE(i + 4);
    if (size < 8 || i + size > bundle.length) break;
    if (bundle.toString('ascii', i, i + 4) === 'ic09' && bundle.toString('ascii', i + 9, i + 12) === 'PNG')
      return bundle.subarray(i + 8, i + size);
    i += size;
  }
  throw new Error('Missing 512px PNG in OrcaSlicer.icns');
}
writeFileSync(new URL('512.png', dest), png512());
cpSync(new URL('../handy_models/', source), new URL('models/', dest), { recursive: true });
