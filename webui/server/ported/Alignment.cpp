// Ported from src/slic3r/GUI/Gizmos/GLGizmoAlignment.cpp
#include "project/ObjectOps.hpp"

#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Point.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <optional>
#include <string>
#include <vector>

namespace Slic3r { namespace Web {

namespace {

bool is_z(AlignType type)
{
    return type == AlignType::Z_MIN || type == AlignType::CENTER_Z || type == AlignType::Z_MAX || type == AlignType::DISTRIBUTE_Z;
}

int axis_of(AlignType type)
{
    switch (type) {
    case AlignType::CENTER_X: case AlignType::X_MIN: case AlignType::X_MAX: case AlignType::DISTRIBUTE_X: return 0;
    case AlignType::CENTER_Y: case AlignType::Y_MIN: case AlignType::Y_MAX: case AlignType::DISTRIBUTE_Y: return 1;
    default: return 2;
    }
}

bool is_min(AlignType type) { return type == AlignType::X_MIN || type == AlignType::Y_MIN || type == AlignType::Z_MIN; }
bool is_max(AlignType type) { return type == AlignType::X_MAX || type == AlignType::Y_MAX || type == AlignType::Z_MAX; }

// GLGizmoAlignment::get_current_coord()
double get_current_coord(AlignType type, const BoundingBoxf3& bbox)
{
    const int axis = axis_of(type);
    return is_min(type) ? bbox.min[axis] : is_max(type) ? bbox.max[axis] : bbox.center()[axis];
}

struct ObjectInfo
{
    size_t        object_idx;
    size_t        instance_idx;
    BoundingBoxf3 bbox;
    Vec3d         center;
};

// GLGizmoAlignment::get_selected_objects_info(), on the world axes.
std::vector<ObjectInfo> get_selected_objects_info(const Model& model, const std::vector<AlignItem>& items, BoundingBoxf3& big_bb)
{
    std::vector<ObjectInfo> objects;
    for (const AlignItem& item : items) {
        const BoundingBoxf3 bbox = model.objects[item.object]->instance_bounding_box(item.instance);
        big_bb.merge(bbox);
        objects.push_back({item.object, item.instance, bbox, bbox.center()});
    }
    return objects;
}

// GLGizmoAlignment::apply_transformation(), then GLCanvas3D::do_move()'s settling of the instance.
bool apply_transformation(Model& model, const ObjectInfo& obj, const Vec3d& displacement)
{
    if (displacement.norm() <= 1e-6)
        return false;
    ModelObject& object = *model.objects[obj.object_idx];
    object.translate_instance(obj.instance_idx, displacement);
    settle_instance(object, obj.instance_idx, std::nullopt);
    return true;
}

} // namespace

// GLGizmoAlignment::get_items_count() of an Instance selection; the plate check is the caller's.
size_t align_items_count(const Model& model, const std::vector<AlignItem>& items, AlignType type, bool align_parent, std::string* why_not)
{
    auto cannot_move = [why_not](const std::string& reason) {
        if (why_not != nullptr)
            *why_not = reason;
        return size_t(0);
    };
    // The plate gives no Z target, and aligning to its bottom would duplicate Drop.
    if (is_z(type) && align_parent)
        return cannot_move("Aligning to the plate is available in X and Y only");
    for (const AlignItem& item : items)
        // Auto-drop would put a raised object back on the bed and leave a lowered one sunk.
        if (is_z(type) && model.objects[item.object]->auto_drop)
            return cannot_move("Turn off Auto-Drop for the selected objects to move them in Z");
    return items.size();
}

// GLGizmoAlignment::can_align() and can_distribute()
bool can_align(const Model& model, const std::vector<AlignItem>& items, AlignType type, bool align_parent, std::string* why_not)
{
    if (type >= AlignType::DISTRIBUTE_X)
        return align_items_count(model, items, type, false, why_not) >= 3;
    return align_items_count(model, items, type, align_parent, why_not) >= (align_parent ? 1 : 2);
}

// GLGizmoAlignment::get_parent_box() of objects: the plate's box, as high as the instances, kept off its edge.
BoundingBoxf3 align_parent_box(const Model& model, const std::vector<AlignItem>& items, const BoundingBoxf& plate)
{
    BoundingBoxf3 instances_box;
    get_selected_objects_info(model, items, instances_box);
    BoundingBoxf3 box(Vec3d(plate.min.x(), plate.min.y(), 0.), Vec3d(plate.max.x(), plate.max.y(), instances_box.max.z()));
    box.min += Vec3d(0.1, 0.1, 0.1);
    box.max -= Vec3d(0.1, 0.1, 0.1);
    return box;
}

// GLGizmoAlignment::align_objects_generic() and align_to_center() of objects; with `parent_box`, to it.
bool align_instances(Model& model, const std::vector<AlignItem>& items, AlignType type, const std::optional<BoundingBoxf3>& parent_box)
{
    BoundingBoxf3 big_bb;
    auto          objects = get_selected_objects_info(model, items, big_bb);
    if (objects.empty())
        return false;
    const int axis  = axis_of(type);
    bool      moved = false;
    if (parent_box) {
        // The selection moves together.
        const double reference_coord = get_current_coord(type, *parent_box);
        Vec3d        displacement    = Vec3d::Zero();
        displacement[axis]           = reference_coord - get_current_coord(type, big_bb);
        for (const auto& obj : objects)
            moved |= apply_transformation(model, obj, displacement);
        return moved;
    }
    if (!is_min(type) && !is_max(type)) {
        // Each to the centre of the selection's box.
        const double selection_center = get_current_coord(type, big_bb);
        for (const auto& obj : objects) {
            Vec3d displacement = Vec3d::Zero();
            displacement[axis] = selection_center - get_current_coord(type, obj.bbox);
            moved |= apply_transformation(model, obj, displacement);
        }
        return moved;
    }
    double reference_coord = get_current_coord(type, objects[0].bbox);
    for (const auto& obj : objects) {
        const double coord = get_current_coord(type, obj.bbox);
        reference_coord    = is_max(type) ? std::max(reference_coord, coord) : std::min(reference_coord, coord);
    }
    for (const auto& obj : objects) {
        Vec3d displacement = Vec3d::Zero();
        displacement[axis] = reference_coord - get_current_coord(type, obj.bbox);
        moved |= apply_transformation(model, obj, displacement);
    }
    return moved;
}

// GLGizmoAlignment::distribute_objects_generic() of objects: their centres evenly between the outermost two.
bool distribute_instances(Model& model, const std::vector<AlignItem>& items, AlignType type)
{
    BoundingBoxf3 big_bb;
    auto          objects = get_selected_objects_info(model, items, big_bb);
    if (objects.size() < 3)
        return false;
    const int axis = axis_of(type);
    std::sort(objects.begin(), objects.end(), [axis](const ObjectInfo& a, const ObjectInfo& b) { return a.center[axis] < b.center[axis]; });

    const double min_coord      = objects.front().center[axis];
    const double max_coord      = objects.back().center[axis];
    const double total_distance = max_coord - min_coord;
    const double interval       = (objects.size() > 1) ? total_distance / (objects.size() - 1) : 0;
    bool         moved          = false;
    for (size_t i = 1; i < objects.size() - 1; ++i) {
        const double offset = min_coord + i * interval - objects[i].center[axis];
        if (std::abs(offset) > 1e-6) {
            Vec3d displacement = Vec3d::Zero();
            displacement[axis] = offset;
            moved |= apply_transformation(model, objects[i], displacement);
        }
    }
    return moved;
}

}} // namespace Slic3r::Web
