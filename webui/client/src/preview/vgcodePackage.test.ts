import { describe, expect, it } from 'vitest';

import { lowPrecisionIntegerSamplers, vgcodeInputsHash } from '../../scripts/vgcode-inputs.mjs';
import stamp from './vgcode/inputs.sha256?raw';

describe('the packaged WebAssembly viewer', () => {
  it('is built from the sources in the tree', () => {
    // When this fails, libvgcode or the binding changed: rebuild with `npm run build:vgcode`
    // (Emscripten active, see webui/wasm/vgcode/README.md) and commit src/preview/vgcode.
    expect(stamp.trim()).toBe(vgcodeInputsHash());
  });

  it('reads its integer textures at full precision', () => {
    // The software renderer of the smoke test can't show the fault, so the shaders are checked.
    expect(lowPrecisionIntegerSamplers()).toEqual([]);
  });
});
