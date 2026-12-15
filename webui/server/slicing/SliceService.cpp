#include "SliceService.hpp"

#include "events/JobRegistry.hpp"
#include "http/HttpServer.hpp"
#include "presets/PresetService.hpp"
#include "project/ProjectService.hpp"
#include "ToolpathExport.hpp"

#include "libslic3r/Config.hpp"
#include "libslic3r/ExtrusionEntity.hpp"
#include "libslic3r/GCode/GCodeProcessor.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Print.hpp"
#include "libslic3r/PrintBase.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/Utils.hpp"
#include "libslic3r/libslic3r.h"

#include <boost/filesystem/operations.hpp>
#include <boost/filesystem/path.hpp>
#include <boost/log/trivial.hpp>
#include <boost/nowide/fstream.hpp>

#include <chrono>
#include <exception>
#include <iterator>
#include <map>
#include <set>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace Slic3r { namespace Web {

using nlohmann::json;
namespace bfs = boost::filesystem;

struct SliceService::Result
{
    uint64_t                                    revision          = 0;
    uint64_t                                    preset_generation = 0;
    std::string                                 gcode_path;
    std::string                                 gcode_name;
    std::shared_ptr<const std::vector<uint8_t>> toolpaths;
    json                                        summary;

    ~Result()
    {
        boost::system::error_code ec;
        if (!gcode_path.empty())
            bfs::remove(gcode_path, ec);
    }
};

namespace {

// As the CLI does before slicing a plate (OrcaSlicer.cpp): a filament map for every filament, and a
// nozzle volume type for every extruder.
void complete_config(DynamicPrintConfig& config)
{
    const size_t filaments = std::max<size_t>(1, config.option<ConfigOptionStrings>("filament_colour", true)->values.size());
    const size_t extruders = std::max<size_t>(1, config.option<ConfigOptionFloats>("nozzle_diameter", true)->values.size());
    std::vector<int>& filament_map = config.option<ConfigOptionInts>("filament_map", true)->values;
    if (filament_map.size() < filaments)
        filament_map.resize(filaments, 1);
    if (extruders == 1)
        std::fill(filament_map.begin(), filament_map.end(), 1);
    if (!config.has("nozzle_volume_type"))
        config.option<ConfigOptionEnumsGeneric>("nozzle_volume_type", true)->values.resize(extruders, nvtStandard);
}

// What the desktop's legend shows of a slice beyond the toolpaths (GCodeViewer::render_legend): the
// filament each line type used, the travels, and each filament's use by what it printed. The desktop
// reads these from its GCodeProcessorResult, which the client does not have.
json legend_statistics(const PrintEstimatedStatistics& stats, const DynamicPrintConfig& config)
{
    json roles = json::array();
    for (const auto& [role, used] : stats.used_filaments_per_role)
        roles.push_back({{"role", toolpath_role(role)}, {"used_m", used.first}, {"used_g", used.second}});

    // As get_used_filament_from_volume() in render_legend: metres and grams from a volume in mm³.
    const auto& diameters = config.option<ConfigOptionFloats>("filament_diameter")->values;
    const auto& densities = config.option<ConfigOptionFloats>("filament_density")->values;
    auto used = [&](const std::map<size_t, double>& volumes, size_t filament) -> json {
        const auto it = volumes.find(filament);
        if (it == volumes.end() || filament >= diameters.size())
            return nullptr;
        const double radius  = 0.5 * diameters[filament];
        const double density = filament < densities.size() ? densities[filament] : 0.;
        return json::array({0.001 * it->second / (PI * radius * radius), it->second * density * 0.001});
    };
    std::set<size_t> used_filaments;
    for (const auto* volumes : {&stats.model_volumes_per_extruder, &stats.support_volumes_per_extruder,
                                &stats.flush_per_filament, &stats.wipe_tower_volumes_per_extruder})
        for (const auto& entry : *volumes)
            used_filaments.insert(entry.first);
    json filaments = json::array();
    for (size_t filament : used_filaments)
        filaments.push_back({{"filament", filament},
                             {"model", used(stats.model_volumes_per_extruder, filament)},
                             {"support", used(stats.support_volumes_per_extruder, filament)},
                             {"flushed", used(stats.flush_per_filament, filament)},
                             {"tower", used(stats.wipe_tower_volumes_per_extruder, filament)}});

    return {{"roles", std::move(roles)},
            {"travel_distance_mm", stats.total_travel_distance},
            {"travel_moves", stats.total_travel_moves},
            {"prepare_time", stats.modes[size_t(PrintEstimatedStatistics::ETimeMode::Normal)].prepare_time},
            {"filament_changes", stats.total_filament_changes},
            {"extruder_changes", stats.total_extruder_changes},
            {"filaments", std::move(filaments)}};
}

int parse_plate(const std::string& text)
{
    size_t    used  = 0;
    const int value = std::stoi(text, &used);
    if (used != text.size() || value < 1)
        throw std::invalid_argument("plate");
    return value - 1;
}

std::string safe_file_name(std::string name)
{
    for (char& c : name)
        if (c == '/' || c == '\\' || c == '"' || c == ':' || static_cast<unsigned char>(c) < 0x20)
            c = '_';
    return name;
}

} // namespace

