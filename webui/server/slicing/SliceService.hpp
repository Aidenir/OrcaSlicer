#pragma once

#include <nlohmann/json.hpp>

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {

class BambuStorage;
class HttpServer;
class JobRegistry;
class JobContext;
class PresetService;
class ProjectService;

// Slices a project's plate with the selected presets, as a job (kind "slice") that reports its progress
// and can be cancelled, and keeps the latest result of each plate: its G-code and its toolpaths for the
// client's preview. One plate is sliced at a time, as on the desktop.
//
// The slice is the desktop's: Print::apply(), validate(), process() and export_gcode() with the
// GCodeProcessor, on the plate's objects moved to the first plate's place (ProjectService::plate_model()).
class SliceService
{
public:
    SliceService(ProjectService& projects, PresetService& presets, JobRegistry& jobs, std::string print_queue = {});
    nlohmann::json print_plan(const std::string& project, const nlohmann::json& plate) const;
    std::string queue_print(const std::string& project, const nlohmann::json& plan);
    ~SliceService();
    SliceService(const SliceService&)            = delete;
    SliceService& operator=(const SliceService&) = delete;

    // Starts slicing; returns the job's id, or nothing with the reason in `error`.
    std::optional<std::string> start(const std::string& project, int plate, std::string& error);

    // A cached, per-slice .gcode.3mf, written on demand as an export job.
    using Submit = std::function<void(const std::string&, JobContext&)>;
    std::string submit_gcode(const std::string& project, const nlohmann::json& plan, const std::string& name, Submit submit);
    using ArchiveSubmit = std::function<void(const std::string&, const std::string&, JobContext&)>;
    std::string submit_archive(const std::string& project, int plate, const std::string& slice,
                               std::shared_ptr<const BambuStorage> target, ArchiveSubmit submit);
    std::string export_archive(const std::string& project, int plate, const std::string& slice);

    // The latest result of a plate: {"state": "none"} or the job's result with "stale" set when the
    // project or the presets have changed since.
    nlohmann::json result(const std::string& project, int plate) const;

    // Lines [from, from + count) of a plate's G-code, numbered from 1 as the toolpaths' G-code ids are,
    // without their line endings: {"total": lines in the file, "from": from, "lines": [...]}. count is
    // capped at max_gcode_lines and each line at max_gcode_line_bytes. Nothing when the plate has not
    // been sliced.
    std::optional<nlohmann::json> gcode_lines(const std::string& project, int plate, uint64_t from, uint64_t count) const;
    static constexpr uint64_t max_gcode_lines      = 1000;
    static constexpr size_t   max_gcode_line_bytes = 1024;

    // POST /api/v1/projects/{id}/plates/{plate}/slice, GET …/slice, GET …/gcode, GET …/gcode/lines,
    // GET …/toolpaths.
    using LayerHooks = std::function<nlohmann::json(const nlohmann::json&)>;
    void set_layer_hooks(LayerHooks hooks) { m_layer_hooks = std::move(hooks); }
    void set_storage(std::shared_ptr<const BambuStorage> storage) { m_storage = std::move(storage); }
    void add_routes(HttpServer& server);

    struct Result; // public only so SliceService.cpp can name it

private:
    std::shared_ptr<const Result> find(const std::string& project, int plate) const;

    std::string archive_job(const std::string& project, int plate, const std::string& slice, std::shared_ptr<const BambuStorage> target, ArchiveSubmit submit = {});
    std::shared_ptr<const BambuStorage> m_storage;
    LayerHooks m_layer_hooks;
    ProjectService& m_projects;
    PresetService&  m_presets;
    JobRegistry&    m_jobs;
    const std::string m_print_queue;
    std::mutex      m_slice_mutex; // one slice at a time: libslic3r keeps some slicing state in globals
    mutable std::mutex m_mutex;    // m_results
    std::map<std::pair<std::string, int>, std::shared_ptr<const Result>> m_results;
};

}} // namespace Slic3r::Web
