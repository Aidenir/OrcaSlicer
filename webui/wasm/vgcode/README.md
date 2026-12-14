# libvgcode for the browser

The desktop's G-code preview renderer, `src/libvgcode`, built with Emscripten for WebGL2. The client
draws toolpaths with the same code, shaders and colours as the desktop's preview. libvgcode builds
for Emscripten as it is: with `EMSCRIPTEN` set, its CMake project uses its OpenGL ES 3.0 code path
and its own GLES2 loader, which WebGL2 provides.

## Build

With the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html) active
(`source emsdk_env.sh`; CI uses 7.0.5):

```bash
emcmake cmake -S webui/wasm/vgcode -B build-wasm -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build-wasm
```

`build-wasm/` then holds `vgcode.js` (an ES module exporting `createVGCodeModule`), `vgcode.wasm`
(about 150 KB) and a demo page. Serve the directory and open `index.html`; `?layers=N&segments=M`
sizes the synthetic toolpaths it starts with, and a file in the toolpath format
([`../../protocol/binary.md`](../../protocol/binary.md)) can be opened in it.
`node scripts/vgcode-smoke.mjs <build-wasm>` in `webui/client` checks a build in headless Chromium.

## The binding

`Binding.cpp` exposes `VGCodeViewer` (embind). It owns a WebGL2 context on a canvas and the libvgcode
`Viewer` drawing into it:

```js
const Module = await createVGCodeModule();
const viewer = new Module.VGCodeViewer('#canvas');
viewer.load(uint8Array);               // toolpaths in the binary.md format
viewer.render(view, projection, width, height, [r, g, b]); // column-major 4x4 matrices
viewer.setLayersViewRange(min, max);
viewer.setViewType(type);              // libvgcode's EViewType
viewer.toggleExtrusionRoleVisibility(role);
viewer.setShadows(true);
```

and the rest of the viewer's state: view ranges, option visibility, bounding box, memory use.
`DemoToolpaths.cpp` makes synthetic toolpaths for trying it without a server.

The desktop's realistic view needs a shadow map from the host, which `GLCanvas3D` renders. The
binding renders it the same way: an orthographic light camera fitted to the toolpaths, along the
desktop's default static light, into a 2048² depth texture, at the desktop's intensity. As on the
desktop, it is drawn again only when the shadow casters change (view range, visibility, clipping
plane, new toolpaths), not every frame.

## What works under WebGL2

| Feature | WebGL2 |
|---|---|
| Toolpaths, all view types and colour ranges, layer and move ranges, visibility | Yes, unchanged |
| Realistic view: shadows (self and object-on-object), exposure and saturation, gloss, section clipping | Yes: libvgcode's ES shaders have them |
| Translucent filaments | No. The order-independent transparency passes (`render_translucent`) are compiled only for desktop OpenGL (`#ifndef ENABLE_OPENGL_ES` in `ViewerImpl.cpp`); in the ES build translucent filaments draw opaque. WebGL2 has what they need (several render targets, and float render targets with `EXT_color_buffer_float`), so porting them is a change to libvgcode's ES path. |

## Measurements

Synthetic toolpaths of 1,000 layers and 1.82 million vertices, about the moves of a 50 MB G-code file,
in headless Chromium (no GPU: SwiftShader), on 4 cores:

| | |
|---|---|
| Toolpath data | 132 MB uncompressed |
| Reading the data and loading it into the viewer | 0.5 s |
| GPU memory (libvgcode's count) | 66 MB |
| Viewer CPU memory | 146 MB |
| WebAssembly heap | 396 MB (the toolpath bytes, the decoded vertices and the viewer's own copy) |

Frame times need a real GPU and cannot be measured here: SwiftShader draws a frame of these
toolpaths in about 3 s, and one of 97,000 vertices in about 0.45 s, figures that say nothing about
a GPU. Measure in a browser with hardware acceleration: the demo page's *Benchmark* button orbits
the camera through 60 frames and shows the time a frame takes, up to the display's refresh rate.

The heap is the cost to watch: the bytes are copied into the heap and then decoded into a second
copy before the viewer builds its own. Decoding straight from the fetched buffer and streaming it in
chunks are the next steps (M4-2).
