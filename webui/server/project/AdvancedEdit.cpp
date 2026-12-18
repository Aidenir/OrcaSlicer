#include "SystemFonts.hpp"
#include "libslic3r/TextureDisplacement.hpp"
#include <miniz/miniz.h>
#include <algorithm>
#include <cmath>
#include <map>
#include <memory>
#include <string>
#include <vector>
#include "ObjectOps.hpp"
#include "ProjectOps.hpp"
#include "libslic3r/Emboss.hpp"
#include "libslic3r/CutSurface.hpp"
#include "libslic3r/CutUtils.hpp"
#include "libslic3r/Print.hpp"
#include <Eigen/Geometry>
#include "libslic3r/NSVGUtils.hpp"
#include "libslic3r/Utils.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Slicing.hpp"
#include "libslic3r/MeshBoolean.hpp"
#include "libslic3r/MeshRepair.hpp"
#include "libslic3r/QuadricEdgeCollapse.hpp"
#include "libslic3r/TriangleMeshSlicer.hpp"

namespace Slic3r::Web {
using nlohmann::json;
namespace {
void require(bool ok, const char* message)
{
    if (!ok)
        throw std::invalid_argument(message);
}

double number(const json& value, double low, double high)
{
    require(value.is_number(), "Expected a number.");
    double n = value.get<double>();
    require(n >= low && n <= high, "Value out of range.");
    return n;
}

int index_of(const json& value, size_t count)
{
    require(count && value.is_number_integer(), "Expected an index.");
    return int(number(value, 0, count - 1));
}

// Only annotated faces travel with the scene. Split faces retain their subdivisions
// on the server until the user explicitly paints over the parent triangle.
struct PreviewSelector : TriangleSelector
{
    using TriangleSelector::TriangleSelector;
    json rows() const
    {
        json out = json::array();
        for (size_t i = 0; i < m_triangles.size(); ++i) {
            const auto& t = m_triangles[i];
            if (!t.valid() || t.is_split() || t.get_state() == EnforcerBlockerType::NONE)
                continue;
            json row = {t.source_triangle, int(t.get_state())};
            // For a subdivided triangle include its exact local vertices. Unsplit
            // faces share the original mesh already cached in the browser.
            if (i >= size_t(m_orig_size_indices)) {
                for (int vertex : t.verts_idxs) {
                    const auto& v = m_vertices[vertex].v;
                    for (int axis = 0; axis < 3; ++axis)
                        row.push_back(v[axis]);
                }
            }
            out.push_back(std::move(row));
        }
        return out;
    }
};

const std::map<std::string, FacetsAnnotation ModelVolume::*> channels{{"support", &ModelVolume::supported_facets},
                                                                      {"seam", &ModelVolume::seam_facets},
                                                                      {"fuzzy", &ModelVolume::fuzzy_skin_facets},
                                                                      {"material", &ModelVolume::mmu_segmentation_facets}};
void emboss(ModelObject& obj, ModelVolume& part, const json& args)
{
    bool svg      = args.at("action") == "svg";
    bool recessed = args.at("engrave").get<bool>();
    auto content  = args.at("content").get<std::string>();
    require(!content.empty() && content.size() <= (svg ? 262144 : 256), "Empty or oversized artwork.");
    double size = number(args.at("size"), 0.5, 500);
    EmbossShape shape;
    shape.projection.depth = number(args.at("depth"), 0.1, 50) + 0.05;
    std::optional<TextConfiguration> text;
    if (svg) {
        auto image = Slic3r::nsvgParse(content);
        require(image && image->shapes, "Cannot read SVG paths.");
        shape.shapes_with_ids = create_shape_with_ids(*image, NSVGLineParams(0.01));
        auto height           = get_extents(shape.shapes_with_ids).size().y();
        require(height > 0, "Empty SVG.");
        shape.scale               = size / height;
        shape.svg_file            = EmbossShape::SvgFile{};
        shape.svg_file->file_data = std::make_shared<std::string>(content);
        shape.svg_file->image     = std::move(image);
    } else {
        text.emplace();
        text->text  = content;
        auto& style = text->style;
        style.prop  = FontProp(float(size));
        static const std::map<std::string, std::string> fonts = {
            {"HarmonyOS Sans", "HarmonyOS_Sans_SC_Regular.ttf"}, {"HarmonyOS Sans Bold", "HarmonyOS_Sans_SC_Bold.ttf"},
            {"Nanum Gothic", "NanumGothic-Regular.ttf"}, {"Nanum Gothic Bold", "NanumGothic-Bold.ttf"},
            {"Sarabun Medium", "Sarabun-Medium.ttf"}, {"Sarabun SemiBold", "Sarabun-SemiBold.ttf"}};
        style.name = args.value("font", "HarmonyOS Sans");
        const auto bundled = fonts.find(style.name);
        const auto installed = system_fonts().find(style.name);
        require(bundled != fonts.end() || installed != system_fonts().end(), "Unknown font.");
        style.path = bundled != fonts.end() ? bundled->second : style.name;
        const auto path = bundled != fonts.end() ? resources_dir() + "/fonts/" + style.path : installed->second;
        style.type  = EmbossStyle::Type::file_path;
        Emboss::FontFileWithCache font;
        font.font_file = Emboss::create_font_file(path.c_str());
        require(bool(font.font_file), "Font unavailable.");
        font.cache  = std::make_shared<Emboss::Glyphs>();
        shape.scale = Emboss::get_text_shape_scale(style.prop, *font.font_file);
        auto healed = Emboss::text2shapes(font, content.c_str(), style.prop);
        require(!healed.expolygons.empty(), "No printable text.");
        shape.shapes_with_ids.push_back({0, std::move(healed.expolygons), healed.is_healed});
    }
    center(shape.shapes_with_ids);
    auto outlines = union_with_delta(shape, 0.001 / shape.scale, 10);
    require(!outlines.empty(), "No printable outlines.");
    ModelVolume* target = nullptr;
    Transform3d local;
    if (args.contains("replace")) {
        target = obj.volumes[index_of(args.at("replace"), obj.volumes.size())];
        require(!svg && target != &part && target->text_configuration && target->emboss_shape &&
                (target->is_model_part() || target->is_negative_volume()), "Select existing text on a separate part.");
    }
    if (target && !args.contains("point")) {
        local = target->get_matrix();
        const auto& projection = target->emboss_shape->projection;
        if (!projection.use_surface)
            local.translate(Vec3d(0, 0, target->is_negative_volume() ? projection.depth - 0.05 : 0.05));
    } else {
        const auto& point = args.at("point");
        Vec3d anchor(number(point.at(0), -10000, 10000), number(point.at(1), -10000, 10000), number(point.at(2), -10000, 10000));
        const auto& face     = part.mesh().its.indices[index_of(args.at("face"), part.mesh().facets_count())];
        const auto& vertices = part.mesh().its.vertices;
        Transform3d world    = obj.instances.front()->get_matrix() * part.get_matrix();
        Vec3d normal         = (world.linear().inverse().transpose() *
                                (vertices[face[1]] - vertices[face[0]]).cross(vertices[face[2]] - vertices[face[0]]).cast<double>())
                                   .normalized();
        require(normal.allFinite() && normal.squaredNorm() > 0, "Invalid face.");
        local = obj.instances.front()->get_matrix().inverse() * Eigen::Translation3d(anchor) *
                            Eigen::Quaterniond::FromTwoVectors(Vec3d::UnitZ(), normal);
    }
    local.rotate(Eigen::AngleAxisd(number(args.value("rotation", 0.), -360, 360) * PI / 180, Vec3d::UnitZ()));
    TriangleMesh mesh;
    shape.projection.use_surface = args.value("surface", false);
    if (shape.projection.use_surface) {
        // Work in the artwork frame, where Z points out of the selected face.
        TriangleMesh source = part.mesh();
        source.transform(local.inverse() * part.get_matrix(), true);
        const auto bounds = source.bounding_box();
        const double start = bounds.min.z() - 1., span = bounds.size().z() + 2.;
        Transform3d frame = Transform3d::Identity();
        frame.translate(Vec3d(0, 0, start)).scale(shape.scale);
        Emboss::OrthoProject projection(frame, Vec3d(0, 0, span));
        auto region = its_cut_AoI(source.its, get_extents(outlines), projection);
        require(!region.empty(), "The design misses the selected surface.");
        auto patch = cut_surface(outlines, {std::move(region)}, projection, float(std::clamp(-start / span, 0., 1.)));
        require(!patch.empty(), "No printable surface under the design.");
        const double depth = shape.projection.depth;
        for (auto& vertex : patch.vertices)
            vertex.z() += float(recessed ? 0.05 : depth - 0.05);
        mesh = TriangleMesh(cut2model(patch, Emboss::OrthoProject3d(Vec3d(0, 0, -depth))));
        require(!mesh.empty() && mesh.volume() > 0, "Cannot project the design.");
    } else {
        local.translate(Vec3d(0, 0, recessed ? 0.05 - shape.projection.depth : -0.05));
        Emboss::ProjectScale projection(std::make_unique<Emboss::ProjectZ>(shape.projection.depth / shape.scale), shape.scale);
        mesh = TriangleMesh(Emboss::polygons2model(outlines, projection));
        require(!mesh.empty(), "Cannot extrude artwork.");
    }
    const auto type = recessed ? ModelVolumeType::NEGATIVE_VOLUME : ModelVolumeType::MODEL_PART;
    ModelVolume* volume = target;
    if (target) {
        target->set_type(type);
        replace_part_mesh(obj, *target, std::move(mesh));
    } else {
        volume = obj.add_volume(std::move(mesh), type, false);
    }
    volume->set_transformation(local);
    volume->name               = svg ? "SVG" : content;
    volume->emboss_shape       = std::move(shape);
    volume->text_configuration = std::move(text);
    obj.invalidate_bounding_box();
}

void replace_mesh(ModelObject& obj, ModelVolume& part, TriangleMesh mesh)
{
    require(mesh.facets_count() >= 4, "The operation left no solid.");
    auto paint = part.save_painting();
    part.set_mesh(std::move(mesh));
    part.restore_painting(paint);
    part.calculate_convex_hull();
    part.invalidate_convex_hull_2d();
    part.set_new_unique_id();
    obj.invalidate_bounding_box();
    const auto profile = obj.layer_height_profile.get();
    if (profile.size() >= 2 && std::abs(profile[profile.size() - 2] - obj.instance_bounding_box(0).size().z()) > 0.001)
        obj.layer_height_profile.clear();
    obj.ensure_on_bed();
}

// The browser supplies a bounded grayscale raster, never a path for the server to open.
TextureDisplacementLayer texture_layer(const json& args, int slot)
{
    const auto& pixels = args.at("pixels");
    const int width = index_of(args.at("width"), 513);
    const int height = index_of(args.at("height"), 513);
    require(width && height && pixels.is_array() && pixels.size() == size_t(width * height), "Invalid height map.");
    std::vector<unsigned char> raster;
    raster.reserve(pixels.size());
    for (const auto& value : pixels)
        raster.push_back(static_cast<unsigned char>(index_of(value, 256)));
    size_t bytes = 0;
    std::unique_ptr<void, decltype(&mz_free)> png(tdefl_write_image_to_png_file_in_memory_ex(
        raster.data(), width, height, 1, &bytes, MZ_DEFAULT_COMPRESSION, 0), mz_free);
    require(png && bytes, "Cannot encode the texture.");
    const auto* data = static_cast<unsigned char*>(png.get());
    TextureDisplacementLayer layer;
    layer.slot = slot;
    layer.image_data = std::make_shared<std::vector<unsigned char>>(data, data + bytes);
    layer.depth_mm = float(number(args.at("depth"), 0.01, 5));
    layer.tiling_scale = float(number(args.at("size"), 0.5, 500));
    layer.rotation_deg = float(number(args.at("rotation"), -360, 360));
    layer.invert = args.value("invert", false);
    return layer;
}

void displace(ModelObject& obj, ModelVolume& part, const json& args)
{
    require(!part.emboss_shape && part.texture_displacement_layers.empty() && !part.has_texture_uv(),
            "Choose a plain part without existing texture layers or UVs.");
    std::vector<TextureDisplacementLayer> layers;
    if (args.contains("textures")) {
        const auto& stack = args.at("textures");
        require(stack.is_array() && !stack.empty() && stack.size() <= TEXTURE_DISPLACEMENT_MAX_LAYERS,
                "Choose one to eight texture layers.");
        for (const auto& entry : stack)
            layers.push_back(texture_layer(entry, int(layers.size())));
    } else {
        layers.push_back(texture_layer(args, 0));
    }
    const auto& mesh = part.mesh();
    const Transform3d world = obj.instances.front()->get_matrix() * part.get_matrix();
    const auto span = mesh.transformed_bounding_box(world).size().eval();
    require(mesh.facets_count() <= 500000 && span.maxCoeff() <= 1000, "Simplify or scale down the part first.");
    TriangleSelector selector(mesh);
    for (size_t f = 0; f < mesh.facets_count(); ++f)
        selector.set_facet(int(f), EnforcerBlockerType::ENFORCER);
    TextureDisplacementFacetsData facets{};
    facets[0] = selector.serialize();
    for (size_t i = 1; i < layers.size(); ++i)
        facets[i] = facets[0];
    TextureDisplacementOptions options;
    options.v2_max_triangles_k = 300;
    options.v2_refine_mm = float(std::max(span.maxCoeff() / 160., number(args.at("resolution"), 0.1, 5)));
    auto baked = build_texture_displacement(mesh.its, layers, facets, options, {}, nullptr, world);
    replace_mesh(obj, part, TriangleMesh(std::move(baked)));
}

// Place the selected part against a second part in the first instance's
// coordinate frame. Keep the two volumes independent for subsequent edits.
void assemble(ModelObject& obj, ModelVolume& part, const json& args)
{
    const auto& fixed = *obj.volumes[index_of(args.at("other"), obj.volumes.size())];
    require(&fixed != &part && fixed.is_model_part() && !obj.is_cut(), "Choose two separate model parts.");
    if (args.contains("fixed_face")) {
        const auto& instance = obj.instances.front()->get_matrix();
        auto contact = [&](const ModelVolume& v, const char* face, const char* point) {
            const auto& its = v.mesh().its;
            const auto tri = its.indices[index_of(args.at(face), its.indices.size())];
            const Transform3d world = instance * v.get_matrix();
            auto vertex = [&](int i) -> Vec3d { return world * its.vertices[tri[i]].cast<double>(); };
            const Vec3d a = vertex(0), b = vertex(1), c = vertex(2);
            Vec3d n = (b - a).cross(c - a).normalized();
            if (world.linear().determinant() < 0) n = -n;
            const auto& xyz = args.at(point);
            Vec3d hit;
            for (int i = 0; i < 3; ++i) hit[i] = number(xyz.at(i), -10000, 10000);
            require(n.allFinite() && n.squaredNorm() > 0 && std::abs(n.dot(hit - a)) < 0.01,
                    "Pick both surfaces again.");
            return std::make_pair(hit, n);
        };
        auto [from, normal] = contact(part, "face", "point");
        auto [to, fixed_normal] = contact(fixed, "fixed_face", "fixed_point");
        const auto rotation = Eigen::Quaterniond::FromTwoVectors(normal, -fixed_normal);
        const double gap = number(args.at("gap"), 0, 1000);
        const Transform3d transform = instance.inverse() * Eigen::Translation3d(to + gap * fixed_normal) *
                                      rotation * Eigen::Translation3d(-from) * instance * part.get_matrix();
        part.set_transformation(transform);
        obj.invalidate_bounding_box();
        obj.layer_height_profile.clear();
        obj.ensure_on_bed();
        return;
    }
    const int axis = index_of(args.at("axis"), 3);
    const double gap = number(args.at("gap"), 0, 1000);
    const auto& instance = obj.instances.front()->get_matrix();
    const auto a = part.mesh().transformed_bounding_box(instance * part.get_matrix());
    const auto b = fixed.mesh().transformed_bounding_box(instance * fixed.get_matrix());
    Vec3d shift = b.center() - a.center();
    if (args.value("side", 1) != 0)
        shift[axis] = args.at("side") == 1 ? b.max[axis] + gap - a.min[axis] : b.min[axis] - gap - a.max[axis];
    part.set_offset(part.get_offset() + instance.linear().inverse() * shift);
    obj.invalidate_bounding_box();
    obj.layer_height_profile.clear();
    obj.ensure_on_bed();
}

void cut(Model& model, ModelObject& obj, ModelVolume& part, const json& args)
{
    require(obj.instances.size() == 1 && !obj.is_cut(), "Cut requires one independent instance.");
    for (const auto* v : obj.volumes)
        require(v->is_model_part() && !v->emboss_shape && v->texture_displacement_layers.empty() && !v->has_texture_uv(),
                "Cut requires plain model parts.");
    const bool multipart = obj.volumes.size() > 1;
    TriangleMesh mesh = part.mesh();
    auto* instance    = obj.instances.front();
    const int axis    = index_of(args.value("axis", json(2)), 3);
    Transform3d align = Transform3d::Identity();
    // Rotate the cut axis into Z. Connector coordinates use the other two axes in cyclic order.
    align.linear().row(0) = Vec3d::Unit((axis + 1) % 3).transpose();
    align.linear().row(1) = Vec3d::Unit((axis + 2) % 3).transpose();
    align.linear().row(2) = Vec3d::Unit(axis).transpose();
    const double tilt = number(args.value("tilt", 0.), -90, 90) * PI / 180;
    const double azimuth = number(args.value("azimuth", 0.), -180, 180) * PI / 180;
    // Rotate the cyclic basis, including the connector coordinates, as one frame.
    align.linear() = (Eigen::AngleAxisd(-tilt, Vec3d::UnitY()) *
                      Eigen::AngleAxisd(-azimuth, Vec3d::UnitZ())).toRotationMatrix() * align.linear();
    Transform3d world     = align * instance->get_matrix() * part.get_matrix();
    mesh.transform(world, true);
    auto box          = mesh.bounding_box();
    const auto bounds = obj.instance_bounding_box(0);
    const auto extent = bounds.transformed(align);
    const double z = extent.min.z() + number(args.at("height"), 0.009, extent.size().z() - 0.009);
    require(multipart || (z > box.min.z() && z < box.max.z()), "Plane misses the part.");
    const auto keep = args.value("keep", "both");
    require(keep == "both" || keep == "upper" || keep == "lower", "Invalid cut selection.");
    const auto orientation = args.value("orientation", "auto");
    require(orientation == "auto" || orientation == "original" || orientation == "face", "Invalid cut orientation.");
    const bool connectors = args.contains("pins") && !args.at("pins").empty();
    if ((multipart && !connectors) || args.contains("groove")) {
        require(!connectors, "Connectors require a planar cut.");
        const float radius = bounds.size().norm() / 2;
        Cut::Groove groove;
        if (args.contains("groove")) {
            if (multipart) {
                for (const auto* v : obj.volumes)
                    box.merge(v->mesh().transformed_bounding_box(align * instance->get_matrix() * v->get_matrix()));
            }
            const auto& g = args.at("groove");
            groove.depth = number(g.at("depth"), 0.25, 2 * std::min(z - box.min.z(), box.max.z() - z) - 0.01);
            groove.width = number(g.at("width"), 0.5, box.size().x());
            groove.flaps_angle = number(g.at("angle"), 15, 90) * PI / 180;
            groove.width_tolerance = number(g.value("width_tolerance", 0.1), 0, groove.width / 2);
            groove.depth_tolerance = number(g.value("depth_tolerance", 0.1), 0, groove.depth / 2);
            require(Cut::calculate_groove_width(groove, radius) < box.size().x(), "Dovetail is wider than the part.");
        }
        // CutUtils expects the plane in instance-relative coordinates, without the bed offset.
        Transform3d rotation = Transform3d::Identity();
        rotation.linear() = align.linear().transpose();
        Vec3d center = box.center().cast<double>();
        center.z() = z;
        Transform3d plane = rotation;
        plane.translation() = rotation * center - instance->get_offset();
        using Attr = ModelObjectCutAttribute;
        auto attributes = Attr::KeepUpper | Attr::KeepLower | Attr::KeepPaint | Attr::InvalidateCutInfo;
        if (orientation == "face")
            attributes = attributes | Attr::PlaceOnCutUpper | Attr::PlaceOnCutLower;
        Cut cutter(&obj, 0, plane, attributes);
        const auto& pieces = !args.contains("groove") ? cutter.perform_with_plane() : cutter.perform_with_groove(groove, rotation, 1, 0, radius);
        require(pieces.size() == 2 && !pieces[0]->volumes.empty() && !pieces[1]->volumes.empty(), "Cut misses the object.");
        for (size_t i = 0; i < pieces.size(); ++i) {
            if ((i == 0 && keep == "lower") || (i == 1 && keep == "upper"))
                continue;
            auto* piece = model.add_object(*pieces[i]);
            piece->invalidate_cut();
            piece->layer_height_profile.clear();
            piece->brim_points.clear();
            if (i == 0 && keep == "both")
                piece->translate_instances(Vec3d(bounds.size().x() + 5, 0, 0));
            piece->translate_instances(-piece->min_z() * Vec3d::UnitZ());
        }
        model.delete_object(&obj);
        return;
    }
    indexed_triangle_set top, bottom;
    cut_mesh(mesh.its, z, &top, &bottom);
    require(!top.indices.empty() && !bottom.indices.empty(), "Plane misses the part.");
    TriangleMesh upper(std::move(top)), lower(std::move(bottom));
    const auto& pins = args.at("pins");
    require(pins.is_array() && pins.size() <= 16, "At most 16 connectors.");
    const double clearance = number(args.value("clearance", 0.15), 0, 2);
    const double recess = number(args.value("recess", 0.2), 0, 2);
    const bool square = args.value("square", false);
    auto connector = [square](double r, double h) {
        if (!square)
            return make_cylinder(r, h, PI / 24);
        auto block = make_cube(2 * r, 2 * r, h);
        block.translate(-r, -r, 0);
        return block;
    };
    for (const auto& pin : pins) {
        double x      = number(pin.at(0), box.min.x(), box.max.x());
        double y      = number(pin.at(1), box.min.y(), box.max.y());
        double r      = number(pin.at(2), 0.25, 50);
        double h      = number(pin.at(3), 0.25, std::min(z - box.min.z(), box.max.z() - z) - 0.25);
        bool loose    = pin.at(4).get<bool>();
        auto cylinder = [&](double radius, double depth) {
            TriangleMesh m = connector(radius, depth);
            m.translate(x, y, z - depth / 2);
            return m;
        };
        auto socket   = cylinder(r + clearance, 2 * (h + recess));
        double before = upper.volume();
        MeshBoolean::cgal::minus(upper, socket);
        require(upper.volume() < before - 0.01, "Connector misses upper part.");
        before = lower.volume();
        if (loose)
            MeshBoolean::cgal::minus(lower, socket);
        else
            MeshBoolean::cgal::plus(lower, cylinder(r, 2 * h));
        require(loose ? lower.volume() < before - 0.01 : lower.volume() < before + 1.99 * (square ? 4 : PI) * r * r * h, "Connector misses lower part.");
    }
    // Pins belong to the selected volume. Cut the other volumes in the same
    // plane and use the same rigid motion for every volume in a half.
    Transform3d top_motion = Transform3d::Identity(), bottom_motion = Transform3d::Identity();
    const bool face_down = orientation == "face" || (orientation == "auto" && tilt != 0.);
    double separation = bounds.size().x() + 5;
    if (face_down) {
        // A tilted upper half can otherwise touch the bed at a single vertex.
        // Leave fixed pins pointing up so they cannot become the first layer.
        const bool fixed_pins = std::any_of(pins.begin(), pins.end(), [](const json& pin) { return !pin[4].get<bool>(); });
        if (!fixed_pins) {
            bottom_motion.linear() = Eigen::AngleAxisd(PI, Vec3d::UnitX()).toRotationMatrix();
            lower.transform(bottom_motion.linear());
        }
        const Transform3d inverse = (instance->get_matrix() * part.get_matrix()).inverse();
        separation = (upper.bounding_box().size().x() + lower.bounding_box().size().x()) / 2. + 5.;
        for (auto* piece : {&upper, &lower}) {
            const auto center = piece->bounding_box().center().eval();
            auto& motion = piece == &upper ? top_motion : bottom_motion;
            motion.translation() = bounds.center() - center;
            piece->translate(motion.translation().cast<float>());
            piece->transform(inverse, true);
        }
    } else {
        upper.transform(world.inverse(), true);
        lower.transform(world.inverse(), true);
    }
    require(upper.facets_count() >= 4 && lower.facets_count() >= 4, "Invalid cut.");
    auto* other = model.add_object(obj);
    other->brim_points.clear();
    other->name += " (upper)";
    other->instances.front()->set_offset(instance->get_offset() + Vec3d(keep == "both" ? separation : 0, 0, 0));
    const auto original = instance->get_matrix();
    for (size_t i = obj.volumes.size(); i-- > 0;) {
        auto* src = obj.volumes[i];
        const auto transform = original * src->get_matrix();
        const Transform3d aligned = align * transform;
        const bool selected = src == &part;
        indexed_triangle_set hi, lo;
        if (!selected) {
            TriangleMesh extra = src->mesh();
            extra.transform(aligned, true);
            cut_mesh(extra.its, z, &hi, &lo);
        }
        auto install = [&](ModelObject& dst, indexed_triangle_set& cut, TriangleMesh& main, const Transform3d& motion) {
            if (!selected && cut.indices.empty()) {
                dst.delete_volume(i);
                return;
            }
            auto* v = dst.volumes[i];
            auto painting = v->save_painting();
            const Transform3d from_cut = face_down ? Transform3d(transform.inverse() * motion) : aligned.inverse();
            if (painting && face_down)
                painting->transform(from_cut * aligned);
            if (selected)
                v->set_mesh(std::move(main));
            else {
                TriangleMesh fragment(std::move(cut));
                fragment.transform(from_cut, true);
                v->set_mesh(std::move(fragment));
            }
            v->restore_painting(painting);
            v->calculate_convex_hull();
            v->invalidate_convex_hull_2d();
            v->set_new_unique_id();
            dst.invalidate_bounding_box();
            dst.layer_height_profile.clear();
        };
        install(*other, hi, upper, top_motion);
        install(obj, lo, lower, bottom_motion);
    }
    for (auto* piece : {&obj, other})
        piece->translate_instances(-piece->min_z() * Vec3d::UnitZ());
    if (keep != "both") {
        model.delete_object(keep == "upper" ? &obj : other);
        return;
    }
    double x = bounds.min.x();
    for (const auto& pin : pins) {
        if (!pin[4].get<bool>())
            continue;
        double r = pin[2], h = pin[3];
        auto* dowel = model.add_object("Dowel", "", connector(r, 2 * h));
        dowel->add_instance()->set_offset(Vec3d(x + r, bounds.max.y() + r + 5, h));
        dowel->ensure_on_bed();
        x += 2 * r + 5;
    }
}
} // namespace

void replace_part_mesh(ModelObject& obj, ModelVolume& part, TriangleMesh mesh)
{
    replace_mesh(obj, part, std::move(mesh));
}

json painting(const ModelVolume& part)
{
    json result = json::object();
    for (const auto& [key, member] : channels) {
        const auto& data = (part.*member).get_data();
        if (data.triangles_to_split.empty())
            continue;
        PreviewSelector selector(part.mesh());
        selector.deserialize(data);
        result[key] = selector.rows();
    }
    return result;
}

OpResult advanced_edit(const AdvancedEdit& edit, Model& model, const DynamicPrintConfig& config, int filaments, std::string& error)
{
    try {
        const auto& a = edit.args;
        auto& obj     = *model.objects[index_of(a.at("object"), model.objects.size())];
        int i         = index_of(a.at("volume"), obj.volumes.size());
        auto& part    = *obj.volumes[i];
        require(part.is_model_part() && !obj.instances.empty(), "Select a model part.");
        auto action = a.at("action").get<std::string>();
        if (action == "assemble")
            assemble(obj, part, a);
        else if (action == "displace")
            displace(obj, part, a);
        else if (action == "paint") {
            auto channel = a.at("channel").get<std::string>();
            require(channels.count(channel), "Unknown paint channel.");
            auto& annotation = part.*channels.at(channel);
            TriangleSelector selector(part.mesh());
            selector.deserialize(annotation.get_data());
            const auto& faces = a.at("faces");
            require(faces.is_array() && !faces.empty() && faces.size() <= part.mesh().facets_count() + 10000, "Invalid stroke.");
            int limit               = channel == "material" ? std::min(filaments, int(EnforcerBlockerType::ExtruderMax)) : 2;
            const Transform3d world = obj.instances.front()->get_matrix() * part.get_matrix();
            Transform3d linear      = world;
            linear.translation().setZero();
            const auto inverse = world.inverse();
            size_t samples     = 0;
            for (const auto& face : faces) {
                require(face.is_array() && (face.size() == 2 || face.size() == 6), "Invalid paint sample.");
                int index  = index_of(face.at(0), part.mesh().facets_count());
                auto state = EnforcerBlockerType(index_of(face.at(1), limit + 1));
                if (face.size() == 2) {
                    selector.set_facet(index, state);
                    continue;
                }
                require(++samples <= 10000, "Apply this stroke before continuing.");
                Vec3d hit(number(face[2], -10000, 10000), number(face[3], -10000, 10000), number(face[4], -10000, 10000));
                Vec3f local  = (inverse * hit).cast<float>();
                float radius = number(face[5], 0.1, 500);
                auto cursor  = std::make_unique<TriangleSelector::Sphere>(local, local + Vec3f::UnitZ(), radius, linear,
                                                                          TriangleSelector::ClippingPlane{});
                selector.select_patch(index, std::move(cursor), state, linear, true);
            }
            if (!annotation.set(selector))
                return OpResult::Unchanged;
        } else if (action == "ears") {
            const auto& points = a.at("points");
            require(points.is_array() && points.size() <= 500, "Invalid ear count.");
            BrimPoints ears;
            auto inverse = obj.instances.front()->get_matrix().inverse();
            for (const auto& p : points) {
                Vec3d world(number(p.at(0), -10000, 10000), number(p.at(1), -10000, 10000), 0);
                ears.emplace_back((inverse * world).cast<float>(), number(p.at(2), 0.25, 50));
            }
            obj.brim_points = std::move(ears);
            obj.config.set_key_value("brim_type", new ConfigOptionEnum<BrimType>(obj.brim_points.empty() ? btNoBrim : btPainted));
        } else if (action == "adaptive" || action == "smooth") {
            const auto params = PrintObject::slicing_parameters(config, obj, float(obj.max_z()), Vec3d::Ones());
            require(params.min_layer_height > 0 && params.max_layer_height >= params.min_layer_height &&
                    params.object_print_z_uncompensated_height() > params.first_object_layer_height,
                    "Invalid layer limits or object too short.");
            std::vector<double> data;
            if (action == "adaptive") {
                data = layer_height_profile_adaptive(params, obj, float(number(a.at("quality"), 0, 1)));
            } else {
                const auto radius = index_of(a.at("radius"), 11);
                require(radius > 0, "Invalid smoothing radius.");
                PrintObject::update_layer_height_profile(obj, params, data);
                data = smooth_height_profile(data, params, HeightProfileSmoothingParams(radius, a.value("keep_min", false)));
            }
            obj.layer_height_profile.set(std::move(data));
        } else if (action == "layers") {
            const auto& profile = a.at("profile");
            require(profile.is_array() && profile.size() <= 500, "Invalid profile.");
            if (profile.empty())
                obj.layer_height_profile.clear();
            else {
                double height = obj.instance_bounding_box(0).size().z();
                const auto params = PrintObject::slicing_parameters(config, obj, float(obj.max_z()), Vec3d::Ones());
                double first = params.first_object_layer_height;
                require(height > first, "Too short for a layer profile.");
                std::vector<double> data{0, first, first, first};
                const double min_height = params.min_layer_height;
                const double max_height = params.max_layer_height;
                for (const auto& p : profile) {
                    double z = number(p.at(0), data[data.size() - 2], height);
                    data.push_back(z);
                    data.push_back(number(p.at(1), min_height, max_height));
                }
                if (data[data.size() - 2] < height)
                    data.insert(data.end(), {height, data.back()});
                obj.layer_height_profile.set(std::move(data));
            }
        } else if (action == "cut")
            cut(model, obj, part, a);
        else if (action == "svg" || action == "text")
            emboss(obj, part, a);
        else {
            require(!part.emboss_shape, "Mesh operations require a plain part.");
            TriangleMesh mesh = part.mesh();
            int remove        = -1;
            std::optional<TriangleSelector::SavedPainting> tool_paint;
            if (action == "simplify") {
                indexed_triangle_set its = mesh.its;
                its_quadric_edge_collapse(its, unsigned(number(a.at("target"), 4, mesh.facets_count() - 1)));
                mesh = TriangleMesh(std::move(its));
            } else if (action == "repair") {
                MeshRepairStats stats;
                if (!repair_mesh(mesh, &stats, &error))
                    return OpResult::Refused;
                if (!stats.modified)
                    return OpResult::Unchanged;
            } else {
                remove = index_of(a.at("other"), obj.volumes.size());
                require(i != remove, "Choose another part.");
                const auto& tool = *obj.volumes[remove];
                TriangleMesh rhs = tool.mesh();
                rhs.transform(Transform3d(part.get_matrix().inverse() * tool.get_matrix()), true);
                if (action == "union") {
                    tool_paint = tool.save_painting();
                    if (tool_paint)
                        tool_paint->transform(part.get_matrix().inverse() * tool.get_matrix());
                    MeshBoolean::cgal::plus(mesh, rhs);
                }
                else if (action == "subtract")
                    MeshBoolean::cgal::minus(mesh, rhs);
                else if (action == "intersect")
                    MeshBoolean::cgal::intersect(mesh, rhs);
                else
                    throw std::invalid_argument("Unknown edit.");
            }
            replace_mesh(obj, part, std::move(mesh));
            if (tool_paint)
                part.restore_painting(tool_paint, true);
            if (remove >= 0) {
                obj.delete_volume(remove);
                obj.ensure_on_bed();
            }
        }
        return OpResult::Changed;
    } catch (const std::exception& e) {
        error = e.what();
        return OpResult::Refused;
    }
}
} // namespace Slic3r::Web
