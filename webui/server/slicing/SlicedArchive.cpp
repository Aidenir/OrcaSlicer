#include "SlicedArchive.hpp"
#include "events/JobRegistry.hpp"
#include "project/PlateLayout.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/GCode/ThumbnailData.hpp"
#include "libslic3r/Color.hpp"
#include "libslic3r/Format/bbs_3mf.hpp"
#include "libslic3r/GCode/GCodeStatistics.hpp"
#include "libslic3r/GCode/Thumbnails.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/Print.hpp"
#include "libslic3r/Utils.hpp"

#include <boost/nowide/fstream.hpp>
#include <algorithm>
#include <cmath>
#include <iomanip>
#include <vector>
#include <limits>
#include <sstream>

namespace Slic3r { namespace Web {

struct ArchiveMetadata {
    PlateData plate;
    PlateBBoxData bounds;
};

std::shared_ptr<ArchiveMetadata> archive_metadata(Print& print, GCodeProcessorResult& processed, const std::string& rgba)
{
    auto archive = std::make_shared<ArchiveMetadata>();
    archive->bounds = first_layer_bounds(print, processed);
    auto* data = &archive->plate;
    if (!rgba.empty()) {
        data->plate_thumbnail.set(512, 512);
        data->plate_thumbnail.pixels.assign(rgba.begin(), rgba.end());
    }
    data->parse_filament_info(&processed);
    data->is_sliced_valid = true;
    data->is_support_used = print.is_support_used();
    data->toolpath_outside = processed.toolpath_outside;
    data->timelapse_warning_code = processed.timelapse_warning_code;
    data->is_label_object_enabled = processed.label_object_enabled;
    data->limit_filament_maps = processed.limit_filament_maps;
    data->layer_filaments = processed.layer_filaments;
    data->filament_change_sequence = processed.filament_change_sequence;
    data->nozzle_change_sequence = processed.nozzle_change_sequence;
    data->optimal_assignment = processed.optimal_assignment;
    data->first_layer_time = std::to_string(processed.initial_layer_time);
    data->statistics = gcode_statistics_json(processed);
    const auto normal = size_t(PrintEstimatedStatistics::ETimeMode::Normal);
    data->gcode_prediction = std::to_string(int(processed.print_statistics.modes[normal].time));
    std::ostringstream weight;
    weight.imbue(std::locale::classic());
    weight << std::fixed << std::setprecision(2) << print.print_statistics().total_weight;
    data->gcode_weight = weight.str();
    for (auto fid : processed.used_mixed_filaments) {
        PlateMixedFilamentInfo mixed;
        mixed.id = int(fid) + 1;
        const auto& cfg = print.config();
        if (fid < cfg.filament_type.values.size())
            mixed.type = cfg.filament_type.values[fid];
        if (fid < cfg.filament_colour.values.size())
            mixed.color = cfg.filament_colour.values[fid];
        if (fid < cfg.filament_mixed_components.values.size())
            mixed.components = cfg.filament_mixed_components.values[fid];
        data->mixed_filaments_info.push_back(std::move(mixed));
    }
    return archive;
}

namespace {

// A headless orthographic preview. ThumbnailData uses bottom-up RGBA, like the desktop framebuffer.
void render_plate(ThumbnailData& image, const Model& model, const DynamicPrintConfig& config, JobContext& ctx, int side,
                  ThumbnailData* pick = nullptr)
{
    image.set(side, side);
    std::vector<float> depth(side * side, -std::numeric_limits<float>::infinity());
    const auto& colors = config.option<ConfigOptionStrings>("filament_colour")->values;
    Matrix3d view = Matrix3d::Identity();
    Eigen::AlignedBox3d bounds;
    if (pick) {
        // Desktop Top_Plate frames the whole bed. Both images share the same depth test.
        const auto bed = plate_layout(config, 1).box;
        bounds.extend(Vec3d(bed.min.x(), bed.min.y(), 0));
        bounds.extend(Vec3d(bed.max.x(), bed.max.y(), 0));
        pick->set(side, side);
        std::fill(pick->pixels.begin(), pick->pixels.end(), 0);
        std::fill(image.pixels.begin(), image.pixels.end(), 0);
    } else {
        const Vec3d eye = Vec3d(1, -2, 1.6).normalized();
        const Vec3d right = Vec3d::UnitZ().cross(eye).normalized();
        view.row(0) = right.transpose();
        view.row(1) = eye.cross(right).transpose();
        view.row(2) = eye.transpose();
        for (const auto* object : model.objects)
            for (const auto* instance : object->instances)
                if (instance->is_printable())
                    for (const auto* volume : object->volumes) {
                        if (!volume->is_model_part())
                            continue;
                        const auto transform = instance->get_matrix() * volume->get_matrix();
                        for (const auto& vertex : volume->mesh().its.vertices)
                            bounds.extend(view * (transform * vertex.cast<double>()));
                    }
    }
    if (bounds.isEmpty() || !bounds.sizes().allFinite() || bounds.sizes().head<2>().maxCoeff() <= 0)
        throw std::runtime_error("No printable geometry for the thumbnail.");
    const double scale = (pick ? 1.0 : 0.9) * side / bounds.sizes().head<2>().maxCoeff();
    const Vec3d light = Vec3d(-0.4, 0.6, 0.7).normalized();
    for (const auto* object : model.objects)
        for (const auto* instance : object->instances) {
            if (!instance->is_printable())
                continue;
            for (const auto* volume : object->volumes) {
                if (!volume->is_model_part())
                    continue;
                ColorRGB color = ColorRGB::BLUEISH();
                const auto filament = size_t(std::max(1, volume->extruder_id()) - 1);
                if (filament < colors.size())
                    decode_color(colors[filament], color);
                const auto transform = instance->get_matrix() * volume->get_matrix();
                const auto& mesh = volume->mesh().its;
                auto project = [&](int i) -> Vec3d {
                    return (view * (transform * mesh.vertices[i].cast<double>()) - bounds.center()) * scale +
                           Vec3d(side / 2, side / 2, 0);
                };
                size_t count = 0;
                for (const auto& face : mesh.indices) {
                    if ((count++ % 1024) == 0)
                        ctx.throw_if_cancelled();
                    const Vec3d a = project(face[0]), b = project(face[1]), c = project(face[2]);
                    const Vec3d u = b - a, v = c - a, normal = u.cross(v);
                    if (std::abs(normal.z()) < 1e-10)
                        continue;
                    const Vec3d lo = a.cwiseMin(b).cwiseMin(c), hi = a.cwiseMax(b).cwiseMax(c);
                    const double shade = 0.42 + 0.58 * std::max(0., std::copysign(1., normal.z()) * normal.normalized().dot(light));
                    for (int y = std::max(0, int(lo.y())); y <= std::min(side - 1, int(hi.y())); ++y)
                        for (int x = std::max(0, int(lo.x())); x <= std::min(side - 1, int(hi.x())); ++x) {
                            const double dx = x + 0.5 - a.x(), dy = y + 0.5 - a.y();
                            const double s = (dx * v.y() - dy * v.x()) / normal.z();
                            const double t = (dy * u.x() - dx * u.y()) / normal.z();
                            if (s < 0 || t < 0 || s + t > 1)
                                continue;
                            const float z = float(a.z() + s * u.z() + t * v.z());
                            const int pixel = y * side + x;
                            if (z <= depth[pixel])
                                continue;
                            depth[pixel] = z;
                            auto* rgba = image.pixels.data() + 4 * pixel;
                            for (int channel = 0; channel < 3; ++channel)
                                rgba[channel] = static_cast<unsigned char>(shade * color.data()[channel] * 255);
                            rgba[3] = 255;
                            if (pick) {
                                // GLCanvas3D encodes the instance identify_id in RGB, low byte first.
                                const auto id = instance->id().id;
                                auto* code = pick->pixels.data() + 4 * pixel;
                                for (int channel = 0; channel < 3; ++channel)
                                    code[channel] = static_cast<unsigned char>(id >> (8 * channel));
                                code[3] = 255;
                            }
                        }
                }
            }
        }
}

} // namespace

// Render while the slice still owns its model, without building a 3MF just to review a plate.
std::string review_thumbnail(const Model& model, const DynamicPrintConfig& config, JobContext& ctx)
{
    ThumbnailData preview;
    render_plate(preview, model, config, ctx, 144);
    auto png = GCodeThumbnails::compress_thumbnail(preview, GCodeThumbnailsFormat::PNG);
    if (!png || !png->data || !png->size)
        return {};
    return {static_cast<const char*>(png->data), png->size};
}

void write_sliced_archive(const std::string& path, const std::string& gcode, int plate, const ArchiveMetadata& metadata,
                          Model& model, DynamicPrintConfig& config, const DynamicPrintConfig& overrides,
                          const std::string& printer, JobContext& ctx, bool report_progress)
{
    // The writer indexes thumbnails by position and rewrites gcode_file to the path inside the zip.
    std::vector<PlateData> plates(plate + 1);
    auto& data = plates.back();
    data = metadata.plate;
    auto bounds = metadata.bounds;
    if (bounds.is_valid())
        data.pattern_bbox_file = "valid_pattern_bbox";
    data.gcode_file = gcode;
    data.printer_model_id = printer;
    data.config.apply(overrides);
    data.nozzle_diameters = config.option("nozzle_diameter")->serialize();
    for (size_t i = 0; i < model.objects.size(); ++i)
        for (size_t j = 0; j < model.objects[i]->instances.size(); ++j)
            data.objects_and_instances.emplace_back(i, j);

    const auto& colors = config.option<ConfigOptionStrings>("filament_colour")->values;
    const auto* ids = config.option<ConfigOptionStrings>("filament_ids");
    nlohmann::json catalog;
    const bool bambu = config.opt_string("printer_model").rfind("Bambu Lab", 0) == 0;
    if (bambu) {
        boost::nowide::ifstream file(resources_dir() + "/printers/bambu_filament_ids.json");
        if (file)
            catalog = nlohmann::json::parse(file, nullptr, false);
    }
    for (auto& info : data.slice_filaments_info) {
        std::string display;
        info.type = config.get_filament_type(display, info.id);
        info.color = info.id < colors.size() ? colors[info.id] : "#FFFFFF";
        bounds.filament_ids.push_back(info.id);
        bounds.filament_colors.push_back(info.color);
        if (ids && info.id < ids->values.size())
            info.filament_id = ids->values[info.id];
        if (catalog.contains("filaments") && catalog.at("filaments").contains(info.filament_id))
            info.filament_id = catalog.at("filaments").at(info.filament_id).value("bambu_id", info.filament_id);
    }
    if (report_progress) ctx.progress(15, "Rendering plate thumbnail");
    if (!data.plate_thumbnail.is_valid())
        render_plate(data.plate_thumbnail, model, config, ctx, 512);
    StoreParams params;
    ThumbnailData top, pick, unused;
    if (bambu && data.is_label_object_enabled) {
        render_plate(top, model, config, ctx, 512, &pick);
        // As in PartPlateList, these markers make the writer include the plate-relative paths.
        data.top_file = "valid_top";
        data.pick_file = "valid_pick";
        params.top_thumbnail_data.resize(plate, &unused);
        params.pick_thumbnail_data.resize(plate, &unused);
        params.top_thumbnail_data.push_back(&top);
        params.pick_thumbnail_data.push_back(&pick);
    }
    params.model = &model;
    params.config = &config;
    params.path = path;
    params.export_plate_idx = plate;
    params.strategy = SaveStrategy::Silence | SaveStrategy::SkipModel | SaveStrategy::WithGcode | SaveStrategy::SkipAuxiliary;
    PlateBBoxData empty;
    for (int i = 0; i <= plate; ++i) {
        params.id_bboxes.push_back(i == plate ? &bounds : &empty);
        plates[i].plate_index = i;
        params.plate_data_list.push_back(&plates[i]);
        params.thumbnail_data.push_back(&plates[i].plate_thumbnail);
    }
    params.proFn = [&](int, int, int, bool& cancel) { cancel = ctx.cancelled(); };
    if (report_progress) ctx.progress(50, "Writing sliced 3MF");
    const bool saved = store_bbs_3mf(params);
    ctx.throw_if_cancelled();
    if (!saved)
        throw std::runtime_error("Cannot write the sliced 3MF.");
}

}} // namespace Slic3r::Web
