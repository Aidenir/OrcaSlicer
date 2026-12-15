#include "ProjectService.hpp"
#include "Calibration.hpp"

#include "BlobStore.hpp"
#include "CustomGCodes.hpp"
#include "MeshBlob.hpp"
#include "ObjectOps.hpp"
#include "PlateLayout.hpp"
#include "ProjectOps.hpp"
#include "events/EventBus.hpp"
#include "http/HttpServer.hpp"
#include "http/StaticFiles.hpp"
#include "presets/PresetService.hpp"

#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/Format/bbs_3mf.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/ParameterUtils.hpp"
#include "libslic3r/Point.hpp"
#include <climits>
#include "libslic3r/Preset.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/TriangleMesh.hpp"
#include "libslic3r/Utils.hpp"

#include <boost/algorithm/string/predicate.hpp>
#include <boost/filesystem/operations.hpp>
#include <boost/filesystem/path.hpp>
#include <boost/log/trivial.hpp>
#include <boost/nowide/fstream.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <exception>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {

using nlohmann::json;
namespace bfs = boost::filesystem;

namespace {

json matrix(const Transform3d& t)
{
    json out = json::array();
    const double* m = t.matrix().data(); // column-major, as WebGL wants it
    for (int i = 0; i < 16; ++i)
        out.push_back(m[i]);
    return out;
}

json vec3(const Vec3d& v) { return json::array({v.x(), v.y(), v.z()}); }

const char* volume_type(ModelVolumeType type)
{
    switch (type) {
    case ModelVolumeType::NEGATIVE_VOLUME: return "negative_volume";
    case ModelVolumeType::PARAMETER_MODIFIER: return "modifier";
    case ModelVolumeType::SUPPORT_BLOCKER: return "support_blocker";
    case ModelVolumeType::SUPPORT_ENFORCER: return "support_enforcer";
    default: return "part";
    }
}

bool is_project_file(const std::string& filename)
{
    return boost::iends_with(filename, ".3mf");
}

// Where on `plate` to put the middle of `object`'s first instance so that its box lies on the plate,
// 2 mm or more from every other object's, nearest the plate's middle; nothing when there is no room.
// The desktop's get_nearest_empty_cell() only keeps the middle out of the other objects, so that a
// loaded model can land half on top of one; this looks for room for the whole of it.
std::optional<Vec2d> free_spot(const Model& model, const ModelObject& object, const BoundingBoxf& plate)
{
    constexpr double GAP = 2., STEP = 5.;
    const BoundingBoxf3 box    = object.instance_bounding_box(0);
    const Vec2d         half   = to_2d(box.size()) / 2.;
    const Vec2d         centre = to_2d(box.center()) - to_2d(object.instances.front()->get_offset());
    std::vector<BoundingBoxf> taken;
    for (const ModelObject* other : model.objects)
        if (other != &object)
            for (size_t i = 0; i < other->instances.size(); ++i) {
                const BoundingBoxf3 b = other->instance_bounding_box(i);
                taken.emplace_back(to_2d(b.min) - Vec2d(GAP, GAP), to_2d(b.max) + Vec2d(GAP, GAP));
            }
    std::optional<Vec2d> best;
    const Vec2d          middle = plate.center();
    for (double x = plate.min.x() + half.x(); x <= plate.max.x() - half.x() + 1e-9; x += STEP)
        for (double y = plate.min.y() + half.y(); y <= plate.max.y() - half.y() + 1e-9; y += STEP) {
            // The grid from the plate's corner misses its middle: try that first.
            for (const Vec2d spot : {middle, Vec2d(x, y)}) {
                const BoundingBoxf at(spot - half, spot + half);
                if (at.min.x() < plate.min.x() - 1e-9 || at.max.x() > plate.max.x() + 1e-9 || at.min.y() < plate.min.y() - 1e-9 ||
                    at.max.y() > plate.max.y() + 1e-9)
                    continue;
                const bool free = std::none_of(taken.begin(), taken.end(), [&](const BoundingBoxf& t) {
                    return at.min.x() < t.max.x() && t.min.x() < at.max.x() && at.min.y() < t.max.y() && t.min.y() < at.max.y();
                });
                if (free && (!best || (spot - middle).norm() < (*best - middle).norm()))
                    best = spot;
            }
        }
    // The instance's offset that puts its box's middle there.
    if (best)
        *best -= centre;
    return best;
}

} // namespace

// The state an undo step returns to (the desktop's UndoRedo::Stack snapshots the Model the same way,
// without the GUI's selection and gizmo state).
struct Snapshot
{
    std::string name; // what the step did, as the desktop names its snapshots
    std::string project_name;
    int         plates = 1;
    Model       model;
    std::map<int, ModelConfig> plate_settings;
    Towers towers;
    std::map<int, std::string> plate_names;
    std::set<int>              locked_plates;
};

// The desktop keeps undo steps up to a memory limit; here a number of them.
constexpr size_t MAX_UNDO_STEPS = 50;

struct ProjectService::Project
{
    std::string id;
    std::string name;
    uint64_t    revision       = 1;
    uint64_t    model_revision = 1; // changed by all but the layer codes
    int         plates         = 1;
    Model       model;
    std::map<int, std::pair<uint64_t, std::string>> images; // preset generation and bottom-up RGBA
    std::map<int, ModelConfig> plate_settings;
    Towers towers;
    std::map<int, std::string> plate_names; // PartPlate::m_name, of the plates that have one
    std::set<int>              locked_plates; // PartPlate::m_locked
    // The mesh blob of each mesh the model holds, by mesh; holding the mesh keeps its address unique.
    std::map<const TriangleMesh*, std::pair<std::shared_ptr<const TriangleMesh>, std::string>> meshes;
    std::vector<Snapshot> undo, redo; // the oldest first
    std::mutex mutex; // all of the above but id

    Snapshot snapshot(std::string step) const
    {
        return {std::move(step), name, plates, model, plate_settings, towers, plate_names, locked_plates};
    }
    // A change was made from `before`: it becomes an undo step, and what was undone can no longer be redone.
    void push_undo(Snapshot before)
    {
        undo.push_back(std::move(before));
        if (undo.size() > MAX_UNDO_STEPS)
            undo.erase(undo.begin());
        redo.clear();
    }
    // Moves what is kept by plate from each plate i to plate to(i); to(i) < 0 drops it.
    template<class To> void remap_plates(const To& to)
    {
        const auto remap = [&to](auto& by_plate) {
            std::remove_reference_t<decltype(by_plate)> out;
            for (auto& entry : by_plate)
                if (const int i = to(entry.first); i >= 0)
                    out.emplace(i, std::move(entry.second));
            by_plate = std::move(out);
        };
        remap(plate_settings);
        remap(plate_names);
        std::set<int> locked;
        for (int i : locked_plates)
            if (to(i) >= 0)
                locked.insert(to(i));
        locked_plates = std::move(locked);
    }
    void restore(Snapshot& to)
    {
        name   = to.project_name;
        plates = to.plates;
        model  = std::move(to.model);
        plate_settings = std::move(to.plate_settings);
        towers = std::move(to.towers);
        plate_names    = std::move(to.plate_names);
        locked_plates  = std::move(to.locked_plates);
    }
};

