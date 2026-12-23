# Binary formats

## Toolpaths

The toolpaths of a sliced plate, as the client's G-code viewer draws them: libvgcode's
`GCodeInputData` (`src/libvgcode/include/GCodeInputData.hpp`), which the desktop builds from the
`GCodeProcessorResult` in `LibVGCodeWrapper.cpp`. The server builds it with that same file, compiled
unmodified (`server/toolpaths/ToolpathExport.cpp`); it writes the data and the WebAssembly build of
libvgcode reads it with the same code (`common/toolpaths/ToolpathFormat.cpp`), so the client draws
exactly what the desktop would.

Little-endian throughout; `f32` is an IEEE 754 single.

| Offset | Type | Field |
|---|---|---|
| 0 | 4 bytes | Magic `OVGC` |
| 4 | u32 | Format version, `1` |
| 8 | u32 | Flags: bit 0, spiral vase mode |
| 12 | u32 | Vertex count *V* |
| 16 | u32 | Tool colour count *T* |
| 20 | u32 | Colour-print colour count *C* |
| 24 | u32 | Layer flag count *L* |
| 28 | u32 | Time modes per vertex, `2` (normal, stealth) |
| 32 | *T* × 4 bytes | Tool colours, RGBA; alpha below 255 marks a translucent filament |
| | *C* × 4 bytes | Colour-print colours, RGBA |
| | *L* bytes | `layers_closed`: per layer, bit 0 closed from above, bit 1 closed from below |
| | 0–3 bytes | Zero padding to a multiple of 4 |
| | *V* × 76 bytes | Vertices |

A vertex (`libvgcode::PathVertex`), in order:

| Bytes | Type | Field |
|---|---|---|
| 12 | 3 × f32 | Position x, y, z (mm) |
| 4 | f32 | Height (mm) |
| 4 | f32 | Width (mm) |
| 4 | f32 | Feedrate (mm/s) |
| 4 | f32 | Actual feedrate (mm/s) |
| 4 | f32 | mm³ per mm |
| 4 | f32 | Fan speed (%) |
| 4 | f32 | Temperature (°C) |
| 8 | 2 × f32 | Time at this vertex in each time mode (s) |
| 4 | f32 | Layer duration (s) |
| 4 | f32 | Pressure advance |
| 4 | f32 | Acceleration (mm/s²) |
| 4 | f32 | Jerk (mm/s) |
| 4 | u32 | G-code line id |
| 4 | u32 | Layer id |
| 1 | u8 | Extrusion role (`libvgcode::EGCodeExtrusionRole`) |
| 1 | u8 | Move type (`libvgcode::EMoveType`) |
| 1 | u8 | Extruder id |
| 1 | u8 | Colour id |

A reader refuses another magic or version, more than two time modes, an unknown role or move type,
data that ends early, and bytes after the last vertex. The enums' values are libvgcode's; a value
added upstream is appended, so the version changes only when a field is added or changes meaning.

### Progressive download

A completed slice includes an opaque `slice_id` and `toolpath_ends`, exclusive cumulative
byte offsets. Fetch `/api/v1/projects/{id}/plates/{plate}/toolpaths/{slice_id}/{chunk}`
in order from chunk zero. The first chunk includes the header. Each block contains at most
1 MiB of vertices and prefers a layer boundary. The first block can also contain up to 1 MiB
of metadata. Concatenation reproduces the original file. HTTP 409 means the slice changed.
The single-file endpoint remains available for clients downloading up to 192 MiB.

The browser renders provisional files by dropping the final potentially incomplete layer and
adjusting the vertex count on a copy. Editing waits for the full file. Downloads stop at an input
budget and report a partial view for larger files. The client chooses the budget: 192 MiB on phones,
tablets and browsers reporting under 4 GB of memory, otherwise 256 MiB, or 512 MiB when the browser
reports 8 GB. Sizes above 192 MiB must use the chunk endpoint, as the single-file one refuses them.
The renderer also uses memory for decoded vertices and GPU buffers, about four times the file. Export
and print always use the full server-side G-code.

### Independent preview sections

When the slice includes `preview_pages`, request
`/api/v1/projects/{id}/plates/{plate}/preview/{slice_id}/{section}`.
The section is `overview` or a zero-based page index. Each response is a standalone
OVGC stream. Both section and chunk routes support `?deflate=1` for HTTP deflate
compression when smaller. Sizes and offsets always refer to decoded bytes.

A chunk also supports `?pack=1`, for paths where a proxy undoes HTTP compression (Home Assistant's
ingress inflates it, so the whole preview would cross the network unpacked). When smaller, the body
is a zlib stream and the `X-Orca-Pack: shuffle76-zlib` header is set, with no `Content-Encoding`.
Inflated, it holds the byte planes of the whole 76-byte vertices (byte 0 of every vertex, then byte 1,
and so on) followed by the remaining bytes. A body as long as the chunk is the chunk itself.
`?pack=1&count=N` (2 to 16) sends chunks `i` to `i+N-1` as one such body, because every request through a
proxy costs a round trip. The client asks for 1, 2, 4, 8 and then 16 chunks at a time.

The sampled overview has `preview_overview_size` bytes and one synthetic layer.
A page has `size` bytes including `preview_header_size` bytes of metadata. Its
`first` and `last` are inclusive zero-based layer IDs. The page starts at vertex
`begin` and includes up to 64,000 new vertices. Each page after the first repeats
one vertex to preserve the incoming segment. Layer IDs and flags are rebased to
the first layer of the page, with the repeated vertex clamped to layer zero.
G-code line IDs stay global. Large layers can span multiple pages.

## Meshes

The triangle mesh of one volume of a project, in the volume's own coordinates: the scene graph
(`GET /api/v1/projects/{id}`) gives the transforms that place it. Served by content hash from
`/api/v1/blobs/{hash}`, so a mesh shared by several volumes or unchanged by an operation is fetched
once, and the browser may cache it for good. Written by `server/project/MeshBlob.cpp`.

A volume may also supply `draft_mesh` and `display_mesh` hashes in the same format.
They identify progressively finer display approximations in the same coordinates.
Face numbers refer only to the original `mesh`. Use that hash for editing and measurement.

Little-endian throughout.

| Offset | Type | Field |
|---|---|---|
| 0 | 4 bytes | Magic `OMSH` |
| 4 | u32 | Format version, `1` |
| 8 | u32 | Vertex count *V* |
| 12 | u32 | Triangle count *T* |
| 16 | *V* × 3 × f32 | Vertex positions x, y, z (mm) |
| | *T* × 3 × u32 | Triangles: the indices of their vertices, counter-clockwise seen from outside |
