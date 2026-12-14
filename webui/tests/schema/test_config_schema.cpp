#include "schema/ConfigSchema.hpp"

#include "libslic3r/PrintConfig.hpp"

#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>
#include <nlohmann/json.hpp>

#include <set>
#include <string>

using nlohmann::json;
using Slic3r::Web::config_schema;

namespace {

const json& schema()
{
    static const json s = config_schema();
    return s;
}

const json& option(const std::string& key) { return schema().at("options").at(key); }

bool contains(const json& array, const std::string& value)
{
    for (const json& item : array)
        if (item == value)
            return true;
    return false;
}

} // namespace

TEST_CASE("The schema lists every option of the option table", "[ConfigSchema]")
{
    CHECK(schema().at("format") == Slic3r::Web::CONFIG_SCHEMA_FORMAT);
    CHECK(schema().at("options").size() == Slic3r::print_config_def.options.size());
}

TEST_CASE("Every option has a known type, mode and preset list", "[ConfigSchema]")
{
    const std::set<std::string> types{"float", "floats", "int", "ints", "string", "strings", "percent", "percents",
                                      "float_or_percent", "floats_or_percents", "point", "points", "point3", "bool",
                                      "bools", "enum", "enums", "points_groups", "ints_groups", "none"};
    const std::set<std::string> modes{"simple", "advanced", "expert", "develop"};
    unsigned bad_types = 0, bad_modes = 0, enums_without_values = 0, missing_presets = 0;
    for (const auto& [key, o] : schema().at("options").items()) {
        bad_types += types.count(o.at("type").get<std::string>()) ? 0 : 1;
        bad_modes += modes.count(o.at("mode").get<std::string>()) ? 0 : 1;
        const std::string type = o.at("type");
        if ((type == "enum" || type == "enums") && !o.contains("enum_values"))
            ++enums_without_values;
        missing_presets += o.at("presets").is_array() ? 0 : 1;
    }
    CHECK(bad_types == 0);
    CHECK(bad_modes == 0);
    CHECK(enums_without_values == 0);
    CHECK(missing_presets == 0);
}

TEST_CASE("A numeric option carries its label, category, unit, limits and default", "[ConfigSchema]")
{
    const json& layer_height = option("layer_height");
    CHECK(layer_height.at("type") == "float");
    CHECK(layer_height.at("label") == "Layer height");
    CHECK(layer_height.at("category") == "Quality");
    CHECK(layer_height.at("sidetext") == "mm");
    CHECK(layer_height.at("min") == 0);
    CHECK_FALSE(layer_height.contains("max")); // unlimited
    CHECK(contains(layer_height.at("presets"), "print"));

    const json& wall_loops = option("wall_loops");
    CHECK(wall_loops.at("type") == "int");
    CHECK(wall_loops.at("max") == 1000);
    CHECK(wall_loops.at("default") == "2");
}

TEST_CASE("An enum option lists its values and a label for each", "[ConfigSchema]")
{
    const json& pattern = option("sparse_infill_pattern");
    CHECK(pattern.at("type") == "enum");
    CHECK(contains(pattern.at("enum_values"), "rectilinear"));
    CHECK(contains(pattern.at("enum_values"), "grid"));
    CHECK(pattern.at("enum_labels").size() == pattern.at("enum_values").size());
}

TEST_CASE("Options are marked with the presets that hold them", "[ConfigSchema]")
{
    const json& nozzle = option("nozzle_diameter");
    CHECK(nozzle.at("type") == "floats");
    CHECK(nozzle.at("mode") == "advanced");
    CHECK(contains(nozzle.at("presets"), "printer"));
    CHECK(nozzle.value("per_extruder", false));

    const json& filament_type = option("filament_type");
    CHECK(filament_type.at("gui_type") == "f_enum_open");
    CHECK(contains(filament_type.at("presets"), "filament"));
    CHECK_FALSE(contains(filament_type.at("presets"), "print"));

    // Listed twice by Preset::printer_options(), marked once.
    CHECK(option("nozzle_type").at("presets") == json::array({"printer"}));
}

TEST_CASE("Percent options carry max_literal, the check for a missing %", "[ConfigSchema]")
{
    const json& density = option("sparse_infill_density");
    CHECK(density.at("type") == "percent");
    CHECK(density.at("sidetext") == "%");
    CHECK(density.contains("max_literal"));
}
