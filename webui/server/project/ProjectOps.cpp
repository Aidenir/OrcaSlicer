#include "ProjectOps.hpp"

#include "ObjectOps.hpp"
#include "PlateLayout.hpp"

#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/Geometry.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/libslic3r.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <functional>
#include <iterator>
#include <map>
#include <set>
#include <string>
#include <utility>

namespace Slic3r { namespace Web {

using nlohmann::json;

namespace {

// The desktop's Clone dialog takes 1 to 1000 copies (CloneDialog's SpinInput).
constexpr int MAX_COPIES = 1000;

bool read_objects(const json& body, std::vector<size_t>& out, std::string& error)
{
    const auto it = body.find("objects");
    if (it == body.end() || !it->is_array() || it->empty()) {
        error = "Name the objects: \"objects\" is a list of indices into the project's objects.";
        return false;
    }
    for (const json& index : *it) {
        if (!index.is_number_integer() || index.get<long long>() < 0) {
            error = "An object is named by its index, a number from 0.";
            return false;
        }
        out.push_back(index.get<size_t>());
    }
    // Each object once, in the order of the project.
    std::sort(out.begin(), out.end());
    out.erase(std::unique(out.begin(), out.end()), out.end());
    return true;
}

bool read_int(const json& body, const char* key, int& out, bool required, std::string& error)
{
    const auto it = body.find(key);
    if (it == body.end()) {
        if (required)
            error = std::string("\"") + key + "\" is missing.";
        return !required;
    }
    if (!it->is_number_integer()) {
        error = std::string("\"") + key + "\" is a whole number.";
        return false;
    }
    out = it->get<int>();
    return true;
}

bool read_vec3(const json& body, const char* key, std::optional<Vec3d>& out, std::string& error)
{
    const auto it = body.find(key);
    if (it == body.end())
        return true;
    if (!it->is_array() || it->size() != 3 || !std::all_of(it->begin(), it->end(), [](const json& v) { return v.is_number(); })) {
        error = std::string("\"") + key + "\" is three numbers, [x, y, z].";
        return false;
    }
    out = Vec3d((*it)[0].get<double>(), (*it)[1].get<double>(), (*it)[2].get<double>());
    if (!out->allFinite()) {
        error = std::string("\"") + key + "\" is not a finite number.";
        return false;
    }
    return true;
}

bool check_objects(const Model& model, const std::vector<size_t>& objects, std::string& error)
{
    for (size_t o : objects)
        if (o >= model.objects.size()) {
            error = "No object " + std::to_string(o) + ".";
            return false;
        }
    return true;
}

bool check_plate(int plate, int plates, std::string& error)
{
    if (plate < 0 || plate >= plates) {
        error = "No plate " + std::to_string(plate + 1) + ".";
        return false;
    }
    return true;
}

// The plate of an object, by its first instance as the desktop's PartPlateList::find_instance(object, 0);
// one on no plate counts as on `current`.
int object_plate(const ModelObject& object, const PlateLayout& layout, int current)
{
    const int plate = object.instances.empty() ? -1 : plate_of(*object.instances.front(), layout);
    return plate < 0 ? current : plate;
}

// Plate::arrange() refuses when sequential printing keeps a skirt around each object that must be long.
bool arrange_refused(const DynamicPrintConfig& config, std::string& error)
{
    const ConfigOption* skirt    = config.option("skirt_type");
    const ConfigOption* sequence = config.option("print_sequence");
    if (config.has("min_skirt_length") && config.opt_float("min_skirt_length") != 0. && skirt != nullptr && sequence != nullptr &&
        skirt->getInt() == int(stPerObject) && sequence->getInt() == int(PrintSequence::ByObject)) {
        error = "Arrange is not available when printing by object with a per-object skirt and Skirt minimum extrusion length is not "
                "zero.\nPlease set Skirt minimum extrusion length to zero or change the print sequence or skirt type to use Arrange.";
        return true;
    }
    return false;
}

OpResult delete_objects(const DeleteObjects& op, Model& model, std::string& error)
{
    if (!check_objects(model, op.objects, error))
        return OpResult::Refused;
    for (auto it = op.objects.rbegin(); it != op.objects.rend(); ++it)
        model.delete_object(*it);
    return OpResult::Changed;
}

OpResult clone_objects(const CloneObjects& op, Model& model, int& plates, const DynamicPrintConfig& config,
                       std::string& error, const Model* clipboard = nullptr)
{
    const auto& source = clipboard ? *clipboard : model;
    if (!check_objects(source, op.objects, error))
        return OpResult::Refused;
    if (op.count < 1 || op.count > MAX_COPIES) {
        error = "The number of copies is from 1 to " + std::to_string(MAX_COPIES) + ".";
        return OpResult::Refused;
    }
    // Plater::arrange() declines to arrange after the copies are made, which stay.
    std::string declined;
    const bool  arrange = op.arrange && !arrange_refused(config, declined);
    const PlateLayout layout = plate_layout(config, plates);

    // Selection::paste_objects_from_clipboard(), for each object: the copy goes to the free cell
    // nearest the object, on the plate it is on.
    std::vector<const ModelObject*> sources;
    for (size_t o : op.objects)
        sources.push_back(source.objects[o]);
    std::set<int> touched;
    for (const ModelObject* src : sources) {
        if (src->instances.empty())
            continue;
        const int           plate    = clipboard ? op.plate : object_plate(*src, layout, op.plate);
        const BoundingBoxf3 bbox     = src->instance_convex_hull_bounding_box(size_t(0));
        BoundingBoxf        on_plate = layout.box;
        on_plate.translate(layout.offset(plate));
        const bool  in_current   = plate_of(bbox, layout) == plate;
        const Vec2d start_point  = in_current ? to_2d(bbox.center()) : on_plate.center();
        const Vec3d start_offset = src->instances.front()->get_offset();
        const Vec2d point_offset = in_current ? Vec2d(to_2d(start_offset) - start_point) : Vec2d::Zero();
        const Vec2d step(bbox.size().x() + 1, bbox.size().y() + 1);
        const double max_bed = std::max(layout.width(), layout.depth());
        for (int k = 0; k < op.count; ++k) {
            ModelObject* dst  = model.add_object(*src);
            const Vec2d  cell = nearest_empty_cell(model, on_plate, start_point, step, max_bed);
            // The desktop puts every instance of a copy at the cell; here they keep their places around it.
            const Vec3d displacement = to_3d(Vec2d(cell + point_offset - to_2d(start_offset)), 0.);
            dst->translate_instances(displacement);
            for (ModelInstance* inst : dst->instances)
                inst->set_assemble_transformation(inst->get_transformation());
            model.set_assembly_pos(dst);
        }
        touched.insert(plate);
    }
    if (arrange)
        for (int plate : touched)
            plates = arrange_plate(model, config, plate_layout(config, plates), plate);
    return OpResult::Changed;
}

OpResult center_objects(const CenterObjects& op, Model& model, int plates, const DynamicPrintConfig& config, std::string& error)
{
    if (!check_objects(model, op.objects, error))
        return OpResult::Refused;
    const PlateLayout layout = plate_layout(config, plates);
    // Ops::center_objects(): the objects on each plate are centred on it together.
    std::map<int, std::vector<size_t>> groups;
    for (size_t o : op.objects)
        groups[object_plate(*model.objects[o], layout, op.plate)].push_back(o);
    OpResult result = OpResult::Unchanged;
    for (const auto& [plate, objects] : groups) {
        if (plate < 0 || plate >= layout.count)
            continue;
        BoundingBoxf3 box;
        for (size_t o : objects)
            for (size_t i = 0; i < model.objects[o]->instances.size(); ++i)
                box.merge(model.objects[o]->instance_bounding_box(i));
        if (!box.defined)
            continue;
        const Vec3d distance = center_displacement(box, layout.center(plate));
        // Selection::can_center(): a centred selection stays as it is.
        if (std::abs(distance.x()) <= EPSILON && std::abs(distance.y()) <= EPSILON)
            continue;
        for (size_t o : objects)
            model.objects[o]->translate_instances(distance);
        result = OpResult::Changed;
    }
    return result;
}

OpResult drop_objects(const DropObjects& op, Model& model, std::string& error)
{
    if (!check_objects(model, op.objects, error))
        return OpResult::Refused;
    OpResult result = OpResult::Unchanged;
    for (size_t o : op.objects) {
        ModelObject& object = *model.objects[o];
        for (size_t i = 0; i < object.instances.size(); ++i)
            if (can_drop(object, i)) {
                drop_instance(object, i);
                result = OpResult::Changed;
            }
    }
    return result;
}

OpResult mirror_objects(const MirrorObjects& op, Model& model, std::string& error)
{
    if (!check_objects(model, op.objects, error))
        return OpResult::Refused;
    for (size_t o : op.objects)
        if (model.objects[o]->is_cut()) {
            error = "Cut objects can't be mirrored.";
            return OpResult::Refused;
        }
    for (size_t o : op.objects)
        for (size_t i = 0; i < model.objects[o]->instances.size(); ++i)
            mirror_instance(*model.objects[o], i, op.axis);
    return OpResult::Changed;
}

OpResult transform_instance(const TransformInstance& op, Model& model, std::string& error)
{
    if (op.object >= model.objects.size() || op.instance >= model.objects[op.object]->instances.size()) {
        error = "No instance " + std::to_string(op.instance) + " of object " + std::to_string(op.object) + ".";
        return OpResult::Refused;
    }
    if (op.scale && (op.scale->minCoeff() <= 0.)) {
        error = "A scale factor is more than 0.";
        return OpResult::Refused;
    }
    ModelObject&   object   = *model.objects[op.object];
    ModelInstance& instance = *object.instances[op.instance];
    const double   min_z    = object.get_instance_min_z(op.instance);
    if (op.rotation)
        instance.set_rotation(*op.rotation * (PI / 180.));
    if (op.scale)
        instance.set_scaling_factor(*op.scale);
    if (op.position)
        instance.set_offset(*op.position);
    object.invalidate_bounding_box();
    // A rotation or a scale settles as do_rotate() and do_scale() do, a move alone as do_move().
    settle_instance(object, op.instance, op.rotation || op.scale ? std::optional<double>(min_z) : std::nullopt);
    return OpResult::Changed;
}

// Whether an instance is on one of the plates in `locked`.
bool on_locked(const ModelInstance& instance, const PlateLayout& layout, const std::set<int>& locked)
{
    const int plate = plate_of(instance, layout);
    return plate >= 0 && locked.count(plate) > 0;
}

OpResult arrange_objects(const ArrangeObjects& op, Model& model, int& plates, const std::set<int>& locked,
                         const DynamicPrintConfig& config, std::string& error)
{
    if (op.plate && !check_plate(*op.plate, plates, error))
        return OpResult::Refused;
    if (arrange_refused(config, error))
        return OpResult::Refused;
    if (model.objects.empty())
        return OpResult::Unchanged;
    // ArrangeJob::prepare_partplate() and prepare_all(): the warnings the desktop shows.
    if (op.plate && locked.count(*op.plate) > 0) {
        error = "This plate is locked.\nCannot auto-arrange on this plate.";
        return OpResult::Refused;
    }
    const PlateLayout layout = plate_layout(config, plates);
    if (!op.plate && std::all_of(model.objects.begin(), model.objects.end(), [&](const ModelObject* object) {
            return std::all_of(object->instances.begin(), object->instances.end(),
                               [&](const ModelInstance* instance) { return on_locked(*instance, layout, locked); });
        })) {
        error = "All the selected objects are on a locked plate.\nCannot auto-arrange these objects.";
        return OpResult::Refused;
    }
    plates = op.plate ? arrange_plate(model, config, layout, *op.plate) : arrange_model(model, config, layout, locked);
    return OpResult::Changed;
}

OpResult orient_objects(const OrientObjects& op, Model& model, int plates, const std::set<int>& locked,
                        const DynamicPrintConfig& config, std::string& error)
{
    if (!check_objects(model, op.objects, error))
        return OpResult::Refused;
    if (op.plate && !check_plate(*op.plate, plates, error))
        return OpResult::Refused;
    // OrientJob::prepare_partplate(): the warning the desktop shows.
    if (op.plate && locked.count(*op.plate) > 0) {
        error = "This plate is locked.\nCannot auto-orient on this plate.";
        return OpResult::Refused;
    }
    const PlateLayout layout = plate_layout(config, plates);
    std::set<size_t>  chosen(op.objects.begin(), op.objects.end());
    for (size_t o = 0; o < model.objects.size(); ++o)
        if (op.all || (op.plate && object_plate(*model.objects[o], layout, -1) == *op.plate))
            chosen.insert(o);
    // OrientJob::prepare_selection(): the printable instances of the chosen objects turn, the others'
    // are excluded.
    std::vector<std::pair<size_t, size_t>> selected, unselected;
    bool                                   skipped_locked = false;
    for (size_t o = 0; o < model.objects.size(); ++o) {
        const ModelObject& object = *model.objects[o];
        if (!object.printable)
            continue;
        for (size_t i = 0; i < object.instances.size(); ++i) {
            // OrientJob::prepare_selection(): the instances on a locked plate are left out.
            if (on_locked(*object.instances[i], layout, locked)) {
                skipped_locked |= chosen.count(o) > 0;
                continue;
            }
            (chosen.count(o) ? selected : unselected).emplace_back(o, i);
        }
    }
    if (selected.empty() && skipped_locked) {
        error = "All the selected objects are on a locked plate.\nCannot auto-orient these objects.";
        return OpResult::Refused;
    }
    if (selected.empty()) {
        error = op.plate ? "Plate " + std::to_string(*op.plate + 1) + " has no objects to orient." : "There are no objects to orient.";
        return op.objects.empty() ? OpResult::Unchanged : OpResult::Refused;
    }
    orient_instances(model, selected, unselected, config);
    return OpResult::Changed;
}

OpResult set_instances(const SetInstances& op, Model& model, const DynamicPrintConfig& config, std::string& error)
{
    if (op.object >= model.objects.size()) {
        error = "No object " + std::to_string(op.object) + ".";
        return OpResult::Refused;
    }
    // The desktop's "Number of copies" dialog takes 0 to 1000.
    if (op.count < 0 || op.count > MAX_COPIES) {
        error = "The number of instances is from 0 to " + std::to_string(MAX_COPIES) + ".";
        return OpResult::Refused;
    }
    ModelObject& object = *model.objects[op.object];
    const int    diff   = op.count - int(object.instances.size());
    if (diff == 0 || object.instances.empty())
        return OpResult::Unchanged;
    if (object.is_cut()) {
        error = "A cut object's instances can't be changed.";
        return OpResult::Refused;
    }
    if (diff > 0) {
        // Plater::priv::can_increase_instances()
        if (!std::all_of(object.instances.begin(), object.instances.end(), [](const ModelInstance* i) { return i->printable; })) {
            error = "Instances can be added only when every instance of the object is printable.";
            return OpResult::Refused;
        }
        // GLCanvas3D::get_size_proportional_to_max_bed_size(0.05)
        const PlateLayout layout = plate_layout(config, 1);
        add_instances(model, object, size_t(diff), 0.05 * std::max(layout.width(), layout.depth()));
    } else if (op.count == 0) {
        model.delete_object(op.object);
    } else {
        for (int i = 0; i < -diff; ++i)
            object.delete_last_instance();
    }
    return OpResult::Changed;
}

OpResult split_to_objects(const SplitObject& op, Model& model, std::string& error)
{
    if (op.object >= model.objects.size()) {
        error = "No object " + std::to_string(op.object) + ".";
        return OpResult::Refused;
    }
    switch (split_object(model, op.object, op.keep_z)) {
    case SplitResult::OnePiece: error = "The selected object couldn't be split."; return OpResult::Refused;
    case SplitResult::Unanswered: error = "Disable Auto-Drop to preserve Z positioning?"; return OpResult::Ask;
    case SplitResult::Split: break;
    }
    return OpResult::Changed;
}

OpResult set_printable(const SetPrintable& op, Model& model, std::string& error)
{
    if (!check_objects(model, op.objects, error))
        return OpResult::Refused;
    OpResult result = OpResult::Unchanged;
    for (size_t o : op.objects)
        for (ModelInstance* instance : model.objects[o]->instances)
            if (instance->printable != op.printable) {
                instance->printable = op.printable;
                result              = OpResult::Changed;
            }
    return result;
}

// Operations/ObjectOps.cpp, rename_refusal()
bool valid_name(const std::string& name, std::string& error)
{
    if (name.empty())
        error = "The name cannot be empty.";
    else if (name.find_first_of("<>:/\\|?*\"") != std::string::npos)
        error = "Invalid name, the following characters are not allowed: <>:/\\|?*\"";
    return error.empty();
}

// The number of filaments the project prints with, the highest a filament can be.
int filament_count(const DynamicPrintConfig& config)
{
    const auto* colours = config.option<ConfigOptionStrings>("filament_colour");
    return colours ? int(colours->size()) : 1;
}

const std::pair<const char*, AlignType> ALIGN_TYPES[] = {
    {"x_min", AlignType::X_MIN},        {"x_center", AlignType::CENTER_X},  {"x_max", AlignType::X_MAX},
    {"y_min", AlignType::Y_MIN},        {"y_center", AlignType::CENTER_Y},  {"y_max", AlignType::Y_MAX},
    {"z_min", AlignType::Z_MIN},        {"z_center", AlignType::CENTER_Z},  {"z_max", AlignType::Z_MAX},
    {"distribute_x", AlignType::DISTRIBUTE_X}, {"distribute_y", AlignType::DISTRIBUTE_Y}, {"distribute_z", AlignType::DISTRIBUTE_Z},
};

OpResult align_objects(const AlignObjects& op, Model& model, int plates, const DynamicPrintConfig& config, std::string& error)
{
    if (!check_objects(model, op.objects, error))
        return OpResult::Refused;
    std::vector<AlignItem> items;
    for (size_t o : op.objects)
        for (size_t i = 0; i < model.objects[o]->instances.size(); ++i)
            items.push_back({o, i});
    const bool distribute = op.type >= AlignType::DISTRIBUTE_X;
    const bool to_plate   = op.to_plate && !distribute;
    std::string why_not;
    if (!can_align(model, items, op.type, to_plate, &why_not)) {
        // The Move gizmo's tooltip: too few items when there are items to move.
        error = why_not.empty() ? (distribute ? "Select at least 3 parts or objects" : "Select at least 2 parts or objects") : why_not;
        return OpResult::Refused;
    }
    if (distribute)
        return distribute_instances(model, items, op.type) ? OpResult::Changed : OpResult::Unchanged;
    std::optional<BoundingBoxf3> parent_box;
    if (to_plate) {
        // GLGizmoAlignment::get_items_count(): the plate holding the selection is the target, so it must hold all of it.
        const PlateLayout layout = plate_layout(config, plates);
        int               plate  = -1;
        for (const AlignItem& item : items) {
            const int idx = plate_of(*model.objects[item.object]->instances[item.instance], layout);
            if (idx == -1 || (plate != -1 && idx != plate)) {
                error = "All selected objects must be on the same plate";
                return OpResult::Refused;
            }
            plate = idx;
        }
        BoundingBoxf box = layout.box;
        box.translate(layout.offset(plate));
        parent_box = align_parent_box(model, items, box);
    }
    return align_instances(model, items, op.type, parent_box) ? OpResult::Changed : OpResult::Unchanged;
}

OpResult split_to_parts(const SplitToParts& op, Model& model, const DynamicPrintConfig& config, std::string& error)
{
    if (op.object >= model.objects.size()) {
        error = "No object " + std::to_string(op.object) + ".";
        return OpResult::Refused;
    }
    ModelObject& object = *model.objects[op.object];
    // The object's row stands for its parts, imported as one: they show again as they were.
    if (!op.volume && object.hides_imported_parts()) {
        object.imported_parts_hidden = false;
        return OpResult::Changed;
    }
    if (op.volume ? *op.volume >= object.volumes.size() : object.volumes.size() != 1) {
        error = op.volume ? "No part " + std::to_string(*op.volume) + " of object " + std::to_string(op.object) + "." :
                            "Name the part to split.";
        return OpResult::Refused;
    }
    ModelVolume* volume = object.volumes[op.volume.value_or(0)];
    if (!volume->is_splittable()) {
        error = "The target object contains only one part and can not be split.";
        return OpResult::Refused;
    }
    // The app's "keep_painting" is off unless the user turns it on; this server has no such setting.
    volume->split(unsigned(filament_count(config)), false);
    object.invalidate_bounding_box();
    return OpResult::Changed;
}

bool check_volume(const Model& model, size_t object, size_t volume, std::string& error)
{
    if (object >= model.objects.size())
        error = "No object " + std::to_string(object) + ".";
    else if (volume >= model.objects[object]->volumes.size())
        error = "Object " + std::to_string(object) + " has no volume " + std::to_string(volume) + ".";
    return error.empty();
}

OpResult change_object_filament(const SetObjectFilament& op, Model& model, const DynamicPrintConfig& config, std::string& error)
{
    if (!check_objects(model, op.objects, error))
        return OpResult::Refused;
    if (op.filament < 0 || op.filament > filament_count(config)) {
        error = "There is no filament " + std::to_string(op.filament) + ".";
        return OpResult::Refused;
    }
    OpResult result = OpResult::Unchanged;
    for (size_t o : op.objects) {
        ModelObject& object = *model.objects[o];
        const auto   before = [&object] {
            std::vector<int> ids{object.config.has("extruder") ? object.config.extruder() : -1};
            for (const ModelVolume* v : object.volumes)
                ids.push_back(v->config.has("extruder") ? v->config.extruder() : -1);
            return ids;
        };
        const std::vector<int> was = before();
        set_object_filament(object, op.filament);
        if (before() != was)
            result = OpResult::Changed;
    }
    return result;
}

OpResult change_volume_filament(const SetVolumeFilament& op, Model& model, const DynamicPrintConfig& config, std::string& error)
{
    for (size_t v : op.volumes)
        if (!check_volume(model, op.object, v, error))
            return OpResult::Refused;
    if (op.volumes.empty()) {
        error = "Name at least one volume.";
        return OpResult::Refused;
    }
    if (op.filament < 0 || op.filament > filament_count(config)) {
        error = "There is no filament " + std::to_string(op.filament) + ".";
        return OpResult::Refused;
    }
    ModelObject& object = *model.objects[op.object];
    OpResult     result = OpResult::Unchanged;
    for (size_t v : op.volumes) {
        const ModelConfig& vc  = object.volumes[v]->config;
        const int          was = vc.has("extruder") ? vc.extruder() : -1;
        // A volume without a filament (a negative part, a blocker) is left as the desktop leaves it.
        if (set_volume_filament(object, v, op.filament) && was != vc.extruder())
            result = OpResult::Changed;
    }
    return result;
}

OpResult rename_volume(const RenameVolume& op, Model& model, std::string& error)
{
    if (!check_volume(model, op.object, op.volume, error) || !valid_name(op.name, error))
        return OpResult::Refused;
    ModelVolume& volume = *model.objects[op.object]->volumes[op.volume];
    if (volume.name == op.name)
        return OpResult::Unchanged;
    volume.name = op.name;
    return OpResult::Changed;
}

OpResult delete_part(const DeleteVolume& op, Model& model, std::string& error)
{
    if (!check_volume(model, op.object, op.volume, error))
        return OpResult::Refused;
    ModelObject& object = *model.objects[op.object];
    if (!delete_volume(object, op.volume, error))
        return OpResult::Refused;
    // Plater::changed_object(): "recenter and re - align to Z = 0"
    object.invalidate_bounding_box();
    object.ensure_on_bed(true);
    return OpResult::Changed;
}

// The volume types of the protocol, as Add Part and its siblings name them.
const std::map<std::string, ModelVolumeType> VOLUME_TYPES = {{"part", ModelVolumeType::MODEL_PART},
                                                             {"negative_volume", ModelVolumeType::NEGATIVE_VOLUME},
                                                             {"modifier", ModelVolumeType::PARAMETER_MODIFIER},
                                                             {"support_blocker", ModelVolumeType::SUPPORT_BLOCKER},
                                                             {"support_enforcer", ModelVolumeType::SUPPORT_ENFORCER}};
const std::map<std::string, std::string> SHAPES = {{"cube", "Cube"}, {"cylinder", "Cylinder"}, {"sphere", "Sphere"},
                                                   {"cone", "Cone"}, {"disc", "Disc"},         {"torus", "Torus"}};

OpResult add_primitive_volume(const AddPrimitive& op, Model& model, const DynamicPrintConfig& config, std::string& error)
{
    if (!check_objects(model, {op.object}, error) || !valid_name(op.name, error))
        return OpResult::Refused;
    ModelObject& object = *model.objects[op.object];
    if (op.instance >= object.instances.size()) {
        error = "The object has no instance " + std::to_string(op.instance) + ".";
        return OpResult::Refused;
    }
    std::vector<double> size = op.size;
    if (size.empty()) {
        // GLCanvas3D::get_size_proportional_to_max_bed_size(0.1)
        const PlateLayout layout = plate_layout(config, 1);
        size = default_primitive_size(op.shape, std::max(layout.width(), layout.depth()));
    } else if (!is_primitive_size(op.shape, size)) {
        error = "\"size\" does not fit a " + op.shape + ": give each of its dimensions, in mm, above 0.";
        return OpResult::Refused;
    }
    add_primitive(object, op.instance, ModelVolumeType(op.type), op.shape, size, op.name);
    return OpResult::Changed;
}

OpResult set_auto_drop(const SetAutoDrop& op, Model& model, std::string& error)
{
    if (!check_objects(model, op.objects, error))
        return OpResult::Refused;
    OpResult result = OpResult::Unchanged;
    for (size_t o : op.objects) {
        ModelObject& object = *model.objects[o];
        if (object.auto_drop == op.auto_drop)
            continue;
        object.auto_drop = op.auto_drop;
        // The 3D view's Auto Drop drops the object when it is turned on.
        if (op.auto_drop)
            for (size_t i = 0; i < object.instances.size(); ++i)
                if (can_drop(object, i))
                    drop_instance(object, i);
        result = OpResult::Changed;
    }
    return result;
}

OpResult rename_object(const RenameObject& op, Model& model, std::string& error)
{
    if (op.object >= model.objects.size()) {
        error = "No object " + std::to_string(op.object) + ".";
        return OpResult::Refused;
    }
    if (!valid_name(op.name, error))
        return OpResult::Refused;
    if (model.objects[op.object]->name == op.name)
        return OpResult::Unchanged;
    model.objects[op.object]->name = op.name;
    return OpResult::Changed;
}

OpResult add_plate(Model& model, int& plates, const DynamicPrintConfig& config, std::string& error)
{
    if (plates >= MAX_PLATES) {
        error = "There are " + std::to_string(MAX_PLATES) + " plates, as many as a project can have.";
        return OpResult::Refused;
    }
    plates = set_plate_count(model, plate_layout(config, plates), plates + 1).count;
    return OpResult::Changed;
}

OpResult delete_plate(const DeletePlate& op, Model& model, int& plates, const DynamicPrintConfig& config, std::string& error)
{
    if (!check_plate(op.plate, plates, error))
        return OpResult::Refused;
    if (plates <= 1) {
        error = "The last plate can't be deleted.";
        return OpResult::Refused;
    }
    const PlateLayout before = plate_layout(config, plates);
    const PlateLayout after  = before.with_count(plates - 1);
    // PartPlateList::delete_plate(): the plates after it move up one, the plate's own instances go to
    // where the plates end (compute_origin_for_unprintable()).
    for (ModelObject* object : model.objects)
        for (size_t i = 0; i < object->instances.size(); ++i) {
            const int from = plate_of(*object->instances[i], before);
            if (from < 0)
                continue;
            // A grid of fewer columns moves the plates before it too.
            const int   to   = from < op.plate ? from : from == op.plate ? after.count : from - 1;
            const Vec2d move = after.offset(to) - before.offset(from);
            object->translate_instance(i, to_3d(move, 0.));
        }
    // Custom G-codes are keyed by plate (PartPlateList::remap_custom_gcodes()).
    std::map<int, CustomGCode::Info> codes;
    for (auto& [plate, info] : model.plates_custom_gcodes)
        if (plate != op.plate)
            codes.emplace(plate > op.plate ? plate - 1 : plate, std::move(info));
    model.plates_custom_gcodes = std::move(codes);
    plates                     = after.count;
    return OpResult::Changed;
}

OpResult move_plate_to_front(const MovePlateToFront& op, Model& model, int plates, const DynamicPrintConfig& config,
                             std::string& error)
{
    if (!check_plate(op.plate, plates, error))
        return OpResult::Refused;
    if (op.plate == 0)
        return OpResult::Unchanged;
    // PartPlateList::move_plate_to_index(): the plates between move one on, each with its instances.
    const PlateLayout layout = plate_layout(config, plates);
    const auto        moved  = [&op](int from) { return from == op.plate ? 0 : from < op.plate ? from + 1 : from; };
    for (ModelObject* object : model.objects)
        for (size_t i = 0; i < object->instances.size(); ++i) {
            const int from = plate_of(*object->instances[i], layout);
            if (from >= 0 && moved(from) != from)
                object->translate_instance(i, to_3d(Vec2d(layout.offset(moved(from)) - layout.offset(from)), 0.));
        }
    // PartPlateList::remap_custom_gcodes(): the layer codes go with their plates.
    std::map<int, CustomGCode::Info> codes;
    for (auto& [plate, info] : model.plates_custom_gcodes)
        codes.emplace(plate >= 0 && plate < plates ? moved(plate) : plate, std::move(info));
    model.plates_custom_gcodes = std::move(codes);
    return OpResult::Changed;
}

OpResult transform_instances(const TransformInstances& op, Model& model, std::string& error)
{
    if (op.items.empty()) {
        error = "Name the instances to transform.";
        return OpResult::Refused;
    }
    for (const TransformInstances::Item& item : op.items) {
        if (item.object >= model.objects.size() || item.instance >= model.objects[item.object]->instances.size()) {
            error = "No instance " + std::to_string(item.instance) + " of object " + std::to_string(item.object) + ".";
            return OpResult::Refused;
        }
        // A matrix that flattens the instance, or is not finite, is no transformation.
        if (!item.matrix.matrix().allFinite() || std::abs(item.matrix.linear().determinant()) < 1e-12) {
            error = "The matrix of instance " + std::to_string(item.instance) + " of object " + std::to_string(item.object) +
                    " is not a transformation.";
            return OpResult::Refused;
        }
        if (op.kind != TransformInstances::Kind::Move && item.matrix.linear().determinant() < 0 &&
            model.objects[item.object]->instances[item.instance]->get_matrix().linear().determinant() > 0) {
            error = "A rotation or scale does not mirror an instance.";
            return OpResult::Refused;
        }
    }
    std::set<ModelObject*> touched;
    for (const TransformInstances::Item& item : op.items) {
        ModelObject& object = *model.objects[item.object];
        const double min_z  = object.get_instance_min_z(item.instance);
        object.instances[item.instance]->set_transformation(Geometry::Transformation(item.matrix));
        object.invalidate_bounding_box();
        // do_move() settles a moved instance alone; do_rotate() and do_scale() keep one that sank.
        settle_instance(object, item.instance,
                        op.kind == TransformInstances::Kind::Move ? std::nullopt : std::optional<double>(min_z));
    }
    return OpResult::Changed;
}

OpResult move_to_plate(const MoveToPlate& op, Model& model, int& plates, const DynamicPrintConfig& config, std::string& error)
{
    if (!check_objects(model, op.objects, error))
        return OpResult::Refused;
    if (op.to < 0 || op.to > plates || op.to >= MAX_PLATES) {
        error = "No plate " + std::to_string(op.to + 1) + ".";
        return OpResult::Refused;
    }
    PlateLayout layout = plate_layout(config, plates);
    OpResult    result = OpResult::Unchanged;
    if (op.to == plates) {
        layout = set_plate_count(model, layout, plates + 1);
        result = OpResult::Changed;
    }
    for (size_t o : op.objects) {
        ModelObject& object = *model.objects[o];
        for (size_t i = 0; i < object.instances.size(); ++i) {
            const int from = plate_of(*object.instances[i], layout);
            if (from == op.to)
                continue;
            const Vec3d move = from < 0 ? center_displacement(object.instance_bounding_box(i), layout.center(op.to)) :
                                          to_3d(Vec2d(layout.offset(op.to) - layout.offset(from)), 0.);
            object.translate_instance(i, move);
            result = OpResult::Changed;
        }
    }
    plates = layout.count;
    return result;
}

} // namespace

OpResult paste_objects(const Model& clipboard, Model& model, int plates, int plate, const DynamicPrintConfig& config,
                       std::string& error)
{
    if (!check_plate(plate, plates, error))
        return OpResult::Refused;
    CloneObjects op;
    op.plate = plate;
    op.arrange = false;
    for (size_t i = 0; i < clipboard.objects.size(); ++i)
        op.objects.push_back(i);
    return clone_objects(op, model, plates, config, error, &clipboard);
}

std::optional<ProjectOp> parse_op(const json& body, std::string& error)
{
    if (!body.is_object() || !body.contains("op") || !body["op"].is_string()) {
        error = "Expected {\"op\": …}.";
        return std::nullopt;
    }
    const std::string name = body["op"].get<std::string>();
    if (name == "plate.calibrate") return Calibrate{body};
    if (name == "object.edit" || name == "plate.edit") return AdvancedEdit{body};
    if (name == "object.delete") {
        DeleteObjects op;
        if (read_objects(body, op.objects, error))
            return op;
    } else if (name == "object.clone") {
        CloneObjects op;
        if (read_objects(body, op.objects, error) && read_int(body, "count", op.count, false, error) &&
            read_int(body, "plate", op.plate, false, error)) {
            if (body.contains("arrange") && !body["arrange"].is_boolean())
                error = "\"arrange\" is true or false.";
            else {
                op.arrange = body.value("arrange", true);
                return op;
            }
        }
    } else if (name == "object.center") {
        CenterObjects op;
        if (read_objects(body, op.objects, error) && read_int(body, "plate", op.plate, false, error))
            return op;
    } else if (name == "object.drop") {
        DropObjects op;
        if (read_objects(body, op.objects, error))
            return op;
    } else if (name == "object.mirror") {
        MirrorObjects op;
        const std::string axis = body.contains("axis") && body["axis"].is_string() ? body["axis"].get<std::string>() : "";
        if (axis != "x" && axis != "y" && axis != "z")
            error = "\"axis\" is \"x\", \"y\" or \"z\".";
        else if (read_objects(body, op.objects, error)) {
            op.axis = axis[0] - 'x';
            return op;
        }
    } else if (name == "instance.transform") {
        TransformInstance op;
        int object = -1, instance = 0;
        if (read_int(body, "object", object, true, error) && read_int(body, "instance", instance, false, error) &&
            read_vec3(body, "position", op.position, error) && read_vec3(body, "rotation", op.rotation, error) &&
            read_vec3(body, "scale", op.scale, error)) {
            if (object < 0 || instance < 0)
                error = "Objects and instances are numbered from 0.";
            else if (!op.position && !op.rotation && !op.scale)
                error = "Give a \"position\", a \"rotation\" or a \"scale\".";
            else {
                op.object   = size_t(object);
                op.instance = size_t(instance);
                return op;
            }
        }
    } else if (name == "plate.arrange") {
        ArrangeObjects op;
        int            plate = 0;
        if (read_int(body, "plate", plate, false, error)) {
            if (body.contains("plate"))
                op.plate = plate;
            return op;
        }
    } else if (name == "object.move_to_plate") {
        MoveToPlate op;
        if (read_objects(body, op.objects, error) && read_int(body, "to", op.to, true, error))
            return op;
    } else if (name == "object.orient") {
        OrientObjects op;
        if (read_objects(body, op.objects, error))
            return op;
    } else if (name == "plate.orient") {
        OrientObjects op;
        int           plate = 0;
        if (read_int(body, "plate", plate, false, error)) {
            if (body.contains("plate"))
                op.plate = plate;
            else
                op.all = true;
            return op;
        }
    } else if (name == "object.set_instances") {
        SetInstances op;
        int          object = -1;
        if (read_int(body, "object", object, true, error) && read_int(body, "count", op.count, true, error)) {
            if (object < 0)
                error = "Objects are numbered from 0.";
            else {
                op.object = size_t(object);
                return op;
            }
        }
    } else if (name == "object.align") {
        AlignObjects op;
        const std::string type = body.contains("type") && body["type"].is_string() ? body["type"].get<std::string>() : "";
        const auto it = std::find_if(std::begin(ALIGN_TYPES), std::end(ALIGN_TYPES), [&](const auto& t) { return type == t.first; });
        if (it == std::end(ALIGN_TYPES))
            error = "\"type\" is \"x_min\", \"x_center\", \"x_max\", the same of y and z, or \"distribute_x\", \"distribute_y\" or \"distribute_z\".";
        else if (body.contains("to_plate") && !body["to_plate"].is_boolean())
            error = "\"to_plate\" is true or false.";
        else if (read_objects(body, op.objects, error)) {
            op.type     = it->second;
            op.to_plate = body.value("to_plate", false);
            return op;
        }
    } else if (name == "object.split_to_parts") {
        SplitToParts op;
        int          object = -1, volume = -1;
        if (read_int(body, "object", object, true, error) && read_int(body, "volume", volume, false, error)) {
            if (object < 0 || (body.contains("volume") && volume < 0))
                error = "Objects and parts are numbered from 0.";
            else {
                op.object = size_t(object);
                if (body.contains("volume"))
                    op.volume = size_t(volume);
                return op;
            }
        }
    } else if (name == "object.split") {
        SplitObject op;
        int         object = -1;
        if (read_int(body, "object", object, true, error)) {
            if (object < 0)
                error = "Objects are numbered from 0.";
            else if (body.contains("keep_z") && !body["keep_z"].is_boolean())
                error = "\"keep_z\" is true or false.";
            else {
                op.object = size_t(object);
                if (body.contains("keep_z"))
                    op.keep_z = body["keep_z"].get<bool>();
                return op;
            }
        }
    } else if (name == "object.printable" || name == "object.auto_drop") {
        const char* key = name == "object.printable" ? "printable" : "auto_drop";
        std::vector<size_t> objects;
        if (!body.contains(key) || !body[key].is_boolean())
            error = std::string("\"") + key + "\" is true or false.";
        else if (read_objects(body, objects, error)) {
            if (name == "object.printable")
                return SetPrintable{objects, body[key].get<bool>()};
            return SetAutoDrop{objects, body[key].get<bool>()};
        }
    } else if (name == "object.rename") {
        RenameObject op;
        int          object = -1;
        if (read_int(body, "object", object, true, error)) {
            if (object < 0)
                error = "Objects are numbered from 0.";
            else if (!body.contains("name") || !body["name"].is_string())
                error = "\"name\" is the object's new name.";
            else {
                op.object = size_t(object);
                op.name   = body["name"].get<std::string>();
                return op;
            }
        }
    } else if (name == "instances.transform") {
        TransformInstances op;
        static const std::map<std::string, TransformInstances::Kind> kinds{{"move", TransformInstances::Kind::Move},
                                                                           {"rotate", TransformInstances::Kind::Rotate},
                                                                           {"scale", TransformInstances::Kind::Scale},
                                                                           {"flatten", TransformInstances::Kind::Flatten}};
        const auto kind = body.contains("kind") && body["kind"].is_string() ? kinds.find(body["kind"].get<std::string>()) : kinds.end();
        const auto items = body.find("instances");
        if (kind == kinds.end())
            error = "\"kind\" is \"move\", \"rotate\", \"scale\" or \"flatten\".";
        else if (items == body.end() || !items->is_array() || items->empty())
            error = "\"instances\" is a list of {object, instance, matrix}.";
        else {
            op.kind = kind->second;
            for (const json& entry : *items) {
                int object = -1, instance = 0;
                const auto m = entry.is_object() ? entry.find("matrix") : entry.end();
                if (!entry.is_object() || !read_int(entry, "object", object, true, error) || !read_int(entry, "instance", instance, false, error))
                    break;
                if (object < 0 || instance < 0) {
                    error = "Objects and instances are numbered from 0.";
                    break;
                }
                if (m == entry.end() || !m->is_array() || m->size() != 16 ||
                    !std::all_of(m->begin(), m->end(), [](const json& v) { return v.is_number(); })) {
                    error = "\"matrix\" is 16 numbers, a 4×4 matrix by columns.";
                    break;
                }
                TransformInstances::Item item;
                item.object   = size_t(object);
                item.instance = size_t(instance);
                for (int i = 0; i < 16; ++i)
                    item.matrix.matrix()(i % 4, i / 4) = (*m)[i].get<double>();
                if (item.matrix.matrix().row(3) != Eigen::RowVector4d(0, 0, 0, 1)) {
                    error = "\"matrix\" is affine: its last row is 0, 0, 0, 1.";
                    break;
                }
                op.items.push_back(item);
            }
            if (error.empty())
                return op;
        }
    } else if (name == "object.set_filament") {
        SetObjectFilament op;
        if (read_objects(body, op.objects, error) && read_int(body, "filament", op.filament, true, error))
            return op;
    } else if (name == "volume.set_filament") {
        SetVolumeFilament op;
        int               object = -1;
        const auto        volumes = body.find("volumes");
        if (read_int(body, "object", object, true, error) && read_int(body, "filament", op.filament, true, error)) {
            if (object < 0)
                error = "Objects are numbered from 0.";
            else if (volumes == body.end() || !volumes->is_array() || volumes->empty() ||
                     !std::all_of(volumes->begin(), volumes->end(), [](const json& v) { return v.is_number_integer() && v.get<long long>() >= 0; }))
                error = "\"volumes\" is a list of the object's volumes, numbered from 0.";
            else {
                op.object = size_t(object);
                for (const json& v : *volumes)
                    op.volumes.push_back(v.get<size_t>());
                return op;
            }
        }
    } else if (name == "volume.rename" || name == "volume.delete") {
        int object = -1, volume = -1;
        if (read_int(body, "object", object, true, error) && read_int(body, "volume", volume, true, error)) {
            if (object < 0 || volume < 0)
                error = "Objects and volumes are numbered from 0.";
            else if (name == "volume.delete")
                return DeleteVolume{size_t(object), size_t(volume)};
            else if (!body.contains("name") || !body["name"].is_string())
                error = "\"name\" is the volume's new name.";
            else
                return RenameVolume{size_t(object), size_t(volume), body["name"].get<std::string>()};
        }
    } else if (name == "volume.add_primitive") {
        AddPrimitive op;
        int          object = -1, instance = 0;
        const auto   type = body.find("type"), shape = body.find("shape"), size = body.find("size"), vname = body.find("name");
        if (read_int(body, "object", object, true, error) && read_int(body, "instance", instance, false, error)) {
            if (object < 0 || instance < 0)
                error = "Objects and instances are numbered from 0.";
            else if (type == body.end() || !type->is_string() || VOLUME_TYPES.count(type->get<std::string>()) == 0)
                error = "\"type\" is \"part\", \"negative_volume\", \"modifier\", \"support_blocker\" or \"support_enforcer\".";
            else if (shape == body.end() || !shape->is_string() || SHAPES.count(shape->get<std::string>()) == 0)
                error = "\"shape\" is \"cube\", \"cylinder\", \"sphere\", \"cone\", \"disc\" or \"torus\".";
            else if (size != body.end() && (!size->is_array() || !std::all_of(size->begin(), size->end(), [](const json& v) { return v.is_number(); })))
                error = "\"size\" is a list of the shape's dimensions in mm.";
            else if (vname == body.end() || !vname->is_string())
                error = "\"name\" is the new volume's name.";
            else {
                op.object   = size_t(object);
                op.instance = size_t(instance);
                op.type     = int(VOLUME_TYPES.at(type->get<std::string>()));
                op.shape    = SHAPES.at(shape->get<std::string>());
                if (size != body.end())
                    for (const json& v : *size)
                        op.size.push_back(v.get<double>());
                op.name = vname->get<std::string>();
                return op;
            }
        }
    } else if (name == "plate.add") {
        return AddPlate{};
    } else if (name == "plate.delete") {
        DeletePlate op;
        if (read_int(body, "plate", op.plate, true, error))
            return op;
    } else if (name == "plate.lock") {
        LockPlate  op;
        const auto plocked = body.find("locked");
        if (!read_int(body, "plate", op.plate, true, error))
            ;
        else if (plocked == body.end() || !plocked->is_boolean())
            error = "\"locked\" is whether the plate is locked.";
        else {
            op.locked = plocked->get<bool>();
            return op;
        }
    } else if (name == "plate.move_to_front") {
        MovePlateToFront op;
        if (read_int(body, "plate", op.plate, true, error))
            return op;
    } else if (name == "plate.rename") {
        RenamePlate op;
        const auto pname = body.find("name");
        if (!read_int(body, "plate", op.plate, true, error))
            ;
        else if (pname == body.end() || !pname->is_string())
            error = "\"name\" is the plate's new name.";
        else {
            op.name = pname->get<std::string>();
            return op;
        }
    } else {
        error = "Unknown op \"" + name + "\".";
    }
    return std::nullopt;
}

OpResult apply_op(const ProjectOp& op, Model& model, int& plates, const std::set<int>& locked, const DynamicPrintConfig& config,
                  std::string& error)
{
    struct Visitor
    {
        Model&                    model;
        int&                      plates;
        const std::set<int>&      locked;
        const DynamicPrintConfig& config;
        std::string&              error;

        OpResult operator()(const DeleteObjects& op) { return delete_objects(op, model, error); }
        OpResult operator()(const CloneObjects& op) { return clone_objects(op, model, plates, config, error); }
        OpResult operator()(const CenterObjects& op) { return center_objects(op, model, plates, config, error); }
        OpResult operator()(const DropObjects& op) { return drop_objects(op, model, error); }
        OpResult operator()(const MirrorObjects& op) { return mirror_objects(op, model, error); }
        OpResult operator()(const TransformInstance& op) { return transform_instance(op, model, error); }
        OpResult operator()(const ArrangeObjects& op) { return arrange_objects(op, model, plates, locked, config, error); }
        OpResult operator()(const MoveToPlate& op) { return move_to_plate(op, model, plates, config, error); }
        OpResult operator()(const OrientObjects& op) { return orient_objects(op, model, plates, locked, config, error); }
        OpResult operator()(const SetInstances& op) { return set_instances(op, model, config, error); }
        OpResult operator()(const Calibrate&) { return OpResult::Refused; } // ProjectService stores the tower parameters
        OpResult operator()(const AdvancedEdit& op) { return advanced_edit(op, model, config, filament_count(config), error); }
        OpResult operator()(const SplitObject& op) { return split_to_objects(op, model, error); }
        OpResult operator()(const SplitToParts& op) { return split_to_parts(op, model, config, error); }
        OpResult operator()(const AlignObjects& op) { return align_objects(op, model, plates, config, error); }
        OpResult operator()(const SetPrintable& op) { return set_printable(op, model, error); }
        OpResult operator()(const SetAutoDrop& op) { return set_auto_drop(op, model, error); }
        OpResult operator()(const RenameObject& op) { return rename_object(op, model, error); }
        OpResult operator()(const AddPlate&) { return add_plate(model, plates, config, error); }
        OpResult operator()(const DeletePlate& op) { return delete_plate(op, model, plates, config, error); }
        OpResult operator()(const TransformInstances& op) { return transform_instances(op, model, error); }
        OpResult operator()(const SetObjectFilament& op) { return change_object_filament(op, model, config, error); }
        OpResult operator()(const SetVolumeFilament& op) { return change_volume_filament(op, model, config, error); }
        OpResult operator()(const RenameVolume& op) { return rename_volume(op, model, error); }
        OpResult operator()(const DeleteVolume& op) { return delete_part(op, model, error); }
        OpResult operator()(const AddPrimitive& op) { return add_primitive_volume(op, model, config, error); }
        OpResult operator()(const RenamePlate&)
        {
            error = "Plate names are the project's: ProjectService renames plates.";
            return OpResult::Refused;
        }
        OpResult operator()(const LockPlate&)
        {
            error = "Plate locks are the project's: ProjectService locks plates.";
            return OpResult::Refused;
        }
        OpResult operator()(const MovePlateToFront& op) { return move_plate_to_front(op, model, plates, config, error); }
    };
    return std::visit(Visitor{model, plates, locked, config, error}, op);
}

std::string op_name(const ProjectOp& op)
{
    struct Visitor
    {
        std::string operator()(const DeleteObjects&) const { return "Delete Object"; }
        std::string operator()(const CloneObjects&) const { return "Clone"; }
        std::string operator()(const CenterObjects&) const { return "Center"; }
        std::string operator()(const DropObjects&) const { return "Drop"; }
        std::string operator()(const MirrorObjects&) const { return "Mirror object"; }
        std::string operator()(const TransformInstance&) const { return "Set Position"; }
        std::string operator()(const ArrangeObjects&) const { return "Arrange"; }
        std::string operator()(const MoveToPlate&) const { return "Move to plate"; }
        std::string operator()(const OrientObjects&) const { return "Orient"; }
        std::string operator()(const SetInstances&) const { return "Set numbers of copies"; }
        std::string operator()(const Calibrate&) const { return "Calibration"; }
        std::string operator()(const AdvancedEdit&) const { return "Edit model"; }
        std::string operator()(const SplitObject&) const { return "Split to Objects"; }
        std::string operator()(const SplitToParts&) const { return "Split to parts"; }
        // GLGizmoAlignment's snapshot names.
        std::string operator()(const AlignObjects& op) const
        {
            static const char* const axes[] = {"X", "Y", "Z"};
            switch (op.type) {
            case AlignType::DISTRIBUTE_X: return "Distribute X";
            case AlignType::DISTRIBUTE_Y: return "Distribute Y";
            case AlignType::DISTRIBUTE_Z: return "Distribute Z";
            case AlignType::CENTER_X:
            case AlignType::CENTER_Y:
            case AlignType::CENTER_Z: {
                const char* axis = axes[int(op.type) - int(AlignType::CENTER_X)];
                return op.to_plate ? std::string("Align to parent center ") + axis : std::string("Align Objects Center") + axis;
            }
            default: break;
            }
            const auto it = std::find_if(std::begin(ALIGN_TYPES), std::end(ALIGN_TYPES), [&](const auto& t) { return t.second == op.type; });
            std::string name = std::string("Align ") + char(std::toupper(it->first[0])) + (std::string(it->first + 1) == "_max" ? " Max" : " Min");
            return op.to_plate ? "align to parent node " + name : name;
        }
        std::string operator()(const SetPrintable&) const { return "Set Printable"; }
        std::string operator()(const SetAutoDrop& op) const
        {
            return op.auto_drop ? "Set Selection Auto-Drop Enabled" : "Set Selection Auto-Drop Disabled";
        }
        std::string operator()(const RenameObject&) const { return "Rename"; }
        std::string operator()(const AddPlate&) const { return "add partplate"; }
        std::string operator()(const DeletePlate&) const { return "delete partplate"; }
        std::string operator()(const RenamePlate&) const { return "Rename Plate"; }
        std::string operator()(const LockPlate&) const { return "lock partplate"; }
        std::string operator()(const MovePlateToFront&) const { return "move plate to the front"; }
        std::string operator()(const TransformInstances& op) const
        {
            switch (op.kind) {
            case TransformInstances::Kind::Move: return "Gizmo-Move";
            case TransformInstances::Kind::Rotate: return "Gizmo-Rotate";
            case TransformInstances::Kind::Scale: return "Gizmo-Scale";
            case TransformInstances::Kind::Flatten: return "Gizmo-Place on Face";
            }
            return "";
        }
        std::string operator()(const SetObjectFilament&) const { return "Change Filaments"; }
        std::string operator()(const SetVolumeFilament&) const { return "Change Filaments"; }
        std::string operator()(const RenameVolume&) const { return "Rename Part"; }
        std::string operator()(const DeleteVolume&) const { return "Delete part"; }
        std::string operator()(const AddPrimitive&) const { return "Add primitive"; }
    };
    return std::visit(Visitor{}, op);
}

}} // namespace Slic3r::Web
