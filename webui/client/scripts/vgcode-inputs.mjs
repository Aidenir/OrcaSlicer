// What the client's copy of the WebAssembly viewer (src/preview/vgcode) is built from: the Emscripten
// version and the sources. The build is reproducible, so the same inputs give the same files; a test
// compares this hash with the one stored beside them, which fails once the sources change.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/** The Emscripten SDK the build uses, as CI's wasm job. */
export const EMSDK_VERSION = '7.0.5';

/** The source directories, from the repository's root. The demo page is not part of the build. */
const SOURCES = ['src/libvgcode', 'webui/wasm/vgcode', 'webui/common/toolpaths'];
const SKIP = new Set(['webui/wasm/vgcode/demo', 'webui/wasm/vgcode/README.md']);

function files(root, dir) {
  const out = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (SKIP.has(path)) continue;
    if (entry.isDirectory()) out.push(...files(root, path));
    else out.push(path);
  }
  return out;
}

/** The hex SHA-256 of the build's inputs; root is the repository's root. */
export function vgcodeInputsHash(root = resolve(import.meta.dirname, '../../..')) {
  const hash = createHash('sha256');
  hash.update(`emsdk ${EMSDK_VERSION}\0`);
  for (const path of SOURCES.flatMap((dir) => files(root, dir)).sort()) {
    hash.update(`${relative(root, join(root, path)).replaceAll('\\', '/')}\0`);
    // Line endings as committed, whatever the checkout converts them to.
    hash.update(readFileSync(join(root, path)).toString('latin1').replaceAll('\r\n', '\n'));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/**
 * The integer samplers of the browser shaders that are lowp or mediump. On some GPUs (Chrome on AMD)
 * those read segment ids as 16 bits, so segments from vertex 32768 on are drawn from other data.
 */
export function lowPrecisionIntegerSamplers(root = resolve(import.meta.dirname, '../../..')) {
  const shaders = readFileSync(join(root, 'src/libvgcode/src/ShadersES.hpp'), 'utf8');
  return shaders.match(/(lowp|mediump)\s+[ui]sampler\w*/g) ?? [];
}
