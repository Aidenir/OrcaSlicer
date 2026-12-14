#include "ProjectService.hpp"

#include "BlobStore.hpp"
#include "MeshBlob.hpp"
#include "PlateGrid.hpp"
#include "events/EventBus.hpp"
#include "http/HttpServer.hpp"
#include "http/StaticFiles.hpp"
#include "presets/PresetService.hpp"

#include "libslic3r/Arrange.hpp"
#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/BuildVolume.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/Format/bbs_3mf.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/ModelArrange.hpp"
#include "libslic3r/Point.hpp"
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
#include <cmath>
#include <exception>
#include <string>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {

using nlohmann::json;
namespace bfs = boost::filesystem;

namespace {

constexpr double EPS = 1e-3;

// The selected printer's plate: its printable area, and where the plates of a project lie.
struct PlateLayout
{
    std::vector<Vec2d> area; // the printable area of the first plate (mm)
    BoundingBoxf       box;  // its bounding box
    double             height = 0.;
    int                count  = 1; // plates
    int                cols   = 1;

    double width() const { return box.size().x(); }
    double depth() const { return box.size().y(); }
    // The offset of plate `index` from the first.
    Vec2d offset(int index) const { return compute_shape_position(index, cols, width(), depth()); }
};

PlateLayout plate_layout(const DynamicPrintConfig& config, int count)
{
    PlateLayout layout;
    if (const auto* area = config.option<ConfigOptionPoints>("printable_area"); area != nullptr)
        layout.area = area->values;
    if (layout.area.size() < 3)
        layout.area = {{0., 0.}, {200., 0.}, {200., 200.}, {0., 200.}};
    layout.box    = BoundingBoxf(layout.area);
    layout.height = config.opt_float("printable_height");
    layout.count  = std::max(1, count);
    layout.cols   = compute_colum_count(layout.count);
    return layout;
}

// The plate whose area the centre of `box` lies over, or -1.
int plate_of(const BoundingBoxf3& box, const PlateLayout& layout)
{
    const Vec2d centre = to_2d(box.center());
    for (int i = 0; i < layout.count; ++i) {
        const Vec2d min = layout.box.min + layout.offset(i), max = layout.box.max + layout.offset(i);
        if (centre.x() >= min.x() - EPS && centre.x() <= max.x() + EPS && centre.y() >= min.y() - EPS && centre.y() <= max.y() + EPS)
            return i;
    }
    return -1;
}

// Whether `box` lies within plate `plate`'s printable box.
bool fits(const BoundingBoxf3& box, const PlateLayout& layout, int plate)
{
    const Vec2d  offset = layout.offset(plate);
    const double eps    = BuildVolume::SceneEpsilon;
    return box.min.x() >= layout.box.min.x() + offset.x() - eps && box.max.x() <= layout.box.max.x() + offset.x() + eps &&
           box.min.y() >= layout.box.min.y() + offset.y() - eps && box.max.y() <= layout.box.max.y() + offset.y() + eps &&
           box.min.z() >= -eps && box.max.z() <= layout.height + eps;
}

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

// Arranges every instance on the plates of `layout`, as many as they need, as the desktop's "Arrange all
// objects" does; returns the number of plates.
int arrange_model(Model& model, const DynamicPrintConfig& config, const PlateLayout& layout)
{
    ModelInstancePtrs          instances;
    arrangement::ArrangePolygons items = get_arrange_polys(model, instances);
    arrangement::ArrangePolygons fixed;
    if (items.empty())
        return 1;

    arrangement::ArrangeParams params; // as init_arrange_params() of the desktop's ArrangeJob, with its default settings
    params.printable_height        = float(layout.height);
    params.clearance_height_to_rod = float(config.opt_float("extruder_clearance_height_to_rod"));
    params.clearance_height_to_lid = float(config.opt_float("extruder_clearance_height_to_lid"));
    params.clearance_radius        = float(config.opt_float("extruder_clearance_radius"));
    params.nozzle_height           = float(config.opt_float("nozzle_height"));
    if (const auto* pos = config.option<ConfigOptionPoint>("best_object_pos"); pos != nullptr)
        params.align_center = pos->value;
    params.progressind = [](unsigned, std::string) {};

    // Items too tall for the printer are left where they are (ArrangeJob::check_unprintable()).
    std::vector<size_t> unprintable;
    for (size_t i = 0; i < items.size(); ++i)
        if (items[i].poly.area() < 0.001 || items[i].height > params.printable_height + BuildVolume::SceneEpsilon)
            unprintable.push_back(i);
    arrangement::ArrangePolygons selected;
    std::vector<size_t>          selected_index;
    for (size_t i = 0; i < items.size(); ++i)
        if (std::find(unprintable.begin(), unprintable.end(), i) == unprintable.end()) {
            selected.push_back(items[i]);
            selected_index.push_back(i);
        }

    arrangement::update_arrange_items(selected, fixed, &config, params);
    const Points bed = arrangement::get_shrink_bedpts(&config, params);
    arrangement::arrange(selected, fixed, bed, params);

    int last = 0;
    for (const arrangement::ArrangePolygon& ap : selected)
        last = std::max(last, ap.bed_idx);
    PlateLayout placed = layout;
    placed.count       = last + 1;
    placed.cols        = compute_colum_count(placed.count);
    for (size_t k = 0; k < selected.size(); ++k) {
        arrangement::ArrangePolygon& ap = selected[k];
        if (ap.bed_idx < 0)
            continue;
        const Vec2d offset = placed.offset(ap.bed_idx);
        ap.translation += Point(scaled(offset.x()), scaled(offset.y()));
        instances[selected_index[k]]->apply_arrange_result(ap.translation.cast<double>(), ap.rotation);
    }
    for (ModelObject* object : model.objects)
        object->ensure_on_bed();
    return placed.count;
}

} // namespace