ProjectService::ProjectService(PresetService& presets, BlobStore& blobs, EventBus* events)
    : m_presets(presets), m_blobs(blobs), m_events(events)
{}

ProjectService::~ProjectService()
{
    for (auto& [id, project] : m_projects)
        for (auto& [mesh, entry] : project->meshes)
            m_blobs.release(entry.second);
}

std::shared_ptr<ProjectService::Project> ProjectService::find(const std::string& id) const
{
    std::lock_guard lock(m_mutex);
    const auto      it = m_projects.find(id);
    return it == m_projects.end() ? nullptr : it->second;
}

std::string ProjectService::create(const std::string& name)
{
    auto project  = std::make_shared<Project>();
    project->name = name.empty() ? "Untitled" : name;
    {
        std::lock_guard lock(m_mutex);
        project->id = std::to_string(m_next++);
        m_projects.emplace(project->id, project);
    }
    if (m_events != nullptr)
        m_events->publish("project.changed", {{"id", project->id}, {"revision", project->revision}});
    return project->id;
}

bool ProjectService::remove(const std::string& id)
{
    std::shared_ptr<Project> project;
    {
        std::lock_guard lock(m_mutex);
        const auto      it = m_projects.find(id);
        if (it == m_projects.end())
            return false;
        project = it->second;
        m_projects.erase(it);
    }
    {
        std::lock_guard lock(project->mutex);
        for (auto& [mesh, entry] : project->meshes)
            m_blobs.release(entry.second);
        project->meshes.clear();
    }
    if (m_events != nullptr)
        m_events->publish("project.removed", {{"id", id}});
    return true;
}

json ProjectService::list() const
{
    std::vector<std::shared_ptr<Project>> projects;
    {
        std::lock_guard lock(m_mutex);
        for (const auto& [id, project] : m_projects)
            projects.push_back(project);
    }
    json out = json::array();
    for (const auto& project : projects) {
        std::lock_guard lock(project->mutex);
        out.push_back({{"id", project->id}, {"name", project->name}, {"revision", project->revision}});
    }
    return {{"projects", out}};
}

std::optional<uint64_t> ProjectService::revision(const std::string& id) const
{
    const auto project = find(id);
    if (!project)
        return std::nullopt;
    std::lock_guard lock(project->mutex);
    return project->revision;
}

std::optional<uint64_t> ProjectService::model_revision(const std::string& id) const
{
    const auto project = find(id);
    if (!project)
        return std::nullopt;
    std::lock_guard lock(project->mutex);
    return project->model_revision;
}

std::optional<CustomGCode::Info> ProjectService::custom_gcodes(const std::string& id, int plate) const
{
    const auto project = find(id);
    if (!project)
        return std::nullopt;
    std::lock_guard lock(project->mutex);
    const auto      it = project->model.plates_custom_gcodes.find(plate);
    return it == project->model.plates_custom_gcodes.end() ? CustomGCode::Info() : it->second;
}

// TabPrintObject, TabPrintPart and TabPrintLayer intersect the process keys with
// the slicer's object and region options. Never accept arbitrary preset keys.
static bool local_option(const std::string& key, bool plate, bool object, bool range)
{
    if (plate)
        return key == "curr_bed_type" || key == "skirt_start_angle" || key == "print_sequence" || key == "spiral_mode";
    static const PrintRegionConfig region;
    static const PrintObjectConfig print_object;
    const auto& keys = Preset::print_options();
    return (region.has(key) || (object && print_object.has(key)) || (range && key == "layer_height")) &&
           std::find(keys.begin(), keys.end(), key) != keys.end();
}

// PartPlate keeps one-based filament IDs. Adapt saved orders to the current
// slot count on both read and slice, without mutating the undo snapshot.
static size_t filament_count(const DynamicPrintConfig& config)
{
    return std::max<size_t>(1, config.option<ConfigOptionStrings>("filament_colour")->values.size());
}

static void set_ranges(DynamicPrintConfig& config, const std::vector<LayerPrintSequence>& ranges)
{
    if (ranges.empty()) {
        config.erase("other_layers_print_sequence");
        config.erase("other_layers_print_sequence_nums");
        return;
    }
    int count = 0;
    std::vector<int> data;
    get_other_layers_print_sequence(ranges, count, data);
    config.set_key_value("other_layers_print_sequence", new ConfigOptionInts(data));
    config.set_key_value("other_layers_print_sequence_nums", new ConfigOptionInt(count));
}

static std::vector<LayerPrintSequence> layer_orders(const DynamicPrintConfig& config)
{
    if (!config.has("other_layers_print_sequence_nums"))
        return {};
    return get_other_layers_print_sequence(config.opt_int("other_layers_print_sequence_nums"),
                                          config.option<ConfigOptionInts>("other_layers_print_sequence")->values);
}

static void resize_orders(DynamicPrintConfig& config, size_t count)
{
    auto resize = [count](std::vector<int>& order) {
        order.erase(std::remove_if(order.begin(), order.end(), [count](int n) { return n > int(count); }), order.end());
        while (order.size() < count)
            order.push_back(int(order.size()) + 1);
    };
    if (auto* first = config.option<ConfigOptionInts>("first_layer_print_sequence"))
        resize(first->values);
    auto ranges = layer_orders(config);
    for (auto& range : ranges)
        resize(range.second);
    if (!ranges.empty())
        set_ranges(config, ranges);
}

