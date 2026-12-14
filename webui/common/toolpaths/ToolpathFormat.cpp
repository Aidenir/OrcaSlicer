#include "ToolpathFormat.hpp"

#include "GCodeInputData.hpp"
#include "PathVertex.hpp"
#include "Types.hpp"

#include <array>
#include <cstring>
#include <utility>

namespace Slic3r { namespace Web {

namespace {

constexpr std::array<uint8_t, 4> MAGIC{'O', 'V', 'G', 'C'};
constexpr uint32_t FLAG_SPIRAL_VASE = 1;
constexpr size_t HEADER_SIZE = 4 + 7 * 4;
constexpr size_t VERTEX_SIZE = 76;

static_assert(libvgcode::TIME_MODES_COUNT == 2, "binary.md lays out two time modes per vertex");

class Writer
{
public:
    explicit Writer(std::vector<uint8_t>& out) : m_out(out) {}
    void u8(uint8_t v) { m_out.push_back(v); }
    void u32(uint32_t v)
    {
        for (int i = 0; i < 4; ++i)
            m_out.push_back(uint8_t(v >> (8 * i)));
    }
    void f32(float v)
    {
        uint32_t bits;
        std::memcpy(&bits, &v, sizeof(bits));
        u32(bits);
    }
    void pad4()
    {
        while (m_out.size() % 4 != 0)
            m_out.push_back(0);
    }

private:
    std::vector<uint8_t>& m_out;
};

class Reader
{
public:
    Reader(const uint8_t* bytes, size_t size) : m_bytes(bytes), m_size(size) {}
    void need(size_t n) const
    {
        if (m_size - m_pos < n)
            throw ToolpathFormatError("toolpaths: data cut short");
    }
    uint8_t u8()
    {
        need(1);
        return m_bytes[m_pos++];
    }
    uint32_t u32()
    {
        need(4);
        uint32_t v = 0;
        for (int i = 0; i < 4; ++i)
            v |= uint32_t(m_bytes[m_pos + i]) << (8 * i);
        m_pos += 4;
        return v;
    }
    float f32()
    {
        const uint32_t bits = u32();
        float v;
        std::memcpy(&v, &bits, sizeof(v));
        return v;
    }
    void pad4()
    {
        const size_t n = (4 - m_pos % 4) % 4;
        need(n);
        m_pos += n;
    }
    size_t remaining() const { return m_size - m_pos; }

private:
    const uint8_t* m_bytes;
    size_t         m_size;
    size_t         m_pos{0};
};

void write_palette(Writer& w, const libvgcode::PaletteWithAlpha& palette)
{
    for (const libvgcode::ColorWithAlpha& c : palette)
        for (uint8_t channel : c)
            w.u8(channel);
}

libvgcode::PaletteWithAlpha read_palette(Reader& r, uint32_t count)
{
    r.need(size_t(count) * 4);
    libvgcode::PaletteWithAlpha palette(count);
    for (libvgcode::ColorWithAlpha& c : palette)
        for (uint8_t& channel : c)
            channel = r.u8();
    return palette;
}

} // namespace

std::vector<uint8_t> write_toolpaths(const libvgcode::GCodeInputData& data)
{
    std::vector<uint8_t> out;
    out.reserve(HEADER_SIZE + (data.tools_colors.size() + data.color_print_colors.size()) * 4 + data.layers_closed.size() + 3 +
                data.vertices.size() * VERTEX_SIZE);
    Writer w(out);
    for (uint8_t c : MAGIC)
        w.u8(c);
    w.u32(TOOLPATH_FORMAT_VERSION);
    w.u32(data.spiral_vase_mode ? FLAG_SPIRAL_VASE : 0);
    w.u32(uint32_t(data.vertices.size()));
    w.u32(uint32_t(data.tools_colors.size()));
    w.u32(uint32_t(data.color_print_colors.size()));
    w.u32(uint32_t(data.layers_closed.size()));
    w.u32(uint32_t(libvgcode::TIME_MODES_COUNT));
    write_palette(w, data.tools_colors);
    write_palette(w, data.color_print_colors);
    for (uint8_t closed : data.layers_closed)
        w.u8(closed);
    w.pad4();
    for (const libvgcode::PathVertex& v : data.vertices) {
        for (float c : v.position)
            w.f32(c);
        w.f32(v.height);
        w.f32(v.width);
        w.f32(v.feedrate);
        w.f32(v.actual_feedrate);
        w.f32(v.mm3_per_mm);
        w.f32(v.fan_speed);
        w.f32(v.temperature);
        for (float t : v.times)
            w.f32(t);
        w.f32(v.layer_duration);
        w.f32(v.pressure_advance);
        w.f32(v.acceleration);
        w.f32(v.jerk);
        w.u32(v.gcode_id);
        w.u32(v.layer_id);
        w.u8(uint8_t(v.role));
        w.u8(uint8_t(v.type));
        w.u8(v.extruder_id);
        w.u8(v.color_id);
    }
    return out;
}

libvgcode::GCodeInputData read_toolpaths(const uint8_t* bytes, size_t size)
{
    Reader r(bytes, size);
    for (uint8_t c : MAGIC)
        if (r.u8() != c)
            throw ToolpathFormatError("toolpaths: not a toolpath dump");
    const uint32_t version = r.u32();
    if (version != TOOLPATH_FORMAT_VERSION)
        throw ToolpathFormatError("toolpaths: unsupported version " + std::to_string(version));
    const uint32_t flags         = r.u32();
    const uint32_t vertices      = r.u32();
    const uint32_t tools         = r.u32();
    const uint32_t color_prints  = r.u32();
    const uint32_t layers_closed = r.u32();
    const uint32_t time_modes    = r.u32();
    if (time_modes != libvgcode::TIME_MODES_COUNT)
        throw ToolpathFormatError("toolpaths: unsupported number of time modes " + std::to_string(time_modes));

    libvgcode::GCodeInputData data;
    data.spiral_vase_mode   = (flags & FLAG_SPIRAL_VASE) != 0;
    data.tools_colors       = read_palette(r, tools);
    data.color_print_colors = read_palette(r, color_prints);
    r.need(layers_closed);
    data.layers_closed.resize(layers_closed);
    for (uint8_t& closed : data.layers_closed)
        closed = r.u8();
    r.pad4();
    if (r.remaining() / VERTEX_SIZE < vertices)
        throw ToolpathFormatError("toolpaths: data cut short");
    data.vertices.resize(vertices);
    for (libvgcode::PathVertex& v : data.vertices) {
        for (float& c : v.position)
            c = r.f32();
        v.height          = r.f32();
        v.width           = r.f32();
        v.feedrate        = r.f32();
        v.actual_feedrate = r.f32();
        v.mm3_per_mm      = r.f32();
        v.fan_speed       = r.f32();
        v.temperature     = r.f32();
        for (float& t : v.times)
            t = r.f32();
        v.layer_duration   = r.f32();
        v.pressure_advance = r.f32();
        v.acceleration     = r.f32();
        v.jerk             = r.f32();
        v.gcode_id         = r.u32();
        v.layer_id         = r.u32();
        const uint8_t role = r.u8();
        const uint8_t type = r.u8();
        if (role >= libvgcode::GCODE_EXTRUSION_ROLES_COUNT || type >= libvgcode::MOVE_TYPES_COUNT)
            throw ToolpathFormatError("toolpaths: unknown extrusion role or move type");
        v.role        = libvgcode::EGCodeExtrusionRole(role);
        v.type        = libvgcode::EMoveType(type);
        v.extruder_id = r.u8();
        v.color_id    = r.u8();
    }
    if (r.remaining() != 0)
        throw ToolpathFormatError("toolpaths: trailing data");
    return data;
}

}} // namespace Slic3r::Web
