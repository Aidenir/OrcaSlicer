// JavaScript binding of libvgcode's Viewer for the web client (embind). A VGCodeViewer owns a
// WebGL2 context on one canvas, the libvgcode Viewer drawing into it, and the shadow map the
// desktop's GLCanvas3D would otherwise provide.

#include "DemoToolpaths.hpp"
#include "ToolpathFormat.hpp"

#include "ColorRange.hpp"
#include "GCodeInputData.hpp"
#include "PathVertex.hpp"
#include "Types.hpp"
#include "Viewer.hpp"

#include <GLES3/gl3.h>
#include <emscripten/bind.h>
#include <emscripten/html5.h>
#include <emscripten/val.h>

#include <algorithm>
#include <array>
#include <cfloat>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

using emscripten::val;

namespace {

using libvgcode::Mat4x4;
using libvgcode::Vec3;

// The texture unit the desktop gives the shadow map (GLCanvas3D::_render_gcode).
constexpr int    SHADOW_TEXTURE_UNIT = 4;
constexpr GLsizei SHADOW_MAP_SIZE    = 2048;
constexpr float  SHADOW_INTENSITY    = 0.35f;

Mat4x4 to_mat4(const val& array)
{
    if (array["length"].as<unsigned>() != 16)
        throw std::invalid_argument("expected 16 numbers, a column-major 4x4 matrix");
    Mat4x4 m;
    for (unsigned i = 0; i < 16; ++i)
        m[i] = array[i].as<float>();
    return m;
}

Vec3 normalized(const Vec3& v)
{
    const float length = std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    return length > 0.f ? Vec3{v[0] / length, v[1] / length, v[2] / length} : Vec3{0.f, 0.f, 1.f};
}

Vec3 cross(const Vec3& a, const Vec3& b)
{
    return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]};
}

