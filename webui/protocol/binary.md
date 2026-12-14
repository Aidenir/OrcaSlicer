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

The format is uncompressed: the server sends it with HTTP compression. About 75 bytes a move makes a
plate of 1.8 million moves (a G-code file of roughly 50 MB) 130 MB before compression.
