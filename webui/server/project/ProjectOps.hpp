#pragma once
// The operations that change a project's objects (POST /api/v1/projects/{id}/ops), each the desktop's
// action of the same name. An operation is a value: parsed from the request, checked against the
// model, then applied as one change, so that one operation can become one undo step.
#include "ObjectOps.hpp"
#include "libslic3r/Point.hpp"

#include <Eigen/Geometry>

#include <nlohmann/json.hpp>

#include <cstddef>
#include <optional>
#include <set>
#include <string>
#include <variant>
#include <vector>

namespace Slic3r {

class DynamicPrintConfig;
class Model;
class ModelVolume;

namespace Web {

// Objects are named by their index in the project's objects; the plate an op takes for an object on
// no plate is the one the user works on, `plate`.

// "object.delete": Delete.
struct DeleteObjects
{
    std::vector<size_t> objects;
};
// "object.clone": Clone, `count` copies of each object; with `arrange`, the plates of the copies are
// then arranged (Preferences' "Auto arrange plate after cloning").
struct CloneObjects
{
    std::vector<size_t> objects;
    int                 count   = 1;
    bool                arrange = true;
    int                 plate   = 0;
};
// "object.center": Center, the objects on each plate together over its centre.
struct CenterObjects
{
    std::vector<size_t> objects;
    int                 plate = 0;
};
// "object.drop": Drop, each instance onto the bed.
struct DropObjects
{
    std::vector<size_t> objects;
};
// "object.mirror": Transform > Mirror, each instance along a world axis about its centre.
struct MirrorObjects
{
    std::vector<size_t> objects;
    int                 axis = 0; // 0 = X, 1 = Y, 2 = Z
};
// "instance.transform": the object manipulation panel's fields for one instance. The position is the
// instance's offset in the scene (mm), the rotation its Euler angles (degrees), the scale its factors.
struct TransformInstance
{
    size_t               object   = 0;
    size_t               instance = 0;
    std::optional<Vec3d> position;
    std::optional<Vec3d> rotation;
    std::optional<Vec3d> scale;
};
// "plate.arrange": Arrange, one plate's objects within it, or with no plate every object on as many
// plates as they need ("Arrange all objects").
struct ArrangeObjects
{
    std::optional<int> plate;
};
// "object.move_to_plate": the objects to plate `to` (from 0; the number of plates adds one), each
// instance keeping its place on its plate.
struct MoveToPlate
{
    std::vector<size_t> objects;
    int                 to = 0;
};

// "object.orient": Auto Orient of the objects; "plate.orient": the plate's Auto Rotate, of the objects
// on plate `plate`, or of every object with no plate. Objects that are not printable stay as they are.
struct OrientObjects
{
    std::vector<size_t> objects;
    std::optional<int>  plate;
    bool                all = false; // "plate.orient" with no plate
};
// "object.set_instances": Instances > Set number of instances (the toolbar's + and − change it by one).
// None deletes the object.
struct SetInstances
{
    size_t object = 0;
    int    count  = 1;
};
// "object.split": Split to objects. `keep_z` answers the desktop's question "Disable Auto-Drop to
// preserve Z positioning?", which the op asks (OpResult::Ask) when a piece floats.
struct SplitObject
{
    size_t              object = 0;
    std::optional<bool> keep_z;
};
// "object.split_to_parts": Split > To Parts (ObjectList::split()): the part, or the object's only part,
// becomes one part per shell. An object whose imported parts are hidden shows them instead.
struct SplitToParts
{
    size_t                object = 0;
    std::optional<size_t> volume;
};
// "object.printable": the Printable check of each instance of the objects.
struct SetPrintable
{
    std::vector<size_t> objects;
    bool                printable = true;
};
// "object.auto_drop": the Auto Drop check of the objects.
struct SetAutoDrop
{
    std::vector<size_t> objects;
    bool                auto_drop = true;
};
// "object.rename": Rename.
struct RenameObject
{
    size_t      object = 0;
    std::string name;
};
// "plate.add": Add plate, after the last.
struct AddPlate
{};
// "plate.delete": the plate's Remove icon. The objects on it go off the plates, past the last, and
// the plates after it move up one with their objects.
struct DeletePlate
{
    int plate = 0;
};
// "plate.rename": the plate name's edit icon (Plater::rename_plate()); an empty name clears it. The
// names are the project's, not the Model's: ProjectService applies this op.
struct RenamePlate
{
    int         plate = 0;
    std::string name;
};
// "plate.lock": the plate's lock icon (Plater::set_plate_locked()). Arrange and Orient leave the objects
// of a locked plate where they are. The locks are the project's: ProjectService applies this op.
struct LockPlate
{
    int  plate  = 0;
    bool locked = true;
};
// "plate.move_to_front": the plate's "Move plate to the front" icon (PartPlateList::move_plate_to_index()):
// it becomes the first plate and those before it move one on, each plate with its objects.
struct MovePlateToFront
{
    int plate = 0;
};

// "instances.transform": a gizmo's drag, released (GLCanvas3D::do_move(), do_rotate(), do_scale()):
// each instance's new matrix, then each settles as the gizmo's kind does.
struct TransformInstances
{
    enum class Kind { Move, Rotate, Scale, Flatten };
    struct Item
    {
        size_t      object   = 0;
        size_t      instance = 0;
        Transform3d matrix   = Transform3d::Identity();
    };
    std::vector<Item> items;
    Kind              kind = Kind::Move;
};

// "object.set_filament": Change Filament of the objects (1 to the number of filaments); their parts
// follow the object.
struct SetObjectFilament
{
    std::vector<size_t> objects;
    int                 filament = 1;
};
// "volume.set_filament": Change Filament of an object's parts and modifiers; 0 is "Default", the
// object's filament.
struct SetVolumeFilament
{
    size_t              object = 0;
    std::vector<size_t> volumes;
    int                 filament = 0;
};
// "volume.rename": Rename of a part, modifier or other volume, by its index in the object's volumes.
struct RenameVolume
{
    size_t      object = 0;
    size_t      volume = 0;
    std::string name;
};
// "volume.delete": Delete of a part, modifier or other volume.
struct DeleteVolume
{
    size_t object = 0;
    size_t volume = 0;
};
// "volume.add_primitive": Add Part / Add Negative Part / Add Modifier / Add Support Blocker / Add Support
// Enforcer > Cube, Cylinder, …, a volume of that shape beside the instance. `type` is the volume's
// ModelVolumeType, `shape` "Cube", "Cylinder", "Sphere", "Cone", "Disc" or "Torus"; with no size, the
// desktop's default for the bed.
struct AddPrimitive
{
    size_t              object   = 0;
    size_t              instance = 0;
    int                 type     = 0;
    std::string         shape;
    std::vector<double> size;
    std::string         name;
};
// "object.align": Align/Distribute > Align left (-X), …, Distribute left-right (X), … (MenuFactory::
// append_menu_item_align_distribute(), the Move gizmo's align buttons), of every instance of the objects;
// with `to_plate`, the selection moves together within the plate holding it.
struct AlignObjects
{
    std::vector<size_t> objects;
    AlignType           type     = AlignType::X_MIN;
    bool                to_plate = false;
};
struct Calibrate { nlohmann::json args; };
struct AdvancedEdit { nlohmann::json args; };
using ProjectOp = std::variant<DeleteObjects, CloneObjects, CenterObjects, DropObjects, MirrorObjects, TransformInstance,
                               ArrangeObjects, MoveToPlate, OrientObjects, SetInstances, SplitObject, SetPrintable, SetAutoDrop,
                               RenameObject, AddPlate, DeletePlate, TransformInstances, SetObjectFilament, SetVolumeFilament,
                               RenameVolume, DeleteVolume, AddPrimitive, RenamePlate, AdvancedEdit, Calibrate, LockPlate,
                               MovePlateToFront, SplitToParts, AlignObjects>;

// The undo step an op makes, named as the desktop names its snapshot.
std::string op_name(const ProjectOp& op);

// The op of a request body (webui/protocol/openapi.yaml, ProjectOp), or nothing with the reason.
std::optional<ProjectOp> parse_op(const nlohmann::json& body, std::string& error);

enum class OpResult {
    Changed,
    Unchanged, // nothing to do, as a menu item the desktop would have disabled
    Refused,   // the op does not apply to this model; nothing changed
    Ask,       // the op needs an answer to the question in `error` first; nothing changed
};

OpResult paste_objects(const Model& clipboard, Model& model, int plates, int plate, const DynamicPrintConfig& config,
                       std::string& error);
OpResult advanced_edit(const AdvancedEdit&, Model&, const DynamicPrintConfig&, int filaments, std::string&);
nlohmann::json painting(const ModelVolume&);

// Applies an op to a model whose objects lie on `plates` plates of the printer `config` sets up;
// `plates` takes the new number of plates. Arrange and Orient leave the plates in `locked` alone.
OpResult apply_op(const ProjectOp& op, Model& model, int& plates, const std::set<int>& locked, const DynamicPrintConfig& config,
                  std::string& error);
inline OpResult apply_op(const ProjectOp& op, Model& model, int& plates, const DynamicPrintConfig& config, std::string& error)
{
    return apply_op(op, model, plates, {}, config, error);
}

}} // namespace Slic3r::Web
