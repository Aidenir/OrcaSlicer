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

## In the client

The client ships a copy of the build in `webui/client/src/preview/vgcode/` (`vgcode.js`, `vgcode.wasm`,
and `inputs.sha256`, a hash of the Emscripten version and the sources above) and loads it the first time
the Preview tab opens. It is checked in rather than built by the client's build, so that building the
client, its Docker stage included, needs neither the Emscripten SDK (about 1 GB) nor a CI artifact, which
expire and which these sessions cannot download. The build is reproducible, so the copy is exactly what
the sources give:

- the client's unit tests fail when the hash no longer matches the sources (an upstream merge changed
  libvgcode, or the binding changed);
- `npm run build:vgcode` in `webui/client`, with Emscripten 7.0.5 active, rebuilds the copy and the
  hash; commit the three files;
- the workflow's wasm job compares its build with the copy byte for byte.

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
viewer.render(view, projection, width, height, null); // over the frame already drawn, its depth too
```

`render` with a `null` background draws over what the frame holds: the client draws the bed with three.js
into the same WebGL2 context first, as GLCanvas3D draws the bed before the G-code. libvgcode saves and
restores the GL state it changes, and three.js forgets its cached state (`resetState`) around it. The
legend and the sliders read the rest: the roles and options present with their colours and times
(`getExtrusionRoles`, `getExtrusionRoleColor`, `getExtrusionRoleEstimatedTime`, `getOptions`,
`getOptionColor`), a view type's colour range (`getColorRange`), the layers' heights and times
(`getLayersZs`, `getLayersEstimatedTimes`), the move slider's stops (`getMoveStops`, one per G-code line
as `GCodeViewer::update_moves_slider` builds them) and, for the tool position window, one vertex
(`getVertex`), the time to its end (`getEstimatedTimeAt`) and the length of its move (`getMoveLength`).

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

### Real slice benchmark

The Release server sliced a 240-sided cylinder (88 mm radius, 102 mm high)
with a fresh data directory and its default profiles. The resulting 49,859,105
bytes of G-code produced 465,554,132 bytes of OVGC across the preview chunks.
The standalone demo rendered all 6,125,705 vertices in headless Chromium
153 with SwiftShader at 1024 × 720. The viewer reported a 1,857 ms load,
491.5 MiB of CPU allocations, 227 MiB of GPU allocations and a 1,218.7 MiB
WASM heap. Load excludes the transfer and first frame. Software rendering
was too slow to establish an interactive frame rate for the full model.

To repeat, join the plate's toolpath chunks in index order and open that
binary in the demo. The main client limits the transfer to 192 MiB on phones, tablets and
low-memory browsers (256 or 512 MiB elsewhere) and shows only complete layers within that budget
for a slice this large.
