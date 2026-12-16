#pragma once
// What the desktop's object operations do to the model, without its selection and 3D scene: the desktop
// keeps this logic in Selection, GLCanvas3D, PartPlateList and ArrangeJob, which are wxWidgets and
// OpenGL code, so server/ported/ObjectOps.cpp copies it from there.
#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/Point.hpp"

#include <cstddef>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace Slic3r {

class DynamicPrintConfig;
class Model;
class ModelObject;
class ModelVolume;
class TriangleMesh;
enum class ModelVolumeType : int;

namespace Web {
TriangleMesh primitive_mesh(const std::string& shape, const std::vector<double>& size);
void replace_part_mesh(ModelObject&, ModelVolume&, TriangleMesh);

// After an instance moved, rotated, scaled or mirrored, puts it back on the bed when its object drops
// to the bed by itself (GLCanvas3D::do_move(), do_rotate(), do_mirror()). `min_z_before` is the
// instance's lowest point before a rotation, scale or mirror; an instance that sank into the bed stays
// sunk. Without it, as after a move, only one that floats or rests on the bed is dropped.
void settle_instance(ModelObject& object, size_t instance, std::optional<double> min_z_before);

// Whether Drop moves the instance: it floats above the bed or sinks into it (Selection::can_drop()).
bool can_drop(const ModelObject& object, size_t instance);
// Moves the instance down or up onto the bed (Selection::drop()).
void drop_instance(ModelObject& object, size_t instance);

// A face Lay on face offers, as its gizmo draws it (GLGizmoFlatten::update_planes()): the outline of
// a face of the object's convex hull, shrunk and rounded, a little off the face; in object coordinates.
struct FlattenPlane
{
    Vec3d    normal;   // outward
    Pointf3s vertices; // convex, in order
};
// The faces Lay on face offers for the object, largest first, measured on its first instance.
std::vector<FlattenPlane> flatten_planes(const ModelObject& object);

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

// Turns each of `selected` (object, instance) to the orientation that needs the least support, as Auto
// Orient does with its default settings (OrientJob::process(), get_orient_mesh()); `unselected` are
// the other printable instances, which the orientation takes as excluded.
void orient_instances(Model& model, const std::vector<std::pair<size_t, size_t>>& selected,
                      const std::vector<std::pair<size_t, size_t>>& unselected, const DynamicPrintConfig& config);

// Adds `num` copies of the object's last instance, each one step of `offset_base` further along X and
// Y than the one before (Plater::increase_instances()).
void add_instances(Model& model, ModelObject& object, size_t num, double offset_base);

enum class SplitResult {
    Split,
    OnePiece,   // "The selected object couldn't be split."
    Unanswered, // a piece floats and the object drops to the bed: whether to keep Z is to be asked
};
// Splits an object into one object per shell (Plater::priv::split_object()). The object is removed
// and its pieces are added last. `keep_z` answers "Disable Auto-Drop to preserve Z positioning?",
// asked when a piece floats and the object drops to the bed by itself.
SplitResult split_object(Model& model, size_t object, std::optional<bool> keep_z);

// Change Filament of an object: its filament (1 for 0), which its parts then follow
// (ObjectList::set_extruder_for_items()).
void set_object_filament(ModelObject& object, int extruder);
// Change Filament of a part or modifier: 0 is the object's filament for a part, and "Default" for a
// modifier. Returns false for a volume that has no filament (a negative part, a support blocker…).
bool set_volume_filament(ModelObject& object, size_t volume, int extruder);
// The filament the object list shows on an object's row.
int object_filament(const ModelObject& object);
// Delete of a part, modifier or other volume (ObjectList::del_subobject_from_object()). The last solid
// part cannot go, nor a part of a cut object; then `error` says why and nothing changed.
bool delete_volume(ModelObject& object, size_t volume, std::string& error);

// Whether `size` gives each dimension of the shape ("Cube": X, Y, Z; "Cylinder", "Cone", "Disc": diameter,
// height; "Sphere": diameter; "Torus": inner diameter, tube diameter), each above 0.
bool is_primitive_size(const std::string& type_name, const std::vector<double>& size);
// The size the desktop offers for a shape on a bed this large (ObjectList's primitive size dialog).
std::vector<double> default_primitive_size(const std::string& type_name, double max_bed_size);
// Add Part / Add Modifier / … > Cube, Cylinder, …: a volume of the shape at the front left corner of the
// instance, on the bed (ObjectList::load_generic_subobject()). `type_name` is "Cube", "Cylinder",
// "Sphere", "Cone", "Disc" or "Torus".
ModelVolume* add_primitive(ModelObject& object, size_t instance, ModelVolumeType type, const std::string& type_name,
                           const std::vector<double>& size, const std::string& name);
// Add Part / Add Modifier / … > Load...: the model read from `input_file` as one volume of the object, where
// the file places it relative to the object's first part (ObjectList::load_modifier()).
ModelVolume* add_volume_from(ModelObject& object, Model& model, ModelVolumeType type, const std::string& input_file, size_t object_index);

// Align/Distribute (server/ported/Alignment.cpp, from GLGizmoAlignment), of whole instances on the world axes.
enum class AlignType { NONE = -1, CENTER_X, CENTER_Y, CENTER_Z, Y_MAX, Y_MIN, X_MAX, X_MIN, Z_MAX, Z_MIN, DISTRIBUTE_X, DISTRIBUTE_Y, DISTRIBUTE_Z };
struct AlignItem
{
    size_t object   = 0;
    size_t instance = 0;
};
// The number of instances that can move, or 0 with the reason in `why_not`.
size_t align_items_count(const Model& model, const std::vector<AlignItem>& items, AlignType type, bool align_parent, std::string* why_not);
// Align needs two instances, or one to align to the plate; Distribute three.
bool can_align(const Model& model, const std::vector<AlignItem>& items, AlignType type, bool align_parent, std::string* why_not);
// The box that aligning to plate `plate` (its printable box) aligns to.
BoundingBoxf3 align_parent_box(const Model& model, const std::vector<AlignItem>& items, const BoundingBoxf& plate);
// Whether an instance moved.
bool align_instances(Model& model, const std::vector<AlignItem>& items, AlignType type, const std::optional<BoundingBoxf3>& parent_box);
bool distribute_instances(Model& model, const std::vector<AlignItem>& items, AlignType type);

}} // namespace Slic3r::Web
