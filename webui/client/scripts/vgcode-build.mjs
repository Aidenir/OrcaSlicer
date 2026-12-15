// Builds the WebAssembly viewer (webui/wasm/vgcode) and copies it into src/preview/vgcode, with the
// hash of its inputs. Needs the Emscripten SDK of vgcode-inputs.mjs active (source emsdk_env.sh):
//   npm run build:vgcode
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { EMSDK_VERSION, vgcodeInputsHash } from './vgcode-inputs.mjs';

const root = resolve(import.meta.dirname, '../../..');
const out = resolve(import.meta.dirname, '../src/preview/vgcode');

let version = '';
try {
  version = execFileSync('emcc', ['--version'], { encoding: 'utf8' });
} catch {
  // reported below
}
if (!version.includes(` ${EMSDK_VERSION} `)) {
  console.error(
    `Needs Emscripten ${EMSDK_VERSION}: emsdk install ${EMSDK_VERSION} && emsdk activate ${EMSDK_VERSION}, then source emsdk_env.sh.`,
  );
  process.exit(1);
}

const build = mkdtempSync(join(tmpdir(), 'vgcode-'));
try {
  const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
  run('emcmake', [
    'cmake',
    '-S',
    'webui/wasm/vgcode',
    '-B',
    build,
    '-G',
    'Ninja',
    '-DCMAKE_BUILD_TYPE=Release',
  ]);
  run('cmake', ['--build', build, '--target', 'vgcode']);
  for (const file of ['vgcode.js', 'vgcode.wasm']) copyFileSync(join(build, file), join(out, file));
  writeFileSync(join(out, 'inputs.sha256'), `${vgcodeInputsHash(root)}\n`);
  console.log(`Wrote ${out}`);
} finally {
  rmSync(build, { recursive: true, force: true });
}
