// Ported from src/slic3r/GUI/DeviceCore/DevCalib.cpp
// Ported from src/slic3r/GUI/DeviceCore/DevExtruderSystem.cpp
// Ported from src/slic3r/GUI/DeviceCore/DevFilaSystem.cpp
// Ported from src/slic3r/GUI/DeviceCore/DevPrintOptions.cpp
// Ported from src/slic3r/GUI/DeviceCore/DevHMS.cpp
// Ported from src/slic3r/GUI/DeviceCore/DevConfigUtil.cpp
// Ported from src/slic3r/GUI/DeviceManager.cpp
#include "bambu/BambuService.hpp"

#include <charconv>
#include <cstdio>
#include <cmath>
#include <cstdint>
#include <string>
#include <system_error>
#include <utility>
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
static void read_trays(const json& units, AmsInventory& inventory)
{
    inventory.trays.clear();
    for (const auto& unit : units) {
        if (!unit.contains("id") || !unit.contains("tray") || !unit.at("tray").is_array())
            continue;
        const auto id = integer(unit.at("id"));
        if (id < 0 || id >= 254)
            continue;
        // DevFilaSystem uses the low nibble to distinguish mixed AMS Lite and AMS HT.
        const auto info = unit.contains("info") && unit.at("info").is_string() ? unit.at("info").get<std::string>() : "";
        for (const auto& tray : unit.at("tray")) {
            if (!tray.contains("id") || !tray.contains("tray_type") || !tray.at("tray_type").is_string())
                continue;
            const auto index = integer(tray.at("id"));
            const auto type = tray.at("tray_type").get<std::string>();
            if (index < 0 || index >= 4 || type.empty() || tray.contains("tray_slot_placeholder"))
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
            int bit = slot;
            if (!info.empty() && info.back() == '5')
                bit = 24 + int(index);
            else if (id >= 128)
                bit = 16 + int(id - 128);
            inventory.trays[slot] = {bit, std::move(item)};
        }
    }
}