float dot(const Vec3& a, const Vec3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

// Column-major product a * b.
Mat4x4 multiply(const Mat4x4& a, const Mat4x4& b)
{
    Mat4x4 r{};
    for (int c = 0; c < 4; ++c)
        for (int row = 0; row < 4; ++row)
            for (int k = 0; k < 4; ++k)
                r[c * 4 + row] += a[k * 4 + row] * b[c * 4 + k];
    return r;
}

val interval(const libvgcode::Interval& range)
{
    val out = val::array();
    out.call<void>("push", double(range[0]));
    out.call<void>("push", double(range[1]));
    return out;
}

class VGCodeViewer
{
public:
    // selector: a CSS selector of the canvas, such as "#preview".
    explicit VGCodeViewer(const std::string& selector) : m_selector(selector)
    {
        EmscriptenWebGLContextAttributes attrs;
        emscripten_webgl_init_context_attributes(&attrs);
        attrs.majorVersion = 2;
        attrs.minorVersion = 0;
        attrs.depth        = EM_TRUE;
        attrs.stencil      = EM_TRUE;
        attrs.antialias    = EM_TRUE;
        attrs.alpha        = EM_FALSE;
        m_context          = emscripten_webgl_create_context(selector.c_str(), &attrs);
        if (m_context <= 0)
            throw std::runtime_error("cannot create a WebGL2 context on " + selector);
        make_current();
        m_viewer.init(reinterpret_cast<const char*>(glGetString(GL_VERSION)));
    }

    ~VGCodeViewer()
    {
        make_current();
        if (m_shadow_texture != 0)
            glDeleteTextures(1, &m_shadow_texture);
        if (m_shadow_fbo != 0)
            glDeleteFramebuffers(1, &m_shadow_fbo);
        m_viewer.shutdown();
        emscripten_webgl_destroy_context(m_context);
    }

    // bytes: a Uint8Array in the format of webui/protocol/binary.md.
    void load(const val& bytes)
    {
        const size_t         size = bytes["length"].as<size_t>();
        std::vector<uint8_t> buffer(size);
        val(emscripten::typed_memory_view(size, buffer.data())).call<void>("set", bytes);
        load_data(Slic3r::Web::read_toolpaths(buffer.data(), buffer.size()));
    }

    // Synthetic toolpaths, for trying the viewer without a server (DemoToolpaths.hpp).
    void load_demo(unsigned layers, unsigned segments) { load_data(Slic3r::Web::demo_toolpaths(layers, segments)); }

    // The same synthetic toolpaths in the binary format, to time the reader.
    static val demo_bytes(unsigned layers, unsigned segments)
    {
        const std::vector<uint8_t> bytes = Slic3r::Web::write_toolpaths(Slic3r::Web::demo_toolpaths(layers, segments));
        val out = val::global("Uint8Array").new_(bytes.size());
        out.call<void>("set", val(emscripten::typed_memory_view(bytes.size(), bytes.data())));
        return out;
    }

    // Draws one frame: view and projection are column-major 4x4 matrices, width and height the
    // drawing buffer's size, background an [r, g, b] in 0..1. With background null the toolpaths are
    // drawn over what the frame holds, depth included: the client draws the bed first with three.js
    // in the same WebGL context, as GLCanvas3D draws the bed before the G-code.
    void render(const val& view, const val& projection, int width, int height, const val& background)
    {
        make_current();
        const Mat4x4 view_matrix = to_mat4(view);
        const Mat4x4 projection_matrix = to_mat4(projection);

        if (m_shadows && m_viewer.get_vertices_count() > 0) {
            // As the desktop's static light: the map stays until the casters change.
            const size_t signature = casters_signature();
            if (signature != m_shadow_signature) {
                render_shadow_map();
                m_shadow_signature = signature;
            }
        } else
            m_viewer.set_shadow_map(SHADOW_TEXTURE_UNIT, Mat4x4{}, 0.f, 0.f);

        // The light, in eye space, as the shader expects it.
        const Vec3 to_light = m_light_dir;
        m_viewer.set_light_top_dir(normalized({
            view_matrix[0] * to_light[0] + view_matrix[4] * to_light[1] + view_matrix[8] * to_light[2],
            view_matrix[1] * to_light[0] + view_matrix[5] * to_light[1] + view_matrix[9] * to_light[2],
            view_matrix[2] * to_light[0] + view_matrix[6] * to_light[1] + view_matrix[10] * to_light[2],
        }));

        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        glViewport(0, 0, width, height);
        if (!background.isNull() && !background.isUndefined()) {
            glClearColor(background[0].as<float>(), background[1].as<float>(), background[2].as<float>(), 1.f);
            glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT | GL_STENCIL_BUFFER_BIT);
        }
        glEnable(GL_DEPTH_TEST);
        glDepthFunc(GL_LESS);
        glDepthMask(GL_TRUE);
        if (m_shadows) {
            glActiveTexture(GL_TEXTURE0 + SHADOW_TEXTURE_UNIT);
            glBindTexture(GL_TEXTURE_2D, m_shadow_texture);
            glActiveTexture(GL_TEXTURE0);
        }
        m_viewer.render(view_matrix, projection_matrix);
    }

    void set_shadows(bool on)
    {
        m_shadows          = on;
        m_shadow_signature = 0;
    }
    bool get_shadows() const { return m_shadows; }
    void set_tone(float exposure, float saturation) { m_viewer.set_tone(exposure, saturation); }
    void set_gloss(bool on) { m_viewer.set_gloss(on); }
    void set_clipping_plane(float a, float b, float c, float d)
    {
        m_clipping_plane = {a, b, c, d};
        m_viewer.set_clipping_plane(m_clipping_plane);
    }

    unsigned get_view_type() const { return unsigned(m_viewer.get_view_type()); }
    void     set_view_type(unsigned type) { m_viewer.set_view_type(checked<libvgcode::EViewType>(type, libvgcode::VIEW_TYPES_COUNT)); }

    unsigned get_layers_count() const { return unsigned(m_viewer.get_layers_count()); }
    val      get_layers_view_range() const { return interval(m_viewer.get_layers_view_range()); }
    void     set_layers_view_range(unsigned min, unsigned max) { m_viewer.set_layers_view_range(min, max); }
    bool     is_top_layer_only() const { return m_viewer.is_top_layer_only_view_range(); }
    void     toggle_top_layer_only() { m_viewer.toggle_top_layer_only_view_range(); }
    val      get_view_full_range() const { return interval(m_viewer.get_view_full_range()); }
    val      get_view_enabled_range() const { return interval(m_viewer.get_view_enabled_range()); }
    val      get_view_visible_range() const { return interval(m_viewer.get_view_visible_range()); }
    void     set_view_visible_range(unsigned min, unsigned max) { m_viewer.set_view_visible_range(min, max); }

    bool is_extrusion_role_visible(unsigned role) const
    {
        return m_viewer.is_extrusion_role_visible(checked<libvgcode::EGCodeExtrusionRole>(role, libvgcode::GCODE_EXTRUSION_ROLES_COUNT));
    }
    void toggle_extrusion_role_visibility(unsigned role)
    {
        m_viewer.toggle_extrusion_role_visibility(checked<libvgcode::EGCodeExtrusionRole>(role, libvgcode::GCODE_EXTRUSION_ROLES_COUNT));
    }
    bool is_option_visible(unsigned option) const
    {
        return m_viewer.is_option_visible(checked<libvgcode::EOptionType>(option, libvgcode::OPTION_TYPES_COUNT));
    }
    void toggle_option_visibility(unsigned option)
    {
        m_viewer.toggle_option_visibility(checked<libvgcode::EOptionType>(option, libvgcode::OPTION_TYPES_COUNT));
    }

    // [min x, min y, min z, max x, max y, max z] of everything drawn.
    val get_bounding_box() const
    {
        const libvgcode::AABox box = m_viewer.get_bounding_box();
        val out = val::array();
        for (const Vec3& corner : box)
            for (float c : corner)
                out.call<void>("push", c);
        return out;
    }

    unsigned get_time_mode() const { return unsigned(m_viewer.get_time_mode()); }
    void     set_time_mode(unsigned mode) { m_viewer.set_time_mode(checked<libvgcode::ETimeMode>(mode, libvgcode::TIME_MODES_COUNT)); }
    bool     is_spiral_vase_mode() const { return m_viewer.is_spiral_vase_mode(); }

    // What the legend lists (GCodeViewer::render_legend): the roles and options the toolpaths have,
    // their colours as [r, g, b] in 0..255, and their share of the estimated time.
    val get_extrusion_roles() const
    {
        val out = val::array();
        for (libvgcode::EGCodeExtrusionRole role : m_viewer.get_extrusion_roles())
            out.call<void>("push", unsigned(role));
        return out;
    }
    val get_extrusion_role_color(unsigned role) const
    {
        return color(m_viewer.get_extrusion_role_color(checked<libvgcode::EGCodeExtrusionRole>(role, libvgcode::GCODE_EXTRUSION_ROLES_COUNT)));
    }
    float get_extrusion_role_estimated_time(unsigned role) const
    {
        return m_viewer.get_extrusion_role_estimated_time(checked<libvgcode::EGCodeExtrusionRole>(role, libvgcode::GCODE_EXTRUSION_ROLES_COUNT));
    }
    float get_travels_estimated_time() const { return m_viewer.get_travels_estimated_time(); }
    val   get_options() const
    {
        val out = val::array();
        for (libvgcode::EOptionType option : m_viewer.get_options())
            out.call<void>("push", unsigned(option));
        return out;
    }
    val get_option_color(unsigned option) const
    {
        return color(m_viewer.get_option_color(checked<libvgcode::EOptionType>(option, libvgcode::OPTION_TYPES_COUNT)));
    }
    // {values, palette}: the values the legend lists for a view type, from the lowest, and the
    // colour of each (libvgcode's ColorRange, read as GCodeViewer's append_range reads it).
    val get_color_range(unsigned type) const
    {
        const libvgcode::ColorRange& range = m_viewer.get_color_range(checked<libvgcode::EViewType>(type, libvgcode::VIEW_TYPES_COUNT));
        val values  = val::array();
        val palette = val::array();
        for (float v : range.get_values())
            values.call<void>("push", v);
        for (const libvgcode::Color& c : range.get_palette())
            palette.call<void>("push", color(c));
        val out = val::object();
        out.set("values", values);
        out.set("palette", palette);
        out.set("logarithmic", range.get_type() == libvgcode::EColorRangeType::Logarithmic);
        return out;
    }
    val get_used_extruders_ids() const
    {
        val out = val::array();
        for (uint8_t id : m_viewer.get_used_extruders_ids())
            out.call<void>("push", unsigned(id));
        return out;
    }
    val get_tool_colors() const
    {
        val out = val::array();
        for (const libvgcode::ColorWithAlpha& c : m_viewer.get_tool_colors()) {
            val rgba = val::array();
            for (uint8_t v : c)
                rgba.call<void>("push", unsigned(v));
            out.call<void>("push", rgba);
        }
        return out;
    }

    // The layers' heights and estimated times, for the layer slider's labels.
    val get_layers_zs() const { return floats(m_viewer.get_layers_zs()); }
    val get_layers_estimated_times() const { return floats(m_viewer.get_layers_estimated_times()); }

    // The move slider's stops in the enabled range, as GCodeViewer::update_moves_slider builds them: one
    // per G-code line, at the last vertex of that line (the moves an arc is split into count once).
    // A Uint32Array of vertex ids.
    val get_move_stops() const
    {
        std::vector<uint32_t> stops;
        if (m_viewer.get_vertices_count() > 0) {
            const libvgcode::Interval& range = m_viewer.get_view_enabled_range();
            uint32_t last_gcode_id = m_viewer.get_vertex_at(range[0]).gcode_id;
            for (size_t i = range[0]; i <= range[1]; ++i) {
                const uint32_t gcode_id = m_viewer.get_vertex_at(i).gcode_id;
                if (i > range[0] && gcode_id == last_gcode_id)
                    stops.back() = uint32_t(i);
                else {
                    stops.push_back(uint32_t(i));
                    last_gcode_id = gcode_id;
                }
            }
        }
        val out = val::global("Uint32Array").new_(stops.size());
        out.call<void>("set", val(emscripten::typed_memory_view(stops.size(), stops.data())));
        return out;
    }

    // One vertex's properties, for the tool position window (GCodeViewer: render_position_window).
    val get_vertex(unsigned id) const
    {
        if (id >= m_viewer.get_vertices_count())
            throw std::out_of_range("vertex out of range");
        const libvgcode::PathVertex& v = m_viewer.get_vertex_at(id);
        val out = val::object();
        out.set("position", floats(std::vector<float>(v.position.begin(), v.position.end())));
        out.set("height", v.height);
        out.set("width", v.width);
        out.set("feedrate", v.feedrate);
        out.set("actualFeedrate", v.actual_feedrate);
        out.set("volumetricRate", v.volumetric_rate());
        out.set("fanSpeed", v.fan_speed);
        out.set("temperature", v.temperature);
        out.set("gcodeId", v.gcode_id);
        out.set("layerId", v.layer_id);
        out.set("role", unsigned(v.role));
        out.set("type", unsigned(v.type));
        out.set("extruderId", unsigned(v.extruder_id));
        out.set("colorId", unsigned(v.color_id));
        out.set("time", v.times[size_t(m_viewer.get_time_mode())]);
        out.set("layerDuration", v.layer_duration);
        out.set("pressureAdvance", v.pressure_advance);
        out.set("acceleration", v.acceleration);
        out.set("jerk", v.jerk);
        return out;
    }

    // The time from the print's start to the end of a vertex's move.
    float get_estimated_time_at(unsigned id) const
    {
        if (id >= m_viewer.get_vertices_count())
            throw std::out_of_range("vertex out of range");
        return m_viewer.get_estimated_time_at(id);
    }

    // The length of the move that ends at a vertex: an arc (G2/G3) is split into several vertices that
    // share its G-code line, so their chords add up to its length (render_position_window's "Length").
    float get_move_length(unsigned id) const
    {
        const size_t count = m_viewer.get_vertices_count();
        if (id >= count)
            throw std::out_of_range("vertex out of range");
        const uint32_t gcode_id = m_viewer.get_vertex_at(id).gcode_id;
        size_t first = id, last = id;
        while (first > 0 && m_viewer.get_vertex_at(first - 1).gcode_id == gcode_id)
            --first;
        while (last + 1 < count && m_viewer.get_vertex_at(last + 1).gcode_id == gcode_id)
            ++last;
        float length = 0.0f;
        for (size_t i = std::max<size_t>(first, 1); i <= last; ++i) {
            const libvgcode::Vec3& a = m_viewer.get_vertex_at(i - 1).position;
            const libvgcode::Vec3& b = m_viewer.get_vertex_at(i).position;
            length += std::sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[1] - a[1]) * (b[1] - a[1]) + (b[2] - a[2]) * (b[2] - a[2]));
        }
        return length;
    }

    unsigned get_vertices_count() const { return unsigned(m_viewer.get_vertices_count()); }
    double   get_used_cpu_memory() const { return double(m_viewer.get_used_cpu_memory()); }
    double   get_used_gpu_memory() const { return double(m_viewer.get_used_gpu_memory()); }
    float    get_estimated_time() const { return m_viewer.get_estimated_time(); }