static void apply_orders(DynamicPrintConfig& config, const json& sequences, size_t count)
{
    auto order = [count](const json& ids) {
        if (!ids.is_array() || ids.size() != count)
            throw std::invalid_argument("Include every filament once.");
        std::vector<bool> used(count + 1);
        for (const auto& id : ids) {
            if (!id.is_number_integer() || id < 1 || id > count || used[id.get<size_t>()])
                throw std::invalid_argument("Invalid or repeated filament.");
            used[id.get<size_t>()] = true;
        }
        return ids.get<std::vector<int>>();
    };
    const auto& first = sequences.at("first");
    if (first.is_array() && first.empty())
        config.erase("first_layer_print_sequence");
    else
        config.set_key_value("first_layer_print_sequence", new ConfigOptionInts(order(first)));
    const auto& other = sequences.at("other");
    if (!other.is_array())
        throw std::invalid_argument("Expected layer ranges.");
    int previous = 1;
    std::vector<LayerPrintSequence> ranges;
    for (const auto& item : other) {
        const auto& from = item.at("from");
        const auto to = item.contains("to") ? item.at("to") : json(INT_MAX);
        if (!from.is_number_integer() || !to.is_number_integer() || from <= previous || to < from || to > INT_MAX)
            throw std::invalid_argument("Use ascending, non-overlapping ranges starting at layer 2 or later.");
        previous = to.get<int>();
        ranges.push_back({{from.get<int>(), previous}, order(item.at("order"))});
    }
    set_ranges(config, ranges);
}

static json plate_orders(const DynamicPrintConfig& config)
{
    json result = {{"first", json::array()}, {"other", json::array()}};
    if (const auto* first = config.option<ConfigOptionInts>("first_layer_print_sequence"))
        result["first"] = first->values;
    for (const auto& [bounds, order] : layer_orders(config)) {
        json row = {{"from", bounds.first}, {"order", order}};
        if (bounds.second != INT_MAX)
            row["to"] = bounds.second;
        result["other"].push_back(row);
    }
    return result;
}

json ProjectService::settings(const std::string& id, const json& request)
{
    const auto project = find(id);
    if (!project)
        throw std::invalid_argument("No such project.");
    auto config = m_presets.full_config();
    std::lock_guard lock(project->mutex);
    if (!request.is_object() || request.at("revision") != project->revision)
        throw std::invalid_argument("Project changed. Refresh the settings and try again.");
    const bool plate = request.contains("plate");
    const bool part = request.contains("part");
    const bool range = request.contains("range");
    if (plate == request.contains("object") || (plate && (part || range)) || (part && range))
        throw std::invalid_argument("Choose one settings target.");

    ModelObject* obj = nullptr;
    ModelConfig* local = nullptr;
    int index = -1;
    t_layer_height_range heights{};
    if (plate) {
        if (!request["plate"].is_number_integer() || request["plate"] < 0 || request["plate"] >= project->plates)
            throw std::invalid_argument("Invalid plate.");
        index = request["plate"].get<int>();
        auto it = project->plate_settings.find(index);
        if (it != project->plate_settings.end())
            local = &it->second;
    } else {
        for (auto* candidate : project->model.objects)
            if (candidate->id().id == request["object"])
                obj = candidate;
        if (!obj)
            throw std::invalid_argument("No such object.");
        if (part || range)
            config.apply(obj->config.get());
        if (part) {
            for (auto* v : obj->volumes)
                if (v->id().id == request["part"] && (v->is_model_part() || v->is_modifier()))
                    local = &v->config;
            if (!local)
                throw std::invalid_argument("No such part.");
        } else if (range) {
            const auto& bounds = request["range"];
            if (!bounds.is_array() || bounds.size() != 2 || !bounds[0].is_number() || !bounds[1].is_number())
                throw std::invalid_argument("Expected two heights.");
            heights = {bounds[0].get<double>(), bounds[1].get<double>()};
            if (!(heights.first >= 0 && heights.second > heights.first && std::isfinite(heights.second)))
                throw std::invalid_argument("Invalid height range.");
            for (auto& [other, overrides] : obj->layer_config_ranges) {
                if (other == heights)
                    local = &overrides;
                else if (other.first < heights.second && heights.first < other.second)
                    throw std::invalid_argument("Height ranges cannot overlap.");
            }
        } else
            local = &obj->config;
    }

    auto allowed = [&](const std::string& key) {
        return config.has(key) && local_option(key, plate, !part && !range, range);
    };
    DynamicPrintConfig next;
    if (local)
        next = local->get();
    if (request.contains("sequences")) {
        if (!plate || request.contains("key") || request.contains("value"))
            throw std::invalid_argument("Filament sequences require a plate.");
        apply_orders(next, request.at("sequences"), filament_count(config));
    } else if (request.contains("key")) {
        const auto key = request.at("key").get<std::string>();
        if (!allowed(key))
            throw std::invalid_argument("Invalid local setting.");
        if (request.contains("value")) {
            ConfigSubstitutionContext substitutions(ForwardCompatibilitySubstitutionRule::Disable);
            next.set_deserialize(key, request.at("value").get<std::string>(), substitutions);
            const auto* option = next.option(key);
            const auto* def = config.def()->get(key);
            if (option->type() == coFloat || option->type() == coInt || option->type() == coPercent || option->type() == coFloatOrPercent) {
                const double val = option->type() == coInt ? option->getInt() : option->getFloat();
                if (!std::isfinite(val) || val < def->min || val > def->max || (key == "layer_height" && val <= 0))
                    throw std::invalid_argument("Value outside the allowed range.");
            }
        } else
            next.erase(key);
    }
    if (request.contains("key") || request.contains("sequences")) {
        if (local ? next != local->get() : !next.empty()) {
            project->push_undo(project->snapshot("Change settings"));
            if (range && next.empty())
                obj->layer_config_ranges.erase(heights);
            else if (plate && next.empty())
                project->plate_settings.erase(index);
            else if (local)
                local->assign_config(next);
            else if (plate)
                project->plate_settings[index].assign_config(next);
            else
                obj->layer_config_ranges[heights].assign_config(next);
            changed(*project);
        }
    }
    if (plate)
        resize_orders(next, filament_count(config));
    config.apply(next);
    json values = json::object();
    for (const auto& key : config.keys())
        if (allowed(key))
            values[key] = config.option(key)->serialize();
    json result = {{"values", values}, {"modified", next.keys()}, {"revision", project->revision}};
    if (plate)
        result["sequences"] = plate_orders(next);
    else
        m_presets.local_toggles(std::move(config), result);
    return result;
}

ProjectService::OpStatus ProjectService::set_custom_gcodes(const std::string& id, int plate, const CustomGCode::Info& info, std::string& error)
{
    const auto project = find(id);
    if (!project) {
        error = "No project " + id + ".";
        return OpStatus::NotFound;
    }
    std::lock_guard lock(project->mutex);
    if (plate < 0 || plate >= project->plates) {
        error = "No plate " + std::to_string(plate + 1) + ".";
        return OpStatus::Refused;
    }
    auto&      codes   = project->model.plates_custom_gcodes;
    const auto current = codes.find(plate);
    if (current == codes.end() ? info.gcodes.empty() : current->second == info)
        return OpStatus::Unchanged;
    if (info.gcodes.empty() && info.mode == CustomGCode::Undef)
    {
        project->push_undo(project->snapshot("Edit Custom G-code"));
        codes.erase(plate);
    } else {
        project->push_undo(project->snapshot("Edit Custom G-code"));
        codes[plate] = info;
    }
    changed(*project, false);
    return OpStatus::Changed;
}