// Presence and remaining percentage are independent. In particular a loaded
// non-RFID spool may report zero. A removal can arrive without a tray array.
static void update_ams(const json& ams, AmsInventory& inventory, json& patch)
{
    const bool full = ams.contains("ams") && ams.at("ams").is_array();
    if (full)
        read_trays(ams.at("ams"), inventory);
    bool changed = full;
    if (ams.contains("tray_exist_bits")) {
        const auto& bits = ams.at("tray_exist_bits");
        uint32_t mask = 0;
        if (bits.is_string()) {
            const auto& text = bits.get_ref<const std::string&>();
            const auto end = text.data() + text.size();
            const auto parsed = std::from_chars(text.data(), end, mask, 16);
            changed = true;
            inventory.present = parsed.ec == std::errc{} && parsed.ptr == end ? mask : 0;
        } else if (bits.is_number_integer() && integer(bits) >= 0 && integer(bits) <= std::numeric_limits<uint32_t>::max()) {
            inventory.present = bits.get<uint32_t>();
            changed = true;
        }
    }
    if (!changed)
        return;
    auto& slots = patch["slots"] = json::array();
    for (auto it = inventory.trays.begin(); it != inventory.trays.end();) {
        const auto& tray = it->second;
        if (inventory.present && tray.bit < 32 && !(*inventory.present & (uint32_t{1} << tray.bit))) {
            it = inventory.trays.erase(it);
        } else {
            slots.push_back(tray.slot);
            ++it;
        }
    }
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

// Keep measurements separate from the tray identity used during print review.
static double measurement(const json& value)
{
    if (value.is_number()) return value.get<double>();
    if (!value.is_string()) return -1;
    const auto& text = value.get_ref<const std::string&>();
    const auto end = text.data() + text.size();
    double number;
    const auto result = std::from_chars(text.data(), end, number);
    return result.ec == std::errc{} && result.ptr == end && std::isfinite(number) ? number : -1;
}

static void ams_status(const json& ams, json& patch)
{
    for (const auto key : {"insert_flag", "power_on_flag", "calibrate_remain_flag"})
        if (ams.contains(key) && ams.at(key).is_boolean()) patch[key] = ams.at(key);
    if (ams.contains("tray_now")) {
        const auto slot = integer(ams.at("tray_now"));
        if (slot >= 0 && slot <= 255) patch["active_tray"] = slot;
    }
    if (!ams.contains("ams") || !ams.at("ams").is_array()) return;
    auto& units = patch["ams_units"] = json::array();
    for (const auto& unit : ams.at("ams")) {
        if (!unit.contains("id")) continue;
        const auto id = integer(unit.at("id"));
        if (id < 0 || id >= 254 || units.size() >= 32) continue;
        json row{{"id", id}};
        for (const auto key : {"humidity", "humidity_raw", "temp"}) {
            if (!unit.contains(key)) continue;
            const auto v = measurement(unit.at(key));
            if (v >= 0 && v <= 100) row[key] = v;
        }
        units.push_back(row);
    }
}

// MachineObject::parse_status and DevPrintOptions accept both packed and legacy reports.
static void inspection_status(const json& camera, json& patch)
{
    for (const auto key : {"first_layer_inspector", "buildplate_marker_detector", "printing_monitor", "spaghetti_detector"})
        if (camera.contains(key) && camera.at(key).is_boolean()) patch[key] = camera.at(key);
    if (camera.contains("halt_print_sensitivity")) {
        const auto& level = camera.at("halt_print_sensitivity");
        if (level == "low" || level == "medium" || level == "high" || level == "never_halt")
            patch[camera.contains("printing_monitor") ? "printing_monitor_level" : "spaghetti_detector_level"] = level;
    }
    if (!camera.contains("cfg")) return;
    const auto cfg = integer(camera.at("cfg"));
    if (cfg < 0) return;
    int bit = 7;
    for (const auto key : {"spaghetti_detector", "pileup_detector", "clump_detector", "airprint_detector"}) {
        patch[key] = ((cfg >> bit) & 1) != 0;
        const auto level = (cfg >> (bit + 1)) & 3;
        if (level < 3) patch[std::string(key) + "_level"] = level == 0 ? "low" : level == 1 ? "medium" : "high";
        bit += 3;
    }
}

static void calibration_history(const json& reply, json& patch)
{
    if (!reply.contains("filaments") || !reply.at("filaments").is_array()) return;
    auto& rows = patch["calibrations"] = json::array();
    for (const auto& f : reply.at("filaments")) {
        if (!f.contains("k_value") || rows.size() >= 256) continue;
        const auto k = measurement(f.at("k_value"));
        if (k < 0 || k > 10) continue;
        json row{{"k", k}};
        for (const auto key : {"name", "filament_id"})
            if (f.contains(key) && f.at(key).is_string() && f.at(key).get_ref<const std::string&>().size() <= 100)
                row[key] = f.at(key);
        if (f.contains("nozzle_diameter")) {
            const auto diameter = measurement(f.at("nozzle_diameter"));
            if (diameter > 0 && diameter <= 2) row["diameter"] = diameter;
        }
        rows.push_back(row);
    }
}

// DevExtruderSystem::ParseV2_0 packs the active tool and its AMS route separately.
static void extruder_status(const json& extruder, json& patch)
{
    if (!extruder.contains("state")) return;
    const auto flags = integer(extruder.at("state"));
    const int count = flags & 15;
    if (flags < 0 || count == 0) return;
    const int active = (flags >> 4) & 15;
    patch["extruder_count"] = count;
    patch["active_extruder"] = active < count ? active : -1;
    // Do not reuse the previous tool's heat reading to authorize extrusion.
    if (count > 1) patch["active_tool_hot"] = false;
    if (!extruder.contains("info") || !extruder.at("info").is_array()) return;
    for (const auto& tool : extruder.at("info")) {
        if (!tool.contains("id") || integer(tool.at("id")) != active || active >= count) continue;
        if (tool.contains("snow")) {
            const auto route = integer(tool.at("snow"));
            const auto unit = (route >> 8) & 255;
            const auto tray = route & 255;
            if (route >= 0)
                patch["active_tray"] = unit < 16 && tray < 4 ? unit * 4 + tray : unit >= 128 ? unit : 255;
        }
        if (tool.contains("temp")) {
            const auto temperatures = integer(tool.at("temp"));
            const auto actual = temperatures & 65535;
            const auto target = (temperatures >> 16) & 65535;
            if (temperatures >= 0 && actual <= 500 && target <= 500) {
                if (count > 1) patch["active_tool_hot"] = actual >= 180;
                patch["nozzle_temper"] = actual;
                patch["nozzle_target_temper"] = target;
            }
        }
    }
}

json bambu_status_patch(const json& report, AmsInventory* inventory)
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
    if (it != report.end() && it->is_object() && it->contains("command") && it->at("command") == "extrusion_cali_get")
        calibration_history(*it, patch);
    if (it == report.end() || !it->is_object() || !it->contains("command") || it->at("command") != "push_status")
        return patch;
    if (it->contains("home_flag")) {
        const auto flags = integer(it->at("home_flag"));
        if (flags >= 0) patch["auto_refill"] = (flags & (1 << 10)) != 0;
    }
    if (it->contains("cfg") && it->at("cfg").is_string()) {
        const auto& text = it->at("cfg").get_ref<const std::string&>();
        uint64_t bits;
        const auto end = text.data() + text.size();
        const auto result = std::from_chars(text.data(), end, bits, 16);
        if (result.ec == std::errc{} && result.ptr == end) {
            patch["auto_refill"] = (bits & (1 << 18)) != 0;
            patch["calibrate_remain_flag"] = (bits & (1 << 17)) != 0;
            patch["first_layer_inspector"] = (bits & (1 << 12)) != 0;
            patch["printing_monitor"] = (bits & (1 << 15)) != 0;
            const char* levels[] = {"never_halt", "low", "medium", "high"};
            patch["printing_monitor_level"] = levels[(bits >> 13) & 3];
        }
    }
    for (const auto& entry : it->items()) {
        const auto& key = entry.key();
        const auto& value = entry.value();
        if (key == "fun2" && value.is_string()) {
            // DeviceManager remote drying capability, bit 5 of a variable length hex string.
            const auto& flags = value.get_ref<const std::string&>();
            patch["remote_dry"] = flags.size() >= 2 &&
                std::string("2367abefABEF").find(flags[flags.size() - 2]) != std::string::npos;
        } else if (key == "ams" && value.is_object()) {
            ams_status(value, patch);
            AmsInventory local;
            update_ams(value, inventory ? *inventory : local, patch);
            if (!value.contains("ams") || !value.at("ams").is_array())
                continue;
            json dryers = json::array();
            for (const auto& unit : value.at("ams")) {
                if (!unit.contains("dry_setting") || !unit.at("dry_setting").is_object() || !unit.contains("id"))
                    continue;
                const auto id = integer(unit.at("id"));
                const auto& settings = unit.at("dry_setting");
                if (id < 0 || id >= 254 || !settings.contains("dry_temperature") || !settings.contains("dry_duration"))
                    continue;
                dryers.push_back({{"id", id}, {"temperature", integer(settings.at("dry_temperature"))},
                                  {"hours", integer(settings.at("dry_duration"))},
                                  {"material", settings.value("dry_filament", "")},
                                  {"minutes", unit.value("dry_time", 0)},
                                  {"blocked", !unit.value("dry_sf_reason", json::array()).empty()}});
            }
            patch["dryers"] = dryers;
        }
        else if (key == "xcam" && value.is_object())
            inspection_status(value, patch);
        else if (key == "wifi_signal" && value.is_string()) {
            const auto& text = value.get_ref<const std::string&>();
            int signal = 0;
            const auto end = text.data() + text.size();
            const auto result = std::from_chars(text.data(), end, signal);
            if (result.ec == std::errc{} && signal >= -127 && signal <= 0 &&
                (result.ptr == end || (end - result.ptr == 3 && text.compare(text.size() - 3, 3, "dBm") == 0)))
                patch["wifi_dbm"] = signal;
        } else if (key == "spd_mag" && integer(value) > 0 && integer(value) <= 1000)
            patch["speed_percent"] = integer(value);
        else if (key == "stg_cur" && integer(value) >= 0 && integer(value) <= 255)
            patch["stage"] = integer(value);
        else if (key == "spd_lvl" && integer(value) >= 1 && integer(value) <= 4)
            patch["speed_mode"] = integer(value) - 1;
        else if (key == "hms" && value.is_array())
            patch["hms"] = health_messages(value);
        else if (key == "job_attr" && value.is_number_integer())
            patch["local_resume_only"] = ((value.get<unsigned>() >> 4) & 15) > 1;
        else if (key == "lights_report" && value.is_array()) {
            for (const auto& light : value)
                if (light.is_object() && light.value("node", "") == "chamber_light")
                    patch["lamp"] = light.value("mode", "") == "on";
        } else if (key == "cooling_fan_speed" || key == "big_fan1_speed" || key == "big_fan2_speed") {
            const int speed = integer(value);
            if (speed >= 0 && speed <= 15)
                patch[key == "cooling_fan_speed" ? "part_fan" : key == "big_fan1_speed" ? "aux_fan" : "exhaust_fan"] = (speed * 100 + 7) / 15;
        } else if (key == "nozzle_diameter") {
            for (int tenths : {2, 4, 6, 8})
                if (value == "0." + std::to_string(tenths) || value == tenths / 10.0)
                    patch[key] = tenths / 10.0;
        } else if (key == "s_obj" && value.is_array() && value.size() <= 256) {
            auto skipped = json::array();
            for (const auto& id : value)
                if (id.is_number_integer() && id > 0 && id <= 0xffffff) skipped.push_back(id);
            patch["skipped_objects"] = skipped;
        } else if (key == "subtask_name" && value.is_string()) {
            const auto& name = value.get_ref<const std::string&>();
            patch["uploaded_name"] = name.rfind("Orca", 0) == 0 && name.size() <= 255 ? name : "";
        }
        else if (key == "gcode_state" && value.is_string())
            patch["gcode_state"] = value;
        else if (key == "nozzle_temper" || key == "bed_temper" || key == "chamber_temper" ||
                 key == "nozzle_target_temper" || key == "chamber_target_temper" || key == "bed_target_temper") {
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
    if (it->contains("device") && it->at("device").contains("extruder"))
        extruder_status(it->at("device").at("extruder"), patch);
    return patch;
}

}} // namespace Slic3r::Web
