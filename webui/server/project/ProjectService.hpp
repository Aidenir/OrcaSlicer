#pragma once

#include "ProjectOps.hpp"

#include <nlohmann/json.hpp>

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

namespace Web {

class BlobStore;
class EventBus;
class HttpServer;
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

    // Adds the objects of a model file (STL, OBJ, 3MF, STEP, …; `filename` names its format) to the
    // project. Objects without a position are arranged with the rest; a project file's objects keep
    // theirs when the project is empty, plates included.
    bool import_file(const std::string& id, const std::string& filename, const std::string& bytes, std::string& error);
    enum class OpStatus {
        Changed,   // the project has a new revision, and project.changed was published
        Unchanged, // the op had nothing to do
        Refused,   // the op does not apply to the project (`error` says why); nothing changed
        NotFound,  // no such project
    };
    // Applies one op to a project's model (ProjectOps.hpp). Each change is a new revision, which makes
    // the slices of its plates stale.
    OpStatus apply(const std::string& id, const ProjectOp& op, std::string& error);

    // What the slicing service slices: a copy of the objects on plate `plate` (from 0), moved from that
    // plate to the first one's place, and the project's revision.
    bool plate_model(const std::string& id, int plate, Model& out, uint64_t& revision, std::string& error) const;
    std::optional<uint64_t> revision(const std::string& id) const;
    std::optional<std::string> name(const std::string& id) const;

    // /api/v1/projects…
    void add_routes(HttpServer& server);

    struct Project; // public only so ProjectService.cpp can name it

private:
    std::shared_ptr<Project> find(const std::string& id) const;
    void                     changed(Project& project);

    PresetService&                                  m_presets;
    BlobStore&                                      m_blobs;
    EventBus*                                       m_events;
    mutable std::mutex                              m_mutex; // m_projects, m_next
    std::map<std::string, std::shared_ptr<Project>> m_projects;
    uint64_t                                        m_next = 1;
};

}} // namespace Slic3r::Web
