import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { vgcodeInputsHash } from '../../scripts/vgcode-inputs.mjs';
import stamp from './vgcode/inputs.sha256?raw';

describe('the packaged WebAssembly viewer', () => {
  it('is built from the sources in the tree', () => {
    // When this fails, libvgcode or the binding changed: rebuild with `npm run build:vgcode`
    // (Emscripten active, see webui/wasm/vgcode/README.md) and commit src/preview/vgcode.
    expect(stamp.trim()).toBe(vgcodeInputsHash());
  });

  it('reads its integer textures at full precision', () => {
    // On some GPUs (Chrome on AMD) a lowp or mediump sampler reads segment ids as 16 bits, so segments
    // from vertex 32768 on are drawn from other data. The software renderer of the smoke test can't show it.
    const shaders = readFileSync(
      resolve(import.meta.dirname, '../../../../src/libvgcode/src/ShadersES.hpp'),
      'utf8',
    );
    expect(shaders).not.toMatch(/(lowp|mediump)\s+[ui]sampler/);
  });
});
