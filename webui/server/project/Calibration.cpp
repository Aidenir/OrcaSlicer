#include "Calibration.hpp"
#include "PlateLayout.hpp"
#include "libslic3r/Flow.hpp"
#include <algorithm>
#include <cmath>
#include "libslic3r/Model.hpp"
#include "libslic3r/Format/DRC.hpp"
#include "libslic3r/TriangleMeshSlicer.hpp"
#include "libslic3r/Utils.hpp"

namespace Slic3r::Web {
namespace {
void check(bool valid, const char* message)
{
    if (!valid)
        throw std::invalid_argument(message);
}

void flow(Model& samples, bool fine)
{
    auto path = resources_dir() + "/calib/filament_flow/flowrate-test-pass" + (fine ? "2" : "1") + ".3mf";
    DynamicPrintConfig file;
    ConfigSubstitutionContext substitutions(ForwardCompatibilitySubstitutionRule::EnableSilent);
    samples = Model::read_from_file(path, &file, &substitutions, LoadStrategy::LoadModel | LoadStrategy::AddDefaultInstances);
    check(!samples.objects.empty(), "Flow samples are unavailable.");
    for (auto* obj : samples.objects) {
        check(obj->name.rfind("flowrate_", 0) == 0 && obj->name.size() > 9, "Missing flow modifier.");
        auto modifier = obj->name.substr(9);
        if (modifier.front() == 'm')
            modifier.front() = '-';
        auto& c = obj->config;
        c.set_key_value("print_flow_ratio", new ConfigOptionFloat(1. + std::stod(modifier) / 100.));
        c.set_key_value("wall_loops", new ConfigOptionInt(1));
        c.set_key_value("only_one_wall_top", new ConfigOptionBool(true));
        c.set_key_value("top_shell_layers", new ConfigOptionInt(5));
        c.set_key_value("bottom_shell_layers", new ConfigOptionInt(2));
        c.set_key_value("sparse_infill_density", new ConfigOptionPercent(35));
        c.set_key_value("sparse_infill_pattern", new ConfigOptionEnum<InfillPattern>(ipRectilinear));
        c.set_key_value("calib_flowrate_topinfill_special_order", new ConfigOptionBool(true));
        c.set_key_value("ironing_type", new ConfigOptionEnum<IroningType>(IroningType::NoIroning));
        obj->ensure_on_bed();
    }
}

void tower(Model& samples, Calib_Params& p, const DynamicPrintConfig& config)
{
    const bool volume = p.mode == CalibMode::Calib_Vol_speed_Tower;
    const bool vfa    = p.mode == CalibMode::Calib_VFA_Tower;
    bool temp = p.mode == CalibMode::Calib_Temp_Tower;
    bool pa   = p.mode == CalibMode::Calib_PA_Tower;
    check(check_calib_params(p, config) == CalibParamsError::None && p.step > 0 && p.start >= 0 &&
              p.end <= (volume ? 200 :
                        vfa ? 1000 :
                        temp ? 500 :
                        pa   ? 2 :
                               10),
          "Invalid calibration range.");
    if (temp) {
        check(std::fmod(p.start, 5) == 0 && std::fmod(p.end, 5) == 0, "Temperatures must be multiples of 5 °C.");
        const auto* lo = config.option<ConfigOptionInts>("nozzle_temperature_range_low");
        const auto* hi = config.option<ConfigOptionInts>("nozzle_temperature_range_high");
        check(lo && hi && p.start <= hi->get_at(0) && p.end >= lo->get_at(0), "Temperature outside filament range.");
    }
    const auto path = resources_dir() + "/calib/" +
                      (volume ? "volumetric_speed/SpeedTestStructure.drc" :
                       vfa ? "vfa/vfa.drc" :
                       temp ? "temperature_tower/temperature_tower.drc" :
                       pa   ? "pressure_advance/tower_with_seam.drc" :
                              "retraction/retraction_tower.drc");
    TriangleMesh mesh;
    check(load_drc(path.c_str(), &mesh) && !mesh.empty(), "Missing calibration tower.");
    auto box      = mesh.bounding_box();
    double bottom = temp ? (500 - p.start) * 2 + EPSILON : 0;
    double top    = volume ? (p.end - p.start + 1) / p.step :
                    vfa ? vfa_base_block_height * ((p.end - p.start) / p.step + 1) - EPSILON :
                    temp ? (500 - p.end) * 2 + 10 - EPSILON :
                    pa   ? std::ceil((p.end - p.start) / p.step) + 1 :
                           1.4 + (p.end - p.start) / p.step - EPSILON;
    check(top <= box.size().z() + 0.01 && top > bottom, "Too many steps for this tower.");
    indexed_triangle_set result;
    if (top < box.size().z()) {
        cut_mesh(mesh.its, box.min.z() + top, nullptr, &result);
        mesh = TriangleMesh(std::move(result));
    }
    if (bottom > 0) {
        indexed_triangle_set upper;
        cut_mesh(mesh.its, box.min.z() + bottom, &upper, nullptr);
        mesh = TriangleMesh(std::move(upper));
    }
    check(!mesh.empty(), "Empty calibration tower.");
    auto* obj = samples.add_object(volume ? "Max volumetric speed" : vfa ? "VFA" :
                                    temp ? "Temperature tower" : pa ? "Pressure advance tower" : "Retraction tower", "", std::move(mesh));
    if (volume) {
        const double scale = (plate_layout(config, 1).width() - 10) / box.size().x();
        check(scale > 0, "Insufficient space for calibration brim.");
        if (scale < 1)
            obj->scale(scale, 1, 1);
    }
    obj->center_around_origin();
    obj->add_instance();
    obj->ensure_on_bed();
    auto& c = obj->config;
    c.set_key_value("alternate_extra_wall", new ConfigOptionBool(false));
    c.set_key_value("seam_slope_type", new ConfigOptionEnum<SeamScarfType>(SeamScarfType::None));
    c.set_key_value("brim_type", new ConfigOptionEnum<BrimType>(pa ? btEar : btOuterOnly));
    c.set_key_value("brim_width", new ConfigOptionFloat(pa ? 6 : 5));
    c.set_key_value("brim_object_gap", new ConfigOptionFloat(0));
    if (volume || vfa) {
        c.set_key_value("brim_type", new ConfigOptionEnum<BrimType>(volume ? btOuterAndInner : btOuterOnly));
        c.set_key_value("brim_width", new ConfigOptionFloat(volume ? 5 : 3));
    }
    if (pa) {
        c.set_key_value("wall_loops", new ConfigOptionInt(2));
        c.set_key_value("seam_position", new ConfigOptionEnum<SeamPosition>(spRear));
        c.set_key_value("top_shell_layers", new ConfigOptionInt(0));
        c.set_key_value("bottom_shell_layers", new ConfigOptionInt(0));
        c.set_key_value("sparse_infill_density", new ConfigOptionPercent(0));
    }
}
} // namespace

void generate_calibration(const Calibrate& op, Model& model, int& plates, Towers& towers, const DynamicPrintConfig& config)
{
    check(plates < MAX_PLATES, "Plate limit reached.");
    check(!config.has("belt_printer") || !config.opt_bool("belt_printer"), "Calibration needs a flat bed.");
    const auto& a = op.args;
    auto kind     = a.at("kind").get<std::string>();
    Model samples;
    Calib_Params params;
    if (kind == "flow" || kind == "fine")
        flow(samples, kind == "fine");
    else {
        check(kind == "temperature" || kind == "pressure" || kind == "retraction" ||
                  kind == "volumetric" || kind == "vfa", "Unknown calibration.");
        params.mode                = kind == "volumetric" ? CalibMode::Calib_Vol_speed_Tower :
                                     kind == "vfa" ? CalibMode::Calib_VFA_Tower :
                                     kind == "temperature" ? CalibMode::Calib_Temp_Tower :
                                     kind == "pressure"    ? CalibMode::Calib_PA_Tower :
                                                             CalibMode::Calib_Retraction_tower;
        params.start               = a.at("start").get<double>();
        params.end                 = a.at("end").get<double>();
        params.step                = kind == "temperature" ? 5 : a.at("step").get<double>();
        params.nozzle_based_resize = false;
        tower(samples, params, config);
    }
    const auto current = plate_layout(config, plates);
    const auto next    = current.with_count(plates + 1);
    samples.center_instances_around_point(next.center(plates));
    for (auto* obj : samples.objects)
        for (size_t i = 0; i < obj->instances.size(); ++i)
            check(fits(obj->instance_bounding_box(i), next, plates), "Calibration model exceeds the bed.");
    set_plate_count(model, current, plates + 1);
    ++plates;
    for (auto* obj : samples.objects) {
        auto* added = model.add_object(*obj);
        if (params.mode != CalibMode::Calib_None)
            towers.emplace(added->id().id, params);
    }
}

void configure_calibration(Calib_Params& p, DynamicPrintConfig& config)
{
    if (p.mode == CalibMode::Calib_None)
        return;
    config.set_key_value("enable_wrapping_detection", new ConfigOptionBool(false));
    config.set_key_value("max_volumetric_extrusion_rate_slope", new ConfigOptionFloat(0));
    const bool volume = p.mode == CalibMode::Calib_Vol_speed_Tower;
    if (volume || p.mode == CalibMode::Calib_VFA_Tower) {
        // Keep the project presets untouched. These overrides apply to this tower only.
        config.set_key_value("spiral_mode", new ConfigOptionBool(true));
        config.set_key_value("timelapse_type", new ConfigOptionEnum<TimelapseType>(tlTraditional));
        config.set_key_value("wall_loops", new ConfigOptionInt(1));
        config.set_key_value("alternate_extra_wall", new ConfigOptionBool(false));
        config.set_key_value("top_shell_layers", new ConfigOptionInt(0));
        config.set_key_value("bottom_shell_layers", new ConfigOptionInt(volume ? 0 : 1));
        config.set_key_value("sparse_infill_density", new ConfigOptionPercent(0));
        config.set_key_value("precise_z_height", new ConfigOptionBool(false));
        config.set_key_value("detect_thin_wall", new ConfigOptionBool(false));
        config.set_key_value("resonance_avoidance", new ConfigOptionBool(false));
        config.set_key_value("enable_overhang_speed", new ConfigOptionBoolsNullable(1, false));
        config.set_key_value("slow_down_layer_time", new ConfigOptionFloats{0.});
        p.nozzle_based_resize = false;
    }
    if (volume) {
        // Plater::calib_max_vol_speed converts the requested flow to a speed ramp.
        const double nozzle = config.option<ConfigOptionFloats>("nozzle_diameter")->get_at(0);
        const double width = nozzle * 1.75, height = nozzle * 0.8;
        const double ratio = config.option<ConfigOptionFloatsNullable>("filament_flow_ratio")->get_at(0);
        const double area = Flow(width, height, nozzle).mm3_per_mm() * ratio;
        check(std::isfinite(area) && area > 0, "Invalid filament flow ratio.");
        p.start /= area;
        p.end /= area;
        p.step /= area;
        config.set_key_value("layer_height", new ConfigOptionFloat(height));
        config.set_key_value("outer_wall_line_width", new ConfigOptionFloatOrPercent(width, false));
        config.set_key_value("spiral_starting_flow_ratio", new ConfigOptionFloat(1));
        for (auto& h : config.option<ConfigOptionFloats>("max_layer_height")->values)
            h = std::max(h, height);
        auto& limit = config.option<ConfigOptionFloats>("filament_max_volumetric_speed")->values.at(0);
        limit = std::max(limit, 200.);
    }
    if (p.mode == CalibMode::Calib_Temp_Tower) {
        const auto* lo = config.option<ConfigOptionInts>("nozzle_temperature_range_low");
        const auto* hi = config.option<ConfigOptionInts>("nozzle_temperature_range_high");
        check(lo && hi && p.start <= hi->get_at(0) && p.end >= lo->get_at(0), "Temperature outside filament range.");
        for (auto key : {"nozzle_temperature", "nozzle_temperature_initial_layer"})
            config.option<ConfigOptionInts>(key)->values.at(0) = int(p.start);
    }
    if (p.mode == CalibMode::Calib_Retraction_tower) {
        config.set_key_value("wipe_inward", new ConfigOptionBool(false));
        config.set_key_value("retract_after_outer_wall", new ConfigOptionBool(false));
        config.set_key_value("use_firmware_retraction", new ConfigOptionBool(false));
    }
}
} // namespace Slic3r::Web