std::optional<std::string> ProjectService::name(const std::string& id) const
{
    const auto project = find(id);
    if (!project)
        return std::nullopt;
    std::lock_guard lock(project->mutex);
    return project->name;
}

// Called with the project locked, after its model changed: brings the mesh blobs up to date. `objects`
// is false when only layer codes changed.
void ProjectService::changed(Project& project, bool objects)
{
    ++project.revision;
    project.images.clear();
    if (objects)
        ++project.model_revision;
    std::map<const TriangleMesh*, std::pair<std::shared_ptr<const TriangleMesh>, std::string>> meshes;
    for (const ModelObject* object : project.model.objects)
        for (const ModelVolume* volume : object->volumes) {
            std::shared_ptr<const TriangleMesh> mesh = volume->mesh_ptr();
            if (!mesh || meshes.count(mesh.get()))
                continue;
            if (auto it = project.meshes.find(mesh.get()); it != project.meshes.end()) {
                meshes.emplace(*it);
                project.meshes.erase(it);
            } else {
                meshes.emplace(mesh.get(), std::make_pair(mesh, m_blobs.add(encode_mesh(mesh->its), "application/octet-stream")));
            }
        }
    for (auto& [mesh, entry] : project.meshes)
        m_blobs.release(entry.second);
    project.meshes = std::move(meshes);
    if (m_events != nullptr)
        m_events->publish("project.changed", {{"id", project.id}, {"revision", project.revision}});
}

std::optional<json> ProjectService::scene(const std::string& id) const
{
    const auto project = find(id);
    if (!project)
        return std::nullopt;
    const DynamicPrintConfig config = m_presets.full_config();

    std::lock_guard lock(project->mutex);
    const PlateLayout layout = plate_layout(config, project->plates);

    json objects = json::array();
    for (size_t o = 0; o < project->model.objects.size(); ++o) {
        const ModelObject* object  = project->model.objects[o];
        json               volumes = json::array();
        for (const ModelVolume* v : object->volumes) {
            const auto mesh = project->meshes.find(v->mesh_ptr().get());
            volumes.push_back({{"id", v->id().id},
                               {"name", v->name},
                               {"type", volume_type(v->type())},
                               {"mesh", mesh == project->meshes.end() ? std::string() : mesh->second.second},
                               {"transform", matrix(v->get_matrix())},
                               {"painting", painting(*v)},
                               {"extruder", v->extruder_id()},
                               // the object list's filament: the volume's own, or 0 for the object's
                               {"filament", v->config.has("extruder") ? v->config.extruder() : 0},
                               // ObjectList::is_splittable(false) with the part selected: Split to parts applies
                               {"splittable", v->is_splittable()}});
        }
        json instances = json::array();
        for (size_t i = 0; i < object->instances.size(); ++i) {
            const ModelInstance* instance = object->instances[i];
            const BoundingBoxf3  box      = object->instance_bounding_box(i);
            const int            plate    = plate_of(box, layout);
            const bool           inside   = plate >= 0 && fits(box, layout, plate);
            const Geometry::Transformation& trafo = instance->get_transformation();
            instances.push_back({{"id", instance->id().id},
                                 {"transform", matrix(instance->get_matrix())},
                                 // The object manipulation panel's fields (GizmoObjectManipulation::update_settings_value()).
                                 {"offset", vec3(trafo.get_offset())},
                                 {"rotation", vec3(trafo.get_rotation_by_quaternion() * (180. / PI))},
                                 {"scale", vec3(trafo.get_scaling_factor())},
                                 {"plate", plate},
                                 {"inside", inside},
                                 {"printable", instance->printable},
                                 {"bbox", {{"min", vec3(box.min)}, {"max", vec3(box.max)}}}});
        }
        // The object's parts as loaded, unscaled and unturned: the Scale panel's 100%.
        BoundingBoxf3 unscaled;
        for (const ModelVolume* v : object->volumes)
            if (v->is_model_part())
                unscaled.merge(v->mesh().transformed_bounding_box(v->get_matrix()));
        json ears = json::array();
        if (!object->instances.empty()) for (const auto& ear : object->brim_points) {
            Vec3d p = object->instances.front()->get_matrix() * ear.pos.cast<double>();
            ears.push_back({p.x(), p.y(), ear.head_front_radius});
        }
        json ranges = json::array();
        for (const auto& [bounds, settings] : object->layer_config_ranges)
            ranges.push_back({bounds.first, bounds.second});
        objects.push_back({{"id", object->id().id},
                           {"ranges", ranges},
                           {"size", vec3(unscaled.defined ? unscaled.size() : Vec3d::Zero())},
                           {"profile", object->layer_height_profile.get()},
                           {"ears", ears},
                           {"name", object->name},
                           {"auto_drop", object->auto_drop},
                           {"filament", object_filament(*object)},
                           {"cut", object->is_cut()},
                           // ObjectList::is_splittable(true): Split to objects applies
                           {"splittable", object->volumes.size() > 1 || (!object->volumes.empty() && object->volumes.front()->is_splittable())},
                           // ObjectList::is_splittable(false) with the object selected: Split to parts applies
                           {"parts_splittable", object->hides_imported_parts() ||
                                                    (object->volumes.size() == 1 && object->volumes.front()->is_splittable())},
                           {"volumes", volumes},
                           {"instances", instances}});
    }

    json plates = json::array();
    for (int i = 0; i < layout.count; ++i) {
        const Vec2d offset = layout.offset(i);
        const auto codes = project->model.plates_custom_gcodes.find(i);
        const auto named = project->plate_names.find(i);
        const auto settings = project->plate_settings.find(i);
        plates.push_back({{"index", i},
                          {"name", named == project->plate_names.end() ? std::string() : named->second},
                          {"locked", project->locked_plates.count(i) > 0},
                          // PartPlate::render_icons(): the settings icon shows the plate has its own.
                          {"customized", settings != project->plate_settings.end() && !settings->second.get().empty()},
                          {"offset", {offset.x(), offset.y()}},
                          {"custom_gcodes", custom_gcodes_json(codes == project->model.plates_custom_gcodes.end() ? CustomGCode::Info() : codes->second)}});
    }
    const auto top = [](const std::vector<Snapshot>& steps) { return steps.empty() ? json() : json(steps.back().name); };
    return json{{"id", project->id},
                {"name", project->name},
                {"revision", project->revision},
                {"undo", top(project->undo)},
                {"redo", top(project->redo)},
                {"plates", plates},
                {"objects", objects}};
}

