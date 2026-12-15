// Ported from src/slic3r/GUI/DeviceCore/DevHMS.cpp
// Ported from src/slic3r/GUI/DeviceCore/DevConfigUtil.cpp
// Ported from src/slic3r/GUI/DeviceManager.cpp
#include "bambu/BambuService.hpp"

#include <charconv>
#include <cstdio>
#include <fstream>
#include <limits>
#include <map>

namespace Slic3r { namespace Web {

using nlohmann::json;
namespace fs = std::filesystem;

// DevPrinterConfigUtil::get_all_model_id_with_name uses wxDir. Keep the model id as
// the key because different machines can share a display name (O1C and O1C2).
json bambu_models(const fs::path& resources)
{
    json models = json::object();
    std::error_code ec;
    for (fs::directory_iterator it(resources / "printers", ec), end; !ec && it != end; it.increment(ec)) {
        const auto& path = it->path();
        if (path.extension() != ".json" || !it->is_regular_file(ec))
            continue;
        std::ifstream input(path);
        if (!input)
            continue;
        auto profiles = json::parse(input, nullptr, false);
        const auto base = profiles.find("00.00.00.00");
        if (base == profiles.end() || !base->is_object() || !base->contains("model_id") ||
            base->at("model_id") != path.stem().u8string() || !base->contains("display_name") ||
            !base->at("display_name").is_string() || !base->contains("print") || !base->at("print").is_object())
            continue;
        models[path.stem().u8string()] = std::move(profiles);
    }
    return models;
}

// MachineObject accepts both decimal strings and integers in push_status.
static int64_t integer(const json& value)
{
    if (value.is_number_integer() && value >= 0 && value <= std::numeric_limits<int64_t>::max())
        return value.get<int64_t>();
    if (!value.is_string())
        return -1;
    const auto& text = value.get_ref<const std::string&>();
    const char* end = text.data() + text.size();
    int64_t parsed;
    const auto result = std::from_chars(text.data(), end, parsed);
    return result.ec == std::errc{} && result.ptr == end ? parsed : -1;
}

// An explicit ams.ams array replaces the tray inventory. A push containing only
// the active tray or humidity must leave the preceding inventory intact.
static json ams_slots(const json& units)
{
    std::map<int, json> slots;
    for (const auto& unit : units) {
        if (!unit.contains("id") || !unit.contains("tray") || !unit.at("tray").is_array())
            continue;
        const auto id = integer(unit.at("id"));
        if (id < 0 || id >= 254)
            continue;
        for (const auto& tray : unit.at("tray")) {
            if (!tray.contains("id") || !tray.contains("tray_type") || !tray.at("tray_type").is_string())
                continue;
            const auto index = integer(tray.at("id"));
            const auto type = tray.at("tray_type").get<std::string>();
            if (index < 0 || index >= 4 || type.empty())
                continue;
            const int slot = int(id * 4 + index);
            json item = {{"slot", slot}, {"type", type}};
            if (tray.contains("tray_color") && tray.at("tray_color").is_string()) {
                const auto color = tray.at("tray_color").get<std::string>();
                if ((color.size() == 8 || color.size() == 6) &&
                    color.find_first_not_of("0123456789ABCDEFabcdef") == std::string::npos)
                    item["color"] = "#" + color.substr(0, 6);
            }
            if (tray.contains("remain")) {
                const auto remain = integer(tray.at("remain"));
                if (remain >= 0 && remain <= 100)
                    item["remaining"] = remain;
            }
            slots[slot] = std::move(item);
        }
    }
    auto result = json::array();
    for (const auto& entry : slots)
        result.push_back(entry.second);
    return result;
}

// DevHMSItem::get_long_error_code omits the reserved attribute byte.
static json health_messages(const json& items)
{
    auto alerts = json::array();
    for (const auto& item : items) {
        if (!item.contains("attr") || !item.contains("code"))
            continue;
        const auto attr = integer(item.at("attr"));
        const auto code = integer(item.at("code"));
        if (attr < 0 || attr > 0xffffffffLL || code < 0 || code > 0x4ffff)
            continue;
        char id[17];
        std::snprintf(id, sizeof(id), "%08X%08X", static_cast<unsigned>(attr) & 0xffffff00U, static_cast<unsigned>(code));
        alerts.push_back({{"code", id}, {"level", code >> 16}});
    }
    return alerts;
}

json bambu_status_patch(const json& report)
{
    json patch = json::object();
    // MachineObject::parse_version prefers the OTA module. Never expose module serials.
    const auto info = report.find("info");
    if (info != report.end() && info->contains("command") && info->at("command") == "get_version" &&
        info->contains("module") && info->at("module").is_array()) {
        for (const auto& module : info->at("module")) {
            if (!module.contains("name") || module.at("name") != "ota" ||
                !module.contains("sw_ver") || !module.at("sw_ver").is_string())
                continue;
            const auto version = module.at("sw_ver").get<std::string>();
            if (!version.empty() && version.size() <= 32 && version.find_first_not_of("0123456789.") == std::string::npos)
                patch["firmware"] = version;
        }
    }
    const auto it = report.find("print");
    if (it == report.end() || !it->is_object() || !it->contains("command") || it->at("command") != "push_status")
        return patch;
    for (const auto& entry : it->items()) {
        const auto& key = entry.key();
        const auto& value = entry.value();
        if (key == "ams" && value.contains("ams") && value.at("ams").is_array())
            patch["slots"] = ams_slots(value.at("ams"));
        else if (key == "hms" && value.is_array())
            patch["hms"] = health_messages(value);
        else if (key == "nozzle_diameter") {
            for (int tenths : {2, 4, 6, 8})
                if (value == "0." + std::to_string(tenths) || value == tenths / 10.0)
                    patch[key] = tenths / 10.0;
        } else if (key == "gcode_state" && value.is_string())
            patch["gcode_state"] = value;
        else if (key == "nozzle_temper" || key == "bed_temper" || key == "chamber_temper" ||
                 key == "nozzle_target_temper" || key == "bed_target_temper") {
            if (value.is_number())
                patch[key] = value;
        } else if (key == "mc_percent" || key == "mc_remaining_time" || key == "print_error" ||
                   key == "layer_num" || key == "total_layer_num") {
            const auto number = integer(value);
            if (number < 0)
                continue;
            if (key == "mc_percent") {
                if (number <= 100)
                    patch["percent"] = number;
            } else if (key == "mc_remaining_time") {
                if (number <= std::numeric_limits<int>::max() / 60)
                    patch["remaining_seconds"] = number * 60;
            } else {
                patch[key] = number;
            }
        }
    }
    return patch;
}

}} // namespace Slic3r::Web
