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
#include "libslic3r/FilamentMixer.hpp"
#include "libslic3r/Format/bbs_3mf.hpp"
#include "libslic3r/Format/3mf.hpp"
#include "libslic3r/Format/DRC.hpp"
#include "libslic3r/Format/STL.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/ParameterUtils.hpp"
#include "libslic3r/Point.hpp"
#include <climits>
#include <unordered_map>
#include <algorithm>
#include <cmath>
#include "SystemFonts.hpp"
#include "libslic3r/Preset.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/TriangleMesh.hpp"
#include "libslic3r/TriangleSelector.hpp"
#include "libslic3r/libslic3r.h"
#include "libslic3r/Utils.hpp"

#include <boost/algorithm/string/predicate.hpp>
#include <boost/filesystem/operations.hpp>
#include <boost/filesystem/path.hpp>
#include <boost/log/trivial.hpp>
#include <boost/nowide/fstream.hpp>

#include <algorithm>
#include <chrono>
#include <deque>
#include <condition_variable>
#include <thread>
#include <iterator>
#include <cmath>
#include <exception>
#include <map>
#include <optional>
#include <set>
#include <stdexcept>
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

void edit_plate(const json& args, Model& model, int plates, const DynamicPrintConfig& config)
{
    const int plate = args.at("plate").get<int>();
    if (!args.contains("revision") || plate < 0 || plate >= plates)
        throw std::invalid_argument("Select an existing plate.");
    const auto layout = plate_layout(config, plates);
    const auto action = args.at("action").get<std::string>();
    if (action == "primitive") {
        const auto shape = args.at("shape").get<std::string>();
        const auto size = args.at("size").get<std::vector<double>>();
        if (!is_primitive_size(shape, size) || *std::max_element(size.begin(), size.end()) > 10000.)
            throw std::invalid_argument("Invalid primitive or dimensions.");
        BoundingBoxf bed = layout.box;
        bed.translate(layout.offset(plate));
        auto* obj = model.add_object(shape.c_str(), "", primitive_mesh(shape, size));
        obj->center_around_origin();
        auto* instance = obj->add_instance();
        const Vec2d spot = free_spot(model, *obj, bed).value_or(bed.center());
        instance->set_offset(Vec3d(spot.x(), spot.y(), 0.));
        obj->ensure_on_bed();
        instance->set_assemble_transformation(instance->get_transformation());
        return;
    }
    const bool all = args.value("all", false);
    std::vector<size_t> indices;
    for (size_t i = model.objects.size(); i-- > 0;) {
        auto& obj = *model.objects[i];
        for (size_t j = obj.instances.size(); j-- > 0;) {
            if (!all && plate_of(*obj.instances[j], layout) != plate)
                continue;
            if (action == "clear")
                obj.delete_instance(j);
            else {
                indices.push_back(i);
                break;
            }
        }
        if (action == "clear" && obj.instances.empty())
            model.delete_object(i);
    }
    if (action == "clear")
        return;
    if (action == "repair") {
        std::string error;
        for (size_t i : indices) {
            const auto& parts = model.objects[i]->volumes;
            for (size_t j = 0; j < parts.size(); ++j)
                if (parts[j]->is_model_part() &&
                    advanced_edit(AdvancedEdit{json{{"action", "repair"}, {"object", i}, {"volume", j}}},
                                  model, config, 1, error) == OpResult::Refused)
                    throw std::invalid_argument(error);
        }
        return;
    }
    const auto key = args.at("key").get<std::string>();
    if (action != "order" || (key != "Name" && key != "Filament" && key != "Height" && key != "Size"))
        throw std::invalid_argument("Unknown plate operation.");
    std::reverse(indices.begin(), indices.end());
    std::vector<ModelObject*> ordered;
    for (size_t i : indices)
        ordered.push_back(model.objects[i]);
    std::stable_sort(ordered.begin(), ordered.end(), [&](ModelObject* a, ModelObject* b) {
        if (key == "Name")
            return a->name < b->name;
        if (key == "Filament")
            return object_filament(*a) < object_filament(*b);
        const auto lhs = a->instance_bounding_box(0);
        const auto rhs = b->instance_bounding_box(0);
        return key == "Height" ? lhs.max.z() < rhs.max.z() : lhs.size().prod() < rhs.size().prod();
    });
    for (size_t i = 0; i < indices.size(); ++i)
        model.objects[indices[i]] = ordered[i];
}

} // namespace

// Saved by object order. Persistent model IDs are regenerated on 3MF import.
static constexpr const char* calibration_tag = "orca_web_calibration_v1";

static json recipe(const Calib_Params& t)
{
    return {{"mode", t.mode}, {"start", t.start}, {"end", t.end}, {"step", t.step},
            {"x0", t.freqStartX}, {"x1", t.freqEndX}, {"y0", t.freqStartY}, {"y1", t.freqEndY},
            {"model", t.test_model}, {"resize", t.nozzle_based_resize}, {"height", t.vfa_layer_height}};
}

static Calib_Params read_recipe(const json& values)
{
    Calib_Params t;
    if (values.is_array()) { // original workspace format
        values.at(0).get_to(t.mode);
        values.at(1).get_to(t.start);
        values.at(2).get_to(t.end);
        values.at(3).get_to(t.step);
        t.nozzle_based_resize = false;
        return t;
    }
    values.at("mode").get_to(t.mode);
    values.at("start").get_to(t.start);
    values.at("end").get_to(t.end);
    values.at("step").get_to(t.step);
    values.at("x0").get_to(t.freqStartX);
    values.at("x1").get_to(t.freqEndX);
    values.at("y0").get_to(t.freqStartY);
    values.at("y1").get_to(t.freqEndY);
    values.at("model").get_to(t.test_model);
    values.at("resize").get_to(t.nozzle_based_resize);
    values.at("height").get_to(t.vfa_layer_height);
    if (t.test_model)
        t.shaper_type = "Default";
    return t;
}

