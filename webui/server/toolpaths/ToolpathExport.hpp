#pragma once
// The toolpaths of a G-code processor result, converted as the desktop's preview converts them and
// written in the toolpath wire format (webui/protocol/binary.md) for the client's viewer.
#include <cstdint>
#include <ostream>
#include <string>
#include <vector>

#include "GCodeInputData.hpp"
#include "libslic3r/ExtrusionEntity.hpp"

namespace Slic3r {
struct GCodeProcessorResult;

namespace Web {

// What the desktop's preview gets from the result: one entry per move, with the phantom vertices
// that start each path (libvgcode::convert in src/slic3r/GUI/LibVGCode/LibVGCodeWrapper.cpp).
// tool_colors are the filament colours ("#RRGGBB" or "#RRGGBBAA"); color_print_colors those of the
// colour changes, the tool colours when empty, as on the desktop.
libvgcode::GCodeInputData toolpaths_of(const GCodeProcessorResult& result, const std::vector<std::string>& tool_colors,
                                       const std::vector<std::string>& color_print_colors = {});

// The toolpaths' extrusion role (libvgcode::EGCodeExtrusionRole) of one of libslic3r's, as the
// toolpaths and the slice statistics name roles.
unsigned toolpath_role(ExtrusionRole role);

// Writes one OVGC stream in bounded blocks, returning cumulative chunk ends.
// Boundaries prefer whole layers. One unusually large layer may span several chunks.
std::vector<uint64_t> stream_toolpaths(std::ostream& out, libvgcode::GCodeInputData data);

// toolpaths_of() in the wire format.
std::vector<uint8_t> export_toolpaths(const GCodeProcessorResult& result, const std::vector<std::string>& tool_colors,
                                      const std::vector<std::string>& color_print_colors = {});

}} // namespace Slic3r::Web