struct ProjectService::Project
{
    std::string id;
    std::string name;
    uint64_t    revision = 1;
    int         plates   = 1;
    Model       model;
    // The mesh blob of each mesh the model holds, by mesh; holding the mesh keeps its address unique.
    std::map<const TriangleMesh*, std::pair<std::shared_ptr<const TriangleMesh>, std::string>> meshes;
    std::mutex mutex; // all of the above but id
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

std::optional<std::string> ProjectService::name(const std::string& id) const
{
    const auto project = find(id);
    if (!project)
        return std::nullopt;
    std::lock_guard lock(project->mutex);
    return project->name;
}

// Called with the project locked, after its model changed: brings the mesh blobs up to date.
void ProjectService::changed(Project& project)
{
    ++project.revision;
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
                               {"extruder", v->extruder_id()}});
        }
        json instances = json::array();
        for (size_t i = 0; i < object->instances.size(); ++i) {
            const ModelInstance* instance = object->instances[i];
            const BoundingBoxf3  box      = object->instance_bounding_box(i);
            const int            plate    = plate_of(box, layout);
            const bool           inside   = plate >= 0 && fits(box, layout, plate);
            instances.push_back({{"id", instance->id().id},
                                 {"transform", matrix(instance->get_matrix())},
                                 {"plate", plate},
                                 {"inside", inside},
                                 {"printable", instance->printable},
                                 {"bbox", {{"min", vec3(box.min)}, {"max", vec3(box.max)}}}});
        }
        objects.push_back({{"id", object->id().id}, {"name", object->name}, {"volumes", volumes}, {"instances", instances}});
    }

    json plates = json::array();
    for (int i = 0; i < layout.count; ++i) {
        const Vec2d offset = layout.offset(i);
        plates.push_back({{"index", i}, {"offset", {offset.x(), offset.y()}}});
    }
    return json{{"id", project->id},
                {"name", project->name},
                {"revision", project->revision},
                {"plates", plates},
                {"objects", objects}};
}