SliceService::SliceService(ProjectService& projects, PresetService& presets, JobRegistry& jobs)
    : m_projects(projects), m_presets(presets), m_jobs(jobs)
{}

SliceService::~SliceService()
{
    // The jobs' work refers to this service: let none outlive it.
    for (const json& job : m_jobs.list())
        if (job.value("kind", std::string()) == "slice" && job.value("state", std::string()) == "running") {
            const std::string id = job["id"].get<std::string>();
            m_jobs.cancel(id);
            m_jobs.wait(id, std::chrono::minutes(5));
        }
}

std::shared_ptr<const SliceService::Result> SliceService::find(const std::string& project, int plate) const
{
    std::lock_guard lock(m_mutex);
    const auto      it = m_results.find({project, plate});
    return it == m_results.end() ? nullptr : it->second;
}

std::optional<std::string> SliceService::start(const std::string& project, int plate, std::string& error)
{
    if (!m_projects.revision(project)) {
        error = "No project " + project + ".";
        return std::nullopt;
    }
    json info{{"project", project}, {"plate", plate}};
    return m_jobs.start("slice", std::move(info), [this, project, plate](JobContext& ctx) -> json {
        ctx.progress(0, "Waiting for the previous slice");
        std::unique_lock slice_lock(m_slice_mutex);
        ctx.throw_if_cancelled();

        Model       model;
        uint64_t    revision = 0;
        std::string error;
        if (!m_projects.plate_model(project, plate, model, revision, error))
            throw std::runtime_error(error);
        const uint64_t     generation = m_presets.generation();
        DynamicPrintConfig config     = m_presets.full_config();
        complete_config(config);

        // Shared with the cancel hook, which may run after this function has returned.
        auto print = std::make_shared<Print>();
        ctx.on_cancel([print] { print->cancel(); });
        print->set_plate_index(plate);
        print->apply(model, config);
        // As the CLI does: Bambu Lab printers get their own wipe tower and checks.
        print->is_BBL_printer() = config.opt_string("printer_model").rfind("Bambu Lab", 0) == 0;

        std::vector<StringObjectException> warnings;
        const StringObjectException        invalid = print->validate(&warnings);
        if (!invalid.string.empty())
            throw std::runtime_error(invalid.string);
        for (const StringObjectException& w : warnings)
            ctx.warning({{"message", w.string}});
        if (print->empty())
            throw std::runtime_error("Nothing to be sliced, Either the print is empty or no object is fully inside the print volume after apply.");

        print->set_status_callback([&ctx](const PrintBase::SlicingStatus& status) {
            if ((status.flags & PrintBase::SlicingStatus::UPDATE_PRINT_STEP_WARNINGS) != 0) {
                if (!status.text.empty())
                    ctx.warning({{"message", status.text}});
            } else if (status.percent >= 0) {
                ctx.progress(status.percent, status.text);
            }
        });

        const size_t filaments = config.option<ConfigOptionStrings>("filament_colour")->values.size();
        Model::setExtruderParams(config, int(filaments));
        Model::setPrintSpeedTable(config, print->config());

        auto result = std::make_shared<Result>();
        result->revision          = revision;
        result->preset_generation = generation;
        const auto name           = m_projects.name(project).value_or("plate");
        result->gcode_name        = safe_file_name(name) + "_plate_" + std::to_string(plate + 1) + ".gcode";
        const bfs::path dir       = bfs::path(temporary_dir()) / "slices";
        bfs::create_directories(dir);
        result->gcode_path = (dir / bfs::unique_path("plate-%%%%%%%%.gcode")).string();

        GCodeProcessorResult processed;
        try {
            print->process();
            ctx.throw_if_cancelled();
            result->gcode_path = print->export_gcode(result->gcode_path, &processed, nullptr);
        } catch (const CanceledException&) {
            throw JobCancelled();
        }
        ctx.throw_if_cancelled();

        ctx.progress(99, "Preparing the preview");
        result->toolpaths = std::make_shared<const std::vector<uint8_t>>(
            export_toolpaths(processed, config.option<ConfigOptionStrings>("filament_colour")->values));

        const PrintStatistics& stats = print->print_statistics();
        boost::system::error_code ec;
        const auto gcode_size = bfs::file_size(result->gcode_path, ec);
        result->summary = {
            {"project", project},
            {"plate", plate},
            {"revision", revision},
            {"gcode_name", result->gcode_name},
            {"gcode_size", ec ? 0 : gcode_size},
            {"toolpaths_size", result->toolpaths->size()},
            {"print_time", processed.print_statistics.modes[size_t(PrintEstimatedStatistics::ETimeMode::Normal)].time},
            {"filament_used_mm", stats.total_used_filament},
            {"filament_weight_g", stats.total_weight},
            {"filament_cost", stats.total_cost},
            {"legend", legend_statistics(processed.print_statistics, config)},
        };
        {
            std::lock_guard lock(m_mutex);
            m_results[{project, plate}] = result;
        }
        return result->summary;
    });
}

