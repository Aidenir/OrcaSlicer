// Ported from src/slic3r/GUI/Plater.cpp
// Ported from src/slic3r/GUI/GUI_App.cpp
//
// get_min_flush_volumes(), Sidebar::auto_calc_flushing_volumes_internal() and is_support_filament().

#include "presets/FlushVolumes.hpp"

#include "libslic3r/FlushVolCalc.hpp"
#include "libslic3r/PresetBundle.hpp"
#include "libslic3r/PrintConfig.hpp"

#include <boost/algorithm/string/classification.hpp>
#include <boost/algorithm/string/split.hpp>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <optional>
#include <string>
#include <vector>

namespace Slic3r { namespace Web {

namespace {

Rgba parse_colour(const std::string& hex)
{
    Rgba out{0, 0, 0, 255};
    if (hex.size() != 7 && hex.size() != 9)
        return out;
    const unsigned long value = std::strtoul(hex.c_str() + 1, nullptr, 16);
    const unsigned long rgb   = hex.size() == 9 ? value >> 8 : value;
    out = {static_cast<unsigned char>(rgb >> 16), static_cast<unsigned char>(rgb >> 8), static_cast<unsigned char>(rgb),
           static_cast<unsigned char>(hex.size() == 9 ? value : 255)};
    return out;
}

std::vector<int> get_min_flush_volumes(const DynamicPrintConfig& full_config, size_t nozzle_id, size_t filaments)
{
    const auto* nozzle_volume_opt = full_config.option<ConfigOptionFloatsNullable>("nozzle_volume");
    const int   nozzle_volume     = nozzle_volume_opt != nullptr ? int(nozzle_volume_opt->get_at(nozzle_id)) : 0;

    const auto* level_opt             = full_config.option<ConfigOptionInt>("enable_long_retraction_when_cut");
    const int   machine_enabled_level = level_opt != nullptr ? level_opt->value : 0;
    const auto* machine_opt           = full_config.option<ConfigOptionBools>("long_retractions_when_cut");
    const bool  machine_activated     = machine_opt != nullptr && machine_opt->get_at(nozzle_id);

    const auto* filament_distance = full_config.option<ConfigOptionFloats>("filament_retraction_distances_when_cut");
    const auto* printer_distance  = full_config.option<ConfigOptionFloats>("retraction_distances_when_cut");
    const auto* filament_long     = full_config.option<ConfigOptionBools>("filament_long_retractions_when_cut");

    std::vector<int> volumes;
    for (size_t idx = 0; idx < filaments; ++idx) {
        const double printer_length = printer_distance != nullptr ? printer_distance->get_at(nozzle_id) : 18.;
        int          retract_length = machine_enabled_level && machine_activated ? int(printer_length) : 0;
        const int    activated      = filament_long != nullptr && !filament_long->values.empty() ? filament_long->get_at(idx) : 0;
        if (activated == 0)
            retract_length = 0;
        else if (activated == 1 && machine_enabled_level == LongRectrationLevel::EnableFilament) {
            const double length = filament_distance != nullptr && !filament_distance->values.empty() ? filament_distance->get_at(idx) : 18.;
            retract_length      = int(std::isnan(length) ? printer_length : length);
        }
        int volume = nozzle_volume;
        volume -= PI * 1.75 * 1.75 / 4 * retract_length;
        volumes.push_back(volume);
    }
    return volumes;
}

} // namespace

// The colours of a slot: several for a multi-colour filament.
std::vector<std::string> slot_colours(const PresetBundle& bundle, size_t slot)
{
    auto value = [slot](const ConfigOptionStrings* option) {
        return option != nullptr && slot < option->values.size() ? option->values[slot] : std::string();
    };
    std::vector<std::string> colours;
    const std::string        multi = value(bundle.project_config.option<ConfigOptionStrings>("filament_multi_colour"));
    if (!multi.empty())
        boost::split(colours, multi, boost::is_any_of(" "), boost::token_compress_on);
    std::string colour = value(bundle.project_config.option<ConfigOptionStrings>("filament_colour"));
    if (colour.empty()) {
        const Preset* preset = bundle.filaments.find_preset(bundle.filament_presets[slot]);
        const auto*   own    = preset != nullptr ? preset->config.option<ConfigOptionStrings>("filament_colour") : nullptr;
        if (own != nullptr && !own->values.empty())
            colour = own->values.front();
    }
    // The multi-colour list can lag behind a colour set on its own.
    if (colours.empty() || colours.front() != colour)
        colours = {colour};
    return colours;
}

bool is_support_filament(const PresetBundle& bundle, size_t slot)
{
    const Preset* filament = bundle.filaments.find_preset(bundle.filament_presets[slot]);
    if (filament == nullptr)
        return false;
    const auto* support = filament->config.option<ConfigOptionBools>("filament_is_support");
    return support != nullptr && support->get_at(0);
}

std::vector<double> calculated_flush_volumes(const PresetBundle& bundle, const std::vector<bool>& changed, const FlushRules& rules)
{
    const size_t filaments = bundle.filament_presets.size();
    const DynamicPrintConfig full_config   = bundle.full_config();
    const size_t             extruder_nums = bundle.get_printer_extruder_count();
    auto                     project       = bundle.project_config.option<ConfigOptionFloats>("flush_volumes_matrix")->values;
    const auto*              datasets      = full_config.option<ConfigOptionIntsNullable>("nozzle_flush_dataset");
    if (project.size() != filaments * filaments * extruder_nums)
        return {};

    for (size_t extruder_id = 0; extruder_id < extruder_nums; ++extruder_id) {
        std::vector<double>    matrix            = get_flush_volumes_matrix(project, int(extruder_id), extruder_nums);
        const std::vector<int> min_flush_volumes = get_min_flush_volumes(full_config, extruder_id, filaments);
        const int              dataset           = datasets != nullptr ? datasets->get_at(extruder_id) : 0;

        for (size_t from_idx = 0; from_idx < filaments; ++from_idx)
            for (size_t to_idx = 0; to_idx < filaments; ++to_idx) {
                // A mixed-colour slot is virtual and is never flushed to or from.
                if (from_idx == to_idx || (!changed[from_idx] && !changed[to_idx]) || bundle.is_mixed_filament(from_idx) ||
                    bundle.is_mixed_filament(to_idx))
                    continue;
                int flushing_volume = 0;
                if (is_support_filament(bundle, to_idx))
                    flushing_volume = g_flush_volume_to_support;
                else {
                    FlushVolCalculator calculator(min_flush_volumes[from_idx], g_max_flush_volume, dataset);
                    for (const std::string& from_colour : slot_colours(bundle, from_idx))
                        for (const std::string& to_colour : slot_colours(bundle, to_idx)) {
                            const Rgba from = parse_colour(from_colour), to = parse_colour(to_colour);
                            const std::optional<int> fixed = rules.fixed_volume ? rules.fixed_volume(from, to) : std::nullopt;
                            const int volume = fixed ? *fixed :
                                calculator.calc_flush_vol(from.a, from.r, from.g, from.b, to.a, to.r, to.g, to.b);
                            flushing_volume = std::max(flushing_volume, volume);
                        }
                    if (is_support_filament(bundle, from_idx))
                        flushing_volume = std::max(flushing_volume, g_min_flush_volume_from_support);
                }
                matrix[filaments * from_idx + to_idx] = flushing_volume;
            }
        set_flush_volumes_matrix(project, matrix, int(extruder_id), extruder_nums);
    }
    return project;
}

}} // namespace Slic3r::Web
