// Ported from src/slic3r/GUI/DeviceCore/DevConfigUtil.cpp
// Ported from src/slic3r/GUI/DeviceManager.cpp
#include "bambu/BambuService.hpp"

#include <charconv>
#include <fstream>
#include <limits>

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

json bambu_status_patch(const json& report)
{
    json patch = json::object();
    const auto it = report.find("print");
    if (it == report.end() || !it->is_object() || !it->contains("command") || it->at("command") != "push_status")
        return patch;
    for (const auto& entry : it->items()) {
        const auto& key = entry.key();
        const auto& value = entry.value();
        if (key == "gcode_state" && value.is_string())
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
