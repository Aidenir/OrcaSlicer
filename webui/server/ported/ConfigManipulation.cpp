// Ported from src/slic3r/GUI/ConfigManipulation.cpp
// Global FFF process, first extruder (the variant edited by SettingsTabs).
#include "presets/ConfigManipulation.hpp"

#include "libslic3r/BeltBrim.hpp"
#include "libslic3r/FilamentMixer.hpp"
#include "libslic3r/PresetBundle.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r/Utils.hpp"

#include <nlohmann/json.hpp>
#include <algorithm>
#include <cmath>
#include <fstream>
#include <set>
#include <string>

namespace Slic3r::Web {
using nlohmann::json;

static bool supports_wrapping(PresetBundle& bundle)
{
    const auto model = bundle.printers.get_edited_preset().get_printer_type(&bundle);
    if (model.empty() || model.find_first_of("/\\") != std::string::npos)
        return false;
    std::ifstream file(resources_dir() + "/printers/" + model + ".json");
    if (!file)
        return false;
    const auto data = json::parse(file, nullptr, false);
    return data.contains("00.00.00.00") && data["00.00.00.00"].contains("support_wrapping_detection") &&
           data["00.00.00.00"]["support_wrapping_detection"] == true;
}

void process_toggles(PresetBundle& bundle, DynamicPrintConfig& candidate, json& out)
{
    auto* config = &candidate;
    auto* preset_bundle = &bundle;
    const bool is_BBL_Printer = bundle.is_bbl_vendor();
    constexpr int variant_index = 0;
    constexpr bool is_global_config = true;
    auto record = [](json& fields) {
        return [&fields](const std::string& key, bool on, int = -1, const std::string& reason = {}) {
            if (on)
                fields.erase(key);
            else
                fields[key] = reason;
        };
    };
    auto toggle_field = record(out["disabled"] = json::object());
    auto toggle_line = record(out["hidden"] = json::object());


    const GCodeFlavor gcflavor = preset_bundle->printers.get_edited_preset().config.option<ConfigOptionEnum<GCodeFlavor>>("gcode_flavor")->value;

    // Orca: use booleans to avoid repeated comparisons with enum values
    const bool gcf_is_marlin_firmware = gcflavor == GCodeFlavor::gcfMarlinFirmware;
    const bool gcf_is_klipper = gcflavor == GCodeFlavor::gcfKlipper;

    // Belt printer: detect early since it affects multiple toggle decisions below.
    // `is_belt_tilted` is the stricter test that mirrors PrintObject::has_belt_brim():
    // only a tilted belt gets the belt-plane brim, while a belt printer with no
    // rotation is geometrically a flat bed and keeps the ordinary plate brim.
    bool is_belt_printer = false;
    bool is_belt_tilted  = false;
    {
        const auto &printer_cfg = preset_bundle->printers.get_edited_preset().config;
        const auto *belt_opt = printer_cfg.option<ConfigOptionBool>("belt_printer");
        if (belt_opt)
            is_belt_printer = belt_opt->value;
        const auto *axis  = printer_cfg.option<ConfigOptionEnum<BeltRotationAxis>>("belt_slice_rotation");
        const auto *angle = printer_cfg.option<ConfigOptionFloat>("belt_slice_rotation_angle");
        if (is_belt_printer && axis != nullptr && angle != nullptr) {
            // Same window as Print::has_tilted_belt(); shared constants so the GUI and
            // the backend cannot drift apart.
            const double tilt = std::abs(angle->value);
            is_belt_tilted = (axis->value == BeltRotationAxis::X || axis->value == BeltRotationAxis::Y)
                          && tilt >= BELT_BRIM_MIN_TILT_DEG && tilt <= BELT_BRIM_MAX_TILT_DEG;
        }
    }

    bool have_volumetric_extrusion_rate_slope = config->option<ConfigOptionFloat>("max_volumetric_extrusion_rate_slope")->value > 0;
    float have_volumetric_extrusion_rate_slope_segment_length = config->option<ConfigOptionFloat>("max_volumetric_extrusion_rate_slope_segment_length")->value;
    const std::string extrusion_smoothing_reason = "Set the maximum volumetric extrusion rate slope above zero to use extrusion rate smoothing.";
    toggle_field("enable_arc_fitting", !have_volumetric_extrusion_rate_slope && !is_belt_printer, -1, "Arc fitting is unavailable for belt printers and when extrusion rate smoothing is enabled.");
    toggle_line("max_volumetric_extrusion_rate_slope_segment_length", have_volumetric_extrusion_rate_slope, -1, extrusion_smoothing_reason);
    toggle_line("extrusion_rate_smoothing_external_perimeter_only", have_volumetric_extrusion_rate_slope, -1, extrusion_smoothing_reason);
    if(have_volumetric_extrusion_rate_slope) config->set_key_value("enable_arc_fitting", new ConfigOptionEnum<ArcFittingMode>(ArcFittingMode::Disabled));
    if(have_volumetric_extrusion_rate_slope_segment_length < 0.5) {
        config->set_key_value("max_volumetric_extrusion_rate_slope_segment_length", new ConfigOptionFloat(1));
    }

    bool have_perimeters = config->opt_int("wall_loops") > 0;
    const std::string wall_loops_reason = "Set wall loops above zero to use this setting.";
    for (auto el : { "extra_perimeters_on_overhangs", "ensure_vertical_shell_thickness", "detect_thin_wall", "detect_overhang_wall",
        "seam_position", "staggered_inner_seams", "wall_sequence", "outer_wall_line_width" })
        toggle_field(el, have_perimeters, -1, wall_loops_reason);
    for (auto el : { "inner_wall_speed", "outer_wall_speed", "small_perimeter_speed", "small_perimeter_threshold",
                     "inner_wall_volumetric_flow", "outer_wall_volumetric_flow" })
        toggle_field(el, have_perimeters, variant_index, wall_loops_reason);

    bool have_infill = config->option<ConfigOptionPercent>("sparse_infill_density")->value > 0;
    // sparse_infill_filament_id uses the same logic as in Print::extruders()
    for (auto el : { "sparse_infill_pattern", "infill_combination", "fill_multiline","infill_direction",
                     "infill_complete_top",
        "minimum_sparse_infill_area", "sparse_infill_filament_id","infill_shift_step","sparse_infill_rotate_template","symmetric_infill_y_axis"})
        toggle_line(el, have_infill, -1, "This setting is hidden because sparse infill density is zero.");

    InfillPattern pattern = config->opt_enum<InfillPattern>("sparse_infill_pattern");

    // Orca: the concentric patterns follow the surface outline instead of crossing it, so there is
    // nothing for an infill anchor to attach to. Hide the anchor settings for them.
    bool have_infill_anchor = have_infill && pattern != ipConcentric && pattern != ipSpiralInset;
    const std::string infill_anchor_reason = "Infill anchors require nonzero sparse infill density and a pattern other than Concentric or Spiral Inset.";
    toggle_line("infill_anchor", have_infill_anchor, -1, infill_anchor_reason);
    toggle_line("infill_anchor_max", have_infill_anchor, -1, infill_anchor_reason);

    bool have_combined_infill = config->opt_bool("infill_combination") && have_infill;
    toggle_line("infill_combination_max_layer_height", have_combined_infill, -1, "Enable infill combination and use nonzero sparse infill density to show this setting.");

    // Infill patterns that support multiline infill.
    bool          have_multiline_infill_pattern = pattern == ipGyroid || pattern == ipGrid || pattern == ipRectilinear || pattern == ipTpmsD || pattern == ipTpmsFK || pattern == ipCrossHatch || pattern == ipHoneycomb || pattern == ipLateralLattice || pattern == ipLateralHoneycomb || pattern == ipConcentric ||
                                                  pattern == ipCubic || pattern == ipStars || pattern == ipAlignedRectilinear || pattern == ipLightning || pattern == ip3DHoneycomb || pattern == ipAdaptiveCubic || pattern == ipSupportCubic|| pattern == ipTriangles || pattern == ipQuarterCubic|| pattern == ipArchimedeanChords || pattern == ipHilbertCurve || pattern == ipOctagramSpiral;

    // The sparse infill density is the surface density of the adaptive infill; at 100% the infill is solid.
    bool have_adaptive_infill_pattern = have_infill && config->option<ConfigOptionPercent>("sparse_infill_density")->value < 100 &&
                            is_adaptive_infill_pattern(pattern);
    toggle_line("adaptive_infill_mode", have_adaptive_infill_pattern, -1, "Select Gyroid, TPMS-D or TPMS-FK infill with sparse infill density greater than zero and less than 100%.");
    bool have_adaptive_infill = have_adaptive_infill_pattern && config->opt_enum<AdaptiveInfillMode>("adaptive_infill_mode") != AdaptiveInfillMode::Disabled;
    const std::string adaptive_density_reason = "Enable adaptive density for Gyroid, TPMS-D or TPMS-FK infill with sparse infill density greater than zero and less than 100%.";
    toggle_line("adaptive_infill_interior_density", have_adaptive_infill, -1, adaptive_density_reason);
    toggle_line("adaptive_infill_gradient", have_adaptive_infill, -1, adaptive_density_reason);

    // gyroid_optimized only applies when the sparse infill pattern is gyroid without adaptive density;
    // hide the whole line otherwise.
    toggle_line("gyroid_optimized", have_infill && pattern == ipGyroid && !have_adaptive_infill, -1, "Select Gyroid infill with nonzero sparse infill density and disable adaptive density to use this setting.");
    toggle_line("sparse_infill_strategy", have_infill && has_infill_strategy(pattern), -1, "Select the Grid, Triangles, Tri-hexagon, Cubic, Quarter Cubic, Adaptive Cubic or Support Cubic sparse infill pattern with nonzero sparse infill density to use this setting.");

    // If there is infill, enable/disable fill_multiline according to whether the pattern supports multiline infill.
    if (have_infill) {
        toggle_field("fill_multiline", have_multiline_infill_pattern, -1, "The selected sparse infill pattern does not support multiline infill.");
        // If the infill pattern does not support multiline fill_multiline is changed to 1.
        // Necessary when the pattern contains params.multiline (for example, triangles because they belong to the rectilinear class)
        if (!have_multiline_infill_pattern) {
            config->set_key_value("fill_multiline", new ConfigOptionInt(1));
        }
        // Hide infill anchor max if sparse_infill_pattern is not line or if sparse_infill_pattern is line but infill_anchor_max is 0.
        bool infill_anchor = config->opt_enum<InfillPattern>("sparse_infill_pattern") != ipLine;
        toggle_field("infill_anchor_max", infill_anchor, -1, "The Line infill pattern does not support infill anchors.");

        // Only allow configuration of open anchors if the anchoring is enabled.
        bool has_infill_anchors = infill_anchor && config->option<ConfigOptionFloatOrPercent>("infill_anchor_max")->value > 0;
        toggle_field("infill_anchor", has_infill_anchors, -1, "Select an infill pattern other than Line and set the maximum infill anchor length above zero.");
    }

    //cross zag
    bool is_cross_zag = config->option<ConfigOptionEnum<InfillPattern>>("sparse_infill_pattern")->value == InfillPattern::ipCrossZag;
    bool is_locked_zig = config->option<ConfigOptionEnum<InfillPattern>>("sparse_infill_pattern")->value == InfillPattern::ipLockedZag;

    toggle_line("infill_shift_step", is_cross_zag || is_locked_zig, -1, "Select the Cross Zag or Locked Zag sparse infill pattern to use this setting.");

    for (auto el : { "skeleton_infill_density", "skin_infill_density", "infill_lock_depth", "skin_infill_depth","skin_infill_line_width", "skeleton_infill_line_width" })
        toggle_line(el, is_locked_zig, -1, "Select the Locked Zag sparse infill pattern to use this setting.");

    bool is_zig_zag = config->option<ConfigOptionEnum<InfillPattern>>("sparse_infill_pattern")->value == InfillPattern::ipZigZag;

    toggle_line("symmetric_infill_y_axis", is_zig_zag || is_cross_zag || is_locked_zig, -1, "Select the Zig Zag, Cross Zag or Locked Zag sparse infill pattern to use this setting.");

    bool is_3Dhoneycomb = config->option<ConfigOptionEnum<InfillPattern>>("sparse_infill_pattern")->value == InfillPattern::ip3DHoneycomb;
    toggle_line("infill_complete_top", have_infill && is_3Dhoneycomb, -1, "Select 3D Honeycomb infill with nonzero sparse infill density to use this setting.");

    bool has_spiral_vase = config->has("spiral_mode") && config->opt_bool("spiral_mode");
    const bool has_range_spiral_vase = config->has("range_spiral_mode") && config->opt_bool("range_spiral_mode");
    if (config->has("range_spiral_mode_smooth"))
        toggle_line("range_spiral_mode_smooth", has_range_spiral_vase);
    if (config->has("range_spiral_max_xy_smoothing"))
        toggle_line("range_spiral_max_xy_smoothing", has_range_spiral_vase && config->opt_bool("range_spiral_mode_smooth"));
    if (config->has("range_spiral_starting_flow_ratio"))
        toggle_line("range_spiral_starting_flow_ratio", has_range_spiral_vase);
    if (config->has("range_spiral_finishing_flow_ratio"))
        toggle_line("range_spiral_finishing_flow_ratio", has_range_spiral_vase);
    const std::string spiral_mode_reason = "Enable spiral vase mode to use this setting.";
    toggle_line("spiral_mode_smooth", has_spiral_vase, -1, spiral_mode_reason);
    toggle_line("spiral_mode_max_xy_smoothing", has_spiral_vase && config->opt_bool("spiral_mode_smooth"), -1, "Enable spiral vase mode and spiral smoothing to use this setting.");
    toggle_line("spiral_starting_flow_ratio", has_spiral_vase, -1, spiral_mode_reason);
    toggle_line("spiral_finishing_flow_ratio", has_spiral_vase, -1, spiral_mode_reason);
    bool has_top_shell_layers = config->opt_int("top_shell_layers") > 0 || (has_spiral_vase && config->opt_int("bottom_shell_layers") > 1);
    const std::string top_shell_layers_reason = "This setting requires top shell layers, or more than one bottom shell layer in spiral vase mode.";
    bool has_top_shell    = has_top_shell_layers && config->option<ConfigOptionPercent>("top_surface_density")->value > 0;
    const std::string top_shell_reason = "This setting requires a top shell with nonzero top surface density.";
    bool has_bottom_shell = config->opt_int("bottom_shell_layers") > 0;
    const std::string bottom_shell_reason = "Set bottom shell layers above zero to use this setting.";
    bool has_solid_infill = has_top_shell_layers || has_bottom_shell;
    toggle_line("sparse_infill_smooth_factor", have_infill && is_smoothable_infill_pattern(pattern, config->opt_int("fill_multiline"), config->opt_enum<InfillStrategy>("sparse_infill_strategy")), -1, "Use nonzero sparse infill density and an infill pattern, multiline and strategy setting that support infill smoothing.");
    toggle_field("top_surface_pattern", has_top_shell, -1, top_shell_reason);
    toggle_field("bottom_surface_pattern", has_bottom_shell, -1, bottom_shell_reason);
    toggle_field("top_surface_density", has_top_shell_layers, -1, top_shell_layers_reason);
    toggle_field("bottom_surface_density", has_bottom_shell, -1, bottom_shell_reason);
    toggle_field("top_layer_direction", has_top_shell, -1, top_shell_reason);
    toggle_field("bottom_layer_direction", has_bottom_shell, -1, bottom_shell_reason);

    toggle_line("top_surface_expansion", has_top_shell, -1, top_shell_reason);
    toggle_line("top_surface_expansion_margin", has_top_shell, -1, top_shell_reason);
    bool has_top_surface_expansion = config->opt_float("top_surface_expansion") > 0;
    const std::string top_surface_expansion_reason = "Set top surface expansion above zero to use this setting.";
    toggle_field("top_surface_expansion_margin", has_top_surface_expansion, -1, top_surface_expansion_reason);
    toggle_line("top_surface_expansion_direction", has_top_shell, -1, top_shell_reason);
    toggle_field("top_surface_expansion_direction", has_top_surface_expansion, -1, top_surface_expansion_reason);

    toggle_line("bottom_surface_expansion", has_bottom_shell, -1, bottom_shell_reason);
    toggle_line("bottom_surface_expansion_margin", has_bottom_shell, -1, bottom_shell_reason);
    bool has_bottom_surface_expansion = config->opt_float("bottom_surface_expansion") > 0;
    const std::string bottom_surface_expansion_reason = "Set bottom surface expansion above zero to use this setting.";
    toggle_field("bottom_surface_expansion_margin", has_bottom_surface_expansion, -1, bottom_surface_expansion_reason);
    toggle_line("bottom_surface_expansion_direction", has_bottom_shell, -1, bottom_shell_reason);
    toggle_field("bottom_surface_expansion_direction", has_bottom_surface_expansion, -1, bottom_surface_expansion_reason);

    // Orca: Archimedean Chords and Octagram Spiral are the centered surface patterns that the
    // pattern-centering feature acts on.
    auto is_centered_pattern = [](InfillPattern p) {
        return p == InfillPattern::ipArchimedeanChords || p == InfillPattern::ipOctagramSpiral;
    };
    bool is_top_centered    = is_centered_pattern(config->option<ConfigOptionEnum<InfillPattern>>("top_surface_pattern")->value);
    bool is_bottom_centered = is_centered_pattern(config->option<ConfigOptionEnum<InfillPattern>>("bottom_surface_pattern")->value);
    bool has_centered_surface = (has_top_shell && is_top_centered) || (has_bottom_shell && is_bottom_centered);

    // Orca: center of surface pattern
    toggle_line("center_of_surface_pattern", has_centered_surface, -1, "Use a top or bottom shell with the Archimedean Chords or Octagram Spiral surface pattern.");

    // Orca: separate infills
    toggle_line("separated_infills", is_separable_infill_pattern(pattern), -1, "The selected sparse infill pattern does not support separated infills.");

    // Fill order is only meaningful for the center-based surface fill patterns; hide it otherwise.
    auto is_centered_fill = [](InfillPattern p) { return p == ipConcentric || p == ipContourConcentric || p == ipSpiralInset || p == ipArchimedeanChords || p == ipOctagramSpiral; };
    toggle_line("top_surface_fill_order", has_top_shell && is_centered_fill(config->opt_enum<InfillPattern>("top_surface_pattern")), -1, "Use a top shell with nonzero surface density and the Concentric, Contour Concentric, Spiral Inset, Archimedean Chords or Octagram Spiral surface pattern.");
    toggle_line("bottom_surface_fill_order", has_bottom_shell && is_centered_fill(config->opt_enum<InfillPattern>("bottom_surface_pattern")), -1, "Use bottom shell layers and the Concentric, Contour Concentric, Spiral Inset, Archimedean Chords or Octagram Spiral surface pattern.");

    auto can_fill_globally = [config, &is_centered_fill](const char *pattern_key, const char *order_key) {
        const InfillPattern p = config->opt_enum<InfillPattern>(pattern_key);
        // Outward and Inward already print in a single sweep.
        return is_global_fill_pattern(p) && (! is_centered_fill(p) || config->opt_enum<SurfaceFillOrder>(order_key) == SurfaceFillOrder::Default);
    };
    toggle_line("top_surface_global_fill", has_top_shell && can_fill_globally("top_surface_pattern", "top_surface_fill_order"), -1, "Use a top shell with nonzero surface density, and the Monotonic line, Rectilinear or Aligned Rectilinear surface pattern, or the Contour Concentric, Archimedean Chords or Octagram Spiral surface pattern with the Default fill order.");
    toggle_line("bottom_surface_global_fill", has_bottom_shell && can_fill_globally("bottom_surface_pattern", "bottom_surface_fill_order"), -1, "Use bottom shell layers, and the Monotonic line, Rectilinear or Aligned Rectilinear surface pattern, or the Contour Concentric, Archimedean Chords or Octagram Spiral surface pattern with the Default fill order.");

    const std::string infill_or_shell_reason = "Use nonzero sparse infill density or top or bottom shell layers to edit this setting.";
    for (auto el : { "infill_direction", "sparse_infill_line_width", "gap_fill_target","filter_out_gap_fill","infill_wall_overlap",
        "bridge_angle", "internal_bridge_angle", "relative_bridge_angle",
        "solid_infill_direction", "solid_infill_rotate_template", "internal_solid_infill_pattern", "internal_solid_filament_id", "top_surface_filament_id", "bottom_surface_filament_id",
        })
        toggle_field(el, have_infill || has_solid_infill, -1, infill_or_shell_reason);
    for (auto el : { "sparse_infill_speed", "bridge_speed", "internal_bridge_speed",
                     "sparse_infill_volumetric_flow", "bridge_volumetric_flow", "internal_bridge_volumetric_flow" })
        toggle_field(el, have_infill || has_solid_infill, variant_index, infill_or_shell_reason);

    toggle_field("top_shell_thickness", ! has_spiral_vase && has_top_shell_layers, -1, "Disable spiral vase mode and set top shell layers above zero to edit top shell thickness.");
    toggle_field("bottom_shell_thickness", has_bottom_shell, -1, bottom_shell_reason);

    // Gap fill is newly allowed in between perimeter lines even for empty infill (see GH #1476).
    toggle_field("gap_infill_speed", have_perimeters, variant_index, wall_loops_reason);
    toggle_field("gap_infill_volumetric_flow", have_perimeters, variant_index, wall_loops_reason);

    toggle_field("top_surface_line_width", has_top_shell, -1, top_shell_reason);
    toggle_field("top_surface_speed", has_top_shell, variant_index, top_shell_reason);
    toggle_field("top_surface_volumetric_flow", has_top_shell, variant_index, top_shell_reason);

    // Orca: each feature shows either its linear speed or its volumetric alternative.
    const bool use_volumetric_speeds = config->opt_bool("enable_volumetric_speeds");
    const std::string linear_speed_reason     = "Disable volumetric speeds to use this setting.";
    const std::string volumetric_speed_reason = "Enable volumetric speeds to use this setting.";
    for (const std::string feature : { "initial_layer", "initial_layer_infill", "outer_wall", "inner_wall", "sparse_infill",
                                       "internal_solid_infill", "top_surface", "gap_infill", "support", "support_interface", "bridge" }) {
        toggle_line(feature + "_speed", !use_volumetric_speeds, variant_index, linear_speed_reason);
        toggle_line(feature + "_volumetric_flow", use_volumetric_speeds, variant_index, volumetric_speed_reason);
    }

    bool have_default_acceleration = config->opt_float_nullable("default_acceleration", variant_index) > 0;

    for (auto el : {"outer_wall_acceleration", "inner_wall_acceleration", "initial_layer_acceleration", "initial_layer_travel_acceleration",
        "top_surface_acceleration", "travel_acceleration", "bridge_acceleration", "sparse_infill_acceleration", "internal_solid_infill_acceleration"})
        toggle_field(el, have_default_acceleration, variant_index, "Set default acceleration above zero to edit acceleration for individual extrusion roles.");

    bool machine_supports_junction_deviation = false;
    if (gcf_is_marlin_firmware) {
        if (const auto *machine_jd = preset_bundle->printers.get_edited_preset().config.option<ConfigOptionFloats>("machine_max_junction_deviation")) {
            machine_supports_junction_deviation = !machine_jd->values.empty() && machine_jd->values.front() > 0.0;
        }
    }
    toggle_line("default_junction_deviation", gcf_is_marlin_firmware, variant_index, "This setting requires the Marlin firmware G-code flavor.");
    if (machine_supports_junction_deviation) {
        toggle_field("default_junction_deviation", true, variant_index);
        const std::string junction_deviation_jerk_reason = "Jerk settings are unavailable while the printer uses junction deviation.";
        toggle_field("default_jerk", false, variant_index, junction_deviation_jerk_reason);
        for (auto el : { "outer_wall_jerk", "inner_wall_jerk", "initial_layer_jerk", "initial_layer_travel_jerk", "top_surface_jerk", "travel_jerk", "infill_jerk"})
            toggle_line(el, false, variant_index, junction_deviation_jerk_reason);
    } else {
        toggle_field("default_junction_deviation", false, variant_index, "Set the printer junction deviation limit above zero with the Marlin firmware G-code flavor to edit this setting.");
        toggle_field("default_jerk", true, variant_index);
        bool have_default_jerk = config->has("default_jerk") && config->opt_float_nullable("default_jerk", variant_index) > 0;
        for (auto el : { "outer_wall_jerk", "inner_wall_jerk", "initial_layer_jerk", "initial_layer_travel_jerk", "top_surface_jerk", "travel_jerk", "infill_jerk"}) {
            toggle_line(el, true, variant_index);
            toggle_field(el, have_default_jerk, variant_index, "Set default jerk above zero to edit jerk for individual extrusion roles.");
        }
    }

    // Belt printer: disable skirt, brim, raft, and draft shield controls.
    bool have_skirt = config->opt_int("skirt_loops") > 0 && !is_belt_printer;
    const std::string skirt_reason = "Use a non-belt printer with skirt loops above zero to use this setting.";
    toggle_field("skirt_height", have_skirt && config->opt_enum<DraftShield>("draft_shield") != dsEnabled, -1, "Use a non-belt printer with skirt loops above zero and disable the full-height draft shield to edit skirt height.");
    toggle_line("single_loop_draft_shield", have_skirt, -1, skirt_reason); // ORCA: Display one wall if skirt enabled
    for (auto el : {"skirt_type", "min_skirt_length", "skirt_distance", "skirt_start_angle", "skirt_speed", "draft_shield"})
        toggle_field(el, have_skirt, -1, skirt_reason);
    if (is_belt_printer) {
        const std::string belt_skirt_reason = "Skirts are unavailable for belt printers.";
        toggle_field("skirt_loops", false, -1, belt_skirt_reason);
        toggle_field("skirt_height", false, -1, belt_skirt_reason);
    }

    // Belt printers now get a brim too, laid onto the tilted belt by BeltBrim.cpp,
    // so brim type / width / object gap all apply.  A belt printer with no tilt is
    // geometrically a flat bed and uses the ordinary plate brim, hence the separate
    // is_belt_tilted test.
    bool have_brim = config->opt_enum<BrimType>("brim_type") != btNoBrim;
    const std::string brim_reason = "Select a brim type other than No brim to use this setting.";
    toggle_field("brim_object_gap", have_brim, -1, brim_reason);
    // Both are first-layer-only concepts that the belt path cannot honour.
    const std::string flat_bed_brim_reason = "Enable a brim on a printer without a tilted belt to use this setting.";
    toggle_field("brim_use_efc_outline", have_brim && !is_belt_tilted, -1, flat_bed_brim_reason);
    toggle_field("combine_brims", have_brim && !is_belt_tilted, -1, flat_bed_brim_reason);
    bool have_brim_width = have_brim && config->opt_enum<BrimType>("brim_type") != btAutoBrim &&
                           config->opt_enum<BrimType>("brim_type") != btPainted;
    // On a tilted belt Auto / Mouse ear / Painted all collapse to outer-only at the
    // configured width, so the width field has to stay live for them too.
    toggle_field("brim_width", have_brim_width || (have_brim && is_belt_tilted), -1, "Select a brim type with an editable width, or enable a brim on a tilted belt printer.");
    toggle_field("brim_flow_ratio", have_brim, -1, brim_reason);
    toggle_field("brim_filament_id", have_brim, -1, brim_reason);
    // Paired toggle_line + toggle_field: cb_toggle_line is null in the per-object
    // override panel, so the row cannot be hidden there and greying out is the
    // fallback.  Both extras are belt-only: one extends the brim ahead along the belt,
    // the other widens it across the belt.
    for (auto el : { "leading_brim_length", "extra_brim_width" }) {
        toggle_line(el, is_belt_tilted, -1, "This setting requires a belt printer with a tilted slicing plane.");
        toggle_field(el, is_belt_tilted && have_brim, -1, "Enable a brim on a belt printer with a tilted slicing plane to use this setting.");
    }
    // Wall filament selectors use the same logic as in Print::extruders().
    const std::string wall_filament_reason = "Enable walls or a brim to select the wall filament.";
    toggle_field("outer_wall_filament_id", have_perimeters || have_brim, -1, wall_filament_reason);
    toggle_field("inner_wall_filament_id", have_perimeters || have_brim, -1, wall_filament_reason);

    const BrimType brim_type = config->opt_enum<BrimType>("brim_type");
    const bool have_auto_brim_ear = brim_type == btEar && !is_belt_tilted;
    const bool have_painted_brim_ear = brim_type == btPainted && !is_belt_tilted;
    out["labels"]["brim_width"] = have_auto_brim_ear ? "Brim ear radius" : "Brim width";
    const auto brim_width = config->opt_float("brim_width");
    // Automatic brim ear settings require a non-zero brim width.
    const std::string brim_width_reason = "Set brim width above zero to edit brim ear detection.";
    toggle_field("brim_ears_max_angle", brim_width > 0.0f, -1, brim_width_reason);
    toggle_field("brim_ears_detection_length", brim_width > 0.0f, -1, brim_width_reason);
    // Painted ears carry their own radius and do not depend on brim_width.
    toggle_field("brim_ears_outer_only", have_painted_brim_ear || brim_width > 0.0f, -1, "Use painted brim ears or set brim width above zero to edit this setting.");
    const std::string automatic_brim_ear_reason = "Select automatic brim ears on a printer without a tilted belt to use this setting.";
    toggle_line("brim_ears_max_angle", have_auto_brim_ear, -1, automatic_brim_ear_reason);
    toggle_line("brim_ears_detection_length", have_auto_brim_ear, -1, automatic_brim_ear_reason);
    toggle_line("brim_ears_outer_only", have_auto_brim_ear || have_painted_brim_ear, -1, "Select automatic or painted brim ears on a printer without a tilted belt to use this setting.");

    // Hide Elephant foot compensation layers if elefant_foot_compensation is not enabled
    // xgettext:no-c-format, no-boost-format
    toggle_line("elefant_foot_compensation_layers", config->opt_float("elefant_foot_compensation") > 0 || config->option<ConfigOptionPercent>("elefant_foot_layers_density")->get_abs_value(1.0f) < 1.0f, -1, "Enable elephant foot compensation or set elephant foot layer density below 100% to use this setting.");

    bool have_raft = config->opt_int("raft_layers") > 0 && !is_belt_printer;
    if (is_belt_printer)
        toggle_field("raft_layers", false, -1, "Rafts are unavailable for belt printers.");
    bool have_support_material = config->opt_bool("enable_support") || have_raft;
    const std::string enable_support_reason = "Enable support to edit this setting.";
    const std::string support_reason = is_belt_printer ? enable_support_reason :
                                                    "Enable support or add raft layers to edit this setting.";

    SupportType support_type = config->opt_enum<SupportType>("support_type");
    bool have_support_interface = config->opt_int("support_interface_top_layers") > 0 || config->opt_int("support_interface_bottom_layers") > 0;
    bool have_support_soluble = have_support_material && config->opt_float("support_top_z_distance") == 0;
    auto support_style = config->opt_enum<SupportMaterialStyle>("support_style");
    for (auto el : { "support_style", "support_base_pattern",
        "support_base_pattern_spacing", "support_expansion", "support_angle",
        "support_interface_pattern", "support_interface_top_layers", "support_interface_bottom_layers",
        "bridge_no_support", "max_bridge_length", "support_top_z_distance", "support_bottom_z_distance",
        "support_type", "support_on_build_plate_only", "support_critical_regions_only", "support_interface_not_for_body",
        "support_object_xy_distance", "support_object_first_layer_gap", "independent_support_layer_height"})
        toggle_field(el, have_support_material, -1, support_reason);
    toggle_field("support_threshold_angle", have_support_material && is_auto(support_type), -1,
                 !have_support_material ? support_reason : "Select an automatic support type to edit the threshold angle.");
    toggle_field("support_threshold_overlap", config->opt_int("support_threshold_angle") == 0 && have_support_material && is_auto(support_type), -1,
                 !have_support_material ? support_reason : "Select an automatic support type and set the threshold angle to zero to edit threshold overlap.");
    //toggle_field("support_closing_radius", have_support_material && support_style == smsSnug);

    bool support_is_tree = config->opt_bool("enable_support") && is_tree(support_type);
    bool support_is_organic = support_is_tree && (support_style == smsTreeOrganic || support_style == smsDefault);
    bool support_is_normal_tree = support_is_tree && !support_is_organic;

    // hide settings that are not used by tree supports
    toggle_line("support_threshold_overlap", !support_is_tree, -1, "Threshold overlap is unavailable for tree supports."); // ORCA: tree supports do not use Threshold Overlap
    // settings specific to normal trees
    for (auto el : {"tree_support_branch_angle", "tree_support_branch_distance", "tree_support_branch_diameter", "tree_support_auto_brim", "tree_support_brim_width"})
        toggle_line(el, support_is_normal_tree, -1, "Enable tree supports and select a style other than Organic or Default to show this setting.");
    // settings specific to organic trees
    for (auto el : {"tree_support_branch_angle_organic", "tree_support_branch_distance_organic", "tree_support_branch_diameter_organic", "tree_support_angle_slow", "tree_support_tip_diameter", "tree_support_top_rate", "tree_support_branch_diameter_angle"})
        toggle_line(el, support_is_organic, -1, "Enable tree supports with the Organic or Default style to show this setting.");
    // ORCA: Independent support layer height is not compatible with organic tree supports,
    // as they rely on the support layers being the same as the object layers to determine where to place branches.
    toggle_line("independent_support_layer_height", have_support_material && !support_is_organic, -1,
                !have_support_material ? support_reason : "Independent support layer height is unavailable for organic tree supports.");

    toggle_field("tree_support_brim_width", support_is_tree && !config->opt_bool("tree_support_auto_brim"), -1,
                 "Enable tree supports and turn off automatic brim width to edit the tree support brim width.");
    // tree support use max_bridge_length instead of bridge_no_support
    toggle_line("max_bridge_length", support_is_tree, -1, "Enable tree supports to show the maximum bridge length.");
    toggle_line("bridge_no_support", !support_is_tree, -1, "Tree supports use maximum bridge length instead of the bridge support setting.");
    toggle_line("support_critical_regions_only", is_auto(support_type) && support_is_tree, -1, "Enable automatic tree supports to show this setting.");

    for (auto el : { "support_interface_filament",
        "support_interface_loop_pattern", "support_bottom_interface_spacing" })
        toggle_field(el, have_support_material && have_support_interface, -1,
                     !have_support_material ? support_reason : "Set top or bottom support interface layers above zero to edit this setting.");

    bool can_ironing_support = have_raft || (have_support_material && config->opt_int("support_interface_top_layers") > 0);
    toggle_field("support_ironing", can_ironing_support, -1, "Enable a raft, or enable supports with top interface layers, to use support ironing.");
    bool has_support_ironing = can_ironing_support && config->opt_bool("support_ironing");
    for (auto el : {"support_ironing_pattern", "support_ironing_flow", "support_ironing_spacing" })
        toggle_line(el, has_support_ironing, -1, "Enable support ironing with a raft or top support interface layers to show this setting.");
    // Orca: Force solid support interface when using support ironing
    toggle_field("support_interface_spacing", have_support_material && have_support_interface && !has_support_ironing, -1,
                 !have_support_material ? support_reason :
                 !have_support_interface ? "Set top or bottom support interface layers above zero to edit interface spacing." :
                                          "Support ironing requires a solid interface, so interface spacing cannot be edited.");

//    see issue #10915
//    bool have_skirt_height = have_skirt &&
//    (config->opt_int("skirt_height") > 1 || config->opt_enum<DraftShield>("draft_shield") != dsEnabled);
//    toggle_line("support_speed", have_support_material || have_skirt_height);
//    toggle_line("support_interface_speed", have_support_material && have_support_interface);

    // Orca:
    for (auto el : {"small_support_perimeter_speed", "small_support_perimeter_threshold"})
        toggle_field(el, config->opt_bool("enable_support"), -1, enable_support_reason);

    // BBS
    //toggle_field("support_material_synchronize_layers", have_support_soluble);

    toggle_field("inner_wall_line_width", have_perimeters || have_skirt || have_brim, -1, "Enable walls, a skirt or a brim to edit inner wall line width.");
    toggle_field("support_filament", have_support_material || have_skirt, -1, "Enable support, a raft, or a skirt to select the support filament.");

    toggle_line("raft_contact_distance", have_raft && !have_support_soluble, -1,
                !have_raft ? "Add raft layers to show raft contact distance." : "Raft contact distance is unavailable when the top support Z distance is zero.");
    // Orca:Hide raft expansion when raft is not enabled
    toggle_line("raft_expansion", have_raft, -1, "Add raft layers to show raft expansion.");
    // Orca: Slim, Strong and Hybrid tree supports size their raft by first layer expansion only.
    toggle_field("raft_expansion", !(is_tree(support_type) && (support_style == smsTreeSlim || support_style == smsTreeStrong || support_style == smsTreeHybrid)), -1,
                 "Slim, Strong and Hybrid tree supports use first layer expansion instead of raft expansion.");

    // Orca: First-layer density is available for supports broadly.
    toggle_field("raft_first_layer_density", have_support_material, -1, support_reason);
    // Orca: For regular tree (Slim/Strong) without raft, hide first-layer expansion.
    // Keep it enabled for non-tree supports, organic tree, hybrid tree, and any raft case.
    toggle_field("raft_first_layer_expansion",
                 have_support_material && ((!support_is_normal_tree || support_style == smsTreeHybrid) || have_raft), -1,
                 !have_support_material ? support_reason : "Add a raft or choose a tree support style other than Slim or Strong to edit first layer expansion.");

    bool has_ironing = (config->opt_enum<IroningType>("ironing_type") != IroningType::NoIroning);
    for (auto el : { "ironing_pattern", "ironing_flow", "ironing_spacing", "ironing_angle", "ironing_inset", "ironing_angle_fixed" })
        toggle_line(el, has_ironing, -1, "Enable ironing to use this setting.");
    bool has_rectilinear_ironing = (config->opt_enum<InfillPattern>("ironing_pattern") == InfillPattern::ipRectilinear);
    for (auto el : {"ironing_angle", "ironing_angle_fixed"})
        toggle_field(el, has_ironing && has_rectilinear_ironing, -1, "Enable ironing with the Rectilinear pattern to edit ironing angles.");

    toggle_line("ironing_speed", has_ironing || has_support_ironing, -1, "Enable ironing or support ironing to edit ironing speed.");

    bool has_zaa = config->opt_bool("zaa_enabled");
    for (auto el : {"zaa_minimize_perimeter_height", "zaa_min_z", "zaa_dont_alternate_fill_direction", "ironing_expansion"})
        toggle_line(el, has_zaa, -1, "Enable Z contouring to use this setting.");

    bool have_sequential_printing = (config->opt_enum<PrintSequence>("print_sequence") == PrintSequence::ByObject);
    // for (auto el : { "extruder_clearance_radius", "extruder_clearance_height_to_rod", "extruder_clearance_height_to_lid" })
    //     toggle_field(el, have_sequential_printing);
    toggle_field("print_order", !have_sequential_printing, -1, "Print order cannot be edited when the print sequence is By object.");

    toggle_field("single_extruder_multi_material", !is_BBL_Printer, -1, "This setting is unavailable for Bambu Lab printers.");

    auto bSEMM = preset_bundle->printers.get_edited_preset().config.opt_bool("single_extruder_multi_material");
    const bool supports_wipe_tower_2 = !is_BBL_Printer && preset_bundle->printers.get_edited_preset().config.opt_enum<WipeTowerType>("wipe_tower_type") == WipeTowerType::Type2;

    toggle_field("ooze_prevention", !bSEMM, -1, "This setting is unavailable in single extruder multimaterial mode.");
    bool have_ooze_prevention = config->opt_bool("ooze_prevention");
    const std::string ooze_prevention_reason = "Enable ooze prevention to use this setting.";
    toggle_line("standby_temperature_delta", have_ooze_prevention, -1, ooze_prevention_reason);
    toggle_line("preheat_time", have_ooze_prevention, -1, ooze_prevention_reason);
    int preheat_steps = config->opt_int("preheat_steps");
    toggle_line("preheat_steps", have_ooze_prevention && (preheat_steps > 0), -1, "Enable ooze prevention and use a positive number of preheat steps to show this setting.");

    bool have_prime_tower = config->opt_bool("enable_prime_tower");
    // ORCA-Belt: belt printers replace the classic wipe tower with the
    // auto-generated belt purge prism, enabled by the belt-only printer option
    // enable_belt_purge_tower. Its width (a process option) is only relevant
    // then. (is_belt_printer is computed at the top of this function.)
    const bool have_belt_purge_tower = is_belt_printer
        && preset_bundle->printers.get_edited_preset().config.has("enable_belt_purge_tower")
        && preset_bundle->printers.get_edited_preset().config.opt_bool("enable_belt_purge_tower");
    toggle_line("belt_purge_tower_width", have_belt_purge_tower, -1, "Enable the belt purge tower in the belt printer settings to use this setting.");
    const std::string prime_tower_reason = "Enable the prime tower on a non-belt printer to use this setting.";
    for (auto el : {"prime_tower_width", "prime_tower_brim_width", "prime_tower_skip_points", "wipe_tower_wall_type", "prime_tower_infill_gap","prime_tower_enable_framework", "enable_tower_interface_features"})
        toggle_line(el, have_prime_tower && !is_belt_printer, -1, prime_tower_reason);

    toggle_line("enable_tower_interface_cooldown_during_tower",
                have_prime_tower && !is_belt_printer && config->opt_bool("enable_tower_interface_features"), -1, "Enable the prime tower and tower interface features on a non-belt printer to use this setting.");

    bool purge_in_primetower = preset_bundle->printers.get_edited_preset().config.opt_bool("purge_in_prime_tower");

    for (auto el : {"wipe_tower_rotation_angle", "wipe_tower_cone_angle",
                    "wipe_tower_extra_spacing", "wipe_tower_max_purge_speed",
                    "wipe_tower_bridging", "wipe_tower_extra_flow"})
            toggle_line(el, have_prime_tower && supports_wipe_tower_2 && !is_belt_printer, -1, "Enable the prime tower and select wipe tower Type 2 on a non-Bambu, non-belt printer.");

    // Orca: both tower generators skip sparse layers, so this is not a wipe tower 2 exclusive.
    toggle_line("wipe_tower_no_sparse_layers", have_prime_tower && !is_belt_printer, -1, prime_tower_reason);
    // Dropping the sparse layers outright leaves nothing to combine, so the two are exclusive.
    toggle_line("wipe_tower_sparse_layers_combination", have_prime_tower && !is_belt_printer && !config->opt_bool("wipe_tower_no_sparse_layers"), -1, "Enable the prime tower on a non-belt printer and turn off skipping sparse tower layers to use layer combination.");

    WipeTowerWallType wipe_tower_wall_type = config->opt_enum<WipeTowerWallType>("wipe_tower_wall_type");
    bool have_rib_wall = (wipe_tower_wall_type == WipeTowerWallType::wtwRib)&&have_prime_tower&&!is_belt_printer;
    const std::string rib_wall_reason = "Enable the prime tower with Rib walls on a non-belt printer to use this setting.";
    toggle_line("wipe_tower_cone_angle", have_prime_tower && supports_wipe_tower_2 && !is_belt_printer && wipe_tower_wall_type == WipeTowerWallType::wtwCone, -1, "Enable a Type 2 prime tower with Cone walls on a non-Bambu, non-belt printer.");
    toggle_line("wipe_tower_extra_rib_length", have_rib_wall, -1, rib_wall_reason);
    toggle_line("wipe_tower_rib_width", have_rib_wall, -1, rib_wall_reason);
    toggle_line("wipe_tower_fillet_wall", have_rib_wall, -1, rib_wall_reason);
    toggle_field("prime_tower_width", have_prime_tower && !have_rib_wall && !is_belt_printer, -1, "Enable the prime tower on a non-belt printer and choose a wall type other than Rib to edit tower width.");

    toggle_line("single_extruder_multi_material_priming", !bSEMM && have_prime_tower && supports_wipe_tower_2 && !is_belt_printer, -1, "Enable a Type 2 prime tower on a non-Bambu, non-belt printer and disable single extruder multimaterial mode.");

    bool use_cyclic_ordering = config->opt_enum<ToolChangeOrderingType>("toolchange_ordering") == ToolChangeOrderingType::Cyclic;
    const std::string cyclic_order_reason = "Select Cyclic tool change ordering to use this setting.";
    toggle_line("toolchange_cyclic_order", use_cyclic_ordering, -1, cyclic_order_reason);
    toggle_line("toolchange_cyclic_first_layer", use_cyclic_ordering, -1, cyclic_order_reason);

    toggle_line("prime_volume",have_prime_tower && (!purge_in_primetower || !bSEMM), -1, "Enable the prime tower and either disable purging in the prime tower or disable single extruder multimaterial mode.");
    // Orca: the Type 1 tower takes the prime volume of each filament instead.
    toggle_field("prime_volume", supports_wipe_tower_2, -1, "The Type 1 prime tower takes the prime volume from each filament, on its Multimaterial page.");

    for (auto el : {"flush_into_infill", "flush_into_support", "flush_into_objects"})
        toggle_field(el, have_prime_tower, -1, "Enable the prime tower to use this setting.");

    bool have_avoid_crossing_perimeters = config->opt_bool("reduce_crossing_wall");
    toggle_line("max_travel_detour_distance", have_avoid_crossing_perimeters, -1, "Enable avoiding crossing walls to edit the maximum travel detour distance.");

    bool has_set_other_flow_ratios = config->opt_bool("set_other_flow_ratios");
    for (auto el : {"first_layer_flow_ratio", "outer_wall_flow_ratio", "inner_wall_flow_ratio", "overhang_flow_ratio", "sparse_infill_flow_ratio", "internal_solid_infill_flow_ratio", "gap_fill_flow_ratio", "support_flow_ratio", "support_interface_flow_ratio"})
        toggle_line(el, has_set_other_flow_ratios, -1, "Enable setting other flow ratios to use this setting.");

    bool has_overhang_speed = config->opt_bool_nullable("enable_overhang_speed", variant_index);
    const std::string overhang_speed_reason = "Enable slowing down for overhangs to use this setting.";
    for (auto el : {"overhang_1_4_speed", "overhang_2_4_speed", "overhang_3_4_speed", "overhang_4_4_speed"})
        toggle_line(el, has_overhang_speed, variant_index, overhang_speed_reason);

    toggle_line("slowdown_for_curled_perimeters", has_overhang_speed, variant_index, overhang_speed_reason);

    toggle_line("flush_into_objects", !is_global_config, -1, "This setting is available in object settings rather than global print settings.");

    toggle_line("support_interface_not_for_body",config->opt_int("support_interface_filament")&&!config->opt_int("support_filament"), -1,
                "Select a specific support interface filament and use the default support filament to show this setting.");

    // Get the current fuzzy skin state
    bool has_fuzzy_skin = config->opt_enum<FuzzySkinType>("fuzzy_skin") != FuzzySkinType::Disabled_fuzzy;

    // Show fuzzy skin options when fuzzy skin is not disabled
    for (auto el : {"fuzzy_skin_mode", "fuzzy_skin_noise_type", "fuzzy_skin_point_distance", "fuzzy_skin_thickness", "fuzzy_skin_first_layer"})
        toggle_line(el, has_fuzzy_skin, -1, "Enable fuzzy skin to use this setting.");

    // Show noise type specific options with the same logic
    NoiseType fuzzy_skin_noise_type = config->opt_enum<NoiseType>("fuzzy_skin_noise_type");
    const bool is_ripple = fuzzy_skin_noise_type == NoiseType::Ripple;
    const std::string ripple_noise_reason = "Enable fuzzy skin with Ripple noise to use this setting.";
    toggle_line("fuzzy_skin_scale", fuzzy_skin_noise_type != NoiseType::Classic && has_fuzzy_skin && !is_ripple, -1, "Enable fuzzy skin and select a noise type other than Classic or Ripple to edit noise scale.");
    toggle_line("fuzzy_skin_octaves", fuzzy_skin_noise_type != NoiseType::Classic && fuzzy_skin_noise_type != NoiseType::Voronoi && has_fuzzy_skin && !is_ripple, -1, "Enable fuzzy skin and select a noise type other than Classic, Voronoi or Ripple to edit noise octaves.");
    toggle_line("fuzzy_skin_persistence", (fuzzy_skin_noise_type == NoiseType::Perlin || fuzzy_skin_noise_type == NoiseType::Billow) && has_fuzzy_skin && !is_ripple, -1, "Enable fuzzy skin with Perlin or Billow noise to edit persistence.");
    toggle_line("fuzzy_skin_ripples_per_layer", is_ripple && has_fuzzy_skin, -1, ripple_noise_reason);
    toggle_line("fuzzy_skin_ripple_offset", is_ripple && has_fuzzy_skin, -1, ripple_noise_reason);
    toggle_line("fuzzy_skin_layers_between_ripple_offset", is_ripple && has_fuzzy_skin, -1, ripple_noise_reason);

    bool have_arachne = config->opt_enum<PerimeterGeneratorType>("wall_generator") == PerimeterGeneratorType::Arachne;
    for (auto el : {"wall_transition_length", "wall_transition_filter_deviation", "wall_transition_angle", "min_feature_size", "min_length_factor",
        "min_bead_width", "wall_distribution_count", "initial_layer_min_bead_width", "wall_maximum_resolution", "wall_maximum_deviation"})
        toggle_line(el, have_arachne, -1, "Select the Arachne wall generator to use this setting.");
    toggle_field("detect_thin_wall", !have_arachne, -1, "Thin wall detection is unavailable with the Arachne wall generator.");

    // Orca
    auto is_role_based_wipe_speed = config->opt_bool("role_based_wipe_speed");
    toggle_field("wipe_speed",!is_role_based_wipe_speed, -1, "Disable role-based wipe speed to edit wipe speed manually.");

    const bool have_wipe_inward = config->opt_bool("wipe_inward");
    toggle_line("wipe_inward_distance", have_wipe_inward, -1, "Enable inward wiping to edit inward wipe distance.");

    for (auto el : {"accel_to_decel_enable", "accel_to_decel_factor"})
        toggle_line(el, gcf_is_klipper, -1, "This setting requires the Klipper G-code flavor.");
    if(gcf_is_klipper)
        toggle_field("accel_to_decel_factor", config->opt_bool("accel_to_decel_enable"), -1, "Enable acceleration to deceleration to edit its factor.");

    toggle_line("exclude_object_tolerance", gcf_is_klipper && config->opt_bool("exclude_object"), -1,
                "Enable excluding objects with the Klipper G-code flavor to edit the outline tolerance.");

    bool have_make_overhang_printable = config->opt_bool("make_overhang_printable");
    const std::string printable_overhang_reason = "Enable making overhangs printable to use this setting.";
    toggle_line("make_overhang_printable_angle", have_make_overhang_printable, -1, printable_overhang_reason);
    toggle_line("make_overhang_printable_hole_size", have_make_overhang_printable, -1, printable_overhang_reason);

    // Orca: the one-wall options act on top/bottom surfaces, which exist only with a shell. An unfilled surface
    // (0% surface density) is still a surface, so these are gated on the layer counts alone.
    toggle_line("only_one_wall_first_layer", has_bottom_shell, -1, bottom_shell_reason);
    toggle_line("only_one_wall_bottom", has_bottom_shell, -1, bottom_shell_reason);
    toggle_line("only_one_wall_top", has_top_shell_layers, -1, top_shell_layers_reason);
    toggle_line("min_width_top_surface",
                (has_top_shell_layers && config->opt_bool("only_one_wall_top")) || (has_bottom_shell && config->opt_bool("only_one_wall_bottom")) ||
                    ((config->opt_float("min_length_factor") > 0.5f) && have_arachne),
                -1, "Enable only one wall on top or bottom surfaces with shell layers, or use Arachne with a minimum wall length factor above 0.5."); // 0.5 is default value

    for (auto el : { "hole_to_polyhole_threshold", "hole_to_polyhole_twisted", "hole_to_polyhole_max_edges" })
        toggle_line(el, config->opt_bool("hole_to_polyhole"), -1, "Enable converting holes to polyholes to use this setting.");

    bool has_detect_overhang_wall = config->opt_bool("detect_overhang_wall");
    bool has_overhang_reverse     = config->opt_bool("overhang_reverse");
    bool allow_overhang_reverse   = !has_spiral_vase;
    toggle_line("unsupported_wall_last", has_detect_overhang_wall, -1, "Enable overhang wall detection to use this setting.");
    toggle_line("overhang_reverse", allow_overhang_reverse, -1, "Reverse overhang direction is unavailable in spiral vase mode.");
    toggle_line("overhang_reverse_internal_only", allow_overhang_reverse && has_overhang_reverse, -1, "Disable spiral vase mode and enable reverse overhang direction to use this setting.");
    bool has_overhang_reverse_internal_only = config->opt_bool("overhang_reverse_internal_only");
    if (has_overhang_reverse_internal_only){
        config->set_key_value("overhang_reverse_threshold", new ConfigOptionFloatOrPercent(0,true));
    }
    toggle_line("overhang_reverse_threshold", has_detect_overhang_wall && allow_overhang_reverse && has_overhang_reverse && !has_overhang_reverse_internal_only, -1, "Enable overhang wall detection and reverse overhang direction, disable spiral vase mode, and turn off reversing internal perimeters only.");
    toggle_line("timelapse_type", is_BBL_Printer, -1, "This setting requires a Bambu Lab printer.");


    bool have_small_area_infill_flow_compensation = config->opt_bool("small_area_infill_flow_compensation");
    toggle_line("small_area_infill_flow_compensation_model", have_small_area_infill_flow_compensation, -1, "Enable small area infill flow compensation to edit its model.");


    // Belt printers: the scarf would start one layer back along the belt, inside the
    // previous layer (GCode::extrude_loop skips it there too).
    toggle_field("seam_slope_type", !has_spiral_vase && !is_belt_printer, -1, "Scarf seams are unavailable in spiral vase mode and for belt printers.");
    bool has_seam_slope = !has_spiral_vase && !is_belt_printer && config->opt_enum<SeamScarfType>("seam_slope_type") != SeamScarfType::None;
    const std::string scarf_seam_reason = "Enable scarf seams on a non-belt printer with spiral vase mode disabled to use this setting.";
    toggle_line("seam_slope_conditional", has_seam_slope, -1, scarf_seam_reason);
    toggle_line("seam_slope_start_height", has_seam_slope, -1, scarf_seam_reason);
    toggle_line("seam_slope_entire_loop", has_seam_slope, -1, scarf_seam_reason);
    toggle_line("seam_slope_min_length", has_seam_slope, -1, scarf_seam_reason);
    toggle_line("seam_slope_steps", has_seam_slope, -1, scarf_seam_reason);
    toggle_line("seam_slope_inner_walls", has_seam_slope, -1, scarf_seam_reason);
    toggle_line("scarf_joint_speed", has_seam_slope, -1, scarf_seam_reason);
    toggle_line("scarf_joint_flow_ratio", has_seam_slope, -1, scarf_seam_reason);
    toggle_field("seam_slope_min_length", !config->opt_bool("seam_slope_entire_loop"), -1, "Disable scarfing the entire loop to edit the minimum scarf length.");
    const std::string conditional_scarf_reason = "Enable conditional scarf seams on a non-belt printer with spiral vase mode disabled to use this setting.";
    toggle_line("scarf_angle_threshold", has_seam_slope && config->opt_bool("seam_slope_conditional"), -1, conditional_scarf_reason);
    toggle_line("scarf_overhang_threshold", has_seam_slope && config->opt_bool("seam_slope_conditional"), -1, conditional_scarf_reason);

    bool use_beam_interlocking = config->opt_bool("interlocking_beam");
    const std::string beam_interlocking_reason = "Enable beam interlocking to use this setting.";
    toggle_line("mmu_segmented_region_interlocking_depth", !use_beam_interlocking, -1, "Disable beam interlocking to edit segmented region interlocking depth.");
    toggle_line("interlocking_beam_width", use_beam_interlocking, -1, beam_interlocking_reason);
    toggle_line("interlocking_orientation", use_beam_interlocking, -1, beam_interlocking_reason);
    toggle_line("interlocking_beam_layer_count", use_beam_interlocking, -1, beam_interlocking_reason);
    toggle_line("interlocking_depth", use_beam_interlocking, -1, beam_interlocking_reason);
    toggle_line("interlocking_boundary_avoidance", use_beam_interlocking, -1, beam_interlocking_reason);

    bool lattice_options = config->opt_enum<InfillPattern>("sparse_infill_pattern") == InfillPattern::ipLateralLattice;
    for (auto el : { "lateral_lattice_angle_1", "lateral_lattice_angle_2"})
        toggle_line(el, lattice_options, -1, "Select the Lateral Lattice sparse infill pattern to use this setting.");

    bool lightning_options = config->opt_enum<InfillPattern>("sparse_infill_pattern") == InfillPattern::ipLightning && have_infill;
    for (auto el : { "lightning_overhang_angle", "lightning_prune_angle", "lightning_straightening_angle" })
        toggle_line(el, lightning_options, -1, "Select the Lightning sparse infill pattern to use this setting.");

    // Adaptative Cubic and support cubic infill patterns do not support infill rotation.
    bool FillAdaptive = (pattern == InfillPattern::ipAdaptiveCubic || pattern == InfillPattern::ipSupportCubic);

    //Orca: disable infill_direction/solid_infill_direction if sparse_infill_rotate_template/solid_infill_rotate_template is not empty value and adaptive cubic/support cubic infill pattern is not selected
    toggle_field("sparse_infill_rotate_template", !FillAdaptive, -1, "Infill rotation templates are unavailable for Adaptive Cubic and Support Cubic infill.");
    toggle_field("infill_direction", config->opt_string("sparse_infill_rotate_template") == "" && !FillAdaptive, -1, "Clear the sparse infill rotation template and choose a pattern other than Adaptive Cubic or Support Cubic to edit infill direction.");
    toggle_field("solid_infill_direction", config->opt_string("solid_infill_rotate_template") == "", -1, "Clear the solid infill rotation template to edit solid infill direction.");

    toggle_line("infill_overhang_angle", config->opt_enum<InfillPattern>("sparse_infill_pattern") == InfillPattern::ipLateralHoneycomb, -1, "Select the Lateral Honeycomb sparse infill pattern to use this setting.");

    toggle_line("enable_wrapping_detection", supports_wrapping(bundle), -1, "The selected printer does not support wrapping detection.");
}

bool update_process(PresetBundle& bundle, DynamicPrintConfig& candidate, const json& answers, json& question)
{
    auto* config = &candidate;
    const auto& printer = bundle.printers.get_edited_preset().config;
    auto ask = [&](const char* id, const char* message, const char* detail = nullptr) {
        if (answers.contains(id))
            return false;
        question = {{"id", id}, {"message", message}, {"acknowledge", detail == nullptr}};
        if (detail)
            question["detail"] = detail;
        return true;
    };

    if (config->opt_float("layer_height") != bundle.prints.get_edited_preset().config.opt_float("layer_height")) {
        const auto& mins = printer.option<ConfigOptionFloats>("min_layer_height")->values;
        const auto& maxs = printer.option<ConfigOptionFloats>("max_layer_height")->values;
        double low = mins.empty() ? 0 : *std::min_element(mins.begin(), mins.end());
        double high = maxs.empty() ? 0 : *std::max_element(maxs.begin(), maxs.end());
        double height = config->opt_float("layer_height");
        double limit = high > EPSILON && height > high + EPSILON ? high :
                       low > EPSILON && height < low - EPSILON ? low : 0;
        if (limit > 0) {
            if (ask("height_limit", "Layer height is outside the limits set in Printer Settings -> Extruder -> Layer height limits, this may cause printing quality issues.",
                    "Adjust it to the limit (%g mm) automatically?")) {
                question["limit"] = limit;
                return false;
            }
            if (answers.at("height_limit") == true)
                config->set_key_value("layer_height", new ConfigOptionFloat(limit));
        }
    }
    {
        const auto *belt_opt = printer.option<ConfigOptionBool>("belt_printer");
        const auto *raft_opt = config->option<ConfigOptionInt>("raft_layers");
        const auto *shield_opt = config->option<ConfigOptionEnum<DraftShield>>("draft_shield");
        const bool has_raft   = raft_opt != nullptr && raft_opt->value > 0;
        const bool has_shield = shield_opt != nullptr && shield_opt->value != dsDisabled;
        if (belt_opt != nullptr && belt_opt->value && (has_raft || has_shield)) {
            if (ask("belt", "Raft and draft shield are not available on belt printers.\nThey have been disabled."))
                return false;
            if (has_raft)
                config->set_key_value("raft_layers", new ConfigOptionInt(0));
            if (has_shield)
                config->set_key_value("draft_shield", new ConfigOptionEnum<DraftShield>(dsDisabled));
        }
    }

    // layer_height shouldn't be equal to zero
    auto layer_height = config->opt_float("layer_height");
    if (layer_height < EPSILON)
    {
        if (ask("layer_height", "Layer height too small\nIt has been reset to 0.2"))
            return false;
        config->set_key_value("layer_height", new ConfigOptionFloat(0.2));
    }

    //BBS: ironing_spacing shouldn't be too small or equal to zero
    if (config->opt_float("ironing_spacing") < IRONING_SPACING_MIN)
    {
        if (ask("ironing_spacing", "Ironing spacing too small\nIt has been reset to 0.1"))
            return false;
        config->set_key_value("ironing_spacing", new ConfigOptionFloat(0.1));
    }
    if (config->opt_float("support_ironing_spacing") < IRONING_SPACING_MIN)
    {
        if (ask("support_ironing_spacing", "Ironing spacing too small\nIt has been reset to 0.1"))
            return false;
        config->set_key_value("support_ironing_spacing", new ConfigOptionFloat(0.1));
    }

    if (config->option<ConfigOptionFloat>("initial_layer_print_height")->value < EPSILON)
    {
        if (ask("initial_layer_print_height", "Zero initial layer height is invalid.\n\nThe first layer height will be reset to 0.2."))
            return false;
        config->set_key_value("initial_layer_print_height", new ConfigOptionFloat(0.2));
    }

    if (abs(config->option<ConfigOptionFloat>("xy_hole_compensation")->value) > 2)
    {
        if (ask("xy_hole_compensation", "This setting is only used for tuning model size by small amounts.\nFor example, when the model size has small errors or when tolerances are incorrect. For large adjustments, please use the model scale function.\n\nThe value will be reset to 0."))
            return false;
        config->set_key_value("xy_hole_compensation", new ConfigOptionFloat(0));
    }

    if (abs(config->option<ConfigOptionFloat>("xy_contour_compensation")->value) > 2)
    {
        if (ask("xy_contour_compensation", "This setting is only used for tuning model size by small amounts.\nFor example, when the model size has small errors or when tolerances are incorrect. For large adjustments, please use the model scale function.\n\nThe value will be reset to 0."))
            return false;
        config->set_key_value("xy_contour_compensation", new ConfigOptionFloat(0));
    }

    if (config->option<ConfigOptionFloat>("elefant_foot_compensation")->value > 1)
    {
        if (ask("elefant_foot_compensation", "The elephant foot compensation value is too large.\nIf there are significant elephant foot issues, please check other settings.\nThe bed temperature may be too high, for example.\n\nThe value will be reset to 0."))
            return false;
        config->set_key_value("elefant_foot_compensation", new ConfigOptionFloat(0));
    }

    if (config->opt_bool("enable_wrapping_detection") && !supports_wrapping(bundle))
        config->set_key_value("enable_wrapping_detection", new ConfigOptionBool(false));
    double sparse_infill_density = config->option<ConfigOptionPercent>("sparse_infill_density")->value;
    if (
        config->opt_bool("spiral_mode") &&
        ! (config->opt_int("wall_loops") == 1 &&
           config->opt_int("top_shell_layers") == 0 &&
           sparse_infill_density == 0 &&
           ! config->opt_bool("enable_support") &&
           config->opt_int("enforce_support_layers") == 0 &&
           ! config->opt_bool("detect_thin_wall") &&
           ! config->opt_bool("overhang_reverse") &&
            config->opt_enum<TimelapseType>("timelapse_type") == TimelapseType::tlTraditional &&
            !config->opt_bool("enable_wrapping_detection")))
    {
        if (ask("spiral_mode", "Spiral mode only works when wall loops is 1, support is disabled, clumping detection by probing is disabled, top shell layers is 0, sparse infill density is 0 and timelapse type is traditional.",
                "Change these settings automatically?\nYes - Change these settings and enable spiral/vase mode automatically\nNo  - Cancel enabling spiral mode"))
            return false;
        if (answers.at("spiral_mode") == true) {
            config->set_key_value("wall_loops", new ConfigOptionInt(1));
            config->set_key_value("top_shell_layers", new ConfigOptionInt(0));
            config->set_key_value("sparse_infill_density", new ConfigOptionPercent(0));
            config->set_key_value("enable_support", new ConfigOptionBool(false));
            config->set_key_value("enforce_support_layers", new ConfigOptionInt(0));
            config->set_key_value("detect_thin_wall", new ConfigOptionBool(false));
            config->set_key_value("overhang_reverse", new ConfigOptionBool(false));
            config->set_key_value("timelapse_type", new ConfigOptionEnum<TimelapseType>(tlTraditional));
            config->set_key_value("enable_wrapping_detection", new ConfigOptionBool(false));
        }
        else {
            config->set_key_value("spiral_mode", new ConfigOptionBool(false));
        }
    }

    if (config->opt_bool("alternate_extra_wall") &&
        (config->opt_enum<EnsureVerticalShellThickness>("ensure_vertical_shell_thickness") == evstAll)) {
        if (ask("alternate_extra_wall", "Alternate extra wall doesn't work well when ensure vertical shell thickness is set to All.",
                "Change these settings automatically?\n"
                                     "Yes - Change ensure vertical shell thickness to Moderate and enable alternate extra wall\n"
                                     "No  - Don't use alternate extra wall"))
            return false;
        if (answers.at("alternate_extra_wall") == true) {
            config->set_key_value("ensure_vertical_shell_thickness", new ConfigOptionEnum<EnsureVerticalShellThickness>(evstModerate));
            config->set_key_value("alternate_extra_wall", new ConfigOptionBool(true));
        }
        else {
            config->set_key_value("ensure_vertical_shell_thickness", new ConfigOptionEnum<EnsureVerticalShellThickness>(evstAll));
            config->set_key_value("alternate_extra_wall", new ConfigOptionBool(false));
        }
    }
    if (config->opt_bool("enable_prime_tower") && bundle.is_bbl_vendor()) {
        auto wipe_tower_wall_type = config->opt_enum<WipeTowerWallType>("wipe_tower_wall_type");
        if (wipe_tower_wall_type == WipeTowerWallType::wtwCone) {
            config->set_key_value("wipe_tower_wall_type", new ConfigOptionEnum<WipeTowerWallType>(WipeTowerWallType::wtwRectangle));
        }
    }

    if (config->opt_bool("enable_support") && !bundle.prints.get_edited_preset().config.opt_bool("enable_support"))
        config->set_key_value("detect_overhang_wall", new ConfigOptionBool(true));
    if (config->opt_bool("enable_support")) {
        auto   support_type = config->opt_enum<SupportType>("support_type");
        auto   support_style = config->opt_enum<SupportMaterialStyle>("support_style");
        std::set<int> enum_set_normal = { smsDefault, smsGrid, smsSnug };
        std::set<int> enum_set_tree   = { smsDefault, smsTreeSlim, smsTreeStrong, smsTreeHybrid, smsTreeOrganic };
        auto &           set             = is_tree(support_type) ? enum_set_tree : enum_set_normal;
        if (set.find(support_style) == set.end()) {
            config->set_key_value("support_style", new ConfigOptionEnum<SupportMaterialStyle>(smsDefault));
        }
    }

    const int filament_cnt = int(bundle.filament_presets.size());
    // BBS
    // Reset filament overrides pointing at a slot that no longer exists. Support, brim and the wipe
    // tower additionally reject mixed slots: the engine consumes those keys directly, so a virtual
    // slot would reach the G-code unresolved, while the per-feature keys are resolved per layer.
    static const char* physical_only_keys[] = { "support_filament", "support_interface_filament", "brim_filament_id", "wipe_tower_filament" };
    auto reset_invalid_filament = [&](const char* key, bool allow_mixed) {
        auto* opt = dynamic_cast<ConfigOptionInt*>(config->option(key, false));
        if (opt == nullptr)
            return;
        const int  val          = opt->getInt();
        const bool out_of_range = val > filament_cnt;
        const bool is_mixed     = !allow_mixed && val > 0 && val <= filament_cnt &&
                                  bundle.is_mixed_filament(val - 1);
        if (!out_of_range && !is_mixed)
            return;
        config->set_key_value(key, new ConfigOptionInt(0));
    };
    for (const char* key : physical_only_keys)
        reset_invalid_filament(key, false);
    for (const char* key : feature_filament_keys)
        reset_invalid_filament(key, true);

    if (config->opt_enum<SeamScarfType>("seam_slope_type") != SeamScarfType::None &&
        config->get_abs_value("seam_slope_start_height") >= config->opt_float("layer_height")) {
        if (ask("seam_slope_start_height", "seam_slope_start_height needs to be smaller than layer_height.\nReset to 0."))
            return false;
        config->set_key_value("seam_slope_start_height", new ConfigOptionFloatOrPercent(0, false));
    }

    // layer_height shouldn't be equal to zero
    float skin_depth = config->opt_float("skin_infill_depth");
    if (config->opt_float("infill_lock_depth") > skin_depth) {
        // xgettext:no-c-format, no-boost-format
        if (ask("infill_lock_depth", "Lock depth should be smaller than skin depth.\nReset to 50% of skin depth."))
            return false;
        config->set_key_value("infill_lock_depth", new ConfigOptionFloat(skin_depth / 2));
    }

    bool have_arachne = config->opt_enum<PerimeterGeneratorType>("wall_generator") == PerimeterGeneratorType::Arachne;
    if (config->opt_enum<FuzzySkinMode>("fuzzy_skin_mode") != FuzzySkinMode::Displacement && !have_arachne) {
        if (ask("fuzzy_skin_mode", "Both [Extrusion] and [Combined] modes of Fuzzy Skin require the Arachne Wall Generator to be enabled.",
                "Change these settings automatically?\n"
                                    "Yes - Enable Arachne Wall Generator\n"
                                    "No  - Disable Arachne Wall Generator and set [Displacement] mode of the Fuzzy Skin"))
            return false;
        if (answers.at("fuzzy_skin_mode") == true)
            config->set_key_value("wall_generator", new ConfigOptionEnum<PerimeterGeneratorType>(PerimeterGeneratorType::Arachne));
        else
            config->set_key_value("fuzzy_skin_mode", new ConfigOptionEnum<FuzzySkinMode>(FuzzySkinMode::Displacement));
    }
    json unused;
    process_toggles(bundle, candidate, unused);
    return true;
}
} // namespace Slic3r::Web
