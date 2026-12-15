#include "ToolpathExport.hpp"

#include <algorithm>

#include "ToolpathFormat.hpp"
#include "slic3r/GUI/LibVGCode/LibVGCodeWrapper.hpp"
#include "libslic3r/GCode/GCodeProcessor.hpp"
#include "Viewer.hpp"

namespace Slic3r { namespace Web {

unsigned toolpath_role(ExtrusionRole role) { return unsigned(libvgcode::convert(role)); }

libvgcode::GCodeInputData toolpaths_of(const GCodeProcessorResult& result, const std::vector<std::string>& tool_colors,
                                       const std::vector<std::string>& color_print_colors)
{
    // convert() takes the viewer it would load into but reads nothing from it. Constructing one
    // touches no OpenGL: that starts at Viewer::init().
    static const libvgcode::Viewer viewer;
    return libvgcode::convert(result, tool_colors, color_print_colors, viewer);
}

std::vector<uint64_t> stream_toolpaths(std::ostream& out, libvgcode::GCodeInputData data)
{
    // Use the canonical encoder for the metadata and each batch of vertices.
    // Avoid a second plate-sized vector while writing the slice to disk.
    static_assert(TOOLPATH_FORMAT_VERSION == 1);
    constexpr size_t header_size = 32, vertex_size = 76, chunk_size = 1u << 20;
    auto vertices = std::move(data.vertices);
    data.vertices.clear();
    auto header = write_toolpaths(data);
    if (header.size() > chunk_size || vertices.size() > UINT32_MAX)
        throw ToolpathFormatError("Preview data exceeds the OVGC format limits.");
    for (unsigned i = 0; i < 4; ++i)
        header[12 + i] = uint8_t(vertices.size() >> (8 * i));
    out.write(reinterpret_cast<const char*>(header.data()), header.size());
    uint64_t offset = header.size();
    std::vector<uint64_t> ends;
    libvgcode::GCodeInputData batch;
    constexpr size_t block = chunk_size / vertex_size;
    for (size_t start = 0; start < vertices.size();) {
        size_t end = std::min(vertices.size(), start + block);
        // Keep at least half a block when splitting inside a very long layer.
        if (end < vertices.size()) {
            size_t boundary = end;
            while (boundary > start + block / 2 && vertices[boundary - 1].layer_id == vertices[end].layer_id)
                --boundary;
            if (boundary > start + block / 2)
                end = boundary;
        }
        batch.vertices.assign(vertices.begin() + start, vertices.begin() + end);
        const auto bytes = write_toolpaths(batch);
        out.write(reinterpret_cast<const char*>(bytes.data() + header_size), bytes.size() - header_size);
        offset += bytes.size() - header_size;
        ends.push_back(offset);
        start = end;
    }
    if (ends.empty())
        ends.push_back(offset);
    if (!out)
        throw ToolpathFormatError("Cannot write the preview.");
    return ends;
}

std::vector<uint8_t> export_toolpaths(const GCodeProcessorResult& result, const std::vector<std::string>& tool_colors,
                                      const std::vector<std::string>& color_print_colors)
{
    return write_toolpaths(toolpaths_of(result, tool_colors, color_print_colors));
}

}} // namespace Slic3r::Web