bool ProjectService::import_file(const std::string& id, const std::string& filename, const std::string& bytes, std::string& error,
                                 std::optional<Into> into, int plate)
{
    const auto project = find(id);
    if (!project) {
        error = "No project " + id + ".";
        return false;
    }
    const std::string extension = bfs::path(filename).extension().string();
    if (extension.empty()) {
        error = "The file name has no extension, which tells its format.";
        return false;
    }

    // libslic3r's readers take a path; the upload goes through a temporary file that keeps the name.
    const bfs::path dir = bfs::path(temporary_dir()) / bfs::unique_path("import-%%%%%%%%");
    bfs::create_directories(dir);
    const bfs::path path = dir / bfs::path(filename).filename();
    struct Cleanup
    {
        bfs::path dir;
        ~Cleanup()
        {
            boost::system::error_code ec;
            bfs::remove_all(dir, ec);
        }
    } cleanup{dir};
    {
        boost::nowide::ofstream out(path.string(), std::ios::binary);
        out.write(bytes.data(), std::streamsize(bytes.size()));
        if (!out.flush()) {
            error = "Cannot write the upload to " + path.string() + ".";
            return false;
        }
    }

    // How long each step took, in the log: a slow import says whether reading the file (libslic3r's
    // repair and convex hull) or placing it took the time.
    const auto started = std::chrono::steady_clock::now();
    const auto seconds = [](std::chrono::steady_clock::time_point from) {
        return std::chrono::duration<double>(std::chrono::steady_clock::now() - from).count();
    };
    Model                      loaded;
    PlateDataPtrs              plate_data;
    std::vector<Preset*>       project_presets;
    try {
        DynamicPrintConfig         file_config;
        ConfigSubstitutionContext  substitutions(ForwardCompatibilitySubstitutionRule::EnableSilent);
        // ObjectList::load_modifier() reads the model alone, without instances.
        auto strategy = into ? LoadStrategy::LoadModel : LoadStrategy::LoadModel | LoadStrategy::AddDefaultInstances;
        // The archive reader gates layer markers on LoadConfig. Keep the active server presets.
        if (!into && is_project_file(filename))
            strategy = strategy | LoadStrategy::LoadConfig;
        loaded = Model::read_from_file(path.string(), &file_config, &substitutions, strategy, &plate_data, &project_presets);
    } catch (const std::exception& ex) {
        release_PlateData_list(plate_data);
        for (Preset* preset : project_presets)
            delete preset;
        error = ex.what();
        return false;
    }
    std::map<int, ModelConfig> file_settings;
    for (const PlateData* data : plate_data)
        if (data && !data->config.empty())
            file_settings[data->plate_index].assign_config(data->config);
    const int file_plates = int(plate_data.size());
    std::map<int, std::string> file_plate_names;
    std::set<int>              file_locked;
    for (const PlateData* data : plate_data)
        if (data && data->locked)
            file_locked.insert(data->plate_index);
    for (const PlateData* data : plate_data)
        if (data && !data->plate_name.empty())
            file_plate_names[data->plate_index] = data->plate_name;
    release_PlateData_list(plate_data);
    for (Preset* preset : project_presets)
        delete preset;
    if (loaded.objects.empty()) {
        error = filename + " has no objects.";
        return false;
    }
    const double read_seconds = seconds(started);
    const auto   placing      = std::chrono::steady_clock::now();

    const DynamicPrintConfig config = m_presets.full_config();
    std::lock_guard          lock(project->mutex);
    if (into) {
        if (into->object >= project->model.objects.size()) {
            error = "There is no object " + std::to_string(into->object) + ".";
            return false;
        }
        const auto type = ModelVolumeType(into->type);
        project->push_undo(project->snapshot(type == ModelVolumeType::MODEL_PART ? "Load Part" : "Load Modifier"));
        ModelObject& object = *project->model.objects[into->object];
        // The upload's own name: its temporary copy is gone once it is read.
        add_volume_from(object, loaded, type, bfs::path(filename).filename().string(), into->object);
        // Plater::changed_object(): "recenter and re - align to Z = 0"
        object.invalidate_bounding_box();
        object.ensure_on_bed(true);
        changed(*project);
        return true;
    }
    if (plate < 0 || plate >= project->plates) {
        error = "There is no plate " + std::to_string(plate) + ".";
        return false;
    }
    project->push_undo(project->snapshot("Load File"));
    // A project file opened into an empty project keeps its layout, plates and all, as the desktop opens it.
    const bool        keep_layout = is_project_file(filename) && project->model.objects.empty();
    const PlateLayout layout      = plate_layout(config, project->plates);
    BoundingBoxf      on_plate    = layout.box;
    on_plate.translate(layout.offset(plate));
    if (is_project_file(filename) && !keep_layout)
        // Plater::priv::load_files(): a 3MF's objects keep their places around one another, in the
        // middle of the plate.
        loaded.center_instances_around_point(on_plate.center());
    for (ModelObject* object : loaded.objects) {
        if (object->name.empty())
            object->name = bfs::path(filename).filename().string();
        ModelObject* added = project->model.add_object(*object);
        if (is_project_file(filename)) {
            added->ensure_on_bed(keep_layout);
            continue;
        }
        // Plater::priv::load_model_objects() (AUTOPLACEMENT_ON_LOAD): an object without a position
        // goes to the middle of the current plate, or to the empty spot nearest it when the plate
        // has objects; nothing else moves.
        added->center_around_origin();
        const Vec2d cell = free_spot(project->model, *added, on_plate)
                               .value_or(nearest_empty_cell(project->model, on_plate, on_plate.center(), Vec2d(10, 10),
                                                            std::max(layout.width(), layout.depth())));
        for (ModelInstance* instance : added->instances)
            instance->set_offset(Vec3d(cell.x(), cell.y(), instance->get_offset().z()));
        added->ensure_on_bed();
        for (ModelInstance* instance : added->instances)
            instance->set_assemble_transformation(instance->get_transformation());
        project->model.set_assembly_pos(added);
    }
    if (project->model.objects.size() == loaded.objects.size() && project->name == "Untitled")
        project->name = bfs::path(filename).stem().string();

    if (keep_layout) {
        project->plates = std::max(1, file_plates);
        project->plate_names = std::move(file_plate_names);
        project->plate_settings = std::move(file_settings);
        project->locked_plates = std::move(file_locked);
        // The plates' layer codes, as the desktop opens them with the project.
        project->model.plates_custom_gcodes = loaded.plates_custom_gcodes;
    }
    const double place_seconds = seconds(placing);
    const auto   publishing    = std::chrono::steady_clock::now();
    changed(*project);
    BOOST_LOG_TRIVIAL(info) << "Imported " << filename << " (" << bytes.size() << " bytes): read " << read_seconds << " s, placed "
                            << place_seconds << " s, meshes " << seconds(publishing) << " s";
    return true;
}

