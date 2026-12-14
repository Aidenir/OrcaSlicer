#include "ToolpathFormat.hpp"

#include "GCodeInputData.hpp"
#include "PathVertex.hpp"
#include "Types.hpp"

#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <cstring>
#include <vector>

using namespace Slic3r::Web;

namespace {

libvgcode::GCodeInputData sample()
{
    libvgcode::GCodeInputData data;
    data.spiral_vase_mode   = true;
    data.tools_colors       = {{255, 0, 0, 255}, {0, 150, 136, 128}};
    data.color_print_colors = {{1, 2, 3, 4}};
    data.layers_closed      = {1, 3, 0};
    for (uint32_t i = 0; i < 3; ++i) {
        libvgcode::PathVertex v;
        v.position         = {1.5f * i, -2.25f, 0.2f * (i + 1)};
        v.height           = 0.2f;
        v.width            = 0.45f;
        v.feedrate         = 60.f + i;
        v.actual_feedrate  = 55.f;
        v.mm3_per_mm       = 0.0625f;
        v.fan_speed        = 100.f;
        v.temperature      = 215.f;
        v.times            = {0.5f * i, 0.75f * i};
        v.layer_duration   = 12.f;
        v.pressure_advance = 0.025f;
        v.acceleration     = 5000.f;
        v.jerk             = 9.f;
        v.gcode_id         = 1000 + i;
        v.layer_id         = i;
        v.role             = i == 0 ? libvgcode::EGCodeExtrusionRole::None : libvgcode::EGCodeExtrusionRole::ExternalPerimeter;
        v.type             = i == 0 ? libvgcode::EMoveType::Travel : libvgcode::EMoveType::Extrude;
        v.extruder_id      = uint8_t(i);
        v.color_id         = uint8_t(i + 1);
        data.vertices.push_back(v);
    }
    return data;
}

bool same(const libvgcode::PathVertex& a, const libvgcode::PathVertex& b)
{
    return a.position == b.position && a.height == b.height && a.width == b.width && a.feedrate == b.feedrate &&
           a.actual_feedrate == b.actual_feedrate && a.mm3_per_mm == b.mm3_per_mm && a.fan_speed == b.fan_speed &&
           a.temperature == b.temperature && a.times == b.times && a.layer_duration == b.layer_duration &&
           a.pressure_advance == b.pressure_advance && a.acceleration == b.acceleration && a.jerk == b.jerk &&
           a.gcode_id == b.gcode_id && a.layer_id == b.layer_id && a.role == b.role && a.type == b.type &&
           a.extruder_id == b.extruder_id && a.color_id == b.color_id;
}

} // namespace

TEST_CASE("Toolpaths survive the round trip", "[toolpaths]")
{
    const libvgcode::GCodeInputData in    = sample();
    const std::vector<uint8_t>      bytes = write_toolpaths(in);
    // Header, two palettes, three layer flags padded to four, three vertices (binary.md).
    CHECK(bytes.size() == 32 + 3 * 4 + 4 + 3 * 76);

    const libvgcode::GCodeInputData out = read_toolpaths(bytes.data(), bytes.size());
    CHECK(out.spiral_vase_mode);
    CHECK(out.tools_colors == in.tools_colors);
    CHECK(out.color_print_colors == in.color_print_colors);
    CHECK(out.layers_closed == in.layers_closed);
    REQUIRE(out.vertices.size() == in.vertices.size());
    for (size_t i = 0; i < in.vertices.size(); ++i)
        CHECK(same(out.vertices[i], in.vertices[i]));
}

TEST_CASE("The header is little-endian", "[toolpaths]")
{
    const std::vector<uint8_t> bytes = write_toolpaths(sample());
    CHECK(std::memcmp(bytes.data(), "OVGC", 4) == 0);
    CHECK(bytes[4] == TOOLPATH_FORMAT_VERSION);
    CHECK(bytes[5] == 0);
    CHECK(bytes[8] == 1);  // spiral vase flag
    CHECK(bytes[12] == 3); // vertex count
    CHECK(bytes[28] == 2); // time modes
}

TEST_CASE("Empty toolpaths", "[toolpaths]")
{
    const std::vector<uint8_t> bytes = write_toolpaths(libvgcode::GCodeInputData{});
    CHECK(bytes.size() == 32);
    const libvgcode::GCodeInputData out = read_toolpaths(bytes.data(), bytes.size());
    CHECK(out.vertices.empty());
    CHECK_FALSE(out.spiral_vase_mode);
}

TEST_CASE("Bad data is refused", "[toolpaths]")
{
    const std::vector<uint8_t> good = write_toolpaths(sample());

    SECTION("cut short anywhere")
    {
        for (size_t size = 0; size < good.size(); ++size)
            CHECK_THROWS_AS(read_toolpaths(good.data(), size), ToolpathFormatError);
    }
    SECTION("trailing data")
    {
        std::vector<uint8_t> bytes = good;
        bytes.push_back(0);
        CHECK_THROWS_AS(read_toolpaths(bytes.data(), bytes.size()), ToolpathFormatError);
    }
    SECTION("wrong magic or version")
    {
        std::vector<uint8_t> bytes = good;
        bytes[0]                   = 'X';
        CHECK_THROWS_AS(read_toolpaths(bytes.data(), bytes.size()), ToolpathFormatError);
        bytes    = good;
        bytes[4] = 2;
        CHECK_THROWS_AS(read_toolpaths(bytes.data(), bytes.size()), ToolpathFormatError);
    }
    SECTION("unknown role")
    {
        std::vector<uint8_t> bytes = good;
        bytes[bytes.size() - 4]    = 200;
        CHECK_THROWS_AS(read_toolpaths(bytes.data(), bytes.size()), ToolpathFormatError);
    }
    SECTION("a vertex count larger than the data")
    {
        std::vector<uint8_t> bytes = good;
        bytes[15]                  = 0x7f;
        CHECK_THROWS_AS(read_toolpaths(bytes.data(), bytes.size()), ToolpathFormatError);
    }
}