json SliceService::result(const std::string& project, int plate) const
{
    const auto result = find(project, plate);
    if (!result)
        return {{"state", "none"}};
    json out     = result->summary;
    out["state"] = "done";
    out["stale"] = m_projects.revision(project) != std::optional<uint64_t>(result->revision) ||
                   m_presets.generation() != result->preset_generation;
    return out;
}

void SliceService::add_routes(HttpServer& server)
{
    // Wraps a handler of one project's plate, which reads {id} and {plate} from the path.
    auto plate_route = [](auto handler) {
        return [handler](const HttpRequest& req) {
            int plate = 0;
            try {
                plate = parse_plate(req.params.at("plate"));
            } catch (const std::exception&) {
                return HttpResponse::error(400, "bad_request", "Plates are numbered from 1.");
            }
            return handler(req.params.at("id"), plate);
        };
    };

    server.route("POST", "/api/v1/projects/{id}/plates/{plate}/slice", plate_route([this](const std::string& project, int plate) {
        std::string error;
        const auto  job = start(project, plate, error);
        if (!job)
            return HttpResponse::error(404, "not_found", error);
        return HttpResponse::json(202, json{{"job", *job}}.dump());
    }));

    server.route("GET", "/api/v1/projects/{id}/plates/{plate}/slice", plate_route([this](const std::string& project, int plate) {
        if (!m_projects.revision(project))
            return HttpResponse::error(404, "not_found", "No project " + project + ".");
        return HttpResponse::json(200, result(project, plate).dump());
    }));

    server.route("GET", "/api/v1/projects/{id}/plates/{plate}/gcode", plate_route([this](const std::string& project, int plate) {
        const auto result = find(project, plate);
        if (!result)
            return HttpResponse::error(404, "not_sliced", "The plate has not been sliced.");
        boost::nowide::ifstream in(result->gcode_path, std::ios::binary);
        if (!in)
            return HttpResponse::error(500, "io_error", "Cannot read the G-code.");
        HttpResponse res{200, "text/x-gcode", std::string(std::istreambuf_iterator<char>(in), {}), {}};
        res.headers.emplace_back("Content-Disposition", "attachment; filename=\"" + result->gcode_name + "\"");
        return res;
    }));

    server.route("GET", "/api/v1/projects/{id}/plates/{plate}/toolpaths", plate_route([this](const std::string& project, int plate) {
        const auto result = find(project, plate);
        if (!result)
            return HttpResponse::error(404, "not_sliced", "The plate has not been sliced.");
        return HttpResponse{200, "application/octet-stream", std::string(result->toolpaths->begin(), result->toolpaths->end()), {}};
    }));
}

}} // namespace Slic3r::Web
