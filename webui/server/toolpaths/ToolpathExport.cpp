#include "ToolpathExport.hpp"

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

std::vector<uint8_t> export_toolpaths(const GCodeProcessorResult& result, const std::vector<std::string>& tool_colors,
                                      const std::vector<std::string>& color_print_colors)
{
    return write_toolpaths(toolpaths_of(result, tool_colors, color_print_colors));
}

}} // namespace Slic3r::Web
