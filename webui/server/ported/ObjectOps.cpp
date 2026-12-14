// Ported from src/slic3r/GUI/Selection.cpp
// Ported from src/slic3r/GUI/GLCanvas3D.cpp
// Ported from src/slic3r/GUI/PartPlate.cpp
// Ported from src/slic3r/GUI/Operations/ObjectOps.cpp
#include "project/ObjectOps.hpp"

#include "libslic3r/Geometry.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Polygon.hpp"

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

}} // namespace Slic3r::Web
