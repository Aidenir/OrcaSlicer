#pragma once

#include "GCodeInputData.hpp"

#include <cstddef>

namespace Slic3r { namespace Web {

// Synthetic toolpaths for trying the viewer without a server: a hollow cylinder of
// `layers` layers, each with a travel, an outer and an inner wall, and zig-zag infill,
// in two tools. `segments` sets the detail of a wall, so the vertex count can be scaled
// for performance runs.
libvgcode::GCodeInputData demo_toolpaths(size_t layers, size_t segments);

}} // namespace Slic3r::Web