ProjectService::OpStatus ProjectService::apply(const std::string& id, const ProjectOp& op, std::string& error)
{
    const auto project = find(id);
    if (!project) {
        error = "No project " + id + ".";
        return OpStatus::NotFound;
    }
    const DynamicPrintConfig config = m_presets.full_config();
    std::lock_guard          lock(project->mutex);
    int                      plates = project->plates;
    Snapshot                 before = project->snapshot(op_name(op));
    if (const auto* lock_op = std::get_if<LockPlate>(&op)) {
        if (lock_op->plate < 0 || lock_op->plate >= plates) {
            error = "No plate " + std::to_string(lock_op->plate + 1) + ".";
            return OpStatus::Refused;
        }
        if ((project->locked_plates.count(lock_op->plate) > 0) == lock_op->locked)
            return OpStatus::Unchanged;
        project->push_undo(std::move(before));
        if (lock_op->locked)
            project->locked_plates.insert(lock_op->plate);
        else
            project->locked_plates.erase(lock_op->plate);
        // The slices stay: a lock changes no G-code.
        changed(*project, false);
        return OpStatus::Changed;
    }
    if (const auto* rename = std::get_if<RenamePlate>(&op)) {
        if (rename->plate < 0 || rename->plate >= plates) {
            error = "No plate " + std::to_string(rename->plate) + ".";
            return OpStatus::Refused;
        }
        if (rename->name.size() > 250 || rename->name.find_first_of("\r\n") != std::string::npos) {
            error = "Invalid plate name.";
            return OpStatus::Refused;
        }
        const auto it = project->plate_names.find(rename->plate);
        if ((it == project->plate_names.end() ? std::string() : it->second) == rename->name)
            return OpStatus::Unchanged;
        project->push_undo(std::move(before));
        if (rename->name.empty())
            project->plate_names.erase(rename->plate);
        else
            project->plate_names[rename->plate] = rename->name;
        // The slices stay: nothing here prints the plate's name.
        changed(*project, false);
        return OpStatus::Changed;
    }
    if (const auto* edit = std::get_if<AdvancedEdit>(&op); edit && edit->args.contains("revision") &&
        edit->args.at("revision") != project->revision) {
        error = "The model changed. Reopen the editor before applying edits.";
        return OpStatus::Refused;
    }
    if (const auto* calibration = std::get_if<Calibrate>(&op)) {
        try {
            generate_calibration(*calibration,project->model,plates,project->towers,config);
        } catch (const std::exception& e) {
            error = e.what();
            project->restore(before);
            return OpStatus::Refused;
        }
    } else switch (apply_op(op, project->model, plates, project->locked_plates, config, error)) {
    case OpResult::Refused:
        if (std::holds_alternative<AdvancedEdit>(op)) project->restore(before);
        return OpStatus::Refused;
    case OpResult::Ask: return OpStatus::Ask;
    case OpResult::Unchanged: return OpStatus::Unchanged;
    case OpResult::Changed: break;
    }
    project->push_undo(std::move(before));
    // What the project keeps by plate goes with its plate.
    if (const auto* deleted = std::get_if<DeletePlate>(&op))
        project->remap_plates([d = deleted->plate](int i) { return i == d ? -1 : i > d ? i - 1 : i; });
    else if (const auto* front = std::get_if<MovePlateToFront>(&op))
        project->remap_plates([f = front->plate](int i) { return i == f ? 0 : i < f ? i + 1 : i; });
    project->plates = plates;
    // A new revision: the slices of the project's plates are stale (SliceService::result()).
    changed(*project);
    return OpStatus::Changed;
}

ProjectService::OpStatus ProjectService::undo(const std::string& id, bool redo, std::string& error)
{
    const auto project = find(id);
    if (!project) {
        error = "No project " + id + ".";
        return OpStatus::NotFound;
    }
    std::lock_guard lock(project->mutex);
    auto&           from = redo ? project->redo : project->undo;
    auto&           to   = redo ? project->undo : project->redo;
    if (from.empty())
        return OpStatus::Unchanged;
    Snapshot step = std::move(from.back());
    from.pop_back();
    // The state left is where the opposite step returns to, under the same name.
    to.push_back(project->snapshot(step.name));
    project->restore(step);
    changed(*project);
    return OpStatus::Changed;
}

bool ProjectService::plate_model(const std::string& id, int plate, Model& out, uint64_t& revision, std::string& error,
                                 uint64_t* model_revision, DynamicPrintConfig* overrides, Calib_Params* calibration) const
{
    const auto project = find(id);
    if (!project) {
        error = "No project " + id + ".";
        return false;
    }
    const DynamicPrintConfig config = m_presets.full_config();
    std::lock_guard          lock(project->mutex);
    const PlateLayout        layout = plate_layout(config, project->plates);
    if (plate < 0 || plate >= layout.count) {
        error = "No plate " + std::to_string(plate + 1) + ".";
        return false;
    }
    if (overrides) {
        const auto it = project->plate_settings.find(plate);
        *overrides = it == project->plate_settings.end() ? DynamicPrintConfig() : it->second.get();
        resize_orders(*overrides, filament_count(config));
    }
    out      = project->model;
    revision = project->revision;
    if (model_revision != nullptr)
        *model_revision = project->model_revision;
    // Print::apply() takes the current plate's layer codes.
    out.curr_plate_index = plate;
    const Vec3d offset = to_3d(layout.offset(plate), 0.);
    for (ModelObject* object : out.objects) {
        for (size_t i = object->instances.size(); i-- > 0;)
            if (plate_of(object->instance_bounding_box(i), layout) != plate)
                object->delete_instance(i);
        for (ModelInstance* instance : object->instances)
            instance->set_offset(instance->get_offset() - offset);
    }
    for (size_t o = out.objects.size(); o-- > 0;)
        if (out.objects[o]->instances.empty())
            out.delete_object(o);
    if (calibration) *calibration = Calib_Params{};
    for (const auto* obj : out.objects) {
        auto it = project->towers.find(obj->id().id);
        if (it == project->towers.end()) continue;
        if (out.objects.size()!=1 || obj->instances.size()!=1 || obj->volumes.size()!=1 || object_filament(*obj)!=1 || obj->volumes.front()->extruder_id()>1) {
            error="Keep a calibration tower alone on its plate with filament 1.";
            return false;
        }
        if (calibration) *calibration=it->second;
    }
    if (out.objects.empty()) {
        error = "Plate " + std::to_string(plate + 1) + " is empty.";
        return false;
    }
    return true;
}