// Cluster vertices for display only. Do not change the mesh, facet IDs or
// bounds used by painting, measurements, slicing or project exports.
static indexed_triangle_set display_mesh(const TriangleMesh& mesh, int cells)
{
    indexed_triangle_set result;
    const auto box = mesh.bounding_box();
    const auto scale = float(cells) / std::max(0.00001f, float(box.size().maxCoeff()));
    std::unordered_map<uint32_t, int> buckets;
    std::vector<int> indices;
    indices.reserve(mesh.its.vertices.size());
    for (const auto& v : mesh.its.vertices) {
        const auto key = ((v - box.min.cast<float>()) * scale).cast<int>().eval();
        const auto [it, fresh] = buckets.emplace(key.x() + 256 * key.y() + 65536 * key.z(), int(result.vertices.size()));
        if (fresh)
            result.vertices.push_back(v);
        indices.push_back(it->second);
    }
    for (const auto& face : mesh.its.indices) {
        const int a = indices[face.x()], b = indices[face.y()], c = indices[face.z()];
        if (a != b && b != c && c != a)
            result.indices.emplace_back(a,b,c);
    }
    return result;
}

struct MeshReference {
    std::shared_ptr<const TriangleMesh> original;
    std::string hash, draft, display;
    void release(BlobStore& blobs) const
    {
        blobs.release(hash);
        if (!draft.empty()) blobs.release(draft);
        if (!display.empty()) blobs.release(display);
    }
};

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
    json presets = nullptr;
};

// The desktop keeps undo steps up to a memory limit; here a number of them.
constexpr size_t MAX_UNDO_STEPS = 50;

struct ProjectService::Project
{
    std::string id;
    std::string name;
    uint64_t    revision       = 1;
    uint64_t    saved_revision = 0;
    uint64_t    saved_presets = 0;
    int64_t     saved_at = 0;
    bool        save_failed = false;
    uint64_t    model_revision = 1; // changed by all but the layer codes
    int         plates         = 1;
    Model       model;
    std::map<int, std::pair<uint64_t, std::string>> images; // preset generation and bottom-up RGBA
    std::map<int, ModelConfig> plate_settings;
    Towers towers;
    std::map<int, std::string> plate_names; // PartPlate::m_name, of the plates that have one
    std::set<int>              locked_plates; // PartPlate::m_locked
    // The mesh blob of each mesh the model holds, by mesh; holding the mesh keeps its address unique.
    std::map<const TriangleMesh*, MeshReference> meshes;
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
{
    m_presets.on_edit = [this](const std::string& id, json previous) {
        if (auto project = find(id)) {
            std::lock_guard lock(project->mutex);
            auto before = project->snapshot("Change presets");
            before.presets = std::move(previous);
            project->push_undo(std::move(before));
            changed(*project, false);
        }
    };
}

ProjectService::~ProjectService()
{
    m_presets.on_edit = {};
    if (m_writer.joinable()) {
        {
            std::lock_guard lock(m_mutex);
            m_stopping = true;
        }
        m_wake.notify_one();
        m_writer.join();
    }
    for (auto& [id, project] : m_projects)
        for (auto& [mesh, entry] : project->meshes)
            entry.release(m_blobs);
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
        m_presets.track(project->id);
        m_projects.emplace(project->id, project);
    }
    if (m_events != nullptr)
        m_events->publish("project.changed", {{"id", project->id}, {"revision", project->revision}});
    return project->id;
}