private:
    template<class E> static E checked(unsigned value, size_t count)
    {
        if (value >= count)
            throw std::out_of_range("value out of range");
        return E(value);
    }

    void make_current() { emscripten_webgl_make_context_current(m_context); }

    static val color(const libvgcode::Color& c)
    {
        val out = val::array();
        for (uint8_t v : c)
            out.call<void>("push", unsigned(v));
        return out;
    }

    static val floats(const std::vector<float>& values)
    {
        val out = val::global("Float32Array").new_(values.size());
        out.call<void>("set", val(emscripten::typed_memory_view(values.size(), values.data())));
        return out;
    }

    // What the shadow casters depend on, as GCodeViewer::shadow_casters_signature.
    size_t casters_signature() const
    {
        size_t hash = 0x9e3779b9;
        auto   mix  = [&hash](size_t v) { hash ^= v + 0x9e3779b9 + (hash << 6) + (hash >> 2); };
        mix(m_viewer.get_vertices_count());
        mix(m_loads);
        for (const libvgcode::Interval& range : {m_viewer.get_view_visible_range(), m_viewer.get_layers_view_range()}) {
            mix(range[0]);
            mix(range[1]);
        }
        mix(m_viewer.is_top_layer_only_view_range());
        for (size_t i = 0; i < libvgcode::GCODE_EXTRUSION_ROLES_COUNT; ++i)
            mix(m_viewer.is_extrusion_role_visible(libvgcode::EGCodeExtrusionRole(i)));
        mix(m_viewer.is_option_visible(libvgcode::EOptionType::Travels));
        mix(m_viewer.is_option_visible(libvgcode::EOptionType::Wipes));
        for (float c : m_clipping_plane) {
            uint32_t bits;
            std::memcpy(&bits, &c, sizeof(bits));
            mix(bits);
        }
        return hash == 0 ? 1 : hash;
    }

    void load_data(libvgcode::GCodeInputData&& data)
    {
        make_current();
        m_viewer.reset();
        m_viewer.load(std::move(data));
        ++m_loads;
    }

    // As GLCanvas3D::_render_shadow_map: an orthographic light camera fitted to the toolpaths,
    // looking along the light; libvgcode draws its casters into a depth texture.
    void render_shadow_map()
    {
        if (m_shadow_texture == 0) {
            glGenTextures(1, &m_shadow_texture);
            glBindTexture(GL_TEXTURE_2D, m_shadow_texture);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
            // WebGL has no border colour; the fit leaves a margin around the casters instead.
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
            glTexImage2D(GL_TEXTURE_2D, 0, GL_DEPTH_COMPONENT24, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE, 0, GL_DEPTH_COMPONENT,
                         GL_UNSIGNED_INT, nullptr);
            glGenFramebuffers(1, &m_shadow_fbo);
            glBindFramebuffer(GL_FRAMEBUFFER, m_shadow_fbo);
            glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, m_shadow_texture, 0);
            const GLenum none = GL_NONE;
            glDrawBuffers(1, &none);
            glReadBuffer(GL_NONE);
        }

        const Vec3 z_axis = normalized(m_light_dir); // the light camera looks along -z
        const Vec3 up     = std::abs(z_axis[2]) > 0.99f ? Vec3{0.f, 1.f, 0.f} : Vec3{0.f, 0.f, 1.f};
        const Vec3 x_axis = normalized(cross(up, z_axis));
        const Vec3 y_axis = cross(z_axis, x_axis);

        const libvgcode::AABox box = m_viewer.get_bounding_box();
        Vec3 lmin{FLT_MAX, FLT_MAX, FLT_MAX}, lmax{-FLT_MAX, -FLT_MAX, -FLT_MAX};
        for (int i = 0; i < 8; ++i) {
            const Vec3 corner{box[(i & 1) ? 1 : 0][0], box[(i & 2) ? 1 : 0][1], box[(i & 4) ? 1 : 0][2]};
            const Vec3 lp{dot(x_axis, corner), dot(y_axis, corner), dot(z_axis, corner)};
            for (int k = 0; k < 3; ++k) {
                lmin[k] = std::min(lmin[k], lp[k]);
                lmax[k] = std::max(lmax[k], lp[k]);
            }
        }
        const float range  = lmax[2] - lmin[2];
        const float margin = std::max(1.f, 0.05f * range);
        const float cx = 0.5f * (lmin[0] + lmax[0]), cy = 0.5f * (lmin[1] + lmax[1]);
        const Vec3  eye{x_axis[0] * cx + y_axis[0] * cy + z_axis[0] * (lmax[2] + margin),
                       x_axis[1] * cx + y_axis[1] * cy + z_axis[1] * (lmax[2] + margin),
                       x_axis[2] * cx + y_axis[2] * cy + z_axis[2] * (lmax[2] + margin)};

        Mat4x4 light_view{};
        for (int k = 0; k < 3; ++k) {
            light_view[k * 4 + 0] = x_axis[k];
            light_view[k * 4 + 1] = y_axis[k];
            light_view[k * 4 + 2] = z_axis[k];
        }
        light_view[12] = -dot(x_axis, eye);
        light_view[13] = -dot(y_axis, eye);
        light_view[14] = -dot(z_axis, eye);
        light_view[15] = 1.f;

        const float halfx  = std::max(0.5f * (lmax[0] - lmin[0]), 1.f) * 1.05f;
        const float halfy  = std::max(0.5f * (lmax[1] - lmin[1]), 1.f) * 1.05f;
        const float near_z = margin * 0.5f;
        const float far_z  = range + margin * 1.5f;
        Mat4x4 light_proj{};
        light_proj[0]  = 1.f / halfx;
        light_proj[5]  = 1.f / halfy;
        light_proj[10] = -2.f / (far_z - near_z);
        light_proj[14] = -(far_z + near_z) / (far_z - near_z);
        light_proj[15] = 1.f;

        glBindFramebuffer(GL_FRAMEBUFFER, m_shadow_fbo);
        glViewport(0, 0, SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
        glColorMask(GL_FALSE, GL_FALSE, GL_FALSE, GL_FALSE);
        glEnable(GL_DEPTH_TEST);
        glDepthMask(GL_TRUE);
        glDepthFunc(GL_LESS);
        glClear(GL_DEPTH_BUFFER_BIT);
        glEnable(GL_POLYGON_OFFSET_FILL);
        glPolygonOffset(4.f, 4.f);
        glDisable(GL_CULL_FACE);
        m_viewer.render_shadow_casters(light_view, light_proj, eye);
        glDisable(GL_POLYGON_OFFSET_FILL);
        glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
        glBindFramebuffer(GL_FRAMEBUFFER, 0);

        m_viewer.set_shadow_map(SHADOW_TEXTURE_UNIT, multiply(light_proj, light_view), SHADOW_INTENSITY,
                                1.f / float(SHADOW_MAP_SIZE));
    }

    std::string                         m_selector;
    EMSCRIPTEN_WEBGL_CONTEXT_HANDLE     m_context{0};
    libvgcode::Viewer                   m_viewer;
    bool                                m_shadows{false};
    // Towards the light, in world space: the desktop's default static light.
    Vec3                                m_light_dir{normalized({-0.4574957f, 0.4574957f, 0.7624929f})};
    std::array<float, 4>                m_clipping_plane{0.f, 0.f, 0.f, 1.f}; // libvgcode's default: nothing cut
    size_t                              m_loads{0};
    size_t                              m_shadow_signature{0};
    GLuint                              m_shadow_texture{0};
    GLuint                              m_shadow_fbo{0};
};

} // namespace

