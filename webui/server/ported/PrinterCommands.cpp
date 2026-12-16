// Ported from src/slic3r/GUI/DeviceCore/DevPrintOptions.cpp
#include "bambu/Moonraker.hpp"
// Ported from src/slic3r/Utils/IPrinterAgent.hpp
// Ported from src/slic3r/Utils/BBLPrinterAgent.cpp
// Ported from src/slic3r/GUI/DeviceManager.cpp
// Ported from src/slic3r/GUI/DeviceCore/DevLampCtrl.cpp
// Ported from src/slic3r/GUI/DeviceCore/DevFan.cpp
#include "bambu/PrinterRegistry.hpp"
#include "bambu/PrintLibrary.hpp"
#include <filesystem>
#include <fstream>
#include <algorithm>
#include <iterator>
#include "bambu/BambuService.hpp"
#include "bambu/Camera.hpp"
#include "bambu/Centauri.hpp"
#include "bambu/Control.hpp"
#include <boost/filesystem/operations.hpp>
#include "bambu/LanMonitor.hpp"
#include "bambu/Storage.hpp"
#include "events/JobRegistry.hpp"
#include "http/HttpServer.hpp"
#include "slicing/SliceService.hpp"
#include "services/ElegooCloud.hpp"
#include "presets/PresetService.hpp"

#include <functional>
#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <nlohmann/json.hpp>
#include <set>
#include <stdexcept>
#include <string>
#include <utility>