bool ProjectService::remove(const std::string& id)
{
    std::lock_guard storage(m_storage_mutex);
    std::shared_ptr<Project> project;
    {
        std::lock_guard lock(m_mutex);
        const auto      it = m_projects.find(id);
        if (it == m_projects.end())
            return false;
        project = it->second;
        if (!m_directory.empty()) {
            bfs::remove(bfs::path(m_directory) / (id + ".workspace"));
            boost::system::error_code ec;
            bfs::remove_all(bfs::path(m_directory) / "slices" / id, ec);
        }
        m_projects.erase(it);
        m_presets.forget(id);
    }
    {
        std::lock_guard lock(project->mutex);
        for (auto& [mesh, entry] : project->meshes)
            entry.release(m_blobs);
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
        out.push_back({{"id", project->id}, {"name", project->name}, {"revision", project->revision},
                       {"saved_at", project->saved_at}, {"save_failed", project->save_failed},
                       {"saved", project->saved_revision == project->revision &&
                                 project->saved_presets == m_presets.generation(project->id)}});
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
    auto config = m_presets.project_config(id);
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
    std::map<const TriangleMesh*, MeshReference> meshes;
    for (const ModelObject* object : project.model.objects)
        for (const ModelVolume* volume : object->volumes) {
            std::shared_ptr<const TriangleMesh> mesh = volume->mesh_ptr();
            if (!mesh || meshes.count(mesh.get()))
                continue;
            if (auto it = project.meshes.find(mesh.get()); it != project.meshes.end()) {
                meshes.emplace(*it);
                project.meshes.erase(it);
            } else {
                auto store = [&](const indexed_triangle_set& its) {
                    return m_blobs.add(encode_mesh(its), "application/octet-stream");
                };
                MeshReference ref{mesh, store(mesh->its), {}, {}};
                if (mesh->facets_count() > 150000) {
                    auto draft = display_mesh(*mesh, 40);
                    if (draft.indices.size() >= 4 && draft.indices.size() < mesh->facets_count() / 2)
                        ref.draft = store(draft);
                    auto detail = display_mesh(*mesh, 144);
                    if (detail.indices.size() >= 4 && detail.indices.size() < mesh->facets_count() * 3 / 4)
                        ref.display = store(detail);
                }
                meshes.emplace(mesh.get(), std::move(ref));
            }
        }
    for (auto& [mesh, entry] : project.meshes)
        entry.release(m_blobs);
    project.meshes = std::move(meshes);
    if (m_events != nullptr)
        m_events->publish("project.changed", {{"id", project.id}, {"revision", project.revision}});
}

std::optional<json> ProjectService::scene(const std::string& id) const
{
    const auto project = find(id);
    if (!project)
        return std::nullopt;
    const auto surfaces = m_presets.project_surfaces(id);
    const DynamicPrintConfig config = m_presets.project_config(id);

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
                               {"mesh", mesh == project->meshes.end() ? std::string() : mesh->second.hash},
                               {"transform", matrix(v->get_matrix())},
                               {"painting", painting(*v)},
                               {"extruder", v->extruder_id()},
                               // the object list's filament: the volume's own, or 0 for the object's
                               {"filament", v->config.has("extruder") ? v->config.extruder() : 0},
                               // ObjectList::is_splittable(false) with the part selected: Split to parts applies
                               {"splittable", v->is_splittable()}});
            if (mesh != project->meshes.end()) {
                if (!mesh->second.draft.empty()) volumes.back()["draft_mesh"] = mesh->second.draft;
                if (!mesh->second.display.empty()) volumes.back()["display_mesh"] = mesh->second.display;
            }
            if (v->text_configuration && v->emboss_shape) {
                const auto& text = *v->text_configuration;
                const auto& projection = v->emboss_shape->projection;
                volumes.back()["lettering"] = {{"content", text.text}, {"font", text.style.name}, {"size", text.style.prop.size_in_mm},
                                               {"depth", projection.depth - 0.05}, {"surface", projection.use_surface}};
            }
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
        auto bed = config.has("curr_bed_type") ? config.opt_enum<BedType>("curr_bed_type") : btDefault;
        std::string unsupported;
        if (settings != project->plate_settings.end() && settings->second.get().has("curr_bed_type")) {
            auto override_type = settings->second.get().opt_enum<BedType>("curr_bed_type");
            if (override_type != btDefault) {
                const auto surface = settings->second.get().opt_serialize("curr_bed_type");
                if (std::find(surfaces.begin(), surfaces.end(), surface) == surfaces.end())
                    unsupported = surface;
                else
                    bed = override_type;
            }
        }
        plates.push_back({{"index", i}, {"bed_type", bed_type_to_gcode_string(bed)}, {"unsupported_surface", unsupported},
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

namespace {
// Both the preview and import readers need a path with the original extension.
struct ModelUpload
{
    bfs::path dir = bfs::path(temporary_dir()) / bfs::unique_path("import-%%%%%%%%%%%%%%%%");

    bfs::path write(const std::string& filename, const std::string& bytes)
    {
        bfs::create_directories(dir);
        const auto path = dir / bfs::path(filename).filename();
        boost::nowide::ofstream out(path.string(), std::ios::binary);
        out.write(bytes.data(), std::streamsize(bytes.size()));
        return out.flush() ? path : bfs::path{};
    }

    ~ModelUpload()
    {
        boost::system::error_code ec;
        bfs::remove_all(dir, ec);
    }
};

HttpResponse preview_model(const HttpRequest& req)
{
    static const std::set<std::string> formats{"3mf", "stl", "obj", "step", "stp", "amf", "drc", "ply", "svg"};
    const auto& format = req.params.at("format");
    if (!formats.count(format) || req.body.empty())
        return HttpResponse::error(400, "bad_request", "Expected a supported model.");
    if (req.body.size() > 64 * 1024 * 1024)
        return HttpResponse::error(413, "too_large", "Model exceeds the preview limit.");
    try {
        ModelUpload upload;
        const auto path = upload.write("preview." + format, req.body);
        if (path.empty())
            return HttpResponse::error(500, "io", "Cannot write the uploaded model.");
        DynamicPrintConfig file;
        ConfigSubstitutionContext substitutions(ForwardCompatibilitySubstitutionRule::EnableSilent);
        auto model = Model::read_from_file(path.string(), &file, &substitutions, LoadStrategy::LoadModel | LoadStrategy::AddDefaultInstances);
        size_t remaining = 1500000;
        for (const auto* object : model.objects)
            for (const auto* volume : object->volumes) {
                const size_t faces = volume->mesh().facets_count();
                if (faces && object->instances.size() > remaining / faces)
                    return HttpResponse::error(413, "too_large", "Model exceeds the preview limit.");
                remaining -= faces * object->instances.size();
            }
        const auto mesh = model.mesh();
        if (!mesh.empty()) {
            const auto bytes = encode_mesh(mesh.its);
            return HttpResponse{200, "application/octet-stream", std::string(bytes.begin(), bytes.end()), {}};
        }
    } catch (const std::exception&) {
        // A preview failure should leave the normal import path available.
    }
    return HttpResponse::error(422, "invalid_model", "Cannot preview this model.");
}
} // namespace

bool ProjectService::import_file(const std::string& id, const std::string& filename, const std::string& bytes, std::string& error,
                                 std::optional<Into> into, int plate, bool restoring, const std::string& settings)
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

    ModelUpload upload;
    const auto path = upload.write(filename, bytes);
    if (path.empty()) {
        error = "Cannot write the uploaded model.";
        return false;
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
    DynamicPrintConfig file_config;
    try {
        ConfigSubstitutionContext  substitutions(ForwardCompatibilitySubstitutionRule::EnableSilent);
        // ObjectList::load_modifier() reads the model alone, without instances.
        auto strategy = into && into->replace_id.empty() ? LoadStrategy::LoadModel : LoadStrategy::LoadModel | LoadStrategy::AddDefaultInstances;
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

    const DynamicPrintConfig config = m_presets.project_config(id);
    std::unique_lock         lock(project->mutex);
    if (into) {
        if (into->object >= project->model.objects.size()) {
            error = "There is no object " + std::to_string(into->object) + ".";
            return false;
        }
        if (!into->replace_id.empty()) {
            auto& obj = *project->model.objects[into->object];
            for (auto* part : obj.volumes) {
                if (!part->is_model_part() || std::to_string(part->id().id) != into->replace_id)
                    continue;
                auto before = project->snapshot("Replace model");
                try {
                    auto mesh = loaded.mesh();
                    mesh.translate((part->mesh().center() - mesh.center()).cast<float>());
                    replace_part_mesh(obj, *part, std::move(mesh));
                    part->name = bfs::path(filename).filename().string();
                    if (obj.volumes.size() == 1)
                        obj.name = part->name;
                } catch (const std::exception& e) {
                    project->restore(before);
                    error = e.what();
                    return false;
                }
                project->push_undo(std::move(before));
                changed(*project);
                return true;
            }
            error = "The target part changed. Select the files again.";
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
    const bool keep_layout = is_project_file(filename) && settings != "geometry" &&
                             project->model.objects.empty() && project->plates == 1;
    auto before = project->snapshot("Load File");
    Towers incoming;
    if (keep_layout && !restoring) {
        before.presets = m_presets.workspace(id);
        try {
            const bool complete = settings == "project";
            if (complete && loaded.model_info && loaded.model_info->metadata_items.count(calibration_tag)) {
                const auto entries = json::parse(loaded.model_info->metadata_items.at(calibration_tag));
                for (const auto& [key, values] : entries.items()) {
                    auto index = std::stoul(key);
                    if (index >= loaded.objects.size() || !values.is_object())
                        throw std::invalid_argument("Invalid calibration object.");
                    auto t = read_recipe(values);
                    if ((t.mode != CalibMode::Calib_PA_Tower && (t.mode < CalibMode::Calib_Temp_Tower || t.mode > CalibMode::Calib_Cornering)) ||
                        t.step < 0.000001 || t.start < 0 || t.end < 0 || t.start > 1000 || t.end > 1000 ||
                        t.test_model < 0 || t.test_model > 2 || t.vfa_layer_height < 0 || t.vfa_layer_height > 5 ||
                        (t.nozzle_based_resize && t.vfa_layer_height == 0) ||
                        (t.mode == CalibMode::Calib_Temp_Tower && t.step != 5))
                        throw std::invalid_argument("Invalid calibration recipe.");
                    validate_tower(t, file_config);
                    incoming[index] = t;
                }
            }
            m_presets.import_project_settings(id, file_config, complete);
        } catch (const std::exception& e) {
            error = e.what();
            return false;
        }
    }
    project->push_undo(std::move(before));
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
        if (auto it = incoming.find(project->model.objects.size() - 1); it != incoming.end())
            project->towers[added->id().id] = it->second;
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
    lock.unlock();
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
    const DynamicPrintConfig config = m_presets.project_config(id);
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
    const auto* edit = std::get_if<AdvancedEdit>(&op);
    if (const auto* calibration = std::get_if<Calibrate>(&op); calibration || (edit && edit->args.at("op") == "plate.edit")) {
        try {
            if (edit)
                edit_plate(edit->args, project->model, plates, config);
            else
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
    if (const auto* clone = std::get_if<CloneObjects>(&op)) {
        size_t next = before.model.objects.size();
        for (auto index : clone->objects) {
            const auto* src = before.model.objects.at(index);
            if (src->instances.empty()) continue;
            for (int i = 0; i < clone->count; ++i, ++next)
                if (auto it = before.towers.find(src->id().id); it != before.towers.end())
                    project->towers[project->model.objects.at(next)->id().id] = it->second;
        }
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
    auto opposite = project->snapshot(from.back().name);
    if (!from.back().presets.is_null()) {
        opposite.presets = m_presets.workspace(id);
        try {
            m_presets.restore_workspace(id, from.back().presets);
        } catch (const std::exception& e) {
            error = e.what();
            return OpStatus::Refused;
        }
    }
    Snapshot step = std::move(from.back());
    from.pop_back();
    // The state left is where the opposite step returns to, under the same name.
    to.push_back(std::move(opposite));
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
    const auto surfaces = m_presets.project_surfaces(id);
    const DynamicPrintConfig config = m_presets.project_config(id);
    std::lock_guard          lock(project->mutex);
    const PlateLayout        layout = plate_layout(config, project->plates);
    if (plate < 0 || plate >= layout.count) {
        error = "No plate " + std::to_string(plate + 1) + ".";
        return false;
    }
    if (overrides) {
        const auto it = project->plate_settings.find(plate);
        *overrides = it == project->plate_settings.end() ? DynamicPrintConfig() : it->second.get();
        if (overrides->has("curr_bed_type")) {
            const auto surface = overrides->opt_serialize("curr_bed_type");
            if (overrides->opt_enum<BedType>("curr_bed_type") == btDefault ||
                std::find(surfaces.begin(), surfaces.end(), surface) == surfaces.end())
                overrides->erase("curr_bed_type");
        }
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
    if (revision != project->revision || it == project->images.end() || it->second.first != m_presets.generation(project->id))
        return {};
    return it->second.second;
}

HttpResponse ProjectService::archive(const std::string& id)
{
    const auto project = find(id);
    if (!project)
        return HttpResponse::error(404, "not_found", "No project.");
    std::string printer;
    auto config = m_presets.project_config(project->id, &printer);
    Model model;
    std::vector<PlateData> plates;
    {
        std::lock_guard lock(project->mutex);
        if (project->model.objects.empty())
            return HttpResponse::error(422, "empty_project", "Nothing to save.");
        model             = project->model;
        json recipes = json::object();
        for (size_t i = 0; i < project->model.objects.size(); ++i)
            if (auto it = project->towers.find(project->model.objects[i]->id().id); it != project->towers.end())
                recipes[std::to_string(i)] = recipe(it->second);
        if (!recipes.empty()) {
            model.model_info = model.model_info ? std::make_shared<ModelInfo>(*model.model_info) : std::make_shared<ModelInfo>();
            model.model_info->metadata_items[calibration_tag] = recipes.dump();
        }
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
            if (auto image = project->images.find(i); image != project->images.end() && image->second.first == m_presets.generation(project->id)) {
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
}

// The first line holds tab metadata and preset edits. The rest is the same editable
// archive as Save Project. Replace both together so a failed write keeps the last copy.
bool ProjectService::checkpoint(const std::string& id)
{
    std::lock_guard storage(m_storage_mutex);
    const auto p = find(id);
    if (!p || m_directory.empty())
        return false;
    const auto path = bfs::path(m_directory) / (id + ".workspace");
    const auto tmp = bfs::path(path.string() + ".tmp");
    try {
        const auto version = m_presets.generation(id);
        uint64_t revision;
        bool empty;
        json meta;
        {
            std::lock_guard lock(p->mutex);
            revision = p->revision;
            if (p->saved_revision == revision && p->saved_presets == version)
                return true;
            empty = p->model.objects.empty();
            meta = {{"name", p->name}, {"revision", revision}, {"plates", p->plates},
                    {"names", p->plate_names}, {"locked", p->locked_plates}, {"empty", empty}};
            for (const auto& [plate, info] : p->model.plates_custom_gcodes)
                meta["codes"][std::to_string(plate)] = custom_gcodes_json(info);
            for (const auto& [plate, settings] : p->plate_settings)
                for (const auto& key : settings.get().keys())
                    meta["settings"][std::to_string(plate)][key] = settings.get().opt_serialize(key);
            for (size_t i = 0; i < p->model.objects.size(); ++i) {
                auto it = p->towers.find(p->model.objects[i]->id().id);
                if (it != p->towers.end()) {
                    const auto& t = it->second;
                    meta["towers"][std::to_string(i)] = recipe(t);
                }
            }
        }
        meta["presets"] = m_presets.workspace(id);
        const auto now = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
        meta["saved_at"] = now;
        boost::nowide::ofstream file(tmp.string(), std::ios::binary);
        file << meta.dump() << '\n';
        if (!empty) {
            auto result = archive(id);
            if (result.status != 200)
                throw std::runtime_error("3MF export failed");
            file.write(result.body.data(), result.body.size());
        }
        file.close();
        if (!file)
            throw std::runtime_error("Workspace write failed");
        std::lock_guard lock(p->mutex);
        if (revision != p->revision || version != m_presets.generation(id)) {
            bfs::remove(tmp);
            return false;
        }
        bfs::rename(tmp, path);
        p->saved_revision = revision;
        p->saved_presets = version;
        p->saved_at = now;
        p->save_failed = false;
        return true;
    } catch (const std::exception& e) {
        BOOST_LOG_TRIVIAL(error) << "Cannot save project " << id << ": " << e.what();
        std::lock_guard lock(p->mutex);
        p->save_failed = true;
        return false;
    }
}

void ProjectService::restore_file(const std::string& id)
{
    boost::nowide::ifstream file((bfs::path(m_directory) / (id + ".workspace")).string(), std::ios::binary);
    std::string header;
    std::getline(file, header);
    auto meta = json::parse(header);
    auto p = std::make_shared<Project>();
    p->id = id;
    m_projects.emplace(id, p);
    m_presets.track(id, {}, meta.at("presets"));
    std::string error;
    if (!meta.at("empty").get<bool>()) {
        std::string bytes((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
        if (!import_file(id, "project.3mf", bytes, error, std::nullopt, 0, true))
            throw std::runtime_error(error);
    }
    p->name = meta.at("name").get<std::string>();
    p->revision = p->saved_revision = meta.at("revision").get<uint64_t>();
    p->saved_presets = m_presets.generation(id);
    p->saved_at = meta.at("saved_at").get<int64_t>();
    p->plates = meta.at("plates").get<int>();
    meta.at("names").get_to(p->plate_names);
    meta.at("locked").get_to(p->locked_plates);
    p->undo.clear();
    for (const auto& [key, value] : meta["codes"].items()) {
        const auto codes = parse_custom_gcodes(value, error);
        if (!codes)
            throw std::runtime_error(error);
        p->model.plates_custom_gcodes[std::stoi(key)] = *codes;
    }
    for (const auto& [key, values] : meta["settings"].items()) {
        DynamicPrintConfig config;
        ConfigSubstitutionContext substitutions(ForwardCompatibilitySubstitutionRule::EnableSystemSilent);
        for (const auto& [option, value] : values.items())
            config.set_deserialize(option, value.get<std::string>(), substitutions);
        p->plate_settings[std::stoi(key)].assign_config(config);
    }
    for (const auto& [key, values] : meta["towers"].items()) {
        auto& t = p->towers[p->model.objects.at(std::stoul(key))->id().id];
        t = read_recipe(values);
    }
}

void ProjectService::enable_storage(const std::string& directory)
{
    m_directory = directory;
    bfs::create_directories(directory);
    for (const auto& entry : bfs::directory_iterator(directory)) {
        auto id = entry.path().stem().string();
        if (entry.path().extension() != ".workspace" || id.empty() || id.size() > 18 ||
            id.find_first_not_of("0123456789") != std::string::npos)
            continue;
        m_next = std::max<uint64_t>(m_next, std::stoull(id) + 1);
        try {
            restore_file(id);
        } catch (const std::exception& e) {
            BOOST_LOG_TRIVIAL(error) << "Cannot reopen project " << id << ": " << e.what();
            m_projects.erase(id);
            m_presets.forget(id);
        }
    }
    m_writer = std::thread([this] {
        for (;;) {
            std::unique_lock lock(m_mutex);
            m_wake.wait_for(lock, std::chrono::seconds(2), [this] { return m_stopping; });
            const bool stop = m_stopping;
            std::vector<std::string> ids;
            for (const auto& [id, project] : m_projects)
                ids.push_back(id);
            lock.unlock();
            for (const auto& id : ids)
                checkpoint(id);
            if (stop)
                return;
        }
    });
}

void ProjectService::add_routes(HttpServer& server)
{
    auto scene_response = [this](const std::string& id, unsigned status = 200) {
        const auto s = scene(id);
        return s ? HttpResponse::json(status, s->dump()) : HttpResponse::error(404, "not_found", "No project " + id + ".");
    };

    // Keep bounded, immutable model snapshots. Browser tabs use separate random keys.
    // The source can be edited, closed or undone without invalidating the copied meshes.
    struct Clip {
        std::string key;
        std::shared_ptr<const Model> model;
        int volume;
        Towers recipes;
    };
    struct Clipboard {
        std::mutex mutex;
        std::deque<Clip> entries;
    };
    server.route("POST", "/api/v1/projects/{id}/clipboard",
        [this, scene_response, clips = std::make_shared<Clipboard>()](const HttpRequest& req) {
        const auto id = req.params.at("id");
        auto project = find(id);
        if (!project)
            return HttpResponse::error(404, "not_found", "No project.");
        auto body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("key") || !body.at("key").is_string())
            return HttpResponse::error(400, "bad_request", "Expected a clipboard key.");
        const auto key = body.at("key").get<std::string>();
        const auto action = body.value("action", json());
        if (key.size() != 32 || key.find_first_not_of("0123456789abcdef") != std::string::npos ||
            (action != "copy" && action != "cut" && action != "paste"))
            return HttpResponse::error(400, "bad_request", "Invalid clipboard request.");
        const auto config = m_presets.project_config(id);
        std::string error;
        {
            std::lock_guard lock(project->mutex);
            if (body.value("revision", json()) != project->revision)
                return HttpResponse::error(409, "stale", "The project changed. Select the objects again.");
            if (action == "paste") {
                Clip clip{};
                {
                    std::lock_guard guard(clips->mutex);
                    for (const auto& entry : clips->entries)
                        if (entry.key == key) clip = entry;
                }
                if (!clip.model)
                    return HttpResponse::error(409, "expired", "The clipboard expired. Copy the objects again.");
                const auto plate = body.value("plate", json());
                if (!plate.is_number_integer() || plate < 0 || plate >= project->plates ||
                    project->locked_plates.count(plate.get<int>()))
                    return HttpResponse::error(422, "invalid_plate", "Choose an unlocked plate.");
                auto before = project->snapshot("Paste");
                try {
                    if (clip.volume >= 0) {
                        const auto target = body.value("target", json());
                        if (!target.is_number_integer() || target < 0 || target >= project->model.objects.size())
                            return HttpResponse::error(422, "op_refused", "Choose one destination object.");
                        auto& dst = *project->model.objects[target.get<size_t>()];
                        const auto& src = *clip.model->objects.front();
                        const auto& part = *src.volumes[clip.volume];
                        const auto layout = plate_layout(config, project->plates);
                        if (dst.instances.empty() || dst.is_cut() ||
                            plate_of(dst.instance_bounding_box(0), layout) != plate.get<int>())
                            return HttpResponse::error(422, "op_refused", "Choose a plain object on the active plate.");
                        if (part.extruder_id() > int(filament_count(config)))
                            return HttpResponse::error(422, "op_refused", "Add the missing filament before pasting.");
                        // Keep size and orientation relative to the source instance, including mirrored parts.
                        const auto from = src.instances.front()->get_transformation().get_matrix_no_offset();
                        const auto to = dst.instances.front()->get_transformation().get_matrix_no_offset();
                        auto* added = dst.add_volume(part);
                        added->set_new_unique_id();
                        added->set_transformation(to.inverse() * from * part.get_matrix());
                        dst.invalidate_bounding_box();
                        dst.ensure_on_bed();
                    } else if (paste_objects(*clip.model, project->model, project->plates, plate.get<int>(), config, error) != OpResult::Changed)
                        return HttpResponse::error(422, "op_refused", error);
                    if (clip.volume < 0)
                        for (const auto& [index, t] : clip.recipes)
                            project->towers[project->model.objects.at(before.model.objects.size() + index)->id().id] = t;
                } catch (const std::exception&) {
                    project->restore(before);
                    return HttpResponse::error(422, "op_refused", "Cannot paste these objects.");
                }
                project->push_undo(std::move(before));
                changed(*project);
            } else {
                body["op"] = "object.delete";
                auto op = parse_op(body, error);
                if (!op)
                    return HttpResponse::error(400, "bad_request", error);
                const auto& indices = std::get<DeleteObjects>(*op).objects;
                if (indices.back() >= project->model.objects.size())
                    return HttpResponse::error(422, "op_refused", "Invalid object selection.");
                int volume = -1;
                if (body.contains("volume")) {
                    const auto& v = body.at("volume");
                    const auto& src = *project->model.objects[indices.front()];
                    if (action != "copy" || indices.size() != 1 || src.instances.empty() || src.is_cut() ||
                        !v.is_number_integer() || v < 0 || v >= src.volumes.size())
                        return HttpResponse::error(422, "op_refused", "Choose one part to copy.");
                    volume = v.get<int>();
                }
                auto copy = std::make_shared<Model>();
                Towers recipes;
                for (auto index : indices) {
                    auto* source = project->model.objects[index];
                    if (auto it = project->towers.find(source->id().id); it != project->towers.end())
                        recipes[copy->objects.size()] = it->second;
                    copy->add_object(*source);
                }
                {
                    std::lock_guard guard(clips->mutex);
                    auto& entries = clips->entries;
                    entries.erase(std::remove_if(entries.begin(), entries.end(),
                        [&](const auto& item) { return item.key == key; }), entries.end());
                    entries.push_back({key, std::move(copy), volume, std::move(recipes)});
                    if (entries.size() > 8) entries.pop_front();
                }
                if (action == "cut") {
                    auto before = project->snapshot("Cut");
                    for (auto it = indices.rbegin(); it != indices.rend(); ++it)
                        project->model.delete_object(*it);
                    project->push_undo(std::move(before));
                    changed(*project);
                }
            }
        }
        return scene_response(id);
    });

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
        project->images[plate] = {m_presets.generation(project->id), req.body};
        return HttpResponse::json(200, "{}");
    });

    server.route("POST", "/api/v1/projects/{id}/mesh-export", [this](const HttpRequest& req) {
        const auto project = find(req.params.at("id"));
        if (!project)
            return HttpResponse::error(404, "not_found", "No project.");
        const auto body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("format") || !body["format"].is_string() ||
            !body.contains("revision") || !body["revision"].is_number_unsigned() ||
            (body.contains("object") && !body["object"].is_number_unsigned()))
            return HttpResponse::error(400, "bad_request", "Expected a mesh format and revision.");
        const auto format = body["format"].get<std::string>();
        if (format != "stl" && format != "drc" && format != "3mf")
            return HttpResponse::error(400, "bad_request", "Unknown mesh format.");

        // Bake instance transforms into independent geometry. Never copy project configuration,
        // filament assignments, private source filenames or modifier meshes to generic 3MF.
        Model geometry;
        {
            std::lock_guard lock(project->mutex);
            if (body["revision"] != project->revision)
                return HttpResponse::error(409, "stale", "Project changed.");
            for (size_t i = 0; i < project->model.objects.size(); ++i) {
                if (body.contains("object") && body["object"] != i)
                    continue;
                auto mesh = project->model.objects[i]->mesh();
                if (!mesh.empty())
                    geometry.add_object(("Object " + std::to_string(i + 1)).c_str(), "", std::move(mesh))->add_instance();
            }
        }
        if (geometry.objects.empty())
            return HttpResponse::error(422, "empty_project", "Nothing to export.");
        const auto dir = bfs::path(temporary_dir()) / bfs::unique_path("mesh-%%%%%%%%%%%%%%%%");
        bfs::create_directories(dir);
        struct Cleanup
        {
            bfs::path dir;
            ~Cleanup() { boost::system::error_code ec; bfs::remove_all(dir, ec); }
        } cleanup{dir};
        const auto filename = "model." + format;
        const auto path = (dir / filename).string();
        const bool ok = format == "stl" ? store_stl(path.c_str(), &geometry, true) :
                        format == "drc" ? store_drc(path.c_str(), &geometry, DRC_BITS_DEFAULT) :
                                          store_3mf(path.c_str(), &geometry, nullptr, false);
        if (!ok)
            return HttpResponse::error(500, "save_failed", "Cannot export geometry.");
        boost::nowide::ifstream file(path, std::ios::binary);
        std::string bytes((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
        if (bytes.empty() || file.bad())
            return HttpResponse::error(500, "save_failed", "Cannot read geometry.");
        return HttpResponse{200, "application/octet-stream", std::move(bytes),
                            {{"Content-Disposition", "attachment; filename=" + filename}, {"Cache-Control", "no-store"}}};
    });

    server.route("GET", "/api/v1/projects/{id}/project.3mf", [this](const HttpRequest& req) {
        return archive(req.params.at("id"));
    });

    server.route("PUT", "/api/v1/projects/{id}", [this, scene_response](const HttpRequest& req) {
        const auto id = req.params.at("id");
        const auto project = find(id);
        if (!project)
            return HttpResponse::error(404, "not_found", "No project.");
        const auto body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || (body.contains("name") && !body.at("name").is_string()))
            return HttpResponse::error(400, "bad_request", "Expected a project name.");
        if (body.contains("name")) {
            const auto name = body.at("name").get<std::string>();
            if (name.empty() || name.size() > 250 || name.find_first_of("\\/\r\n") != std::string::npos)
                return HttpResponse::error(400, "bad_request", "Enter a project name without path separators.");
            std::lock_guard lock(project->mutex);
            if (name != project->name) {
                project->push_undo(project->snapshot("Rename project"));
                project->name = name;
                changed(*project, false);
            }
        }
        if (!checkpoint(id))
            return HttpResponse::error(500, "save_failed", "Could not save this project. Retry or download a 3MF.");
        return scene_response(id);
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
        auto id = create(name);
        if (!req.project_id.empty())
            m_presets.track(id, req.project_id);
        return scene_response(id, 201);
    });

    server.route("GET", "/api/v1/projects/{id}", [scene_response](const HttpRequest& req) { return scene_response(req.params.at("id")); });

    server.route("DELETE", "/api/v1/projects/{id}", [this](const HttpRequest& req) {
        if (!remove(req.params.at("id")))
            return HttpResponse::error(404, "not_found", "No project " + req.params.at("id") + ".");
        return HttpResponse{204, "application/json", {}, {}};
    });

    // The file is the request's body; ?filename= names it, and its extension its format.
    server.route("GET", "/api/v1/fonts", [](const HttpRequest&) {
        auto names = json::array();
        for (const auto& [name, path] : system_fonts())
            names.push_back(name);
        return HttpResponse::json(200, names.dump());
    });
    server.route("POST", "/api/v1/model-preview/{format}", preview_model);

    server.route("POST", "/api/v1/projects/{id}/import", [this, scene_response](const HttpRequest& req) {
        std::string filename, object_param, type_param, plate_param, replace_id, settings;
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
            else if (pair.rfind("settings=", 0) == 0)
                settings = pair.substr(9);
            else if (pair.rfind("object=", 0) == 0)
                object_param = pair.substr(7);
            else if (pair.rfind("replace=", 0) == 0)
                replace_id = pair.substr(8);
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
        if (!object_param.empty() || !type_param.empty() || !replace_id.empty()) {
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
            into = Into{size_t(std::stoul(object_param)), int(type->second), replace_id};
        }
        // ?plate=N (from 0): the plate the new objects go to, the first by default.
        if (!plate_param.empty() && (plate_param.size() > 6 || plate_param.find_first_not_of("0123456789") != std::string::npos))
            return HttpResponse::error(400, "bad_request", "?plate= is a plate's number, from 0.");
        const int plate = plate_param.empty() ? 0 : std::stoi(plate_param);
        if (!import_file(req.params.at("id"), filename, req.body, error, into, plate, false, settings)) {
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

    // A scratch object gives exactly the same texture as Apply without modifying the project or undo stack.
    server.route("POST", "/api/v1/projects/{id}/texture-preview", [this](const HttpRequest& req) {
        auto body = json::parse(req.body, nullptr, false);
        const auto project = find(req.params.at("id"));
        if (!project || !body.is_object() || body["action"] != "displace" || !body["object"].is_number_unsigned() ||
            !body["volume"].is_number_unsigned())
            return HttpResponse::error(400, "bad_request", "Select a part to preview.");
        Model scratch;
        {
            std::lock_guard lock(project->mutex);
            const auto object = body["object"].get<size_t>();
            if (body["revision"] != project->revision || object >= project->model.objects.size())
                return HttpResponse::error(409, "revision", "The model changed. Reopen the texture tool.");
            scratch.add_object(*project->model.objects[object]);
        }
        body["object"] = 0;
        std::string error;
        if (advanced_edit(AdvancedEdit{body}, scratch, DynamicPrintConfig{}, 1, error) != OpResult::Changed)
            return HttpResponse::error(422, "op_refused", error);
        const auto bytes = encode_mesh(scratch.objects.front()->volumes.at(body["volume"].get<size_t>())->mesh().its);
        return HttpResponse{200, "application/octet-stream", std::string(bytes.begin(), bytes.end()), {}};
    });

    server.route("POST", "/api/v1/projects/{id}/remove-filament", [this](const HttpRequest& req) {
        const auto project = find(req.params.at("id"));
        if (!project)
            return HttpResponse::error(404, "not_found", "No project.");
        const auto body = json::parse(req.body, nullptr, false);
        if (!body.is_object() || !body.contains("slot") || !body["slot"].is_number_integer() ||
            !body.contains("replacement") || !body["replacement"].is_number_integer() ||
            body["slot"] < 2 || body["slot"] > MAXIMUM_EXTRUDER_NUMBER ||
            body["replacement"] < 1 || body["replacement"] >= body["slot"])
            return HttpResponse::error(400, "invalid_filament", "Choose a remaining filament.");
        const int slot = body["slot"].get<int>();
        const int replacement = body["replacement"].get<int>();
        std::lock_guard lock(project->mutex);
        if (!body.contains("revision") || body["revision"] != project->revision)
            return HttpResponse::error(409, "stale", "The project changed. Try removing the filament again.");

        auto before = project->snapshot("Remove filament");
        json state;
        try {
            state = m_presets.remove_last_filament(project->id, slot, replacement, before.presets);
        } catch (const std::exception& e) {
            return HttpResponse::error(422, "invalid_filament", e.what());
        }
        const std::map<int, int> slots{{slot - 1, replacement - 1}};
        // Painting supports fewer slots than the project palette.
        if (slot <= int(EnforcerBlockerType::ExtruderMax))
            remap_model_filament_slots(project->model, slots);
        else
            remap_model_filament_configs(project->model, slots, true);
        for (auto& [plate, config] : project->plate_settings)
            remap_feature_filaments(config, slots);
        project->push_undo(std::move(before));
        changed(*project);
        return HttpResponse::json(200, state.dump());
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
