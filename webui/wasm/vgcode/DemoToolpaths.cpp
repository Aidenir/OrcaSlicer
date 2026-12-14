#include "DemoToolpaths.hpp"

#include "PathVertex.hpp"
#include "Types.hpp"

#include <cmath>
#include <cstdint>

namespace Slic3r { namespace Web {

libvgcode::GCodeInputData demo_toolpaths(size_t layers, size_t segments)
{
    using namespace libvgcode;
    constexpr float pi           = 3.14159265f;
    constexpr float layer_height = 0.2f;
    constexpr float width        = 0.45f;
    constexpr float center       = 128.f;

    GCodeInputData data;
    data.tools_colors       = {{0, 150, 136, 255}, {255, 111, 0, 255}};
    data.color_print_colors = data.tools_colors;
    data.vertices.reserve(layers * (segments * 2 + 64));

    float    time = 0.f;
    uint32_t gcode_id = 0;
    auto add = [&](float x, float y, float z, EMoveType type, EGCodeExtrusionRole role, uint32_t layer, uint8_t tool,
                   float feedrate) {
        PathVertex v;
        v.position         = {x, y, z};
        v.height           = layer_height;
        v.width            = type == EMoveType::Extrude ? width : 0.f;
        v.feedrate         = feedrate;
        v.actual_feedrate  = feedrate;
        v.mm3_per_mm       = type == EMoveType::Extrude ? width * layer_height : 0.f;
        v.fan_speed        = layer == 0 ? 0.f : 100.f;
        v.temperature      = layer == 0 ? 220.f : 210.f;
        v.role             = role;
        v.type             = type;
        v.gcode_id         = ++gcode_id;
        v.layer_id         = layer;
        v.extruder_id      = tool;
        v.color_id         = tool;
        v.acceleration     = 5000.f;
        time              += 0.02f;
        v.times            = {time, time * 1.1f};
        v.layer_duration   = 10.f;
        data.vertices.push_back(v);
    };

    for (uint32_t layer = 0; layer < layers; ++layer) {
        const float   z    = layer_height * (layer + 1);
        const uint8_t tool = (layer / 20) % 2;
        // The radius changes with height, so the object has overhangs and a waist.
        const float outer = 20.f + 6.f * std::sin(z / 6.f);
        const float inner = outer - 2 * width;
        add(center + outer, center, z, EMoveType::Travel, EGCodeExtrusionRole::None, layer, tool, 300.f);
        for (const auto& [radius, role] : {std::pair{outer, EGCodeExtrusionRole::ExternalPerimeter},
                                           std::pair{inner, EGCodeExtrusionRole::Perimeter}}) {
            add(center + radius, center, z, EMoveType::Travel, EGCodeExtrusionRole::None, layer, tool, 300.f);
            for (size_t i = 1; i <= segments; ++i) {
                const float a = 2 * pi * float(i) / float(segments);
                add(center + radius * std::cos(a), center + radius * std::sin(a), z, EMoveType::Extrude, role, layer, tool, 60.f);
            }
        }
        // Zig-zag infill inside the inner wall, solid on the first and last layers.
        const bool  solid = layer < 3 || layer + 3 >= layers;
        const float r     = inner - width;
        const float step  = solid ? width : 4.f;
        const auto  role  = solid ? EGCodeExtrusionRole::SolidInfill : EGCodeExtrusionRole::InternalInfill;
        bool        first = true;
        bool        flip  = false;
        for (float y = -r + step / 2; y < r; y += step) {
            const float half = std::sqrt(r * r - y * y);
            const float x0 = flip ? half : -half, x1 = flip ? -half : half;
            add(center + x0, center + y, z, first ? EMoveType::Travel : EMoveType::Extrude, first ? EGCodeExtrusionRole::None : role,
                layer, tool, first ? 300.f : 100.f);
            add(center + x1, center + y, z, EMoveType::Extrude, role, layer, tool, 100.f);
            first = false;
            flip  = !flip;
        }
    }
    return data;
}

}} // namespace Slic3r::Web
