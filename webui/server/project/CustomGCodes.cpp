#include "CustomGCodes.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <utility>

namespace Slic3r { namespace Web {

using nlohmann::json;

namespace {

constexpr std::array<std::pair<CustomGCode::Type, const char*>, 5> type_names{{
    {CustomGCode::ColorChange, "ColorChange"},
    {CustomGCode::PausePrint, "PausePrint"},
    {CustomGCode::ToolChange, "ToolChange"},
    {CustomGCode::Template, "Template"},
    {CustomGCode::Custom, "Custom"},
}};

constexpr std::array<std::pair<CustomGCode::Mode, const char*>, 4> mode_names{{
    {CustomGCode::Undef, ""},
    {CustomGCode::SingleExtruder, CustomGCode::SingleExtruderMode},
    {CustomGCode::MultiAsSingle, CustomGCode::MultiAsSingleMode},
    {CustomGCode::MultiExtruder, CustomGCode::MultiExtruderMode},
}};

} // namespace

json custom_gcodes_json(const CustomGCode::Info& info)
{
    json gcodes = json::array();
    for (const CustomGCode::Item& item : info.gcodes) {
        const auto type = std::find_if(type_names.begin(), type_names.end(), [&](const auto& t) { return t.first == item.type; });
        gcodes.push_back({{"print_z", item.print_z},
                          {"type", type == type_names.end() ? "Unknown" : type->second},
                          {"extruder", item.extruder},
                          {"color", item.color},
                          {"extra", item.extra}});
    }
    const auto mode = std::find_if(mode_names.begin(), mode_names.end(), [&](const auto& m) { return m.first == info.mode; });
    return {{"mode", mode == mode_names.end() ? "" : mode->second}, {"gcodes", std::move(gcodes)}};
}

std::optional<CustomGCode::Info> parse_custom_gcodes(const json& in, std::string& error)
{
    error = "Expected {\"mode\", \"gcodes\": [{\"print_z\", \"type\", \"extruder\", \"color\"?, \"extra\"?}]}.";
    if (!in.is_object() || !in.contains("gcodes") || !in["gcodes"].is_array())
        return std::nullopt;
    CustomGCode::Info info;
    if (in.contains("mode")) {
        if (!in["mode"].is_string())
            return std::nullopt;
        const auto mode = std::find_if(mode_names.begin(), mode_names.end(), [&](const auto& m) { return in["mode"] == m.second; });
        if (mode == mode_names.end()) {
            error = "Unknown mode " + in["mode"].dump() + ".";
            return std::nullopt;
        }
        info.mode = mode->first;
    }
    for (const json& item : in["gcodes"]) {
        if (!item.is_object() || !item.contains("print_z") || !item["print_z"].is_number() || !item.contains("type") ||
            !item["type"].is_string() || !item.contains("extruder") || !item["extruder"].is_number_integer() ||
            (item.contains("color") && !item["color"].is_string()) || (item.contains("extra") && !item["extra"].is_string()))
            return std::nullopt;
        const auto type = std::find_if(type_names.begin(), type_names.end(), [&](const auto& t) { return item["type"] == t.second; });
        if (type == type_names.end()) {
            error = "Unknown type " + item["type"].dump() + ".";
            return std::nullopt;
        }
        const double print_z  = item["print_z"].get<double>();
        const int    extruder = item["extruder"].get<int>();
        if (!std::isfinite(print_z) || print_z <= 0. || extruder < 1) {
            error = "A code's print_z is a height above the bed and its extruder counts from 1.";
            return std::nullopt;
        }
        info.gcodes.push_back({print_z, type->first, extruder, item.value("color", std::string()), item.value("extra", std::string())});
    }
    // By height, as the desktop keeps them.
    std::stable_sort(info.gcodes.begin(), info.gcodes.end());
    error.clear();
    return info;
}

}} // namespace Slic3r::Web
