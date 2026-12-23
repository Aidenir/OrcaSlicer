#include "libslic3r/Exception.hpp"
#include "project/Calibration.hpp"
#include "SliceService.hpp"
#include "bambu/Storage.hpp"
#include "SlicedArchive.hpp"
#include "CentauriGcode.hpp"
#include <atomic>

#include "events/JobRegistry.hpp"
#include "http/HttpServer.hpp"
#include "presets/PresetService.hpp"
#include "project/ProjectService.hpp"
#include "ToolpathExport.hpp"
#include "ToolpathFormat.hpp"
#include "PreviewPack.hpp"
#include <boost/filesystem/directory.hpp>
#include <miniz/miniz.h>
#include <openssl/evp.h>
#include <sstream>
#include <ctime>

#include "libslic3r/BoundingBox.hpp"
#include "libslic3r/ClipperUtils.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/CustomGCode.hpp"
#include "libslic3r/ExtrusionEntity.hpp"
#include "libslic3r/GCode/GCodeProcessor.hpp"
#include "libslic3r/GCode/WipeTowerEstimate.hpp"
#include "libslic3r/Geometry.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Point.hpp"
#include "libslic3r/Polygon.hpp"
#include "libslic3r/Print.hpp"
#include "libslic3r/PrintBase.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/Utils.hpp"
#include "libslic3r/libslic3r.h"

#include <boost/filesystem/operations.hpp>
#include <boost/filesystem/path.hpp>
#include <boost/log/trivial.hpp>
#include <boost/nowide/fstream.hpp>

