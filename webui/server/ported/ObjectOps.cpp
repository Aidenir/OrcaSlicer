// Ported from src/slic3r/GUI/Selection.cpp
// Ported from src/slic3r/GUI/GLCanvas3D.cpp
// Ported from src/slic3r/GUI/PartPlate.cpp
// Ported from src/slic3r/GUI/Operations/ObjectOps.cpp
// Ported from src/slic3r/GUI/Jobs/OrientJob.cpp
// Ported from src/slic3r/GUI/Plater.cpp
// Ported from src/slic3r/GUI/GUI_ObjectList.cpp
// Ported from src/slic3r/GUI/Gizmos/GLGizmoFlatten.cpp
#include "project/ObjectOps.hpp"

#include "libslic3r/Config.hpp"
#include "libslic3r/Geometry.hpp"
#include "libslic3r/LayOnFace.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Orient.hpp"
#include "libslic3r/Polygon.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/TriangleMesh.hpp"

#include <boost/filesystem/path.hpp>

#include <algorithm>
#include <cmath>
#include <numeric>
#include <vector>

namespace Slic3r { namespace Web {

// GLCanvas3D::do_move(), do_rotate(), do_scale() and do_mirror(): "Fixes sinking/flying instances
// (snaps object to buildplate)".
void settle_instance(ModelObject& object, size_t instance, std::optional<double> min_z_before)
{
    //BBS: don't call translate if the z is zero
    const double shift_z = object.get_instance_min_z(instance);
    // leave sinking instances as sinking
    const bool was_on_or_above = min_z_before && *min_z_before >= SINKING_Z_THRESHOLD;
    if (object.auto_drop && (was_on_or_above || shift_z > SINKING_Z_THRESHOLD) && (shift_z != 0.0f))
        object.translate_instance(instance, Vec3d(0.0, 0.0, -shift_z));
}

// Selection::can_drop() and get_drop_min_z(), for one instance as Ops::drop_objects() drops each.
bool can_drop(const ModelObject& object, size_t instance)
{
    return std::abs(object.get_instance_min_z(instance)) > -SINKING_Z_THRESHOLD;
}

// Selection::drop()
void drop_instance(ModelObject& object, size_t instance)
{
    const double min_z = object.get_instance_min_z(instance);
    if (std::abs(min_z) < -SINKING_Z_THRESHOLD)
        return; // already checked in can_drop()
    object.translate_instance(instance, Vec3d(0, 0, -min_z));
}

// Selection::mirror() of one whole instance: scale_and_translate() with a relative world transformation,
// which transform_instance_relative() applies about the selection's centre, then GLCanvas3D::do_mirror().
void mirror_instance(ModelObject& object, size_t instance, int axis)
{
    const Vec3d mirror((axis == X) ? -1.0 : 1.0, (axis == Y) ? -1.0 : 1.0, (axis == Z) ? -1.0 : 1.0);
    // stores current min_z of instances
    const double        min_z = object.instance_bounding_box(instance).min.z();
    const Vec3d         pivot = object.instance_bounding_box(instance).center();
    ModelInstance&      inst  = *object.instances[instance];
    const Transform3d   trafo = Geometry::translation_transform(pivot) * Geometry::scale_transform(mirror) *
                              Geometry::translation_transform(-pivot);
    inst.set_transformation(Geometry::Transformation(trafo * inst.get_matrix()));
    object.invalidate_bounding_box();
    settle_instance(object, instance, min_z);
}

// Selection::center() and center_plate()
Vec3d center_displacement(const BoundingBoxf3& box, const Vec2d& target)
{
    // calc distance
    const Vec3d src_pos = box.center();
    return Vec3d(target.x() - src_pos.x(), target.y() - src_pos.y(), 0);
}

// GLCanvas3D::get_empty_cells() and get_nearest_empty_cell(). The desktop keeps a cell when any one
// instance leaves it free; a cell is free here when every instance leaves it free, as was meant.
Vec2d nearest_empty_cell(const Model& model, const BoundingBoxf& bbox, const Vec2d& start_point, const Vec2d& step, double max_bed_size)
{
    std::vector<Vec2d> cells;
    auto min_x = start_point.x() - step(0) * int((start_point.x() - bbox.min.x()) / step(0));
    auto min_y = start_point.y() - step(1) * int((start_point.y() - bbox.min.y()) / step(1));
    for (double x = min_x; x < bbox.max.x() - step(0) / 2; x += step(0))
        for (double y = min_y; y < bbox.max.y() - step(1) / 2; y += step(1))
        {
            cells.emplace_back(x, y);
        }
    for (const ModelObject* model_object : model.objects) {
        if (model_object->instances.empty())
            continue;
        const ModelInstance* model_instance0 = model_object->instances.front();
        Polygon hull_2d = model_object->convex_hull_2d(Geometry::assemble_transform({ 0.0, 0.0, model_instance0->get_offset().z() }, model_instance0->get_rotation(),
            model_instance0->get_scaling_factor(), model_instance0->get_mirror()));
        if (hull_2d.empty())
            continue;

        const auto& instances = model_object->instances;
        double rotation_z0 = instances.front()->get_rotation().z();
        for (const auto& instance : instances) {
            Geometry::Transformation transformation;
            const Vec3d& offset = instance->get_offset();
            transformation.set_offset({ scale_(offset.x()), scale_(offset.y()), 0.0 });
            transformation.set_rotation(Z, instance->get_rotation().z() - rotation_z0);
            const Transform3d& trafo = transformation.get_matrix();
            Polygon inst_hull_2d = hull_2d.transform(trafo);

            cells.erase(std::remove_if(cells.begin(), cells.end(),
                                       [&](const Vec2d& cell) { return inst_hull_2d.contains(Point(scale_(cell.x()), scale_(cell.y()))); }),
                        cells.end());
        }
    }

    Vec2d start = start_point;
    if (start_point(0) < 0 && start_point(1) < 0) {
        start(0) = bbox.center()(0);
        start(1) = bbox.center()(1);
    }
    const auto nearest = std::min_element(cells.begin(), cells.end(), [start](const Vec2d& cell1, const Vec2d& cell2) {return (cell1 - start).norm() < (cell2 - start).norm(); });
    if (nearest != cells.end())
        return *nearest;
    // get_size_proportional_to_max_bed_size(0.05)
    double offset = 0.05 * max_bed_size;
    return { start_point(0) + offset, start_point(1) + offset };
}

// PartPlateList::postprocess_bed_index_for_current_plate()
int bed_index_for_current_plate(int bed_idx, int current, int plates)
{
    if (bed_idx == -1)
    {
        //outarea for large object
        return bed_idx;
    }
    else if (bed_idx == 0)
        return bed_idx + current;
    else
        return plates;
}

namespace {

// OrientJob.cpp's setMinimalSupportAreaPrams(): Auto Orient's default, "minimal support area".
void set_minimal_support_area_params(orientation::OrientParams& out)
{
    out.TAR_A                          = 0.015f;
    out.TAR_B                          = 0.177f;
    out.RELATIVE_F                     = 20;
    out.CONTOUR_F                      = 0.5f;
    out.BOTTOM_F                       = 2.5f;
    out.BOTTOM_HULL_F                  = 0.1f;
    out.TAR_C                          = 0.1f;
    out.TAR_D                          = 1;
    out.TAR_E                          = 0.0115f;
    out.FIRST_LAY_H                    = 0.2f;
    out.VECTOR_TOL                     = -0.00083f;
    out.NEGL_FACE_SIZE                 = 0.01f;
    out.ASCENT                         = -0.5f;
    out.PLAFOND_ADV                    = 0.0599f;
    out.CONTOUR_AMOUNT                 = 0.0182427f;
    out.OV_H                           = 2.574f;
    out.height_offset                  = 2.3728f;
    out.height_log                     = 0.041375f;
    out.height_log_k                   = 1.9325457f;
    out.LAF_MAX                        = 0.999f;
    out.LAF_MIN                        = 0.97f;
    out.TAR_LAF                        = 0.001f;
    out.TAR_PROJ_AREA                  = 0.1f;
    out.BOTTOM_MIN                     = 0.1f;
    out.BOTTOM_MAX                     = 2000;
    out.height_to_bottom_hull_ratio_MIN = 1;
    out.BOTTOM_HULL_MAX                = 2000;
    out.APPERANCE_FACE_SUPP            = 3;
    out.overhang_angle                 = 60.f;
    out.use_low_angle_face             = true;
    out.min_volume                     = false;
    out.fun_dir                        = {};
    out.parallel                       = true;
    out.progressind                    = {};
    out.stopcondition                  = {};
}

// OrientJob::get_orient_mesh()
orientation::OrientMesh get_orient_mesh(ModelInstance* instance, const DynamicPrintConfig& config)
{
    using OrientMesh = orientation::OrientMesh;
    OrientMesh om;
    auto       obj = instance->get_object();
    om.name        = obj->name;
    om.mesh        = obj->mesh();
    if (obj->config.has("support_threshold_angle"))
        om.overhang_angle = obj->config.opt_int("support_threshold_angle");
    else if (config.has("support_threshold_angle"))
        om.overhang_angle = config.opt_int("support_threshold_angle");

    if (config.has("fan_direction") && config.has("auxiliary_fan")) {
        FanDirection config_dir = config.option<ConfigOptionEnum<FanDirection>>("fan_direction")->value;
        if (config_dir == FanDirection::fdUndefine || !config.opt_bool("auxiliary_fan")) {
            // no part cooling airflow to face, keep the orientation around the z axis unchanged
            om.cooling_direction = {0, 0, 0};
        } else if (config_dir == FanDirection::fdRight) {
            om.cooling_direction = {1, 0, 0};
            om.has_cooling_fan   = true;
        } else {
            om.cooling_direction = {-1, 0, 0};
            om.has_cooling_fan   = true;
        }
    }

    om.setter = [instance](const OrientMesh& p) {
        instance->rotate(p.rotation_matrix);
        instance->rotate(p.rotation_matrix_vertical);
        instance->get_object()->invalidate_bounding_box();
        instance->get_object()->ensure_on_bed();
    };
    return om;
}

} // namespace

// OrientJob::process() with the canvas's default OrientSettings (min_area), then finalize().
void orient_instances(Model& model, const std::vector<std::pair<size_t, size_t>>& selected,
                      const std::vector<std::pair<size_t, size_t>>& unselected, const DynamicPrintConfig& config)
{
    orientation::OrientMeshs chosen, others;
    for (const auto& [o, i] : selected)
        chosen.emplace_back(get_orient_mesh(model.objects[o]->instances[i], config));
    for (const auto& [o, i] : unselected)
        others.emplace_back(get_orient_mesh(model.objects[o]->instances[i], config));
    orientation::OrientParams params;
    set_minimal_support_area_params(params);
    params.min_volume = false;
    // The job reports progress and can be cancelled; here it runs to the end.
    params.stopcondition = []() { return false; };
    params.progressind   = [](unsigned, std::string) {};
    orientation::orient(chosen, others, params);
    for (const orientation::OrientMesh& mesh : chosen)
        mesh.apply();
}

// Plater::increase_instances()
void add_instances(Model& model, ModelObject& object, size_t num, double offset_base)
{
    ModelInstance* model_instance = object.instances.back();
    double         offset         = offset_base;
    for (size_t i = 0; i < num; i++, offset += offset_base) {
        Vec3d offset_vec = model_instance->get_offset() + Vec3d(offset, offset, 0.0);
        // ORCA: Copy the whole transformation. Rebuilt from scale, rotation and mirror it loses a skew.
        Geometry::Transformation transformation = model_instance->get_transformation();
        transformation.set_offset(offset_vec);
        object.add_instance()->set_transformation(transformation);
    }
    // ORCA: Place the copies of the last instance in the assembly view, otherwise they overlap.
    const size_t first_copy = object.instances.size() - num;
    model.set_assembly_pos_of_copies(&object, first_copy - 1, first_copy);
}

// Plater::priv::split_object(), and load_model_objects() for the pieces it adds.
SplitResult split_object(Model& model, size_t obj_idx, std::optional<bool> keep_z)
{
    // Split in a copy, which split() adds the pieces to.
    Model        new_model            = model;
    ModelObject* current_model_object = new_model.objects[obj_idx];
    ModelObjectPtrs new_objects;
    // Preferences' "keep_painting", off unless set.
    current_model_object->split(&new_objects, false);
    if (new_objects.size() == 1)
        return SplitResult::OnePiece;

    const auto is_atleast_one_floating = [&new_objects]() {
        for (ModelObject* new_object : new_objects)
            if (new_object->get_instance_min_z(0) >= SINKING_MIN_Z_THRESHOLD)
                return true;
        return false;
    };
    bool split_auto_drop = true;
    if (current_model_object->auto_drop && is_atleast_one_floating()) {
        if (!keep_z)
            return SplitResult::Unanswered;
        if (*keep_z)
            split_auto_drop = false;
    }

    model.delete_object(obj_idx);
    for (ModelObject* model_object : new_objects) {
        ModelObject* object = model.add_object(*model_object);
        object->sort_volumes(true);
        if (!split_auto_drop) {
            object->auto_drop = false;
            // if under the bed, move over the bed
            double dist_to_bed = std::min(object->min_z(), double(0));
            object->translate_instances(Vec3d(0, 0, -dist_to_bed));
        } else {
            object->ensure_on_bed(false);
        }
    }
    return SplitResult::Split;
}

// ObjectList::set_extruder_for_items(), for an object's item.
void set_object_filament(ModelObject& object, int extruder)
{
    // BBS: handle extruder 0 for part, use it's parent extruder
    const int new_extruder = extruder == 0 ? 1 : extruder;
    ModelConfig& config = object.config;
    if (config.has("extruder"))
        config.set("extruder", new_extruder);
    else
        config.set_key_value("extruder", new ConfigOptionInt(new_extruder));

    // for object, clear all its part volume's extruder config
    for (ModelVolume* mv : object.volumes) {
        if (mv->type() == ModelVolumeType::MODEL_PART && mv->config.has("extruder"))
            mv->config.erase("extruder");
    }
}

// ObjectList::set_extruder_for_items(), for a volume's item.
bool set_volume_filament(ModelObject& object, size_t volume, int extruder)
{
    ModelVolume* mv = object.volumes[volume];
    if (!mv->is_model_part() && !mv->is_region_modifier())
        return false;
    // BBS: handle extruder 0 for part, use it's parent extruder
    int new_extruder = extruder;
    if (extruder == 0 && mv->type() == ModelVolumeType::MODEL_PART)
        new_extruder = object_filament(object);
    ModelConfig& config = mv->config;
    if (config.has("extruder"))
        config.set("extruder", new_extruder);
    else
        config.set_key_value("extruder", new ConfigOptionInt(new_extruder));
    return true;
}

// The object's row of the object list: its own filament, or the first (ObjectDataViewModel::AddObject()).
int object_filament(const ModelObject& object)
{
    return object.config.has("extruder") ? object.config.extruder() : 1;
}

// ObjectList::del_subobject_from_object(), for a volume.
bool delete_volume(ModelObject& object, size_t idx, std::string& error)
{
    const auto volume = object.volumes[idx];

    // if user is deleting the last solid part, throw error
    int solid_cnt = 0;
    for (auto vol : object.volumes)
        if (vol->is_model_part())
            ++solid_cnt;
    if (volume->is_model_part() && solid_cnt == 1) {
        error = "Deleting the last solid part is not allowed.";
        return false;
    }
    // The desktop asks there whether to invalidate the cut info (del_from_cut_object()).
    if (object.is_cut() && (volume->is_model_part() || volume->is_negative_volume())) {
        error = "The object is cut; deleting its parts would invalidate the cut info.";
        return false;
    }

    if (volume->is_model_part())
        for (int pm_idx = int(object.volumes.size()) - 1; pm_idx > int(idx); --pm_idx)
            if (const ModelVolume* pm = object.volumes[pm_idx]; pm->is_painted_modifier() && object.painted_modifier_host(*pm) == volume)
                object.delete_volume(pm_idx);
    object.delete_volume(idx);

    if (object.volumes.size() == 1) {
        const auto last_volume = object.volumes[0];
        if (!last_volume->config.empty()) {
            object.config.apply(last_volume->config);
            last_volume->config.reset();
        }
    }
    return true;
}

// ObjectList: primitive_size_names(), as the number of dimensions of each shape.
static size_t primitive_dimensions(const std::string& type_name)
{
    if (type_name == "Cube")
        return 3;
    if (type_name == "Cylinder" || type_name == "Cone" || type_name == "Disc" || type_name == "Torus")
        return 2;
    if (type_name == "Sphere")
        return 1;
    return 0;
}

// A dimension a primitive can have.
static bool is_primitive_dimension(double value) { return std::isfinite(value) && value > 0.; }

bool is_primitive_size(const std::string& type_name, const std::vector<double>& size)
{
    return primitive_dimensions(type_name) > 0 && size.size() == primitive_dimensions(type_name) &&
           std::all_of(size.begin(), size.end(), is_primitive_dimension);
}

// ObjectList: primitive_size_fields(), its values: the size the desktop starts the size dialog with.
std::vector<double> default_primitive_size(const std::string& type_name, double max_bed_size)
{
    // GLCanvas3D::get_size_proportional_to_max_bed_size(0.1)
    const double side = 0.1 * max_bed_size;

    std::vector<double> fields(primitive_dimensions(type_name), side);
    if (type_name == "Disc")
        fields[1] = 0.2;
    else if (type_name == "Torus") {
        fields[0] = 0.75 * side;
        fields[1] = 0.25 * side;
    }
    return fields;
}

// Angle step that keeps the facets of a circle of this radius within 0.002 mm of it, in 16 to 720 segments.
static double primitive_angle_step(double radius)
{
    const double step = 2. * std::acos(1. - std::min(1., 0.002 / radius));
    return std::clamp(step, 2. * PI / 720., 2. * PI / 16.);
}

// size holds the values of primitive_size_fields(type_name).
static TriangleMesh create_mesh(const std::string& type_name, const std::vector<double>& size, const BoundingBoxf3& bb)
{
    TriangleMesh mesh;
    if (type_name == "Cube")
        // Sitting on the print bed, left front front corner at (0, 0).
        mesh = TriangleMesh(its_make_cube(size[0], size[1], size[2]));
    else if (type_name == "Cylinder" || type_name == "Disc")
        // Centered around 0, sitting on the print bed.
        mesh = TriangleMesh(its_make_cylinder(0.5 * size[0], size[1], primitive_angle_step(0.5 * size[0])));
    else if (type_name == "Sphere")
        // Centered around 0, half the sphere below the print bed, half above.
        mesh = TriangleMesh(its_make_sphere(0.5 * size[0], primitive_angle_step(0.5 * size[0])));
    else if (type_name == "Slab")
        // Sitting on the print bed, left front front corner at (0, 0).
        mesh = TriangleMesh(its_make_cube(bb.size().x() * 1.5, bb.size().y() * 1.5, bb.size().z() * 0.5));
    else if (type_name == "Cone")
        mesh = TriangleMesh(its_make_cone(0.5 * size[0], size[1], primitive_angle_step(0.5 * size[0])));
    else if (type_name == "Torus") {
        const double tube_radius = 0.5 * size[1];
        const double radius      = 0.5 * size[0] + tube_radius;
        mesh = TriangleMesh(its_make_torus(radius, tube_radius, primitive_angle_step(radius + tube_radius), primitive_angle_step(tube_radius)));
    }
    return mesh;
}

// ObjectList::apply_object_instance_transfrom_to_all_volumes(), without the assembly view's poses.
static void apply_object_instance_transfrom_to_all_volumes(ModelObject* model_object)
{
    // ORCA: Rotation, scale and mirror of the first instance, without its offset.
    const Transform3d instance_matrix         = model_object->instances[0]->get_transformation().get_matrix_no_offset();
    const Transform3d instance_inverse_matrix = instance_matrix.inverse();

    // ORCA: Apply this transform to the volumes.
    for (ModelVolume* volume : model_object->volumes) {
        const Transform3d new_matrix = instance_matrix * volume->get_matrix();
        volume->set_transformation(new_matrix);
    }

    // ORCA: Remove it from every instance, so that none of them moves: the volumes are shared by all instances.
    for (ModelInstance* instance : model_object->instances) {
        const Vec3d offset     = instance->get_offset();
        Transform3d new_matrix = instance->get_transformation().get_matrix_no_offset() * instance_inverse_matrix;
        // ORCA: Usual case, same rotation and scale as the first instance: exact identity instead of rounding noise.
        if (new_matrix.isApprox(Transform3d::Identity()))
            new_matrix.setIdentity();
        new_matrix.translation() = offset;
        instance->set_transformation(Geometry::Transformation(new_matrix));
    }

    // ORCA: The setters above do not invalidate the cached bounding boxes.
    model_object->invalidate_bounding_box();
    model_object->ensure_on_bed();
}

// ObjectList::load_generic_subobject(), for a part or modifier of the object.
TriangleMesh primitive_mesh(const std::string& shape, const std::vector<double>& size)
{
    return create_mesh(shape, size, BoundingBoxf3{});
}

ModelVolume* add_primitive(ModelObject& model_object, size_t instance_idx, ModelVolumeType type, const std::string& type_name,
                           const std::vector<double>& size, const std::string& name)
{
    // Bounding box of the selected instance in world coordinate system including the translation, without modifiers.
    BoundingBoxf3 instance_bb = model_object.instance_bounding_box(instance_idx);

    TriangleMesh mesh = create_mesh(type_name, size, instance_bb);

    // Mesh will be centered when loading.
    ModelVolume* new_volume = model_object.add_volume(std::move(mesh), type);

    // First (any) GLVolume of the selected instance. They all share the same instance matrix.
    const Geometry::Transformation& v = model_object.instances[instance_idx]->get_transformation();
    // Transform the new modifier to be aligned with the print bed.
    new_volume->set_transformation(v.get_matrix_no_offset().inverse());
    const BoundingBoxf3 mesh_bb = new_volume->mesh().bounding_box();
    // Set the modifier position.
    auto offset = (type_name == "Slab") ?
        // Slab: Lift to print bed
        Vec3d(0., 0., 0.5 * mesh_bb.size().z() + instance_bb.min.z() - v.get_offset().z()) :
        // Translate the new modifier to be pickable: move to the left front corner of the instance's bounding box, lift to print bed.
        Vec3d(instance_bb.max.x(), instance_bb.min.y(), instance_bb.min.z()) + 0.5 * mesh_bb.size() - v.get_offset();
    new_volume->set_offset(v.get_matrix_no_offset().inverse() * offset);

    new_volume->name = name;

    // set a default extruder value, since user can't add it manually
    // BBS
    int extruder_id = 0;
    if (new_volume->type() == ModelVolumeType::MODEL_PART && model_object.config.has("extruder"))
        extruder_id = model_object.config.opt_int("extruder");
    new_volume->config.set_key_value("extruder", new ConfigOptionInt(extruder_id));
    new_volume->source.is_from_builtin_objects = true;

    // apply the instance transform to all volumes and reset instance transform except the offset
    apply_object_instance_transfrom_to_all_volumes(&model_object);
    return new_volume;
}

// ObjectList::load_modifier(), for one file that is not from the gallery.
ModelVolume* add_volume_from(ModelObject& model_object, Model& model, ModelVolumeType type, const std::string& input_file, size_t obj_idx)
{
    for (auto object : model.objects) {
        if (model_object.origin_translation != Vec3d::Zero()) {
            object->center_around_origin();
            const Vec3d delta = model_object.origin_translation - object->origin_translation;
            for (auto volume : object->volumes) {
                volume->translate(delta);
            }
        }
    }

    model.add_default_instances();
    TriangleMesh mesh = model.mesh();
    // Mesh will be centered when loading.
    ModelVolume* new_volume = model_object.add_volume(std::move(mesh), type);
    new_volume->name = boost::filesystem::path(input_file).filename().string();

    // set a default extruder value, since user can't add it manually
    // BBS
    int extruder_id = 0;
    if (new_volume->type() == ModelVolumeType::MODEL_PART && model_object.config.has("extruder"))
        extruder_id = model_object.config.opt_int("extruder");
    new_volume->config.set_key_value("extruder", new ConfigOptionInt(extruder_id));
    // update source data
    new_volume->source.input_file = input_file;
    new_volume->source.object_idx = int(obj_idx);
    new_volume->source.volume_idx = int(model_object.volumes.size()) - 1;
    if (model.objects.size() == 1 && model.objects.front()->volumes.size() == 1)
        new_volume->source.mesh_offset = model.objects.front()->volumes.front()->source.mesh_offset;

    new_volume->set_offset(new_volume->source.mesh_offset - model_object.volumes.front()->source.mesh_offset);
    return new_volume;
}

// GLGizmoFlatten::update_planes(), without the VBOs and raycasters.
std::vector<FlattenPlane> flatten_planes(const ModelObject& object)
{
    std::vector<FlattenPlane> out;
    if (object.instances.empty())
        return out;
    const ModelObject* mo = &object;
    const Transform3d &inst_matrix = mo->instances.front()->get_matrix_no_offset();
    // The candidate faces are shared with the CLI --ground-* options, the rest only prepares them for rendering.
    std::vector<LayOnFacePlane> planes = lay_on_face_planes(*mo, inst_matrix);

    // We only keep the 254 largest planes (because of the picking pass limitations):
    planes.resize(std::min((int)planes.size(), 254));

    for (LayOnFacePlane& plane : planes) {
        // The outline is convex and lies in the plane frame, where the plane is horizontal.
        Pointf3s& polygon = plane.outline;

        // We will shrink the polygon a little bit so it does not touch the object edges:
        Vec3d centroid = std::accumulate(polygon.begin(), polygon.end(), Vec3d(0.0, 0.0, 0.0));
        centroid /= (double)polygon.size();
        for (auto& vertex : polygon)
            vertex = 0.9f*vertex + 0.1f*centroid;

        // Polygon is now simple and convex, we'll round the corners to make them look nicer.
        // The algorithm takes a vertex, calculates middles of respective sides and moves the vertex
        // towards their average (controlled by 'aggressivity'). This is repeated k times.
        // In next iterations, the neighbours are not always taken at the middle (to increase the
        // rounding effect at the corners, where we need it most).
        const unsigned int k = 10; // number of iterations
        const float aggressivity = 0.2f;  // agressivity
        const unsigned int N = polygon.size();
        std::vector<std::pair<unsigned int, unsigned int>> neighbours;
        if (k != 0) {
            Pointf3s points_out(2*k*N); // vector long enough to store the future vertices
            for (unsigned int j=0; j<N; ++j) {
                points_out[j*2*k] = polygon[j];
                neighbours.push_back(std::make_pair((int)(j*2*k-k) < 0 ? (N-1)*2*k+k : j*2*k-k, j*2*k+k));
            }

            for (unsigned int i=0; i<k; ++i) {
                // Calculate middle of each edge so that neighbours points to something useful:
                for (unsigned int j=0; j<N; ++j)
                    if (i==0)
                        points_out[j*2*k+k] = 0.5f * (points_out[j*2*k] + points_out[j==N-1 ? 0 : (j+1)*2*k]);
                    else {
                        float r = 0.2+0.3/(k-1)*i; // the neighbours are not always taken in the middle
                        points_out[neighbours[j].first] = r*points_out[j*2*k] + (1-r) * points_out[neighbours[j].first-1];
                        points_out[neighbours[j].second] = r*points_out[j*2*k] + (1-r) * points_out[neighbours[j].second+1];
                    }
                // Now we have a triangle and valid neighbours, we can do an iteration:
                for (unsigned int j=0; j<N; ++j)
                    points_out[2*k*j] = (1-aggressivity) * points_out[2*k*j] +
                                        aggressivity*0.5f*(points_out[neighbours[j].first] + points_out[neighbours[j].second]);

                for (auto& n : neighbours) {
                    ++n.first;
                    --n.second;
                }
            }
            polygon = points_out; // replace the coarse polygon with the smooth one that we just created
        }


        // Raise a bit above the object surface to avoid flickering:
        for (auto& b : polygon)
            b(2) += 0.1f;

        // Transform back to 3D (and also back to mesh coordinates)
        out.push_back({plane.normal, transform(polygon, inst_matrix.inverse() * plane.to_plane_frame.inverse())});
    }
    return out;
}

}} // namespace Slic3r::Web
