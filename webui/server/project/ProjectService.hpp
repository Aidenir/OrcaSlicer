#pragma once

#include "ProjectOps.hpp"

#include "libslic3r/CustomGCode.hpp"

#include <nlohmann/json.hpp>

#include <condition_variable>
#include <thread>
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace Slic3r {

class Model;
struct Calib_Params;
class DynamicPrintConfig;

namespace Web {

class BlobStore;
class EventBus;
class HttpServer;
struct HttpResponse;
class PresetService;

// The open projects: each a Model, laid out on plates as the desktop lays them out, and changed by
// operations the client sends (import, and the ops of ProjectOps.hpp). The server owns the model; the client shows
// the scene graph (scene()) and fetches each volume's mesh from the blob store by its hash.
//
// Plates are the desktop's: a grid of beds of the selected printer's size
// (server/ported/PlateGrid.hpp), and an instance is on the plate its bounding box lies on.
//
// Every method may be called from any thread.
class ProjectService
{
public:
    ProjectService(PresetService& presets, BlobStore& blobs, EventBus* events = nullptr);
    ~ProjectService();
    ProjectService(const ProjectService&)            = delete;
    ProjectService& operator=(const ProjectService&) = delete;

    // Returns the new project's id.
    std::string create(const std::string& name);
    bool        remove(const std::string& id);
    // {"projects": [{"id", "name", "revision"}]}
    nlohmann::json list() const;
    // The scene graph (webui/protocol/openapi.yaml, Project); nullopt when there is no such project.
    std::optional<nlohmann::json> scene(const std::string& id) const;

    std::string thumbnail(const std::string& id, int plate, uint64_t revision) const;

    // Adds the objects of a model file (STL, OBJ, 3MF, STEP, …; `filename` names its format) to the
    // project. Objects without a position go to the middle of plate `plate` (from 0), or the empty
    // spot nearest it, as the desktop places a loaded model; a project file's objects keep their places,
    // plates included, when the project is empty, and otherwise go to that plate's middle together.
    // With `into`, the file is instead one new volume of that object, of ModelVolumeType `type`: Add Part / Add
    // Modifier / … > Load... (ObjectList::load_subobject()).
    struct Into
    {
        size_t object = 0;
        int    type   = 0;
        std::string replace_id;
    };
    bool import_file(const std::string& id, const std::string& filename, const std::string& bytes, std::string& error,
                     std::optional<Into> into = std::nullopt, int plate = 0, bool restoring = false, const std::string& settings = {});
    enum class OpStatus {
        Changed,   // the project has a new revision, and project.changed was published
        Unchanged, // the op had nothing to do
        Refused,   // the op does not apply to the project (`error` says why); nothing changed
        Ask,       // the op asks the question in `error` first; nothing changed
        NotFound,  // no such project
    };
    // Applies one op to a project's model (ProjectOps.hpp). Each change is a new revision, which makes
    // the slices of its plates stale.
    OpStatus apply(const std::string& id, const ProjectOp& op, std::string& error);
    // Undo (or with `redo`, Redo): returns the project to the state before its last change, or the
    // last one undone. Each op, import and change of layer codes is one step; Unchanged when there is none.
    OpStatus undo(const std::string& id, bool redo, std::string& error);

    // Replaces a plate's layer codes (the desktop's layer slider ticks, Model::plates_custom_gcodes),
    // as the desktop does when a tick is added, changed or deleted. A new revision, which makes only that
    // plate's slice stale.
    OpStatus set_custom_gcodes(const std::string& id, int plate, const CustomGCode::Info& info, std::string& error);

    // What the slicing service slices: a copy of the objects on plate `plate` (from 0), moved from that
    // plate to the first one's place, with the plate's layer codes as the model's current ones; the
    // project's revision, and the revision of its objects alone (`model_revision`), which layer codes
    // do not change.
    bool plate_model(const std::string& id, int plate, Model& out, uint64_t& revision, std::string& error,
                     uint64_t* model_revision = nullptr, DynamicPrintConfig* overrides = nullptr, Calib_Params* calibration = nullptr) const;
    std::optional<uint64_t> revision(const std::string& id) const;
    std::optional<uint64_t> model_revision(const std::string& id) const;
    nlohmann::json settings(const std::string& id, const nlohmann::json& request);
    // A plate's layer codes; nothing when there is no such project.
    std::optional<CustomGCode::Info> custom_gcodes(const std::string& id, int plate) const;
    std::optional<std::string> name(const std::string& id) const;
    // The faces Lay on face offers for an object (flatten_planes()): {"revision", "faces": [{"normal",
    // "vertices"}]}, in object coordinates. Nothing when there is no such project or object.
    std::optional<nlohmann::json> flatten_faces(const std::string& id, size_t object) const;

    // /api/v1/projects…
    void add_routes(HttpServer& server);
    void enable_storage(const std::string& directory);
    bool checkpoint(const std::string& id);
    const std::string& storage_directory() const { return m_directory; }

    struct Project; // public only so ProjectService.cpp can name it

private:
    std::shared_ptr<Project> find(const std::string& id) const;
    void                     changed(Project& project, bool objects = true);

    PresetService&                                  m_presets;
    BlobStore&                                      m_blobs;
    EventBus*                                       m_events;
    mutable std::mutex                              m_mutex; // m_projects, m_next
    std::map<std::string, std::shared_ptr<Project>> m_projects;
    uint64_t                                        m_next = 1;

    HttpResponse archive(const std::string& id);
    void restore_file(const std::string& id);
    std::string m_directory;
    std::mutex m_storage_mutex;
    std::condition_variable m_wake;
    bool m_stopping = false;
    std::thread m_writer;
};

}} // namespace Slic3r::Web