#include <algorithm>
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
    uint64_t                                    model_revision    = 0;
    CustomGCode::Info                           custom_gcodes; // the plate's layer codes it was sliced with
    uint64_t                                    preset_generation = 0;
    std::string                                 gcode_path;
    std::string                                 gcode_name;
    std::vector<size_t>                         lines_ends; // the offset after each line's '\n'
    std::string                                 thumbnail;
    std::string                                 toolpath_path;
    std::vector<uint64_t>                       chunk_ends;
    std::string                                 overview;
    json                                        summary;
    DynamicPrintConfig                          tower_position;
    std::shared_ptr<ArchiveMetadata>            metadata;
    mutable std::atomic<bool>                   archive_ready{false};

    ~Result()
    {
        boost::system::error_code ec;
        if (!toolpath_path.empty())
            bfs::remove(toolpath_path, ec);
        if (!gcode_path.empty()) {
            bfs::remove(gcode_path + ".3mf", ec);
            bfs::remove(gcode_path, ec);
        }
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

// An imported tower can overhang the bed after a printer or material change. Only
// repair an invalid position, on the slice copy, and still run normal validation.
bool fit_prime_tower(Print& print, DynamicPrintConfig& config, size_t plate)
{
    if (!print.has_wipe_tower() || print.objects().empty())
        return false;
    const auto& tower = print.wipe_tower_data(print.extruders(true).size());
    if (tower.width <= 0 || tower.depth <= 0)
        return false;

    const auto& cfg = print.config();
    double height = 0.;
    for (const PrintObject* object : print.objects())
        height = std::max(height, unscale_(object->size().z()));
    Polygon base = estimate_wipe_tower_first_layer_outline(cfg, print.wipe_tower_type(), tower.width, tower.depth, height);
    base.rotate(Geometry::deg2rad(cfg.wipe_tower_rotation_angle.value));
    const Polygons footprint = offset(base, float(scale_(tower.brim_width)));
    const Polygons bed = print.get_extruder_shared_printable_polygon();
    if (bed.empty() || footprint.size() != 1)
        return false;

    const Point saved(scale_(cfg.wipe_tower_x.get_at(plate)), scale_(cfg.wipe_tower_y.get_at(plate)));
    Polygon placed = footprint.front();
    placed.translate(saved);
    Polygons obstacles = get_bed_excluded_area(cfg);
    if (cfg.enable_wrapping_detection.value && cfg.wrapping_exclude_area.values.size() >= 3)
        obstacles.push_back(Polygon::new_scale(cfg.wrapping_exclude_area.values));
    for (const PrintObject* object : print.objects()) {
        const auto& settings = object->config();
        const double brim = settings.brim_type.value == btNoBrim ? 0. : settings.brim_width.value;
        for (const auto& instance : object->instances()) {
            const Polygon hull = object->model_object()->convex_hull_2d(instance.model_instance->get_matrix());
            if (hull.size() >= 3)
                append(obstacles, offset(hull, float(scale_(brim + WIPE_TOWER_MARGIN))));
        }
    }

    if (diff(Polygons{placed}, bed).empty() && intersection(obstacles, Polygons{placed}).empty())
        return false;

    const BoundingBox bounds = get_extents(bed);
    append(obstacles, diff(Polygons{bounds.polygon()}, bed));
    const BoundingBox shape = get_extents(footprint);
    for (double margin : {WIPE_TOWER_AUTO_MARGIN, WIPE_TOWER_MARGIN}) {
        BoundingBox limits(Point(bounds.min - shape.min), Point(bounds.max - shape.max));
        limits.offset(-scale_(margin));
        if (limits.min.x() > limits.max.x() || limits.min.y() > limits.max.y())
            continue;
        if (auto pos = nearest_clear_wipe_tower_anchor(limits, footprint.front(), obstacles, saved)) {
            config.option<ConfigOptionFloats>("wipe_tower_x")->values[plate] = unscale_(pos->x());
            config.option<ConfigOptionFloats>("wipe_tower_y")->values[plate] = unscale_(pos->y());
            return true;
        }
    }
    throw std::runtime_error("No clear space for the prime tower. Move objects apart or move some to another plate.");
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

// The estimated times of each of the processor's modes, normal then stealth: what the legend's "Show
// stealth mode" button switches between. A mode the printer doesn't have takes no time.
json time_modes(const PrintEstimatedStatistics& stats)
{
    json modes = json::array();
    for (const PrintEstimatedStatistics::Mode& mode : stats.modes)
        modes.push_back({{"time", mode.time}, {"prepare_time", mode.prepare_time}});
    return modes;
}

// The heights of the preview's layers, as libvgcode's Layers::update gathers them: the height of each
// layer's last extrusion that isn't custom G-code.
std::vector<float> layer_heights(const GCodeProcessorResult& processed)
{
    std::vector<float> zs;
    for (const GCodeProcessorResult::MoveVertex& move : processed.moves) {
        if (move.layer_id >= zs.size())
            zs.resize(move.layer_id + 1, 0.f);
        if (move.type == EMoveType::Extrude && move.extrusion_role != erCustom)
            zs[move.layer_id] = move.position.z();
    }
    return zs;
}

// What the preview warns of once the G-code is processed (GLCanvas3D::_set_warning_notification_if_needed):
// paths of different objects that collide, and paths beyond the plate or above its height, which keep the
// desktop from printing or exporting the plate (PartPlate::is_slice_result_ready_for_print).
json gcode_warnings(const GCodeProcessorResult& processed, const std::vector<float>& zs)
{
    json warnings = json::array();
    if (const auto& conflict = processed.conflict_result) {
        // GCodeViewer gives the layer as Layers::get_layer_id_at: the layers at or below the height.
        const auto layer = std::upper_bound(zs.begin(), zs.end(), float(conflict->_height)) - zs.begin();
        warnings.push_back({{"kind", "conflict"},
                            {"layer", layer},
                            {"height", conflict->_height},
                            {"objects", json::array({conflict->_objName1, conflict->_objName2})}});
    }
    if ((processed.gcode_check_result.error_code & (1 << 2)) != 0)
        warnings.push_back({{"kind", "outside_plate"}});
    if ((processed.gcode_check_result.error_code & (1 << 3)) != 0)
        warnings.push_back({{"kind", "outside_height"}});
    return warnings;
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

// The workspace includes the model, plate overrides and unsaved preset edits.
// Check the resolved settings too, since installed presets may change independently.
static json digest(std::istream& in, std::vector<size_t>* lines = nullptr)
{
    std::unique_ptr<EVP_MD_CTX, decltype(&EVP_MD_CTX_free)> hash(EVP_MD_CTX_new(), EVP_MD_CTX_free);
    if (!hash || EVP_DigestInit_ex(hash.get(), EVP_sha256(), nullptr) != 1)
        throw std::runtime_error("Cannot initialize preview checksum.");
    char buffer[65536];
    size_t offset = 0;
    while (in.read(buffer, sizeof(buffer)) || in.gcount()) {
        if (EVP_DigestUpdate(hash.get(), buffer, in.gcount()) != 1)
            throw std::runtime_error("Cannot update preview checksum.");
        if (lines)
            for (std::streamsize i = 0; i < in.gcount(); ++i)
                if (buffer[i] == '\n')
                    lines->push_back(offset + i + 1);
        offset += in.gcount();
    }
    std::vector<unsigned char> bytes(32);
    if (!in.eof() || in.bad() || EVP_DigestFinal_ex(hash.get(), bytes.data(), nullptr) != 1)
        throw std::runtime_error("Cannot verify cached preview.");
    return bytes;
}

static json file_digest(const bfs::path& path, std::vector<size_t>* lines = nullptr)
{
    boost::nowide::ifstream in(path.string(), std::ios::binary);
    return digest(in, lines);
}

static json settings_digest(const DynamicPrintConfig& config)
{
    json values;
    for (const auto& key : config.keys()) {
        // A printer without AMS slots round-trips [] as [""] through AppConfig.
        if (key == "extruder_ams_count") {
            const auto& slots = config.option<ConfigOptionStrings>(key)->values;
            if (slots.empty() || (slots.size() == 1 && slots.front().empty()))
                continue;
        }
        values[key] = config.opt_serialize(key);
    }
    std::istringstream input(values.dump());
    return digest(input);
}

static void save_bytes(const bfs::path& path, const std::string& bytes)
{
    boost::nowide::ofstream out(path.string(), std::ios::binary);
    out.write(bytes.data(), bytes.size());
    out.close();
    if (!out)
        throw std::runtime_error("Cannot save cached preview.");
}

static std::string load_bytes(const bfs::path& path)
{
    boost::nowide::ifstream in(path.string(), std::ios::binary);
    std::string bytes(bfs::file_size(path), '\0');
    if (!in.read(bytes.data(), bytes.size()))
        throw std::runtime_error("Incomplete cached preview.");
    return bytes;
}

static constexpr uint64_t cache_limit = 2ull << 30;

static std::vector<bfs::path> cache_entries(const bfs::path& root)
{
    std::multimap<std::time_t, bfs::path, std::greater<>> newest;
    if (bfs::is_directory(root))
        for (const auto& project : bfs::directory_iterator(root))
            if (bfs::is_directory(project) && !bfs::is_symlink(project))
                for (const auto& entry : bfs::directory_iterator(project.path()))
                    if (bfs::is_directory(entry) && !bfs::is_symlink(entry))
                        newest.emplace(bfs::last_write_time(entry), entry.path());
    uint64_t remaining = cache_limit;
    std::vector<bfs::path> kept;
    for (const auto& [time, dir] : newest) {
        uint64_t size = 0;
        for (const auto& file : bfs::directory_iterator(dir))
            if (bfs::is_regular_file(file))
                size += bfs::file_size(file);
        if (size > remaining || dir.extension() == ".tmp")
            bfs::remove_all(dir);
        else {
            remaining -= size;
            kept.push_back(dir);
        }
    }
    return kept;
}

static void cache_slice(ProjectService& projects, PresetService& presets, const std::string& project, int plate,
                        const SliceService::Result& result, Model& model,
                        const DynamicPrintConfig& overrides, Calib_Params calibration, JobContext& ctx)
{
    if (projects.storage_directory().empty() || !projects.checkpoint(project))
        return;
    const bfs::path base(projects.storage_directory());
    const auto root = base / "slices";
    const auto dir = root / project / std::to_string(plate);
    const auto tmp = root / project / (std::to_string(plate) + ".tmp");
    std::string printer;
    auto config = presets.project_config(project, &printer);
    json manifest{{"format", 1}, {"summary", result.summary}, {"workspace", file_digest(base / (project + ".workspace"))},
                  {"settings", settings_digest(presets.project_config(project))}};
    if (projects.revision(project) != result.revision || presets.generation(project) != result.preset_generation ||
        bfs::file_size(result.gcode_path) + result.chunk_ends.back() > cache_limit)
        return;

    config.apply(overrides);
    config.apply(result.tower_position);
    configure_calibration(calibration, config);
    complete_config(config);
    bfs::remove_all(tmp);
    bfs::create_directories(tmp);
    try {
        bfs::copy_file(result.gcode_path, tmp / "plate.gcode");
        bfs::copy_file(result.toolpath_path, tmp / "plate.ovgc");
        save_bytes(tmp / "thumbnail", result.thumbnail);
        save_bytes(tmp / "overview", result.overview);
        write_sliced_archive((tmp / "plate.3mf").string(), result.gcode_path, plate, *result.metadata, model, config,
                             overrides, printer, ctx, false);
        for (const auto& file : bfs::directory_iterator(tmp))
            manifest["files"][file.path().filename().string()] = file_digest(file.path());
        save_bytes(tmp / "manifest", manifest.dump());
        save_bytes(tmp / "checksum", file_digest(tmp / "manifest").dump());
        ctx.throw_if_cancelled();
        bfs::remove_all(dir);
        bfs::rename(tmp, dir);
        cache_entries(root);
    } catch (...) {
        boost::system::error_code ec;
        bfs::remove_all(tmp, ec);
        throw;
    }
}

static std::shared_ptr<SliceService::Result> restore_slice(ProjectService& projects, PresetService& presets,
                                                          const bfs::path& dir, const std::string& project, int plate)
{
    if (file_digest(dir / "manifest").dump() != load_bytes(dir / "checksum"))
        return {};
    const auto manifest = json::parse(load_bytes(dir / "manifest"));
    auto result = std::make_shared<SliceService::Result>();
    const json& summary = manifest.at("summary");
    if (manifest.at("format") != 1 || summary.at("project") != project || summary.at("plate") != plate ||
        projects.revision(project) != summary.at("revision").get<uint64_t>() ||
        manifest.at("workspace") != file_digest(bfs::path(projects.storage_directory()) / (project + ".workspace")) ||
        manifest.at("settings") != settings_digest(presets.project_config(project)))
        return {};
    for (const std::string file : {"plate.gcode", "plate.ovgc", "plate.3mf", "thumbnail", "overview"})
        if (file_digest(dir / file, file == "plate.gcode" ? &result->lines_ends : nullptr) != manifest.at("files").at(file))
            return {};
    if (result->lines_ends.size() != summary.at("gcode_lines"))
        return {};
    result->summary = summary;
    summary.at("revision").get_to(result->revision);
    summary.at("toolpath_ends").get_to(result->chunk_ends);
    summary.at("gcode_name").get_to(result->gcode_name);
    result->model_revision = projects.model_revision(project).value();
    result->custom_gcodes = projects.custom_gcodes(project, plate).value();
    result->preset_generation = presets.generation(project);
    result->thumbnail = load_bytes(dir / "thumbnail");
    result->overview = load_bytes(dir / "overview");
    const auto temp = bfs::path(temporary_dir()) / "slices";
    bfs::create_directories(temp);
    result->gcode_path = (temp / bfs::unique_path("plate-%%%%%%%%%%%%%%%%.gcode")).string();
    result->toolpath_path = result->gcode_path + ".ovgc";
    bfs::copy_file(dir / "plate.gcode", result->gcode_path);
    bfs::copy_file(dir / "plate.ovgc", result->toolpath_path);
    bfs::copy_file(dir / "plate.3mf", result->gcode_path + ".3mf");
    result->archive_ready = true;
    return result;
}

// Each range references the original OVGC file. Keep the preceding vertex so
// even a layer larger than a page retains its segment across the boundary.
static void index_preview(SliceService::Result& result, const libvgcode::GCodeInputData& data)
{
    static_assert(TOOLPATH_FORMAT_VERSION == 1);
    constexpr size_t capacity = 64000;
    const auto& vertices = data.vertices;
    if (vertices.size() <= capacity)
        return;

    libvgcode::GCodeInputData sample;
    sample.tools_colors = data.tools_colors;
    sample.color_print_colors = data.color_print_colors;
    const size_t stride = (vertices.size() + 11999) / 12000;
    for (size_t i = 1; i < vertices.size(); ++i) {
        auto a = vertices[i - 1], b = vertices[i];
        if (b.type != libvgcode::EMoveType::Extrude || a.type != b.type || a.position == b.position)
            continue;
        a.layer_id = b.layer_id = 0;
        sample.vertices.push_back(a);
        sample.vertices.push_back(b);
        b.type = libvgcode::EMoveType::Noop; // never connect unrelated extrusions
        sample.vertices.push_back(b);
        i += stride - 1;
    }
    if (sample.vertices.empty())
        return;
    auto bytes = write_toolpaths(sample);
    result.overview.assign(bytes.begin(), bytes.end());
    result.summary["preview_overview_size"] = bytes.size();
    const auto header = 32ull + 4 * (data.tools_colors.size() + data.color_print_colors.size() +
                                    (data.layers_closed.size() + 3) / 4);
    result.summary["preview_header_size"] = header;
    auto& pages = result.summary["preview_pages"];
    for (size_t start = 0; start < vertices.size();) {
        size_t end = std::min(vertices.size(), start + capacity);
        if (end < vertices.size()) {
            size_t boundary = end;
            while (boundary > start && vertices[boundary - 1].layer_id == vertices[end].layer_id)
                --boundary;
            if (boundary > start)
                end = boundary;
        }
        const size_t begin = start ? start - 1 : 0;
        pages.push_back({{"first", vertices[start].layer_id}, {"last", vertices[end - 1].layer_id},
                         {"begin", begin}, {"size", header + (end - begin) * 76}});
        start = end;
    }
}

static HttpResponse preview_response(std::string bytes, bool compress)
{
    HttpResponse response{200, "application/octet-stream", {}, {{"Cache-Control", "no-store"}}};
    if (compress) {
        mz_ulong size = mz_compressBound(bytes.size());
        std::string packed(size, '\0');
        if (mz_compress2(reinterpret_cast<unsigned char*>(packed.data()), &size,
                         reinterpret_cast<const unsigned char*>(bytes.data()), bytes.size(), 1) == MZ_OK && size < bytes.size()) {
            packed.resize(size);
            bytes.swap(packed);
            response.headers.emplace_back("Content-Encoding", "deflate");
        }
    }
    response.body = std::move(bytes);
    return response;
}

static HttpResponse preview_page(const SliceService::Result& result, const json& page, bool compress)
{
    const size_t header = result.summary.at("preview_header_size");
    const size_t begin = page.at("begin");
    const uint32_t first = page.at("first");
    std::string bytes(page.at("size").get<size_t>(), '\0');
    boost::nowide::ifstream in(result.toolpath_path, std::ios::binary);
    if (!in.read(bytes.data(), header) || !in.seekg(header + 76ull * begin).read(bytes.data() + header, bytes.size() - header))
        return HttpResponse::error(500, "io_error", "Cannot read the preview.");
    auto get = [&](size_t at) {
        uint32_t value = 0;
        for (unsigned i = 0; i < 4; ++i)
            value |= uint32_t(uint8_t(bytes[at + i])) << (8 * i);
        return value;
    };
    auto put = [&](size_t at, uint32_t value) {
        for (unsigned i = 0; i < 4; ++i)
            bytes[at + i] = char(value >> (8 * i));
    };
    put(12, (bytes.size() - header) / 76);
    const size_t flags = 32 + 4ull * (get(16) + get(20));
    const size_t count = get(24);
    for (size_t i = 0; i < count; ++i)
        bytes[flags + i] = i + first < count ? bytes[flags + i + first] : 0;
    for (size_t pos = header + 68; pos < bytes.size(); pos += 76)
        put(pos, std::max(first, get(pos)) - first);
    return preview_response(std::move(bytes), compress);
}

SliceService::SliceService(ProjectService& projects, PresetService& presets, JobRegistry& jobs, std::string print_queue)
    : m_projects(projects), m_presets(presets), m_jobs(jobs), m_print_queue(std::move(print_queue))
{
    if (projects.storage_directory().empty())
        return;
    try {
        for (const auto& dir : cache_entries(bfs::path(projects.storage_directory()) / "slices")) {
            try {
                const auto project = dir.parent_path().filename().string();
                const int plate = std::stoi(dir.filename().string());
                if (auto restored = restore_slice(projects, presets, dir, project, plate)) {
                    m_results[{project, plate}] = restored;
                    continue;
                }
            } catch (const std::exception& e) {
                BOOST_LOG_TRIVIAL(warning) << "Cannot restore preview: " << e.what();
            }
            boost::system::error_code ec;
            bfs::remove_all(dir, ec);
        }
    } catch (const std::exception& e) {
        BOOST_LOG_TRIVIAL(warning) << "Cannot scan preview cache: " << e.what();
    }
}

SliceService::~SliceService()
{
    // The jobs' work refers to this service: let none outlive it.
    for (const json& job : m_jobs.list())
        if ((job.value("kind", std::string()) == "slice" || job.value("kind", std::string()) == "print" ||
             job.value("kind", std::string()) == "storage_upload" || job.value("kind", std::string()) == "export_3mf") && job.value("state", std::string()) == "running") {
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
        uint64_t    revision = 0, model_revision = 0;
        std::string error;
        DynamicPrintConfig overrides;
        Calib_Params calibration;
        if (!m_projects.plate_model(project, plate, model, revision, error, &model_revision, &overrides, &calibration))
            throw std::runtime_error(error);
        const uint64_t     generation = m_presets.generation(project);
        DynamicPrintConfig config     = m_presets.project_config(project);
        config.apply(overrides);
        configure_calibration(calibration, config);
        complete_config(config);

        // Print::apply compares tower coordinates by plate index. Materialize the
        // first-value fallback for projects that store just one pair of coordinates.
        for (const char* key : {"wipe_tower_x", "wipe_tower_y"}) {
            auto* coords = config.option<ConfigOptionFloats>(key, true);
            if (coords->values.empty())
                coords->resize(plate + 1, print_config_def.get(key)->default_value.get());
            else if (coords->size() <= size_t(plate))
                coords->values.resize(plate + 1, coords->values.front());
        }

        // Shared with the cancel hook, which may run after this function has returned.
        auto print = std::make_shared<Print>();
        ctx.on_cancel([print] { print->cancel(); });
        print->set_plate_index(plate);
        print->apply(model, config);
        print->set_calib_params(calibration);
        // As the CLI does: Bambu Lab printers get their own wipe tower and checks.
        print->is_BBL_printer() = config.opt_string("printer_model").rfind("Bambu Lab", 0) == 0;

        const bool moved = fit_prime_tower(*print, config, plate);
        if (moved) {
            print->apply(model, config);
            ctx.warning({{"message", "The prime tower was moved to a clear position on the plate."}});
        }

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
        if (moved)
            result->tower_position.apply_only(config, {"wipe_tower_x", "wipe_tower_y"});
        result->revision          = revision;
        result->model_revision    = model_revision;
        result->custom_gcodes     = model.get_curr_plate_custom_gcodes();
        result->preset_generation = generation;
        const auto name           = m_projects.name(project).value_or("plate");
        result->gcode_name        = safe_file_name(name) + "_plate_" + std::to_string(plate + 1) + ".gcode";
        const bfs::path dir       = bfs::path(temporary_dir()) / "slices";
        bfs::create_directories(dir);
        result->gcode_path = (dir / bfs::unique_path("plate-%%%%%%%%.gcode")).string();

        const auto rgba = m_projects.thumbnail(project, plate, revision);
        ThumbnailsGeneratorCallback thumbnails;
        if (!rgba.empty()) {
            thumbnails = [&rgba](const ThumbnailsParams& request) {
                ThumbnailsList images;
                for (const auto& size : request.sizes) {
                    if (!(size.x() >= 1 && size.y() >= 1 && size.x() <= 2048 && size.y() <= 2048))
                        continue;
                    auto& image = images.emplace_back();
                    image.set(unsigned(size.x()), unsigned(size.y()));
                    for (unsigned y = 0; y < image.height; ++y)
                        for (unsigned x = 0; x < image.width; ++x) {
                            const unsigned src = (y * 512 / image.height * 512 + x * 512 / image.width) * 4;
                            std::copy_n(rgba.data() + src, 4, image.pixels.data() + (y * image.width + x) * 4);
                        }
                }
                return images;
            };
        }
        GCodeProcessorResult processed;
        try {
            print->process();
            ctx.throw_if_cancelled();
            // A read-only posSlice snapshot. No project paths, printer settings or G-code cross the socket.
            const auto& hooks = print->config().slicing_pipeline_plugin.values;
            if (m_layer_hooks && !hooks.empty() && !hooks.front().empty()) {
                auto objects = json::array();
                for (const auto* object : print->objects())
                    objects.push_back({{"id", object->id().id}, {"layers", object->layers().size()}});
                for (const auto& message : m_layer_hooks({{"action", "hook"}, {"names", hooks}, {"objects", objects}}))
                    ctx.warning({{"message", message.get<std::string>()}});
                ctx.throw_if_cancelled();
            }
            result->gcode_path = print->export_gcode(result->gcode_path, &processed, thumbnails);
            keep_print_speed(config, result->gcode_path);
        } catch (const SlicingErrors& errors) {
            throw std::runtime_error(print->slicing_errors_message(errors));
        } catch (const CanceledException&) {
            throw JobCancelled();
        }
        ctx.throw_if_cancelled();
        result->metadata   = archive_metadata(*print, processed, rgba);
        auto materials = json::array();
        const auto& colors = config.option<ConfigOptionStrings>("filament_colour")->values;
        for (const auto& [index, volume] : processed.print_statistics.total_volumes_per_extruder) {
            if (volume <= 0)
                continue;
            std::string display;
            materials.push_back({{"filament", index}, {"type", config.get_filament_type(display, int(index))},
                                 {"color", index < colors.size() ? colors[index] : ""}});
        }
        result->lines_ends = std::move(processed.lines_ends);
        try {
            result->thumbnail = review_thumbnail(model, config, ctx);
        } catch (const JobCancelled&) {
            throw;
        } catch (const std::runtime_error& e) {
            BOOST_LOG_TRIVIAL(warning) << "Cannot render plate preview: " << e.what();
        }

        ctx.progress(99, "Preparing the preview");
        result->toolpath_path = result->gcode_path + ".ovgc";
        {
            boost::nowide::ofstream out(result->toolpath_path, std::ios::binary);
            auto paths = toolpaths_of(processed, config.option<ConfigOptionStrings>("filament_colour")->values);
            // The encoder consumes its input. Build the page index before handing it over.
            index_preview(*result, paths);
            result->chunk_ends = stream_toolpaths(out, std::move(paths));
            out.close();
            if (!out)
                throw std::runtime_error("Cannot save the preview.");
        }
        ctx.throw_if_cancelled();

        const PrintStatistics&   stats = print->print_statistics();
        const std::vector<float> zs    = layer_heights(processed);
        boost::system::error_code ec;
        const auto gcode_size = bfs::file_size(result->gcode_path, ec);
        result->summary.update(json{
            {"project", project},
            {"plate", plate},
            {"revision", revision},
            {"bed_type", bed_type_to_gcode_string(print->config().curr_bed_type.value)},
            {"gcode_name", result->gcode_name},
            {"gcode_size", ec ? 0 : gcode_size},
            {"gcode_lines", result->lines_ends.size()},
            {"slice_id", bfs::unique_path("%%%%%%%%%%%%%%%%%%%%%%%%").string()},
            {"toolpath_ends", result->chunk_ends},
            {"toolpaths_size", result->chunk_ends.back()},
            {"print_time", processed.print_statistics.modes[size_t(PrintEstimatedStatistics::ETimeMode::Normal)].time},
            {"time_modes", time_modes(processed.print_statistics)},
            {"layers", zs.size()},
            {"gcode_warnings", gcode_warnings(processed, zs)},
            {"printable", processed.gcode_check_result.error_code == 0 && !processed.filament_printable_reuslt.has_value()},
            {"has_thumbnail", !result->thumbnail.empty()},
            {"nozzle_diameters", config.option<ConfigOptionFloats>("nozzle_diameter")->values},
            {"materials", std::move(materials)},
            {"filament_used_mm", stats.total_used_filament},
            {"filament_weight_g", stats.total_weight},
            {"filament_cost", stats.total_cost},
            {"legend", legend_statistics(processed.print_statistics, config)},
            // What the layer slider's menus and tooltips show of the codes (IMSlider's gcode()): the
            // printer's pause and template G-code, and whether the plate prints by object, where the
            // desktop offers no codes.
            {"layer_codes",
             {{"pause_gcode", config.opt_string("machine_pause_gcode")},
              {"template_gcode", config.opt_string("template_custom_gcode")},
              {"by_object", print->config().print_sequence.value == PrintSequence::ByObject}}},
        });
        try {
            cache_slice(m_projects, m_presets, project, plate, *result, model, overrides, calibration, ctx);
        } catch (const JobCancelled&) {
            throw;
        } catch (const std::exception& e) {
            BOOST_LOG_TRIVIAL(warning) << "Cannot cache preview: " << e.what();
        }
        {
            std::lock_guard lock(m_mutex);
            m_results[{project, plate}] = result;
        }
        return result->summary;
    });
}

std::string SliceService::export_archive(const std::string& project, int plate, const std::string& slice)
{
    return archive_job(project, plate, slice, nullptr);
}

std::string SliceService::submit_gcode(const std::string& project, const json& plan, const std::string& name, Submit submit)
{
    const int plate = plan.at("plate").get<int>();
    const auto source = find(project, plate);
    if (!source || plan != print_plan(project, plate) || plan.at("items").size() != 1 ||
        plan.at("items").at(0).at("slice_id") != source->summary.at("slice_id"))
        throw std::invalid_argument("Review a current single-plate slice.");
    return m_jobs.start("print", {{"project", project}, {"plate", plate}},
        [this, source, submit, project, plate, plan, name](JobContext& ctx) {
            ctx.throw_if_cancelled();
            if (plan != print_plan(project, plate))
                throw std::invalid_argument("The slice has changed.");
            submit(source->gcode_path, ctx);
            return json{{"name", name}};
        });
}

std::string SliceService::submit_archive(const std::string& project, int plate, const std::string& slice,
                                         std::shared_ptr<const BambuStorage> target, ArchiveSubmit submit)
{
    return archive_job(project, plate, slice, std::move(target), std::move(submit));
}

std::string SliceService::archive_job(const std::string& project, int plate, const std::string& slice,
                                      std::shared_ptr<const BambuStorage> target, ArchiveSubmit submit)
{
    const auto source = find(project, plate);
    auto current = [this, project, plate, slice] {
        const auto info = result(project, plate);
        return info.value("slice_id", "") == slice && info.value("printable", false) && !info.value("stale", true);
    };
    if (!source || source->summary.at("slice_id") != slice || !current())
        throw std::invalid_argument("Slice the plate again before exporting.");
    return m_jobs.start(submit ? "print" : target ? "storage_upload" : "export_3mf", {{"project", project}, {"plate", plate}},
                        [this, project, plate, source, current, target, submit](JobContext& ctx) {
        std::unique_lock lock(m_slice_mutex);
        ctx.throw_if_cancelled();
        if (!source->archive_ready) {
            Model model;
            DynamicPrintConfig overrides;
            std::string error, printer;
            uint64_t revision;
            Calib_Params calibration;
            if (!m_projects.plate_model(project, plate, model, revision, error, nullptr, &overrides, &calibration))
                throw std::runtime_error(error);
            auto config = m_presets.project_config(project, &printer);
            if (!current())
                throw std::runtime_error("The slice has changed.");
            config.apply(overrides);
            config.apply(source->tower_position);
            configure_calibration(calibration, config);
            complete_config(config);
            const auto path = source->gcode_path + ".3mf";
            write_sliced_archive(path, source->gcode_path, plate, *source->metadata, model, config, overrides, printer, ctx);
            source->archive_ready = true;
        }
        if (!current())
            throw std::runtime_error("The slice has changed.");
        lock.unlock();
        if (target) {
            const auto name = target->upload(source->gcode_path + ".3mf", plate, ctx);
            if (submit) {
                ctx.throw_if_cancelled();
                if (!current())
                    throw std::runtime_error("The slice changed during the upload. Printing was not started.");
                submit(name, source->gcode_path + ".3mf", ctx);
            }
            return json{{"name", name}, {"slice_id", source->summary.at("slice_id")}};
        }
        if (submit) submit("", source->gcode_path + ".3mf", ctx);
        return json{{"name", source->gcode_name + ".3mf"}, {"slice_id", source->summary.at("slice_id")}};
    });
}

json SliceService::result(const std::string& project, int plate) const
{
    const auto result = find(project, plate);
    if (!result)
        return {{"state", "none"}};
    json out     = result->summary;
    out["state"] = "done";
    // Stale when the objects, the presets or this plate's layer codes have changed since; the layer codes
    // of other plates do not matter, as on the desktop.
    out["stale"] = m_projects.model_revision(project) != std::optional<uint64_t>(result->model_revision) ||
                   m_projects.custom_gcodes(project, plate) != std::optional<CustomGCode::Info>(result->custom_gcodes) ||
                   m_presets.generation(project) != result->preset_generation;
    return out;
}

std::optional<json> SliceService::gcode_lines(const std::string& project, int plate, uint64_t from, uint64_t count) const
{
    const auto result = find(project, plate);
    if (!result)
        return std::nullopt;
    const auto& ends  = result->lines_ends;
    json        lines = json::array();
    boost::nowide::ifstream in(result->gcode_path, std::ios::binary);
    from = std::max<uint64_t>(from, 1);
    for (uint64_t id = from; in && id < from + std::min(count, max_gcode_lines) && id <= ends.size(); ++id) {
        const size_t start = id == 1 ? 0 : ends[id - 2];
        size_t       end   = ends[id - 1];
        std::string  line(std::min(end > start ? end - start : 0, max_gcode_line_bytes), '\0');
        in.seekg(std::streamoff(start));
        in.read(line.data(), std::streamsize(line.size()));
        line.resize(size_t(std::max<std::streamsize>(in.gcount(), 0)));
        in.clear(); // a short read (a file changed behind our back) leaves the rest of the lines empty
        while (!line.empty() && (line.back() == '\n' || line.back() == '\r'))
            line.pop_back();
        lines.push_back(std::move(line));
    }
    return json{{"total", ends.size()}, {"from", from}, {"lines", std::move(lines)}};
}

// A print confirmation describes exactly the slices the operator reviewed.
// Null plate means every occupied printable plate, in the project's plate order.
json SliceService::print_plan(const std::string& project, const json& plate) const
{
    const auto scene = m_projects.scene(project);
    if (!scene)
        throw std::invalid_argument("No such project.");
    if (!plate.is_null() && (!plate.is_number_integer() || plate < 0 || plate >= (*scene)["plates"].size()))
        throw std::invalid_argument("No such plate.");
    std::set<int> occupied;
    for (const auto& object : (*scene)["objects"])
        for (const auto& instance : object["instances"])
            if (instance["printable"] == true && instance["plate"] >= 0)
                occupied.insert(instance["plate"].get<int>());

    json items = json::array();
    for (int index : occupied) {
        if (!plate.is_null() && plate != index)
            continue;
        const auto summary = result(project, index);
        json item = {{"plate", index}};
        if (summary["state"] != "done" || summary["stale"] == true)
            item["issue"] = "Slice this plate before printing.";
        else if (summary["printable"] != true)
            item["issue"] = "Resolve the slicing errors before printing.";
        else {
            item["slice_id"] = summary["slice_id"];
            item["name"] = summary["gcode_name"];
            item["time"] = summary["print_time"];
            item["has_thumbnail"] = summary["has_thumbnail"];
            item["weight_g"] = summary["filament_weight_g"];
            item["cost"] = summary["filament_cost"];
            item["warnings"] = summary["gcode_warnings"];
            item["materials"] = summary["materials"];
            item["bed_type"] = summary.at("bed_type");
            item["nozzle_diameters"] = summary["nozzle_diameters"];
        }
        items.push_back(std::move(item));
    }
    const auto printer = m_presets.project_state(project).at("printer");
    const auto& model = printer.at("model");
    json plan = {{"revision", (*scene)["revision"]}, {"plate", plate}, {"printer", printer.at("selected")},
            {"model_id", model.is_object() ? model.value("device_id", "") : ""},
            {"queue", bfs::path(m_print_queue).filename().string()}, {"items", items}};
    if (m_storage && m_storage->model() == plan.at("model_id") && !plate.is_null())
        plan["storage"] = m_storage->name();
    return plan;
}

std::string SliceService::queue_print(const std::string& project, const json& plan)
{
    if (m_print_queue.empty())
        throw std::invalid_argument("No print queue configured.");
    if (plan != print_plan(project, plan.at("plate")) || plan.at("items").empty())
        throw std::invalid_argument("The plate selection or slices changed. Review the print again.");
    std::vector<std::shared_ptr<const Result>> slices;
    for (const auto& item : plan.at("items")) {
        const auto slice = find(project, item.at("plate").get<int>());
        if (!slice || item.contains("issue") || slice->summary["slice_id"] != item.at("slice_id"))
            throw std::invalid_argument("Every plate needs a current printable slice.");
        slices.push_back(slice);
    }

    json info = {{"project", project}, {"plates", slices.size()}};
    return m_jobs.start("print", std::move(info),
                        [this, project, plan, slices = std::move(slices)](JobContext& ctx) {
        const bfs::path root(m_print_queue);
        const auto batch = bfs::unique_path("batch-%%%%%%%%%%%%%%%%").string();
        const auto staging = root / ("." + batch);
        if (!bfs::create_directory(staging))
            throw std::runtime_error("Cannot stage the print batch.");
        try {
            json manifest = plan;
            for (size_t i = 0; i < slices.size(); ++i) {
                ctx.throw_if_cancelled();
                ctx.progress(int(95 * i / slices.size()), "Preparing print queue");
                const auto file = "plate-" + std::to_string(plan["items"][i]["plate"].get<int>() + 1) + ".gcode";
                bfs::copy_file(slices[i]->gcode_path, staging / file);
                manifest["items"][i]["file"] = file;
            }
            save_string_file(staging / "manifest.json", manifest.dump(2));
            if (plan != print_plan(project, plan["plate"]))
                throw std::runtime_error("The project changed while preparing the print.");
            ctx.throw_if_cancelled();
            // The queue consumer sees the whole batch or none of it.
            bfs::rename(staging, root / batch);
        } catch (...) {
            boost::system::error_code ec;
            bfs::remove_all(staging, ec);
            throw;
        }
        return json{{"batch", batch}, {"plates", slices.size()}};
    });
}

static HttpResponse read_preview(const SliceService::Result& result, uint64_t start, uint64_t end, bool compress = false, bool pack = false)
{
    boost::nowide::ifstream in(result.toolpath_path, std::ios::binary);
    std::string bytes(end - start, '\0');
    if (!in.seekg(start).read(bytes.data(), bytes.size()))
        return HttpResponse::error(500, "io_error", "Cannot read the preview.");
    if (pack && pack_preview(bytes)) {
        // Not a Content-Encoding: a proxy such as Home Assistant's ingress would inflate it again.
        HttpResponse response{200, "application/octet-stream", std::move(bytes), {{"Cache-Control", "no-store"}}};
        response.headers.emplace_back("X-Orca-Pack", "shuffle76-zlib");
        return response;
    }
    return preview_response(std::move(bytes), compress);
}

void SliceService::add_routes(HttpServer& server)
{
    // Standalone inspection never registers a slice, print job or downloadable printer file.
    server.route("POST", "/api/v1/inspect-gcode", [this](const HttpRequest& req) {
        if (req.body.empty() || req.body.size() > 64 * 1024 * 1024 || req.body.find('\0') != std::string::npos)
            return HttpResponse::error(400, "bad_gcode", "Expected text G-code up to 64 MiB.");
        // The desktop parser changes the process-wide vendor flag when reading embedded presets.
        std::unique_lock lock(m_slice_mutex);
        const auto path = bfs::path(temporary_dir()) / bfs::unique_path("inspect-%%%%%%%%%%%%%%%%.gcode");
        struct Cleanup
        {
            bfs::path path;
            bool vendor;
            ~Cleanup()
            {
                GCodeProcessor::s_IsBBLPrinter = vendor;
                boost::system::error_code ec;
                bfs::remove(path, ec);
            }
        } cleanup{path, GCodeProcessor::s_IsBBLPrinter};
        try {
            boost::nowide::ofstream file(path.string(), std::ios::binary);
            file.write(req.body.data(), req.body.size());
            file.close();
            if (!file)
                return HttpResponse::error(500, "write_failed", "Cannot prepare G-code.");
            GCodeProcessor processor;
            processor.init_filament_maps_and_nozzle_type_when_import_only_gcode();
            processor.process_file(path.string());
            const auto& result = processor.get_result();
            if (std::none_of(result.moves.begin(), result.moves.end(), [](const auto& move) {
                    return move.type == EMoveType::Extrude;
                }))
                return HttpResponse::error(422, "bad_gcode", "No extrusion moves found.");
            auto colors = result.extruder_colors;
            if (colors.empty())
                colors.emplace_back("#21a5a8");
            // The desktop summary includes preparation and waits with no corresponding move.
            const auto seconds = result.print_statistics.modes[size_t(PrintEstimatedStatistics::ETimeMode::Normal)].time;
            const auto data = export_toolpaths(result, colors);
            return HttpResponse{200, "application/octet-stream",
                                std::string(reinterpret_cast<const char*>(data.data()), data.size()),
                                {{"Cache-Control", "no-store"}, {"X-Orca-Print-Time", std::to_string(seconds)}}};
        } catch (const std::exception&) {
            return HttpResponse::error(422, "bad_gcode", "Cannot read G-code.");
        }
    });

    server.route("POST", "/api/v1/projects/{id}/print-plan", [this](const HttpRequest& req) {
        try {
            const auto body = json::parse(req.body);
            return HttpResponse::json(200, print_plan(req.params.at("id"), body.at("plate")).dump());
        } catch (const std::exception& e) {
            return HttpResponse::error(400, "invalid_selection", e.what());
        }
    });
    server.route("GET", "/api/v1/bambu/storage", [storage = m_storage](const HttpRequest&) {
        json config = json::object();
        if (storage)
            config = {{"name", storage->name()}, {"model_id", storage->model()}};
        return HttpResponse::json(200, config.dump());
    });
    server.route("POST", "/api/v1/bambu/storage/{folder}", [this](const HttpRequest& req) {
        const auto& folder = req.params.at("folder");
        if (!m_storage || (folder != "prints" && folder != "timelapse"))
            return HttpResponse::error(404, "no_storage", "No such printer storage location.");
        const auto job = m_jobs.start("storage_list", {{"folder", folder}},
            [storage = m_storage, folder](JobContext& ctx) {
                const auto files = storage->list(folder == "timelapse", ctx);
                json result = {{"folder", folder}, {"files", files}};
                // Only return a listing that can be represented as UTF-8 in the event stream.
                if (result.dump().size() > 256 * 1024)
                    throw std::runtime_error("Printer directory listing is too large.");
                return result;
            });
        return HttpResponse::json(202, json{{"job", job}}.dump());
    });
    server.route("POST", "/api/v1/projects/{id}/bambu/upload", [this](const HttpRequest& req) {
        if (req.content_type.substr(0, req.content_type.find(';')) != "application/json")
            return HttpResponse::error(415, "bad_request", "Expected application/json.");
        try {
            const auto reviewed = json::parse(req.body);
            const auto& id = req.params.at("id");
            const auto plan = print_plan(id, reviewed.at("plate"));
            if (plan != reviewed || !plan.contains("storage") || plan.at("items").size() != 1 ||
                !plan.at("items")[0].contains("slice_id"))
                throw std::invalid_argument("Review one current plate with a matching storage destination.");
            const auto& item = plan.at("items")[0];
            const auto job = archive_job(id, item.at("plate").get<int>(), item.at("slice_id").get<std::string>(), m_storage);
            return HttpResponse::json(202, json{{"job", job}}.dump());
        } catch (const json::exception&) {
            return HttpResponse::error(400, "bad_request", "Expected a reviewed plate.");
        } catch (const std::invalid_argument& e) {
            return HttpResponse::error(409, "upload_refused", e.what());
        }
    });
    server.route("POST", "/api/v1/projects/{id}/print", [this](const HttpRequest& req) {
        if (req.content_type.substr(0, req.content_type.find(';')) != "application/json")
            return HttpResponse::error(415, "bad_request", "Expected application/json.");
        try {
            const auto job = queue_print(req.params.at("id"), json::parse(req.body));
            return HttpResponse::json(202, json{{"job", job}}.dump());
        } catch (const std::exception& e) {
            return HttpResponse::error(409, "print_refused", e.what());
        }
    });

    // Wraps a handler of one project's plate, which reads {id} and {plate} from the path.
    auto plate_request_route = [](auto handler) {
        return [handler](const HttpRequest& req) {
            int plate = 0;
            try {
                plate = parse_plate(req.params.at("plate"));
            } catch (const std::exception&) {
                return HttpResponse::error(400, "bad_request", "Plates are numbered from 1.");
            }
            return handler(req, req.params.at("id"), plate);
        };
    };
    auto plate_route = [plate_request_route](auto handler) {
        return plate_request_route([handler](const HttpRequest&, const std::string& project, int plate) { return handler(project, plate); });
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

    const std::string archive = "/api/v1/projects/{id}/plates/{plate}/sliced/{slice}";
    server.route("POST", archive, plate_request_route([this](const HttpRequest& req, const std::string& project, int plate) {
        try {
            const auto job = export_archive(project, plate, req.params.at("slice"));
            return HttpResponse::json(202, json{{"job", job}}.dump());
        } catch (const std::invalid_argument& e) {
            return HttpResponse::error(409, "slice_changed", e.what());
        }
    }));
    server.route("GET", archive + "/thumbnail", plate_request_route([this](const HttpRequest& req, const std::string& project, int plate) {
        const auto source = find(project, plate);
        const auto info = result(project, plate);
        if (!source || source->summary.at("slice_id") != req.params.at("slice") ||
            info.value("stale", true) || info.at("slice_id") != source->summary.at("slice_id"))
            return HttpResponse::error(409, "slice_changed", "The slice has changed.");
        if (source->thumbnail.empty())
            return HttpResponse::error(404, "no_preview", "No preview for this slice.");
        return HttpResponse{200, "image/png", source->thumbnail, {{"Cache-Control", "no-store"}}};
    }));
    server.route("GET", archive, plate_request_route([this](const HttpRequest& req, const std::string& project, int plate) {
        const auto source = find(project, plate);
        const auto info = result(project, plate);
        if (!source || source->summary.at("slice_id") != req.params.at("slice") ||
            info.value("stale", true) || info.at("slice_id") != source->summary.at("slice_id"))
            return HttpResponse::error(409, "slice_changed", "The slice has changed.");
        if (!source->archive_ready)
            return HttpResponse::error(404, "not_exported", "Export the sliced plate first.");
        boost::nowide::ifstream in(source->gcode_path + ".3mf", std::ios::binary);
        if (!in)
            return HttpResponse::error(500, "io_error", "Cannot read the sliced plate.");
        HttpResponse res{200, "model/3mf", std::string(std::istreambuf_iterator<char>(in), {}), {}};
        res.headers.emplace_back("Content-Disposition", "attachment; filename=\"" + source->gcode_name + ".3mf\"");
        res.headers.emplace_back("Cache-Control", "no-store");
        return res;
    }));

    server.route("GET", "/api/v1/projects/{id}/plates/{plate}/gcode", plate_route([this](const std::string& project, int plate) {
        const auto result = find(project, plate);
        if (!result)
            return HttpResponse::error(404, "not_sliced", "The plate has not been sliced.");
        const auto current = this->result(project, plate);
        if (current.value("stale", true) || current.at("slice_id") != result->summary.at("slice_id"))
            return HttpResponse::error(409, "slice_changed", "Slice this plate again before downloading.");
        boost::nowide::ifstream in(result->gcode_path, std::ios::binary);
        if (!in)
            return HttpResponse::error(500, "io_error", "Cannot read the G-code.");
        HttpResponse res{200, "text/x-gcode", std::string(std::istreambuf_iterator<char>(in), {}), {}};
        res.headers.emplace_back("Content-Disposition", "attachment; filename=\"" + result->gcode_name + "\"");
        return res;
    }));

    server.route("GET", "/api/v1/projects/{id}/plates/{plate}/gcode/lines",
                 plate_request_route([this](const HttpRequest& req, const std::string& project, int plate) {
                     // ?from=N&count=M, both whole numbers.
                     uint64_t from = 1, count = max_gcode_lines;
                     for (size_t start = 0; start < req.query.size();) {
                         const size_t      end  = std::min(req.query.find('&', start), req.query.size());
                         const std::string pair = req.query.substr(start, end - start);
                         start                  = end + 1;
                         const size_t      eq   = pair.find('=');
                         const std::string key  = pair.substr(0, eq);
                         if (key != "from" && key != "count")
                             continue;
                         const std::string value = eq == std::string::npos ? std::string() : pair.substr(eq + 1);
                         if (value.empty() || value.size() > 18 || value.find_first_not_of("0123456789") != std::string::npos)
                             return HttpResponse::error(400, "bad_request", "from and count are whole numbers.");
                         (key == "from" ? from : count) = std::stoull(value);
                     }
                     const auto lines = gcode_lines(project, plate, from, count);
                     if (!lines)
                         return HttpResponse::error(404, "not_sliced", "The plate has not been sliced.");
                     return HttpResponse::json(200, lines->dump());
                 }));

    server.route("GET", "/api/v1/projects/{id}/plates/{plate}/preview/{slice}/{section}",
                 plate_request_route([this](const HttpRequest& req, const std::string& project, int plate) {
                     const auto source = find(project, plate);
                     if (!source || source->summary["slice_id"] != req.params.at("slice"))
                         return HttpResponse::error(409, "slice_changed", "The plate has been sliced again.");
                     const auto& section = req.params.at("section");
                     const bool compress = req.query == "deflate=1";
                     if (section == "overview" && !source->overview.empty())
                         return preview_response(source->overview, compress);
                     if (!section.empty() && section.size() <= 9 && section.find_first_not_of("0123456789") == std::string::npos &&
                         source->summary.contains("preview_pages")) {
                         const auto& pages = source->summary.at("preview_pages");
                         const size_t index = std::stoul(section);
                         if (index < pages.size())
                             return preview_page(*source, pages.at(index), compress);
                     }
                     return HttpResponse::error(404, "not_found", "No such preview section.");
                 }));

    server.route("GET", "/api/v1/projects/{id}/plates/{plate}/toolpaths/{slice}/{chunk}",
                 plate_request_route([this](const HttpRequest& req, const std::string& project, int plate) {
                     const auto result = find(project, plate);
                     if (!result || result->summary["slice_id"] != req.params.at("slice"))
                         return HttpResponse::error(409, "slice_changed", "The plate has been sliced again.");
                     const auto& text = req.params.at("chunk");
                     if (text.empty() || text.size() > 9 || text.find_first_not_of("0123456789") != std::string::npos)
                         return HttpResponse::error(400, "bad_chunk", "Expected a chunk number.");
                     const size_t i = std::stoul(text);
                     if (i >= result->chunk_ends.size())
                         return HttpResponse::error(404, "not_found", "No such preview chunk.");
                     // pack=1 sends the chunk as packed data; &count=N (2 to 16) adds the N-1 chunks after it, in one
                     // request, because every request costs a round trip through Home Assistant's ingress.
                     bool pack = req.query == "pack=1";
                     size_t count = 1;
                     if (req.query.rfind("pack=1&count=", 0) == 0) {
                         const auto digits = req.query.substr(13);
                         if (digits.empty() || digits.size() > 2 || digits.find_first_not_of("0123456789") != std::string::npos)
                             return HttpResponse::error(400, "bad_count", "Expected 1 to 16 chunks.");
                         pack = true;
                         count = std::stoul(digits);
                     }
                     if (count < 1 || count > 16 || i + count > result->chunk_ends.size())
                         return HttpResponse::error(400, "bad_count", "Expected 1 to 16 chunks that exist.");
                     return read_preview(*result, i ? result->chunk_ends[i - 1] : 0, result->chunk_ends[i + count - 1], req.query == "deflate=1", pack);
                 }));

    server.route("GET", "/api/v1/projects/{id}/plates/{plate}/toolpaths", plate_route([this](const std::string& project, int plate) {
        const auto result = find(project, plate);
        if (!result)
            return HttpResponse::error(404, "not_sliced", "The plate has not been sliced.");
        if (result->chunk_ends.back() > (192u << 20))
            return HttpResponse::error(413, "use_chunks", "Use chunked preview downloads for this plate.");
        return read_preview(*result, 0, result->chunk_ends.back());
    }));
}

}} // namespace Slic3r::Web