std::optional<json> ProjectService::flatten_faces(const std::string& id, size_t object) const
{
    const auto project = find(id);
    if (!project)
        return std::nullopt;
    std::lock_guard lock(project->mutex);
    if (object >= project->model.objects.size())
        return std::nullopt;
    json faces = json::array();
    for (const FlattenPlane& plane : flatten_planes(*project->model.objects[object])) {
        json vertices = json::array();
        for (const Vec3d& v : plane.vertices)
            vertices.push_back({v.x(), v.y(), v.z()});
        faces.push_back({{"normal", {plane.normal.x(), plane.normal.y(), plane.normal.z()}}, {"vertices", std::move(vertices)}});
    }
    return json{{"revision", project->revision}, {"faces", std::move(faces)}};
}

std::string ProjectService::thumbnail(const std::string& id, int plate, uint64_t revision) const
{
    const auto project = find(id);
    if (!project)
        return {};
    std::lock_guard lock(project->mutex);
    auto it = project->images.find(plate);
    if (revision != project->revision || it == project->images.end() || it->second.first != m_presets.generation())
        return {};
    return it->second.second;
}

void ProjectService::add_routes(HttpServer& server)
{
    auto scene_response = [this](const std::string& id, unsigned status = 200) {
        const auto s = scene(id);
        return s ? HttpResponse::json(status, s->dump()) : HttpResponse::error(404, "not_found", "No project " + id + ".");
    };

    server.route("PUT", "/api/v1/projects/{id}/plates/{plate}/thumbnail/{revision}", [this](const HttpRequest& req) {
        const auto project = find(req.params.at("id"));
        if (!project)
            return HttpResponse::error(404, "not_found", "No project.");
        const auto& text = req.params.at("plate");
        if (text.empty() || text.size() > 6 || text.find_first_not_of("0123456789") != std::string::npos || req.body.size() != 512 * 512 * 4)
            return HttpResponse::error(400, "bad_request", "Expected a plate number and 512 by 512 RGBA pixels.");
        const int plate = std::stoi(text) - 1;
        std::lock_guard lock(project->mutex);
        if (plate < 0 || plate >= project->plates || req.params.at("revision") != std::to_string(project->revision))
            return HttpResponse::error(409, "stale", "Plate changed.");
        project->images[plate] = {m_presets.generation(), req.body};
        return HttpResponse::json(200, "{}");
    });

    server.route("GET", "/api/v1/projects/{id}/project.3mf", [this](const HttpRequest& req) {
        const auto project = find(req.params.at("id"));
        if (!project)
            return HttpResponse::error(404, "not_found", "No project.");
        std::string printer;
        auto config = m_presets.export_config(printer);
        Model model;
        std::vector<PlateData> plates;
        {
            std::lock_guard lock(project->mutex);
            if (project->model.objects.empty())
                return HttpResponse::error(422, "empty_project", "Nothing to save.");
            model             = project->model;
            const auto layout = plate_layout(config, project->plates);
            plates.resize(project->plates);
            for (int i = 0; i < project->plates; ++i) {
                auto& plate       = plates[i];
                plate.plate_index = i;
                plate.locked      = project->locked_plates.count(i) > 0;
                if (auto name = project->plate_names.find(i); name != project->plate_names.end())
                    plate.plate_name = name->second;
                if (auto settings = project->plate_settings.find(i); settings != project->plate_settings.end())
                    plate.config.apply(settings->second.get());
                if (auto image = project->images.find(i); image != project->images.end() && image->second.first == m_presets.generation()) {
                    plate.plate_thumbnail.set(512, 512);
                    plate.plate_thumbnail.pixels.assign(image->second.second.begin(), image->second.second.end());
                }
            }
            for (size_t i = 0; i < model.objects.size(); ++i)
                for (size_t j = 0; j < model.objects[i]->instances.size(); ++j) {
                    const int plate = plate_of(model.objects[i]->instance_bounding_box(j), layout);
                    if (plate >= 0 && plate < project->plates)
                        plates[plate].objects_and_instances.emplace_back(i, j);
                }
        }
        StoreParams params;
        params.model    = &model;
        params.config   = &config;
        params.strategy = SaveStrategy::Zip64 | SaveStrategy::Silence | SaveStrategy::SkipAuxiliary;
        std::vector<PlateBBoxData> bounds(plates.size());
        for (auto& plate : plates) {
            params.plate_data_list.push_back(&plate);
            params.thumbnail_data.push_back(&plate.plate_thumbnail);
            params.id_bboxes.push_back(&bounds[plate.plate_index]);
        }
        const auto dir = bfs::path(temporary_dir()) / bfs::unique_path("save-%%%%%%%%%%%%%%%%");
        bfs::create_directories(dir);
        struct Cleanup
        {
            bfs::path dir;
            ~Cleanup()
            {
                boost::system::error_code ec;
                bfs::remove_all(dir, ec);
            }
        } cleanup{dir};
        params.path = (dir / "project.3mf").string();
        if (!store_bbs_3mf(params))
            return HttpResponse::error(500, "save_failed", "Cannot save the project.");
        boost::nowide::ifstream file(params.path, std::ios::binary);
        std::string bytes((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
        if (bytes.empty() || file.bad())
            return HttpResponse::error(500, "save_failed", "Cannot read the saved project.");
        return HttpResponse{200,
                            "model/3mf",
                            std::move(bytes),
                            {{"Content-Disposition", "attachment; filename=project.3mf"}, {"Cache-Control", "no-store"}}};
    });

    server.route("GET", "/api/v1/projects", [this](const HttpRequest&) { return HttpResponse::json(200, list().dump()); });

    server.route("POST", "/api/v1/projects", [this, scene_response](const HttpRequest& req) {
        std::string name;
        if (!req.body.empty()) {
            const json body = json::parse(req.body, nullptr, false);
            if (!body.is_object() || (body.contains("name") && !body["name"].is_string()))
                return HttpResponse::error(400, "bad_request", "Expected {\"name\"?}.");
            name = body.value("name", std::string());
        }
        return scene_response(create(name), 201);
    });

    server.route("GET", "/api/v1/projects/{id}", [scene_response](const HttpRequest& req) { return scene_response(req.params.at("id")); });

    server.route("DELETE", "/api/v1/projects/{id}", [this](const HttpRequest& req) {
        if (!remove(req.params.at("id")))
            return HttpResponse::error(404, "not_found", "No project " + req.params.at("id") + ".");
        return HttpResponse{204, "application/json", {}, {}};
    });

    // The file is the request's body; ?filename= names it, and its extension its format.
    server.route("POST", "/api/v1/projects/{id}/import", [this, scene_response](const HttpRequest& req) {
        std::string filename, object_param, type_param, plate_param;
        for (const std::string& pair : [&] {
                 std::vector<std::string> parts;
                 size_t                   start = 0;
                 while (start <= req.query.size()) {
                     const size_t end = req.query.find('&', start);
                     parts.push_back(req.query.substr(start, end == std::string::npos ? std::string::npos : end - start));
                     if (end == std::string::npos)
                         break;
                     start = end + 1;
                 }
                 return parts;
             }()) {
            if (pair.rfind("filename=", 0) == 0)
                filename = percent_decode(pair.substr(9)).value_or(std::string());
            else if (pair.rfind("object=", 0) == 0)
                object_param = pair.substr(7);
            else if (pair.rfind("type=", 0) == 0)
                type_param = pair.substr(5);
            else if (pair.rfind("plate=", 0) == 0)
                plate_param = pair.substr(6);
        }
        if (filename.empty())
            return HttpResponse::error(400, "bad_request", "Name the file with ?filename=.");
        if (req.body.empty())
            return HttpResponse::error(400, "bad_request", "The request has no file.");
        std::string error;
        // Add Part / Add Modifier / … > Load...: ?object=N&type=part|negative_volume|modifier|support_blocker|support_enforcer
        std::optional<Into> into;
        if (!object_param.empty() || !type_param.empty()) {
            static const std::map<std::string, ModelVolumeType> types = {{"part", ModelVolumeType::MODEL_PART},
                                                                         {"negative_volume", ModelVolumeType::NEGATIVE_VOLUME},
                                                                         {"modifier", ModelVolumeType::PARAMETER_MODIFIER},
                                                                         {"support_blocker", ModelVolumeType::SUPPORT_BLOCKER},
                                                                         {"support_enforcer", ModelVolumeType::SUPPORT_ENFORCER}};
            const auto type = types.find(type_param);
            if (object_param.empty() || object_param.size() > 9 || object_param.find_first_not_of("0123456789") != std::string::npos ||
                type == types.end())
                return HttpResponse::error(400, "bad_request",
                                           "Load a volume with both ?object= (a number from 0) and ?type= (part, negative_volume, "
                                           "modifier, support_blocker or support_enforcer).");
            into = Into{size_t(std::stoul(object_param)), int(type->second)};
        }
        // ?plate=N (from 0): the plate the new objects go to, the first by default.
        if (!plate_param.empty() && (plate_param.size() > 6 || plate_param.find_first_not_of("0123456789") != std::string::npos))
            return HttpResponse::error(400, "bad_request", "?plate= is a plate's number, from 0.");
        const int plate = plate_param.empty() ? 0 : std::stoi(plate_param);
        if (!import_file(req.params.at("id"), filename, req.body, error, into, plate)) {
            if (!find(req.params.at("id")))
                return HttpResponse::error(404, "not_found", error);
            return HttpResponse::error(422, "import_failed", error);
        }
        return scene_response(req.params.at("id"));
    });

    server.route("POST", "/api/v1/projects/{id}/settings", [this](const HttpRequest& req) {
        try {
            return HttpResponse::json(200, settings(req.params.at("id"), json::parse(req.body)).dump());
        } catch (const std::exception& e) {
            return HttpResponse::error(422, "invalid_setting", e.what());
        }
    });

    // A plate's layer codes, all of them (CustomGCodes.hpp); the reply is the project after the change.
    server.route("PUT", "/api/v1/projects/{id}/plates/{plate}/custom_gcodes", [this, scene_response](const HttpRequest& req) {
        const std::string& text  = req.params.at("plate");
        int                plate = 0;
        if (text.empty() || text.size() > 6 || text.find_first_not_of("0123456789") != std::string::npos || (plate = std::stoi(text)) < 1)
            return HttpResponse::error(400, "bad_request", "Plates are numbered from 1.");
        std::string error;
        const auto  info = parse_custom_gcodes(json::parse(req.body, nullptr, false), error);
        if (!info)
            return HttpResponse::error(400, "bad_request", error);
        switch (set_custom_gcodes(req.params.at("id"), plate - 1, *info, error)) {
        case OpStatus::NotFound: return HttpResponse::error(404, "not_found", error);
        case OpStatus::Refused: return HttpResponse::error(422, "op_refused", error);
        case OpStatus::Ask: return HttpResponse::error(409, "op_question", error);
        case OpStatus::Changed:
        case OpStatus::Unchanged: break;
        }
        return scene_response(req.params.at("id"));
    });

    // Undo and Redo, of the project's last change or of the last one undone; the reply is the project after it.
    for (const bool redo : {false, true})
        server.route("POST", redo ? "/api/v1/projects/{id}/redo" : "/api/v1/projects/{id}/undo",
                     [this, scene_response, redo](const HttpRequest& req) {
                         std::string error;
                         if (undo(req.params.at("id"), redo, error) == OpStatus::NotFound)
                             return HttpResponse::error(404, "not_found", error);
                         return scene_response(req.params.at("id"));
                     });

    // Lay on face's faces for an object, by its index from 0.
    server.route("GET", "/api/v1/projects/{id}/objects/{object}/faces", [this](const HttpRequest& req) {
        const std::string& text = req.params.at("object");
        if (text.empty() || text.size() > 9 || text.find_first_not_of("0123456789") != std::string::npos)
            return HttpResponse::error(400, "bad_request", "Objects are numbered from 0.");
        const auto faces = flatten_faces(req.params.at("id"), std::stoul(text));
        if (!faces)
            return HttpResponse::error(404, "not_found", "No such project or object.");
        return HttpResponse::json(200, faces->dump());
    });

    // One operation on the project's objects (ProjectOps.hpp); the reply is the project after it.
    server.route("POST", "/api/v1/projects/{id}/ops", [this, scene_response](const HttpRequest& req) {
        const json  body = json::parse(req.body, nullptr, false);
        std::string error;
        const auto  op = parse_op(body, error);
        if (!op)
            return HttpResponse::error(400, "bad_request", error);
        switch (apply(req.params.at("id"), *op, error)) {
        case OpStatus::NotFound: return HttpResponse::error(404, "not_found", error);
        case OpStatus::Refused: return HttpResponse::error(422, "op_refused", error);
        case OpStatus::Ask: return HttpResponse::error(409, "op_question", error);
        case OpStatus::Changed:
        case OpStatus::Unchanged: break;
        }
        return scene_response(req.params.at("id"));
    });
}

}} // namespace Slic3r::Web
