#include "ConfigSchema.hpp"

#include "libslic3r/Config.hpp"
#include "libslic3r/Preset.hpp"
#include "libslic3r/PrintConfig.hpp"
#include "libslic3r_version.h"

#include <algorithm>
#include <cfloat>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>

namespace Slic3r { namespace Web {

namespace {

const char* type_name(ConfigOptionType type)
{
    switch (type) {
    case coNone: return "none";
    case coFloat: return "float";
    case coFloats: return "floats";
    case coInt: return "int";
    case coInts: return "ints";
    case coString: return "string";
    case coStrings: return "strings";
    case coPercent: return "percent";
    case coPercents: return "percents";
    case coFloatOrPercent: return "float_or_percent";
    case coFloatsOrPercents: return "floats_or_percents";
    case coPoint: return "point";
    case coPoints: return "points";
    case coPoint3: return "point3";
    case coBool: return "bool";
    case coBools: return "bools";
    case coEnum: return "enum";
    case coEnums: return "enums";
    case coPointsGroups: return "points_groups";
    case coIntsGroups: return "ints_groups";
    case coVectorType: break;
    }
    // A type added upstream: fail the dump, so the schema and the client learn about it together.
    throw std::runtime_error("config schema: unknown option type " + std::to_string(int(type)));
}

const char* gui_type_name(ConfigOptionDef::GUIType type)
{
    using T = ConfigOptionDef::GUIType;
    switch (type) {
    case T::undefined: return "";
    case T::i_enum_open: return "i_enum_open";
    case T::f_enum_open: return "f_enum_open";
    case T::color: return "color";
    case T::select_open: return "select_open";
    case T::slider: return "slider";
    case T::legend: return "legend";
    case T::one_string: return "one_string";
    case T::plugin_picker: return "plugin_picker";
    case T::plugin_config: return "plugin_config";
    case T::printer_agent_select: return "printer_agent_select";
    case T::curve: return "curve";
    }
    throw std::runtime_error("config schema: unknown gui_type " + std::to_string(int(type)));
}

const char* mode_name(ConfigOptionMode mode)
{
    switch (mode) {
    case comSimple: return "simple";
    case comAdvanced: return "advanced";
    case comExpert: return "expert";
    case comDevelop: return "develop";
    }
    throw std::runtime_error("config schema: unknown mode " + std::to_string(int(mode)));
}

const char* technology_name(PrinterTechnology technology)
{
    switch (technology) {
    case ptFFF: return "FFF";
    case ptSLA: return "SLA";
    case ptUnknown: return "unknown";
    case ptAny: return "any";
    }
    throw std::runtime_error("config schema: unknown printer technology " + std::to_string(int(technology)));
}

} // namespace

nlohmann::json option_schema(const ConfigOptionDef& def)
{
    nlohmann::json o{
        {"type", type_name(def.type)},
        {"label", def.label},
        {"full_label", def.full_label},
        {"category", def.category},
        {"tooltip", def.tooltip},
        {"sidetext", def.sidetext},
        {"mode", mode_name(def.mode)},
        {"printer_technology", technology_name(def.printer_technology)},
        {"nullable", def.nullable},
        {"default", def.default_value ? nlohmann::json(def.default_value->serialize()) : nlohmann::json()},
    };
    // The rest only when set, which keeps the file small enough to read.
    if (def.min != -FLT_MAX)
        o["min"] = def.min;
    if (def.max != FLT_MAX)
        o["max"] = def.max;
    if (def.type == coPercent || def.type == coPercents || def.type == coFloatOrPercent || def.type == coFloatsOrPercents)
        o["max_literal"] = def.max_literal;
    if (!def.enum_values.empty())
        o["enum_values"] = def.enum_values;
    if (!def.enum_labels.empty())
        o["enum_labels"] = def.enum_labels;
    if (const char* gui_type = gui_type_name(def.gui_type); *gui_type != '\0')
        o["gui_type"] = gui_type;
    if (!def.gui_flags.empty())
        o["gui_flags"] = def.gui_flags;
    if (!def.ratio_over.empty())
        o["ratio_over"] = def.ratio_over;
    if (!def.aliases.empty())
        o["aliases"] = def.aliases;
    if (!def.shortcut.empty())
        o["shortcut"] = def.shortcut;
    if (!def.plugin_type.empty())
        o["plugin_type"] = def.plugin_type;
    if (def.multiline)
        o["multiline"] = true;
    if (def.full_width)
        o["full_width"] = true;
    if (def.is_code)
        o["is_code"] = true;
    if (def.readonly)
        o["readonly"] = true;
    if (def.height >= 0)
        o["height"] = def.height;
    if (def.width >= 0)
        o["width"] = def.width;
    return o;
}

nlohmann::json config_schema()
{
    nlohmann::json options = nlohmann::json::object();
    for (const auto& [key, def] : print_config_def.options)
        options[key] = option_schema(def);

    // Which presets hold the option: the settings tabs, and what "save preset" writes, follow this.
    const auto mark = [&options](const std::vector<std::string>& keys, const char* preset) {
        for (const std::string& key : keys)
            // A key may be listed twice (Preset::printer_options() lists nozzle_type twice).
            if (auto it = options.find(key); it != options.end()) {
                nlohmann::json& presets = (*it)["presets"];
                if (std::find(presets.begin(), presets.end(), preset) == presets.end())
                    presets.push_back(preset);
            }
    };
    mark(Preset::print_options(), "print");
    mark(Preset::filament_options(), "filament");
    mark(Preset::printer_options(), "printer");
    const std::set<std::string> per_extruder(Preset::nozzle_options().begin(), Preset::nozzle_options().end());
    for (auto& [key, o] : options.items()) {
        if (!o.contains("presets"))
            o["presets"] = nlohmann::json::array();
        if (per_extruder.count(key))
            o["per_extruder"] = true;
    }

    return {
        {"format", CONFIG_SCHEMA_FORMAT},
        {"version", SoftFever_VERSION},
        {"options", std::move(options)},
    };
}

}} // namespace Slic3r::Web
