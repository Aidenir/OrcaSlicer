#pragma once
// What the desktop's object operations do to the model, without its selection and 3D scene: the desktop
// keeps this logic in Selection, GLCanvas3D, PartPlateList and ArrangeJob, which are wxWidgets and
// OpenGL code, so server/ported/ObjectOps.cpp copies it from there.
#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/Point.hpp"

#include <cstddef>
#include <optional>
#include <utility>
#include <vector>

namespace Slic3r {

class Model;
class ModelObject;

namespace Web {

// After an instance moved, rotated, scaled or mirrored, puts it back on the bed when its object drops
// to the bed by itself (GLCanvas3D::do_move(), do_rotate(), do_mirror()). `min_z_before` is the
// instance's lowest point before a rotation, scale or mirror; an instance that sank into the bed stays
// sunk. Without it, as after a move, only one that floats or rests on the bed is dropped.
void settle_instance(ModelObject& object, size_t instance, std::optional<double> min_z_before);

// Whether Drop moves the instance: it floats above the bed or sinks into it (Selection::can_drop()).
bool can_drop(const ModelObject& object, size_t instance);
// Moves the instance down or up onto the bed (Selection::drop()).
void drop_instance(ModelObject& object, size_t instance);

// Mirrors an instance along a world axis (0 = X, 1 = Y, 2 = Z) about the centre of its bounding box,
// then settles it (Selection::mirror(), GLCanvas3D::mirror_selection()).
void mirror_instance(ModelObject& object, size_t instance, int axis);

// The XY move that brings the centre of `box` over `target` (Selection::center()).
Vec3d center_displacement(const BoundingBoxf3& box, const Vec2d& target);

// Where to put the centre of a copy `step` large that starts at `start`: the free cell of a grid of
// such cells over `plate` nearest to `start` (GLCanvas3D::get_nearest_empty_cell()).
Vec2d nearest_empty_cell(const Model& model, const BoundingBoxf& plate, const Vec2d& start, const Vec2d& step, double max_bed_size);

// The plate an item arranged on the current plate `current` goes to (PartPlateList::
// postprocess_bed_index_for_current_plate()): bed 0 is that plate, what did not fit goes to a new
// plate after the `plates` there are, and an item that could not be placed keeps its place (-1).
int bed_index_for_current_plate(int bed_idx, int current, int plates);

}} // namespace Slic3r::Web
