import type { VGCodeModule } from './vgcode/vgcode';
import wasmUrl from './vgcode/vgcode.wasm?url';

let loading: Promise<VGCodeModule> | undefined;

/**
 * The WebAssembly build of libvgcode (webui/wasm/vgcode), loaded the first time the Preview tab
 * needs it: its own chunk, so the other tabs don't load it.
 */
export function loadVGCode(): Promise<VGCodeModule> {
  loading ??= import('./vgcode/vgcode.js').then((m) => m.default({ locateFile: () => wasmUrl }));
  loading.catch(() => {
    loading = undefined;
  });
  return loading;
}

// An aborted Emscripten instance cannot load a smaller preview.
export function resetVGCode() {
  loading = undefined;
}