bool ProjectService::import_file(const std::string& id, const std::string& filename, const std::string& bytes, std::string& error)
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

    Model                      loaded;
    PlateDataPtrs              plate_data;
    std::vector<Preset*>       project_presets;
    try {
        DynamicPrintConfig         file_config;
        ConfigSubstitutionContext  substitutions(ForwardCompatibilitySubstitutionRule::EnableSilent);
        loaded = Model::read_from_file(path.string(), &file_config, &substitutions,
                                       LoadStrategy::LoadModel | LoadStrategy::AddDefaultInstances, &plate_data, &project_presets);
    } catch (const std::exception& ex) {
        release_PlateData_list(plate_data);
        for (Preset* preset : project_presets)
            delete preset;
        error = ex.what();
        return false;
    }
    const int file_plates = int(plate_data.size());
    release_PlateData_list(plate_data);
    for (Preset* preset : project_presets)
        delete preset;
    if (loaded.objects.empty()) {
        error = filename + " has no objects.";
        return false;
    }

    const DynamicPrintConfig config = m_presets.full_config();
    std::lock_guard          lock(project->mutex);
    // A project file opened into an empty project keeps its layout, plates and all, as the desktop opens it.
    const bool keep_layout = is_project_file(filename) && project->model.objects.empty();
    for (ModelObject* object : loaded.objects) {
        if (!is_project_file(filename))
            object->center_around_origin(false);
        if (object->name.empty())
            object->name = bfs::path(filename).filename().string();
        project->model.add_object(*object);
    }
    if (project->model.objects.size() == loaded.objects.size() && project->name == "Untitled")
        project->name = bfs::path(filename).stem().string();
    for (ModelObject* object : project->model.objects)
        object->ensure_on_bed(keep_layout);

    PlateLayout layout = plate_layout(config, project->plates);
    if (keep_layout)
        project->plates = std::max(1, file_plates);
    else
        project->plates = arrange_model(project->model, config, layout);
    changed(*project);
    return true;
}

bool ProjectService::arrange(const std::string& id, std::string& error)
{
    const auto project = find(id);
    if (!project) {
        error = "No project " + id + ".";
        return false;
    }
    const DynamicPrintConfig config = m_presets.full_config();
    std::lock_guard          lock(project->mutex);
    project->plates = arrange_model(project->model, config, plate_layout(config, 1));
    changed(*project);
    return true;
}

bool ProjectService::delete_object(const std::string& id, size_t object_index, std::string& error)
{
    const auto project = find(id);
    if (!project) {
        error = "No project " + id + ".";
        return false;
    }
    std::lock_guard lock(project->mutex);
    if (object_index >= project->model.objects.size()) {
        error = "No object " + std::to_string(object_index) + ".";
        return false;
    }
    project->model.delete_object(object_index);
    changed(*project);
    return true;
}

bool ProjectService::plate_model(const std::string& id, int plate, Model& out, uint64_t& revision, std::string& error) const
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
    out      = project->model;
    revision = project->revision;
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
    if (out.objects.empty()) {
        error = "Plate " + std::to_string(plate + 1) + " is empty.";
        return false;
    }
    return true;
}

void ProjectService::add_routes(HttpServer& server)
{
    auto scene_response = [this](const std::string& id, unsigned status = 200) {
        const auto s = scene(id);
        return s ? HttpResponse::json(status, s->dump()) : HttpResponse::error(404, "not_found", "No project " + id + ".");
    };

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
        std::string filename;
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
        }
        if (filename.empty())
            return HttpResponse::error(400, "bad_request", "Name the file with ?filename=.");
        if (req.body.empty())
            return HttpResponse::error(400, "bad_request", "The request has no file.");
        std::string error;
        if (!import_file(req.params.at("id"), filename, req.body, error)) {
            if (!find(req.params.at("id")))
                return HttpResponse::error(404, "not_found", error);
            return HttpResponse::error(422, "import_failed", error);
        }
        return scene_response(req.params.at("id"));
    });

    server.route("POST", "/api/v1/projects/{id}/arrange", [this, scene_response](const HttpRequest& req) {
        std::string error;
        if (!arrange(req.params.at("id"), error))
            return HttpResponse::error(404, "not_found", error);
        return scene_response(req.params.at("id"));
    });

    server.route("DELETE", "/api/v1/projects/{id}/objects/{index}", [this, scene_response](const HttpRequest& req) {
        size_t index = 0;
        try {
            size_t used = 0;
            index       = std::stoul(req.params.at("index"), &used);
            if (used != req.params.at("index").size())
                throw std::invalid_argument("index");
        } catch (const std::exception&) {
            return HttpResponse::error(400, "bad_request", "An object is named by its index.");
        }
        std::string error;
        if (!delete_object(req.params.at("id"), index, error))
            return HttpResponse::error(404, "not_found", error);
        return scene_response(req.params.at("id"));
    });
}

}} // namespace Slic3r::Web