namespace Slic3r { namespace Web {

namespace {
using nlohmann::json;
using namespace std::chrono;

void require(bool ok)
{
    if (!ok)
        throw std::invalid_argument("Check the printer state and settings before sending this command.");
}

std::string sequence()
{
    static std::atomic<unsigned> next{10000};
    return std::to_string(next++);
}

// The desktop LAN panel assigns G-code tool numbers, not display order.
json centauri_start(const json& state, const json& plan, const json& options, const std::string& filename)
{
    const auto& item = plan.at("items").at(0);
    const auto& materials = item.at("materials");
    const auto& nozzles = item.at("nozzle_diameters");
    require(plan.at("items").size() == 1 && materials.is_array() && !materials.empty() &&
            nozzles.size() == 1 && (!state.contains("nozzle_diameter") || state.at("nozzle_diameter") == nozzles.at(0)));
    const std::string bed = options.at("bed");
    require(bed == "A" || bed == "B");
    json config = {{"printer_check", options.at("leveling").get<bool>()}, {"delay_video", options.at("timelapse").get<bool>()},
                   {"print_layout", bed}, {"bedlevel_force", false}};
    if (options.at("external").get<bool>()) {
        require(materials.size() == 1 && options.at("mapping").empty() && state.value("canvas", json::array()).empty());
    } else {
        const auto& mapping = options.at("mapping");
        require(mapping.is_array() && mapping.size() == materials.size());
        std::set<int> used;
        auto slots = json::array();
        for (size_t i = 0; i < materials.size(); ++i) {
            const auto& pick = mapping.at(i);
            const auto& material = materials.at(i);
            require(pick.at("tool") == material.at("filament") && pick.at("unit").is_number_integer() &&
                    pick.at("tray").is_number_integer());
            const int unit = pick.at("unit"), tray = pick.at("tray");
            require(pick.at("unit") == unit && pick.at("tray") == tray && unit >= 0 && unit < 8 && tray >= 0 && tray < 4 && used.insert(4 * unit + tray).second);
            bool match = false;
            for (const auto& spool : state.at("canvas"))
                if (spool.at("unit") == unit && spool.at("tray") == tray && spool.at("color") == pick.at("color") &&
                    spool.at("type") == material.at("type") && !spool.at("type").get_ref<const std::string&>().empty())
                    match = true;
            if (!match) throw std::invalid_argument("Check the Canvas material and tray assignments.");
            slots.push_back({{"t", material.at("filament")}, {"canvas_id", unit}, {"tray_id", tray}});
        }
        config["slot_map"] = std::move(slots);
    }
    return {{"method", 1020}, {"params", {{"filename", filename}, {"storage_media", "local"}, {"config", config}}}};
}

json centauri_library(Control& control, const json& body, bool can_delete)
{
    const std::string action = body.at("action");
    const bool history = action == "history";
    const std::string medium = body.at("medium");
    require(medium == "local" || medium == "u-disk");
    json params = json::object();
    int method = 1036;
    if (action == "delete") {
        const std::string name = body.at("name");
        require(can_delete && name.size() > 6 && name.size() <= 255 && name.substr(name.size()-6) == ".gcode" &&
                name.find_first_of("/\\\r\n") == std::string::npos && name.find('\0') == std::string::npos);
        method = 1047;
        params = {{"storage_media", medium}, {"file_path", json::array({name})}};
    } else if (!history) {
        require(action == "list");
        int offset = body.value("offset", 0);
        require(offset >= 0 && offset <= 100000);
        method = 1044;
        params = {{"storage_media", medium}, {"offset", offset}, {"limit", 50}};
    }
    const auto result = json::parse(control.send(json{{"method", method}, {"params", params}}.dump(), action != "delete"));
    auto rows = json::array();
    if (action == "delete") return rows;
    const auto& list = result.at(history ? "history_task_list" : "file_list");
    require(list.is_array());
    for (const auto& row : list) {
        const std::string name = row.value(history ? "task_name" : "filename", "");
        if (name.empty() || name.size() > 255) continue;
        json item = {{"name", name}};
        for (const auto key : {"size", "task_status", "print_time", "layer"})
            if (row.contains(key) && row.at(key).is_number()) item[key] = row.at(key);
        rows.push_back(std::move(item));
    }
    return rows;
}

bool idle(const json& state)
{
    const auto status = state.value("gcode_state", "");
    return (status == "IDLE" || status == "FINISH") && state.value("print_error", 0) == 0;
}

// Only fixed, typed operations are accepted. Never forward G-code or vendor JSON from HTTP.
json command(const json& device, const json& body, PresetService& presets)
{
    const auto& state    = device.at("state");
    const auto& controls = device.at("controls");
    if (state.value("connection", "") != "online")
        throw std::invalid_argument("Printer offline. Wait for it to reconnect.");
    if (body.at("revision") != device.at("revision"))
        throw std::invalid_argument("Printer status changed. Review the latest values and retry.");
    const auto status  = state.value("gcode_state", "");
    const auto action = body.at("action").get<std::string>();
    const bool running = status == "RUNNING" || status == "PREPARE";
    const bool cc = device.at("transport") == "centauri";
    const bool moon = device.at("transport") == "moonraker";
    auto method = [](int number, json params = json::object()) {
        return json{{"method", number}, {"params", params}};
    };
    json msg{{"sequence_id", sequence()}};
    if (action == "pause" || action == "resume" || action == "stop") {
        require(action == "resume" ? status == "PAUSE" && !state.value("local_resume_only", false) :
                running || (action == "stop" && status == "PAUSE"));
        if (cc) return method(action == "pause" ? 1021 : action == "resume" ? 1023 : 1022);
        if (moon) return "/printer/print/" + (action == "stop" ? std::string("cancel") : action);
        msg.update({{"command", action}, {"param", ""}});
    } else {
        const auto value = body.value("value", json(nullptr));
        const bool has_value = value.is_number_integer() && value >= -10 &&
            (value <= 500 || ((action == "load" || action == "unload" || action == "tray" || action == "rfid") && value <= 543));
        const int n = has_value ? value.get<int>() : -1;
        auto gcode = [&](const std::string& line) {
            msg["command"] = "gcode_line";
            msg["param"] = line + "\n";
        };
        auto script = [](const std::string& code) { return "/printer/gcode/script?script=" + code; };
        auto active_tool = [&]() {
            const int tool = state.value("active_extruder", 0);
            require(tool >= 0 && tool < state.value("extruder_count", 1));
            return tool;
        };
        const bool multiple = state.value("extruder_count", 1) > 1;
        if (action == "speed") {
            require(running && n >= 1 && n <= 4);
            if (cc) return method(1031, {{"mode", n - 1}});
            if (moon) return script("M220%20S" + std::to_string(n == 1 ? 50 : n == 2 ? 100 : n == 3 ? 125 : 150));
            msg.update({{"command", "print_speed"}, {"param", std::to_string(n)}});
            return {{"print", msg}};
        }
        if (action == "refill") {
            require(state.contains("auto_refill") && (n == 0 || n == 1));
            if (cc) return method(2004, {{"auto_refill", n == 1}});
            require(!moon && controls.value("backup", false));
            msg.update({{"command", "print_option"}, {"auto_switch_filament", n == 1}});
            return {{"print", msg}};
        }
        if (!cc && !moon && action == "firmware") {
            msg["command"] = "get_version";
            return {{"info", msg}};
        }
        if (!cc && !moon && action == "history") {
            require(controls.value("history", false) && state.contains("nozzle_diameter"));
            const auto diameter = state.at("nozzle_diameter").get<double>();
            const auto tenths = static_cast<int>(diameter * 10 + 0.5);
            require(tenths == 2 || tenths == 4 || tenths == 6 || tenths == 8);
            if (multiple) msg["extruder_id"] = active_tool();
            msg.update({{"command", "extrusion_cali_get"}, {"filament_id", ""},
                        {"nozzle_diameter", "0." + std::to_string(tenths)}});
            return {{"print", msg}};
        }
        if (!cc && !moon && (action == "insert_flag" || action == "power_on_flag" || action == "calibrate_remain_flag")) {
            require(idle(state) && (n == 0 || n == 1));
            // The firmware writes all three switches together. Never default an unreported sibling.
            auto setting = [&](const char* key) {
                require(state.contains(key) && state.at(key).is_boolean());
                return action == key ? n == 1 : state.at(key).get<bool>();
            };
            msg.update({{"command", "ams_user_setting"}, {"ams_id", -1},
                        {"startup_read_option", setting("power_on_flag")}, {"tray_read_option", setting("insert_flag")},
                        {"calibrate_remain_flag", setting("calibrate_remain_flag")}});
            return {{"print", msg}};
        }
        if (!cc && !moon && action == "inspection") {
            const auto key = body.at("module").get<std::string>();
            const bool ai = key == "printing_monitor" || key == "spaghetti_detector" || key == "pileup_detector" ||
                            key == "clump_detector" || key == "airprint_detector";
            require((ai && controls.value("ai", false)) ||
                    (key == "first_layer_inspector" && controls.value("first_layer", false)) ||
                    (key == "buildplate_marker_detector" && controls.value("marker", false)));
            require(state.contains(key) && state.at(key).is_boolean() && (n == 0 || n == 1));
            msg.update({{"command", "xcam_control_set"}, {"module_name", key}, {"control", n == 1},
                        {"enable", n == 1}, {"print_halt", true}});
            if (ai) {
                const auto level = body.value("sensitivity", state.value(key + "_level", ""));
                require(level.empty() || level == "low" || level == "medium" || level == "high" ||
                        (key == "printing_monitor" && level == "never_halt"));
                if (!level.empty()) msg["halt_print_sensitivity"] = level;
            }
            return {{"xcam", msg}};
        }
        if (action == "lamp") {
            require(!moon);
            if (cc && (n == 0 || n == 1)) return method(1029, {{"power", n}});
            require(n == 0 || n == 1);
            msg.update({{"command", "ledctrl"}, {"led_node", "chamber_light"}, {"led_mode", n ? "on" : "off"},
                        {"led_on_time", 500}, {"led_off_time", 500}, {"loop_times", 0}, {"interval_time", 0}});
            return {{"system", msg}};
        }
        if (action == "dry" || action == "stop_drying") {
            // DevFilaSystem::CtrlAmsStartDryingHour. Reuse only settings supplied by this AMS.
            const bool start = action == "dry";
            require(state.value("remote_dry", false) && has_value);
            for (const auto& dryer : state.at("dryers")) {
                if (dryer.at("id") != n)
                    continue;
                if (start)
                    require(idle(state) && dryer.at("blocked") == false && dryer.at("minutes") == 0 &&
                            dryer.at("temperature") >= 35 && dryer.at("temperature") <= 65 &&
                            dryer.at("hours") >= 1 && dryer.at("hours") <= 24 && dryer.at("material") != "");
                msg.update({{"command", "ams_filament_drying"}, {"ams_id", n}, {"mode", start ? 1 : 0},
                            {"filament", start ? dryer.at("material") : json("")},
                            {"temp", start ? dryer.at("temperature") : json(0)},
                            {"duration", start ? dryer.at("hours") : json(0)}, {"humidity", 0},
                            {"rotate_tray", false}, {"cooling_temp", start ? 50 : 0}, {"close_power_conflict", false}});
                return {{"print", msg}};
            }
            throw std::invalid_argument("No dryer settings reported for this unit.");
        }
        if (action == "part" || action == "aux" || action == "exhaust") {
            require(n >= 0 && n <= 100 && (action == "part" || controls.value(action, false)));
            if (cc) return method(1030, {{action == "part" ? "fan" : action == "aux" ? "aux_fan" : "box_fan", (n * 255 + 50) / 100}});
            if (moon) return script("M106%20S" + std::to_string((n * 255 + 50) / 100));
            int fan = action == "part" ? 1 : action == "aux" ? 2 : 3;
            gcode("M106 P" + std::to_string(fan) + " S" + std::to_string((n * 255 + 50) / 100));
        } else if (action == "bed" || action == "nozzle" || action == "chamber") {
            const int limit = controls.at(action).get<int>();
            require(limit > 0 && n >= 0 && n <= limit && (n == 0 || idle(state) || running || status == "PAUSE"));
            if (cc) return method(1028, {{action == "bed" ? "heater_bed" : action == "nozzle" ? "extruder" : "box", n}});
            if (moon) return script((action == "bed" ? "M140%20S" : "M104%20S") + std::to_string(n));
            if (action == "nozzle" && multiple)
                msg.update({{"command", "set_nozzle_temp"}, {"extruder_index", active_tool()}, {"target_temp", n}});
            else if (action == "chamber")
                msg.update({{"command", "set_ctt"}, {"ctt_val", n}});
            else
                gcode((action == "bed" ? "M140 S" : "M104 S") + std::to_string(n));
        } else {
            require(idle(state));
            if (cc) {
                if (action == "home") return method(1026, {{"homed_axes", "xyz"}});
                if (action == "level" || action == "vibration") return method(action == "level" ? 1032 : 1033);
                if (action == "X" || action == "Y" || action == "Z") {
                    require(has_value && (n == 1 || n == -1 || n == 10 || n == -10));
                    return method(1027, {{"axes", action == "X" ? "x" : action == "Y" ? "y" : "z"}, {"distance", n}});
                }
                require((action == "load" || action == "unload" || action == "tray") && n >= 0 && n < 32);
                for (const auto& spool : state.at("canvas")) {
                    if (spool.at("unit") != n / 4 || spool.at("tray") != n % 4) continue;
                    json params = {{"canvas_id", n / 4}, {"tray_id", n % 4}};
                    if (action != "tray") return method(action == "load" ? 2001 : 2002, params);
                    const std::string color = body.at("color");
                    require(color.size() == 7 && color[0] == '#' && color.find_first_not_of("0123456789abcdefABCDEF", 1) == std::string::npos);
                    const auto settings = presets.state();
                    for (const auto& preset : settings.at("filament").at("presets")) {
                        if (preset.at("name") != body.at("preset") || !preset.contains("tray")) continue;
                        const auto& data = preset.at("tray");
                        params.update({{"brand", preset.value("vendor", "Generic")}, {"filament_type", data.at("tray_type")},
                            {"filament_name", preset.at("label")}, {"filament_color", color},
                            {"filament_min_temp", data.at("nozzle_temp_min")}, {"filament_max_temp", data.at("nozzle_temp_max")}});
                        return method(2003, params);
                    }
                }
                throw std::invalid_argument("Select a reported Canvas tray and a compatible material.");
            }

            if (action == "extrude" || action == "retract") {
                require(state.value("nozzle_temper", 0.0) >= 180 && (!multiple || state.value("active_tool_hot", false)));
                const int length = action == "extrude" ? 10 : -10;
                if (moon)
                    return script("SAVE_GCODE_STATE%20NAME=orca_feed%0AM83%0AG1%20E" +
                        std::to_string(length) + "%20F300%0ARESTORE_GCODE_STATE%20NAME=orca_feed");
                msg.update({{"command", "set_extrusion_length"}, {"extruder_index", active_tool()}, {"length", length}});
                return {{"print", msg}};
            }
            if (moon) {
                if (action == "home") return script("G28");
                require((action == "X" || action == "Y" || action == "Z") &&
                        (n == 1 || n == 10 || (has_value && (n == -1 || n == -10))));
                return script("SAVE_GCODE_STATE%20NAME=orca_jog%0AG91%0AG1%20" + action +
                              std::to_string(n) + "%20F600%0ARESTORE_GCODE_STATE%20NAME=orca_jog");
            }
            if (action == "home")
                gcode("G28");
            else if (action == "X" || action == "Y" || action == "Z") {
                require(has_value && (n == 1 || n == -1 || n == 10 || n == -10));
                const int step = !controls.at("core_xy").get<bool>() && action != "X" ? -n : n;
                gcode("M211 S\nM211 X1 Y1 Z1\nM1002 push_ref_mode\nG91\nG1 " + action +
                      std::to_string(step) + " F600\nM1002 pop_ref_mode\nM211 R");
            } else {
                const bool load = action == "load";
                require(load || action == "unload" || action == "tray" || action == "rfid");
                bool found = false;
                for (const auto& slot : state.at("slots"))
                    if (slot.at("slot") == n)
                        found = true;
                require(found && n >= 0 && (n < 64 || (n >= 512 && n < 544 && n % 4 == 0)));
                if (action == "rfid") {
                    msg.update({{"command", "ams_get_rfid"}, {"ams_id", n / 4}, {"slot_id", n % 4}});
                    return {{"print", msg}};
                }
                if (action == "unload" && state.contains("active_tray"))
                    require(state.at("active_tray") == (n >= 512 ? n / 4 : n));
                if (action == "tray") {
                    const auto color = body.at("color").get<std::string>();
                    require(color.size() == 7 && color[0] == '#' && color.find_first_not_of("0123456789abcdefABCDEF", 1) == std::string::npos);
                    const auto settings = presets.state();
                    const auto& list = settings.at("filament").at("presets");
                    for (const auto& preset : list) {
                        if (preset.at("name") != body.at("preset") || !preset.contains("tray"))
                            continue;
                        msg.update(preset.at("tray"));
                        msg.update({{"command", "ams_filament_setting"}, {"ams_id", n / 4}, {"slot_id", n % 4},
                                    {"tray_id", n % 4}, {"tray_color", color.substr(1) + "FF"}});
                        return {{"print", msg}};
                    }
                    throw std::invalid_argument("Choose a filament with AMS settings.");
                }
                if (multiple) msg["extruder_id"] = active_tool();
                msg.update({{"command", "ams_change_filament"}, {"ams_id", n / 4}, {"slot_id", load ? n % 4 : 255},
                            {"target", load ? (n >= 512 ? n / 4 : n) : 255}, {"curr_temp", 210}, {"tar_temp", 210}});
            }
        }
    }
    return {{"print", msg}};
}

json review(BambuService& printer, const json& plan, const json& body)
{
    auto snapshot     = printer.snapshot();
    const auto& state = snapshot.at("state");
    // MachineObject::is_printing_finished includes FAILED. Bambu keeps the previous
    // job result while idle. Require an explicit zero error before starting again.
    const bool failed_job_ended = state.value("gcode_state", "") == "FAILED" && state.contains("print_error") &&
                                  state.at("print_error") == 0;
    if (state.value("connection", "") != "online")
        throw std::invalid_argument("Printer disconnected. Wait for a current report before retrying.");
    if (state.value("print_error", 0) != 0)
        throw std::invalid_argument("Clear the printer error and refresh the printer status.");
    if (!idle(state) && !failed_job_ended)
        throw std::invalid_argument("The printer is no longer ready. Check its current job.");
    if (plan.at("plate").is_null() || plan.at("items").size() != 1 || !state.contains("nozzle_diameter") ||
        plan.at("items").at(0).at("nozzle_diameters").size() != 1)
        throw std::invalid_argument("Check the selected plate and reported nozzle diameter.");
    auto options              = printer.check_mapping(plan, body).at("plates").at(0);
    options["bed_type"] = plan.at("items").at(0).at("bed_type");
    options["vibration_cali"] = options.value("task_vibration_cali", false);
    return options;
}

json start_message(const json& options, const std::string& name, const std::string& model)
{
    const bool legacy = model == "BL-P001" || model == "BL-P002" || model == "C11" || model == "C12" ||
                        model == "C13" || model == "N1" || model == "N2S";
    auto request = options;
    request.erase("plate");
    request.erase("plate_index");
    request.erase("task_use_ams");
    request["use_ams"] = options.at("task_use_ams");
    request["bed_leveling"] = options.at("task_bed_leveling");
    request["flow_cali"] = options.at("task_flow_cali");
    request["timelapse"] = options.at("task_record_timelapse");
    request["command"] = "project_file";
    request["sequence_id"] = sequence();
    request["param"] = "Metadata/plate_" + std::to_string(options.at("plate_index").get<int>()) + ".gcode";
    request["url"] = (legacy ? "file:///sdcard/" : "ftp:///") + name;
    request["subtask_name"] = name;
    request["project_id"] = "0";
    request["task_id"] = "0";
    request["profile_id"] = "0";
    request["subtask_id"] = "0";
    return {{"print", request}};
}
} // namespace

// Cloud and LAN use the same CC2 method numbers, safety checks and Canvas tool numbering.
// Only the transport differs. The browser publishes the returned request once over RTM.
ElegooLive elegoo_live(SliceService& slicing, PresetService& presets)
{
    return {
        [&slicing, &presets](const json& input) {
            const auto& state = input.at("state");
            require(state.value("connection", "") == "online");
            if (input.contains("control")) {
                const auto& control = input.at("control");
                const json device{{"state", state}, {"transport", "centauri"}, {"revision", control.at("revision")},
                                  {"controls", {{"bed", 110}, {"nozzle", 300}, {"chamber", 60}, {"aux", true}, {"exhaust", true}}}};
                return command(device, control, presets);
            }
            const auto& plan = input.at("plan");
            require(idle(state) && plan.at("model_id") == centauri_model && !plan.at("plate").is_null() &&
                    plan == slicing.print_plan(input.at("project").get<std::string>(), plan.at("plate")));
            return centauri_start(state, plan, input.at("canvas"), input.at("name"));
        },
        [&slicing](const json& input, const std::string& name, ElegooUpload upload) {
            const auto& plan = input.at("plan");
            require(input.at("approved") == true && plan.at("model_id") == centauri_model && !plan.at("plate").is_null());
            return slicing.submit_gcode(input.at("project"), plan, name,
                [upload, name](const std::string& file, JobContext& job) { upload(file, name, job); });
        }
    };
}

void PrinterRegistry::add_control_routes(HttpServer& server, SliceService& slicing, PresetService& presets, JobRegistry& jobs)
{
    m_controls = true;
    m_library = std::make_shared<PrintLibrary>(m_root.parent_path());
    for (auto& [id, entry] : m_entries) {
        entry.printer->enable_controls(camera_available());
        entry.printer->observe([library=m_library,id=id](const json& state){ library->observe(id,state); });
    }

    server.route("POST", "/api/v1/bambu/printers/{id}/files", [this](const HttpRequest& req) {
        struct Transfer : JobContext {
            std::string name = "storage";
            const std::string& id() const override { return name; }
            void progress(int, const std::string&) override {}
            void warning(json) override {}
            bool cancelled() const override { return false; }
            void on_cancel(std::function<void()>) override {}
        } ctx;
        if (req.content_type != "application/json" || req.body.size() > 2048)
            return HttpResponse::error(400, "bad_request", "Expected a JSON request.");
        try {
            const auto body = json::parse(req.body);
            const auto action = body.at("action").get<std::string>();
            const auto timelapse = body.at("timelapse").get<bool>();
            const auto id = req.params.at("id");
            std::unique_ptr<BambuStorage> target;
            {
                std::lock_guard lock(m_mutex);
                const auto snapshot = m_entries.at(id).printer->snapshot();
                require(snapshot.at("transport") == "direct" || snapshot.at("transport") == "plugin");
                if (action == "delete")
                    require(idle(snapshot.at("state")) && m_entries.at(id).next_start <= steady_clock::now());
                target = std::make_unique<BambuStorage>(m_root / id / "printer.json");
            }
            if (action == "list")
                return HttpResponse::json(200, json(target->list(timelapse, ctx)).dump());
            require(action == "download" || action == "delete");
            auto data = target->file(timelapse, body.at("name"), action == "delete", ctx);
            if (action == "delete") return HttpResponse::json(200, "true");
            return HttpResponse{200, "application/octet-stream", std::move(data), {{"Cache-Control", "no-store"}}};
        } catch (const std::exception&) {
            return HttpResponse::error(409, "storage_failed", "Check printer storage, file size and printer activity.");
        }
    });
    auto handle = [this](auto action) {
        return [this, action](const HttpRequest& req) {
            // Require a non-simple request so cross-site HTML forms cannot issue commands.
            if (req.content_type != "application/json" || req.body.size() > 1024 * 1024)
                return HttpResponse::error(400, "bad_request", "Expected a JSON request.");
            try {
                std::lock_guard lock(m_mutex);
                return action(req);
            } catch (const json::exception&) {
                return HttpResponse::error(400, "bad_request", "Check the request and current printer reports.");
            } catch (const std::invalid_argument& e) {
                return HttpResponse::error(409, "command_refused", e.what());
            } catch (const std::exception&) {
                return HttpResponse::error(503, "unavailable", "Printer service unavailable.");
            }
        };
    };
    const std::string library = "/api/v1/bambu/printers/{id}/library";
    server.route("GET", library,
                 [this](const HttpRequest& req) { return HttpResponse::json(200, m_library->list(req.params.at("id")).dump()); });
    server.route("GET", library + "/{key}/{kind}", [this](const HttpRequest& req) {
        try {
            auto row = m_library->find(req.params.at("id"), req.params.at("key"));
            return HttpResponse{200, "image/png", m_library->image(row, req.params.at("kind")), {{"X-Content-Type-Options", "nosniff"}}};
        } catch (...) {
            return HttpResponse::error(404, "missing", "No image for this plate.");
        }
    });
    server.route("POST", library, handle([this, &jobs, &slicing](const HttpRequest& req) {
                     const auto id     = req.params.at("id");
                     auto& entry       = m_entries.at(id);
                     const auto device = entry.printer->snapshot();
                     require(device.at("transport") == "direct" || device.at("transport") == "plugin");
                     const auto body   = json::parse(req.body);
                     const auto action = body.at("action").get<std::string>();
                     const auto key    = body.value("key", "");
                     auto done         = [] { return HttpResponse::json(200, "true"); };
                     auto pending      = [](const std::string& job) { return HttpResponse::json(202, json{{"job", job}}.dump()); };
                     if (action == "queue") {
                         const auto project = body.at("project").get<std::string>();
                         const auto& plan   = body.at("plan");
                         require(!plan.at("plate").is_null() && plan.at("items").size() == 1 &&
                                 plan.at("model_id") == device.at("model_id") && plan == slicing.print_plan(project, plan.at("plate")));
                         return pending(slicing.submit_archive(project, plan.at("plate"), plan.at("items").at(0).at("slice_id"), nullptr,
                                                               [lib = m_library, id, plan](const std::string&, const std::string& path,
                                                                                           JobContext& ctx) {
                                                                   ctx.throw_if_cancelled();
                                                                   lib->retain(id, std::filesystem::u8path(path), plan);
                                                               }));
                     }
                     if (action == "move") {
                         m_library->move(id, key, body.value("before", ""));
                         return done();
                     }
                     if (action == "remove") {
                         m_library->remove(id, key);
                         return done();
                     }
                     if (action == "import") {
                         std::string name = body.at("name");
                         require(name.size() > 4 && name.substr(name.size() - 4) == ".3mf");
                         auto storage = std::make_shared<BambuStorage>(m_root / id / "printer.json");
                         return pending(jobs.start("storage_import", json::object(), [lib = m_library, id, storage, name](JobContext& ctx) {
                             auto bytes = storage->file(false, name, false, ctx);
                             ctx.throw_if_cancelled();
                             return json{{"key", lib->import_file(id, storage->model(), name, bytes).at("id")}};
                         }));
                     }
                     auto row          = m_library->find(id, key);
                     const auto& state = device.at("state");
                     if (action == "skip") {
                         const auto status = state.value("gcode_state", "");
                         require(row.at("status") == "running" && row.at("name") == state.at("uploaded_name") &&
                                 state.at("connection") == "online" && (status == "RUNNING" || status == "PAUSE") &&
                                 state.value("print_error", 0) == 0 && body.at("ids").is_array() && !body.at("ids").empty());
                         const auto& objects = row.at("objects");
                         std::set<int> all, selected;
                         for (const auto& n : state.value("skipped_objects", json::array()))
                             all.insert(n.get<int>());
                         for (const auto& n : body.at("ids")) {
                             require(n.is_number_integer() && n > 0 && n <= 0xffffff && objects.contains(n.dump()) &&
                                     all.insert(n.get<int>()).second);
                             selected.insert(n.get<int>());
                         }
                         if (all.size() >= objects.size())
                             throw std::invalid_argument("Leave at least one object printing.");
                         entry.monitor->control.send(
                             json{{"print", {{"command", "skip_objects"}, {"sequence_id", sequence()}, {"obj_list", selected}}}}.dump());
                         return done();
                     }
                     const auto& plan = row.at("plan");
                     require(body.at("device") == id && plan == body.at("plan"));
                     if (action == "check")
                         return HttpResponse::json(200, entry.printer->check_mapping(plan, body).dump());
                     require(action == "start" && steady_clock::now() >= entry.next_start);
                     auto options = review(*entry.printer, plan, body);
                     auto storage = std::make_shared<BambuStorage>(m_root / id / "printer.json");
                     return pending(jobs.start("print", json::object(), [this, id, key, row, body, options, storage](JobContext& ctx) {
                         const auto& plan = row.at("plan");
                         const auto file  = m_library->archive(row);
                         auto remote      = row.value("storage", "");
                         // Start in place only when the reviewed file is still byte-for-byte identical.
                         // Other names are uploaded under a fresh safe filename, never interpolated into a printer URL.
                         std::string name;
                         if (!remote.empty() &&
                             remote.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-") ==
                                 std::string::npos) {
                             auto files = storage->list(false, ctx);
                             if (std::binary_search(files.begin(), files.end(), remote)) {
                                 const auto data = storage->file(false, remote, false, ctx);
                                 std::ifstream saved(file, std::ios::binary);
                                 if (saved && !data.empty() &&
                                     std::equal(data.begin(), data.end(), std::istreambuf_iterator<char>(saved),
                                                std::istreambuf_iterator<char>()))
                                     name = remote;
                             }
                         }
                         if (name.empty())
                             name = storage->upload(file.u8string(), plan.at("plate"), ctx);
                         std::lock_guard lock(m_mutex);
                         ctx.throw_if_cancelled();
                         auto& target = m_entries.at(id);
                         require(m_library->find(id, key) == row && steady_clock::now() >= target.next_start &&
                                 review(*target.printer, plan, body) == options);
                         target.next_start = steady_clock::now() + seconds(60);
                         auto message      = start_message(options, name, plan.at("model_id"));
                         // A unique subtask name also distinguishes repeated prints of the same SD file.
                         if (name == remote) {
                             name                             = "Orca_reprint_" + sequence() + "_" + key;
                             message["print"]["subtask_name"] = name;
                         }
                         target.monitor->control.send(message.dump());
                         m_library->sent(row, name);
                         m_library->observe(id, target.printer->snapshot().at("state"));
                         return json{{"name", name}};
                     }));
                 }));
    server.route("POST", "/api/v1/centauri/printers/{id}/library", handle([this](const HttpRequest& req) {
                     auto& entry       = m_entries.at(req.params.at("id"));
                     const auto device = entry.printer->snapshot();
                     const auto& state = device.at("state");
                     require(device.at("transport") == "centauri" && state.value("connection", "") == "online");
                     return HttpResponse::json(200, centauri_library(entry.monitor->control, json::parse(req.body),
                                                                     device.contains("controls") && idle(state) &&
                                                                         entry.next_start <= steady_clock::now())
                                                        .dump());
                 }));
    server.route("POST", "/api/v1/bambu/printers/{id}/command", handle([this, &presets](const HttpRequest& req) {
        auto& entry = m_entries.at(req.params.at("id"));
        const auto body = json::parse(req.body);
        const auto device = entry.printer->snapshot();
        if (entry.next_start > steady_clock::now())
            require(body.at("action") == "stop" || body.at("action") == "pause" ||
                    body.at("action") == "resume" || body.at("action") == "lamp");
        const auto payload = command(device, body, presets);
        entry.monitor->control.send(payload.is_string() ? payload.get<std::string>() : payload.dump());
        return HttpResponse::json(200, "true");
    }));
    server.route("POST", "/api/v1/bambu/printers/{id}/camera", handle([this](const HttpRequest& req) {
        const auto& id = req.params.at("id");
        auto& entry = m_entries.at(id);
        require(entry.printer->snapshot().at("controls").at("camera").get<bool>());
        if (!entry.camera)
            entry.camera = std::make_shared<Camera>();
        auto frame = entry.camera->frame(m_root / id / "printer.json");
        if (frame.empty())
            return HttpResponse::json(202, "null");
        return HttpResponse{200, "image/jpeg", std::move(frame), {{"Cache-Control", "no-store"}}};
    }));
    for (std::string protocol : {"centauri", "moonraker", "bambu"})
    server.route("POST", "/api/v1/projects/{id}/" + protocol + "/send", handle([this, &slicing, protocol](const HttpRequest& req) {
        const auto body = json::parse(req.body);
        const auto id = body.at("device").get<std::string>();
        const auto project = req.params.at("id");
        const auto plan = body.at("plan");
        const auto start = body.at("start").get<bool>();
        const auto& entry = m_entries.at(id);
        const auto device = entry.printer->snapshot();
        if (protocol == "bambu") {
            require(!start && (device.at("transport") == "direct" || device.at("transport") == "plugin") &&
                    device.at("model_id") == plan.at("model_id") && !plan.at("plate").is_null() &&
                    plan == slicing.print_plan(project, plan.at("plate")) && plan.at("items").size() == 1);
            auto job = slicing.submit_archive(project, plan.at("plate"), plan.at("items").at(0).at("slice_id"),
                std::make_shared<BambuStorage>(m_root / id / "printer.json"),
                [printer = entry.printer, project, plan](const std::string& name, const std::string&, JobContext&) {
                    printer->remember(project, plan, name);
                });
            return HttpResponse::json(202, json{{"job", job}}.dump());
        }
        require(device.at("transport") == protocol && (protocol == "moonraker" || plan.at("model_id") == centauri_model) &&
                device.at("state").at("connection") == "online" && !plan.at("plate").is_null());
        require(!start || (idle(device.at("state")) && entry.next_start <= steady_clock::now()));
        const auto file = m_root / id / "printer.json";
        const auto name = boost::filesystem::unique_path("Orca-%%%%%%%%%%%%.gcode").string();
        const auto options = body.value("canvas", json::object());
        if (start && protocol == "centauri")
            centauri_start(device.at("state"), plan, options, name);
        auto job = slicing.submit_gcode(project, plan, name, [this, &slicing, file, name, project, plan, start, id, protocol, options](const std::string& path, JobContext& ctx) {
            (protocol == "moonraker" ? moonraker_upload : centauri_upload)(file, path, name, ctx);
            if (!start) return;
            std::lock_guard lock(m_mutex);
            ctx.throw_if_cancelled();
            auto& target = m_entries.at(id);
            // The upload may take minutes. Verify fresh reports before issuing a CC2 start.
            if (protocol == "centauri") {
                target.monitor->control.send(R"({"method":1002,"params":{}})", true);
                target.monitor->control.send(R"({"method":2005,"params":{}})", true);
                ctx.throw_if_cancelled();
            }
            auto state = target.printer->snapshot().at("state");
            require(state.at("connection") == "online" && idle(state) && target.next_start <= steady_clock::now() &&
                    plan == slicing.print_plan(project, plan.at("plate")));
            ctx.progress(99, "Requesting print");
            const auto payload = protocol == "centauri" ? centauri_start(state, plan, options, name).dump() : name;
            target.next_start = steady_clock::now() + seconds(60);
            target.monitor->control.send(payload);
            target.printer->remember(project, plan, name);
        });
        return HttpResponse::json(202, json{{"job", job}}.dump());
    }));
    server.route("POST", "/api/v1/projects/{id}/bambu/start", handle([this, &slicing](const HttpRequest& req) {
        const auto body = json::parse(req.body);
        const auto id = body.at("device").get<std::string>();
        auto& entry = m_entries.at(id);
        const auto project = req.params.at("id");
        const auto plan = slicing.print_plan(project, body.at("plan").at("plate"));
        require(plan == body.at("plan") && steady_clock::now() >= entry.next_start);
        const auto transport = entry.printer->snapshot().at("transport");
        require(transport == "direct" || transport == "plugin");
        auto options = review(*entry.printer, plan, body);
        auto storage = std::make_shared<BambuStorage>(m_root / id / "printer.json");
        auto job = slicing.submit_archive(project, plan.at("plate"), plan.at("items").at(0).at("slice_id"), storage,
            [this, id, body, options, project](const std::string& name, const std::string& path, JobContext& ctx) {
                std::lock_guard lock(m_mutex);
                ctx.throw_if_cancelled();
                auto it = m_entries.find(id);
                require(it != m_entries.end());
                auto& target = it->second;
                const auto& plan = body.at("plan");
                require(steady_clock::now() >= target.next_start && review(*target.printer, plan, body) == options);
                m_library->retain(id, std::filesystem::u8path(path), plan, name);
                ctx.throw_if_cancelled();
                require(review(*target.printer, plan, body)==options);
                ctx.progress(99, "Sending print request");
                target.next_start = steady_clock::now() + seconds(60);
                target.monitor->control.send(start_message(options, name, plan.at("model_id")).dump());
                target.printer->remember(project, plan, name);
            });
        return HttpResponse::json(202, json{{"job", job}}.dump());
    }));
}

}} // namespace Slic3r::Web
