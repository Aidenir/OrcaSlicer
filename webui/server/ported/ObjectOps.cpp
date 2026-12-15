// Ported from src/slic3r/GUI/Selection.cpp
// Ported from src/slic3r/GUI/GLCanvas3D.cpp
// Ported from src/slic3r/GUI/PartPlate.cpp
// Ported from src/slic3r/GUI/Operations/ObjectOps.cpp
// Ported from src/slic3r/GUI/Jobs/OrientJob.cpp
// Ported from src/slic3r/GUI/Plater.cpp
// Ported from src/slic3r/GUI/GUI_ObjectList.cpp
#include "project/ObjectOps.hpp"

#include "libslic3r/Config.hpp"
#include "libslic3r/Geometry.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Orient.hpp"
#include "libslic3r/Polygon.hpp"
#include "libslic3r/PrintConfig.hpp"

#include <algorithm>
#include <cmath>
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

}} // namespace Slic3r::Web
