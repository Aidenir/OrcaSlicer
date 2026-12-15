// libslic3r references nanosvg's header-only implementation; each executable provides it once.
#define NANOSVG_IMPLEMENTATION
#include "nanosvg/nanosvg.h"
#define NANOSVGRAST_IMPLEMENTATION
#include "nanosvg/nanosvgrast.h"

#include "ToolpathExport.hpp"
#include "ToolpathFormat.hpp"

#include "GCodeInputData.hpp"
#include "PathVertex.hpp"
#include "Types.hpp"

#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/GCode/GCodeProcessor.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Point.hpp"
#include "libslic3r/Print.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/TriangleMesh.hpp"

#include <boost/filesystem/operations.hpp>
#include <boost/filesystem/path.hpp>

#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_floating_point.hpp>
#include <catch2/matchers/catch_matchers_string.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <set>
#include <sstream>
#include <string>
#include <vector>

using namespace Slic3r;
using Catch::Matchers::WithinAbs;

namespace {

constexpr double CUBE_SIZE    = 20.;
constexpr double CUBE_HEIGHT  = 10.;
constexpr double LAYER_HEIGHT = 0.2;

// A 20 x 20 x 10 mm box sliced at 0.2 mm, first layer included: 50 layers, centred on the bed.
struct SlicedBox
{
    GCodeProcessorResult result;
    Vec2d                centre;

    SlicedBox()
    {
        DynamicPrintConfig config = DynamicPrintConfig::full_print_config();
        config.set_deserialize_strict({{"layer_height", LAYER_HEIGHT},
                                       {"initial_layer_print_height", LAYER_HEIGHT},
                                       {"filament_colour", "#FF0000"},
                                       {"layer_change_gcode", "G92 E0\n"}}); // validate() wants relative E reset
        Model        model;
        ModelObject* object = model.add_object();
        object->add_volume(make_cube(CUBE_SIZE, CUBE_SIZE, CUBE_HEIGHT));
        object->add_instance();
        object->ensure_on_bed();
        centre = BoundingBoxf(config.option<ConfigOptionPoints>("printable_area")->values).center();
        model.center_instances_around_point(centre);

        Print print;
        print.apply(model, config);
        REQUIRE_THAT(print.validate().string, Catch::Matchers::Equals(std::string()));
        print.set_status_silent();
        print.process();
        const boost::filesystem::path gcode = boost::filesystem::temp_directory_path() /
                                              boost::filesystem::unique_path("webui-toolpaths-%%%%%%%%.gcode");
        print.export_gcode(gcode.string(), &result, nullptr);
        boost::filesystem::remove(gcode);
    }
};

} // namespace

TEST_CASE("A slice's toolpaths survive the wire format", "[ToolpathExport]")
{
    const SlicedBox                 box;
    const libvgcode::GCodeInputData converted = Web::toolpaths_of(box.result, {"#FF0000"});
    const std::vector<uint8_t>      bytes     = Web::export_toolpaths(box.result, {"#FF0000"});
    REQUIRE(converted.vertices.size() > box.result.moves.size() / 2);

    const libvgcode::GCodeInputData read = Web::read_toolpaths(bytes.data(), bytes.size());
    REQUIRE(read.vertices.size() == converted.vertices.size());
    CHECK(read.tools_colors == converted.tools_colors);
    CHECK(read.color_print_colors == converted.color_print_colors);
    CHECK(read.layers_closed == converted.layers_closed);
    CHECK(read.spiral_vase_mode == converted.spiral_vase_mode);
    // Writing what was read gives the same bytes: every field of every vertex came back.
    CHECK(Web::write_toolpaths(read) == bytes);
}

TEST_CASE("The toolpaths are those of the print", "[ToolpathExport]")
{
    const SlicedBox                 box;
    const libvgcode::GCodeInputData data = Web::toolpaths_of(box.result, {"#FF0000"});

    std::set<uint32_t> layers;
    float              min_z = 1e9f, max_z = -1e9f;
    size_t             outer_walls = 0;
    for (const libvgcode::PathVertex& v : data.vertices) {
        if (v.type != libvgcode::EMoveType::Extrude)
            continue;
        layers.insert(v.layer_id);
        min_z = std::min(min_z, v.position[2]);
        max_z = std::max(max_z, v.position[2]);
        if (v.role == libvgcode::EGCodeExtrusionRole::ExternalPerimeter) {
            ++outer_walls;
            // the outer wall runs inside the box's outline, centred on the bed
            CHECK(std::abs(v.position[0] - box.centre.x()) <= CUBE_SIZE / 2);
            CHECK(std::abs(v.position[1] - box.centre.y()) <= CUBE_SIZE / 2);
        }
    }
    CHECK(layers.size() == size_t(CUBE_HEIGHT / LAYER_HEIGHT + 0.5));
    CHECK_THAT(min_z, WithinAbs(LAYER_HEIGHT, 1e-4));
    CHECK_THAT(max_z, WithinAbs(CUBE_HEIGHT, 1e-4));
    CHECK(outer_walls > 0);
}

TEST_CASE("Filament colours are drawn as on the desktop", "[ToolpathExport]")
{
    // an opaque colour as it is, each channel at least 48 (LibVGCodeWrapper.cpp); black lifted to grey,
    // so that the shading shows (3DScene.cpp)
    const libvgcode::GCodeInputData data = Web::toolpaths_of(GCodeProcessorResult{}, {"#FF0000", "#000000"});
    REQUIRE(data.tools_colors.size() == 2);
    CHECK(data.tools_colors[0] == libvgcode::ColorWithAlpha{255, 48, 48, 255});
    CHECK(data.tools_colors[1][0] == data.tools_colors[1][1]);
    CHECK(data.tools_colors[1][0] > 0);
    CHECK(data.tools_colors[1][3] == 255);
    // without colour changes, they take the tool colours
    CHECK(data.color_print_colors == data.tools_colors);
}

TEST_CASE("Chunked OVGC is byte-identical across layers and oversized layers", "[ToolpathExport]")
{
    libvgcode::GCodeInputData data;
    data.layers_closed = {0, 1, 2};
    data.vertices.resize(50000);
    for (size_t i = 0; i < data.vertices.size(); ++i)
        data.vertices[i].layer_id = i < 10000 ? 0 : i < 40000 ? 1 : 2;
    const auto original = Web::write_toolpaths(data);
    std::ostringstream stream;
    const auto ends = Web::stream_toolpaths(stream, std::move(data));
    REQUIRE(ends.size() >= 4);
    CHECK(ends.front() == 36 + 10000 * 76);
    CHECK(ends.back() == original.size());
    const auto bytes = stream.str();
    CHECK(std::vector<uint8_t>(bytes.begin(), bytes.end()) == original);
}