EMSCRIPTEN_BINDINGS(vgcode)
{
    emscripten::class_<VGCodeViewer>("VGCodeViewer")
        .constructor<std::string>()
        .function("load", &VGCodeViewer::load)
        .function("loadDemo", &VGCodeViewer::load_demo)
        .class_function("demoBytes", &VGCodeViewer::demo_bytes)
        .function("render", &VGCodeViewer::render)
        .function("setShadows", &VGCodeViewer::set_shadows)
        .function("getShadows", &VGCodeViewer::get_shadows)
        .function("setTone", &VGCodeViewer::set_tone)
        .function("setGloss", &VGCodeViewer::set_gloss)
        .function("setClippingPlane", &VGCodeViewer::set_clipping_plane)
        .function("getViewType", &VGCodeViewer::get_view_type)
        .function("setViewType", &VGCodeViewer::set_view_type)
        .function("getLayersCount", &VGCodeViewer::get_layers_count)
        .function("getLayersViewRange", &VGCodeViewer::get_layers_view_range)
        .function("setLayersViewRange", &VGCodeViewer::set_layers_view_range)
        .function("isTopLayerOnly", &VGCodeViewer::is_top_layer_only)
        .function("toggleTopLayerOnly", &VGCodeViewer::toggle_top_layer_only)
        .function("getViewFullRange", &VGCodeViewer::get_view_full_range)
        .function("getViewEnabledRange", &VGCodeViewer::get_view_enabled_range)
        .function("getViewVisibleRange", &VGCodeViewer::get_view_visible_range)
        .function("setViewVisibleRange", &VGCodeViewer::set_view_visible_range)
        .function("isExtrusionRoleVisible", &VGCodeViewer::is_extrusion_role_visible)
        .function("toggleExtrusionRoleVisibility", &VGCodeViewer::toggle_extrusion_role_visibility)
        .function("isOptionVisible", &VGCodeViewer::is_option_visible)
        .function("toggleOptionVisibility", &VGCodeViewer::toggle_option_visibility)
        .function("getBoundingBox", &VGCodeViewer::get_bounding_box)
        .function("getTimeMode", &VGCodeViewer::get_time_mode)
        .function("setTimeMode", &VGCodeViewer::set_time_mode)
        .function("isSpiralVaseMode", &VGCodeViewer::is_spiral_vase_mode)
        .function("getExtrusionRoles", &VGCodeViewer::get_extrusion_roles)
        .function("getExtrusionRoleColor", &VGCodeViewer::get_extrusion_role_color)
        .function("getExtrusionRoleEstimatedTime", &VGCodeViewer::get_extrusion_role_estimated_time)
        .function("getTravelsEstimatedTime", &VGCodeViewer::get_travels_estimated_time)
        .function("getOptions", &VGCodeViewer::get_options)
        .function("getOptionColor", &VGCodeViewer::get_option_color)
        .function("getColorRange", &VGCodeViewer::get_color_range)
        .function("getUsedExtrudersIds", &VGCodeViewer::get_used_extruders_ids)
        .function("getToolColors", &VGCodeViewer::get_tool_colors)
        .function("getLayersZs", &VGCodeViewer::get_layers_zs)
        .function("getLayersEstimatedTimes", &VGCodeViewer::get_layers_estimated_times)
        .function("getMoveStops", &VGCodeViewer::get_move_stops)
        .function("getVertex", &VGCodeViewer::get_vertex)
        .function("getEstimatedTimeAt", &VGCodeViewer::get_estimated_time_at)
        .function("getMoveLength", &VGCodeViewer::get_move_length)
        .function("getVerticesCount", &VGCodeViewer::get_vertices_count)
        .function("getUsedCpuMemory", &VGCodeViewer::get_used_cpu_memory)
        .function("getUsedGpuMemory", &VGCodeViewer::get_used_gpu_memory)
        .function("getEstimatedTime", &VGCodeViewer::get_estimated_time);
}
